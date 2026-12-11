// Arranque de la PWA: conexión, enrutado, eventos en vivo, perfiles, modo ambiente y ahorro de energía.
import { $, $$, h, html, raw, esc, time, vibrate } from './util.js';
import { icon } from './icons.js';
import { agent } from './api.js';
import { store, PROFILES } from './state.js';
import { pushHistory } from './widgets.js';
import { toast, modal } from './ui.js';
import { renderDashboard, highlightWidget } from './views/dashboard.js';
import { renderDeck } from './views/deck.js';
import { renderApps } from './views/apps.js';
import { renderMarkets } from './views/markets.js';
import { renderAgenda } from './views/agenda.js';
import { renderDiagnostics } from './views/diagnostics.js';
import { renderAssistant } from './views/assistant.js';
import { renderSettings } from './views/settings.js';
import { renderPair } from './views/pair.js';

const app = $('#app'), main = $('#main');
const NAV = [
  ['dashboard', 'grid', 'Panel'], ['deck', 'deck', 'Deck'], ['apps', 'rocket', 'Launcher'], ['markets', 'chart', 'Mercados'],
  ['agenda', 'calendar', 'Agenda'], ['diagnostics', 'pulse', 'Diagnóstico'], ['assistant', 'spark', 'Asistente'], ['settings', 'settings', 'Ajustes'],
];
let current = null, currentName = null, editing = false;

// Degradado compartido por los anillos
document.body.insertAdjacentHTML('afterbegin', '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--accent2)"/><stop offset="1" style="stop-color:var(--accent)"/></linearGradient></defs></svg>');

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ───────────── navegación ─────────────
function buildNav() {
  $('#rail').innerHTML = NAV.map(([id, ic, label]) => `<button data-nav="${id}" aria-label="${label}" title="${label}">${icon(ic)}</button>`).join('');
  $('#rail').onclick = (e) => { const b = e.target.closest('[data-nav]'); if (b) { vibrate(6); go(b.dataset.nav); } };
}

export function go(name, widget) {
  if (location.hash !== `#/${name}`) history.replaceState(null, '', `#/${name}`);
  current?.destroy?.();
  editing = name === 'dashboard' && name === currentName ? editing : false;
  currentName = name;
  app.dataset.view = name;
  $$('#rail [data-nav]').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
  $('#editBtn').classList.toggle('hidden', name !== 'dashboard');
  $('#editBtn').classList.toggle('on', editing);
  const ctx = { navigate: go, applyPrefs, onForget: () => location.reload() };
  const views = { dashboard: () => renderDashboard(main, { editing }), deck: () => renderDeck(main), apps: () => renderApps(main), markets: () => renderMarkets(main), agenda: () => renderAgenda(main), diagnostics: () => renderDiagnostics(main), assistant: () => renderAssistant(main, ctx), settings: () => renderSettings(main, ctx) };
  current = (views[name] ?? views.dashboard)();
  main.scrollTop = 0;
  if (widget) setTimeout(() => highlightWidget(widget), 300);
}

$('#editBtn').innerHTML = icon('edit');
$('#editBtn').onclick = () => { editing = !editing; current?.destroy?.(); current = renderDashboard(main, { editing }); $('#editBtn').classList.toggle('on', editing); };
$('#bellBtn').innerHTML += icon('bell');
$('#bellBtn').onclick = () => go('diagnostics');
$('#profileChip').onclick = () => {
  const m = modal(html`<h2>Perfil</h2><p>Cambia widgets, deck y colores. Se activan solos según la app en primer plano.</p><div class="opt-list">${Object.entries(PROFILES).map(([k, p]) => raw(html`<button data-p="${k}" class="${k === store.profile ? 'on' : ''}">${raw(icon(p.icon))} ${p.name}</button>`))}</div>`);
  m.root.onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) { store.setProfile(b.dataset.p, { manual: true }); m.close(); } };
};

store.addEventListener('profile', () => { drawProfile(); if (['dashboard', 'deck'].includes(currentName)) go(currentName); });
store.addEventListener('ui', () => { if (currentName === 'dashboard' && !editing) go('dashboard'); });
store.addEventListener('alerts', drawBell);

function drawProfile() {
  const p = PROFILES[store.profile];
  document.documentElement.dataset.profile = store.profile;
  document.body.dataset.profile = store.profile;
  $('#profileChip').innerHTML = `${icon(p.icon)}<span>${esc(p.name)}</span>`;
}
function drawBell() {
  const c = store.alerts.filter((a) => !a.ack && a.severity !== 'info').length;
  $('#bellCount').textContent = c; $('#bellCount').classList.toggle('hidden', !c);
}
function drawConn() {
  const c = $('#conn');
  c.className = `conn ${agent.online ? 'live' : 'bad'}`;
  c.innerHTML = agent.online ? `${icon(agent.via === 'usb' ? 'usb' : 'wifi')}<span>${agent.via === 'usb' ? 'USB' : 'LAN'}</span>` : '<span>sin conexión</span>';
  $('svg', c)?.setAttribute('style', 'width:14px;height:14px');
}
setInterval(() => { $('#clock').textContent = time(Date.now()); }, 1000);
$('#clock').textContent = time(Date.now());

