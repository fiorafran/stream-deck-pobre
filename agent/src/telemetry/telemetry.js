// Fusión de fuentes de telemetría en un snapshot normalizado + historial en anillo.
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PsWorker } from '../util/psworker.js';
import { SCRIPTS_DIR } from '../paths.js';
import { parseLhm } from './lhm.js';
import { LhmHttp } from './lhmhttp.js';

const HIST_KEYS = ['cpu.load', 'cpu.temp', 'cpu.power', 'gpu.load', 'gpu.temp', 'gpu.power', 'ram.pct', 'net.rx', 'net.tx', 'disk.read', 'disk.write', 'fps'];
const VIRTUAL_GPU = /virtual|parsec|basic display|remote|microsoft basic|citrix|dameware|meta|spacedesk/i;
const r1 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10) / 10);

class Ring {
  constructor(size) { this.size = size; this.buf = []; }
  push(v) { this.buf.push(v); if (this.buf.length > this.size) this.buf.shift(); }
  values() { return this.buf; }
}

export class Telemetry extends EventEmitter {
  static = null;
  last = null;
  status = { fg: null, idleMs: 0, volume: null, muted: null, media: null };
  ports = [];
  lhmAvailable = false;
  #fine = Object.fromEntries(HIST_KEYS.map((k) => [k, new Ring(600)]));  // 1 s × 10 min
  #coarse = Object.fromEntries(HIST_KEYS.map((k) => [k, new Ring(720)])); // 10 s × 2 h
  #acc = Object.fromEntries(HIST_KEYS.map((k) => [k, []]));
  #accT = 0;
  #active = false;
  #fanSeen = new Set();

