import os from 'node:os';

const strip = (ip) => (ip?.startsWith('::ffff:') ? ip.slice(7) : ip ?? '');

export function isPrivateV4(ip) {
  const p = strip(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)
    || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
}

/** Sólo se aceptan conexiones desde loopback o redes privadas (nunca Internet). */
export const isAllowedRemote = (ip) => strip(ip) === '::1' || isPrivateV4(ip);
export const normalizeIp = strip;

/** IPv4 privadas del PC, ordenadas: Ethernet > Wi-Fi > virtuales. */
export function lanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal || !isPrivateV4(a.address) || a.address.startsWith('169.254.')) continue;
      const lname = name.toLowerCase();
      const kind = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier/.test(lname) ? 'virtual'
        : /wi-?fi|wlan|wireless|inal/.test(lname) ? 'wifi' : 'lan';
      out.push({ ip: a.address, iface: name, kind, netmask: a.netmask });
    }
  }
  const rank = { lan: 0, wifi: 1, virtual: 2 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind]);
}

export function allowedHostHeaders(port) {
  const names = ['localhost', '127.0.0.1', ...lanAddresses().map((a) => a.ip)];
  return new Set(names.map((n) => `${n}:${port}`));
}

export function allowedOrigins(port) {
  return new Set([...allowedHostHeaders(port)].map((h) => `https://${h}`));
}
