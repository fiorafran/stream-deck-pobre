// Cuadrículas personalizables por perfil: tablero (columnas, alto de fila, separación, tamaño libre por widget)
// y deck (columnas × filas, transpuesto automáticamente en vertical).
import { $, $$, html, raw } from './util.js';
import { icon } from './icons.js';
import { store } from './state.js';
import { modal } from './ui.js';

export const ROW_H = { sm: 88, md: 104, lg: 128 };
export const GAP = { tight: 6, normal: 10, wide: 14 };
const LEGACY = { 1: [1, 1], 2: [2, 1], 3: [2, 2], 4: ['full', 1], 5: [1, 2] };

export const dashGrid = () => ({ cols: 0, row: 'md', gap: 'normal', ...(store.prof.grid ?? {}) });
export const deckGrid = () => ({ cols: 5, rows: 3, ...(store.prof.deckGrid ?? {}) });

/** Dimensiones de un widget: [id, size, w?, h?] (w/h libres; si faltan, se deducen del tamaño clásico). */
export function dims(entry) {
  const [, size, w, h] = entry;
  if (w) return { w, h: h ?? 1 };
  const [lw, lh] = LEGACY[size] ?? [1, 1];
  return { w: lw, h: lh };
}
/** Tamaño clásico equivalente (los widgets lo usan para decidir cuánto contenido mostrar). */
export function legacySize(w, h) {
  if (w === 'full') return 4;
  if (w >= 2 && h >= 2) return 3;
  if (h >= 2) return 5;
  if (w >= 2) return 2;
  return 1;
}

/** Aplica columnas/fila/separación al contenedor y limita cada span a las columnas reales (responsive). */
export function applyDashGrid(grid) {
  const g = dashGrid();
  grid.style.setProperty('--row', `${ROW_H[g.row] ?? 104}px`);
  grid.style.setProperty('--gap', `${GAP[g.gap] ?? 10}px`);
  // Con columnas fijas, en pantallas estrechas se reduce para que ningún widget quede por debajo de ~120 px.
  const fit = () => {
    const width = grid.clientWidth || window.innerWidth;
    const maxCols = Math.max(1, Math.floor((width + (GAP[g.gap] ?? 10)) / (120 + (GAP[g.gap] ?? 10))));
    if (g.cols) grid.style.gridTemplateColumns = `repeat(${Math.min(g.cols, maxCols)}, minmax(0, 1fr))`;
    else grid.style.removeProperty('grid-template-columns');
    const n = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    for (const el of $$('.w[data-w]', grid)) {
      const w = el.dataset.w === 'full' ? 'full' : Number(el.dataset.w);
      el.style.gridColumn = w === 'full' ? '1 / -1' : `span ${Math.min(w, n)}`;
      el.style.gridRow = `span ${el.dataset.h}`;
    }
    grid.dataset.cols = n;
  };
  fit();
  const ro = new ResizeObserver(fit); ro.observe(grid);
  return () => ro.disconnect();
}

const stepper = (name, value, min, max, labels) => html`<div class="stepper" data-name="${name}" data-min="${min}" data-max="${max}">
  <button type="button" data-d="-1" aria-label="Menos">${raw(icon('minus'))}</button>
  <output>${labels ? labels(value) : value}</output>
  <button type="button" data-d="1" aria-label="Más">${raw(icon('plus'))}</button></div>`;

function wireSteppers(root, state, labels = {}) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('.stepper button'); if (!b) return;
    const st = b.closest('.stepper'); const k = st.dataset.name;
    const v = Math.max(Number(st.dataset.min), Math.min(Number(st.dataset.max), state[k] + Number(b.dataset.d)));
    state[k] = v; $('output', st).textContent = labels[k] ? labels[k](v) : v;
    root.dispatchEvent(new CustomEvent('change-grid'));
  });
}

