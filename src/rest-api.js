/**
 * REST API (JSON) over the same tools the MCP server offers, for apps that are not MCP clients
 * (e.g. the Tribuna Windows app).
 *
 * Auth: `Authorization: Bearer <key>` or `X-API-Key: <key>`.
 * The key is JW_API_KEY, or — when that is not set — derived from MCP_AUTH_SECRET:
 *   HMAC-SHA256(MCP_AUTH_SECRET, "jw-api-v1") in hex
 *   (openssl: printf 'jw-api-v1' | openssl dgst -sha256 -hmac "$MCP_AUTH_SECRET")
 * so the master secret never has to leave the server. With neither set, the API is off (503).
 *
 * Routes (all GET unless noted):
 *   /api/v1/health
 *   /api/v1/tools                         list of tools with their input schemas
 *   POST /api/v1/tools/:name  {args}      run any tool
 *   /api/v1/meeting-week?date=&offset_weeks=&part=&lang=
 *   /api/v1/song/:number?lang=            includes duration_seconds of the meeting audio
 *   /api/v1/daily-text?date=&lang=&sources=
 */
import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { allTools, callTool } from './mcp-server.js';

export const API_KEY_LABEL = 'jw-api-v1';

export function resolveApiKey(env = process.env) {
  const explicit = typeof env.JW_API_KEY === 'string' ? env.JW_API_KEY.trim() : '';
  if (explicit) return explicit.length >= 16 ? explicit : null;
  if (env.MCP_AUTH_SECRET) return createHmac('sha256', env.MCP_AUTH_SECRET).update(API_KEY_LABEL).digest('hex');
  return null;
}

function sameKey(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** MCP result → { status, body } with the tool's JSON parsed when it is JSON. */
export function toRestResponse(result) {
  if (!result) return { status: 404, body: { error: 'Ferramenta desconhecida.' } };
  const text = (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  let data;
  try { data = JSON.parse(text); } catch { data = { text }; }
  if (result.isError) return { status: 422, body: { error: typeof data.text === 'string' ? data.text : data } };
  return { status: 200, body: data };
}

const num = (v) => (v === undefined || v === '' ? undefined : Number(v));
const bool = (v) => (v === undefined ? undefined : v === 'true' || v === '1');
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !Number.isNaN(v)));

export function createRestRouter({ apiKey, limit = 120 } = {}) {
  const router = express.Router();
  router.get('/health', (_req, res) => res.json({ status: 'ok', api: apiKey ? 'on' : 'off' }));
  router.use(rateLimit({ windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false }));
  router.use((req, res, next) => {
    if (!apiKey) return res.status(503).json({ error: 'API desligada: defina JW_API_KEY ou MCP_AUTH_SECRET.' });
    const header = req.get('authorization') || '';
    const given = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : req.get('x-api-key');
    if (!sameKey(given, apiKey)) return res.status(401).json({ error: 'Chave de API inválida ou ausente.' });
    next();
  });

  const run = (name, argsFrom) => async (req, res, next) => {
    try {
      const out = toRestResponse(await callTool(name, clean(argsFrom(req))));
      res.status(out.status).json(out.body);
    } catch (error) {
      next(error);
    }
  };

  router.get('/tools', (_req, res) =>
    res.json(allTools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))));
  router.post('/tools/:name', (req, res, next) =>
    run(req.params.name, () => (req.body && typeof req.body === 'object' ? req.body : {}))(req, res, next));
  router.get('/meeting-week', run('get_meeting_week', (r) => ({
    date: r.query.date, offset_weeks: num(r.query.offset_weeks), part: r.query.part, lang: r.query.lang,
  })));
  router.get('/song/:number', run('get_song', (r) => ({ number: num(r.params.number), lang: r.query.lang })));
  router.get('/daily-text', run('get_daily_text', (r) => ({
    date: r.query.date, lang: r.query.lang, sources: bool(r.query.sources),
  })));
  return router;
}
