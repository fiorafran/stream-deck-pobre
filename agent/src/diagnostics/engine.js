// Diagnóstico inteligente: reglas expertas + detección estadística de anomalías + vigilancia de seguridad.
import { dataPath } from '../paths.js';
import { readJson, writeJson } from '../util/jsonstore.js';

const GB = 1024 ** 3, MB = 1024 ** 2;

/** Media y varianza exponenciales: z-score adaptativo sin guardar historial. */
class Ewma {
  n = 0; mean = 0; var = 0;
  constructor(alpha = 0.02) { this.alpha = alpha; }
  update(x) {
    if (x === null || x === undefined) return null;
    this.n++;
    if (this.n === 1) { this.mean = x; return 0; }
    const d = x - this.mean;
    const z = this.var > 0 ? d / Math.sqrt(this.var) : 0;
    this.mean += this.alpha * d;
    this.var = (1 - this.alpha) * (this.var + this.alpha * d * d);
    return this.n > 120 ? z : 0;
  }
}

/** Regresión lineal simple: pendiente (unid/ms) y R². */
function linreg(pts) {
  const n = pts.length;
  if (n < 5) return { slope: 0, r2: 0 };
  const mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  const slope = sxx ? sxy / sxx : 0;
  return { slope, r2: sxx && syy ? (sxy * sxy) / (sxx * syy) : 0 };
}

export class DiagnosticsEngine {
  #since = new Map();       // condición -> desde cuándo se cumple
  #ewma = { cpuPower: new Ewma(), gpuPower: new Ewma(), cpuTempIdle: new Ewma(0.01), procCount: new Ewma(0.01) };
  #memTrack = new Map();    // "name|pid" -> [[ts, bytes]]
  #lastMemSample = 0;
  #fanSeen = new Map();
  #fpsWin = [];
  #portsBaseline = null;
  #session = null;          // sesión de juego en curso
  sessions = [];

