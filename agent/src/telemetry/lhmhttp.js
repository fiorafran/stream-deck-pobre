// LibreHardwareMonitor ≥ 0.9.5 ya no publica WMI: se lee su servidor web local (sólo 127.0.0.1, con autenticación).
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

export function findLhmExe(configured) {
  const cands = [configured];
  const pk = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
  if (pk && fs.existsSync(pk)) for (const d of fs.readdirSync(pk)) if (/^LibreHardwareMonitor\./i.test(d)) cands.push(path.join(pk, d, 'LibreHardwareMonitor.exe'));
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) if (base) cands.push(path.join(base, 'LibreHardwareMonitor', 'LibreHardwareMonitor.exe'));
  return cands.find((c) => c && fs.existsSync(c)) ?? null;
}

/** GET http://127.0.0.1:<port>/data.json con Basic auth. Nunca sigue redirecciones ni sale de loopback. */
export function fetchLhmJson({ port = 8085, user, pass } = {}, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const headers = user ? { Authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') } : {};
    const req = http.get({ host: '127.0.0.1', port, path: '/data.json', headers, timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`LHM HTTP ${res.statusCode}`)); return; }
      let body = ''; res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 8e6) req.destroy(new Error('respuesta demasiado grande')); });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('LHM: tiempo agotado')));
    req.on('error', reject);
  });
}

/** Credenciales actuales desde LibreHardwareMonitor.config (sólo legible por este usuario). */
export function readLhmSettings(exe) {
  const cfg = exe && exe.replace(/\.exe$/i, '.config');
  if (!cfg || !fs.existsSync(cfg)) return null;
  const xml = fs.readFileSync(cfg, 'utf8');
  const get = (k) => xml.match(new RegExp(`<add key="${k}" value="([^"]*)"`))?.[1];
  if (get('runWebServerMenuItem') !== 'true') return { disabled: true };
  const auth = get('authenticationEnabled') === 'true';
  return { port: Number(get('listenerPort') ?? 8085), user: auth ? get('authenticationUserName') : undefined, pass: auth ? get('authenticationPassword') : undefined };
}

const num = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(',', '.').replace(/[^\d.eE+-].*$/, '')); return Number.isFinite(n) ? n : null; };

/** Árbol de data.json → { s: [{id,n,t,v,p}], hw: [{id,name}] } (mismo modelo que la vía WMI antigua). */
export function flattenLhm(root) {
  const s = []; const hw = [];
  (function walk(node, parentHw) {
    let cur = parentHw;
    if (node.HardwareId) { hw.push({ id: node.HardwareId, name: node.Text }); cur = node.HardwareId; }
    if (node.SensorId) s.push({ id: node.SensorId, n: node.Text, t: node.Type, v: num(node.RawValue ?? node.Value), p: cur });
    for (const c of node.Children ?? []) walk(c, cur);
  })(root, null);
  return { s, hw };
}

/** Sondeo en segundo plano; `latest` siempre tiene la última lectura válida (o null si LHM no está). */
export class LhmHttp {
  latest = null; available = false; #busy = false; #creds = null; #failures = 0;
  constructor({ exePath } = {}) { this.exe = findLhmExe(exePath); }
  async poll() {
    if (this.#busy || !this.exe) return;
    this.#busy = true;
    try {
      this.#creds ??= readLhmSettings(this.exe);
      if (!this.#creds || this.#creds.disabled) throw new Error('servidor web de LHM desactivado');
      try { this.latest = flattenLhm(await fetchLhmJson(this.#creds)); }
      catch (e) {
        if (!/HTTP 401/.test(e.message)) throw e;
        this.#creds = readLhmSettings(this.exe); // LHM cambió el valor al reiniciarse: releer
        this.latest = flattenLhm(await fetchLhmJson(this.#creds));
      }
      this.available = true; this.#failures = 0;
    } catch {
      if (++this.#failures >= 3) { this.available = false; this.latest = null; this.#creds = null; }
    } finally { this.#busy = false; }
  }
}
