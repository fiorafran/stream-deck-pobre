// Conexión USB: detecta móviles con depuración USB y crea un túnel `adb reverse`.
// En el móvil el PC queda disponible como https://localhost:<puerto> (sin red).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { TOOLS_DIR } from '../paths.js';

function findAdb(configured) {
  const candidates = [
    configured,
    path.join(TOOLS_DIR, 'platform-tools', 'adb.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'),
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(dir, 'adb.exe');
    if (dir && fs.existsSync(p)) return p;
  }
  return null;
}

const run = (bin, args) => new Promise((res) => execFile(bin, args, { windowsHide: true, timeout: 8000 }, (err, out) => res(err ? null : out)));

export class UsbBridge {
  devices = []; // [{serial, state, reversed}]
  #reversed = new Set();
  constructor({ port, adbPath }) {
    this.port = port;
    this.adb = findAdb(adbPath);
  }

  get available() { return !!this.adb; }

  start() {
    if (!this.adb) {
      console.log('[usb] adb no encontrado: el modo USB está desactivado (ver docs/INSTALACION.md).');
      return;
    }
    console.log(`[usb] adb: ${this.adb}`);
    const tick = async () => {
      const out = await run(this.adb, ['devices']);
      if (out === null) return;
      const list = out.split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2 && /^[\w.:-]{1,64}$/.test(p[0]));
      const seen = new Set();
      this.devices = [];
      for (const [serial, state] of list) {
        seen.add(serial);
        if (state === 'device' && !this.#reversed.has(serial)) {
          const ok = await run(this.adb, ['-s', serial, 'reverse', `tcp:${this.port}`, `tcp:${this.port}`]);
          if (ok !== null) { this.#reversed.add(serial); console.log(`[usb] Túnel USB activo con ${serial} → https://localhost:${this.port}`); }
        }
        this.devices.push({ serial: serial.slice(0, 4) + '…', state, reversed: this.#reversed.has(serial) });
      }
      for (const s of this.#reversed) if (!seen.has(s)) this.#reversed.delete(s);
    };
    tick();
    setInterval(tick, 5000).unref();
  }
}
