// Recomendaciones de optimización basadas en datos reales del PC. Cada una puede proponer una acción
// del catálogo autorizado (nunca un comando arbitrario).
import { execFile } from 'node:child_process';

const GB = 1024 ** 3;
const run = (bin, args) => new Promise((res) => execFile(bin, args, { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? '' : out)));

let cache = { t: 0, data: null };
async function systemFacts() {
  if (Date.now() - cache.t < 10 * 60e3 && cache.data) return cache.data;
  const [runHKCU, runHKLM, reboot, cbs, plan] = await Promise.all([
    run('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']),
    run('reg.exe', ['query', 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']),
    run('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired']),
    run('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending']),
    run('powercfg.exe', ['/getactivescheme']),
  ]);
  const count = (out) => out.split(/\r?\n/).filter((l) => /^\s{4}\S.*REG_/.test(l)).length;
  const planName = /\(([^)]+)\)\s*$/.exec(plan.trim())?.[1] ?? null;
  cache = { t: Date.now(), data: { startupCount: count(runHKCU) + count(runHKLM), rebootPending: !!(reboot || cbs), powerPlan: planName } };
  return cache.data;
}

export async function recommendations({ telemetry, diagnostics, profile }) {
  const s = telemetry.last;
  if (!s) return [];
  const f = await systemFacts();
  const out = [];
  const add = (id, priority, title, detail, action) => out.push({ id, priority, title, detail, action });

  if (f.rebootPending) add('reboot', 1, 'Reinicio pendiente de Windows Update', 'Hay actualizaciones esperando un reinicio para completarse.', { id: 'power.restart', label: 'Reiniciar (60 s)' });
  if (s.host.uptime > 7 * 86400) add('uptime', 3, `${Math.floor(s.host.uptime / 86400)} días encendido`, 'Reiniciar libera memoria fragmentada y aplica actualizaciones de controladores.', { id: 'power.restart', label: 'Reiniciar (60 s)' });

  const sys = s.storage.find((d) => d.name === 'C:');
  if (sys && sys.pct > 85) add('disk', 2, `Unidad del sistema al ${sys.pct} %`, `Quedan ${(sys.free / GB).toFixed(1)} GB. Activa el Sensor de almacenamiento y elimina archivos temporales y de Windows Update.`, { id: 'system.settings', params: { page: 'storagesense' }, label: 'Abrir Sensor de almacenamiento' });

  if (s.ram.pct > 80) {
    const top = s.procs.mem.slice(0, 3);
    add('ram', 2, `Memoria al ${s.ram.pct} %`, `Mayores consumidores: ${top.map((p) => `${p.name} (${(p.mem / GB).toFixed(1)} GB)`).join(', ')}. Cierra pestañas o apps que no uses.`);
  }
  if (f.startupCount > 8) add('startup', 3, `${f.startupCount} programas al iniciar sesión`, 'Desactiva los que no necesites para arrancar más rápido y liberar RAM.', { id: 'system.settings', params: { page: 'startupapps' }, label: 'Abrir aplicaciones de inicio' });

  const plan = (f.powerPlan ?? '').toLowerCase();
  if (profile === 'gaming' && /econom|saver|ahorro/.test(plan)) add('plan', 1, 'Plan de energía en ahorro durante el modo Gaming', 'Limita frecuencias de CPU. Cambia a Alto rendimiento o Equilibrado.', { id: 'power.plans', label: 'Ver planes de energía' });
  if (profile !== 'gaming' && /alto rendimiento|high performance|ultimate|máximo/.test(plan) && s.idleSec > 600) add('plan2', 4, 'Plan de Alto rendimiento en reposo', 'Equilibrado consume menos energía sin perder rendimiento perceptible en escritorio.', { id: 'power.plans', label: 'Ver planes de energía' });

  if (s.cpu.temp && s.cpu.load < 10 && s.cpu.temp > 60) add('idletemp', 2, `CPU a ${s.cpu.temp} °C en reposo`, 'Valores altos en reposo suelen indicar polvo, curva de ventiladores muy silenciosa o pasta térmica degradada.');
  if (s.gpu?.memTotal && s.gpu.memUsed / s.gpu.memTotal > 0.9) add('vram', 3, 'VRAM casi llena', 'Reduce la calidad de texturas o cierra navegadores con aceleración por hardware mientras juegas.');

  if (!s.sources.lhm) add('lhm', 2, 'Activa los sensores de hardware', 'Instala LibreHardwareMonitor (gratuito) y ejecútalo como administrador para ver temperaturas, voltajes, ventiladores y consumo.');
  if (s.sources.fps !== 'etw') add('fps', 4, 'Activa el contador de FPS', `${s.sources.fps === 'amd' ? 'Ahora solo se ven los FPS de juegos a pantalla completa (driver de AMD). ' : ''}En el PC, ejecuta una vez «node src/cli.js fps-setup» (pide permiso de administrador) y vuelve a iniciar sesión en Windows: verás FPS, 1 % low y tiempo de fotograma de cualquier juego, sin instalar nada.`);
  for (const d of s.disks ?? []) if (d.life !== null && d.life <= 50) add(`disk.${d.id}`, d.life <= 30 ? 1 : 3, `${d.name}: ${d.life} % de vida restante`, d.life <= 30 ? 'Desgaste avanzado: guarda copia de seguridad de lo que tengas en esa unidad y piensa en reemplazarla.' : 'Ha consumido la mitad de su vida útil estimada. Nada urgente; revisa que tengas copia de lo importante.');

  const health = diagnostics.health();
  if (f.rebootPending && health.score !== null) { health.score = Math.max(0, health.score - 5); health.reasons.push({ penalty: 5, why: 'Reinicio pendiente de Windows Update' }); }
  return { health, items: out.sort((a, b) => a.priority - b.priority), facts: f, sessions: diagnostics.sessions.slice(0, 10) };
}