// ───────────── preferencias y energía ─────────────
let wakeLock = null;
async function keepAwake() {
  if (!store.prefs.keepAwake || document.hidden || !('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* */ }
}
function applyPrefs() {
  document.documentElement.classList.toggle('low-power', store.prefs.effects === 'low' || lowBattery);
  document.documentElement.classList.toggle('fx-high', store.prefs.effects === 'high' && !lowBattery);
  if (store.prefs.keepAwake) keepAwake(); else { wakeLock?.release(); wakeLock = null; }
  resetAmbient();
}
// ───────────── pantalla completa ─────────────
// La PWA instalada ya abre en "fullscreen" (manifest). En pestaña (o si Chrome no creó la WebAPK, p. ej. con CA propia)
// se usa la Fullscreen API: requiere un gesto del usuario, así que se activa en el primer toque.
const root = document.documentElement;
const fsCapable = !!root.requestFullscreen && !matchMedia('(display-mode: fullscreen)').matches;
let fsUserExited = false;
async function enterFullscreen() {
  if (!fsCapable || document.fullscreenElement) return;
  try { await root.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { console.warn('[fullscreen]', e.message); return; }
  try { await screen.orientation?.lock?.('landscape'); } catch { /* no soportado: se respeta la orientación actual */ }
}
const fsBtn = $('#fsBtn');
const fsIcon = () => { fsBtn.innerHTML = icon(document.fullscreenElement ? 'shrink' : 'expand'); };
fsBtn.classList.toggle('hidden', !fsCapable); fsIcon();
fsBtn.onclick = (e) => {
  e.stopPropagation();
  if (document.fullscreenElement) { fsUserExited = true; document.exitFullscreen().catch(() => {}); } else { fsUserExited = false; enterFullscreen(); }
};
document.addEventListener('fullscreenchange', fsIcon);
addEventListener('click', (e) => { if (!fsBtn.contains(e.target) && (store.ui?.prefs?.fullscreen ?? true) && !fsUserExited) enterFullscreen(); }, { capture: true });

let lowBattery = false;
navigator.getBattery?.().then((b) => {
  const upd = () => { lowBattery = b.level < 0.2 && !b.charging; applyPrefs(); };
  b.addEventListener('levelchange', upd); b.addEventListener('chargingchange', upd); upd();
});

// ───────────── modo ambiente ─────────────
let ambientTimer = null, ambientIv = null;
const amb = $('#ambient');
function resetAmbient() {
  clearTimeout(ambientTimer);
  if (!amb.classList.contains('hidden')) { amb.classList.add('hidden'); clearInterval(ambientIv); }
  const min = store.prefs.ambientMin;
  if (min > 0 && agent.paired) ambientTimer = setTimeout(showAmbient, min * 60e3);
}
function showAmbient() {
  const draw = () => {
    const s = store.snap, d = new Date();
    amb.innerHTML = html`<div><div class="a-time">${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</div><div class="a-date">${d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      ${raw(s ? html`<div class="a-row"><span>CPU <b>${s.cpu.temp ?? Math.round(s.cpu.load)}${s.cpu.temp ? '°' : '%'}</b></span><span>GPU <b>${s.gpu?.temp ?? Math.round(s.gpu?.load ?? 0)}${s.gpu?.temp ? '°' : '%'}</b></span><span>RAM <b>${Math.round(s.ram.pct)}%</b></span>${raw(s.fps ? html`<span>FPS <b>${s.fps.fps}</b></span>` : '')}</div>${raw(s.media?.title ? html`<div class="a-media">♪ ${s.media.title}${s.media.artist ? ` · ${s.media.artist}` : ''}</div>` : '')}` : '')}</div>`;
  };
  draw(); amb.classList.remove('hidden'); ambientIv = setInterval(draw, 5000);
}
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, resetAmbient, { passive: true, capture: true });

// ───────────── eventos en vivo ─────────────
let rafPending = false;
agent.addEventListener('ev:telemetry', (e) => {
  store.snap = e.detail; pushHistory(e.detail);
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; if (currentName === 'dashboard') current?.update?.(store.snap); });
});
agent.addEventListener('ev:alert', (e) => {
  const a = e.detail;
  store.alerts.unshift(a); store.alerts.length = Math.min(store.alerts.length, 100); drawBell();
  if (currentName === 'dashboard') current?.update?.(store.snap);
  const kind = a.severity === 'crit' ? 'err' : a.severity === 'warn' ? 'warn' : 'info';
  toast(a.title, { body: a.detail ?? '', kind, ms: a.severity === 'crit' ? 10000 : 5000 });
  if (a.severity !== 'info') vibrate(a.severity === 'crit' ? [200, 100, 200, 100, 200] : [80, 60, 80]);
  if (document.hidden && Notification?.permission === 'granted') navigator.serviceWorker?.ready.then((r) => r.showNotification(`BrepoDeck · ${a.title}`, { body: a.detail ?? '', tag: a.key, icon: '/icons/icon-192.png' }));
});
agent.addEventListener('ev:profile', (e) => { store.setProfile(e.detail.profile); });
agent.addEventListener('ev:revoked', () => { agent.stopStream(); showFatal('Este dispositivo ha sido revocado en el PC.', true); });
agent.addEventListener('ev:reload', () => setTimeout(() => location.reload(), 300));
agent.addEventListener('online', drawConn);
agent.addEventListener('reconnected', () => { drawConn(); toast('Reconectado', { body: agent.via === 'usb' ? 'Vía USB' : agent.base, kind: 'ok', ms: 1800 }); });
agent.addEventListener('auth-failed', () => showFatal('El PC rechazó este dispositivo (¿revocado o PC distinto?).', true));

