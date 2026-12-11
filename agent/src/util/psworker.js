// Proceso PowerShell persistente con reinicio automático (backoff) y protocolo por líneas JSON.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

export class PsWorker extends EventEmitter {
  #proc = null; #backoff = 1000; #stopped = false; #pending = new Map(); #seq = 0;

  constructor(name, script, args = []) { super(); this.name = name; this.script = script; this.args = args; }

  start() {
    this.#stopped = false;
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script, ...this.args], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#proc = p;
    const startedAt = Date.now();
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg && msg.id !== undefined && this.#pending.has(msg.id)) {
        const { resolve, reject, timer } = this.#pending.get(msg.id);
        clearTimeout(timer); this.#pending.delete(msg.id);
        msg.ok ? resolve(msg.r) : reject(new Error(msg.e || 'error'));
      } else this.emit('message', msg);
    });
    let errBuf = '';
    p.stderr.on('data', (d) => { errBuf = (errBuf + d).slice(-2000); });
    p.on('error', (e) => console.warn(`[${this.name}] ${e.message}`));
    p.on('exit', (code) => {
      for (const { reject, timer } of this.#pending.values()) { clearTimeout(timer); reject(new Error(`${this.name} terminó`)); }
      this.#pending.clear();
      if (this.#stopped) return;
      if (Date.now() - startedAt > 60e3) this.#backoff = 1000;
      console.warn(`[${this.name}] salió (código ${code}). Reinicio en ${this.#backoff / 1000}s. ${errBuf.trim().split('\n')[0] ?? ''}`);
      setTimeout(() => this.start(), this.#backoff).unref();
      this.#backoff = Math.min(60e3, this.#backoff * 2);
    });
  }

  send(line) { if (this.#proc?.stdin.writable) this.#proc.stdin.write(line + '\n'); }

  /** Petición/respuesta (para el actuator). */
  call(op, a = {}, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (!this.#proc?.stdin.writable) return reject(new Error(`${this.name} no disponible`));
      const id = ++this.#seq;
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`${this.name}: tiempo agotado`)); }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.send(JSON.stringify({ id, op, a }));
    });
  }

  restart(args) { if (args) this.args = args; this.#proc?.kill(); }
  stop() { this.#stopped = true; this.#proc?.stdin.end(); this.#proc?.kill(); }
}
