// Componentes de interfaz: toasts, modales, confirmación por pulsación prolongada, selectores.
import { $, h, html, raw, esc, vibrate } from './util.js';
import { icon, ICON_NAMES } from './icons.js';

export function toast(title, { body = '', kind = 'info', ms = 3200 } = {}) {
  const ic = { ok: 'check', err: 'x', warn: 'alert', info: 'info' }[kind] ?? 'info';
  const el = h('div', { class: `toast ${kind}` }, html`${raw(icon(ic))}<div><b>${title}</b>${body ? raw(`<span class="muted">${esc(body)}</span>`) : ''}</div>`);
  $('#toasts').append(el);
  const kill = () => { el.classList.add('out'); setTimeout(() => el.remove(), 300); };
  el.addEventListener('click', kill);
  setTimeout(kill, ms);
  while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
}

/** Abre un modal. content: HTML (ya escapado) o nodo. Devuelve {root, close, done:Promise}. */
export function modal(content, { onClose, dismissable = true } = {}) {
  const ov = $('#overlay');
  ov.innerHTML = '';
  const box = h('div', { class: 'modal panel', role: 'dialog', 'aria-modal': 'true' });
  if (typeof content === 'string') box.innerHTML = content; else box.append(content);
  ov.append(box);
  ov.classList.remove('hidden');
  let resolve;
  const done = new Promise((r) => (resolve = r));
  const close = (val) => { ov.classList.add('hidden'); ov.innerHTML = ''; ov.onclick = null; onClose?.(val); resolve(val); };
  ov.onclick = (e) => { if (dismissable && e.target === ov) close(null); };
  return { root: box, close, done };
}

/** Confirmación de operación crítica: mantener pulsado 1,5 s. Caduca con la confirmación del servidor. */
export function holdToConfirm(c) {
  const m = modal(html`
    <h2>${raw(icon('shield'))} Confirmar operación crítica</h2>
    <p>${c.summary}</p>
    <p class="dim" style="font-size:12px">Mantén pulsado para firmar la orden con la clave de este dispositivo. Caduca en <b class="num" id="cd">${c.expiresIn}</b> s.</p>
    <button class="btn danger hold" id="hold"><i class="fill"></i><span>Mantén pulsado para confirmar</span></button>
    <div class="actions"><button class="btn ghost" id="cancel">Cancelar</button></div>`);
  let left = c.expiresIn, timer = null;
  const iv = setInterval(() => { left--; const cd = $('#cd', m.root); if (cd) cd.textContent = left; if (left <= 0) m.close(false); }, 1000);
  const btn = $('#hold', m.root);
  const start = (e) => {
    e.preventDefault(); btn.classList.add('holding'); vibrate(20);
    timer = setTimeout(() => { vibrate([30, 40, 60]); m.close(true); }, 1500);
  };
  const stop = () => { btn.classList.remove('holding'); clearTimeout(timer); };
  btn.addEventListener('pointerdown', start);
  btn.addEventListener('pointerup', stop);
  btn.addEventListener('pointerleave', stop);
  btn.addEventListener('pointercancel', stop);
  $('#cancel', m.root).onclick = () => m.close(false);
  return m.done.then((v) => { clearInterval(iv); return !!v; });
}

export function confirmDialog(title, text, { ok = 'Aceptar', danger = false } = {}) {
  const m = modal(html`<h2>${title}</h2><p>${text}</p><div class="actions"><button class="btn ghost" data-v="0">Cancelar</button><button class="btn ${danger ? 'danger' : 'primary'}" data-v="1">${ok}</button></div>`);
  m.root.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) m.close(b.dataset.v === '1'); });
  return m.done.then(Boolean);
}

export function promptDialog(title, { value = '', placeholder = '', type = 'text' } = {}) {
  const m = modal(html`<h2>${title}</h2><div class="form"><input id="pv" type="${type}" value="${value}" placeholder="${placeholder}" maxlength="120"></div>
    <div class="actions"><button class="btn ghost" data-v="0">Cancelar</button><button class="btn primary" data-v="1">Aceptar</button></div>`);
  const inp = $('#pv', m.root); setTimeout(() => inp.focus(), 50);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.close(inp.value.trim()); });
  m.root.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) m.close(b.dataset.v === '1' ? inp.value.trim() : null); });
  return m.done;
}

export const COLORS = ['#3de1ff', '#7c5cff', '#ff3d7f', '#ffb347', '#2ee59d', '#ffcf5c', '#ff4d6d', '#5865f2', '#00e396', '#b26bff', '#e6eeff', '#8a97b8'];

export function iconPicker(selected) {
  return `<div class="picker">${ICON_NAMES.map((n) => `<button type="button" data-icon="${n}" class="${n === selected ? 'on' : ''}">${icon(n)}</button>`).join('')}</div>`;
}
export function colorPicker(selected) {
  return `<div class="picker">${COLORS.map((c) => `<button type="button" data-color="${c}" class="${c === selected ? 'on' : ''}"><i class="swatch" style="background:${c}"></i></button>`).join('')}</div>`;
}

/** Feedback visual de pulsación con ondas. */
export function ripple(el, e) {
  const r = el.getBoundingClientRect();
  const d = Math.max(r.width, r.height) / 2;
  const s = h('i', { class: 'ripple', style: `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px` });
  el.append(s);
  setTimeout(() => s.remove(), 600);
}
