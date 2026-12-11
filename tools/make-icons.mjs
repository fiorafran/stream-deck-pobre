// Genera los PNG del manifest sin dependencias (rasterizado procedural + zlib).
import zlib from 'node:zlib'; import fs from 'node:fs'; import path from 'node:path';
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(S) {
  const raw = Buffer.alloc((S * 4 + 1) * S);
  const inR = (x, y, x0, y0, w, r) => { const cx = Math.min(Math.max(x, x0 + r), x0 + w - r), cy = Math.min(Math.max(y, y0 + r), y0 + w - r); return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + w; };
  for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; for (let x = 0; x < S; x++) {
    const u = x / S * 512, v = y / S * 512, t = (u + v) / 1024; let c = [4, 6, 12, 255];
    const grad = [61 + (124 - 61) * t, 225 + (92 - 225) * t, 255, 255];
    const tiles = [[96, 96, 1], [276, 96, 0], [96, 276, 0], [276, 276, .55]];
    for (const [x0, y0, fill] of tiles) {
      const outer = inR(u, v, x0, y0, 140, 32), inner = inR(u, v, x0 + 20, y0 + 20, 100, 16);
      if (fill === 1 && outer) c = grad; else if (fill === 0 && outer && !inner) c = grad; else if (fill > 0 && fill < 1 && outer) c = grad.map((g, i) => i < 3 ? g * fill + c[i] * (1 - fill) : 255);
    }
    raw.set(c.map(Math.round), y * (S * 4 + 1) + 1 + x * 4);
  } }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(S, 0); ih.writeUInt32BE(S, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const out = path.resolve(import.meta.dirname, '..', 'web', 'icons');
for (const s of [192, 512]) fs.writeFileSync(path.join(out, `icon-${s}.png`), png(s));
console.log('Iconos generados en', out);