  constructor({ alerts, telemetry, audit, expectedPorts = [] }) {
    this.alerts = alerts; this.telemetry = telemetry; this.audit = audit;
    // Puertos propios de BrepoDeck y de LHM (bloqueado por firewall): no son «nuevos» ni sospechosos.
    this.expected = new Set(expectedPorts.map((k) => k.toLowerCase())); // «proceso:puerto»
    this.#portsBaseline = readJson(dataPath('ports-baseline.json'), null);
    this.sessions = readJson(dataPath('game-sessions.json'), []);
    telemetry.on('snapshot', (s) => this.#evaluate(s));
    telemetry.on('ports', (p) => this.#checkPorts(p));
  }

  #sustained(key, cond, seconds) {
    if (!cond) { this.#since.delete(key); return false; }
    if (!this.#since.has(key)) this.#since.set(key, Date.now());
    return Date.now() - this.#since.get(key) >= seconds * 1000;
  }

  #evaluate(s) {
    const A = this.alerts;
    const cpuT = s.cpu.temp, gpu = s.gpu;

    // ── Térmicas ──
    if (this.#sustained('cpu.crit', cpuT >= 95, 5)) A.raise({ key: 'cpu.temp.crit', severity: 'crit', category: 'thermal', title: `CPU a ${cpuT} °C`, detail: 'Temperatura crítica: riesgo de thermal throttling o apagado. Revisa ventilación y curva de ventiladores.' });
    else if (this.#sustained('cpu.warn', cpuT >= 88, 15)) A.raise({ key: 'cpu.temp.warn', severity: 'warn', category: 'thermal', title: `CPU caliente: ${cpuT} °C`, detail: 'Temperatura alta sostenida.' });
    if (gpu) {
      if (this.#sustained('gpu.warn', gpu.temp >= 85, 15)) A.raise({ key: 'gpu.temp.warn', severity: 'warn', category: 'thermal', title: `GPU caliente: ${gpu.temp} °C`, detail: 'Considera limitar FPS o aumentar la curva de ventilador.' });
      if (this.#sustained('gpu.hot', gpu.hotspot >= 105, 5)) A.raise({ key: 'gpu.hotspot', severity: 'crit', category: 'thermal', title: `Hotspot GPU ${gpu.hotspot} °C`, detail: 'Hotspot crítico: posible pasta térmica degradada.' });
      if (gpu.memUsed && gpu.memTotal && this.#sustained('vram', gpu.memUsed / gpu.memTotal > 0.95, 20)) A.raise({ key: 'gpu.vram', severity: 'warn', category: 'performance', title: 'VRAM casi llena', detail: `${(gpu.memUsed / GB).toFixed(1)} / ${(gpu.memTotal / GB).toFixed(1)} GB. Baja la calidad de texturas para evitar tirones.` });
    }
    // Throttling: temperatura muy alta + frecuencia efectiva hundida con carga.
    const base = this.telemetry.static?.cpu?.baseMhz;
    if (base && this.#sustained('throttle', cpuT >= 90 && s.cpu.load > 50 && s.cpu.mhz && s.cpu.mhz < base * 0.75, 10)) {
      A.raise({ key: 'cpu.throttle', severity: 'warn', category: 'thermal', title: 'Posible thermal throttling', detail: `La CPU baja a ${s.cpu.mhz} MHz (base ${base}) con ${cpuT} °C.` });
    }
    for (const t of s.storageTemps) if (this.#sustained(`st.${t.name}`, t.value >= 65, 30)) A.raise({ key: `storage.temp.${t.name}`, severity: 'warn', category: 'thermal', title: `${t.name}: ${t.value} °C`, detail: 'Unidad caliente: puede reducir velocidad (thermal throttling).' });

    // ── Ventiladores detenidos (excluye GPU con modo 0 RPM) ──
    for (const f of s.fans) {
      if (/gpu/i.test(f.hw)) continue;
      if (f.rpm > 200) this.#fanSeen.set(f.id, Date.now());
      const wasSpinning = this.#fanSeen.has(f.id);
      if (this.#sustained(`fan.${f.id}`, wasSpinning && f.rpm < 50 && cpuT > 65, 10)) {
        A.raise({ key: `fan.stop.${f.id}`, severity: 'crit', category: 'hardware', title: `Ventilador detenido: ${f.name}`, detail: `Giraba antes y ahora marca ${f.rpm} RPM con la CPU a ${cpuT} °C.` });
      }
    }

    // ── Voltajes de las líneas ATX ──
    const rails = [[/\+?12 ?v/i, 12], [/\+?5 ?v(?!sb)/i, 5], [/\+?3\.?3 ?v|3vcc/i, 3.3]];
    for (const v of s.voltages) {
      const rail = rails.find(([re]) => re.test(v.name));
      if (!rail || !v.value) continue;
      const dev = Math.abs(v.value - rail[1]) / rail[1];
      if (dev > 0.25) continue; // lectura mal etiquetada por el chip Super I/O
      if (this.#sustained(`volt.${v.id}`, dev > 0.05, 10)) {
        A.raise({ key: `volt.${v.id}`, severity: dev > 0.08 ? 'crit' : 'warn', category: 'hardware', title: `Línea ${rail[1]} V fuera de tolerancia`, detail: `${v.name}: ${v.value} V (${(dev * 100).toFixed(1)} % de desviación; ATX admite ±5 %). Revisa la fuente de alimentación.` });
      }
    }

    // ── Memoria y almacenamiento ──
    if (this.#sustained('ram', s.ram.pct >= 90, 60)) {
      const top = s.procs.mem.slice(0, 3).map((p) => `${p.name} ${(p.mem / GB).toFixed(1)} GB`).join(', ');
      A.raise({ key: 'ram.high', severity: 'warn', category: 'performance', title: `RAM al ${s.ram.pct} %`, detail: `Mayores consumidores: ${top}.` });
    }
    for (const d of s.storage) {
      if (d.pct >= 97) A.raise({ key: `disk.crit.${d.name}`, severity: 'crit', category: 'storage', title: `${d.name} casi lleno (${d.pct} %)`, detail: `Quedan ${(d.free / GB).toFixed(1)} GB.`, cooldownMs: 3600e3 });
      else if (d.pct >= 90 && d.total > 8 * GB) A.raise({ key: `disk.warn.${d.name}`, severity: 'warn', category: 'storage', title: `${d.name} al ${d.pct} %`, detail: `Quedan ${(d.free / GB).toFixed(1)} GB.`, cooldownMs: 6 * 3600e3 });
    }
    // Desgaste de SSD/NVMe (SMART): por debajo del 10 % de vida conviene reemplazarlo; del 30 %, vigilarlo y tener copia.
    for (const d of s.disks ?? []) {
      const spareLow = d.spare !== null && d.spareMin !== null && d.spare <= d.spareMin;
      if ((d.life !== null && d.life <= 10) || spareLow) A.raise({ key: `disk.life.${d.id}`, severity: 'crit', category: 'storage', title: `${d.name}: desgaste crítico`, detail: `${d.life !== null ? `Vida restante ${d.life} %. ` : ''}${spareLow ? `Reserva de bloques agotada (${d.spare} %). ` : ''}Haz copia de seguridad y planifica reemplazarlo.`, cooldownMs: 24 * 3600e3 });
      else if (d.life !== null && d.life <= 30) A.raise({ key: `disk.life.${d.id}`, severity: 'warn', category: 'storage', title: `${d.name}: ${d.life} % de vida restante`, detail: `Desgaste avanzado${d.writtenGB ? ` (${(d.writtenGB / 1024).toFixed(1)} TB escritos)` : ''}. Mantén copia de seguridad de lo que guardes ahí.`, cooldownMs: 24 * 3600e3 });
    }

    // ── Anomalías estadísticas ──
    const zc = this.#ewma.cpuPower.update(s.cpu.power);
    if (zc > 5 && s.cpu.power > 60 && s.idleSec > 120) A.raise({ key: 'anom.cpupower', severity: 'warn', category: 'anomaly', title: 'Consumo de CPU anómalo en reposo', detail: `${s.cpu.power} W sin actividad del usuario. Proceso más activo: ${s.procs.cpu[0]?.name ?? '?'}.` });
    const zg = this.#ewma.gpuPower.update(s.gpu?.power ?? null);
    if (zg > 5 && s.gpu?.power > 80 && s.idleSec > 120) A.raise({ key: 'anom.gpupower', severity: 'warn', category: 'anomaly', title: 'GPU trabajando con el PC inactivo', detail: `${s.gpu.power} W en reposo: ¿minería o proceso oculto? Revisa ${s.procs.cpu[0]?.name ?? 'procesos'}.` });
    if (s.cpu.load < 10 && cpuT) {
      const zt = this.#ewma.cpuTempIdle.update(cpuT);
      if (zt > 4 && cpuT > 60) A.raise({ key: 'anom.idletemp', severity: 'info', category: 'anomaly', title: 'Temperatura en reposo más alta de lo habitual', detail: `${cpuT} °C con ${s.cpu.load} % de carga (media habitual ${this.#ewma.cpuTempIdle.mean.toFixed(0)} °C). Posible polvo o ventilación obstruida.`, cooldownMs: 6 * 3600e3 });
    }

    // ── Seguridad: subida sostenida con el PC inactivo ──
    if (this.#sustained('exfil', s.net.tx > 1.5 * MB && s.idleSec > 300, 60)) {
      A.raise({ key: 'sec.upload', severity: 'warn', category: 'security', title: 'Subida de datos con el PC inactivo', detail: `${(s.net.tx / MB).toFixed(1)} MB/s durante más de 1 min sin uso. Procesos activos: ${s.procs.cpu.slice(0, 3).map((p) => p.name).join(', ')}. Puede ser una copia en la nube legítima.`, cooldownMs: 3600e3 });
    }

    this.#trackLeaks(s);
    this.#trackGame(s);
    this.#trackFps(s);
  }

  #trackLeaks(s) {
    if (s.ts - this.#lastMemSample < 30e3) return;
    this.#lastMemSample = s.ts;
    const alive = new Set();
    for (const p of s.procs.mem) {
      const k = `${p.name}|${p.pid}`; alive.add(k);
      const arr = this.#memTrack.get(k) ?? [];
      arr.push([s.ts, p.mem]);
      while (arr.length && s.ts - arr[0][0] > 20 * 60e3) arr.shift();
      this.#memTrack.set(k, arr);
      if (arr.length >= 30 && p.mem > 500 * MB) {
        const { slope, r2 } = linreg(arr);
        const per10 = slope * 600e3;
        if (per10 > 100 * MB && r2 > 0.9) {
          this.alerts.raise({ key: `leak.${p.name}`, severity: 'warn', category: 'anomaly', title: `Posible fuga de memoria: ${p.name}`, detail: `Crece ${(per10 / MB).toFixed(0)} MB cada 10 min de forma constante (R²=${r2.toFixed(2)}). Ahora usa ${(p.mem / GB).toFixed(2)} GB.`, cooldownMs: 3600e3, data: { pid: p.pid } });
        }
      }
    }
    for (const k of this.#memTrack.keys()) if (!alive.has(k)) this.#memTrack.delete(k);
  }

  #trackFps(s) {
    const f = s.fps?.fps;
    if (!f) { this.#fpsWin = []; return; }
    this.#fpsWin.push(f);
    if (this.#fpsWin.length > 60) this.#fpsWin.shift();
    if (this.#fpsWin.length < 30) return;
    const med = [...this.#fpsWin].sort((a, b) => a - b)[Math.floor(this.#fpsWin.length / 2)];
    if (this.#sustained('fpsdrop', f < med * 0.5 && med > 40, 4)) {
      const cause = s.cpu.perCore.some((c) => c >= 98) ? 'un núcleo de CPU al 100 % (cuello de botella de CPU)'
        : s.gpu?.memUsed / s.gpu?.memTotal > 0.95 ? 'VRAM llena'
          : s.gpu?.temp >= 85 ? 'temperatura de GPU' : s.storage.some((d) => d.active > 90) ? 'disco al 100 %' : 'causa no determinada';
      this.alerts.raise({ key: 'fps.drop', severity: 'info', category: 'performance', title: `Caída de FPS en ${s.fps.app}`, detail: `${f} FPS frente a una mediana de ${med}. Probable: ${cause}.`, cooldownMs: 120e3 });
    }
  }

  /** Sesiones de juego: comienza cuando hay FPS para la app en primer plano. */
  #trackGame(s) {
    const playing = s.fps?.fps > 0 && s.fg?.name && s.fps.app?.toLowerCase().startsWith(s.fg.name.toLowerCase());
    if (playing) {
      if (!this.#session || this.#session.app !== s.fps.app) this.#session = { app: s.fps.app, start: s.ts, n: 0, fpsSum: 0, lows: [], maxCpuT: 0, maxGpuT: 0, energyWh: 0, last: s.ts };
      const g = this.#session;
      g.n++; g.fpsSum += s.fps.fps; if (s.fps.low1) g.lows.push(s.fps.low1);
      g.maxCpuT = Math.max(g.maxCpuT, s.cpu.temp ?? 0); g.maxGpuT = Math.max(g.maxGpuT, s.gpu?.temp ?? 0);
      g.energyWh += ((s.power.total ?? 0) * (s.ts - g.last)) / 3600e3; g.last = s.ts;
    } else if (this.#session && s.ts - this.#session.last > 15e3) {
      const g = this.#session; this.#session = null;
      if (g.last - g.start < 120e3) return;
      const rec = { app: g.app, start: g.start, end: g.last, avgFps: Math.round(g.fpsSum / g.n), low1: g.lows.length ? Math.min(...g.lows) : null, maxCpuTemp: g.maxCpuT || null, maxGpuTemp: g.maxGpuT || null, energyWh: Math.round(g.energyWh) || null };
      this.sessions.unshift(rec); this.sessions.length = Math.min(this.sessions.length, 50);
      writeJson(dataPath('game-sessions.json'), this.sessions);
      this.alerts.raise({ key: `session.${g.start}`, severity: 'info', category: 'gaming', title: `Sesión terminada: ${g.app}`, detail: `${Math.round((g.last - g.start) / 60e3)} min · ${rec.avgFps} FPS de media · 1% low ${rec.low1 ?? '–'} · CPU máx ${rec.maxCpuTemp ?? '–'} °C · GPU máx ${rec.maxGpuTemp ?? '–'} °C` });
    }
  }

  #checkPorts(ports) {
    const key = (p) => `${p.proc ?? '?'}:${p.port}`;
    const current = new Set(ports.filter((p) => p.addr !== '127.0.0.1' && p.addr !== '::1').map(key));
    if (!this.#portsBaseline) {
      this.#portsBaseline = [...current];
      writeJson(dataPath('ports-baseline.json'), this.#portsBaseline);
      return;
    }
    const base = new Set(this.#portsBaseline);
    const fresh = [...current].filter((k) => !base.has(k) && !this.expected.has(k.toLowerCase()));
    for (const k of fresh) {
      const [proc, port] = k.split(':');
      this.alerts.raise({ key: `sec.port.${k}`, severity: 'warn', category: 'security', title: `Nuevo puerto abierto a la red: ${port}`, detail: `El proceso «${proc}» empezó a escuchar en el puerto ${port} en todas las interfaces. Si no lo reconoces, investígalo.`, cooldownMs: 24 * 3600e3 });
      this.audit.write({ event: 'security.new_listen_port', detail: { proc, port: Number(port) } });
      base.add(k);
    }
    if (fresh.length) { this.#portsBaseline = [...base]; writeJson(dataPath('ports-baseline.json'), this.#portsBaseline); }
  }

  /** Puntuación de salud 0–100 con motivos. */
  health() {
    const s = this.telemetry.last;
    if (!s) return { score: null, reasons: [] };
    const reasons = []; let score = 100;
    const pen = (n, why) => { score -= n; reasons.push({ penalty: n, why }); };
    if (s.cpu.temp >= 90) pen(25, `CPU a ${s.cpu.temp} °C`); else if (s.cpu.temp >= 80) pen(10, `CPU a ${s.cpu.temp} °C`);
    if (s.gpu?.temp >= 85) pen(15, `GPU a ${s.gpu.temp} °C`); else if (s.gpu?.temp >= 78) pen(5, `GPU a ${s.gpu.temp} °C`);
    if (s.ram.pct >= 90) pen(15, `RAM al ${s.ram.pct} %`); else if (s.ram.pct >= 80) pen(5, `RAM al ${s.ram.pct} %`);
    for (const d of s.storage) if (d.pct >= 90) pen(d.pct >= 97 ? 15 : 8, `${d.name} al ${d.pct} %`);
    for (const d of s.disks ?? []) if (d.life !== null && d.life <= 30) pen(d.life <= 10 ? 15 : 5, `${d.name}: ${d.life} % de vida`);
    for (const a of this.alerts.active()) {
      if (a.severity === 'crit') pen(15, a.title); else if (a.severity === 'warn' && a.category !== 'storage') pen(5, a.title);
    }
    if (s.host.uptime > 7 * 86400) pen(5, `${Math.floor(s.host.uptime / 86400)} días sin reiniciar`);
    return { score: Math.max(0, Math.round(score)), reasons };
  }
}
