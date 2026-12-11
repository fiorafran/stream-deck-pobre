// Mercados: watchlist de cripto, acciones, índices y divisas + gráfico interactivo con rangos.
import { $, $$, h, html, raw, price, sign } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { store } from '../state.js';
import { LineChart, sparkline } from '../charts.js';
import { toast, promptDialog, confirmDialog } from '../ui.js';

const RANGES = ['1D', '1W', '1M', '6M', '1Y', '5Y'];

export function renderMarkets(main) {
  const view = h('section', { class: 'view', style: 'height:100%' });
  main.replaceChildren(view);
  let quotes = [], sel = null, range = '1D', chart = null;

  view.innerHTML = html`<div class="markets">
    <div class="panel wl" id="wl"><div class="center"><div class="spinner"></div></div></div>
    <div class="panel chart-panel">
      <div class="chart-head"><div><div class="muted" id="cname" style="font-size:12px"></div><div class="big num" id="cpx">–</div></div><div class="num" id="cch"></div>
        <div style="margin-left:auto;display:flex;gap:6px;align-items:center"><div class="seg" id="rng">${raw(RANGES.map((r) => `<button data-r="${r}" class="${r === range ? 'on' : ''}">${r}</button>`).join(''))}</div>
        <button class="btn sm" id="add" aria-label="Añadir símbolo">${raw(icon('plus'))}</button></div></div>
      <canvas id="chart"></canvas>
      <div class="muted num" id="chover" style="font-size:11px;height:14px"></div>
    </div></div>`;

  chart = new LineChart($('#chart', view), {
    format: (v) => price(v),
    timeFormat: (t) => new Date(t).toLocaleString('es-ES', range === '1D' ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: 'short', year: range === '5Y' ? '2-digit' : undefined }),
    onHover: (p) => { $('#chover', view).textContent = p ? `${price(p[1], sel?.currency)} · ${new Date(p[0]).toLocaleString('es-ES')}` : ''; },
  });

  const drawList = () => {
    $('#wl', view).innerHTML = quotes.map((x) => html`<div class="wl-item ${sel?.id === x.id ? 'on' : ''}" data-id="${x.id}">
      <div><div class="sym">${x.symbol.replace('=X', '').replace('^', '')}</div><div class="nm">${x.name}</div></div>
      <div><div class="px">${price(x.price, x.currency)}</div><div class="ch ${x.change >= 0 ? 'up' : 'down'}">${sign(x.change)}</div></div>
      <canvas class="spark" style="grid-column:1/-1;height:16px" data-s="${x.id}"></canvas></div>`).join('') || '<div class="center">Watchlist vacía</div>';
    for (const x of quotes) {
      const c = $(`canvas[data-s="${CSS.escape(x.id)}"]`, view);
      if (c && x.spark?.length) sparkline(c, x.spark, { fill: false, width: 1.1, color: x.spark.at(-1) >= x.spark[0] ? '#2ee59d' : '#ff4d6d' });
    }
  };

  async function loadChart() {
    if (!sel) return;
    $('#cname', view).textContent = `${sel.name} · ${sel.kind === 'crypto' ? 'Cripto' : sel.kind === 'index' ? 'Índice' : sel.kind === 'fx' ? 'Divisa' : 'Acción'}${sel.marketState ? ` · ${sel.marketState === 'REGULAR' ? 'mercado abierto' : 'mercado cerrado'}` : ''}`;
    $('#cpx', view).textContent = price(sel.price, sel.currency);
    try {
      const c = await agent.get(`/api/markets/chart?kind=${sel.kind === 'crypto' ? 'crypto' : 'stock'}&id=${encodeURIComponent(sel.id)}&range=${range}`);
      chart.set(c.points);
      const first = c.points[0]?.[1], last = c.points.at(-1)?.[1];
      const ch = first ? ((last - first) / first) * 100 : null;
      $('#cch', view).innerHTML = html`<span class="${ch >= 0 ? 'up' : 'down'}">${sign(ch)} <span class="dim">(${range})</span></span>`;
    } catch (e) { toast('Gráfico no disponible', { body: e.message, kind: 'warn' }); }
  }

  async function load() {
    try {
      const q = await agent.get('/api/markets/quotes');
      quotes = [...q.crypto, ...q.stocks];
      if (q.errors?.length) toast('Algunos datos de mercado fallaron', { body: q.errors[0], kind: 'warn' });
      sel = quotes.find((x) => x.id === sel?.id) ?? quotes[0] ?? null;
      drawList(); loadChart();
    } catch (e) { $('#wl', view).innerHTML = `<div class="center">${e.status === 403 ? 'Sin permiso widgets:read' : 'Mercados no disponibles'}</div>`; }
  }

  $('#wl', view).onclick = async (e) => {
    const it = e.target.closest('.wl-item'); if (!it) return;
    sel = quotes.find((x) => x.id === it.dataset.id); drawList(); loadChart();
  };
  $('#wl', view).oncontextmenu = async (e) => {
    e.preventDefault();
    const it = e.target.closest('.wl-item'); if (!it) return;
    if (!(await confirmDialog('Quitar de la watchlist', `¿Quitar ${it.dataset.id}?`, { ok: 'Quitar', danger: true }))) return;
    const m = structuredClone(store.boot.settings.markets);
    m.crypto = m.crypto.filter((x) => x !== it.dataset.id); m.stocks = m.stocks.filter((x) => x !== it.dataset.id);
    store.boot.settings = await agent.put('/api/settings', { markets: m }); load();
  };
  $('#rng', view).onclick = (e) => { const b = e.target.closest('[data-r]'); if (!b) return; range = b.dataset.r; $$('#rng button', view).forEach((x) => x.classList.toggle('on', x === b)); loadChart(); };
  $('#add', view).onclick = async () => {
    const v = await promptDialog('Añadir a la watchlist', { placeholder: 'AAPL, ^GSPC, EURUSD=X o cripto: bitcoin' });
    if (!v) return;
    const m = structuredClone(store.boot.settings.markets);
    const isCrypto = /^[a-z0-9-]+$/.test(v) && !/[A-Z^=.]/.test(v);
    (isCrypto ? m.crypto : m.stocks).push(isCrypto ? v : v.toUpperCase());
    try { store.boot.settings = await agent.put('/api/settings', { markets: m }); toast('Añadido', { kind: 'ok' }); load(); } catch (e) { toast('Símbolo no válido', { body: e.message, kind: 'err' }); }
  };

  load();
  const iv = setInterval(load, 90e3);
  return { destroy: () => { clearInterval(iv); chart.destroy(); } };
}
