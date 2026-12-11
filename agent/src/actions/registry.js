// Registro de ACCIONES AUTORIZADAS. Es la única vía por la que un cliente remoto puede actuar sobre el PC.
// Cada acción declara: scope requerido, esquema de parámetros, si es crítica (requiere confirmación firmada)
// y un resumen legible. La ejecución usa execFile con argumentos fijos o el actuator (enum cerrado).
import { execFile } from 'node:child_process';
import { toVks } from './keys.js';
import { ID } from '../security/validate.js';
import { APP_KEY } from './audio.js';

const exec = (bin, args) => new Promise((res, rej) =>
  execFile(bin, args, { windowsHide: true, timeout: 15000 }, (e, out) => (e && !(bin === 'explorer.exe' && e.code === 1) ? rej(new Error(`${bin} falló`)) : res(out))));

const SETTINGS = {
  storagesense: 'ms-settings:storagesense', startupapps: 'ms-settings:startupapps', windowsupdate: 'ms-settings:windowsupdate',
  display: 'ms-settings:display', sound: 'ms-settings:sound', power: 'ms-settings:powersleep', bluetooth: 'ms-settings:bluetooth',
};
const PROTECTED_PROCS = /^(system|idle|registry|smss|csrss|wininit|winlogon|services|lsass|lsaiso|svchost|fontdrvhost|dwm|memcompression|msmpeng|securityhealthservice|node|powershell)$/i;
const MEDIA_KEYS = ['playpause', 'next', 'prev', 'stop', 'volup', 'voldown', 'mute'];

export async function listPowerPlans() {
  const out = await exec('powercfg.exe', ['/list']);
  return [...out.matchAll(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\(([^)]+)\)(\s*\*)?/gi)]
    .map((m) => ({ guid: m[1].toLowerCase(), name: m[2], active: !!m[3] }));
}

