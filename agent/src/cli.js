#!/usr/bin/env node
// BrepoDeck Agent — punto de entrada y consola de administración local.
// La administración (emparejar, revocar, permisos) SÓLO existe aquí, nunca en la red.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline';
import QRCode from 'qrcode';
import { ensureDataDir, dataPath, SCRIPTS_DIR, DATA_DIR } from './paths.js';
import { loadConfig, Settings, UiStore } from './config.js';
import { SecretStore } from './crypto/secrets.js';
import { ensurePki } from './crypto/pki.js';
import { AuditLog } from './security/audit.js';
import { Auth } from './security/auth.js';
import { SCOPES, isScope } from './security/scopes.js';
import { readJson, writeJson } from './util/jsonstore.js';
import { PsWorker } from './util/psworker.js';
import { lanAddresses } from './net/hosts.js';
import { UsbBridge } from './net/adb.js';
import { BootstrapServer } from './net/bootstrap.js';
import { Telemetry } from './telemetry/telemetry.js';
import { FpsMonitor } from './telemetry/fps.js';
import { findLhmExe } from './telemetry/lhmhttp.js';
import { AlertCenter } from './diagnostics/alerts.js';
import { DiagnosticsEngine } from './diagnostics/engine.js';
import { AppCatalog } from './actions/apps.js';
import { Macros } from './actions/macros.js';
import { OpenRgb } from './actions/rgb.js';
import { AudioMixer } from './actions/audio.js';
import { buildRegistry } from './actions/registry.js';
import { Calendar } from './integrations/calendar.js';
import { createServer } from './server.js';

