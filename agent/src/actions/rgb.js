// Cliente mínimo del SDK de OpenRGB (gratuito, open source). Sólo 127.0.0.1.
// Soporta: listar/cargar perfiles y aplicar un color fijo a todos los dispositivos.
import net from 'node:net';

const HDR = 16;
const PROTO = 2;
const PKT = { CONTROLLER_COUNT: 0, CONTROLLER_DATA: 1, PROTOCOL_VERSION: 40, SET_CLIENT_NAME: 50, PROFILE_LIST: 150, LOAD_PROFILE: 152, UPDATELEDS: 1050, SETCUSTOMMODE: 1100 };

function header(dev, id, size) {
  const b = Buffer.alloc(HDR);
  b.write('ORGB', 0, 'ascii'); b.writeUInt32LE(dev, 4); b.writeUInt32LE(id, 8); b.writeUInt32LE(size, 12);
  return b;
}

class Conn {
  #sock; #buf = Buffer.alloc(0); #waiters = [];
  connect(host, port) {
    return new Promise((res, rej) => {
      this.#sock = net.createConnection({ host, port, timeout: 3000 }, res);
      this.#sock.on('error', rej);
      this.#sock.on('timeout', () => { this.#sock.destroy(); rej(new Error('OpenRGB no responde')); });
      this.#sock.on('data', (d) => { this.#buf = Buffer.concat([this.#buf, d]); this.#pump(); });
    });
  }
  #pump() {
    while (this.#buf.length >= HDR && this.#waiters.length) {
      const size = this.#buf.readUInt32LE(12);
      if (this.#buf.length < HDR + size) return;
      const id = this.#buf.readUInt32LE(8);
      const body = this.#buf.subarray(HDR, HDR + size);
      this.#buf = this.#buf.subarray(HDR + size);
      const i = this.#waiters.findIndex((w) => w.id === id);
      if (i >= 0) this.#waiters.splice(i, 1)[0].res(body);
    }
  }
  send(dev, id, data = Buffer.alloc(0)) { this.#sock.write(Buffer.concat([header(dev, id, data.length), data])); }
  request(dev, id, data) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('OpenRGB: tiempo agotado')), 3000);
      this.#waiters.push({ id, res: (b) => { clearTimeout(t); res(b); } });
      this.send(dev, id, data);
    });
  }
  close() { this.#sock?.end(); }
}

class Reader {
  o = 0;
  constructor(b) { this.b = b; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  str() { const n = this.u16(); const s = this.b.toString('utf8', this.o, this.o + n).replace(/\0$/, ''); this.o += n; return s; }
  skip(n) { this.o += n; }
}

/** Devuelve el nº de LEDs de un controlador (formato del protocolo 2). */
function ledCount(body) {
  const r = new Reader(body);
  r.u32(); r.u32(); // data_size, type
  for (let i = 0; i < 6; i++) r.str(); // name, vendor, description, version, serial, location
  const modes = r.u16(); r.u32();
  for (let m = 0; m < modes; m++) {
    r.str(); r.skip(4 * 9); const nc = r.u16(); r.skip(4 * nc);
  }
  const zones = r.u16();
  for (let z = 0; z < zones; z++) {
    r.str(); r.skip(4 * 4); const ml = r.u16(); if (ml > 0) r.skip(ml);
  }
  return r.u16();
}

export class OpenRgb {
  constructor({ host = '127.0.0.1', port = 6742 } = {}) { this.host = host; this.port = port; }

  async #session(fn) {
    const c = new Conn();
    await c.connect(this.host, this.port);
    try {
      const v = Buffer.alloc(4); v.writeUInt32LE(PROTO);
      await c.request(0, PKT.PROTOCOL_VERSION, v);
      c.send(0, PKT.SET_CLIENT_NAME, Buffer.from('BrepoDeck\0'));
      return await fn(c);
    } finally { c.close(); }
  }

  profiles() {
    return this.#session(async (c) => {
      const r = new Reader(await c.request(0, PKT.PROFILE_LIST));
      r.u32(); const n = r.u16();
      return Array.from({ length: n }, () => r.str());
    });
  }

  loadProfile(name) {
    return this.#session(async (c) => { c.send(0, PKT.LOAD_PROFILE, Buffer.from(`${name}\0`, 'utf8')); });
  }

  /** Color fijo en todos los controladores. hex = 'RRGGBB'. */
  setColor(hex) {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return this.#session(async (c) => {
      const count = (await c.request(0, PKT.CONTROLLER_COUNT)).readUInt32LE(0);
      let done = 0;
      for (let d = 0; d < count; d++) {
        try {
          const v = Buffer.alloc(4); v.writeUInt32LE(PROTO);
          const leds = ledCount(await c.request(d, PKT.CONTROLLER_DATA, v));
          c.send(d, PKT.SETCUSTOMMODE);
          const data = Buffer.alloc(4 + 2 + 4 * leds);
          data.writeUInt32LE(data.length, 0); data.writeUInt16LE(leds, 4);
          for (let i = 0; i < leds; i++) data.writeUInt32LE(r | (g << 8) | (b << 16), 6 + 4 * i);
          c.send(d, PKT.UPDATELEDS, data);
          done++;
        } catch { /* controlador incompatible: se omite */ }
      }
      await new Promise((res) => setTimeout(res, 150));
      return done;
    });
  }
}
