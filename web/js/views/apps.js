// Launcher de aplicaciones y juegos instalados (Steam, Epic, Menú Inicio), con carátulas e iconos.
import { $, $$, h, html, raw, vibrate } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { toast } from '../ui.js';

const imgCache = new Map();
let queue = [], active = 0;
function loadImage(img, id) {
  if (imgCache.has(id)) { const u = imgCache.get(id); if (u) { img.src = u; img.classList.add('loaded'); } return; }
  queue.push([img, id]); pump();
}
function pump() {
  while (active < 4 && queue.length) {
    const [img, id] = queue.shift(); active++;
    agent.image(`/api/apps/${encodeURIComponent(id)}/image`).then((u) => { imgCache.set(id, u); img.src = u; img.onload = () => img.classList.add('loaded'); })
      .catch(() => imgCache.set(id, null)).finally(() => { active--; pump(); });
  }
}

export function renderApps(main) {
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);
  let items = [], filter = 'game', q = '';

  view.innerHTML = html`<div class="toolbar"><h2>Launcher</h2>
    <div class="seg" id="seg"><button data-f="game" class="on">Juegos</button><button data-f="app">Apps</button><button data-f="all">Todo</button></div>
    <input class="search" id="q" placeholder="Buscar…" type="search" enterkeyhint="search">
    <button class="btn sm" id="rescan" aria-label="Volver a escanear">${raw(icon('refresh'))}</button></div>
    <div class="apps" id="grid"><div class="center"><div class="spinner"></div></div></div>`;

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { const img = e.target; io.unobserve(img); loadImage(img, img.dataset.id); }
  }, { root: main, rootMargin: '200px' });

  const draw = () => {
    const grid = $('#grid', view);
    const qq = q.toLowerCase();
    const list = items.filter((a) => (filter === 'all' || a.kind === filter) && (!qq || a.name.toLowerCase().includes(qq)));
    grid.innerHTML = list.length ? list.map((a) => html`<button class="app-tile" data-id="${a.id}" data-name="${a.name}">
      ${raw(a.hasArt ? `<img class="art" data-id="${a.id}" alt="">` : a.hasIcon ? `<img class="ico" data-id="${a.id}" alt="">` : '')}
      <span class="src">${a.source}</span><span class="label">${a.name}</span></button>`).join('') : '<div class="center" style="grid-column:1/-1">Nada por aquí.</div>';
    $$('img[data-id]', grid).forEach((img) => io.observe(img));
  };

  $('#grid', view).onclick = async (e) => {
    const t = e.target.closest('.app-tile'); if (!t) return;
    vibrate(15);
    t.animate([{ transform: 'scale(.94)' }, { transform: 'scale(1)' }], { duration: 250 });
    try { await agent.action('apps.launch', { appId: t.dataset.id }); toast(`Abriendo ${t.dataset.name}`, { kind: 'ok', ms: 2000 }); }
    catch (err) { toast('No se pudo abrir', { body: err.message, kind: 'err' }); }
  };
  $('#seg', view).onclick = (e) => { const b = e.target.closest('[data-f]'); if (!b) return; filter = b.dataset.f; $$('#seg button', view).forEach((x) => x.classList.toggle('on', x === b)); draw(); };
  $('#q', view).oninput = (e) => { q = e.target.value; draw(); };
  $('#rescan', view).onclick = async () => { const r = await agent.post('/api/apps/rescan'); toast(`${r.count} elementos en el catálogo`); load(); };

  async function load() {
    try { items = (await agent.get('/api/apps')).items; if (!items.some((a) => a.kind === 'game') && filter === 'game') filter = 'all'; draw(); }
    catch (err) { $('#grid', view).innerHTML = `<div class="center">${err.status === 403 ? 'Este dispositivo no tiene permiso apps:launch.' : 'No disponible.'}</div>`; }
  }
  load();
  return { destroy: () => io.disconnect() };
}
