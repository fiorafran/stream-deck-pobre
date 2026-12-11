// Catálogo de widgets. Cada widget: título, icono, tamaño por defecto, render() inicial y update(snapshot).
import { $, $$, esc, html, raw, n, bytes, rate, bits, price, sign, time, duration, levelClass, tempClass } from './util.js';
import { icon } from './icons.js';
import { gauge, setGauge, sparkline } from './charts.js';
import { agent } from './api.js';
import { store } from './state.js';
import { runButton } from './views/deck.js';
import { openMixer } from './mixer.js';

const H = 90; // puntos de historial local (~90 s)
export const hist = { cpu: [], gpu: [], ram: [], rx: [], tx: [], power: [], fps: [], ft: [] };
export function pushHistory(s) {
  const p = (k, v) => { hist[k].push(v ?? null); if (hist[k].length > H) hist[k].shift(); };
  p('cpu', s.cpu?.load); p('gpu', s.gpu?.load); p('ram', s.ram?.pct); p('rx', s.net?.rx); p('tx', s.net?.tx);
  p('power', s.power?.total); p('fps', s.fps?.fps); p('ft', s.fps?.frametime);
}

const head = (ic, title, right = '') => `<div class="w-head">${icon(ic)}<span>${esc(title)}</span><span class="r">${right}</span></div>`;
const cache = { weather: null, wAt: 0, quotes: null, qAt: 0, agenda: null, aAt: 0, diag: null, dAt: 0 };
async function cached(key, ttl, fn) {
  if (cache[key] && Date.now() - cache[`${key[0]}At`] < ttl) return cache[key];
  cache[key] = await fn(); cache[`${key[0]}At`] = Date.now();
  return cache[key];
}

function metricBox(ic, title, gaugeId, key) {
  return {
    icon: ic, title, size: 1,
    render: () => `${head(ic, title, '<span data-f="sub"></span>')}<div class="w-body">${gauge(null, { unit: '%' }).replace('class="gauge ', `class="gauge ${gaugeId} `)}<dl class="kv" data-f="kv" style="flex:1"></dl></div><canvas class="spark" data-f="spark"></canvas>`,
    key,
  };
}

