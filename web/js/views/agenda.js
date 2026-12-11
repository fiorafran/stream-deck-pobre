// Agenda: eventos locales editables + calendarios ICS del PC (solo lectura), reloj y clima del día.
import { $, h, html, raw, time } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { modal, toast, confirmDialog } from '../ui.js';

const DAY = 86400e3;
const dayKey = (d) => new Date(d).toDateString();

export function renderAgenda(main) {
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);
  view.innerHTML = html`<div class="toolbar"><h2>Agenda</h2><button class="btn sm primary" id="new">${raw(icon('plus'))} Evento</button></div>
    <div class="cols"><div class="panel section"><div id="list" class="list"><div class="center"><div class="spinner"></div></div></div></div>
    <div><div class="panel section"><h3>${raw(icon('clock'))} Ahora</h3><div class="num" id="now" style="font-size:44px;font-weight:200;line-height:1"></div><div class="muted" id="date" style="text-transform:capitalize"></div></div>
    <div class="panel section" id="wx"><h3>${raw(icon('sun'))} Próximas horas</h3><div id="hours" style="display:flex;gap:12px;overflow-x:auto;font-size:12px;text-align:center" class="num"></div></div></div></div>`;

  const tick = () => { const d = new Date(); $('#now', view).textContent = d.toLocaleTimeString('es-ES'); $('#date', view).textContent = d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); };
  tick(); const iv = setInterval(tick, 1000);

  async function load() {
    try {
      const evs = await agent.get(`/api/calendar?from=${new Date().setHours(0, 0, 0, 0)}&to=${Date.now() + 14 * DAY}`);
      const byDay = new Map();
      for (const e of evs) { const k = dayKey(e.start); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
      const today = dayKey(Date.now()), tomorrow = dayKey(Date.now() + DAY);
      $('#list', view).innerHTML = byDay.size ? [...byDay].map(([k, list]) => html`<div class="day-h">${k === today ? 'Hoy' : k === tomorrow ? 'Mañana' : new Date(k).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'short' })}</div>
        ${raw(list.map((e) => html`<div class="item" data-id="${e.id}" data-ro="${e.readOnly ? 1 : 0}"><span class="ev-bar" style="background:${e.color ?? 'var(--accent)'}"></span><span class="ev-time">${e.allDay ? 'Día' : time(e.start)}</span>
          <div class="grow"><div class="t">${e.title}</div><div class="s">${e.location ?? ''}${e.allDay ? '' : ` · hasta ${time(e.end)}`} · ${e.source}</div></div>
          ${raw(e.readOnly ? '' : `<button class="icon-btn" data-del="${e.id}" aria-label="Borrar">${icon('trash')}</button>`)}</div>`).join(''))}`).join('')
        : '<div class="center" style="min-height:120px">Sin eventos en las próximas dos semanas</div>';
    } catch (e) { $('#list', view).innerHTML = `<div class="center">${e.message}</div>`; }
    try {
      const w = await agent.get('/api/weather');
      $('#hours', view).innerHTML = w.hourly.map((x) => html`<div><div class="muted">${time(x.t)}</div>${raw(icon(x.icon))}<div>${Math.round(x.temp)}°</div><div class="dim">${x.pop ?? 0}%</div></div>`).join('');
    } catch { $('#wx', view).classList.add('hidden'); }
  }

  $('#list', view).onclick = async (e) => {
    const d = e.target.closest('[data-del]');
    if (!d) return;
    if (await confirmDialog('Borrar evento', '¿Seguro que quieres borrarlo?', { ok: 'Borrar', danger: true })) { await agent.del(`/api/calendar/${encodeURIComponent(d.dataset.del)}`); load(); }
  };
  $('#new', view).onclick = () => newEvent().then((ok) => ok && load());

  load();
  return { destroy: () => clearInterval(iv) };
}

function newEvent() {
  const now = new Date(Date.now() + 3600e3); now.setMinutes(0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const dl = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const m = modal(html`<h2>Nuevo evento</h2><div class="form">
    <label>Título<input id="t" maxlength="120" placeholder="Reunión, partida, recordatorio…"></label>
    <div class="two"><label>Fecha<input id="d" type="date" value="${dl}"></label><label>Hora<input id="h" type="time" value="${pad(now.getHours())}:00"></label></div>
    <div class="two"><label>Duración (min)<input id="dur" type="number" value="60" min="5" max="1440"></label><label>Aviso (min antes)<input id="rem" type="number" value="10" min="0" max="1440"></label></div>
    <label>Lugar<input id="loc" maxlength="120"></label></div>
    <div class="actions"><button class="btn ghost" id="c">Cancelar</button><button class="btn primary" id="s">Guardar</button></div>`);
  setTimeout(() => $('#t', m.root).focus(), 50);
  $('#c', m.root).onclick = () => m.close(false);
  $('#s', m.root).onclick = async () => {
    const title = $('#t', m.root).value.trim();
    if (!title) { toast('Pon un título', { kind: 'warn' }); return; }
    const start = new Date(`${$('#d', m.root).value}T${$('#h', m.root).value}`);
    const end = new Date(start.getTime() + Number($('#dur', m.root).value) * 60e3);
    try {
      await agent.post('/api/calendar', { title, start: start.toISOString(), end: end.toISOString(), remind: Number($('#rem', m.root).value), ...($('#loc', m.root).value ? { location: $('#loc', m.root).value } : {}) });
      toast('Evento guardado', { kind: 'ok' }); m.close(true);
    } catch (e) { toast('No se pudo guardar', { body: e.message, kind: 'err' }); }
  };
  return m.done;
}