export function buildRegistry(ctx) {
  const { actuator, apps, macros, rgb, config, telemetry } = ctx;
  const media = (key) => () => actuator.call('media', { key });

  /** @type {Record<string, {title:string, group:string, icon:string, scope:string, critical?:boolean|((p:any)=>boolean), params?:object, summary?:(p:any)=>string, run:(p:any)=>Promise<any>}>} */
  const A = {
    'media.playpause': { title: 'Reproducir / Pausa', group: 'Multimedia', icon: 'playpause', scope: 'media:control', run: media('playpause') },
    'media.next': { title: 'Siguiente', group: 'Multimedia', icon: 'next', scope: 'media:control', run: media('next') },
    'media.prev': { title: 'Anterior', group: 'Multimedia', icon: 'prev', scope: 'media:control', run: media('prev') },
    'media.stop': { title: 'Detener', group: 'Multimedia', icon: 'stop', scope: 'media:control', run: media('stop') },
    'media.volup': { title: 'Subir volumen', group: 'Multimedia', icon: 'volup', scope: 'media:control', run: media('volup') },
    'media.voldown': { title: 'Bajar volumen', group: 'Multimedia', icon: 'voldown', scope: 'media:control', run: media('voldown') },
    'media.mute': { title: 'Silenciar', group: 'Multimedia', icon: 'mute', scope: 'media:control', run: media('mute') },
    'audio.volume': {
      title: 'Fijar volumen', group: 'Multimedia', icon: 'volup', scope: 'media:control',
      params: { level: { type: 'integer', min: 0, max: 100 } }, run: (p) => actuator.call('volume', { level: p.level }),
    },
    'audio.app.volume': {
      title: 'Volumen de una app', group: 'Multimedia', icon: 'volup', scope: 'media:control',
      params: { app: APP_KEY, level: { type: 'integer', min: 0, max: 100 } }, run: (p) => actuator.call('sessionVolume', { key: p.app, level: p.level }),
    },
    'audio.app.mute': {
      title: 'Silenciar una app', group: 'Multimedia', icon: 'mute', scope: 'media:control',
      params: { app: APP_KEY, on: { type: 'boolean' } }, run: (p) => actuator.call('sessionMute', { key: p.app, on: p.on }),
    },
    'audio.mute': { title: 'Silencio on/off', group: 'Multimedia', icon: 'mute', scope: 'media:control', params: { on: { type: 'boolean' } }, run: (p) => actuator.call('mute', { on: p.on }) },

    'apps.launch': {
      title: 'Abrir aplicación', group: 'Launcher', icon: 'rocket', scope: 'apps:launch', params: { appId: ID },
      summary: (p) => `Abrir ${apps.get(p.appId)?.name ?? p.appId}`, run: (p) => apps.launch(p.appId),
    },
    'macro.run': {
      title: 'Ejecutar macro', group: 'Deck', icon: 'bolt', scope: 'deck:run', params: { macroId: ID },
      critical: (p) => !!macros.get(p.macroId)?.confirm,
      summary: (p) => `Ejecutar macro «${macros.get(p.macroId)?.name ?? p.macroId}»`, run: (p) => macros.run(p.macroId),
    },
    'keys.combo': {
      title: 'Atajo de teclado', group: 'Deck', icon: 'keyboard', scope: 'deck:run',
      params: { keys: { type: 'array', maxItems: 6, items: { type: 'string', pattern: /^[A-Z0-9]{1,10}$/i, maxLen: 10 } } },
      summary: (p) => `Pulsar ${p.keys.join('+')}`, run: (p) => actuator.call('keys', { vks: toVks(p.keys) }),
    },

    'power.lock': { title: 'Bloquear PC', group: 'Energía', icon: 'lock', scope: 'power:control', run: () => actuator.call('lock') },
    'display.off': { title: 'Apagar monitores', group: 'Energía', icon: 'monitor', scope: 'power:control', run: () => actuator.call('monitorOff') },
    'display.on': { title: 'Encender monitores', group: 'Energía', icon: 'monitor', scope: 'power:control', run: () => actuator.call('monitorOn') },
    'power.sleep': { title: 'Suspender', group: 'Energía', icon: 'moon', scope: 'power:control', critical: true, summary: () => 'Suspender el PC ahora', run: () => exec('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']) },
    'power.shutdown': {
      title: 'Apagar', group: 'Energía', icon: 'power', scope: 'power:control', critical: true, summary: () => 'Apagar el PC en 60 segundos (cancelable)',
      run: () => exec('shutdown.exe', ['/s', '/t', '60', '/c', 'BrepoDeck: apagado remoto en 60 s. Cancela desde el movil o con "shutdown /a".']),
    },
    'power.restart': {
      title: 'Reiniciar', group: 'Energía', icon: 'restart', scope: 'power:control', critical: true, summary: () => 'Reiniciar el PC en 60 segundos (cancelable)',
      run: () => exec('shutdown.exe', ['/r', '/t', '60', '/c', 'BrepoDeck: reinicio remoto en 60 s. Cancela desde el movil o con "shutdown /a".']),
    },
    'power.cancel': { title: 'Cancelar apagado', group: 'Energía', icon: 'x', scope: 'power:control', run: () => exec('shutdown.exe', ['/a']).catch(() => 'nada que cancelar') },
    'power.plan': {
      title: 'Plan de energía', group: 'Rendimiento', icon: 'gauge', scope: 'fans:control',
      params: { guid: { type: 'string', pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/ } },
      run: async (p) => {
        const plan = (await listPowerPlans()).find((x) => x.guid === p.guid);
        if (!plan) throw new Error('Plan de energía desconocido');
        await exec('powercfg.exe', ['/setactive', plan.guid]);
        return plan.name;
      },
    },
    'fans.profile': {
      title: 'Perfil de ventiladores', group: 'Rendimiento', icon: 'fan', scope: 'fans:control', params: { name: ID },
      run: (p) => {
        const prof = (config.fanProfiles ?? []).find((f) => f.name === p.name);
        if (!prof) throw new Error('Perfil de ventiladores no configurado');
        return exec(prof.exe, prof.args ?? []);
      },
    },
    'rgb.profile': { title: 'Perfil RGB', group: 'Iluminación', icon: 'rgb', scope: 'rgb:control', params: { name: { type: 'string', maxLen: 64, pattern: /^[\w .()-]{1,64}$/ } }, run: async (p) => { await rgb.loadProfile(p.name); return p.name; } },
    'rgb.color': { title: 'Color RGB', group: 'Iluminación', icon: 'rgb', scope: 'rgb:control', params: { hex: { type: 'string', pattern: /^[0-9a-fA-F]{6}$/ } }, run: (p) => rgb.setColor(p.hex) },

    'system.settings': {
      title: 'Abrir configuración', group: 'Sistema', icon: 'settings', scope: 'apps:launch',
      params: { page: { type: 'string', enum: Object.keys(SETTINGS) } }, run: (p) => exec('explorer.exe', [SETTINGS[p.page]]),
    },
    'system.taskmgr': { title: 'Administrador de tareas', group: 'Sistema', icon: 'chip', scope: 'apps:launch', run: () => actuator.call('keys', { vks: toVks(['CTRL', 'SHIFT', 'ESC']) }) },
    'process.kill': {
      title: 'Finalizar proceso', group: 'Sistema', icon: 'x', scope: 'process:control', critical: true,
      params: { pid: { type: 'integer', min: 5, max: 4294967295 } },
      summary: (p) => `Finalizar ${procName(p.pid) ?? 'proceso'} (PID ${p.pid})`,
      run: (p) => {
        const name = procName(p.pid);
        if (!name) throw new Error('Proceso no visible en la telemetría');
        if (PROTECTED_PROCS.test(name)) throw new Error('Proceso protegido del sistema');
        return exec('taskkill.exe', ['/PID', String(p.pid)]);
      },
    },
  };

  function procName(pid) {
    const pr = telemetry.last?.procs;
    return [...(pr?.cpu ?? []), ...(pr?.mem ?? [])].find((x) => x.pid === pid)?.name ?? null;
  }

  for (const [id, a] of Object.entries(A)) {
    a.id = id;
    if (!a.summary) a.summary = () => a.title;
    if (MEDIA_KEYS.includes(id.split('.')[1]) && id.startsWith('media.')) a.quick = true;
  }
  return A;
}

export function isCritical(action, params) {
  return typeof action.critical === 'function' ? action.critical(params) : !!action.critical;
}
