// Ajustes: conexión, apariencia, perfiles automáticos, clima, energía/RGB/ventiladores y seguridad del dispositivo.
import { $, $$, h, html, raw, esc } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { store, PROFILES } from '../state.js';
import { toast, confirmDialog, holdToConfirm } from '../ui.js';

export function renderSettings(main, { applyPrefs, onForget }) {
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);
  const b = store.boot, p = store.prefs, st = b.settings;
  const has = (s) => b.device.scopes.includes(s);

  view.innerHTML = html`<div class="toolbar"><h2>Ajustes</h2></div>
  <div class="cols"><div>
    <div class="panel section"><h3>${raw(icon(agent.via === 'usb' ? 'usb' : 'wifi'))} Conexión</h3>
      <dl class="kv"><dt>PC</dt><dd>${b.host?.name ?? agent.cfg.hostName ?? '–'}</dd><dt>Vía</dt><dd>${agent.via === 'usb' ? 'USB (adb reverse)' : 'Red local'} · ${agent.latency ?? '–'} ms</dd><dt>Endpoint</dt><dd class="mono" style="font-size:11px">${agent.base}</dd><dt>Agente</dt><dd>v${b.version}</dd>
      <dt>Sensores</dt><dd>${b.features.lhm ? 'LibreHardwareMonitor ✔' : 'Básicos (sin LHM)'}</dd><dt>FPS</dt><dd>${b.features.fps === 'etw' ? 'Trazas de Windows ✔' : b.features.fps === 'amd' ? 'Driver AMD (solo pantalla completa)' : 'No disponible'}</dd></dl>
      <div class="toolbar" style="margin:10px 0 0"><button class="btn sm" id="scan">${raw(icon('search'))} Buscar PC en la red</button><span class="muted" id="scanp" style="font-size:12px"></span></div></div>

    <div class="panel section"><h3>${raw(icon('edit'))} Apariencia y pantalla</h3><div class="form">
      <label>Efectos visuales<select id="fx"><option value="low">Ahorro (sin animaciones)</option><option value="normal">Normal (recomendado)</option><option value="high">Altos (desenfoque, más GPU)</option></select></label>
      <div class="two"><label>Modo ambiente tras (min, 0 = nunca)<input id="amb" type="number" min="0" max="120" value="${p.ambientMin}"></label>
      <label>Pantalla siempre encendida<select id="awake"><option value="1">Sí</option><option value="0">No</option></select></label></div>
      <div class="two"><label>Respuestas habladas<select id="tts"><option value="0">No</option><option value="1">Sí</option></select></label>
      <label>Vibración<select id="hap"><option value="1">Sí</option><option value="0">No</option></select></label></div>
      <label>Pantalla completa<select id="fsPref"><option value="1">Automática al tocar (recomendado)</option><option value="0">Sólo con el botón de la barra</option></select></label>
      <button class="btn sm danger" id="resetUi" style="justify-self:start">${raw(icon('restart'))} Restablecer perfiles y deck</button></div></div>

    <div class="panel section"><h3>${raw(icon('spark'))} Perfiles automáticos</h3>
      <label class="muted" style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" id="autoP" ${st.autoProfileEnabled ? 'checked' : ''} ${has('ui:write') ? '' : 'disabled'}> Cambiar de perfil según la app en primer plano</label>
      <label class="muted" style="display:flex;gap:8px;align-items:center;font-size:13px;margin-top:4px"><input type="checkbox" id="fpsP" ${st.gamingOnFps ? 'checked' : ''}> Activar Gaming al detectar FPS</label>
      <div class="list" style="margin-top:8px">${raw(st.autoProfiles.map((r) => html`<div class="item" style="padding:6px 10px"><span class="chip on">${PROFILES[r.profile]?.name ?? r.profile}</span><span class="grow mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis">${r.match.replace(/\|/g, ', ')}</span></div>`).join(''))}</div>
      <div class="dim" style="font-size:11px;margin-top:6px">Nombres de proceso sin «.exe». La elección manual se respeta 10 minutos.</div></div>
  </div><div>
    <div class="panel section"><h3>${raw(icon('sun'))} Ubicación del clima</h3>
      <div class="toolbar" style="margin:0"><input class="search" id="city" placeholder="Ciudad…" value="${st.weather.name}"><button class="btn sm" id="cityBtn">${raw(icon('search'))}</button></div><div class="opt-list" id="cities" style="margin-top:6px"></div></div>

    ${raw(has('fans:control') ? html`<div class="panel section"><h3>${raw(icon('gauge'))} Plan de energía</h3><div class="opt-list" id="plans"><span class="na">Cargando…</span></div>
      ${raw(b.fanProfiles.length ? html`<h3 style="margin-top:10px">${raw(icon('fan'))} Ventiladores (FanControl)</h3><div class="chips">${raw(b.fanProfiles.map((f) => html`<button class="chip" data-fan="${f}">${f}</button>`).join(''))}</div>` : '')}</div>` : '')}

    ${raw(has('rgb:control') ? html`<div class="panel section"><h3>${raw(icon('rgb'))} Iluminación RGB (OpenRGB)</h3>
      <div class="picker" id="rgbc">${raw(['ff0000', 'ff7a00', 'ffd000', '00e396', '00c2ff', '3d5cff', 'b026ff', 'ff2e88', 'ffffff', '000000'].map((c) => `<button data-rgb="${c}"><i class="swatch" style="background:#${c}"></i></button>`).join(''))}</div>
      <div class="chips" id="rgbp" style="margin-top:8px"></div></div>` : '')}

    <div class="panel section"><h3>${raw(icon('shield'))} Seguridad de este dispositivo</h3>
      <dl class="kv"><dt>Dispositivo</dt><dd>${b.device.name}</dd><dt>ID</dt><dd class="mono" style="font-size:11px">${b.device.id}</dd><dt>Emparejado</dt><dd>${new Date(b.device.createdAt).toLocaleDateString('es-ES')}</dd><dt>Clave</dt><dd>ECDSA P-256 no extraíble</dd></dl>
      <div class="dim mono" style="font-size:10px;word-break:break-all;margin:6px 0">CA ${agent.cfg.caFingerprint ?? ''}</div>
      <div class="chips">${raw(b.device.scopes.map((s) => `<span class="chip on" title="${esc(b.scopeInfo[s] ?? '')}">${esc(s)}</span>`).join(''))}</div>
      <div class="dim" style="font-size:11px;margin:6px 0">Los permisos sólo se cambian desde el PC: <span class="mono">node src/cli.js scopes ${b.device.id} +process:control</span></div>
      <div class="toolbar" style="margin:8px 0 0"><button class="btn sm" id="cancelOff">${raw(icon('x'))} Cancelar apagado</button><button class="btn sm danger" id="forget">${raw(icon('trash'))} Olvidar este PC</button></div></div>
  </div></div>`;

  $('#fx', view).value = p.effects; $('#awake', view).value = p.keepAwake ? '1' : '0'; $('#tts', view).value = p.tts ? '1' : '0'; $('#fsPref', view).value = p.fullscreen === false ? '0' : '1';
  $('#hap', view).value = localStorage.getItem('brepo.haptics') === 'false' ? '0' : '1';
  const savePrefs = () => {
    p.effects = $('#fx', view).value; p.ambientMin = Math.max(0, Math.min(120, Number($('#amb', view).value) || 0));
    p.keepAwake = $('#awake', view).value === '1'; p.tts = $('#tts', view).value === '1'; p.fullscreen = $('#fsPref', view).value === '1';
    localStorage.setItem('brepo.haptics', $('#hap', view).value === '1' ? 'true' : 'false');
    store.save(); applyPrefs();
  };
  $$('#fx, #amb, #awake, #tts, #hap', view).forEach((x) => (x.onchange = savePrefs));
  $('#resetUi', view).onclick = async () => { if (await confirmDialog('Restablecer', 'Se perderán tus widgets y botones personalizados.', { danger: true, ok: 'Restablecer' })) { store.reset(); toast('Restablecido', { kind: 'ok' }); } };

  const putSettings = async (patch) => { try { b.settings = await agent.put('/api/settings', patch); toast('Guardado', { kind: 'ok', ms: 1200 }); } catch (e) { toast('Error', { body: e.message, kind: 'err' }); } };
  $('#autoP', view).onchange = (e) => putSettings({ autoProfileEnabled: e.target.checked });
  $('#fpsP', view).onchange = (e) => putSettings({ gamingOnFps: e.target.checked });

  const searchCity = async () => {
    const q = $('#city', view).value.trim(); if (q.length < 2) return;
    try {
      const r = await agent.get(`/api/weather/geocode?q=${encodeURIComponent(q)}`);
      $('#cities', view).innerHTML = r.map((c, i) => html`<button data-ci="${i}">${c.name}, ${c.admin ?? ''} · ${c.country}</button>`).join('') || '<span class="na">Sin resultados</span>';
      $('#cities', view).onclick = (e) => { const x = e.target.closest('[data-ci]'); if (!x) return; const c = r[Number(x.dataset.ci)]; putSettings({ weather: { lat: c.lat, lon: c.lon, name: c.name } }); $('#cities', view).innerHTML = ''; };
    } catch (e) { toast('Error', { body: e.message, kind: 'err' }); }
  };
  $('#cityBtn', view).onclick = searchCity;
  $('#city', view).onkeydown = (e) => { if (e.key === 'Enter') searchCity(); };

  $('#scan', view).onclick = async () => {
    $('#scan', view).disabled = true;
    const f = await agent.scan((d, t) => { $('#scanp', view).textContent = `${d}/${t}`; });
    $('#scanp', view).textContent = f ? `Encontrado en ${f.base}` : 'No encontrado';
    $('#scan', view).disabled = false;
    if (f) agent.reconnect();
  };

  const act = async (id, params) => { try { const r = await agent.action(id, params, { confirmUi: holdToConfirm }); if (!r.cancelled) toast('Hecho', { kind: 'ok', ms: 1400 }); return r; } catch (e) { toast('Error', { body: e.message, kind: 'err' }); return null; } };
  $('#cancelOff', view).onclick = () => act('power.cancel');
  $('#forget', view).onclick = async () => {
    if (await confirmDialog('Olvidar este PC', 'Se borrará la clave de este dispositivo. Para volver a usarlo tendrás que emparejar de nuevo.', { danger: true, ok: 'Olvidar' })) { await agent.forget(); onForget(); }
  };

  if (has('fans:control')) {
    const loadPlans = async () => {
      const plans = await agent.get('/api/power/plans').catch(() => []);
      $('#plans', view).innerHTML = plans.map((x) => html`<button class="${x.active ? 'on' : ''}" data-plan="${x.guid}">${raw(icon(x.active ? 'check' : 'gauge'))} ${x.name}</button>`).join('');
    };
    loadPlans();
    $('#plans', view).onclick = async (e) => { const x = e.target.closest('[data-plan]'); if (x && await act('power.plan', { guid: x.dataset.plan })) loadPlans(); };
    view.addEventListener('click', (e) => { const f = e.target.closest('[data-fan]'); if (f) act('fans.profile', { name: f.dataset.fan }); });
  }
  if (has('rgb:control')) {
    $('#rgbc', view).onclick = (e) => { const x = e.target.closest('[data-rgb]'); if (x) act('rgb.color', { hex: x.dataset.rgb }); };
    agent.get('/api/rgb/profiles').then((r) => {
      $('#rgbp', view).innerHTML = r.available ? r.profiles.map((x) => html`<button class="chip" data-rp="${x}">${x}</button>`).join('') : `<span class="na">${esc(r.error)}</span>`;
      $('#rgbp', view).onclick = (e) => { const x = e.target.closest('[data-rp]'); if (x) act('rgb.profile', { name: x.dataset.rp }); };
    }).catch(() => {});
  }
  return {};
}
