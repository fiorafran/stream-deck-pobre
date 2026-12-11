// Cliente del agente: descubrimiento automático (USB → IPs conocidas → escaneo de subred),
// emparejamiento, sesión por firma, peticiones autenticadas y stream de eventos con reconexión.
import { local } from './util.js';
import { keystore, generateDeviceKey, signText } from './keystore.js';

const PORT = 8443;
const ok = (r) => r.ok ? r.json() : r.json().catch(() => ({})).then((j) => { const e = new Error(j.error || `HTTP ${r.status}`); e.status = r.status; throw e; });

async function probe(base, timeout = 1800) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  const t0 = performance.now();
  try {
    const r = await fetch(`${base}/api/hello`, { signal: ctl.signal, cache: 'no-store' });
    const j = await r.json();
    return j.app === 'brepodeck' ? { base, ...j, ms: Math.round(performance.now() - t0) } : null;
  } catch { return null; } finally { clearTimeout(t); }
}

export class Agent extends EventTarget {
  base = null; token = null; boot = null; online = false; latency = null;
  #refreshTimer = null; #streamCtl = null; #backoff = 1000; #loggingIn = null;

  get cfg() { return local.get('cfg', null); }
  set cfg(v) { local.set('cfg', v); }
  get paired() { return !!this.cfg?.deviceId; }
  get via() {
    if (!this.base) return null;
    const host = new URL(this.base).hostname;
    return host === 'localhost' || host === '127.0.0.1' ? 'usb' : 'lan';
  }

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  candidates() {
    const list = [`https://localhost:${PORT}`];
    if (location.protocol === 'https:' && location.port === String(PORT)) list.push(location.origin);
    if (location.protocol === 'http:' && location.hostname === 'localhost') list.unshift(location.origin); // tools/dev-server.mjs
    for (const e of this.cfg?.endpoints ?? []) list.push(e);
    if (this.cfg?.lastBase) list.unshift(this.cfg.lastBase);
    return [...new Set(list)];
  }

  /** Prueba todas las rutas en paralelo; prefiere USB, luego la más rápida. */
  async discover() {
    const want = this.cfg?.agentId;
    const results = (await Promise.all(this.candidates().map((b) => probe(b)))).filter((r) => r && (!want || r.agentId === want));
    if (!results.length) return null;
    results.sort((a, b) => (a.base.includes('localhost') ? -1 : 0) - (b.base.includes('localhost') ? -1 : 0) || a.ms - b.ms);
    this.base = results[0].base;
    this.latency = results[0].ms;
    return results[0];
  }

  /** Escaneo /24 de las subredes conocidas (cuando la IP del PC cambió por DHCP). */
  async scan(onProgress) {
    const prefixes = new Set();
    for (const e of [...(this.cfg?.endpoints ?? []), location.origin]) {
      const m = /^https:\/\/(\d+\.\d+\.\d+)\.\d+/.exec(e);
      if (m) prefixes.add(m[1]);
    }
    if (!prefixes.size) ['192.168.1', '192.168.0', '10.0.0'].forEach((p) => prefixes.add(p));
    const targets = [...prefixes].flatMap((p) => Array.from({ length: 254 }, (_, i) => `https://${p}.${i + 1}:${PORT}`));
    let done = 0, found = null;
    const want = this.cfg?.agentId;
    const worker = async () => {
      while (targets.length && !found) {
        const t = targets.shift();
        const r = await probe(t, 900);
        done++; onProgress?.(done, done + targets.length);
        if (r && (!want || r.agentId === want)) found = r;
      }
    };
    await Promise.all(Array.from({ length: 24 }, worker));
    if (found) { this.base = found.base; this.cfg = { ...this.cfg, lastBase: found.base }; }
    return found;
  }

