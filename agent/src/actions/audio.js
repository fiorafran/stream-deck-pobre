// Mezclador de volumen por aplicación (sesiones de Core Audio a través del actuator).
// Las rutas de los ejecutables se quedan en el agente: el cliente sólo ve la clave (nombre del proceso)
// y pide el icono por clave, nunca por ruta.
export const APP_KEY = { type: 'string', maxLen: 64, pattern: /^[a-z0-9._ -]{1,64}$/ };

export class AudioMixer {
  #paths = new Map();
  #icons = new Map();
  constructor({ actuator }) { this.actuator = actuator; }

  async list() {
    const r = await this.actuator.call('sessions', {}, 8000);
    const sessions = (r.sessions ?? []).map((s) => {
      if (s.path) this.#paths.set(s.key, s.path);
      return { key: s.key, name: s.name, volume: s.volume, muted: !!s.muted, active: !!s.active, hasIcon: !!s.path };
    });
    return { master: r.master, sessions };
  }

  async icon(key) {
    const p = this.#paths.get(key);
    if (!p) return null;
    if (!this.#icons.has(p)) {
      try { this.#icons.set(p, Buffer.from(await this.actuator.call('icon', { path: p }), 'base64')); } catch { this.#icons.set(p, null); }
    }
    return this.#icons.get(p);
  }
}
