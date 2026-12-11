// Codificador ASN.1 DER mínimo (sólo lo necesario para X.509 v3 con ECDSA).
const B = (x) => (Buffer.isBuffer(x) ? x : Buffer.from(x));

function encLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag, ...parts) {
  const body = Buffer.concat(parts.map(B));
  return Buffer.concat([Buffer.from([tag]), encLen(body.length), body]);
}

export const seq = (...p) => tlv(0x30, ...p);
export const set = (...p) => tlv(0x31, ...p);
export const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
export const octet = (b) => tlv(0x04, b);
export const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
export const bitstr = (b, unused = 0) => tlv(0x03, Buffer.concat([Buffer.from([unused]), B(b)]));
/** Etiqueta de contexto [n]: constructed=true para EXPLICIT/estructuras, false para IMPLICIT primitivo. */
export const ctx = (n, constructed, ...p) => tlv((constructed ? 0xa0 : 0x80) | n, ...p);

export function int(v) {
  let b;
  if (Buffer.isBuffer(v)) b = v;
  else {
    let h = BigInt(v).toString(16);
    if (h.length % 2) h = '0' + h;
    b = Buffer.from(h, 'hex');
  }
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && !(b[i + 1] & 0x80)) i++;
  b = b.subarray(i);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

export function oid(str) {
  const p = str.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) {
    const stack = [n & 0x7f];
    let x = Math.floor(n / 128);
    while (x > 0) { stack.unshift((x & 0x7f) | 0x80); x = Math.floor(x / 128); }
    out.push(...stack);
  }
  return tlv(0x06, Buffer.from(out));
}

export function time(d) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = d.getUTCFullYear();
  const rest = pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + pad(d.getUTCHours())
    + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  if (y >= 1950 && y < 2050) return tlv(0x17, Buffer.from(String(y).slice(2) + rest));
  return tlv(0x18, Buffer.from(String(y) + rest));
}
