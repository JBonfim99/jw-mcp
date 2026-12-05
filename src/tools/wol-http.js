import { fetchWithTimeout } from './fetch-with-timeout.js';

// wol.jw.org (Akamai) stalls on requests that send a browser User-Agent without
// Accept-Language, so it is always sent (matching the requested locale).
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const TTL_MS = Number(process.env.JW_MCP_CACHE_TTL_MS) > 0 ? Number(process.env.JW_MCP_CACHE_TTL_MS) : 6 * 60 * 60 * 1000;
const MAX_ENTRIES = Number(process.env.JW_MCP_CACHE_MAX) > 0 ? Number(process.env.JW_MCP_CACHE_MAX) : 300;

const cache = new Map(); // url -> { at, value }

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key);
    return null;
  }
  // refresh LRU position
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

export function clearWolCache() {
  cache.clear();
}

// Akamai bot-challenge / block pages. Real WOL pages are large; these are small.
const CHALLENGE_RE = /bm-verify|sec-if-cpt|_abck|akamai|access denied|request unsuccessful|challenge/i;
const MIN_REAL_PAGE_BYTES = 2000;

/**
 * Why a WOL response can't be used, or null if it looks like a real page.
 * wol.jw.org (Akamai) answers some datacenter IPs with "202 Accepted" and an
 * empty body, or a small challenge page, instead of the content. Those are 2xx,
 * so `response.ok` alone let them through — and they were cached for hours,
 * which made every tool report "not found" without any error in the logs.
 */
export function wolResponseProblem(status, body) {
  if (status !== 200) return `HTTP ${status}`;
  const text = String(body || '');
  if (!text.trim()) return 'HTTP 200 sem conteúdo';
  if (text.length < MIN_REAL_PAGE_BYTES && CHALLENGE_RE.test(text)) return `página de desafio anti-robô (${text.length} bytes)`;
  return null;
}

function wolHeaders(loc, profile) {
  const lang = loc?.accept || 'pt-BR,pt;q=0.9';
  // 'bare' = minimal UA, the same trick that gets jw.org JSON from RackNerd.
  // Accept-Language is always sent: WOL stalls on requests without it.
  if (profile === 'bare') return { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': lang };
  return {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': lang,
  };
}

// Header profile that last worked, tried first next time.
let preferredProfile = 'browser';

/**
 * Fetch an HTML page from wol.jw.org with locale headers, following redirects.
 * Returns { html, finalUrl }. Only real pages are cached (default 6h); block or
 * challenge responses throw, so the cause shows up instead of an empty result.
 */
export async function fetchWolHtml(url, loc, { fresh = false } = {}) {
  const key = `${loc?.code || 'x'}|${url}`;
  if (!fresh) {
    const cached = cacheGet(key);
    if (cached) return cached;
  }

  const profiles = preferredProfile === 'bare' ? ['bare', 'browser'] : ['browser', 'bare'];
  const problems = [];
  for (const profile of profiles) {
    const response = await fetchWithTimeout(url, { redirect: 'follow', headers: wolHeaders(loc, profile) });
    const body = await response.text();
    const problem = wolResponseProblem(response.status, body);
    if (!problem) {
      if (profile !== preferredProfile) {
        console.error(`[wol-http] usando cabeçalhos "${profile}" (o outro perfil foi bloqueado)`);
        preferredProfile = profile;
      }
      const value = { html: body, finalUrl: response.url || url };
      cacheSet(key, value);
      return value;
    }
    console.error(`[wol-http] ${problem} com cabeçalhos "${profile}" para ${url}`);
    problems.push(`${profile}: ${problem}`);
  }
  throw new Error(`wol.jw.org não entregou a página (${problems.join('; ')}) para ${url}`);
}

/**
 * Fetch JSON (jw-cdn APIs, jw.org study-Bible data) with caching.
 * bare: send only a minimal User-Agent. www.jw.org (Akamai) answers some
 * datacenter IPs with "202 Accepted" and an empty body (a bot challenge) when
 * the request looks like a full browser (Chrome UA + Accept-Language/Referer),
 * while a minimal "Mozilla/5.0" request gets the JSON (checked from RackNerd).
 */
export async function fetchJsonCached(url, { fresh = false, headers = {}, timeoutMs, bare = false } = {}) {
  const key = `json|${url}`;
  if (!fresh) {
    const cached = cacheGet(key);
    if (cached) return cached;
  }
  const requestHeaders = bare
    ? { 'User-Agent': 'Mozilla/5.0', ...headers }
    : {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
        ...headers,
      };
  const response = await fetchWithTimeout(url, { headers: requestHeaders }, timeoutMs);
  if (!response.ok) throw new Error(`HTTP ${response.status} para ${url}`);
  const body = await response.text();
  if (response.status === 202 || !body.trim()) {
    throw new Error(`HTTP ${response.status} sem conteúdo (desafio anti-robô do jw.org) para ${url}`);
  }
  const value = JSON.parse(body);
  cacheSet(key, value);
  return value;
}
