// Stream Deck táctil: páginas de botones configurables que sólo invocan acciones/macros/apps autorizadas.
import { $, $$, h, html, raw, esc, vibrate } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { store, newButton } from '../state.js';
import { toast, modal, holdToConfirm, iconPicker, colorPicker, ripple, confirmDialog, COLORS } from '../ui.js';
import { openMixer } from '../mixer.js';
import { deckGrid, editDeckGrid } from '../grid.js';

/** Paneles locales que un botón puede abrir (no ejecutan nada en el PC por sí mismos). */
export const PANELS = { mixer: { title: 'Mezclador de volumen', icon: 'sliders', open: openMixer } };

/** Ejecuta un botón del deck con feedback háptico/visual y confirmación si es crítica. */
export async function runButton(b, el, e) {
  if (e) ripple(el, e);
  vibrate(12);
  el?.classList.remove('ok', 'err', 'fire'); void el?.offsetWidth; el?.classList.add('fire');
  const a = b.action ?? {};
  if (a.type === 'ui') { PANELS[a.id]?.open(); return; }
  const [id, params] = a.type === 'macro' ? ['macro.run', { macroId: a.id }] : a.type === 'app' ? ['apps.launch', { appId: a.id }] : [a.id, a.params];
  try {
    const r = await agent.action(id, params, { confirmUi: holdToConfirm });
    if (r.cancelled) return;
    el?.classList.add('ok');
    if (a.type === 'app' && r.result) toast(`Abriendo ${r.result}`, { kind: 'ok', ms: 1800 });
    if (id?.startsWith('power.') && ['power.shutdown', 'power.restart'].includes(id)) toast('Orden enviada', { body: 'Se ejecutará en 60 s. Pulsa «Cancelar apagado» para abortar.', kind: 'warn', ms: 6000 });
  } catch (err) {
    el?.classList.add('err'); vibrate([40, 40, 40]);
    toast('No se pudo ejecutar', { body: err.message, kind: 'err' });
  }
}

const portrait = matchMedia('(orientation: portrait)');
/** Columnas/filas efectivas: en vertical se transpone para aprovechar la pantalla alta. */
export function deckLayout() {
  const g = deckGrid();
  const t = portrait.matches && g.cols > g.rows;
  return { cols: t ? g.rows : g.cols, rows: t ? g.cols : g.rows, slots: g.cols * g.rows };
}