/** Ajustes de la cuadrícula del tablero. */
export async function editDashGrid() {
  const g = dashGrid();
  const st = { cols: g.cols };
  const colsLabel = (v) => (v === 0 ? 'Automático' : `${v} columnas`);
  const seg = (name, opts, cur) => html`<div class="seg" data-seg="${name}">${raw(Object.entries(opts).map(([k, t]) => html`<button type="button" data-v="${k}" class="${k === cur ? 'on' : ''}">${t}</button>`).join(''))}</div>`;
  const m = modal(html`<h2>${raw(icon('grid'))} Cuadrícula del tablero</h2>
    <div class="form">
      <label>Columnas</label>${raw(stepper('cols', st.cols, 0, 10, colsLabel))}
      <div class="dim" style="font-size:11px">«Automático» coloca tantas columnas como quepan (ideal si cambias de dispositivo). En pantallas pequeñas siempre se reducen para que todo se lea.</div>
      <label>Alto de fila</label>${raw(seg('row', { sm: 'Compacto', md: 'Normal', lg: 'Amplio' }, g.row))}
      <label>Separación</label>${raw(seg('gap', { tight: 'Mínima', normal: 'Normal', wide: 'Amplia' }, g.gap))}
    </div>
    <div class="actions"><button class="btn ghost" id="cancel">Cancelar</button><button class="btn primary" id="ok">Guardar</button></div>`);
  wireSteppers(m.root, st, { cols: colsLabel });
  m.root.addEventListener('click', (e) => { const b = e.target.closest('.seg button'); if (!b) return; $$('button', b.parentElement).forEach((x) => x.classList.toggle('on', x === b)); });
  $('#cancel', m.root).onclick = () => m.close(false);
  $('#ok', m.root).onclick = () => {
    store.prof.grid = { cols: st.cols, row: $('[data-seg=row] .on', m.root).dataset.v, gap: $('[data-seg=gap] .on', m.root).dataset.v };
    store.save(); m.close(true);
  };
  return m.done;
}

/** Tamaño libre de un widget (ancho en columnas o fila completa, alto en filas). */
export async function editWidgetSize(entry, title) {
  const d = dims(entry);
  const st = { w: d.w === 'full' ? 1 : d.w, h: d.h };
  let full = d.w === 'full';
  const m = modal(html`<h2>${raw(icon('resize'))} Tamaño · ${title}</h2>
    <div class="form">
      <label>Ancho (columnas)</label>${raw(stepper('w', st.w, 1, 8))}
      <label class="check"><input type="checkbox" id="full" ${full ? 'checked' : ''}> Ocupar toda la fila</label>
      <label>Alto (filas)</label>${raw(stepper('h', st.h, 1, 4))}
      <div class="size-preview" id="pv"></div>
    </div>
    <div class="actions"><button class="btn ghost" id="cancel">Cancelar</button><button class="btn primary" id="ok">Guardar</button></div>`);
  const pv = $('#pv', m.root);
  const paint = () => { pv.style.setProperty('--pw', full ? 8 : st.w); pv.style.setProperty('--ph', st.h); pv.innerHTML = '<i></i>'; $('[data-name=w]', m.root).classList.toggle('off', full); };
  wireSteppers(m.root, st); m.root.addEventListener('change-grid', paint);
  $('#full', m.root).onchange = (e) => { full = e.target.checked; paint(); };
  paint();
  $('#cancel', m.root).onclick = () => m.close(null);
  $('#ok', m.root).onclick = () => { const w = full ? 'full' : st.w; m.close([entry[0], legacySize(w, st.h), w, st.h]); };
  return m.done;
}

/** Columnas × filas del deck. Los botones que ya no quepan pasan a una página nueva (no se pierde ninguno). */
export async function editDeckGrid() {
  const g = deckGrid();
  const st = { cols: g.cols, rows: g.rows };
  const m = modal(html`<h2>${raw(icon('deck'))} Cuadrícula del deck</h2>
    <div class="form">
      <div class="two"><div><label>Columnas</label>${raw(stepper('cols', st.cols, 2, 8))}</div><div><label>Filas</label>${raw(stepper('rows', st.rows, 1, 6))}</div></div>
      <div class="deck-preview" id="pv"></div>
      <div class="dim" style="font-size:11px">En vertical se gira automáticamente (p. ej. 5×3 → 3×5) y los botones conservan su orden.</div>
    </div>
    <div class="actions"><button class="btn ghost" id="cancel">Cancelar</button><button class="btn primary" id="ok">Guardar</button></div>`);
  const pv = $('#pv', m.root);
  const paint = () => { pv.style.setProperty('--c', st.cols); pv.style.setProperty('--r', st.rows); pv.innerHTML = '<i></i>'.repeat(st.cols * st.rows); };
  wireSteppers(m.root, st); m.root.addEventListener('change-grid', paint); paint();
  $('#cancel', m.root).onclick = () => m.close(false);
  $('#ok', m.root).onclick = () => {
    store.prof.deckGrid = { cols: st.cols, rows: st.rows };
    reflowDeck(store.prof.deck ?? [], st.cols * st.rows);
    store.save(); m.close(true);
  };
  return m.done;
}

export function reflowDeck(pages, slots) {
  for (let i = 0; i < pages.length; i++) {
    const b = pages[i].buttons;
    while (b.length && !b[b.length - 1]) b.pop();
    if (b.length > slots) {
      const extra = b.splice(slots);
      pages.splice(i + 1, 0, { name: `${pages[i].name.replace(/ \(\d+\)$/, '')} (${i + 2})`, buttons: extra });
    }
  }
}
