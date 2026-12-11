// Cliente HTTP saliente con caché, timeout y límite de tamaño. Sólo HTTPS hacia hosts permitidos.
const ALLOWED = new Set([
  'api.open-meteo.com', 'geocoding-api.open-meteo.com', 'api.coingecko.com',
  'query1.finance.yahoo.com', 'query2.finance.yahoo.com',
]);
const cache = new Map();

export async function getJson(url, { ttlMs = 60e3, allowAnyHost = false, maxBytes = 2 * 1024 * 1024 } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Sólo HTTPS');
  if (!allowAnyHost && !ALLOWED.has(u.hostname)) throw new Error(`Host no permitido: ${u.hostname}`);
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  try {
    const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 BrepoDeck/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await readLimited(res, maxBytes);
    const v = JSON.parse(text);
    cache.set(url, { t: Date.now(), v });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return v;
  } catch (e) {
    if (hit) return hit.v; // datos antiguos mejor que nada
    throw e;
  }
}

export async function getText(url, { ttlMs = 15 * 60e3, maxBytes = 5 * 1024 * 1024 } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Sólo HTTPS');
  const hit = cache.get(`T:${url}`);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const res = await fetch(u, { headers: { 'User-Agent': 'BrepoDeck/1.0' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const v = await readLimited(res, maxBytes);
  cache.set(`T:${url}`, { t: Date.now(), v });
  return v;
}

async function readLimited(res, max) {
  const reader = res.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { reader.cancel(); throw new Error('Respuesta demasiado grande'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