export function renderDeck(main) {
  let page = 0, editing = false;
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);

  const draw = () => {
    const pages = store.prof.deck ?? (store.prof.deck = [{ name: 'Página 1', buttons: [] }]);
    page = Math.min(page, pages.length - 1);
    const p = pages[page];
    view.innerHTML = html`
      <div class="toolbar"><h2>Deck · ${p.name}</h2>
        ${raw(editing ? `<button class="btn sm" id="gridBtn">${icon('grid')} Cuadrícula</button><button class="btn sm" id="addPage">${icon('plus')} Página</button><button class="btn sm" id="renPage">${icon('edit')} Renombrar</button>${pages.length > 1 ? `<button class="btn sm danger" id="delPage">${icon('trash')}</button>` : ''}` : '')}
        <button class="btn sm ${editing ? 'primary' : ''}" id="edit">${raw(icon(editing ? 'check' : 'edit'))} ${editing ? 'Listo' : 'Editar'}</button></div>
      <div class="deck" id="deck"></div>
      <div class="pages" style="margin-top:6px">${raw(pages.map((_, i) => `<button class="${i === page ? 'on' : ''}" data-page="${i}" aria-label="Página ${i + 1}"></button>`).join(''))}</div>`;
    const deck = $('#deck', view);
    const L = deckLayout();
    deck.style.setProperty('--cols', L.cols); deck.style.setProperty('--rows', Math.max(L.rows, Math.ceil(p.buttons.length / L.cols)));
    const crit = new Set((store.boot?.actions ?? []).filter((a) => a.critical === true).map((a) => a.id));
    for (let i = 0; i < Math.max(L.slots, p.buttons.length); i++) {
      const b = p.buttons[i];
      const k = h('button', { class: `key${b ? '' : ' empty'}`, 'data-i': i });
      if (b) {
        k.style.setProperty('--kc', b.color);
        k.innerHTML = html`${raw(icon(b.icon))}<span>${b.label}</span>${raw(crit.has(b.action?.id) || b.action?.confirm ? '<i class="crit-dot" title="Requiere confirmación"></i>' : '')}`;
      } else if (editing) k.innerHTML = icon('plus');
      deck.append(k);
    }
    deck.onclick = (e) => {
      const k = e.target.closest('.key'); if (!k) return;
      const i = Number(k.dataset.i);
      if (editing) editButton(p, i).then(draw);
      else if (p.buttons[i]) runButton(p.buttons[i], k, e);
    };
    $('#edit', view).onclick = () => { editing = !editing; draw(); };
    $$('[data-page]', view).forEach((b) => (b.onclick = () => { page = Number(b.dataset.page); draw(); }));
    if (editing) {
      $('#gridBtn', view).onclick = async () => { if (await editDeckGrid()) { page = Math.min(page, store.prof.deck.length - 1); draw(); } };
      $('#addPage', view).onclick = () => { pages.push({ name: `Página ${pages.length + 1}`, buttons: [] }); page = pages.length - 1; store.save(); draw(); };
      $('#renPage', view).onclick = async () => { const { promptDialog } = await import('../ui.js'); const v = await promptDialog('Nombre de la página', { value: p.name }); if (v) { p.name = v.slice(0, 24); store.save(); draw(); } };
      const del = $('#delPage', view);
      if (del) del.onclick = async () => { if (await confirmDialog('Eliminar página', `¿Eliminar «${p.name}» y sus botones?`, { danger: true, ok: 'Eliminar' })) { pages.splice(page, 1); store.save(); draw(); } };
    }
  };

  // Deslizar para cambiar de página. touch-action: pan-y deja el gesto horizontal a la app
  // (si no, el navegador lo toma como desplazamiento, emite pointercancel y nunca llega pointerup).
  view.classList.add('deck-view');
  let sx = null, sy = 0, swipedAt = 0;
  const go = (dir) => {
    const total = store.prof.deck.length;
    if (total < 2) return;
    page = (page + dir + total) % total; vibrate(8); draw();
    const d = $('#deck', view); d.classList.add(dir > 0 ? 'slide-next' : 'slide-prev');
  };
  view.addEventListener('pointerdown', (e) => { if (e.isPrimary) { sx = e.clientX; sy = e.clientY; } });
  view.addEventListener('pointercancel', () => { sx = null; });
  view.addEventListener('pointerup', (e) => {
    if (sx === null || !e.isPrimary) return;
    const dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { swipedAt = Date.now(); go(dx < 0 ? 1 : -1); }
  });
  // Un deslizamiento que empieza sobre un botón no debe ejecutarlo.
  view.addEventListener('click', (e) => { if (Date.now() - swipedAt < 400) { e.stopPropagation(); e.preventDefault(); } }, true);

  const onOrient = () => { if (view.isConnected) draw(); else portrait.removeEventListener('change', onOrient); };
  portrait.addEventListener('change', onOrient);
  draw();
  return { refresh: draw, destroy: () => portrait.removeEventListener('change', onOrient) };
}

