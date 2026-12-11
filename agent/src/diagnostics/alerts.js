// Centro de alertas: deduplicación por clave, enfriamiento, severidad y acuse.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

export class AlertCenter extends EventEmitter {
  #items = [];
  #lastByKey = new Map();

  /** @param {{key:string, severity:'info'|'warn'|'crit', category:string, title:string, detail?:string, cooldownMs?:number, data?:object}} a */
  raise(a) {
    const now = Date.now();
    const last = this.#lastByKey.get(a.key);
    if (last && now - last < (a.cooldownMs ?? 10 * 60e3)) return null;
    this.#lastByKey.set(a.key, now);
    const alert = { id: crypto.randomBytes(6).toString('hex'), ts: now, ack: false, ...a };
    delete alert.cooldownMs;
    this.#items.unshift(alert);
    this.#items.length = Math.min(this.#items.length, 200);
    this.emit('alert', alert);
    return alert;
  }

  /** Marca como resuelta una condición (permite volver a alertar inmediatamente si reaparece). */
  clear(key) { this.#lastByKey.delete(key); }

  ack(id) {
    const a = this.#items.find((x) => x.id === id);
    if (a) a.ack = true;
    return !!a;
  }

  ackAll() { for (const a of this.#items) a.ack = true; }
  list(limit = 50) { return this.#items.slice(0, limit); }
  active() { return this.#items.filter((a) => !a.ack && Date.now() - a.ts < 3600e3); }
}
