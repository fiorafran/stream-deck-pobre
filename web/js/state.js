// Estado de la app: perfiles (layout de widgets + deck), sincronizados con el PC (scope ui:write).
import { local, debounce } from './util.js';
import { agent } from './api.js';

export const PROFILES = {
  gaming: { name: 'Gaming', icon: 'gamepad' },
  work: { name: 'Trabajo', icon: 'briefcase' },
  streaming: { name: 'Streaming', icon: 'stream' },
  trading: { name: 'Trading', icon: 'chart' },
};

const btn = (label, icon, color, action) => ({ id: Math.random().toString(36).slice(2, 9), label, icon, color, action });
const A = (id, params) => ({ type: 'action', id, ...(params ? { params } : {}) });
const M = (id) => ({ type: 'macro', id });
const P = (id) => ({ type: 'ui', id });

const MEDIA_ROW = [
  btn('Anterior', 'prev', '#8a97b8', A('media.prev')), btn('Play/Pausa', 'playpause', '#3de1ff', A('media.playpause')),
  btn('Siguiente', 'next', '#8a97b8', A('media.next')), btn('Silencio', 'mute', '#ffcf5c', A('media.mute')),
];
const POWER_ROW = [
  btn('Bloquear', 'lock', '#7c5cff', A('power.lock')), btn('Pantallas off', 'monitor', '#8a97b8', A('display.off')), btn('Pantallas on', 'monitoron', '#3de1ff', A('display.on')),
  btn('Suspender', 'moon', '#b26bff', A('power.sleep')), btn('Reiniciar', 'restart', '#ffb347', A('power.restart')), btn('Apagar', 'power', '#ff4d6d', A('power.shutdown')),
];

function defaults() {
  return {
    version: 1,
    migr: 2,
    profiles: {
      gaming: {
        widgets: [['fps', 1], ['cpu', 1], ['gpu', 1], ['temps', 2], ['power', 1], ['media', 2], ['quickdeck', 2], ['net', 1], ['health', 1]],
        deck: [{ name: 'Juego', buttons: [
          btn('Game Bar', 'gamepad', '#2ee59d', M('game-bar')), btn('Clip 30 s', 'record', '#ff9f43', M('clip-30s')), btn('Captura', 'camera', '#3de1ff', M('screenshot')),
          btn('Mute Discord', 'mic', '#5865f2', M('discord-mute')), btn('Escritorio', 'desktop', '#7c5cff', M('desktop')),
          ...MEDIA_ROW, btn('Vol +', 'volup', '#3de1ff', A('media.volup')),
          btn('Vol −', 'voldown', '#3de1ff', A('media.voldown')), btn('Mezclador', 'sliders', '#00e396', P('mixer')), btn('Ventiladores', 'fan', '#00e396', A('fans.profile', { name: 'Gaming' })),
          btn('Bloquear', 'lock', '#7c5cff', A('power.lock')), btn('Apagar', 'power', '#ff4d6d', A('power.shutdown')),
        ] }, { name: 'Sistema', buttons: POWER_ROW }],
      },
      work: {
        widgets: [['clock', 2], ['weather', 2], ['agenda', 2], ['cpu', 1], ['ram', 1], ['media', 2], ['quickdeck', 2], ['alerts', 2]],
        deck: [{ name: 'Trabajo', buttons: [
          btn('Recorte', 'camera', '#3de1ff', M('screenshot')), btn('Escritorio', 'desktop', '#7c5cff', M('desktop')), btn('Modo foco', 'moon', '#ffcf5c', M('focus')),
          btn('Firma', 'keyboard', '#a0aec0', M('firma')), btn('Mute mic', 'mic', '#5865f2', M('discord-mute')),
          ...MEDIA_ROW, btn('Vol −', 'voldown', '#3de1ff', A('media.voldown')), btn('Vol +', 'volup', '#3de1ff', A('media.volup')), btn('Mezclador', 'sliders', '#00e396', P('mixer')),
          btn('Bloquear', 'lock', '#7c5cff', A('power.lock')), btn('Pantallas off', 'monitor', '#8a97b8', A('display.off')), btn('Pantallas on', 'monitoron', '#3de1ff', A('display.on')),
        ] }, { name: 'Energía', buttons: POWER_ROW }],
      },
      streaming: {
        widgets: [['quickdeck', 3], ['cpu', 1], ['gpu', 1], ['net', 2], ['fps', 1], ['media', 2], ['alerts', 2]],
        deck: [{ name: 'Directo', buttons: [
          btn('Grabar', 'record', '#ff4d6d', M('obs-record')), btn('Mute mic', 'mic', '#5865f2', M('discord-mute')), btn('Clip', 'record', '#ff9f43', M('clip-30s')),
          btn('Captura', 'camera', '#3de1ff', M('screenshot')), btn('Escena F13', 'stream', '#b26bff', A('keys.combo', { keys: ['F13'] })),
          btn('Escena F14', 'stream', '#b26bff', A('keys.combo', { keys: ['F14'] })), btn('Escena F15', 'stream', '#b26bff', A('keys.combo', { keys: ['F15'] })),
          ...MEDIA_ROW, btn('RGB directo', 'rgb', '#ff3d7f', A('rgb.color', { hex: 'ff0040' })),
        ] }],
      },
      trading: {
        widgets: [['ticker', 4], ['markets', 3], ['clock', 2], ['agenda', 2], ['cpu', 1], ['net', 1]],
        deck: [{ name: 'Trading', buttons: [
          btn('Captura', 'camera', '#3de1ff', M('screenshot')), btn('Escritorio', 'desktop', '#7c5cff', M('desktop')), btn('Modo foco', 'moon', '#ffcf5c', M('focus')),
          ...MEDIA_ROW, ...POWER_ROW,
        ] }],
      },
    },
    prefs: { accent: null, effects: 'normal', ambientMin: 5, keepAwake: true, voice: false, tts: false, fullscreen: true },
  };
}

