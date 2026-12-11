// Prueba de extremo a extremo: arranca un agente aislado, empareja un "móvil" simulado con WebCrypto
// y verifica funcionalidad y controles de seguridad. Sin efectos sobre el PC (no ejecuta acciones con efectos).
// Uso: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { webcrypto as wc } from 'node:crypto';

const PORT = 18443, BPORT = 18080;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'brepo-e2e-'));
const ROOT = path.resolve(import.meta.dirname, '..');
let agent, out = '', ca, keys, deviceId, agentId, token;

function req(method, p, { body, headers = {}, host = `localhost:${PORT}`, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const r = https.request({ host: '127.0.0.1', servername: 'localhost', port: PORT, method, path: p, ca, headers: { Host: host, ...(data ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => {
        let j = null; try { j = JSON.parse(b); } catch { /* */ }
        resolve({ status: res.statusCode, body: raw ? b : j, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sign = async (msg) => b64u(await wc.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(msg)));

async function login() {
  token = null;
  const ch = await req('POST', '/api/auth/challenge', { body: { deviceId } });
  const sig = await sign(`BREPO-AUTH-v1|${agentId}|${deviceId}|${ch.body.nonce}`);
  const s = await req('POST', '/api/auth/session', { body: { deviceId, nonce: ch.body.nonce, signature: sig } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  token = s.body.token;
  return ch.body.nonce;
}

before(async () => {
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, bootstrapPort: BPORT }));
  agent = spawn(process.execPath, ['src/cli.js', 'start', '--pair'], { cwd: ROOT, env: { ...process.env, BREPO_DATA: DATA } });
  agent.stdout.on('data', (d) => (out += d));
  agent.stderr.on('data', (d) => (out += d));
  const t0 = Date.now();
  while (!/PIN: .*?(\d{3} \d{3})/.test(out.replace(/\x1b\[[0-9;]*m/g, ''))) {
    if (Date.now() - t0 > 60e3) throw new Error(`El agente no arrancó:\n${out}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  ca = fs.readFileSync(path.join(DATA, 'ca.crt'));
  keys = await wc.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
});

after(async () => {
  agent?.kill();
  // kill() es forzado en Windows: el agente no llega a cerrar su sesión ETW de FPS (carpeta temporal única).
  const { fpsSessionName } = await import('../src/telemetry/fps.js');
  spawnSync('logman.exe', ['stop', fpsSessionName(DATA), '-ets'], { windowsHide: true, stdio: 'ignore' });
});

const pin = () => /PIN: .*?(\d{3}) (\d{3})/.exec(out.replace(/\x1b\[[0-9;]*m/g, '')).slice(1).join('');

test('hello público sin datos sensibles', async () => {
  const r = await req('GET', '/api/hello');
  assert.equal(r.status, 200);
  assert.equal(r.body.pairing, true);
  agentId = r.body.agentId;
  assert.deepEqual(Object.keys(r.body).sort(), ['agentId', 'app', 'pairing', 'version']);
  assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('anti DNS-rebinding: Host desconocido → 421', async () => {
  const r = await req('GET', '/api/hello', { host: 'evil.example:18443', raw: true });
  assert.equal(r.status, 421);
});

test('CORS: origen ajeno rechazado', async () => {
  const r = await req('GET', '/api/hello', { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  const ok = await req('GET', '/api/hello', { headers: { Origin: `https://127.0.0.1:${PORT}` } });
  assert.equal(ok.headers['access-control-allow-origin'], `https://127.0.0.1:${PORT}`);
});

test('sin sesión → 401; JSON con campos extra → 400', async () => {
  assert.equal((await req('GET', '/api/telemetry')).status, 401);
  const r = await req('POST', '/api/auth/challenge', { body: { deviceId: 'x', admin: true } });
  assert.equal(r.status, 400);
  assert.equal((await req('POST', '/api/auth/challenge', { body: '{malformado' })).status, 400);
});

test('emparejamiento con PIN + clave ECDSA no extraíble', async () => {
  const jwk = await wc.subtle.exportKey('jwk', keys.publicKey);
  const bad = await req('POST', '/api/pair', { body: { method: 'pin', secret: '000001' === pin() ? '000002' : '000001', deviceName: 'Android', publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } } });
  assert.equal(bad.status, 401);
  const r = await req('POST', '/api/pair', { body: { method: 'pin', secret: pin(), deviceName: 'Android', publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  deviceId = r.body.deviceId;
  assert.ok(r.body.endpoints.includes(`https://localhost:${PORT}`));
  const again = await req('POST', '/api/pair', { body: { method: 'pin', secret: pin(), deviceName: 'Intruso', publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } } });
  assert.equal(again.status, 403, 'la ventana debe cerrarse tras un emparejamiento');
});

test('autenticación por desafío firmado; el nonce no se puede reutilizar', async () => {
  const nonce = await login();
  const saved = token; token = null;
  const replay = await req('POST', '/api/auth/session', { body: { deviceId, nonce, signature: await sign(`BREPO-AUTH-v1|${agentId}|${deviceId}|${nonce}`) } });
  assert.equal(replay.status, 401);
  token = saved;
});

test('firma de otra clave rechazada', async () => {
  const other = await wc.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const saved = token; token = null;
  const ch = await req('POST', '/api/auth/challenge', { body: { deviceId } });
  const sig = b64u(await wc.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, other.privateKey, new TextEncoder().encode(`BREPO-AUTH-v1|${agentId}|${deviceId}|${ch.body.nonce}`)));
  assert.equal((await req('POST', '/api/auth/session', { body: { deviceId, nonce: ch.body.nonce, signature: sig } })).status, 401);
  token = saved;
});

test('bootstrap + telemetría real', async () => {
  const b = await req('GET', '/api/bootstrap');
  assert.equal(b.status, 200);
  assert.ok(b.body.actions.some((a) => a.id === 'power.shutdown'));
  assert.ok(!b.body.actions.some((a) => a.id === 'process.kill'), 'process:control no se concede por defecto');
  let t;
  for (let i = 0; i < 40; i++) { t = await req('GET', '/api/telemetry'); if (t.body?.cpu?.load !== undefined) break; await new Promise((r) => setTimeout(r, 500)); }
  assert.equal(typeof t.body.cpu.load, 'number');
  assert.ok(t.body.ram.total > 0);
  assert.ok(t.body.storage.length > 0);
});

test('streaming de eventos con Authorization', async () => {
  const got = await new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', servername: 'localhost', port: PORT, path: '/api/stream', ca, headers: { Host: `localhost:${PORT}`, Authorization: `Bearer ${token}` } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (/event: telemetry/.test(buf)) { res.destroy(); resolve(buf); } });
    });
    r.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    r.end();
    setTimeout(() => reject(new Error('sin eventos')), 15e3);
  });
  assert.match(got, /event: hello/);
});

test('acción crítica exige confirmación firmada (no se ejecuta)', async () => {
  const r = await req('POST', '/api/actions/run', { body: { id: 'power.shutdown' } });
  assert.equal(r.status, 202);
  assert.ok(r.body.confirm.nonce);
  const bad = await req('POST', '/api/actions/confirm', { body: { id: r.body.confirm.id, signature: b64u(Buffer.alloc(64, 1)) } });
  assert.equal(bad.status, 403);
  const reuse = await req('POST', '/api/actions/confirm', { body: { id: r.body.confirm.id, signature: b64u(Buffer.alloc(64, 1)) } });
  assert.equal(reuse.status, 403, 'la confirmación es de un solo uso');
});

test('lista blanca: acciones/parámetros arbitrarios rechazados (anti-inyección)', async () => {
  assert.equal((await req('POST', '/api/actions/run', { body: { id: 'cmd.exec', params: { c: 'calc' } } })).status, 404);
  assert.equal((await req('POST', '/api/actions/run', { body: { id: 'apps.launch', params: { appId: 'x" & calc & "' } } })).status, 400);
  assert.equal((await req('POST', '/api/actions/run', { body: { id: 'keys.combo', params: { keys: ['WIN', 'R; calc'] } } })).status, 400);
  assert.equal((await req('POST', '/api/actions/run', { body: { id: 'process.kill', params: { pid: 4 } } })).status, 403);
  assert.equal((await req('POST', '/api/actions/run', { body: { id: 'power.plan', params: { guid: '../../etc' } } })).status, 400);
});

test('path traversal en estáticos', async () => {
  for (const p of ['/../src/cli.js', '/%2e%2e/%2e%2e/package.json', '/.git/config', '/..%5c..%5cagent%5cpackage.json']) {
    const r = await req('GET', p, { raw: true });
    assert.notEqual(r.status, 200, p);
  }
  const idx = await req('GET', '/', { raw: true });
  assert.equal(idx.status, 200);
});

test('asistente local y diagnóstico', async () => {
  const a = await req('POST', '/api/assistant', { body: { text: '¿Cómo está la RAM?' } });
  assert.equal(a.status, 200);
  assert.match(a.body.reply, /RAM al/);
  const d = await req('GET', '/api/diagnostics');
  assert.equal(d.status, 200);
  assert.equal(typeof d.body.health.score, 'number');
});

test('auditoría íntegra y registra los eventos', async () => {
  const log = fs.readFileSync(path.join(DATA, 'logs', 'audit.jsonl'), 'utf8');
  assert.match(log, /pair\.success/);
  assert.match(log, /pair\.fail/);
  assert.match(log, /action\.confirm\.requested/);
});

test('fuerza bruta: bloqueo progresivo de /api/auth/session', async () => {
  const saved = token; token = null;
  let last;
  for (let i = 0; i < 8; i++) last = await req('POST', '/api/auth/session', { body: { deviceId, nonce: 'AAAAAAAAAAAAAAAAAAAAAAAA', signature: 'AAAA' } });
  assert.equal(last.status, 429);
  token = saved;
});

test('revocación inmediata', async () => {
  const r = spawn(process.execPath, ['src/cli.js', 'revoke', deviceId], { cwd: ROOT, env: { ...process.env, BREPO_DATA: DATA } });
  await new Promise((res) => r.on('exit', res));
  let s;
  for (let i = 0; i < 20; i++) { s = await req('GET', '/api/telemetry'); if (s.status === 401) break; await new Promise((x) => setTimeout(x, 300)); }
  assert.equal(s.status, 401);
});
