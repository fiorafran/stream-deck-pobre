// Macros definidas SOLO en el PC (data/macros.json). El móvil puede ejecutarlas, no crearlas ni editarlas:
// así un dispositivo comprometido no puede fabricar secuencias de teclado arbitrarias.
import fs from 'node:fs';
import { dataPath } from '../paths.js';
import { readJson, writeJson } from '../util/jsonstore.js';
import { toVks } from './keys.js';

const SAMPLE = {
  macros: [
    { id: 'screenshot', name: 'Recorte de pantalla', icon: 'camera', color: '#3de1ff', steps: [{ keys: ['WIN', 'SHIFT', 'S'] }] },
    { id: 'desktop', name: 'Mostrar escritorio', icon: 'desktop', color: '#7c5cff', steps: [{ keys: ['WIN', 'D'] }] },
    { id: 'discord-mute', name: 'Mute Discord', icon: 'mic', color: '#5865f2', steps: [{ keys: ['CTRL', 'SHIFT', 'M'] }] },
    { id: 'obs-record', name: 'OBS grabar', icon: 'record', color: '#ff4d6d', steps: [{ keys: ['CTRL', 'SHIFT', 'F9'] }] },
    { id: 'game-bar', name: 'Xbox Game Bar', icon: 'gamepad', color: '#2ecc71', steps: [{ keys: ['WIN', 'G'] }] },
    { id: 'clip-30s', name: 'Clip últimos 30 s', icon: 'record', color: '#ff9f43', steps: [{ keys: ['WIN', 'ALT', 'G'] }] },
    { id: 'focus', name: 'Modo foco', icon: 'moon', color: '#ffcf5c', confirm: false, steps: [{ media: 'stop' }, { keys: ['WIN', 'N'] }] },
    { id: 'firma', name: 'Firma email', icon: 'keyboard', color: '#a0aec0', steps: [{ text: 'Un saludo,\n' }] },
  ],
};

export class Macros {
  #list = [];
  constructor({ actuator, apps, getRegistry }) {
    this.actuator = actuator; this.apps = apps; this.getRegistry = getRegistry;
    this.file = dataPath('macros.json');
    if (!fs.existsSync(this.file)) writeJson(this.file, SAMPLE);
    this.reload();
    fs.watchFile(this.file, { interval: 3000 }, () => this.reload());
  }

  reload() {
    const raw = readJson(this.file, { macros: [] }).macros ?? [];
    this.#list = raw.filter((m) => {
      try { this.#check(m); return true; } catch (e) { console.warn(`[macros] «${m?.id}» ignorada: ${e.message}`); return false; }
    });
  }

  #check(m) {
    if (!/^[\w-]{1,40}$/.test(m.id ?? '')) throw new Error('id inválido');
    if (!Array.isArray(m.steps) || !m.steps.length || m.steps.length > 30) throw new Error('1–30 pasos');
    for (const s of m.steps) {
      const k = Object.keys(s);
      if (k.length !== 1 && !(k.length === 2 && 'action' in s && 'params' in s)) throw new Error('paso con formato inválido');
      if (s.keys) toVks(s.keys);
      else if ('text' in s) { if (typeof s.text !== 'string' || s.text.length > 500) throw new Error('texto inválido'); }
      else if ('delay' in s) { if (!(s.delay >= 0 && s.delay <= 10000)) throw new Error('delay 0–10000 ms'); }
      else if ('media' in s) { if (!['playpause', 'next', 'prev', 'stop', 'volup', 'voldown', 'mute'].includes(s.media)) throw new Error('media inválido'); }
      else if ('launch' in s) { if (typeof s.launch !== 'string') throw new Error('launch inválido'); }
      else if ('action' in s) { if (s.action === 'macro.run') throw new Error('macros anidadas no permitidas'); }
      else throw new Error('tipo de paso desconocido');
    }
  }

  get(id) { return this.#list.find((m) => m.id === id); }
  list() { return this.#list.map(({ id, name, icon, color, confirm }) => ({ id, name, icon, color, confirm: !!confirm })); }

  async run(id) {
    const m = this.get(id);
    if (!m) throw new Error('Macro no encontrada');
    for (const s of m.steps) {
      if (s.keys) await this.actuator.call('keys', { vks: toVks(s.keys) });
      else if ('text' in s) await this.actuator.call('text', { s: s.text });
      else if ('delay' in s) await new Promise((r) => setTimeout(r, s.delay));
      else if ('media' in s) await this.actuator.call('media', { key: s.media });
      else if ('launch' in s) await this.apps.launch(s.launch);
      else if ('action' in s) {
        const a = this.getRegistry()[s.action];
        if (!a || a.critical) throw new Error(`Acción no permitida en macro: ${s.action}`);
        await a.run(s.params ?? {});
      }
    }
    return m.name;
  }
}
