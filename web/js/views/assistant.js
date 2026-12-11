// Asistente por texto y voz. El texto se interpreta EN EL PC (local); la voz usa Web Speech de Chrome
// (desactivada por defecto por privacidad) y la respuesta hablada usa voces del sistema.
import { $, h, html, raw, local, vibrate } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { store } from '../state.js';
import { holdToConfirm, toast, confirmDialog } from '../ui.js';

const SUGGEST = ['¿Cómo está el PC?', 'Temperaturas', 'Volumen al 30', 'Abre Steam', 'Modo gaming', 'Siguiente canción', '¿Qué suena?', 'Bloquea el PC'];

export function renderAssistant(main, { navigate }) {
  const view = h('section', { class: 'view', style: 'height:100%' });
  main.replaceChildren(view);
  const history = local.get('chat', []).slice(-30);

  view.innerHTML = html`<div class="chat panel" style="padding:8px">
    <div class="msgs" id="msgs"></div>
    <div class="chips" id="chips">${raw(SUGGEST.map((s) => html`<button class="chip" data-s="${s}">${s}</button>`).join(''))}</div>
    <form class="composer" id="f"><input id="in" placeholder="Pide algo a tu PC…" autocomplete="off" maxlength="300" enterkeyhint="send">
      <button type="button" class="mic" id="mic" aria-label="Dictar">${raw(icon('mic'))}</button><button class="btn primary" aria-label="Enviar">${raw(icon('arrowr'))}</button></form></div>`;

  const msgs = $('#msgs', view);
  const add = (who, text, save = true) => {
    const m = h('div', { class: `msg ${who}` }); m.textContent = text; msgs.append(m); msgs.scrollTop = msgs.scrollHeight;
    if (save) { history.push([who, text]); local.set('chat', history.slice(-30)); }
  };
  history.forEach(([w, t]) => add(w, t, false));
  if (!history.length) add('bot', 'Hola 👋 Soy el asistente local de BrepoDeck. Puedo consultar el estado del PC, controlar la música, abrir apps y juegos, cambiar de perfil y más. Todo se procesa en tu PC.', false);

  const speak = (t) => {
    if (!store.prefs.tts || !('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(t); u.lang = 'es-ES'; speechSynthesis.cancel(); speechSynthesis.speak(u);
  };

  async function ask(text) {
    if (!text.trim()) return;
    add('me', text);
    try {
      let r = await agent.post('/api/assistant', { text });
      if (r.__status === 202 && r.confirm) {
        if (await holdToConfirm(r.confirm)) { await agent.confirm(r.confirm); } else r = { ...r, reply: 'Cancelado.' };
      }
      add('bot', r.reply); speak(r.reply);
      if (r.profile) store.setProfile(r.profile, { manual: true });
      if (r.navigate) setTimeout(() => navigate(r.navigate, r.widget), 700);
    } catch (e) { add('bot', `Error: ${e.message}`); }
  }

  $('#f', view).onsubmit = (e) => { e.preventDefault(); const v = $('#in', view).value; $('#in', view).value = ''; ask(v); };
  $('#chips', view).onclick = (e) => { const c = e.target.closest('[data-s]'); if (c) ask(c.dataset.s); };

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $('#mic', view);
  if (!SR) mic.classList.add('hidden');
  let rec = null;
  mic.onclick = async () => {
    if (rec) { rec.stop(); return; }
    if (!store.prefs.voice) {
      const okv = await confirmDialog('Activar dictado por voz', 'El reconocimiento de voz de Chrome puede enviar el audio a servidores de Google para transcribirlo. Los comandos se interpretan después en tu PC. ¿Activarlo?', { ok: 'Activar' });
      if (!okv) return;
      store.prefs.voice = true; store.save();
    }
    rec = new SR(); rec.lang = 'es-ES'; rec.interimResults = true; rec.maxAlternatives = 1;
    mic.classList.add('rec'); vibrate(15);
    rec.onresult = (e) => { const t = [...e.results].map((x) => x[0].transcript).join(''); $('#in', view).value = t; if (e.results[e.results.length - 1].isFinal) { $('#in', view).value = ''; ask(t); } };
    rec.onerror = (e) => { if (e.error !== 'no-speech') toast('Voz no disponible', { body: e.error, kind: 'warn' }); };
    rec.onend = () => { mic.classList.remove('rec'); rec = null; };
    rec.start();
  };
  return { destroy: () => rec?.stop() };
}
