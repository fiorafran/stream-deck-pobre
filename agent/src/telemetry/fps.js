// FPS reales mediante Intel PresentMon (open source, MIT). Opcional: coloca PresentMon.exe en agent/tools/.
// Requiere ejecutar el agente como administrador o pertenecer al grupo "Performance Log Users".
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { TOOLS_DIR } from '../paths.js';

function findPresentMon(configured) {
  if (configured && fs.existsSync(configured)) return configured;
  if (!fs.existsSync(TOOLS_DIR)) return null;
  const f = fs.readdirSync(TOOLS_DIR).find((n) => /^presentmon.*\.exe$/i.test(n));
  return f ? path.join(TOOLS_DIR, f) : null;
}

export class FpsMonitor {
  #frames = new Map(); // pid -> {app, times:[ms timestamps], frametimes:[]}
  #proc = null;
  available = false;

  constructor({ presentMonPath, args }) {
    this.exe = findPresentMon(presentMonPath);
    this.args = args ?? ['--output_stdout', '--stop_existing_session', '--session_name', 'BrepoDeckFPS', '--no_console_stats'];
  }

  start() {
    if (!this.exe) { console.log('[fps] PresentMon no encontrado: FPS desactivado (opcional).'); return; }
    const p = spawn(this.exe, this.args, { windowsHide: true });
    this.#proc = p;
    let cols = null;
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      const parts = line.split(',');
      if (!cols) {
        if (/Application/i.test(line)) {
          cols = {
            app: parts.indexOf('Application'), pid: parts.indexOf('ProcessID'),
            ft: ['MsBetweenPresents', 'FrameTime', 'MsBetweenDisplayChange', 'msBetweenPresents'].map((c) => parts.indexOf(c)).find((i) => i >= 0),
          };
          this.available = cols.app >= 0 && cols.pid >= 0 && cols.ft >= 0;
        }
        return;
      }
      const pid = Number(parts[cols.pid]); const ft = Number(parts[cols.ft]);
      if (!pid || !(ft > 0 && ft < 1000)) return;
      let f = this.#frames.get(pid);
      if (!f) { f = { app: parts[cols.app], ts: [], ft: [] }; this.#frames.set(pid, f); }
      const now = Date.now();
      f.ts.push(now); f.ft.push(ft);
      while (f.ts.length && now - f.ts[0] > 60e3) { f.ts.shift(); f.ft.shift(); }
    });
    p.on('exit', (code) => {
      this.available = false;
      console.warn(`[fps] PresentMon terminó (código ${code}). ¿Falta ejecutar como administrador?`);
    });
    p.on('error', () => { this.available = false; });
  }

  /** FPS del proceso indicado (normalmente el de primer plano) o del más activo. */
  sample(pid) {
    const now = Date.now();
    for (const [k, f] of this.#frames) if (!f.ts.length || now - f.ts[f.ts.length - 1] > 5e3) this.#frames.delete(k);
    let f = pid ? this.#frames.get(pid) : null;
    if (!f) f = [...this.#frames.values()].sort((a, b) => b.ts.length - a.ts.length)[0];
    if (!f) return null;
    const last1s = f.ts.filter((t) => now - t <= 1000).length;
    const sorted = [...f.ft].sort((a, b) => b - a);
    const worst = sorted.slice(0, Math.max(1, Math.floor(sorted.length / 100)));
    const low1 = worst.length ? 1000 / (worst.reduce((a, b) => a + b, 0) / worst.length) : null;
    const avgFt = f.ft.slice(-60).reduce((a, b) => a + b, 0) / Math.min(60, f.ft.length);
    return { app: f.app, fps: last1s, low1: low1 ? Math.round(low1) : null, frametime: Math.round(avgFt * 10) / 10 };
  }

  stop() { this.#proc?.kill(); }
}
