// Configuración del PROPIETARIO (config.json, sólo editable en el PC) y ajustes de widgets (settings.json,
// editables desde el móvil con scope ui:write y validados con esquema estricto).
import crypto from 'node:crypto';
import { dataPath } from './paths.js';
import { readJson, writeJson } from './util/jsonstore.js';
import { validate } from './security/validate.js';

const CONFIG_DEFAULTS = {
  agentId: null,
  port: 8443,
  bootstrapPort: 8080,
  adbPath: null,
  lhmPath: null,
  openrgb: { host: '127.0.0.1', port: 6742 },
  fanProfiles: [
    { name: 'Silencio', exe: 'C:\\Program Files (x86)\\FanControl\\FanControl.exe', args: ['-c', 'silencio.json'] },
    { name: 'Gaming', exe: 'C:\\Program Files (x86)\\FanControl\\FanControl.exe', args: ['-c', 'gaming.json'] },
  ],
};

export function loadConfig() {
  const file = dataPath('config.json');
  const cfg = { ...CONFIG_DEFAULTS, ...readJson(file, {}) };
  delete cfg.presentMonPath; delete cfg.presentMonArgs; // obsoletos: los FPS ya no usan PresentMon
  if (!cfg.agentId) cfg.agentId = `agt_${crypto.randomBytes(9).toString('base64url')}`;
  writeJson(file, cfg);
  return cfg;
}

const SETTINGS_DEFAULTS = {
  weather: { lat: 40.42, lon: -3.7, name: 'Madrid' },
  markets: { vs: 'usd', crypto: ['bitcoin', 'ethereum', 'solana'], stocks: ['^GSPC', '^IXIC', '^IBEX', 'AAPL', 'NVDA', 'EURUSD=X'] },
  autoProfiles: [
    { match: 'obs64|obs32|streamlabs', profile: 'streaming' },
    { match: 'tradingview|terminal64|tws|ninjatrader|metatrader', profile: 'trading' },
    { match: 'code|devenv|idea64|winword|excel|powerpnt|outlook|teams|slack|notion', profile: 'work' },
  ],
  autoProfileEnabled: true,
  gamingOnFps: true,
};

const STR = (max, re) => ({ type: 'string', maxLen: max, ...(re ? { pattern: re } : {}) });
const SETTINGS_SCHEMA = {
  weather: { type: 'object', optional: true, props: { lat: { type: 'number', min: -90, max: 90 }, lon: { type: 'number', min: -180, max: 180 }, name: STR(80) } },
  markets: {
    type: 'object', optional: true, props: {
      vs: STR(5, /^[a-z]{3,5}$/),
      crypto: { type: 'array', maxItems: 20, items: STR(40, /^[a-z0-9-]{1,40}$/) },
      stocks: { type: 'array', maxItems: 30, items: STR(20, /^[A-Za-z0-9^.=-]{1,20}$/) },
    },
  },
  autoProfiles: { type: 'array', optional: true, maxItems: 20, items: { type: 'object', props: { match: STR(200, /^[\w.|-]{1,200}$/), profile: STR(30, /^[\w-]{1,30}$/) } } },
  autoProfileEnabled: { type: 'boolean', optional: true },
  gamingOnFps: { type: 'boolean', optional: true },
};

export class Settings {
  #file = dataPath('settings.json');
  constructor() { this.data = { ...SETTINGS_DEFAULTS, ...readJson(this.#file, {}) }; }
  update(patch) {
    const clean = validate(SETTINGS_SCHEMA, patch, 'settings');
    this.data = { ...this.data, ...clean };
    writeJson(this.#file, this.data);
    return this.data;
  }
}

export class UiStore {
  #file = dataPath('ui.json');
  constructor() { this.data = readJson(this.#file, null); }
  save(ui) { this.data = ui; writeJson(this.#file, ui); }
}