/** Editor de un botón: tipo (acción/macro/app), parámetros, etiqueta, icono y color. */
async function editButton(page, i) {
  const boot = store.boot;
  const cur = page.buttons[i] ?? newButton('Nuevo', 'bolt', COLORS[i % COLORS.length], null);
  const draft = structuredClone(cur);
  const apps = (await agent.get('/api/apps').catch(() => ({ items: [] }))).items;

  const groups = {};
  for (const a of boot.actions.filter((x) => !['macro.run', 'apps.launch'].includes(x.id))) (groups[a.group] ??= []).push(a);

  const m = modal('');
  const render = async () => {
    const a = draft.action ?? {};
    let paramsUi = '';
    if (a.type === 'action') paramsUi = await paramEditor(a);
    m.root.innerHTML = html`
      <h2>${page.buttons[i] ? 'Editar botón' : 'Nuevo botón'}</h2>
      <div class="form">
        <div class="two"><label>Etiqueta<input id="lbl" maxlength="24" value="${draft.label}"></label>
          <label>Tipo<select id="type"><option value="action" ${a.type === 'action' ? 'selected' : ''}>Acción</option><option value="macro" ${a.type === 'macro' ? 'selected' : ''}>Macro</option><option value="app" ${a.type === 'app' ? 'selected' : ''}>Aplicación / juego</option><option value="ui" ${a.type === 'ui' ? 'selected' : ''}>Panel</option></select></label></div>
        <div class="opt-list" id="opts">${raw(optionsList(a, groups, boot.macros, apps))}</div>
        ${raw(paramsUi)}
        <label>Icono</label>${raw(iconPicker(draft.icon))}
        <label>Color</label>${raw(colorPicker(draft.color))}
      </div>
      <div class="actions">${raw(page.buttons[i] ? `<button class="btn danger" id="del">${icon('trash')} Quitar</button>` : '')}<button class="btn ghost" id="cancel">Cancelar</button><button class="btn primary" id="save">Guardar</button></div>`;

    $('#type', m.root).onchange = (e) => { draft.action = { type: e.target.value, id: null }; render(); };
    $('#opts', m.root).onclick = (e) => {
      const b = e.target.closest('[data-id]'); if (!b) return;
      draft.action = { type: $('#type', m.root).value, id: b.dataset.id };
      if (draft.label === 'Nuevo' || !page.buttons[i]) { draft.label = b.dataset.label.slice(0, 24); if (b.dataset.icon) draft.icon = b.dataset.icon; }
      render();
    };
    $$('[data-icon]', m.root).forEach((b) => (b.onclick = () => { draft.icon = b.dataset.icon; $$('[data-icon]', m.root).forEach((x) => x.classList.toggle('on', x === b)); }));
    $$('[data-color]', m.root).forEach((b) => (b.onclick = () => { draft.color = b.dataset.color; $$('[data-color]', m.root).forEach((x) => x.classList.toggle('on', x === b)); }));
    $('#lbl', m.root).oninput = (e) => { draft.label = e.target.value; };
    const readParams = () => {
      const inputs = $$('[data-param]', m.root);
      if (!inputs.length) { delete draft.action.params; return; }
      draft.action.params = {};
      for (const inp of inputs) {
        const k = inp.dataset.param, v = inp.value;
        draft.action.params[k] = k === 'level' ? Number(v) : k === 'on' ? v === 'true'
          : k === 'app' ? v.trim().toLowerCase().replace(/\.exe$/, '')
          : k === 'keys' ? v.toUpperCase().split(/[+\s]+/).filter(Boolean).slice(0, 6) : k === 'hex' ? v.replace('#', '') : v;
      }
    };
    $('#cancel', m.root).onclick = () => m.close(null);
    $('#save', m.root).onclick = () => {
      if (!draft.action?.id) { toast('Elige qué hará el botón', { kind: 'warn' }); return; }
      if (draft.action.type === 'action') readParams(); else delete draft.action.params;
      draft.label = draft.label.trim() || 'Botón';
      page.buttons[i] = draft; store.save(); m.close(true);
    };
    const del = $('#del', m.root);
    if (del) del.onclick = () => { page.buttons.splice(i, 1); store.save(); m.close(true); };
    $('.opt-list .on', m.root)?.scrollIntoView({ block: 'nearest' });
  };
  await render();
  return m.done;
}

