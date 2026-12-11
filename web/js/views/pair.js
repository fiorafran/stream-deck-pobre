// Emparejamiento seguro: QR (token en el fragmento #) o PIN de 6 dígitos mostrado en la consola del PC.
import { $, h, html, raw } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { toast } from '../ui.js';

export function renderPair(main, { onPaired }) {
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);
  const frag = new URLSearchParams(location.hash.slice(1));
  const qrToken = frag.get('pair');
  if (qrToken) history.replaceState(null, '', location.pathname); // el token no debe quedar en el historial
  let pin = '';
  const defName = /Moto G/i.test(navigator.userAgent) ? 'Moto G5' : /Android/i.test(navigator.userAgent) ? 'Android' : 'Dispositivo';

  view.innerHTML = html`<div class="pair">
    <div class="panel section">
      <h3>${raw(icon('shield'))} Emparejar con tu PC</h3>
      <ol class="steps">
        <li>En el PC ejecuta <span class="mono">npm run pair</span> (o pulsa <b>P</b> en la consola del agente).</li>
        <li>Primera vez: instala el certificado del PC (QR ① de la consola) y comprueba la huella.</li>
        <li>${qrToken ? 'Código QR detectado: confirma el nombre del dispositivo.' : 'Escanea el QR ② o introduce el PIN de 6 dígitos.'}</li>
      </ol>
    </div>
    <div class="pair-grid">
      <div class="panel section"><div class="form">
        <label>Nombre de este dispositivo<input id="name" maxlength="40" value="${defName}"></label>
        ${raw(qrToken ? `<button class="btn primary" id="qrPair">${icon('qr')} Emparejar con el código QR</button>` : `<button class="btn" id="scanQr">${icon('camera')} Escanear QR con la cámara</button><video class="scan-video hidden" id="vid" playsinline muted></video>`)}
        <div class="muted" id="state" style="font-size:12px"></div>
      </div></div>
      <div class="panel section ${qrToken ? 'hidden' : ''}">
        <div class="muted" style="text-align:center;font-size:12px">PIN del PC</div>
        <div class="pin-dots" id="dots">${raw('<i></i>'.repeat(6))}</div>
        <div class="keypad" id="pad">${raw([1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, '✓'].map((k) => `<button data-k="${k}">${k}</button>`).join(''))}</div>
      </div>
    </div></div>`;

  const state = (t) => { $('#state', view).textContent = t; };
  const go = async (method, secret) => {
    const name = $('#name', view).value.trim() || defName;
    state('Buscando el PC…');
    try {
      const found = await agent.discover();
      if (!found) throw new Error('No encuentro el PC. ¿Está el agente en marcha y el certificado instalado?');
      if (!found.pairing) throw new Error('El PC no tiene abierta la ventana de emparejamiento (pulsa P en la consola).');
      state('Generando clave segura y emparejando…');
      await agent.pair({ method, secret, deviceName: name.replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 40) || 'Dispositivo', base: found.base });
      toast('Emparejado', { body: 'Este dispositivo ya puede controlar tu PC.', kind: 'ok' });
      onPaired();
    } catch (e) {
      state(e.message); toast('No se pudo emparejar', { body: e.message, kind: 'err', ms: 5000 });
      pin = ''; drawPin();
    }
  };

  const drawPin = () => { [...$('#dots', view).children].forEach((d, i) => d.classList.toggle('f', i < pin.length)); };
  $('#pad', view).onclick = (e) => {
    const k = e.target.closest('[data-k]')?.dataset.k; if (k === undefined) return;
    navigator.vibrate?.(8);
    if (k === '⌫') pin = pin.slice(0, -1);
    else if (k === '✓') { if (pin.length === 6) go('pin', pin); }
    else if (pin.length < 6) { pin += k; if (pin.length === 6) setTimeout(() => go('pin', pin), 150); }
    drawPin();
  };

  if (qrToken) $('#qrPair', view).onclick = () => go('qr', qrToken);
  else {
    $('#scanQr', view).onclick = async () => {
      if (!('BarcodeDetector' in window)) { toast('Usa la app de cámara', { body: 'Este navegador no puede leer QR; escanéalo con la cámara del móvil.', kind: 'warn' }); return; }
      const vid = $('#vid', view);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        vid.srcObject = stream; vid.classList.remove('hidden'); await vid.play();
        const det = new window.BarcodeDetector({ formats: ['qr_code'] });
        const loop = async () => {
          if (!vid.srcObject) return;
          const codes = await det.detect(vid).catch(() => []);
          const raw = codes[0]?.rawValue;
          if (raw) {
            stream.getTracks().forEach((t) => t.stop()); vid.srcObject = null; vid.classList.add('hidden');
            const m = /#pair=([A-Za-z0-9_-]{20,64})/.exec(raw);
            if (m) go('qr', m[1]); else toast('Ese QR no es de emparejamiento', { body: 'Usa el QR ② de la consola.', kind: 'warn' });
            return;
          }
          requestAnimationFrame(loop);
        };
        loop();
      } catch (e) { toast('Cámara no disponible', { body: e.message, kind: 'err' }); }
    };
  }
  return { destroy: () => { const v = $('#vid', view); v?.srcObject?.getTracks().forEach((t) => t.stop()); } };
}
