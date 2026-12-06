import { createHmac } from 'node:crypto';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpApp } from '../src/http-server.js';
import { resolveApiKey, toRestResponse } from '../src/rest-api.js';

const SECRET = 'test-secret-value';
const KEY = createHmac('sha256', SECRET).update('jw-api-v1').digest('hex');

describe('resolveApiKey', () => {
  it('deriva do MCP_AUTH_SECRET quando JW_API_KEY não existe', () => {
    assert.equal(resolveApiKey({ MCP_AUTH_SECRET: SECRET }), KEY);
  });
  it('usa JW_API_KEY quando definida (mínimo 16 caracteres)', () => {
    assert.equal(resolveApiKey({ MCP_AUTH_SECRET: SECRET, JW_API_KEY: 'k'.repeat(20) }), 'k'.repeat(20));
    assert.equal(resolveApiKey({ JW_API_KEY: 'curta' }), null);
  });
  it('fica desligada sem nenhum segredo', () => {
    assert.equal(resolveApiKey({}), null);
  });
});

describe('toRestResponse', () => {
  it('converte o resultado MCP em JSON', () => {
    assert.deepEqual(toRestResponse({ content: [{ type: 'text', text: '{"a":1}' }] }), { status: 200, body: { a: 1 } });
    assert.equal(toRestResponse({ content: [{ type: 'text', text: 'falhou' }], isError: true }).status, 422);
    assert.equal(toRestResponse(null).status, 404);
  });
});

describe('REST API /api/v1', () => {
  let server, stop, base;
  before(async () => {
    const created = createHttpApp({ authSecret: SECRET, baseUrl: 'http://127.0.0.1', useAuth: true, apiKey: KEY });
    stop = created.stop;
    server = created.app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    base = `http://127.0.0.1:${server.address().port}/api/v1`;
  });
  after(async () => {
    stop();
    await new Promise((resolve) => server.close(resolve));
  });

  it('health não pede chave', async () => {
    const r = await fetch(`${base}/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).api, 'on');
  });
  it('recusa sem chave ou com chave errada', async () => {
    assert.equal((await fetch(`${base}/tools`)).status, 401);
    assert.equal((await fetch(`${base}/tools`, { headers: { 'X-API-Key': 'x'.repeat(64) } })).status, 401);
  });
  it('lista as ferramentas com a chave certa (Bearer ou X-API-Key)', async () => {
    const r = await fetch(`${base}/tools`, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(r.status, 200);
    const names = (await r.json()).map((t) => t.name);
    assert.ok(names.includes('get_meeting_week') && names.includes('get_song'));
    assert.equal((await fetch(`${base}/tools`, { headers: { 'X-API-Key': KEY } })).status, 200);
  });
  it('ferramenta desconhecida dá 404', async () => {
    const r = await fetch(`${base}/tools/nao_existe`, { method: 'POST', headers: { 'X-API-Key': KEY, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 404);
  });
});
