// Agenda: eventos locales (editables desde el móvil con scope calendar:write) + calendarios ICS de solo
// lectura (Google/Outlook/iCloud "dirección secreta"), cuyas URLs se guardan cifradas con DPAPI.
import crypto from 'node:crypto';
import { dataPath } from '../paths.js';
import { readJson, writeJson } from '../util/jsonstore.js';
import { getText } from './http.js';

const DAY = 86400e3;

function parseIcsDate(v, params = '') {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const allDay = !h || /VALUE=DATE(?!-)/.test(params);
  if (allDay) return { date: new Date(+y, +mo - 1, +d), allDay: true };
  // Con TZID se interpreta como hora local del PC (aproximación suficiente para una agenda personal).
  const date = z ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)) : new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return { date, allDay: false };
}

export function parseIcs(text, sourceName) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const events = []; let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (cur?.start) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...pp] = line.slice(0, i).split(';');
    const params = pp.join(';'); const val = line.slice(i + 1);
    const unesc = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
    switch (name) {
      case 'SUMMARY': cur.title = unesc(val).slice(0, 200); break;
      case 'LOCATION': cur.location = unesc(val).slice(0, 200); break;
      case 'UID': cur.uid = val; break;
      case 'DTSTART': { const d = parseIcsDate(val, params); if (d) { cur.start = d.date; cur.allDay = d.allDay; } break; }
      case 'DTEND': { const d = parseIcsDate(val, params); if (d) cur.end = d.date; break; }
      case 'RRULE': cur.rrule = Object.fromEntries(val.split(';').map((kv) => kv.split('='))); break;
      case 'EXDATE': for (const x of val.split(',')) { const d = parseIcsDate(x, params); if (d) cur.exdates.push(d.date.getTime()); } break;
      case 'STATUS': cur.cancelled = val === 'CANCELLED'; break;
      default:
    }
  }
  return events.filter((e) => !e.cancelled).map((e) => ({ ...e, source: sourceName }));
}

const BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Expande RRULE básicas (DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY semanal). */
export function expand(ev, from, to) {
  const dur = (ev.end ?? new Date(ev.start.getTime() + (ev.allDay ? DAY : 3600e3))) - ev.start;
  const mk = (start) => ({ id: `${ev.uid ?? ev.title}@${start.getTime()}`, title: ev.title ?? '(sin título)', location: ev.location ?? null, start: start.toISOString(), end: new Date(start.getTime() + dur).toISOString(), allDay: !!ev.allDay, source: ev.source, readOnly: true });
  if (!ev.rrule) return ev.start < to && ev.start.getTime() + dur > from ? [mk(ev.start)] : [];
  const r = ev.rrule; const interval = Math.max(1, Number(r.INTERVAL ?? 1));
  const until = r.UNTIL ? parseIcsDate(r.UNTIL)?.date ?? to : to;
  const max = r.COUNT ? Number(r.COUNT) : Infinity;
  const days = r.BYDAY ? r.BYDAY.split(',').map((d) => BYDAY[d.slice(-2)]).filter((d) => d !== undefined) : null;
  const out = []; let n = 0; const cur = new Date(ev.start);
  for (let guard = 0; guard < 3000 && cur <= until && cur < to && n < max; guard++) {
    const candidates = r.FREQ === 'WEEKLY' && days?.length
      ? days.map((d) => { const x = new Date(cur); x.setDate(cur.getDate() - cur.getDay() + d); return x; }).filter((x) => x >= ev.start).sort((a, b) => a - b)
      : [new Date(cur)];
    for (const c of candidates) {
      if (n >= max || c > until) break;
      n++;
      if (c.getTime() + dur > from && c < to && !ev.exdates.includes(c.getTime())) out.push(mk(c));
    }
    if (r.FREQ === 'DAILY') cur.setDate(cur.getDate() + interval);
    else if (r.FREQ === 'WEEKLY') cur.setDate(cur.getDate() + 7 * interval);
    else if (r.FREQ === 'MONTHLY') cur.setMonth(cur.getMonth() + interval);
    else if (r.FREQ === 'YEARLY') cur.setFullYear(cur.getFullYear() + interval);
    else break;
  }
  return out;
}

export class Calendar {
  #file = dataPath('agenda.json');
  #local = readJson(this.#file, { events: [] }).events;
  #ics = []; #icsAt = 0;
  #reminded = new Set();

  constructor({ secrets, alerts }) {
    this.secrets = secrets; this.alerts = alerts;
    setInterval(() => this.#remind(), 30e3).unref();
  }

  async #refreshIcs(force = false) {
    if (!force && Date.now() - this.#icsAt < 15 * 60e3) return;
    this.#icsAt = Date.now();
    const urls = this.secrets.get('icsUrls') ?? [];
    const all = [];
    for (const [i, u] of urls.entries()) {
      try { all.push(...parseIcs(await getText(u.url), u.name ?? `Calendario ${i + 1}`)); } catch (e) { console.warn(`[calendar] ${u.name ?? i}: ${e.message}`); }
    }
    this.#ics = all;
  }

  async events(fromMs, toMs) {
    await this.#refreshIcs();
    const from = new Date(fromMs), to = new Date(toMs);
    const local = this.#local.filter((e) => Date.parse(e.start) < toMs && Date.parse(e.end) > fromMs).map((e) => ({ ...e, source: 'local', readOnly: false }));
    const ics = this.#ics.flatMap((e) => expand(e, from, to));
    return [...local, ...ics].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 300);
  }

  upsert(ev) {
    const start = Date.parse(ev.start), end = Date.parse(ev.end ?? ev.start);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw Object.assign(new Error('Fechas inválidas'), { status: 400, expose: true });
    const rec = { id: ev.id ?? `loc_${crypto.randomBytes(6).toString('hex')}`, title: ev.title, start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: !!ev.allDay, location: ev.location ?? null, color: ev.color ?? null, remind: ev.remind ?? 10 };
    const i = this.#local.findIndex((e) => e.id === rec.id);
    if (i >= 0) this.#local[i] = rec; else { if (this.#local.length >= 2000) throw new Error('Agenda llena'); this.#local.push(rec); }
    writeJson(this.#file, { events: this.#local });
    return rec;
  }

  remove(id) {
    const n = this.#local.length;
    this.#local = this.#local.filter((e) => e.id !== id);
    writeJson(this.#file, { events: this.#local });
    return this.#local.length !== n;
  }

  async #remind() {
    const now = Date.now();
    for (const e of await this.events(now, now + 2 * 3600e3)) {
      if (e.allDay) continue;
      const mins = e.remind ?? 10;
      const key = `${e.id}`;
      if (!this.#reminded.has(key) && Date.parse(e.start) - now <= mins * 60e3 && Date.parse(e.start) > now) {
        this.#reminded.add(key);
        const t = new Date(e.start).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
        this.alerts.raise({ key: `cal.${key}`, severity: 'info', category: 'calendar', title: `${e.title} a las ${t}`, detail: e.location ?? `Empieza en ${Math.round((Date.parse(e.start) - now) / 60e3)} min` });
      }
    }
    if (this.#reminded.size > 1000) this.#reminded.clear();
  }
}