document.addEventListener('visibilitychange', () => {
  if (!agent.paired || !agent.token) return;
  if (document.hidden) { agent.stopStream(); } else { keepAwake(); agent.reconnect(); }
});

function showFatal(msg, offerForget = false) {
  main.innerHTML = html`<div class="center">${raw(icon('shield'))}<div>${msg}</div>${raw(offerForget ? '<button class="btn danger" id="fg">Olvidar y volver a emparejar</button>' : '')}</div>`;
  $('#fg')?.addEventListener('click', async () => { await agent.forget(); location.reload(); });
}

// ───────────── arranque ─────────────
async function connect() {
  main.innerHTML = '<div class="center"><div class="spinner"></div><div id="bootMsg">Buscando tu PC…</div><div class="dim" style="font-size:12px">USB → red local</div></div>';
  let found = await agent.discover();
  if (!found) {
    main.innerHTML = html`<div class="center">${raw(icon('wifi'))}<div>No encuentro el PC.</div><div class="dim" style="font-size:12px;max-width:380px">Comprueba que el agente está en marcha, que el móvil está en la misma red o conectado por USB, y que el certificado está instalado.</div>
      <div style="display:flex;gap:8px"><button class="btn primary" id="retry">${raw(icon('refresh'))} Reintentar</button><button class="btn" id="scan">${raw(icon('search'))} Escanear la red</button></div><div class="dim" id="scanp"></div></div>`;
    $('#retry').onclick = connect;
    $('#scan').onclick = async () => { $('#scan').disabled = true; found = await agent.scan((d, t) => { $('#scanp').textContent = `${d}/${t}`; }); if (found) connect(); else $('#scanp').textContent = 'No encontrado'; };
    setTimeout(() => { if (!agent.base) connect(); }, 15000);
    return;
  }
  try { await agent.login(); } catch (e) {
    if (e.status === 401 || /coincide/.test(e.message)) { showFatal(e.message === 'Autenticación fallida' ? 'El PC no reconoce este dispositivo (¿revocado?).' : e.message, true); return; }
    toast('Error de conexión', { body: e.message, kind: 'err' }); setTimeout(connect, 4000); return;
  }
  const boot = await agent.get('/api/bootstrap');
  store.boot = boot;
  store.adoptServer(boot.ui);
  if (boot.profile) store.setProfile(boot.profile);
  $('#hostName').textContent = boot.host?.name ?? '';
  store.alerts = await agent.get('/api/alerts').catch(() => []);
  drawBell(); drawProfile();
  buildNav();
  agent.startStream();
  const route = location.hash.replace('#/', '') || 'dashboard';
  go(NAV.some(([id]) => id === route) ? route : 'dashboard');
  applyPrefs();
  if ('Notification' in window && Notification.permission === 'default') {
    setTimeout(() => toast('Notificaciones', { body: 'Toca para recibir alertas críticas aunque la app esté en segundo plano.', ms: 6000 }), 4000);
    $('#toasts').addEventListener('click', () => Notification.requestPermission(), { once: true });
  }
}

drawProfile(); drawConn();
if (!agent.paired) {
  app.dataset.view = 'pair';
  renderPair(main, { onPaired: () => { app.dataset.view = 'boot'; connect(); } });
} else connect();
