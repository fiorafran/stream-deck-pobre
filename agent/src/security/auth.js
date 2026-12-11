// Emparejamiento (QR/PIN), autenticación por desafío firmado, sesiones y confirmaciones críticas.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { dataPath } from '../paths.js';
import { readJson, writeJson } from '../util/jsonstore.js';
import { DEFAULT_SCOPES } from './scopes.js';

const PAIR_WINDOW_MS = 180e3;
const PIN_MAX_ATTEMPTS = 5;
const CHALLENGE_TTL = 60e3;
const SESSION_TTL = 15 * 60e3;
const CONFIRM_TTL = 30e3;
const MAX_SESSIONS_PER_DEVICE = 3;

const rnd = (n = 32) => crypto.randomBytes(n).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(String(a)), sha(String(b)));
export const hashParams = (p) => crypto.createHash('sha256').update(canonical(p ?? {})).digest('hex');

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export class AuthError extends Error {
  constructor(msg, status = 401) { super(msg); this.status = status; this.expose = true; }
}

export class Auth extends EventEmitter {
  #file = dataPath('devices.json');
  #devices = [];
  #pairing = null;
  #challenges = new Map();
  #sessions = new Map(); // sha256(token) -> session
  #confirms = new Map();

  constructor({ agentId, audit }) {
    super();
    this.agentId = agentId;
    this.audit = audit;
    this.#load();
    // Cambios hechos por la CLI con el agente en marcha (p. ej. revocar) se aplican al instante.
    fs.watchFile(this.#file, { interval: 2000 }, () => this.#load(true));
    setInterval(() => this.#gc(), 30e3).unref();
  }

  // ───────────── dispositivos ─────────────
  #load(fromWatch = false) {
    const before = new Map(this.#devices.map((d) => [d.id, d]));
    this.#devices = readJson(this.#file, { devices: [] }).devices;
    if (fromWatch) {
      for (const d of this.#devices) {
        const old = before.get(d.id);
        if (d.revoked && old && !old.revoked) this.#dropSessions(d.id, 'revocado (CLI)');
        if (old && JSON.stringify(old.scopes) !== JSON.stringify(d.scopes)) this.emit('scopes', d.id);
      }
      for (const id of before.keys()) if (!this.#devices.some((d) => d.id === id)) this.#dropSessions(id, 'eliminado');
    }
  }

  #save() { writeJson(this.#file, { devices: this.#devices }); }
  device(id) { return this.#devices.find((d) => d.id === id && !d.revoked); }
  listDevices() { return this.#devices.map(({ publicJwk, ...d }) => d); }

  revoke(id, actor = 'console') {
    const d = this.#devices.find((x) => x.id === id);
    if (!d || d.revoked) return false;
    d.revoked = true; d.revokedAt = new Date().toISOString();
    this.#save();
    this.#dropSessions(id, 'revocado');
    this.audit.write({ event: 'device.revoke', actor, detail: { deviceId: id, name: d.name } });
    return true;
  }

  setScopes(id, scopes, actor = 'console') {
    const d = this.#devices.find((x) => x.id === id);
    if (!d) return false;
    d.scopes = [...new Set(scopes)];
    this.#save();
    this.emit('scopes', id);
    this.audit.write({ event: 'device.scopes', actor, detail: { deviceId: id, scopes: d.scopes } });
    return true;
  }

  #dropSessions(deviceId, reason) {
    for (const [h, s] of this.#sessions) if (s.deviceId === deviceId) this.#sessions.delete(h);
    this.emit('revoked', deviceId, reason);
  }

  // ───────────── emparejamiento ─────────────
  startPairing() {
    this.#pairing = {
      token: rnd(32),
      pin: String(crypto.randomInt(0, 1e6)).padStart(6, '0'),
      expires: Date.now() + PAIR_WINDOW_MS,
      attempts: 0,
    };
    this.audit.write({ event: 'pair.window.open', actor: 'console' });
    this.emit('pairing', true);
    return { ...this.#pairing, ttl: PAIR_WINDOW_MS };
  }

  cancelPairing(reason = 'cancelado') {
    if (!this.#pairing) return;
    this.#pairing = null;
    this.audit.write({ event: 'pair.window.close', detail: { reason } });
    this.emit('pairing', false);
  }

  get pairingOpen() {
    if (this.#pairing && this.#pairing.expires < Date.now()) this.cancelPairing('expirado');
    return !!this.#pairing;
  }

  pair({ method, secret, deviceName, publicJwk }, ip) {
    if (!this.pairingOpen) throw new AuthError('No hay ninguna ventana de emparejamiento abierta en el PC', 403);
    const p = this.#pairing;
    const ok = method === 'qr' ? safeEq(secret, p.token) : safeEq(secret, p.pin);
    if (!ok) {
      p.attempts++;
      this.audit.write({ event: 'pair.fail', ip, ok: false, detail: { method, attempts: p.attempts } });
      if (p.attempts >= PIN_MAX_ATTEMPTS) this.cancelPairing('demasiados intentos');
      throw new AuthError('Código de emparejamiento incorrecto', 401);
    }
    let key;
    try {
      if (publicJwk.kty !== 'EC' || publicJwk.crv !== 'P-256') throw new Error();
      key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: publicJwk.x, y: publicJwk.y }, format: 'jwk' });
    } catch { throw new AuthError('Clave pública inválida', 400); }
    const jwk = key.export({ format: 'jwk' });
    const device = {
      id: `dev_${rnd(12)}`, name: deviceName, publicJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
      keyFingerprint: crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16),
      scopes: [...DEFAULT_SCOPES], createdAt: new Date().toISOString(), lastSeenAt: null, lastIp: ip, revoked: false,
    };
    this.#devices.push(device);
    this.#save();
    this.cancelPairing('completado');
    this.audit.write({ event: 'pair.success', actor: device.id, ip, detail: { name: deviceName, method, keyFingerprint: device.keyFingerprint } });
    this.emit('paired', device);
    return device;
  }

  // ───────────── autenticación ─────────────
  challenge(deviceId) {
    // Se emite aunque el dispositivo no exista (no revela qué ids son válidos).
    const nonce = rnd(32);
    this.#challenges.set(nonce, { deviceId, exp: Date.now() + CHALLENGE_TTL });
    return { nonce, agentId: this.agentId, expiresIn: CHALLENGE_TTL / 1000 };
  }

  /** Firma sobre «BREPO-<tipo>-v1|…». Acepta también el prefijo del nombre anterior (NEXO-) para clientes aún no recargados. */
  #verifyTagged(device, kind, tail, sig) {
    return this.#verifySig(device, `BREPO-${kind}-v1|${tail}`, sig) || this.#verifySig(device, `NEXO-${kind}-v1|${tail}`, sig);
  }

  #verifySig(device, message, signatureB64u) {
    try {
      const key = crypto.createPublicKey({ key: device.publicJwk, format: 'jwk' });
      return crypto.verify('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureB64u, 'base64url'));
    } catch { return false; }
  }

  createSession({ deviceId, nonce, signature }, ip) {
    const ch = this.#challenges.get(nonce);
    this.#challenges.delete(nonce); // un solo uso, pase lo que pase
    const device = this.device(deviceId);
    if (!ch || ch.exp < Date.now() || ch.deviceId !== deviceId || !device) throw new AuthError('Autenticación fallida');
    const tail = `${this.agentId}|${deviceId}|${nonce}`;
    if (!this.#verifyTagged(device, 'AUTH', tail, signature)) throw new AuthError('Autenticación fallida');

    const mine = [...this.#sessions.entries()].filter(([, s]) => s.deviceId === deviceId).sort((a, b) => a[1].created - b[1].created);
    while (mine.length >= MAX_SESSIONS_PER_DEVICE) this.#sessions.delete(mine.shift()[0]);

    const token = rnd(32);
    const session = { id: rnd(8), deviceId, ip, created: Date.now(), exp: Date.now() + SESSION_TTL };
    this.#sessions.set(sha(token).toString('hex'), session);
    device.lastSeenAt = new Date().toISOString(); device.lastIp = ip;
    this.#save();
    return { token, expiresIn: SESSION_TTL / 1000, device: this.publicDevice(device) };
  }

  publicDevice(d) { return { id: d.id, name: d.name, scopes: d.scopes, createdAt: d.createdAt }; }

  /** Devuelve {session, device} o lanza AuthError. La sesión está ligada a la IP de origen. */
  authenticate(authHeader, ip) {
    const m = /^Bearer ([A-Za-z0-9_-]{20,80})$/.exec(authHeader ?? '');
    if (!m) throw new AuthError('No autenticado');
    const h = sha(m[1]).toString('hex');
    const s = this.#sessions.get(h);
    if (!s || s.exp < Date.now() || s.ip !== ip) throw new AuthError('Sesión inválida o expirada');
    const device = this.device(s.deviceId);
    if (!device) { this.#sessions.delete(h); throw new AuthError('Dispositivo revocado'); }
    return { session: s, device, tokenHash: h };
  }

  logout(tokenHash) { this.#sessions.delete(tokenHash); }
  activeSessions() { return [...this.#sessions.values()].map(({ id, deviceId, ip, created, exp }) => ({ id, deviceId, ip, created, exp })); }

  // ───────────── confirmación de operaciones críticas ─────────────
  requestConfirm(device, actionId, params, summary) {
    const c = { id: rnd(12), nonce: rnd(24), deviceId: device.id, actionId, params, paramsHash: hashParams(params), summary, exp: Date.now() + CONFIRM_TTL };
    this.#confirms.set(c.id, c);
    return { id: c.id, nonce: c.nonce, actionId, paramsHash: c.paramsHash, summary, expiresIn: CONFIRM_TTL / 1000 };
  }

  consumeConfirm(device, { id, signature }) {
    const c = this.#confirms.get(id);
    this.#confirms.delete(id);
    if (!c || c.exp < Date.now() || c.deviceId !== device.id) throw new AuthError('Confirmación caducada o inválida', 403);
    const tail = `${this.agentId}|${device.id}|${c.id}|${c.nonce}|${c.actionId}|${c.paramsHash}`;
    if (!this.#verifyTagged(device, 'CONFIRM', tail, signature)) throw new AuthError('Firma de confirmación inválida', 403);
    return c;
  }

  #gc() {
    const now = Date.now();
    for (const [k, v] of this.#challenges) if (v.exp < now) this.#challenges.delete(k);
    for (const [k, v] of this.#sessions) if (v.exp < now) this.#sessions.delete(k);
    for (const [k, v] of this.#confirms) if (v.exp < now) this.#confirms.delete(k);
    this.pairingOpen; // expira ventana si toca
  }
}