/** Actualiza decks guardados con versiones anteriores sin tocar lo que el usuario personalizó. */
function migrate(ui) {
  if ((ui.migr ?? 1) >= 2) return false;
  for (const prof of Object.values(ui.profiles ?? {})) {
    const pages = prof.deck ?? [];
    for (const pg of pages) pg.buttons = pg.buttons.map((b) => (b.label === 'Ajustes sonido' && b.action?.id === 'system.settings'
      ? { ...b, label: 'Mezclador', icon: 'sliders', color: '#00e396', action: P('mixer') } : b));
    const all = pages.flatMap((p) => p.buttons);
    if (all.some((b) => b.action?.id === 'display.off') && !all.some((b) => b.action?.id === 'display.on')) {
      const on = btn('Pantallas on', 'monitoron', '#3de1ff', A('display.on'));
      const pg = pages.find((p) => p.buttons.some((b) => b.action?.id === 'display.off'));
      if (pg.buttons.length < 15) pg.buttons.splice(pg.buttons.findIndex((b) => b.action?.id === 'display.off') + 1, 0, on);
      else (pages.find((p) => p.buttons.length < 15) ?? pages[pages.push({ name: 'Energía', buttons: [] }) - 1]).buttons.push(on);
    }
  }
  ui.migr = 2;
  return true;
}

class Store extends EventTarget {
  ui = local.get('ui', null) ?? defaults();
  profile = local.get('profile', 'work');
  manualProfileUntil = 0;
  snap = null;
  boot = null;
  alerts = [];

  get prof() { return this.ui.profiles[this.profile] ?? this.ui.profiles.work; }
  get prefs() { return this.ui.prefs; }

  adoptServer(ui) {
    if (ui && ui.version === 1 && ui.profiles) {
      for (const k of Object.keys(PROFILES)) if (!ui.profiles[k]) ui.profiles[k] = defaults().profiles[k];
      ui.prefs = { ...defaults().prefs, ...ui.prefs };
      const changed = migrate(ui);
      this.ui = ui; local.set('ui', ui);
      if (changed) this.save();
    } else this.save();
  }

  #push = debounce(() => agent.put('/api/ui', { ui: this.ui }).catch(() => {}), 1200);
  save() { local.set('ui', this.ui); this.#push(); this.emit('ui'); }

  setProfile(p, { manual = false } = {}) {
    if (!PROFILES[p]) return;
    if (!manual && Date.now() < this.manualProfileUntil) return;
    if (manual) this.manualProfileUntil = Date.now() + 10 * 60e3; // respeta la elección manual 10 min
    if (p === this.profile) return;
    this.profile = p; local.set('profile', p);
    this.emit('profile', p);
  }

  reset() { this.ui = defaults(); this.save(); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}

export const store = new Store();
export const newButton = btn;
