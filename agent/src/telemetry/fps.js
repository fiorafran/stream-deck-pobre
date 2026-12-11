// FPS reales de cualquier juego/app sin dependencias: scripts/fpsetw.ps1 escucha las trazas ETW de Windows
// (eventos de presentación de DXGI, D3D9 y DxgKrnl: lo mismo que usa PresentMon). Solo lectura.
// Requiere administrador o pertenecer al grupo «Usuarios del registro de rendimiento»
// (`node src/cli.js fps-setup` lo configura una vez). Sin permiso queda desactivado y la telemetría
// usa, si existe, el sensor «Fullscreen FPS» que el driver de AMD publica en LibreHardwareMonitor.
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { SCRIPTS_DIR, DATA_DIR } from '../paths.js';

const WINDOW_MS = 30e3;   // ventana del 1 % low
const STALE_MS = 2e3;     // sin fotogramas en este tiempo = el proceso dejó de renderizar
// Un nombre por instalación (carpeta de datos): otra instancia (p. ej. pruebas) no cierra la sesión de esta.
export const fpsSessionName = (dir = DATA_DIR) => `BrepoDeckFPS-${crypto.createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 8)}`;
const SESSION = fpsSessionName();

export class FpsMonitor {
  #frames = new Map(); // pid -> { app, src, last, ts:[], ft:[] }
  #proc = null;
  #stopped = false;
  #backoff = 5000;
  #exitHook = false;
  available = false;
  /** null | 'access' (falta permiso) | 'error' */
  reason = null;

  constructor({ script } = {}) {
    this.script = script ?? path.join(SCRIPTS_DIR, 'fpsetw.ps1');
  }

  start() {
    this.#stopped = false;
    // Node mata a sus hijos de golpe al terminar (job de Windows), sin que el lector cierre su sesión ETW:
    // se cierra desde aquí. Si el agente muere sin pasar por aquí, el próximo arranque la limpia.
    if (!this.#exitHook) { this.#exitHook = true; process.once('exit', () => this.closeSession()); }
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, '-Session', SESSION, '-ParentPid', String(process.pid)], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#proc = p;
    const startedAt = Date.now();
    let errBuf = '';
    p.stderr.on('data', (d) => { errBuf = (errBuf + d).slice(-2000); });
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      line = line.replace(/^﻿/, '').trim();
      if (!line) return;
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.ready) { this.available = true; this.reason = null; console.log('[fps] Contador de FPS activo (trazas ETW de Windows).'); return; }
      if (m.error) { this.reason = m.error === 'access' ? 'access' : 'error'; return; }
      if (m.p) this.#ingest(m.p);
    });
    p.on('error', () => { this.available = false; this.reason = 'error'; });
    p.on('exit', (code) => {
      this.available = false;
      this.#frames.clear();
      if (this.#stopped) return;
      if (this.reason === 'access') {
        console.log('[fps] Sin permiso para leer las trazas de Windows: FPS por ETW desactivado. Ejecuta «node src/cli.js fps-setup» una vez.');
        return; // no se reintenta: el permiso cambia al volver a iniciar sesión (y con ello se reinicia el agente)
      }
      if (Date.now() - startedAt > 60e3) this.#backoff = 5000;
      console.warn(`[fps] El lector de FPS salió (código ${code}). Reinicio en ${this.#backoff / 1000}s. ${errBuf.trim().split('\n')[0] ?? ''}`);
      setTimeout(() => { if (!this.#stopped) this.start(); }, this.#backoff).unref();
      this.#backoff = Math.min(300e3, this.#backoff * 2);
    });
  }

  #ingest(procs) {
    const now = Date.now();
    for (const [k, v] of Object.entries(procs)) {
      const pid = Number(k);
      let f = this.#frames.get(pid);
      if (!f) { f = { app: v.n, src: v.s, ts: [], ft: [] }; this.#frames.set(pid, f); }
      f.src = v.s; f.last = now;
      for (const ft of v.ft) { f.ts.push(now); f.ft.push(ft); }
      let drop = 0;
      while (drop < f.ts.length && now - f.ts[drop] > WINDOW_MS) drop++;
      if (drop) { f.ts.splice(0, drop); f.ft.splice(0, drop); }
    }
    for (const [pid, f] of this.#frames) if (now - f.last > 10e3) this.#frames.delete(pid);
  }

  /**
   * FPS del proceso indicado (el de primer plano). Solo ese: el escritorio, el navegador u otras apps
   * también presentan fotogramas y mostrar los suyos con un juego en segundo plano confundiría.
   */
  sample(pid) {
    const f = pid ? this.#frames.get(pid) : null;
    if (!f || !f.ft.length || Date.now() - f.last > STALE_MS) return null;
    // FPS del último segundo de fotogramas (por tiempos de fotograma, no por llegada de lotes).
    let sum = 0, n = 0;
    for (let i = f.ft.length - 1; i >= 0 && sum < 1000; i--) { sum += f.ft[i]; n++; }
    const fps = sum > 0 ? Math.round((n * 1000) / sum) : null;
    // 1 % low: media del peor 1 % de tiempos de fotograma de la ventana.
    const sorted = [...f.ft].sort((a, b) => b - a);
    const worst = sorted.slice(0, Math.max(1, Math.floor(sorted.length / 100)));
    const low1 = Math.round(1000 / (worst.reduce((a, b) => a + b, 0) / worst.length));
    return { app: f.app, fps, low1: Math.min(low1, fps ?? low1), frametime: Math.round((sum / n) * 10) / 10, source: 'etw' };
  }

  /** Cierra la sesión ETW (síncrono: válido en el evento «exit» del proceso). */
  closeSession() {
    try { spawnSync('logman.exe', ['stop', SESSION, '-ets'], { windowsHide: true, timeout: 3000, stdio: 'ignore' }); } catch { /* no existía */ }
  }

  stop() {
    this.#stopped = true;
    try { this.#proc?.stdin.write('exit\n'); } catch { /* ya cerrado */ }
    const p = this.#proc;
    setTimeout(() => { try { p?.kill(); } catch { /* ya terminó */ } }, 1500).unref();
  }
}
