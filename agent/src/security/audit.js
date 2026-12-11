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

  /** Relee la última entrada del archivo: otro proceso (p. ej. un comando de la CLI con el agente en marcha) pudo escribir. */
  #syncTail() {
    let fd;
    try { fd = fs.openSync(this.#file, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      if (!size) return;
      const n = Math.min(size, 64 * 1024), buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      const text = buf.toString('utf8').trimEnd();
      const e = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
      if (e.seq >= this.#seq) { this.#prev = e.mac; this.#seq = e.seq; }
    } catch { /* última línea ilegible: se mantiene el estado en memoria */ } finally { fs.closeSync(fd); }
  }

  /** Bloqueo entre procesos (archivo .lock exclusivo). Espera hasta 5 s; un bloqueo de más de 10 s se considera huérfano. */
  #lock() {
    const f = `${this.#file}.lock`, t0 = Date.now();
    for (;;) {
      try { return { fd: fs.openSync(f, 'wx'), f }; } catch (err) {
        // En Windows, abrir un archivo que otro proceso está borrando da EPERM/EACCES/EBUSY: también es «ocupado».
        if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(err.code)) return null;
        try { if (Date.now() - fs.statSync(f).mtimeMs > 10000) fs.unlinkSync(f); } catch { /* otro proceso lo liberó */ }
        if (Date.now() - t0 > 5000) return null;
        const s = Date.now(); while (Date.now() - s < 2) { /* espera breve: la contención es rara */ }
      }
    }
  }

  /** @param {{event:string, actor?:string, ip?:string, ok?:boolean, detail?:object}} e */
  write(e) {
    const lock = this.#lock();
    if (!lock) console.warn('[audit] Sin bloqueo (otro proceso lo retiene): se escribe igualmente.');
    try { return this.#append(e); } finally {
      if (lock) { try { fs.closeSync(lock.fd); fs.unlinkSync(lock.f); } catch { /* ya liberado */ } }
    }
  }

  #append(e) {
    this.#syncTail();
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

  /**
   * Verifica todos los archivos (rotados + actual) en orden.
   * Cada entrada debe tener HMAC válido y apuntar (prev) a una entrada ya vista con seq inmediatamente anterior.
   * Si dos entradas apuntan a la misma anterior es una BIFURCACIÓN por escritura simultánea de dos procesos
   * (ambas firmadas con la clave): se informa en «forks» pero no invalida. Ediciones, borrados intermedios
   * o reordenaciones siguen rompiendo la verificación.
   */
  verify() {
    const dir = dataPath('logs');
    const files = fs.readdirSync(dir).filter((f) => /^audit(-\d+)?\.jsonl$/.test(f))
      .sort((a, b) => (a === 'audit.jsonl' ? 1 : b === 'audit.jsonl' ? -1 : a.localeCompare(b)));
    const seen = new Map([['GENESIS', 0]]); // mac → seq
    const children = new Set(); // macs que ya tienen sucesora
    const forks = [];
    let count = 0;
    for (const f of files) {
      const lines = fs.readFileSync(`${dir}/${f}`, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        let e;
        try { e = JSON.parse(line); } catch { return { ok: false, count, forks, error: `Línea ilegible tras ${count} entradas (${f})` }; }
        if (this.#mac(e) !== e.mac) return { ok: false, count, forks, error: `HMAC inválido en seq ${e.seq} (${f})` };
        if (!seen.has(e.prev)) return { ok: false, count, forks, error: `Cadena rota en seq ${e.seq}: su anterior no existe (${f})` };
        if (e.seq !== seen.get(e.prev) + 1) return { ok: false, count, forks, error: `Secuencia incoherente en seq ${e.seq} (${f})` };
        if (children.has(e.prev)) forks.push(e.seq);
        children.add(e.prev);
        seen.set(e.mac, e.seq);
        count++;
      }
    }
    return { ok: true, count, forks };
  }
}