function optionsList(a, groups, macros, apps) {
  const on = (id) => (a.id === id ? 'on' : '');
  if (a.type === 'ui') return Object.entries(PANELS).map(([id, p]) => html`<button class="${on(id)}" data-id="${id}" data-label="${p.title.split(' ')[0]}" data-icon="${p.icon}">${raw(icon(p.icon))} ${p.title}</button>`).join('');
  if (a.type === 'macro') return macros.length ? macros.map((x) => html`<button class="${on(x.id)}" data-id="${x.id}" data-label="${x.name}" data-icon="${x.icon ?? ''}">${raw(icon(x.icon ?? 'bolt'))} ${x.name}${x.confirm ? ' · confirma' : ''}</button>`).join('') : '<span class="na">No hay macros. Edítalas en el PC: %LOCALAPPDATA%\\BrepoDeck\\macros.json</span>';
  if (a.type === 'app') return apps.map((x) => html`<button class="${on(x.id)}" data-id="${x.id}" data-label="${x.name}" data-icon="${x.kind === 'game' ? 'gamepad' : 'rocket'}">${raw(icon(x.kind === 'game' ? 'gamepad' : 'rocket'))} ${x.name} <span class="dim">· ${x.source}</span></button>`).join('');
  return Object.entries(groups).map(([g, list]) => `<div class="opt-group">${esc(g)}</div>${list.map((x) => html`<button class="${on(x.id)}" data-id="${x.id}" data-label="${x.title}" data-icon="${x.icon}">${raw(icon(x.icon))} ${x.title}${x.critical === true ? ' · confirma' : ''}</button>`).join('')}`).join('');
}

async function paramEditor(a) {
  const p = a.params ?? {};
  switch (a.id) {
    case 'audio.volume': return html`<label>Volumen (%)<input type="number" min="0" max="100" data-param="level" value="${p.level ?? 50}"></label>`;
    case 'audio.mute': return html`<label>Silencio<select data-param="on"><option value="true">Activar</option><option value="false">Desactivar</option></select></label>`;
    case 'audio.app.volume': case 'audio.app.mute': {
      const r = await agent.get('/api/audio').catch(() => ({ sessions: [] }));
      const apps = r.sessions.map((s) => raw(`<option value="${esc(s.key)}">${esc(s.name)}</option>`));
      return html`<label>Aplicación (nombre del proceso, p. ej. discord, spotify, chrome)<input data-param="app" list="audioApps" value="${p.app ?? ''}" autocomplete="off"><datalist id="audioApps">${apps}</datalist></label>`
        + (a.id === 'audio.app.volume' ? html`<label>Volumen (%)<input type="number" min="0" max="100" data-param="level" value="${p.level ?? 50}"></label>` : html`<label>Silencio<select data-param="on"><option value="true" ${p.on !== false ? 'selected' : ''}>Activar</option><option value="false" ${p.on === false ? 'selected' : ''}>Desactivar</option></select></label>`);
    }
    case 'keys.combo': return html`<label>Teclas (ej. CTRL+SHIFT+M, F13)<input data-param="keys" value="${(p.keys ?? []).join('+')}" placeholder="CTRL+ALT+K"></label>`;
    case 'rgb.color': return html`<label>Color<input type="color" data-param="hex" value="#${p.hex ?? '3de1ff'}"></label>`;
    case 'system.settings': return html`<label>Página<select data-param="page">${['storagesense', 'startupapps', 'windowsupdate', 'display', 'sound', 'power', 'bluetooth'].map((x) => raw(`<option ${p.page === x ? 'selected' : ''}>${x}</option>`))}</select></label>`;
    case 'fans.profile': return html`<label>Perfil<select data-param="name">${(store.boot.fanProfiles ?? []).map((x) => raw(`<option ${p.name === x ? 'selected' : ''}>${esc(x)}</option>`))}</select></label>`;
    case 'power.plan': {
      const plans = await agent.get('/api/power/plans').catch(() => []);
      return html`<label>Plan<select data-param="guid">${plans.map((x) => raw(`<option value="${x.guid}" ${p.guid === x.guid ? 'selected' : ''}>${esc(x.name)}</option>`))}</select></label>`;
    }
    case 'rgb.profile': {
      const r = await agent.get('/api/rgb/profiles').catch(() => ({ profiles: [] }));
      return r.profiles.length ? html`<label>Perfil OpenRGB<select data-param="name">${r.profiles.map((x) => raw(`<option ${p.name === x ? 'selected' : ''}>${esc(x)}</option>`))}</select></label>` : '<span class="na">OpenRGB no está activo (habilita su servidor SDK).</span>';
    }
    default: return '';
  }
}
