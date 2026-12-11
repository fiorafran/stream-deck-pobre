// Diagnóstico: salud, recomendaciones accionables, alertas, sensores, sesiones de juego y procesos.
import { $, h, html, raw, n, bytes, time, duration } from '../util.js';
import { icon } from '../icons.js';
import { agent } from '../api.js';
import { store } from '../state.js';
import { gauge } from '../charts.js';
import { toast, holdToConfirm } from '../ui.js';

export function renderDiagnostics(main) {
  const view = h('section', { class: 'view' });
  main.replaceChildren(view);
  view.innerHTML = '<div class="center"><div class="spinner"></div>Analizando el PC…</div>';
  const canKill = store.boot.device.scopes.includes('process:control');

  async function load() {
    let d;
    try { d = await agent.get('/api/diagnostics'); } catch (e) { view.innerHTML = `<div class="center">${e.message}</div>`; return; }
    const s = store.snap;
    const sev = (x) => (x.severity === 'crit' ? 'crit' : x.severity === 'warn' ? 'warn' : 'info');
    view.innerHTML = html`
      <div class="toolbar"><h2>Diagnóstico</h2><button class="btn sm" id="ackAll">${raw(icon('check'))} Marcar alertas como vistas</button><button class="btn sm" id="re">${raw(icon('refresh'))}</button></div>
      <div class="cols">
        <div>
          <div class="panel section" style="display:flex;gap:14px;align-items:center">
            ${raw(gauge(d.health.score, { unit: '/100', size: 110, label: 'salud' }))}
            <div style="flex:1;min-width:0"><h3>${raw(icon('heart'))} Estado general</h3>
              ${raw(d.health.reasons.length ? `<div class="list">${d.health.reasons.slice(0, 4).map((r) => html`<div class="s muted">−${r.penalty} · ${r.why}</div>`).join('')}</div>` : '<div class="ok">Sin problemas detectados.</div>')}
              <div class="dim" style="font-size:11px;margin-top:6px">Energía: ${d.facts.powerPlan ?? '–'} · Inicio: ${d.facts.startupCount} programas${raw(d.facts.rebootPending ? ' · <b class="warn">reinicio pendiente</b>' : '')}</div></div>
          </div>
          <div class="panel section"><h3>${raw(icon('spark'))} Recomendaciones</h3><div class="list">
            ${raw(d.items.length ? d.items.map((r) => html`<div class="item"><div class="grow"><div class="t">${r.title}</div><div class="s">${r.detail}</div></div>${raw(r.action ? html`<button class="btn sm" data-act="${r.action.id}" data-params="${JSON.stringify(r.action.params ?? {})}">${r.action.label}</button>` : '')}</div>`).join('') : '<div class="muted">Nada que optimizar ahora mismo. 👌</div>')}
          </div></div>
          <div class="panel section"><h3>${raw(icon('bell'))} Alertas</h3><div class="list">
            ${raw(d.alerts.length ? d.alerts.slice(0, 15).map((a) => html`<div class="item sev-${sev(a)} ${a.ack ? 'acked' : ''}"><div class="grow"><div class="t">${a.title}</div><div class="s">${time(a.ts)} · ${a.category} ${a.detail ? `· ${a.detail}` : ''}</div></div></div>`).join('') : '<div class="muted">Sin alertas.</div>')}
          </div></div>
        </div>
        <div>
          ${raw(d.sessions.length ? html`<div class="panel section"><h3>${raw(icon('gamepad'))} Sesiones de juego</h3><div class="list">${raw(d.sessions.slice(0, 5).map((g) => html`<div class="item"><div class="grow"><div class="t">${g.app}</div><div class="s">${new Date(g.start).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${duration((g.end - g.start) / 1000)} · ${g.avgFps} FPS · 1% ${g.low1 ?? '–'} · CPU ${g.maxCpuTemp ?? '–'}° · GPU ${g.maxGpuTemp ?? '–'}°${g.energyWh ? ` · ${g.energyWh} Wh` : ''}</div></div></div>`).join(''))}</div></div>` : '')}
          <div class="panel section"><h3>${raw(icon('list'))} Procesos (CPU)</h3><div class="list">
            ${raw((s?.procs?.cpu ?? []).slice(0, 8).map((p) => html`<div class="item" style="padding:6px 10px"><div class="grow"><div class="t" style="font-size:13px">${p.name} <span class="dim">#${p.pid}</span></div><div class="s">${n(p.cpu, 1)} % CPU · ${bytes(p.mem)}</div></div>${raw(canKill ? `<button class="icon-btn" data-kill="${p.pid}" aria-label="Finalizar">${icon('x')}</button>` : '')}</div>`).join(''))}
          </div></div>
          <div class="panel section"><h3>${raw(icon('thermo'))} Sensores</h3>${raw(sensorTable(s))}</div>
        </div>
      </div>`;

    $('#re', view).onclick = load;
    $('#ackAll', view).onclick = async () => { await agent.post('/api/alerts/ack', { all: true }); store.alerts.forEach((a) => (a.ack = true)); store.emit('alerts'); load(); };
    view.onclick = async (e) => {
      const b = e.target.closest('[data-act]');
      if (b) {
        if (b.dataset.act === 'power.plans') { location.hash = '#/settings'; return; }
        try { const r = await agent.action(b.dataset.act, JSON.parse(b.dataset.params), { confirmUi: holdToConfirm }); if (!r.cancelled) toast('Hecho', { kind: 'ok' }); } catch (err) { toast('Error', { body: err.message, kind: 'err' }); }
      }
      const k = e.target.closest('[data-kill]');
      if (k) {
        try { const r = await agent.action('process.kill', { pid: Number(k.dataset.kill) }, { confirmUi: holdToConfirm }); if (!r.cancelled) { toast('Proceso finalizado', { kind: 'ok' }); setTimeout(load, 1500); } } catch (err) { toast('Error', { body: err.message, kind: 'err' }); }
      }
    };
  }
  load();
  return {};
}

function sensorTable(s) {
  if (!s) return '<div class="muted">Sin datos</div>';
  if (!s.sources.lhm) return '<div class="muted">Instala <b>LibreHardwareMonitor</b> (gratuito) y ejecútalo como administrador con el agente para ver temperaturas, voltajes y ventiladores de placa, CPU, GPU y discos.</div>';
  const groups = [['Temperaturas', s.temps, '°C', 1], ['Ventiladores', s.fans.map((f) => ({ ...f, value: f.rpm })), 'rpm', 0], ['Voltajes', s.voltages, 'V', 3]];
  return `<table class="sensor-table">${groups.map(([g, list, u, d]) => list.length ? html`<tr class="grp"><td colspan="2">${g}</td></tr>${raw(list.slice(0, 30).map((x) => html`<tr><td>${x.name} <span class="dim">${x.hw}</span></td><td>${n(x.value, d)} ${u}</td></tr>`).join(''))}` : '').join('')}</table>`;
}