export const WIDGETS = {
  cpu: {
    ...metricBox('cpu', 'CPU', 'g', 'cpu'),
    update(el, s) {
      setGauge($('.gauge', el), s.cpu.load);
      $('[data-f=kv]', el).innerHTML = html`<dt>Temp</dt><dd class="${tempClass(s.cpu.temp)}">${n(s.cpu.temp)} °C</dd><dt>Reloj</dt><dd>${n((s.cpu.mhz ?? 0) / 1000, 1)} GHz</dd><dt>Consumo</dt><dd>${n(s.cpu.power)} W</dd>`;
      sparkline($('[data-f=spark]', el), hist.cpu, { min: 0, max: 100 });
    },
  },
  gpu: {
    ...metricBox('gpu', 'GPU', 'g', 'gpu'),
    update(el, s) {
      const g = s.gpu;
      if (!g) { $('.w-body', el).innerHTML = '<span class="na">Sin GPU detectada</span>'; return; }
      setGauge($('.gauge', el), g.load);
      $('[data-f=kv]', el).innerHTML = html`<dt>Temp</dt><dd class="${tempClass(g.temp, 80, 88)}">${n(g.temp)} °C</dd><dt>VRAM</dt><dd>${n((g.memUsed ?? 0) / 2 ** 30, 1)} GB</dd><dt>Consumo</dt><dd>${n(g.power)} W</dd>`;
      sparkline($('[data-f=spark]', el), hist.gpu, { min: 0, max: 100 });
    },
  },
  ram: {
    ...metricBox('ram', 'Memoria', 'g', 'ram'),
    update(el, s) {
      setGauge($('.gauge', el), s.ram.pct);
      $('[data-f=kv]', el).innerHTML = html`<dt>Uso</dt><dd>${n(s.ram.used / 2 ** 30, 1)} GB</dd><dt>Total</dt><dd>${n(s.ram.total / 2 ** 30, 0)} GB</dd><dt>Procesos</dt><dd>${s.procs?.count ?? '–'}</dd>`;
      sparkline($('[data-f=spark]', el), hist.ram, { min: 0, max: 100 });
    },
  },
  fps: {
    icon: 'fps', title: 'FPS', size: 1,
    render: () => `${head('fps', 'FPS', '<span data-f="app"></span>')}<div class="w-body" style="flex-direction:column;align-items:flex-start;gap:2px"><div class="big num" data-f="fps">–</div><div class="muted num" style="font-size:12px" data-f="low"></div></div><canvas class="spark" data-f="spark"></canvas>`,
    update(el, s) {
      const f = s.fps;
      $('[data-f=app]', el).textContent = f?.app ?? (s.sources?.fps ? 'sin juego en primer plano' : s.sources?.fpsReason === 'access' ? 'falta permiso (fps-setup)' : 'no disponible');
      $('[data-f=fps]', el).innerHTML = f ? `${f.fps}<small>fps</small>` : '–';
      $('[data-f=low]', el).textContent = f ? (f.source === 'amd' ? `${f.frametime} ms · driver AMD` : `1% low ${f.low1 ?? '–'} · ${f.frametime} ms`) : '';
      sparkline($('[data-f=spark]', el), hist.fps, { min: 0 });
    },
  },
  power: {
    icon: 'bolt', title: 'Consumo', size: 1,
    render: () => `${head('bolt', 'Consumo', 'CPU+GPU')}<div class="w-body" style="flex-direction:column;align-items:flex-start;gap:2px"><div class="big num" data-f="w">–</div><div class="muted num" style="font-size:12px" data-f="split"></div></div><canvas class="spark" data-f="spark"></canvas>`,
    update(el, s) {
      $('[data-f=w]', el).innerHTML = s.power.total !== null ? `${n(s.power.total)}<small>W</small>` : '<span class="na">Requiere LHM</span>';
      $('[data-f=split]', el).textContent = s.power.total !== null ? `CPU ${n(s.power.cpu)} W · GPU ${n(s.power.gpu)} W` : '';
      sparkline($('[data-f=spark]', el), hist.power, { min: 0 });
    },
  },
  temps: {
    icon: 'thermo', title: 'Temperaturas', size: 2,
    render: () => `${head('thermo', 'Temperaturas', '<span data-f="src"></span>')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      const list = [['CPU', s.cpu.temp, 85, 95], ['GPU', s.gpu?.temp, 80, 88], ['GPU hotspot', s.gpu?.hotspot, 95, 105], ['VRAM', s.gpu?.memTemp, 90, 100], ...s.storageTemps.slice(0, 2).map((t) => [t.name, t.value, 60, 70])]
        .filter(([, v]) => v !== null && v !== undefined);
      $('[data-f=src]', el).textContent = s.sources.lhm ? 'LibreHardwareMonitor' : '';
      $('[data-f=rows]', el).innerHTML = list.length ? list.slice(0, 4).map(([k, v, w, c]) => html`<div class="row"><span class="n">${k}</span><b class="num ${tempClass(v, w, c)}">${n(v)} °C</b><div class="bar ${tempClass(v, w, c)}"><i style="width:${Math.min(100, v)}%"></i></div></div>`).join('')
        : '<span class="na">Instala y ejecuta LibreHardwareMonitor como administrador para ver temperaturas.</span>';
    },
  },
  fans: {
    icon: 'fan', title: 'Ventiladores', size: 2,
    render: () => `${head('fan', 'Ventiladores')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      $('[data-f=rows]', el).innerHTML = s.fans.length ? s.fans.slice(0, 5).map((f) => html`<div class="row"><span class="n">${f.name}${f.hw ? ` · ${f.hw}` : ''}</span><b class="num">${n(f.rpm)} rpm</b></div>`).join('') : '<span class="na">Sin datos de ventiladores (LHM).</span>';
    },
  },
  voltages: {
    icon: 'bolt', title: 'Voltajes', size: 2,
    render: () => `${head('bolt', 'Voltajes')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      $('[data-f=rows]', el).innerHTML = s.voltages.length ? s.voltages.slice(0, 5).map((v) => html`<div class="row"><span class="n">${v.name}</span><b class="num">${n(v.value, 3)} V</b></div>`).join('') : '<span class="na">Sin datos de voltaje (LHM).</span>';
    },
  },
  net: {
    icon: 'net', title: 'Red', size: 1,
    render: () => `${head('net', 'Red')}<div class="w-body" style="flex-direction:column;align-items:stretch;gap:2px"><div class="row"><span class="n">↓ Bajada</span><b class="num" data-f="rx"></b></div><div class="row"><span class="n">↑ Subida</span><b class="num" data-f="tx"></b></div></div><canvas class="spark" data-f="spark"></canvas>`,
    update(el, s) {
      $('[data-f=rx]', el).textContent = bits(s.net.rx);
      $('[data-f=tx]', el).textContent = bits(s.net.tx);
      sparkline($('[data-f=spark]', el), hist.rx, { min: 0 });
    },
  },
  storage: {
    icon: 'disk', title: 'Almacenamiento', size: 2,
    render: () => `${head('disk', 'Almacenamiento')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      $('[data-f=rows]', el).innerHTML = s.storage.slice(0, 4).map((d) => html`<div class="row"><span class="n">${d.name} ${d.label ?? ''} · ${rate(d.read + d.write)}</span><b class="num ${levelClass(d.pct, 85, 95)}">${bytes(d.free, 0)} libres</b><div class="bar ${levelClass(d.pct, 85, 95)}"><i style="width:${d.pct}%"></i></div></div>`).join('');
    },
  },
  diskhealth: {
    icon: 'disk', title: 'Salud de discos', size: 2,
    render: () => `${head('disk', 'Salud de discos', 'SMART')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      const d = s.disks ?? [];
      if (!d.length) { $('[data-f=rows]', el).innerHTML = `<div class="muted" style="font-size:12px">${s.sources?.lhm ? 'Sin datos SMART' : 'Requiere LibreHardwareMonitor'}</div>`; return; }
      // Una línea por unidad, la más gastada primero (las que no informan de vida, al final).
      const sorted = [...d].sort((a, b) => (a.life ?? 101) - (b.life ?? 101));
      $('[data-f=rows]', el).innerHTML = sorted.slice(0, 4).map((x) => {
        const info = [x.kind.toUpperCase(), x.temp !== null ? `${n(x.temp, 0)} °C` : null].filter(Boolean).join(' · ');
        const tip = x.hours !== null ? `${n(x.hours, 0)} h encendido` : '';
        if (x.life === null) return html`<div class="row" title="${tip}"><span class="n">${x.name}</span><b class="num muted">${info}</b></div>`;
        return html`<div class="row" title="${tip}"><span class="n">${x.name} · ${info}</span><b class="num ${levelClass(100 - x.life, 70, 90)}">${n(x.life, 0)} % vida</b></div>`;
      }).join('');
    },
  },
  cores: {
    icon: 'cpu', title: 'Núcleos', size: 2,
    render: () => `${head('cpu', 'Núcleos', '<span data-f="n"></span>')}<div class="cores" data-f="cores"></div>`,
    update(el, s) {
      $('[data-f=n]', el).textContent = `${s.cpu.cores ?? '?'}C / ${s.cpu.threads ?? '?'}T`;
      const box = $('[data-f=cores]', el);
      if (box.children.length !== s.cpu.perCore.length) box.innerHTML = s.cpu.perCore.map(() => '<i></i>').join('');
      s.cpu.perCore.forEach((v, i) => { box.children[i].style.height = `${Math.max(3, v)}%`; });
    },
  },
  procs: {
    icon: 'list', title: 'Procesos', size: 2,
    render: () => `${head('list', 'Más activos')}<div class="rows" data-f="rows"></div>`,
    update(el, s) {
      $('[data-f=rows]', el).innerHTML = (s.procs?.cpu ?? []).slice(0, 4).map((p) => html`<div class="row"><span class="n">${p.name}</span><b class="num">${n(p.cpu, 1)} % · ${bytes(p.mem, 0)}</b></div>`).join('');
    },
  },
  media: {
    icon: 'music', title: 'Multimedia', size: 2,
    render: () => `${head('music', 'Reproduciendo', `<span data-f="app"></span><button class="icon-btn sm" data-mixer aria-label="Mezclador">${icon('sliders')}</button>`)}
      <div style="min-width:0;margin-bottom:4px"><div data-f="title" style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">—</div><div class="muted" data-f="artist" style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div></div>
      <div style="display:flex;align-items:center;gap:6px">
        <button class="icon-btn" data-a="media.prev">${icon('prev')}</button><button class="icon-btn on" data-a="media.playpause" data-f="pp">${icon('playpause')}</button><button class="icon-btn" data-a="media.next">${icon('next')}</button>
        <button class="icon-btn" data-a="media.mute" data-f="mute">${icon('mute')}</button>
        <input type="range" min="0" max="100" data-f="vol" style="flex:1;padding:0;accent-color:var(--accent)" aria-label="Volumen"></div>`,
    mount(el) {
      el.addEventListener('click', (e) => { if (e.target.closest('[data-mixer]')) { openMixer(); return; } const b = e.target.closest('[data-a]'); if (b) agent.action(b.dataset.a).catch(() => {}); });
      const vol = $('[data-f=vol]', el);
      vol.addEventListener('input', () => { vol.dataset.busy = Date.now(); });
      vol.addEventListener('change', () => agent.action('audio.volume', { level: Number(vol.value) }).catch(() => {}));
    },
    update(el, s) {
      const m = s.media;
      $('[data-f=title]', el).textContent = m?.title || 'Nada en reproducción';
      $('[data-f=artist]', el).textContent = m?.artist ?? '';
      $('[data-f=app]', el).textContent = (m?.app ?? '').replace(/\.exe$/i, '').split('!').pop().slice(0, 18);
      const vol = $('[data-f=vol]', el);
      if (s.audio.volume !== null && !(Date.now() - Number(vol.dataset.busy || 0) < 3000)) vol.value = s.audio.volume;
      $('[data-f=mute]', el).classList.toggle('on', !!s.audio.muted);
    },
  },
  volume: {
    icon: 'volup', title: 'Volumen', size: 2,
    render: () => `${head('volup', 'Volumen', '<span data-f="dev"></span>')}
      <div class="w-body" style="gap:10px">
        <button class="icon-btn vol-mute" data-f="mute" aria-label="Silenciar">${icon('volup')}</button>
        <div style="flex:1;min-width:0"><div class="big" data-f="pct">–</div>
          <input type="range" min="0" max="100" data-f="vol" class="vol-range" aria-label="Volumen general"></div>
        <button class="btn sm" data-f="mixer">${icon('sliders')} Mezclador</button></div>`,
    mount(el) {
      const vol = $('[data-f=vol]', el);
      let t = 0, timer = null;
      const send = () => { timer = null; t = Date.now(); agent.action('audio.volume', { level: Number(vol.value) }).catch(() => {}); };
      vol.addEventListener('input', () => {
        vol.dataset.busy = Date.now(); $('[data-f=pct]', el).textContent = `${vol.value} %`;
        if (!timer) timer = setTimeout(send, Math.max(0, 250 - (Date.now() - t)));
      });
      $('[data-f=mute]', el).addEventListener('click', (e) => {
        const on = !e.currentTarget.classList.contains('on');
        agent.action('audio.mute', { on }).catch(() => {});
      });
      $('[data-f=mixer]', el).addEventListener('click', () => openMixer());
    },
    update(el, s) {
      const vol = $('[data-f=vol]', el);
      if (s.audio.volume !== null && !(Date.now() - Number(vol.dataset.busy || 0) < 3000)) { vol.value = s.audio.volume; $('[data-f=pct]', el).textContent = `${s.audio.volume} %`; }
      const m = $('[data-f=mute]', el); m.classList.toggle('on', !!s.audio.muted); m.innerHTML = icon(s.audio.muted ? 'mute' : 'volup');
    },
  },
  clock: {
    icon: 'clock', title: 'Reloj', size: 2,
    render: () => `${head('clock', 'Hoy', '<span data-f="up"></span>')}<div class="w-body" style="flex-direction:column;align-items:flex-start;justify-content:center;gap:4px"><div class="num" data-f="t" style="font-size:40px;font-weight:300;line-height:1;letter-spacing:-.02em"></div><div class="muted" data-f="d" style="text-transform:capitalize"></div></div>`,
    tick(el) {
      const d = new Date();
      $('[data-f=t]', el).innerHTML = `${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}<span class="dim" style="font-size:18px">:${String(d.getSeconds()).padStart(2, '0')}</span>`;
      $('[data-f=d]', el).textContent = d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    },
    update(el, s) { $('[data-f=up]', el).textContent = `PC encendido ${duration(s.host.uptime)}`; },
  },
  weather: {
    icon: 'sun', title: 'Clima', size: 2,
    render: () => `${head('sun', 'Clima', '<span data-f="place"></span>')}<div class="w-body" data-f="b"><span class="na">Cargando…</span></div>`,
    async refresh(el) {
      try {
        const w = await cached('weather', 10 * 60e3, () => agent.get('/api/weather'));
        $('[data-f=place]', el).textContent = w.place;
        $('[data-f=b]', el).innerHTML = html`<div style="display:flex;align-items:center;gap:8px">${raw(icon(w.current.icon, 'wx'))}<div><div class="big num">${n(w.current.temp)}<small>°C</small></div><div class="muted" style="font-size:11px">${w.current.text} · ST ${n(w.current.feels)}°</div></div></div>
          <div style="display:flex;gap:10px;margin-left:auto;font-size:11px;text-align:center" class="num">${w.daily.slice(1, 4).map((d) => raw(html`<div><div class="muted" style="text-transform:capitalize">${new Date(d.d).toLocaleDateString('es-ES', { weekday: 'short' })}</div>${raw(icon(d.icon))}<div>${n(d.max)}° <span class="dim">${n(d.min)}°</span></div></div>`))}</div>`;
      } catch { $('[data-f=b]', el).innerHTML = '<span class="na">Clima no disponible</span>'; }
    },
  },
  markets: {
    icon: 'chart', title: 'Mercados', size: 3,
    render: () => `${head('chart', 'Mercados', '<span data-f="ts"></span>')}<div class="rows" data-f="rows" style="overflow:auto"></div>`,
    async refresh(el) {
      try {
        const q = await cached('quotes', 90e3, () => agent.get('/api/markets/quotes'));
        $('[data-f=ts]', el).textContent = time(q.ts);
        $('[data-f=rows]', el).innerHTML = [...q.crypto, ...q.stocks].slice(0, 9).map((x) => html`<div class="row" style="grid-template-columns:minmax(0,1fr) 60px auto"><span class="n"><b style="color:var(--text)">${x.symbol.replace('=X', '').replace('^', '')}</b> ${x.name}</span><canvas class="spark" style="height:18px" data-spark="${JSON.stringify(x.spark ?? [])}"></canvas><b class="num ${x.change >= 0 ? 'up' : 'down'}">${price(x.price, x.currency)} <small>${sign(x.change)}</small></b></div>`).join('');
        $$('canvas[data-spark]', el).forEach((c) => { const v = JSON.parse(c.dataset.spark); sparkline(c, v, { fill: false, width: 1.2, color: v[v.length - 1] >= v[0] ? '#2ee59d' : '#ff4d6d' }); });
      } catch { $('[data-f=rows]', el).innerHTML = '<span class="na">Mercados no disponibles</span>'; }
    },
  },
  ticker: {
    icon: 'chart', title: 'Ticker', size: 4,
    render: () => `<div class="ticker-wrap" style="height:100%;display:flex;align-items:center"><div class="ticker num" data-f="t"></div></div>`,
    async refresh(el) {
      try {
        const q = await cached('quotes', 90e3, () => agent.get('/api/markets/quotes'));
        const items = [...q.stocks, ...q.crypto].map((x) => html`<span><b>${x.symbol.replace('=X', '').replace('^', '')}</b> ${price(x.price, x.currency)} <span class="${x.change >= 0 ? 'up' : 'down'}">${x.change >= 0 ? '▲' : '▼'} ${sign(x.change)}</span></span>`).join('');
        $('[data-f=t]', el).innerHTML = items + items;
      } catch { /* */ }
    },
  },
  agenda: {
    icon: 'calendar', title: 'Agenda', size: 2,
    render: () => `${head('calendar', 'Próximo')}<div class="rows" data-f="rows"><span class="na">Cargando…</span></div>`,
    async refresh(el) {
      try {
        const evs = await cached('agenda', 5 * 60e3, () => agent.get(`/api/calendar?from=${Date.now() - 3600e3}&to=${Date.now() + 7 * 86400e3}`));
        const next = evs.filter((e) => Date.parse(e.end) > Date.now()).slice(0, 3);
        $('[data-f=rows]', el).innerHTML = next.length ? next.map((e) => html`<div class="row"><span class="n"><b style="color:var(--text)">${e.allDay ? 'Todo el día' : time(e.start)}</b> ${e.title}</span><span class="dim" style="font-size:11px">${new Date(e.start).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric' })}</span></div>`).join('') : '<span class="na">Sin eventos próximos</span>';
      } catch { $('[data-f=rows]', el).innerHTML = '<span class="na">Agenda no disponible</span>'; }
    },
  },
  alerts: {
    icon: 'bell', title: 'Alertas', size: 2,
    render: () => `${head('bell', 'Alertas')}<div class="rows" data-f="rows"></div>`,
    update(el) {
      const a = store.alerts.filter((x) => !x.ack).slice(0, 3);
      $('[data-f=rows]', el).innerHTML = a.length ? a.map((x) => html`<div class="row"><span class="n"><b class="${x.severity === 'crit' ? 'crit' : x.severity === 'warn' ? 'warn' : ''}">●</b> ${x.title}</span><span class="dim" style="font-size:11px">${time(x.ts)}</span></div>`).join('') : `<span class="na" style="display:flex;gap:6px;align-items:center">${icon('check')} Todo en orden</span>`;
    },
  },
  health: {
    icon: 'heart', title: 'Salud', size: 1,
    render: () => `${head('heart', 'Salud del PC')}<div class="w-body">${gauge(null, { unit: '', size: 58 })}<div class="muted" data-f="why" style="font-size:11px;line-height:1.25;flex:1;overflow:hidden;max-height:4em"></div></div>`,
    async refresh(el) {
      try {
        const d = await cached('diag', 60e3, () => agent.get('/api/diagnostics'));
        setGauge($('.gauge', el), d.health.score);
        $('[data-f=why]', el).textContent = d.health.reasons[0]?.why ?? 'Sin problemas detectados';
      } catch { /* */ }
    },
  },
  quickdeck: {
    icon: 'deck', title: 'Accesos rápidos', size: 2,
    render: () => `<div class="deck" data-f="deck" style="--cols:4;height:100%;min-height:0;gap:6px"></div>`,
    mount(el, size) {
      const page = store.prof.deck?.[0];
      const max = size === 3 ? 12 : size === 4 ? 8 : 4;
      const box = $('[data-f=deck]', el);
      const btns = (page?.buttons ?? []).filter(Boolean).slice(0, max);
      box.style.setProperty('--cols', 4);
      box.style.setProperty('--rows', Math.max(1, Math.ceil(btns.length / 4)));
      box.style.maxHeight = 'none';
      btns.forEach((b) => {
        const k = document.createElement('button');
        k.className = 'key'; k.style.setProperty('--kc', b.color);
        k.innerHTML = html`${raw(icon(b.icon))}<span>${b.label}</span>`;
        k.addEventListener('click', (e) => runButton(b, k, e));
        box.append(k);
      });
    },
  },
  system: {
    icon: 'monitor', title: 'Sistema', size: 2,
    render: () => `${head('monitor', 'Sistema')}<dl class="kv" data-f="kv"></dl>`,
    update(el, s) {
      $('[data-f=kv]', el).innerHTML = html`<dt>Equipo</dt><dd>${s.host.name}</dd><dt>CPU</dt><dd>${(s.cpu.name ?? '').replace(/\s*\d+-Core Processor/i, '')}</dd><dt>GPU</dt><dd>${s.gpu?.name ?? '–'}</dd><dt>Encendido</dt><dd>${duration(s.host.uptime)}</dd>`;
    },
  },
};

export const WIDGET_SIZES = { 1: '1×1', 2: '2×1', 3: '2×2', 4: 'Fila', 5: '1×2' };
