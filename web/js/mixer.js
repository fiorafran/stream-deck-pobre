// Mezclador de volumen: volumen general + una fila por aplicación con audio (sesiones de Windows).
// Cada cambio pasa por las acciones autorizadas (audio.volume / audio.app.volume / audio.app.mute), auditadas en el PC.
import { $, $$, html, raw, vibrate } from './util.js';
import { icon } from './icons.js';
import { agent } from './api.js';
import { modal, toast } from './ui.js';

const iconCache = new Map(); // key -> objectURL | null

/** Envía como mucho un cambio cada `ms` por control y siempre el último valor. */
function throttled(fn, ms = 250) {
  let last = 0, timer = null, pending = null;
  return (v) => {
    pending = v;
    const run = () => { last = Date.now(); timer = null; const x = pending; pending = null; fn(x); };
    const wait = ms - (Date.now() - last);
    if (wait <= 0) run(); else if (!timer) timer = setTimeout(run, wait);
  };
}

function row(key, name, vol, muted, { master = false, active = false } = {}) {
  return html`<div class="mx-row${master ? ' master' : ''}${active ? ' active' : ''}" data-k="${key}">
    <span class="mx-ico" data-ico>${raw(icon(master ? 'volup' : key === 'system' ? 'bell' : 'music'))}</span>
    <span class="mx-name">${name}</span>
    <input type="range" min="0" max="100" step="1" value="${vol ?? 0}" aria-label="Volumen de ${name}">
    <span class="mx-val">${vol ?? '–'}</span>
    <button class="icon-btn mx-mute${muted ? ' on' : ''}" aria-label="Silenciar ${name}">${raw(icon(muted ? 'mute' : 'volup'))}</button>
  </div>`;
}

export function openMixer() {
  const m = modal(html`<div class="mx-head"><h2>${raw(icon('sliders'))} Mezclador</h2><button class="icon-btn" data-close aria-label="Cerrar">${raw(icon('x'))}</button></div>
    <div class="mx-list" data-list><span class="na">Cargando…</span></div>`);
  m.root.classList.add('mixer');
  const list = $('[data-list]', m.root);
  const busy = new Map(); // key -> último toque (no pisar lo que el usuario está moviendo)
  const senders = new Map();
  let keys = '', timer = null, open = true;

  const send = (key, level) => {
    if (!senders.has(key)) senders.set(key, throttled((lv) => {
      const p = key === '__master' ? agent.action('audio.volume', { level: lv }) : agent.action('audio.app.volume', { app: key, level: lv });
      p.catch((e) => toast('No se pudo cambiar el volumen', { body: e.message, kind: 'err' }));
    }));
    senders.get(key)(level);
  };

  const paintIcons = () => {
    for (const r of $$('.mx-row:not(.master)', list)) {
      const k = r.dataset.k; if (k === 'system' || !r.dataset.hasIcon) continue;
      const set = (u) => { if (u) $('[data-ico]', r).innerHTML = `<img alt="" src="${u}">`; };
      if (iconCache.has(k)) { set(iconCache.get(k)); continue; }
      agent.image(`/api/audio/icon/${encodeURIComponent(k)}`).then((u) => { iconCache.set(k, u); set(u); }, () => iconCache.set(k, null));
    }
  };

  const load = async () => {
    let r;
    try { r = await agent.get('/api/audio'); } catch (e) { list.innerHTML = html`<span class="na">${e.message}</span>`; return; }
    if (!open) return;
    const k = ['__master', ...r.sessions.map((s) => s.key)].join('|');
    if (k !== keys) {
      keys = k;
      list.innerHTML = row('__master', 'Volumen general', r.master.volume, r.master.muted, { master: true })
        + (r.sessions.length ? r.sessions.map((s) => row(s.key, s.name, s.volume, s.muted, { active: s.active })).join('') : '<span class="na">Ninguna aplicación está usando el audio ahora mismo.</span>');
      for (const s of r.sessions) if (s.hasIcon) $(`.mx-row[data-k="${CSS.escape(s.key)}"]`, list).dataset.hasIcon = '1';
      paintIcons();
    } else {
      const upd = (key, vol, muted, active) => {
        const el = $(`.mx-row[data-k="${CSS.escape(key)}"]`, list); if (!el) return;
        if (Date.now() - (busy.get(key) ?? 0) > 2500) { $('input', el).value = vol; $('.mx-val', el).textContent = vol; }
        const b = $('.mx-mute', el); b.classList.toggle('on', muted); b.innerHTML = icon(muted ? 'mute' : 'volup');
        el.classList.toggle('active', !!active);
      };
      upd('__master', r.master.volume, r.master.muted);
      for (const s of r.sessions) upd(s.key, s.volume, s.muted, s.active);
    }
  };

  list.addEventListener('input', (e) => {
    const inp = e.target.closest('input[type=range]'); if (!inp) return;
    const key = inp.closest('.mx-row').dataset.k;
    busy.set(key, Date.now());
    inp.closest('.mx-row').querySelector('.mx-val').textContent = inp.value;
    send(key, Number(inp.value));
  });
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('.mx-mute'); if (!b) return;
    const key = b.closest('.mx-row').dataset.k; const on = !b.classList.contains('on');
    vibrate(10);
    b.classList.toggle('on', on); b.innerHTML = icon(on ? 'mute' : 'volup');
    try { await (key === '__master' ? agent.action('audio.mute', { on }) : agent.action('audio.app.mute', { app: key, on })); }
    catch (err) { toast('No se pudo silenciar', { body: err.message, kind: 'err' }); }
    setTimeout(load, 300);
  });
  $('[data-close]', m.root).onclick = () => m.close(null);

  const tick = async () => { await load(); if (open) timer = setTimeout(tick, 2500); };
  tick();
  m.done.then(() => { open = false; clearTimeout(timer); });
  return m.done;
}