  constructor({ actuator, fps, lhmPath }) {
    super();
    this.lhmHttp = new LhmHttp({ exePath: lhmPath });
    this.actuator = actuator;
    this.fps = fps;
    this.sampler = new PsWorker('sampler', path.join(SCRIPTS_DIR, 'sampler.ps1'), ['-IntervalMs', '5000']);
    this.sampler.on('message', (m) => this.#onMessage(m));
  }

  start() {
    this.sampler.start();
    const poll = async () => {
      try { this.status = await this.actuator.call('status', {}, 4000); this.emit('status', this.status); } catch { /* actuator reiniciando */ }
      setTimeout(poll, this.#active ? 2000 : 10000).unref();
    };
    setTimeout(poll, 1500).unref();
    // LHM ≥ 0.9.5 (sin WMI): sondeo HTTP local al ritmo del muestreo.
    if (this.lhmHttp.exe) {
      const lp = async () => { await this.lhmHttp.poll(); setTimeout(lp, this.#active ? 1000 : 5000).unref(); };
      lp();
    }
  }

  /** Con clientes mirando: 1 s. Sin clientes: 5 s (ahorro de energía; las alertas siguen activas). */
  setActive(active) {
    if (active === this.#active) return;
    this.#active = active;
    this.sampler.send(`interval ${active ? 1000 : 5000}`);
  }

  #onMessage(m) {
    if (m.type === 'static') { this.static = m; return; }
    if (m.type !== 'tick') return;
    if (m.ports) { this.ports = m.ports; this.emit('ports', m.ports); }
    const snap = this.#build(m);
    this.last = snap;
    this.#record(snap);
    this.emit('snapshot', snap);
  }

  #build(m) {
    const st = this.static ?? { cpu: {}, gpus: [], os: {}, machine: {} };
    const lhm = parseLhm(m.lhm?.s?.length ? m.lhm : this.lhmHttp.latest);
    // Oculta conectores de ventilador sin nada enchufado (0 RPM desde siempre); los que giraron siguen visibles.
    if (lhm) lhm.fans = lhm.fans.filter((f) => { if (f.rpm > 0) this.#fanSeen.add(f.id); return this.#fanSeen.has(f.id) || /gpu/i.test(f.name); });
    this.lhmAvailable = !!lhm;

    const total = os.totalmem(), free = os.freemem();
    const ram = { used: total - free, total, pct: r1(((total - free) / total) * 100) };

    // GPU: contadores de Windows (cualquier fabricante) + LHM si existe.
    const physical = (st.gpus ?? []).filter((g) => !VIRTUAL_GPU.test(g.name)).sort((a, b) => (b.vram ?? 0) - (a.vram ?? 0));
    const adapters = (m.gpu ?? []).filter((a) => a.dedicated > 0).sort((a, b) => b.dedicated - a.dedicated);
    const gpus = physical.map((g, i) => {
      const a = adapters[i] ?? {};
      const l = lhm?.gpus?.[i] ?? {};
      return {
        name: g.name, driver: g.driver,
        load: l.load ?? a.util ?? null,
        memUsed: l.memUsed ? l.memUsed * 1048576 : a.dedicated ?? null,
        memTotal: l.memTotal ? l.memTotal * 1048576 : g.vram ?? null,
        temp: l.temp ?? null, hotspot: l.hotspot ?? null, memTemp: l.memTemp ?? null,
        power: l.power ?? null, clock: l.clock ?? null, memClock: l.memClock ?? null,
        fan: l.fan ?? null, fanPct: l.fanPct ?? null,
        engines: a.engines ?? null,
      };
    });

    const io = new Map();
    for (const d of m.disks ?? []) for (const letter of d.name.match(/[a-z]:/gi) ?? []) io.set(letter.toUpperCase(), d);
    const storage = (m.drives ?? this.last?.storage ?? []).map((d) => {
      const x = io.get(d.name) ?? {};
      const used = d.total - d.free;
      return { name: d.name, label: d.label, fs: d.fs, total: d.total, used, free: d.free, pct: r1((used / d.total) * 100), read: x.read ?? 0, write: x.write ?? 0, active: x.active ?? 0 };
    });

    const nets = (m.net ?? []).filter((n) => !/isatap|teredo|loopback|pseudo/i.test(n.name));
    const net = { rx: nets.reduce((a, n) => a + (n.rx ?? 0), 0), tx: nets.reduce((a, n) => a + (n.tx ?? 0), 0), ifaces: nets };

    const fg = this.status.fg;
    let fps = this.fps?.available ? this.fps.sample(fg?.pid) : null;
    // Respaldo: FPS del driver de AMD vía LHM (juegos a pantalla completa) cuando no hay lector ETW.
    const driverFps = gpus.length ? lhm?.gpus?.find((g) => g.driverFps !== null)?.driverFps ?? null : null;
    if (!fps && !this.fps?.available && driverFps > 0) fps = { app: fg?.name ?? null, fps: Math.round(driverFps), low1: null, frametime: r1(1000 / driverFps), source: 'amd' };
    const gpuPower = gpus.reduce((a, g) => a + (g.power ?? 0), 0);
    const cpuPower = lhm?.cpu.power ?? null;

    return {
      ts: Date.now(),
      host: { name: st.machine?.host ?? os.hostname(), os: st.os?.name, build: st.os?.build, board: st.machine?.board, uptime: Math.round(os.uptime()) },
      cpu: {
        name: st.cpu?.name ?? os.cpus()[0]?.model, cores: st.cpu?.cores, threads: st.cpu?.threads,
        load: m.cpu?.total ?? null, perCore: m.cpu?.cores ?? [], mhz: m.cpu?.mhz ?? lhm?.cpu.clock ?? null,
        temp: lhm?.cpu.temp ?? null, power: cpuPower, voltage: lhm?.cpu.voltage ?? null,
      },
      gpus, gpu: gpus[0] ?? null, ram, storage, net,
      disks: lhm?.disks ?? [],
      fans: lhm?.fans ?? [], temps: lhm?.temps ?? [], voltages: lhm?.voltages ?? [], storageTemps: lhm?.storageTemps ?? [],
      power: { cpu: cpuPower, gpu: gpuPower || null, total: cpuPower !== null || gpuPower ? r1((cpuPower ?? 0) + gpuPower) : null },
      fps,
      procs: m.procs ?? this.last?.procs ?? { count: 0, cpu: [], mem: [] },
      fg, idleSec: Math.round((this.status.idleMs ?? 0) / 1000),
      audio: { volume: this.status.volume, muted: this.status.muted }, media: this.status.media,
      sources: { lhm: !!lhm, fps: this.fps?.available ? 'etw' : driverFps !== null ? 'amd' : null, fpsReason: this.fps?.reason ?? null },
    };
  }

  #record(s) {
    const v = {
      'cpu.load': s.cpu.load, 'cpu.temp': s.cpu.temp, 'cpu.power': s.cpu.power,
      'gpu.load': s.gpu?.load ?? null, 'gpu.temp': s.gpu?.temp ?? null, 'gpu.power': s.gpu?.power ?? null,
      'ram.pct': s.ram.pct, 'net.rx': s.net.rx, 'net.tx': s.net.tx,
      'disk.read': s.storage.reduce((a, d) => a + d.read, 0), 'disk.write': s.storage.reduce((a, d) => a + d.write, 0),
      fps: s.fps?.fps ?? null,
    };
    for (const k of HIST_KEYS) {
      this.#fine[k].push([s.ts, v[k]]);
      if (v[k] !== null) this.#acc[k].push(v[k]);
    }
    if (s.ts - this.#accT >= 10e3) {
      for (const k of HIST_KEYS) {
        const a = this.#acc[k];
        this.#coarse[k].push([s.ts, a.length ? r1(a.reduce((x, y) => x + y, 0) / a.length) : null]);
        this.#acc[k] = [];
      }
      this.#accT = s.ts;
    }
  }

  history(key, range = 'fine') {
    if (!HIST_KEYS.includes(key)) return null;
    return (range === 'coarse' ? this.#coarse : this.#fine)[key].values();
  }

  get historyKeys() { return HIST_KEYS; }
}
