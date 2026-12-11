// Gráficos ligeros en canvas/SVG. DPR limitado a 2 para no castigar GPUs de móviles modestos.
import { esc } from './util.js';

const DPR = Math.min(2, window.devicePixelRatio || 1);
const cssVar = (name) => getComputedStyle(document.body).getPropertyValue(name).trim() || '#3de1ff';

function fit(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * DPR) || canvas.height !== Math.round(h * DPR)) {
    canvas.width = Math.round(w * DPR); canvas.height = Math.round(h * DPR);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** Sparkline con relleno degradado. values: number[] (null = hueco). */
export function sparkline(canvas, values, { color, min, max, fill = true, width = 1.6 } = {}) {
  const f = fit(canvas);
  if (!f) return;
  const { ctx, w, h } = f;
  const v = values.filter((x) => x !== null && x !== undefined);
  if (v.length < 2) return;
  const lo = min ?? Math.min(...v), hi = max ?? Math.max(...v);
  const span = hi - lo || 1;
  const c = color || cssVar('--accent');
  const step = w / (values.length - 1);
  const y = (val) => h - 2 - ((val - lo) / span) * (h - 4);
  ctx.beginPath();
  let started = false, lastX = 0;
  values.forEach((val, i) => {
    if (val === null || val === undefined) return;
    const x = i * step; lastX = x;
    started ? ctx.lineTo(x, y(val)) : (ctx.moveTo(x, y(val)), started = true);
  });
  ctx.strokeStyle = c; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
  if (fill) {
    ctx.lineTo(lastX, h); ctx.lineTo(values.findIndex((x) => x !== null && x !== undefined) * step, h); ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, `${c}55`); g.addColorStop(1, `${c}00`);
    ctx.fillStyle = g; ctx.fill();
  }
}

/** Anillo de 270° en SVG. */
export function gauge(value, { max = 100, label = '', unit = '%', size = 64, cls = '' } = {}) {
  const r = 26, C = 2 * Math.PI * r, arc = C * 0.75;
  const p = Math.max(0, Math.min(1, (value ?? 0) / max));
  const shown = value === null || value === undefined ? '–' : Math.round(value);
  return `<div class="gauge ${cls}" style="width:${size}px;height:${size}px"><svg viewBox="0 0 64 64">
    <circle class="track" cx="32" cy="32" r="${r}" fill="none" stroke-width="6" stroke-dasharray="${arc} ${C}" stroke-linecap="round"/>
    <circle class="val" cx="32" cy="32" r="${r}" fill="none" stroke-width="6" stroke-dasharray="${arc * p} ${C}" stroke-linecap="round"/>
  </svg><div class="lbl"><div>${shown}<small>${esc(unit)}</small>${label ? `<br><small>${esc(label)}</small>` : ''}</div></div></div>`;
}

export function setGauge(el, value, max = 100) {
  const c = el?.querySelector('.val');
  if (!c) return;
  const r = 26, C = 2 * Math.PI * r, arc = C * 0.75;
  const p = Math.max(0, Math.min(1, (value ?? 0) / max));
  c.setAttribute('stroke-dasharray', `${arc * p} ${C}`);
  const lbl = el.querySelector('.lbl > div');
  if (lbl?.firstChild) lbl.firstChild.textContent = value === null || value === undefined ? '–' : Math.round(value);
}

/** Gráfico de línea interactivo: arrastrar para ver valor y fecha (crosshair), redimensionable. */
export class LineChart {
  constructor(canvas, { format = (v) => v.toFixed(2), timeFormat, onHover } = {}) {
    this.c = canvas; this.points = []; this.format = format; this.onHover = onHover; this.hover = null;
    this.timeFormat = timeFormat ?? ((t) => new Date(t).toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }));
    const move = (e) => {
      const r = this.c.getBoundingClientRect();
      this.hover = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      this.draw();
    };
    this.c.addEventListener('pointerdown', (e) => { this.c.setPointerCapture(e.pointerId); move(e); });
    this.c.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') move(e); });
    const end = () => { this.hover = null; this.onHover?.(null); this.draw(); };
    this.c.addEventListener('pointerup', end);
    this.c.addEventListener('pointerleave', end);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(this.c);
  }

  set(points) { this.points = points ?? []; this.draw(); }

  draw() {
    const f = fit(this.c);
    if (!f || this.points.length < 2) return;
    const { ctx, w, h } = f;
    const pad = { l: 4, r: 54, t: 10, b: 18 };
    const xs = this.points.map((p) => p[0]), ys = this.points.map((p) => p[1]);
    const x0 = xs[0], x1 = xs[xs.length - 1];
    let lo = Math.min(...ys), hi = Math.max(...ys);
    const m = (hi - lo) * 0.08 || Math.abs(hi) * 0.01 || 1; lo -= m; hi += m;
    const X = (t) => pad.l + ((t - x0) / (x1 - x0 || 1)) * (w - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (h - pad.t - pad.b);
    const up = ys[ys.length - 1] >= ys[0];
    const color = up ? cssVar('--ok') : cssVar('--crit');

    // Rejilla y eje Y
    ctx.font = '10px system-ui'; ctx.fillStyle = '#56627f'; ctx.strokeStyle = 'rgba(120,160,255,.08)'; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const v = lo + ((hi - lo) * i) / 4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillText(this.format(v), w - pad.r + 6, y + 3);
    }
    // Línea base (primer valor)
    ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(200,210,255,.18)';
    ctx.beginPath(); ctx.moveTo(pad.l, Y(ys[0])); ctx.lineTo(w - pad.r, Y(ys[0])); ctx.stroke(); ctx.setLineDash([]);

    // Serie
    ctx.beginPath();
    this.points.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
    ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.lineTo(X(x1), h - pad.b); ctx.lineTo(X(x0), h - pad.b); ctx.closePath();
    const g = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
    g.addColorStop(0, `${color}40`); g.addColorStop(1, `${color}00`);
    ctx.fillStyle = g; ctx.fill();

    // Etiquetas de tiempo
    ctx.fillStyle = '#56627f';
    ctx.fillText(this.timeFormat(x0), pad.l, h - 4);
    const endLbl = this.timeFormat(x1);
    ctx.fillText(endLbl, w - pad.r - ctx.measureText(endLbl).width, h - 4);

    // Crosshair
    if (this.hover !== null) {
      const t = x0 + this.hover * (x1 - x0);
      let best = this.points[0];
      for (const p of this.points) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
      const px = X(best[0]), py = Y(best[1]);
      ctx.strokeStyle = 'rgba(230,238,255,.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, pad.t); ctx.lineTo(px, h - pad.b); ctx.moveTo(pad.l, py); ctx.lineTo(w - pad.r, py); ctx.stroke();
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#04060c'; ctx.lineWidth = 2; ctx.stroke();
      const label = `${this.format(best[1])} · ${this.timeFormat(best[0])}`;
      const tw = ctx.measureText(label).width + 12;
      const bx = Math.min(Math.max(px - tw / 2, pad.l), w - pad.r - tw);
      ctx.fillStyle = 'rgba(14,22,48,.95)'; ctx.fillRect(bx, pad.t, tw, 18);
      ctx.fillStyle = '#e6eeff'; ctx.fillText(label, bx + 6, pad.t + 13);
      this.onHover?.(best);
    }
  }

  destroy() { this.ro.disconnect(); }
}