const C = { cyan: (s) => `\x1b[96m${s}\x1b[0m`, yellow: (s) => `\x1b[93m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, green: (s) => `\x1b[92m${s}\x1b[0m`, red: (s) => `\x1b[91m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` };

async function base() {
  ensureDataDir();
  const config = loadConfig();
  const secrets = await new SecretStore().load();
  const audit = new AuditLog(await secrets.ensureKey('auditKey'));
  return { config, secrets, audit };
}

// ───────────────────────────── agente ─────────────────────────────
async function start({ pair }) {
  const { config, secrets, audit } = await base();
  const ips = () => lanAddresses().map((a) => a.ip);
  let pki = await ensurePki(secrets, ips());

  const actuator = new PsWorker('actuator', path.join(SCRIPTS_DIR, 'actuator.ps1'));
  actuator.start();
  const fps = new FpsMonitor({ presentMonPath: config.presentMonPath, args: config.presentMonArgs });
  fps.start();
  const telemetry = new Telemetry({ actuator, fps, lhmPath: config.lhmPath });
  telemetry.start();
  const alerts = new AlertCenter();
  const diagnostics = new DiagnosticsEngine({ alerts, telemetry, audit, expectedPorts: [`node:${config.port}`, `node:${config.bootstrapPort}`, 'System:8085'] });
  const apps = new AppCatalog({ actuator });
  apps.scan().then((n) => console.log(`[apps] ${n} aplicaciones y juegos en el catálogo`));
  let registry = null;
  const macros = new Macros({ actuator, apps, getRegistry: () => registry });
  const rgb = new OpenRgb(config.openrgb);
  const calendar = new Calendar({ secrets, alerts });
  const settings = new Settings();
  const ui = new UiStore();
  registry = buildRegistry({ actuator, apps, macros, rgb, config, telemetry });
  const auth = new Auth({ agentId: config.agentId, audit });
  const usb = new UsbBridge({ port: config.port, adbPath: config.adbPath });
  usb.start();

  const mixer = new AudioMixer({ actuator });
  const ctx = { config, auth, audit, telemetry, diagnostics, alerts, registry, apps, macros, rgb, calendar, settings, ui, usb, fps, pki, mixer };
  const server = createServer(ctx);
  await new Promise((res, rej) => { server.once('error', rej); server.listen(config.port, '0.0.0.0', res); });
  audit.write({ event: 'agent.start', detail: { version: '1.0.0', port: config.port } });

  const bootstrap = new BootstrapServer({ port: config.bootstrapPort, httpsPort: config.port, getPki: () => ctx.pki });
  auth.on('pairing', (open) => (open ? bootstrap.start() : bootstrap.stop()));
  auth.on('paired', (d) => console.log(C.green(`\n✔ Emparejado: ${d.name} (${d.id}) · huella de clave ${d.keyFingerprint}\n`)));
  alerts.on('alert', (a) => { if (a.severity !== 'info') console.log(`${a.severity === 'crit' ? C.red('[CRÍTICO]') : C.yellow('[AVISO]')} ${a.title} — ${a.detail ?? ''}`); });

  // Re-emisión automática del certificado si cambian las IP (DHCP, cambio Wi-Fi/LAN).
  let ipKey = ips().sort().join(',');
  setInterval(async () => {
    const k = ips().sort().join(',');
    if (k === ipKey) return;
    ipKey = k;
    pki = await ensurePki(secrets, ips());
    server.updateCert(pki);
    console.log(C.dim(`[net] IPs cambiadas: ${k || 'ninguna'} → certificado actualizado`));
  }, 15e3).unref();

  printBanner(config, ctx.pki);

  const openPairing = async () => {
    const p = auth.startPairing();
    const lan = lanAddresses()[0];
    const host = lan?.ip ?? 'localhost';
    const pairUrl = `https://${host}:${config.port}/#pair=${p.token}&a=${config.agentId}`;
    console.log(C.bold(C.cyan('\n══════════ EMPAREJAR UN DISPOSITIVO (3 min) ══════════')));
    if (lan) {
      console.log(C.bold('\n① Primera vez: instala el certificado de este PC en el móvil'));
      console.log(await QRCode.toString(`http://${host}:${config.bootstrapPort}/`, { type: 'terminal', small: true }));
      console.log(`   http://${host}:${config.bootstrapPort}/   ${C.dim('(sólo activo durante el emparejamiento)')}`);
    }
    console.log(`   Huella SHA-256 de la CA: ${C.yellow(ctx.pki.caFingerprint)}`);
    console.log(C.bold('\n② Escanea para emparejar'));
    console.log(await QRCode.toString(pairUrl, { type: 'terminal', small: true }));
    console.log(`   …o abre ${C.cyan(`https://${host}:${config.port}`)} ${usb.available ? `(USB: ${C.cyan(`https://localhost:${config.port}`)})` : ''}`);
    console.log(`   y escribe el PIN: ${C.bold(C.yellow(p.pin.replace(/(\d{3})(\d{3})/, '$1 $2')))}\n`);
  };
  if (pair) await openPairing();

  // ── Consola interactiva ──
  if (process.stdin.isTTY) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    let prompting = false;
    const ask = (q) => new Promise((res) => {
      prompting = true; process.stdin.setRawMode(false);
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(q, (a) => { rl.close(); process.stdin.setRawMode(true); prompting = false; res(a.trim()); });
    });
    process.stdin.on('keypress', async (_, key) => {
      if (prompting || !key) return;
      if (key.ctrl && key.name === 'c') shutdown();
      switch (key.name) {
        case 'p': await openPairing(); break;
        case 'x': auth.cancelPairing('cancelado en consola'); console.log('Ventana de emparejamiento cerrada.'); break;
        case 'd': printDevices(auth.listDevices(), auth.activeSessions()); break;
        case 'r': { printDevices(auth.listDevices(), []); const id = await ask('ID a revocar (vacío = cancelar): '); if (id) console.log(auth.revoke(id) ? C.green('Revocado.') : C.red('No encontrado.')); break; }
        case 'a': { const v = audit.verify(); console.log(v.ok ? C.green(`Auditoría íntegra (${v.count} entradas)`) : C.red(`¡Auditoría alterada! ${v.error}`)); if (v.forks?.length) console.log(C.yellow(`  Bifurcaciones por escritura simultánea (no son alteraciones) en seq ${v.forks.join(', ')}`)); break; }
        case 'l': for (const e of audit.tail(15)) console.log(C.dim(`${e.ts} ${e.ok ? '✔' : '✖'} ${e.event} ${e.actor} ${e.ip ?? ''} ${e.detail ? JSON.stringify(e.detail) : ''}`)); break;
        case 's': { const s = telemetry.last; if (s) console.log(`CPU ${s.cpu.load}% ${s.cpu.temp ?? '–'}°C · GPU ${s.gpu?.load ?? '–'}% ${s.gpu?.temp ?? '–'}°C · RAM ${s.ram.pct}% · ${s.fg?.name ?? ''} · salud ${diagnostics.health().score}`); break; }
        case 'q': shutdown(); break;
        case 'h': printHelp(); break;
        default:
      }
    });
    printHelp();
  }

  function shutdown() {
    console.log('\nCerrando BrepoDeck…');
    audit.write({ event: 'agent.stop' });
    telemetry.sampler.stop(); actuator.stop(); fps.stop(); bootstrap.stop();
    server.close(); for (const c of server.streams) c.res.end();
    setTimeout(() => process.exit(0), 300);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function printBanner(config, pki) {
  console.log(C.cyan(`
   ██████╗ ██████╗ ███████╗██████╗  ██████╗ ██████╗ ███████╗ ██████╗██╗  ██╗
   ██╔══██╗██╔══██╗██╔════╝██╔══██╗██╔═══██╗██╔══██╗██╔════╝██╔════╝██║ ██╔╝
   ██████╔╝██████╔╝█████╗  ██████╔╝██║   ██║██║  ██║█████╗  ██║     █████╔╝
   ██╔══██╗██╔══██╗██╔══╝  ██╔═══╝ ██║   ██║██║  ██║██╔══╝  ██║     ██╔═██╗
   ██████╔╝██║  ██║███████╗██║     ╚██████╔╝██████╔╝███████╗╚██████╗██║  ██╗
   ╚═════╝ ╚═╝  ╚═╝╚══════╝╚═╝      ╚═════╝ ╚═════╝ ╚══════╝ ╚═════╝╚═╝  ╚═╝`));
  console.log(`   Agente v1.0.0 · id ${config.agentId} · datos en ${C.dim(DATA_DIR)}`);
  for (const a of lanAddresses()) console.log(`   ${a.kind.padEnd(7)} https://${a.ip}:${config.port}  ${C.dim(a.iface)}`);
  console.log(`   usb     https://localhost:${config.port}  ${C.dim('(adb reverse)')}`);
  console.log(`   CA      ${C.dim(pki.caFingerprint)}\n`);
}

function printHelp() {
  console.log(C.dim('Teclas: [P] emparejar  [X] cerrar emparejamiento  [D] dispositivos  [R] revocar  [S] estado  [L] auditoría  [A] verificar auditoría  [Q] salir'));
}

function printDevices(devs, sessions = []) {
  if (!devs.length) { console.log('No hay dispositivos emparejados.'); return; }
  for (const d of devs) {
    const live = sessions.filter((s) => s.deviceId === d.id).length;
    console.log(`${d.revoked ? C.red('✖') : C.green('●')} ${C.bold(d.id)}  ${d.name}  ${C.dim(`creado ${d.createdAt?.slice(0, 10)} · visto ${d.lastSeenAt?.slice(0, 16) ?? 'nunca'} · ${d.lastIp ?? ''}`)}${live ? C.cyan(` · ${live} sesión(es)`) : ''}`);
    console.log(C.dim(`     permisos: ${d.scopes.join(', ')}`));
  }
}

// ───────────────────────────── comandos sin agente ─────────────────────────────
async function editDevices(fn, event, detail) {
  const { audit } = await base();
  const file = dataPath('devices.json');
  const data = readJson(file, { devices: [] });
  const res = fn(data.devices);
  writeJson(file, data);
  audit.write({ event, actor: 'cli', detail });
  return res;
}

const [, , cmd, ...args] = process.argv;
const commands = {
  async start() { await start({ pair: args.includes('--pair') }); },
  async devices() { ensureDataDir(); printDevices(readJson(dataPath('devices.json'), { devices: [] }).devices); },
  async revoke() {
    const id = args[0]; if (!id) throw new Error('Uso: revoke <deviceId>');
    const ok = await editDevices((ds) => { const d = ds.find((x) => x.id === id); if (d) { d.revoked = true; d.revokedAt = new Date().toISOString(); } return !!d; }, 'device.revoke', { deviceId: id });
    console.log(ok ? 'Revocado (efecto inmediato si el agente está en marcha).' : 'No encontrado.');
  },
  async 'revoke-all'() {
    await editDevices((ds) => ds.forEach((d) => { d.revoked = true; d.revokedAt = new Date().toISOString(); }), 'device.revoke_all', {});
    console.log('Todos los dispositivos revocados.');
  },
  async scopes() {
    const [id, ...changes] = args;
    if (!id || !changes.length) { console.log('Uso: scopes <deviceId> +scope -scope …\nDisponibles:'); for (const [k, v] of Object.entries(SCOPES)) console.log(`  ${k.padEnd(18)} ${v}`); return; }
    for (const c of changes) if (!/^[+-]/.test(c) || !isScope(c.slice(1))) throw new Error(`Scope inválido: ${c}`);
    const res = await editDevices((ds) => {
      const d = ds.find((x) => x.id === id); if (!d) return null;
      const set = new Set(d.scopes);
      for (const c of changes) c[0] === '+' ? set.add(c.slice(1)) : set.delete(c.slice(1));
      d.scopes = [...set]; return d.scopes;
    }, 'device.scopes', { deviceId: id, changes });
    console.log(res ? `Permisos: ${res.join(', ')}` : 'No encontrado.');
  },
  async 'audit-verify'() {
    const { audit } = await base();
    const v = audit.verify();
    console.log(v.ok ? `✔ Auditoría íntegra: ${v.count} entradas verificadas.` : `✖ AUDITORÍA ALTERADA: ${v.error}`);
    if (v.forks?.length) console.log(`  Aviso: bifurcaciones por escritura simultánea de dos procesos (ambas ramas firmadas, no son alteraciones) en seq ${v.forks.join(', ')}.`);
    process.exitCode = v.ok ? 0 : 2;
  },
  async 'ics-add'() {
    const [name, url] = args;
    if (!name || !/^https:\/\//.test(url ?? '')) throw new Error('Uso: ics-add "<nombre>" https://…/basic.ics');
    const { secrets, audit } = await base();
    const list = secrets.get('icsUrls') ?? [];
    list.push({ name, url });
    await secrets.set('icsUrls', list);
    audit.write({ event: 'calendar.ics_add', actor: 'cli', detail: { name } });
    console.log('Calendario añadido (URL cifrada con DPAPI). Reinicia el agente.');
  },
  async 'ics-list'() { const { secrets } = await base(); (secrets.get('icsUrls') ?? []).forEach((u, i) => console.log(`${i}: ${u.name}  ${u.url.replace(/(https:\/\/[^/]+\/).*/, '$1…')}`)); },
  async 'ics-remove'() {
    const { secrets } = await base(); const list = secrets.get('icsUrls') ?? [];
    list.splice(Number(args[0]), 1); await secrets.set('icsUrls', list); console.log('Eliminado.');
  },
  async 'lhm-setup'() {
    const { audit, config } = await base();
    const exe = findLhmExe(config.lhmPath);
    if (!exe) throw new Error('No se encontró LibreHardwareMonitor.exe. Instálalo con: winget install LibreHardwareMonitor.LibreHardwareMonitor');
    const port = 8085;
    const token = crypto.randomBytes(32).toString('hex');
    const log = dataPath('lhm-setup.log'); fs.rmSync(log, { force: true });
    const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const inner = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${path.join(SCRIPTS_DIR, 'lhm-setup.ps1')}"`, '-Exe', `"${exe}"`, '-User', `"${process.env.USERDOMAIN}\\${process.env.USERNAME}"`, '-Token', token, '-Port', port, '-Log', `"${log}"`];
    console.log(`LibreHardwareMonitor: ${exe}\nAcepta el aviso de Windows (UAC): se crea una tarea al iniciar sesión con privilegios elevados.`);
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `try { Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${inner.map(q).join(',')} } catch { exit 1 }`], { stdio: 'inherit' });
    const out = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    if (r.status !== 0 || !/\bOK\b/.test(out)) throw new Error(`Configuración no completada (¿se canceló el UAC?)\n${out}`);
    audit.write({ event: 'lhm.setup', actor: 'cli', detail: { port } });
    console.log(C.green(`✔ LibreHardwareMonitor configurado: puerto ${port} con autenticación y bloqueado desde la red, arranque automático al iniciar sesión.`));
  },
  async 'reset-pki'() {
    const { secrets, audit } = await base();
    await secrets.set('caKey', undefined); await secrets.set('leafKey', undefined);
    writeJson(dataPath('pki.json'), {});
    audit.write({ event: 'pki.reset', actor: 'cli' });
    console.log('PKI eliminada. Se generará una CA nueva al arrancar: reinstálala en el móvil.');
  },
  async firewall() {
    const { config } = await base();
    console.log('Ejecuta en PowerShell como administrador:\n');
    console.log(`New-NetFirewallRule -DisplayName "BrepoDeck (HTTPS)" -Direction Inbound -Protocol TCP -LocalPort ${config.port} -Profile Private -RemoteAddress LocalSubnet -Action Allow`);
    console.log(`New-NetFirewallRule -DisplayName "BrepoDeck (CA bootstrap)" -Direction Inbound -Protocol TCP -LocalPort ${config.bootstrapPort} -Profile Private -RemoteAddress LocalSubnet -Action Allow`);
  },
  async help() {
    console.log(`BrepoDeck Agent
  start [--pair]            Inicia el agente (--pair abre el emparejamiento al arrancar)
  devices                   Lista dispositivos
  revoke <id> | revoke-all  Revoca dispositivos
  scopes <id> +s -s         Cambia permisos (sin argumentos: lista de scopes)
  audit-verify              Verifica la integridad del registro de auditoría
  ics-add <nombre> <url>    Añade un calendario ICS (cifrado)   ics-list | ics-remove <n>
  reset-pki                 Regenera la CA local
  firewall                  Muestra las reglas de firewall recomendadas
  lhm-setup                 Configura LibreHardwareMonitor (sensores) con arranque automático`);
  },
};

(commands[cmd ?? 'help'] ?? commands.help)().catch((e) => { console.error(C.red(`Error: ${e.message}`)); process.exit(1); });