  async pair({ method, secret, deviceName, base }) {
    this.base = base ?? this.base ?? location.origin;
    const pair = await generateDeviceKey();
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const r = await fetch(`${this.base}/api/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, secret, deviceName, publicJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } }),
    }).then(ok);
    this.cfg = { deviceId: r.deviceId, agentId: r.agentId, hostName: r.hostName, endpoints: r.endpoints, caFingerprint: r.caFingerprint, lastBase: this.base, pairedAt: Date.now() };
    return r;
  }

  async forget() {
    try { await this.request('POST', '/api/auth/logout'); } catch { /* */ }
    this.stopStream();
    await keystore.del('device');
    local.del('cfg');
    this.token = null;
  }

  login() {
    if (this.#loggingIn) return this.#loggingIn;
    this.#loggingIn = (async () => {
      const { deviceId, agentId } = this.cfg;
      const post = (p, body) => fetch(`${this.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(ok);
      const ch = await post('/api/auth/challenge', { deviceId });
      if (ch.agentId !== agentId) throw new Error('El PC no coincide con el emparejado (posible suplantación)');
      const signature = await signText(`BREPO-AUTH-v1|${agentId}|${deviceId}|${ch.nonce}`);
      const s = await post('/api/auth/session', { deviceId, nonce: ch.nonce, signature });
      this.token = s.token;
      this.cfg = { ...this.cfg, endpoints: s.endpoints, lastBase: this.base };
      clearTimeout(this.#refreshTimer);
      this.#refreshTimer = setTimeout(() => this.login().catch(() => {}), Math.max(30, s.expiresIn - 90) * 1000);
      return s;
    })().finally(() => { this.#loggingIn = null; });
    return this.#loggingIn;
  }

  async request(method, path, body, { retry = true, blob = false } = {}) {
    if (!this.base) throw new Error('Sin conexión con el PC');
    const res = await fetch(`${this.base}${path}`, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).catch((e) => { this.#setOnline(false); throw e; });
    if (res.status === 401 && retry) { await this.login(); return this.request(method, path, body, { retry: false, blob }); }
    if (blob) { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.blob(); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) { const e = new Error(j.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
    return res.status === 202 ? { ...j, __status: 202 } : j;
  }

  get(p) { return this.request('GET', p); }
  post(p, b = {}) { return this.request('POST', p, b); }
  put(p, b) { return this.request('PUT', p, b); }
  del(p) { return this.request('DELETE', p); }

  /** Ejecuta una acción; si es crítica, pide confirmación a la UI (hold-to-confirm) y la firma. */
  async action(id, params, { confirmUi } = {}) {
    const r = await this.post('/api/actions/run', params ? { id, params } : { id });
    if (r.__status !== 202) return r;
    const c = r.confirm;
    if (!confirmUi || !(await confirmUi(c))) return { cancelled: true };
    return this.confirm(c);
  }

  async confirm(c) {
    const { deviceId, agentId } = this.cfg;
    const signature = await signText(`BREPO-CONFIRM-v1|${agentId}|${deviceId}|${c.id}|${c.nonce}|${c.actionId}|${c.paramsHash}`);
    return this.post('/api/actions/confirm', { id: c.id, signature });
  }

  #setOnline(v) {
    if (v === this.online) return;
    this.online = v;
    this.#emit('online', v);
  }

  /** Stream de eventos (fetch + ReadableStream) con reconexión exponencial y re-descubrimiento. */
  async startStream() {
    this.stopStream();
    const ctl = new AbortController();
    this.#streamCtl = ctl;
    try {
      const res = await fetch(`${this.base}/api/stream`, { headers: { Authorization: `Bearer ${this.token}` }, signal: ctl.signal, cache: 'no-store' });
      if (res.status === 401) { await this.login(); return this.startStream(); }
      if (!res.ok) throw new Error(`stream ${res.status}`);
      this.#setOnline(true); this.#backoff = 1000;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          let ev = 'message', data = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event: ')) ev = line.slice(7);
            else if (line.startsWith('data: ')) data += line.slice(6);
          }
          if (!data) continue;
          try { this.#emit(`ev:${ev}`, JSON.parse(data)); } catch { /* */ }
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      if (e.status === 401 || /autentic|revocad/i.test(e.message)) { this.#emit('auth-failed', e); return; }
    }
    if (ctl.signal.aborted) return;
    this.#setOnline(false);
    setTimeout(() => this.reconnect(), this.#backoff);
    this.#backoff = Math.min(15000, this.#backoff * 1.7);
  }

  async reconnect() {
    if (document.hidden) return;
    const found = await this.discover();
    if (!found) { setTimeout(() => this.reconnect(), this.#backoff); this.#backoff = Math.min(15000, this.#backoff * 1.7); return; }
    try { await this.login(); this.startStream(); this.#emit('reconnected', this.base); } catch (e) {
      if (e.status === 401) this.#emit('auth-failed', e); else setTimeout(() => this.reconnect(), this.#backoff);
    }
  }

  stopStream() { this.#streamCtl?.abort(); this.#streamCtl = null; }

  async image(path) {
    const b = await this.request('GET', path, undefined, { blob: true });
    return URL.createObjectURL(b);
  }
}

export const agent = new Agent();
