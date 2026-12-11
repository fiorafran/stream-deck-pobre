// Token bucket por clave + bloqueo exponencial por fallos de autenticación.

export class RateLimiter {
  #buckets = new Map();
  constructor({ capacity, perSecond }) { this.capacity = capacity; this.rate = perSecond; }

  take(key, cost = 1) {
    const now = Date.now();
    let b = this.#buckets.get(key);
    if (!b) { b = { tokens: this.capacity, t: now }; this.#buckets.set(key, b); }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.t) / 1000) * this.rate);
    b.t = now;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    if (this.#buckets.size > 5000) this.#gc(now);
    return true;
  }

  #gc(now) {
    for (const [k, b] of this.#buckets) if (now - b.t > 600e3) this.#buckets.delete(k);
  }
}

export class Lockout {
  #fails = new Map();
  constructor({ freeAttempts = 5, maxMs = 15 * 60e3 } = {}) { this.free = freeAttempts; this.max = maxMs; }

  /** ms restantes de bloqueo (0 = permitido). */
  blockedFor(key) {
    const f = this.#fails.get(key);
    return f && f.until > Date.now() ? f.until - Date.now() : 0;
  }

  fail(key) {
    const f = this.#fails.get(key) ?? { count: 0, until: 0 };
    f.count++;
    if (f.count >= this.free) f.until = Date.now() + Math.min(this.max, 2 ** (f.count - this.free) * 30e3);
    this.#fails.set(key, f);
    return f;
  }

  success(key) { this.#fails.delete(key); }
}
