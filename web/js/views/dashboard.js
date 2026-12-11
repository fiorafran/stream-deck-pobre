// Panel de widgets configurable por perfil: añadir, quitar, mover, tamaño libre y cuadrícula propia.
import { $, h, html, raw } from '../util.js';
import { icon } from '../icons.js';
import { store } from '../state.js';
import { WIDGETS, WIDGET_SIZES } from '../widgets.js';
import { modal } from '../ui.js';
import { applyDashGrid, dims, editDashGrid, editWidgetSize } from '../grid.js';

// Sólo hay un tablero vivo: la vista principal habla con él a través de este puntero estable.
let live = null;

const REFRESH = { weather: 10 * 60e3, markets: 90e3, ticker: 90e3, agenda: 5 * 60e3, health: 60e3 };

export function renderDashboard(main, { editing = false } = {}) {
  live?.cleanup();
  const view = h('section', { class: `view${editing ? ' editing' : ''}` });
  const grid = h('div', { class: 'grid' });
  if (editing) {
    const bar = h('div', { class: 'toolbar edit-bar' });
    bar.innerHTML = html`<h2>Personalizar tablero</h2><button class="btn sm" id="gridBtn">${raw(icon('grid'))} Cuadrícula</button><button class="btn sm" id="addBtn">${raw(icon('plus'))} Widget</button>`;
    view.append(bar);
  }
  view.append(grid);
  main.replaceChildren(view);
  const timers = [];
  const mounted = [];
  const rerender = () => { cleanup(); renderDashboard(main, { editing: true }); };

  const list = store.prof.widgets;
  list.forEach((entry, idx) => {
    const [id, size] = entry;
    const W = WIDGETS[id];
    if (!W) return;
    const d = dims(entry);
    const el = h('article', { class: `panel w s${size}`, 'data-idx': idx, 'data-id': id, 'data-w': d.w, 'data-h': d.h });
    el.innerHTML = W.render() + `<div class="w-tools">
      <button data-t="left" aria-label="Mover antes">${icon('arrowl')}</button><button data-t="size" aria-label="Tamaño">${icon('resize')}</button>
      <button data-t="right" aria-label="Mover después">${icon('arrowr')}</button><button class="del" data-t="del" aria-label="Quitar">${icon('trash')}</button></div>`;
    el.style.animationDelay = `${idx * 30}ms`;
    grid.append(el);
    W.mount?.(el, size);
    if (W.refresh) { W.refresh(el); timers.push(setInterval(() => W.refresh(el), REFRESH[id] ?? 60e3)); }
    if (W.tick) { W.tick(el); timers.push(setInterval(() => W.tick(el), 1000)); }
    mounted.push({ el, W });
  });

  if (editing) {
    const add = h('button', { class: 'add-tile w', 'data-w': 1, 'data-h': 1, 'aria-label': 'Añadir widget' }, `${icon('plus')}`);
    add.onclick = () => addWidget();
    grid.append(add);
    $('#addBtn', view).onclick = () => addWidget();
    $('#gridBtn', view).onclick = async () => { if (await editDashGrid()) rerender(); };
    grid.onclick = async (e) => {
      const t = e.target.closest('[data-t]'); if (!t) return;
      const idx = Number(t.closest('.w').dataset.idx);
      const arr = store.prof.widgets;
      if (t.dataset.t === 'del') arr.splice(idx, 1);
      if (t.dataset.t === 'left' && idx > 0) [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      if (t.dataset.t === 'right' && idx < arr.length - 1) [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
      if (t.dataset.t === 'size') {
        const r = await editWidgetSize(arr[idx], WIDGETS[arr[idx][0]]?.title ?? '');
        if (!r) return;
        arr[idx] = r;
      }
      store.save();
      rerender();
    };
  }

  const stopGrid = applyDashGrid(grid);
  const cleanup = () => { timers.forEach(clearInterval); stopGrid(); };

  function addWidget() {
    const m = modal(html`<h2>Añadir widget</h2><div class="opt-list" style="max-height:60vh">${Object.entries(WIDGETS).map(([id, w]) => raw(html`<button data-w="${id}">${raw(icon(w.icon))} ${w.title} <span class="dim" style="margin-left:auto">${WIDGET_SIZES[w.size]}</span></button>`))}</div>`);
    m.root.onclick = (e) => {
      const b = e.target.closest('[data-w]'); if (!b) return;
      store.prof.widgets.push([b.dataset.w, WIDGETS[b.dataset.w].size]);
      store.save(); m.close(); rerender();
    };
  }

  const update = (s) => {
    if (!s) return;
    for (const { el, W } of mounted) { try { W.update?.(el, s); } catch (e) { console.warn(W.title, e); } }
  };
  update(store.snap);
  live = { update, cleanup };
  return { update: (snap) => live?.update(snap), destroy: () => { live?.cleanup(); live = null; }, editing };
}

export function highlightWidget(id) {
  const el = $(`.w[data-id="${CSS.escape(id)}"]`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el?.animate([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 1200 });
}
