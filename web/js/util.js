// Utilidades: formateo, DOM seguro (escape siempre), almacenamiento.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapa SIEMPRE cualquier dato antes de interpolarlo en HTML (anti-XSS). */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/** Plantilla HTML con escape automático de interpolaciones; usa raw() para HTML de confianza (iconos). */
export function html(strings, ...vals) {
  return strings.reduce((out, s, i) => out + s + (i < vals.length ? (vals[i]?.__raw ?? (Array.isArray(vals[i]) ? vals[i].map((x) => x?.__raw ?? esc(x)).join('') : esc(vals[i]))) : ''), '');
}
export const raw = (s) => ({ __raw: s });

export function h(tag, attrs = {}, inner = '') {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? '' : v);
  }
  if (inner) el.innerHTML = inner;
  return el;
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const nf = (d) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
export const n = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? '–' : nf(d).format(v));
export const pct = (v) => (v === null || v === undefined ? '–' : `${Math.round(v)}`);

export function bytes(b, d = 1) {
  if (b === null || b === undefined) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = b;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${nf(i >= 3 ? d : 0).format(x)} ${u[i]}`;
}
export const rate = (b) => (b === null || b === undefined ? '–' : `${bytes(b)}/s`);
export function bits(bps) {
  const b = (bps ?? 0) * 8;
  if (b >= 1e9) return `${nf(2).format(b / 1e9)} Gb/s`;
  if (b >= 1e6) return `${nf(1).format(b / 1e6)} Mb/s`;
  return `${nf(0).format(b / 1e3)} kb/s`;
}

export function price(v, cur = '') {
  if (v === null || v === undefined) return '–';
  const d = Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 1 ? 2 : 4;
  const s = nf(d).format(v);
  const sym = { USD: '$', EUR: '€', GBP: '£', JPY: '¥' }[cur?.toUpperCase()] ?? '';
  return sym ? `${sym}${s}` : s;
}
export const sign = (v, d = 2) => (v === null || v === undefined ? '–' : `${v >= 0 ? '+' : ''}${nf(d).format(v)}%`);

export function duration(sec) {
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600), mm = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${hh} h` : hh ? `${hh} h ${mm} min` : `${mm} min`;
}
export const time = (d) => new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
export const dateLong = (d) => new Date(d).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });

export function tempClass(t, warn = 80, crit = 90) { return t >= crit ? 'crit' : t >= warn ? 'warn' : ''; }
export function levelClass(p, warn = 80, crit = 92) { return p >= crit ? 'crit' : p >= warn ? 'warn' : ''; }

// Migración del nombre anterior: claves «nexo.*» → «brepo.*» (una vez).
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (!k?.startsWith('nexo.')) continue;
    const n = `brepo.${k.slice(5)}`;
    if (localStorage.getItem(n) === null) localStorage.setItem(n, localStorage.getItem(k));
    localStorage.removeItem(k);
  }
} catch { /* almacenamiento no disponible */ }

export const local = {
  get(k, d) { try { const v = localStorage.getItem(`brepo.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem(`brepo.${k}`, JSON.stringify(v)); },
  del(k) { localStorage.removeItem(`brepo.${k}`); },
};

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const vibrate = (p) => { if (local.get('haptics', true) && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(p); };
