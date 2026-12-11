// Servidor HTTPS de BrepoDeck: API + PWA estática + streaming de eventos.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ROOT } from './paths.js';
import { isAllowedRemote, normalizeIp, allowedHostHeaders, allowedOrigins, lanAddresses } from './net/hosts.js';
import { RateLimiter, Lockout } from './security/ratelimit.js';
import { validate, ValidationError, ID, B64URL } from './security/validate.js';
import { AuthError } from './security/auth.js';
import { SCOPES } from './security/scopes.js';
import { isCritical, listPowerPlans } from './actions/registry.js';
import { recommendations } from './diagnostics/advisor.js';
import { weather, geocode } from './integrations/weather.js';
import { cryptoQuotes, stockQuotes, chart, RANGE_KEYS } from './integrations/markets.js';
import { resolve as assistantResolve } from './assistant/intents.js';

import { VERSION } from './version.js';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; this.expose = true; } }

export function createServer(ctx) {
  const { config, auth, audit, telemetry, diagnostics, alerts, registry, apps, macros, rgb, calendar, settings, ui, usb, mixer } = ctx;
  const port = config.port;

  const ipLimiter = new RateLimiter({ capacity: 80, perSecond: 40 });
  const authLimiter = new RateLimiter({ capacity: 20, perSecond: 20 / 60 });
  const actionLimiter = new RateLimiter({ capacity: 15, perSecond: 5 });
  const lockout = new Lockout({ freeAttempts: 5 });

  let hostAllow = allowedHostHeaders(port);
  let originAllow = allowedOrigins(port);
  setInterval(() => { hostAllow = allowedHostHeaders(port); originAllow = allowedOrigins(port); }, 15e3).unref();

  const streams = new Set();
  let currentProfile = null;

  // ───────────────────────── utilidades ─────────────────────────
  function securityHeaders(res) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()');
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self'", "style-src 'self'", "style-src-attr 'unsafe-inline'", "img-src 'self' data: blob: https://*:" + port,
      `connect-src 'self' https://*:${port}`, "font-src 'self'", "object-src 'none'", "base-uri 'none'",
      "frame-ancestors 'none'", "form-action 'none'", "manifest-src 'self'", "worker-src 'self'", "media-src 'none'",
    ].join('; '));
  }

  function cors(req, res) {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (!originAllow.has(origin)) return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
    return true;
  }

  const json = (res, status, body) => {
    const s = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(s);
  };

  function readBody(req, max = 32 * 1024) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return reject(new HttpError(415, 'Content-Type debe ser application/json'));
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) { reject(new HttpError(413, 'Solicitud demasiado grande')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new HttpError(400, 'JSON inválido')); }
      });
      req.on('error', reject);
    });
  }

  const endpoints = () => [`https://localhost:${port}`, ...lanAddresses().map((a) => `https://${a.ip}:${port}`)];

  function requireScope(device, scope) {
    if (scope && !device.scopes.includes(scope)) throw new HttpError(403, `Permiso requerido: ${scope}`);
  }

  // ───────────────────────── ejecución de acciones ─────────────────────────
  async function executeAction({ device, ip }, id, rawParams) {
    const action = registry[id];
    if (!action) throw new HttpError(404, 'Acción desconocida');
    requireScope(device, action.scope);
    if (!actionLimiter.take(device.id)) throw new HttpError(429, 'Demasiadas acciones seguidas');
    const params = action.params ? validate(action.params, rawParams ?? {}, 'params') : validate({}, rawParams ?? {}, 'params');
    if (isCritical(action, params)) {
      const confirm = auth.requestConfirm(device, id, params, action.summary(params));
      audit.write({ event: 'action.confirm.requested', actor: device.id, ip, detail: { id, params } });
      return { status: 202, body: { confirm } };
    }
    return { status: 200, body: await runAction(device, ip, action, params) };
  }

  async function runAction(device, ip, action, params) {
    try {
      const result = await action.run(params);
      audit.write({ event: 'action.run', actor: device.id, ip, detail: { id: action.id, params } });
      return { ok: true, result: typeof result === 'string' || typeof result === 'number' ? result : null };
    } catch (e) {
      audit.write({ event: 'action.run', actor: device.id, ip, ok: false, detail: { id: action.id, params, error: e.message } });
      throw new HttpError(502, `No se pudo ejecutar: ${e.message}`);
    }
  }

  // ───────────────────────── rutas ─────────────────────────
  const routes = [];
  const route = (method, pattern, opts, handler) => routes.push({ method, pattern, ...opts, handler });

  route('GET', '/api/hello', { public: true }, () => ({ agentId: config.agentId, version: VERSION, pairing: auth.pairingOpen, app: 'brepodeck' }));

  route('POST', '/api/pair', { public: true, limiter: 'auth' }, async ({ body, ip }) => {
    const b = validate({
      method: { type: 'string', enum: ['qr', 'pin'] }, secret: { type: 'string', maxLen: 64, pattern: /^[A-Za-z0-9_-]{6,64}$/ },
      deviceName: { type: 'string', maxLen: 40, minLen: 1, pattern: /^[\p{L}\p{N} ._()-]{1,40}$/u },
      publicJwk: { type: 'object', props: { kty: { type: 'string', enum: ['EC'] }, crv: { type: 'string', enum: ['P-256'] }, x: B64URL(64), y: B64URL(64), ext: { type: 'boolean', optional: true }, key_ops: { type: 'array', optional: true, maxItems: 2, items: { type: 'string', enum: ['verify'] } } } },
    }, body);
    const d = auth.pair(b, ip);
    return { deviceId: d.id, agentId: config.agentId, hostName: telemetry.static?.machine?.host ?? null, caFingerprint: ctx.pki.caFingerprint, endpoints: endpoints(), scopes: d.scopes };
  });

  route('POST', '/api/auth/challenge', { public: true, limiter: 'auth' }, async ({ body }) => auth.challenge(validate({ deviceId: ID }, body).deviceId));

  route('POST', '/api/auth/session', { public: true, limiter: 'auth', lockout: true }, async ({ body, ip }) => {
    const b = validate({ deviceId: ID, nonce: B64URL(64), signature: B64URL(128) }, body);
    const s = auth.createSession(b, ip);
    audit.write({ event: 'auth.session', actor: b.deviceId, ip });
    return { ...s, endpoints: endpoints() };
  });

  route('POST', '/api/auth/logout', {}, async ({ authn }) => { auth.logout(authn.tokenHash); return { ok: true }; });

  route('GET', '/api/bootstrap', {}, async ({ authn }) => {
    const d = authn.device;
    return {
      version: VERSION, agentId: config.agentId, device: auth.publicDevice(d), scopeInfo: SCOPES,
      host: telemetry.last?.host ?? { name: telemetry.static?.machine?.host }, machine: telemetry.static,
      actions: Object.values(registry).filter((a) => d.scopes.includes(a.scope)).map((a) => ({ id: a.id, title: a.title, group: a.group, icon: a.icon, critical: typeof a.critical === 'function' ? 'dynamic' : !!a.critical, params: a.params ? Object.keys(a.params) : [] })),
      macros: d.scopes.includes('deck:run') ? macros.list() : [],
      fanProfiles: d.scopes.includes('fans:control') ? (config.fanProfiles ?? []).map((f) => f.name) : [],
      settings: settings.data, ui: ui.data, endpoints: endpoints(), profile: currentProfile,
      features: { lhm: telemetry.lhmAvailable, fps: telemetry.last?.sources?.fps ?? (ctx.fps?.available ? 'etw' : null), usb: usb.available, usbDevices: usb.devices },
    };
  });

  route('GET', '/api/telemetry', { scope: 'telemetry:read' }, () => telemetry.last ?? {});
  route('GET', '/api/telemetry/history', { scope: 'telemetry:read' }, ({ query }) => {
    const keys = (query.get('keys') ?? '').split(',').filter(Boolean).slice(0, 12);
    const range = query.get('range') === 'coarse' ? 'coarse' : 'fine';
    return Object.fromEntries(keys.map((k) => [k, telemetry.history(k, range)]).filter(([, v]) => v));
  });

  route('GET', '/api/diagnostics', { scope: 'diagnostics:read' }, async () => ({
    ...(await recommendations({ telemetry, diagnostics, profile: currentProfile })), alerts: alerts.list(50),
  }));
  route('GET', '/api/alerts', { scope: 'diagnostics:read' }, () => alerts.list(100));
  route('POST', '/api/alerts/ack', { scope: 'diagnostics:read' }, ({ body }) => {
    const b = validate({ id: { ...ID, optional: true }, all: { type: 'boolean', optional: true } }, body);
    if (b.all) alerts.ackAll(); else if (b.id) alerts.ack(b.id);
    return { ok: true };
  });

  route('GET', '/api/actions', {}, ({ authn }) => Object.values(registry).filter((a) => authn.device.scopes.includes(a.scope)).map((a) => ({ id: a.id, title: a.title, group: a.group, icon: a.icon })));
  route('POST', '/api/actions/run', {}, async ({ body, authn, ip, res }) => {
    const b = validate({ id: ID, params: { type: 'object', optional: true, any: true, maxBytes: 2048 } }, body);
    const r = await executeAction({ device: authn.device, ip }, b.id, b.params);
    res.statusCode = r.status;
    return r.body;
  });
  route('POST', '/api/actions/confirm', {}, async ({ body, authn, ip }) => {
    const b = validate({ id: ID, signature: B64URL(128) }, body);
    const c = auth.consumeConfirm(authn.device, b);
    const action = registry[c.actionId];
    requireScope(authn.device, action.scope);
    audit.write({ event: 'action.confirmed', actor: authn.device.id, ip, detail: { id: c.actionId } });
    return runAction(authn.device, ip, action, c.params);
  });

  route('GET', '/api/apps', { scope: 'apps:launch' }, () => ({ scannedAt: apps.scannedAt, items: apps.publicList() }));
  route('POST', '/api/apps/rescan', { scope: 'apps:launch' }, async () => ({ count: await apps.scan() }));
  route('GET', /^\/api\/apps\/([\w-]{1,40})\/image$/, { scope: 'apps:launch', raw: true }, async ({ match, res }) => {
    const img = await apps.image(match[1]);
    if (!img) throw new HttpError(404, 'Sin imagen');
    res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'private, max-age=86400' });
    res.end(img.data);
  });

  route('GET', '/api/audio', { scope: 'media:control' }, () => mixer.list());
  route('GET', /^\/api\/audio\/icon\/([a-z0-9._ %-]{1,80})$/, { scope: 'media:control', raw: true }, async ({ match, res }) => {
    const png = await mixer.icon(decodeURIComponent(match[1]));
    if (!png) throw new HttpError(404, 'Sin icono');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' });
    res.end(png);
  });
  route('GET', '/api/power/plans', { scope: 'fans:control' }, () => listPowerPlans());
  route('GET', '/api/rgb/profiles', { scope: 'rgb:control' }, async () => {
    try { return { available: true, profiles: await rgb.profiles() }; } catch (e) { return { available: false, profiles: [], error: 'OpenRGB no está en ejecución con el servidor SDK activo' }; }
  });

  route('GET', '/api/weather', { scope: 'widgets:read' }, () => weather(settings.data.weather));
  route('GET', '/api/weather/geocode', { scope: 'ui:write' }, ({ query }) => {
    const q = (query.get('q') ?? '').slice(0, 60);
    if (q.length < 2) throw new HttpError(400, 'Consulta demasiado corta');
    return geocode(q);
  });

  route('GET', '/api/markets/quotes', { scope: 'widgets:read' }, async () => {
    const m = settings.data.markets;
    const [c, s] = await Promise.allSettled([cryptoQuotes(m.crypto, m.vs), stockQuotes(m.stocks)]);
    return { crypto: c.status === 'fulfilled' ? c.value : [], stocks: s.status === 'fulfilled' ? s.value : [], errors: [c, s].filter((x) => x.status === 'rejected').map((x) => x.reason.message), ts: Date.now() };
  });
  route('GET', '/api/markets/chart', { scope: 'widgets:read' }, ({ query }) => {
    const kind = query.get('kind') === 'crypto' ? 'crypto' : 'stock';
    const id = query.get('id') ?? '';
    const range = query.get('range') ?? '1D';
    if (!/^[A-Za-z0-9^.=-]{1,40}$/.test(id) || !RANGE_KEYS.includes(range)) throw new HttpError(400, 'Parámetros inválidos');
    return chart(kind, id, range, settings.data.markets.vs);
  });

  route('GET', '/api/calendar', { scope: 'widgets:read' }, ({ query }) => {
    const from = Number(query.get('from')) || Date.now() - 86400e3;
    const to = Math.min(Number(query.get('to')) || Date.now() + 14 * 86400e3, from + 62 * 86400e3);
    return calendar.events(from, to);
  });
  route('POST', '/api/calendar', { scope: 'calendar:write' }, ({ body, authn, ip }) => {
    const b = validate({
      id: { ...ID, optional: true }, title: { type: 'string', minLen: 1, maxLen: 120 }, start: { type: 'string', maxLen: 40 }, end: { type: 'string', maxLen: 40, optional: true },
      allDay: { type: 'boolean', optional: true }, location: { type: 'string', maxLen: 120, optional: true }, color: { type: 'string', pattern: /^#[0-9a-f]{6}$/i, optional: true },
      remind: { type: 'integer', min: 0, max: 1440, optional: true },
    }, body);
    const ev = calendar.upsert(b);
    audit.write({ event: 'calendar.upsert', actor: authn.device.id, ip, detail: { id: ev.id } });
    return ev;
  });
  route('DELETE', /^\/api\/calendar\/([\w-]{1,40})$/, { scope: 'calendar:write' }, ({ match, authn, ip }) => {
    audit.write({ event: 'calendar.delete', actor: authn.device.id, ip, detail: { id: match[1] } });
    return { ok: calendar.remove(match[1]) };
  });

  route('GET', '/api/settings', {}, () => settings.data);
  route('PUT', '/api/settings', { scope: 'ui:write' }, ({ body, authn, ip }) => {
    const s = settings.update(body);
    audit.write({ event: 'settings.update', actor: authn.device.id, ip, detail: { keys: Object.keys(body) } });
    return s;
  });
  route('GET', '/api/ui', {}, () => ui.data ?? {});
  route('PUT', '/api/ui', { scope: 'ui:write', maxBody: 96 * 1024 }, ({ body }) => {
    const b = validate({ ui: { type: 'object', any: true, maxBytes: 90 * 1024 } }, body);
    ui.save(b.ui);
    return { ok: true };
  });

  route('POST', '/api/assistant', {}, async ({ body, authn, ip, res }) => {
    const b = validate({ text: { type: 'string', maxLen: 300 } }, body);
    const r = assistantResolve(b.text, { telemetry, apps, macros, diagnostics });
    audit.write({ event: 'assistant.query', actor: authn.device.id, ip, detail: { action: r.action?.id ?? null } });
    if (r.profile) setProfile(r.profile, 'assistant');
    if (!r.action) return r;
    try {
      const out = await executeAction({ device: authn.device, ip }, r.action.id, r.action.params);
      res.statusCode = out.status;
      return { ...r, ...out.body };
    } catch (e) {
      return { reply: e.status === 403 ? `No tengo permiso para eso en este dispositivo (${e.message}).` : e.message };
    }
  });

  route('GET', '/api/devices', { scope: 'admin' }, () => ({ devices: auth.listDevices(), sessions: auth.activeSessions() }));
  route('GET', '/api/audit', { scope: 'admin' }, () => audit.tail(200));

  // ── Streaming (fetch + text/event-stream; permite cabecera Authorization) ──
  route('GET', '/api/stream', { raw: true }, ({ authn, res, req }) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const client = { res, device: authn.device, tokenHash: authn.tokenHash, exp: authn.session.exp };
    streams.add(client);
    telemetry.setActive(true);
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    client.send = send;
    send('hello', { profile: currentProfile, ts: Date.now() });
    if (telemetry.last && can(client, 'telemetry:read')) send('telemetry', telemetry.last);
    const ka = setInterval(() => {
      if (Date.now() > client.exp) { res.end(); return; }
      res.write(': ka\n\n');
    }, 15e3);
    req.on('close', () => { clearInterval(ka); streams.delete(client); if (!streams.size) setTimeout(() => !streams.size && telemetry.setActive(false), 30e3); });
  });

  const can = (c, scope) => c.device.scopes.includes(scope);
  const broadcast = (event, data, scope) => { for (const c of streams) if (!scope || can(c, scope)) c.send(event, data); };

  let lastTelemetrySent = 0;
  telemetry.on('snapshot', (s) => {
    if (Date.now() - lastTelemetrySent < 800) return;
    lastTelemetrySent = Date.now();
    broadcast('telemetry', s, 'telemetry:read');
  });
  alerts.on('alert', (a) => broadcast('alert', a, 'diagnostics:read'));
  auth.on('revoked', (deviceId) => { for (const c of streams) if (c.device.id === deviceId) { c.send('revoked', {}); c.res.end(); } });
  auth.on('scopes', (deviceId) => { for (const c of streams) if (c.device.id === deviceId) { c.send('reload', {}); c.res.end(); } });

  // ── Perfil automático según la app en primer plano ──
  function setProfile(p, reason) {
    if (p === currentProfile) return;
    currentProfile = p;
    broadcast('profile', { profile: p, reason });
  }
  telemetry.on('snapshot', (s) => {
    if (!settings.data.autoProfileEnabled || !s.fg?.name) return;
    const name = s.fg.name.toLowerCase();
    const rule = settings.data.autoProfiles.find((r) => r.match.toLowerCase().split('|').includes(name));
    if (rule) return setProfile(rule.profile, `${s.fg.name} en primer plano`);
    if (settings.data.gamingOnFps && s.fps?.fps > 0 && s.fps.app?.toLowerCase().startsWith(name)) setProfile('gaming', `${s.fg.name} renderizando a ${s.fps.fps} FPS`);
  });

  // ───────────────────────── despacho ─────────────────────────
  async function handle(req, res) {
    const ip = normalizeIp(req.socket.remoteAddress);
    securityHeaders(res);

    if (!hostAllow.has((req.headers.host ?? '').toLowerCase())) { res.writeHead(421).end('Host no permitido'); return; }
    if (!ipLimiter.take(ip)) { res.writeHead(429, { 'Retry-After': '2' }).end(); return; }

    const url = new URL(req.url, `https://${req.headers.host}`);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

    if (!cors(req, res)) { json(res, 403, { error: 'Origen no permitido' }); return; }
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

    const r = routes.find((x) => x.method === req.method && (typeof x.pattern === 'string' ? x.pattern === url.pathname : x.pattern.test(url.pathname)));
    if (!r) { json(res, 404, { error: 'No encontrado' }); return; }

    try {
      if (r.limiter === 'auth' && !authLimiter.take(ip)) throw new HttpError(429, 'Demasiados intentos; espera un momento');
      const blocked = r.lockout ? lockout.blockedFor(ip) : 0;
      if (blocked) throw new HttpError(429, `Bloqueado temporalmente (${Math.ceil(blocked / 1000)} s) por intentos fallidos`);

      let authn = null;
      if (!r.public) {
        authn = auth.authenticate(req.headers.authorization, ip);
        requireScope(authn.device, r.scope);
      }
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req, r.maxBody) : null;
      const match = typeof r.pattern === 'string' ? null : r.pattern.exec(url.pathname);
      const out = await r.handler({ req, res, body, query: url.searchParams, ip, authn, match });
      if (r.lockout) lockout.success(ip);
      if (!r.raw) json(res, res.statusCode && res.statusCode !== 200 ? res.statusCode : 200, out ?? { ok: true });
    } catch (e) {
      if (e instanceof AuthError && r.lockout) {
        lockout.fail(ip);
        audit.write({ event: 'auth.denied', ip, ok: false, detail: { path: url.pathname, reason: e.message } });
      }
      const status = e.status ?? 500;
      if (status >= 500 && !e.expose) console.error(`[api] ${req.method} ${url.pathname}:`, e);
      if (!res.headersSent) json(res, status, { error: e.expose || e instanceof ValidationError ? e.message : 'Error interno' });
      else res.end();
    }
  }

  // ── Archivos estáticos de la PWA ──
  const etags = new Map();
  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400).end(); return; }
    if (rel === '/') rel = '/index.html';
    if (rel.includes('\0') || rel.split('/').some((seg) => seg.startsWith('.'))) { res.writeHead(404).end(); return; }
    const file = path.normalize(path.join(WEB_ROOT, rel));
    if (!file.startsWith(WEB_ROOT + path.sep)) { res.writeHead(404).end(); return; }
    if (rel === '/brepodeck-ca.crt') { res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert' }); res.end(ctx.pki.caDer); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('No encontrado'); return; }
      const tag = `"${st.size.toString(36)}-${st.mtimeMs.toString(36)}"`;
      etags.set(file, tag);
      if (req.headers['if-none-match'] === tag) { res.writeHead(304).end(); return; }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', ETag: tag,
        'Cache-Control': 'no-cache', ...(rel === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
  }

  const server = https.createServer({
    key: ctx.pki.key, cert: ctx.pki.cert, minVersion: 'TLSv1.2',
    ciphers: 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305',
    honorCipherOrder: true, requestTimeout: 30e3, headersTimeout: 15e3, keepAliveTimeout: 65e3,
  }, (req, res) => handle(req, res).catch((e) => { console.error(e); try { res.writeHead(500).end(); } catch { /* */ } }));
  server.on('connection', (sock) => { if (!isAllowedRemote(sock.remoteAddress)) sock.destroy(); });
  server.on('tlsClientError', () => { /* sondas/escaneos: ignorar */ });
  server.maxConnections = 64;

  server.updateCert = (pki) => { ctx.pki = pki; server.setSecureContext({ key: pki.key, cert: pki.cert }); };
  server.streams = streams;
  server.setProfile = setProfile;
  return server;
}

