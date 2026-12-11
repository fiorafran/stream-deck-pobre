// Registro de auditoría append-only con cadena de hashes + HMAC por entrada.
// Cualquier edición, reordenación o borrado intermedio rompe la verificación.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { dataPath } from '../paths.js';

const MAX_BYTES = 10 * 1024 * 1024;

export class AuditLog {
  #key; #prev = 'GENESIS'; #seq = 0; #file; #listeners = new Set();

  constructor(key) {
    this.#key = key;
    this.#file = dataPath('logs', 'audit.jsonl');
    this.#restoreTail();
  }

  #restoreTail() {
    if (!fs.existsSync(this.#file)) return;
    const text = fs.readFileSync(this.#file, 'utf8').trimEnd();
    const last = text.slice(text.lastIndexOf('\n') + 1);
    try {
      const e = JSON.parse(last);
      this.#prev = e.mac; this.#seq = e.seq;
    } catch { /* archivo vacío */ }
  }

  #mac(entry) {
    const { mac, ...rest } = entry;
    return crypto.createHmac('sha256', this.#key).update(JSON.stringify(rest)).digest('base64url');
  }

  /** @param {{event:string, actor?:string, ip?:string, ok?:boolean, detail?:object}} e */
  write(e) {
    const entry = {
      seq: ++this.#seq, ts: new Date().toISOString(), event: e.event,
      actor: e.actor ?? 'system', ip: e.ip ?? null, ok: e.ok ?? true,
      detail: e.detail ?? null, prev: this.#prev,
    };
    entry.mac = this.#mac(entry);
    this.#prev = entry.mac;
    try {
      if (fs.existsSync(this.#file) && fs.statSync(this.#file).size > MAX_BYTES) {
        fs.renameSync(this.#file, dataPath('logs', `audit-${Date.now()}.jsonl`));
      }
      fs.appendFileSync(this.#file, JSON.stringify(entry) + '\n', { mode: 0o600 });
    } catch (err) {
      console.error('[audit] No se pudo escribir:', err.message);
    }
    for (const l of this.#listeners) l(entry);
    return entry;
  }

  onEntry(fn) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }

  tail(n = 100) {
    if (!fs.existsSync(this.#file)) return [];
    return fs.readFileSync(this.#file, 'utf8').trimEnd().split('\n').slice(-n).map((l) => JSON.parse(l));
  }

  /** Verifica todos los archivos (rotados + actual) en orden. */
  verify() {
    const dir = dataPath('logs');
    const files = fs.readdirSync(dir).filter((f) => /^audit(-\d+)?\.jsonl$/.test(f))
      .sort((a, b) => (a === 'audit.jsonl' ? 1 : b === 'audit.jsonl' ? -1 : a.localeCompare(b)));
    let prev = 'GENESIS', seq = 0, count = 0;
    for (const f of files) {
      const lines = fs.readFileSync(`${dir}/${f}`, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        const e = JSON.parse(line);
        if (e.prev !== prev) return { ok: false, count, error: `Cadena rota en seq ${e.seq} (${f})` };
        if (e.seq !== seq + 1) return { ok: false, count, error: `Secuencia saltada antes de ${e.seq} (${f})` };
        if (this.#mac(e) !== e.mac) return { ok: false, count, error: `HMAC inválido en seq ${e.seq} (${f})` };
        prev = e.mac; seq = e.seq; count++;
      }
    }
    return { ok: true, count };
  }
}
