// Catálogo de aplicaciones y juegos instalados: Menú Inicio, Steam, Epic Games.
// Los clientes sólo pueden lanzar por ID del catálogo; la ruta real nunca viaja desde el móvil.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

const run = (bin, args) => new Promise((res) => execFile(bin, args, { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? '' : out)));
const idOf = (s) => crypto.createHash('sha1').update(s).digest('base64url').slice(0, 12);

function walk(dir, depth = 0, out = []) {
  if (depth > 4 || !fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth + 1, out);
    else if (/\.(lnk|url)$/i.test(e.name)) out.push(p);
  }
  return out;
}

const NOISE = /uninstall|desinstal|readme|léame|help|ayuda|manual|documentation|license|licencia|release notes|website|sitio web|support|soporte|changelog|^debug|^safe mode/i;

/** Steam guarda la carátula en librarycache/<appid>/[<hash>/]library_600x900.jpg (o formatos antiguos). */
function findArt(cache, appid) {
  const flat = [path.join(cache, `${appid}_library_600x900.jpg`), path.join(cache, `${appid}_header.jpg`)];
  const dir = path.join(cache, appid);
  if (fs.existsSync(dir)) {
    const found = { lib: null, head: null };
    const scan = (d, depth) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 2) scan(p, depth + 1);
        else if (/^library_600x900(_2x)?\.jpg$/i.test(e.name)) found.lib ??= p;
        else if (/^(library_header|header)\.jpg$/i.test(e.name)) found.head ??= p;
      }
    };
    scan(dir, 0);
    if (found.lib || found.head) return found.lib ?? found.head;
  }
  return flat.find((p) => fs.existsSync(p)) ?? null;
}

async function steamApps() {
  const reg = await run('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
  const steamPath = /SteamPath\s+REG_SZ\s+(.+)/.exec(reg)?.[1]?.trim().replace(/\//g, '\\');
  if (!steamPath || !fs.existsSync(steamPath)) return [];
  const vdf = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
  const libs = new Map([[path.resolve(steamPath, 'steamapps').toLowerCase(), path.resolve(steamPath, 'steamapps')]]);
  if (fs.existsSync(vdf)) {
    for (const m of fs.readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) { const p = path.resolve(m[1].replace(/\\\\/g, '\\'), 'steamapps'); libs.set(p.toLowerCase(), p); }
  }
  const out = [];
  const seen = new Set();
  for (const lib of libs.values()) {
    if (!fs.existsSync(lib)) continue;
    for (const f of fs.readdirSync(lib).filter((n) => /^appmanifest_\d+\.acf$/.test(n))) {
      const txt = fs.readFileSync(path.join(lib, f), 'utf8');
      const appid = /"appid"\s+"(\d+)"/.exec(txt)?.[1];
      const name = /"name"\s+"([^"]+)"/.exec(txt)?.[1];
      if (!appid || !name || seen.has(appid) || /steamworks|redistributable|proton|steam linux runtime/i.test(name)) continue;
      seen.add(appid);
      const cache = path.join(steamPath, 'appcache', 'librarycache');
      const art = findArt(cache, appid);
      out.push({ id: `steam-${appid}`, name, source: 'steam', kind: 'game', uri: `steam://rungameid/${appid}`, art: art ?? null });
    }
  }
  return out;
}

function epicApps() {
  const dir = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.item'))) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!j.DisplayName || !j.AppName || j.bIsApplication === false) continue;
      if (!/^[\w.-]+$/.test(j.AppName) || !/^[\w.-]*$/.test(j.CatalogNamespace ?? '') || !/^[\w.-]*$/.test(j.CatalogItemId ?? '')) continue;
      const exe = j.InstallLocation && j.LaunchExecutable ? path.join(j.InstallLocation, j.LaunchExecutable) : null;
      out.push({ id: `epic-${idOf(j.AppName)}`, name: j.DisplayName, source: 'epic', kind: 'game', uri: `com.epicgames.launcher://apps/${j.CatalogNamespace}%3A${j.CatalogItemId}%3A${j.AppName}?action=launch&silent=true`, iconPath: exe && fs.existsSync(exe) ? exe : null });
    } catch { /* manifiesto dañado */ }
  }
  return out;
}

function startMenuApps() {
  const roots = [
    path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const seen = new Set(); const out = [];
  for (const r of roots) {
    for (const p of walk(r)) {
      const name = path.basename(p).replace(/\.(lnk|url)$/i, '');
      if (NOISE.test(name) || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const isGameFolder = /games|juegos|steam|epic|ubisoft|ea app|battle\.net|riot|gog/i.test(path.dirname(p));
      out.push({ id: `sm-${idOf(p)}`, name, source: 'start', kind: isGameFolder ? 'game' : 'app', path: p, iconPath: p });
    }
  }
  return out;
}

export class AppCatalog {
  items = []; scannedAt = 0;
  #icons = new Map();
  constructor({ actuator }) { this.actuator = actuator; }

  async scan() {
    const [steam, epic, sm] = await Promise.all([steamApps(), Promise.resolve(epicApps()), Promise.resolve(startMenuApps())]);
    const key = (n) => n.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
    const games = new Set([...steam, ...epic].map((g) => key(g.name)));
    // Evita duplicar juegos de Steam/Epic que también tienen acceso directo en el Menú Inicio.
    this.items = [...steam, ...epic, ...sm.filter((a) => !games.has(key(a.name)))].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    this.scannedAt = Date.now();
    return this.items.length;
  }

  get(id) { return this.items.find((a) => a.id === id); }

  publicList() {
    return this.items.map(({ id, name, source, kind, art, iconPath }) => ({ id, name, source, kind, hasArt: !!art, hasIcon: !!(art || iconPath) }));
  }

  /** Lanza por ID. URIs vía explorer.exe (sin shell); accesos directos vía explorer.exe con ruta del catálogo. */
  async launch(id) {
    const a = this.get(id);
    if (!a) throw new Error('Aplicación no encontrada en el catálogo');
    const target = a.uri ?? a.path;
    await new Promise((res, rej) => execFile('explorer.exe', [target], { windowsHide: true }, (e) => (e && e.code !== 1 ? rej(e) : res())));
    return a.name;
  }

  async image(id) {
    const a = this.get(id);
    if (!a) return null;
    if (a.art) return { type: 'image/jpeg', data: fs.readFileSync(a.art) };
    if (!a.iconPath) return null;
    if (!this.#icons.has(id)) {
      try { this.#icons.set(id, Buffer.from(await this.actuator.call('icon', { path: a.iconPath }), 'base64')); } catch { this.#icons.set(id, null); }
    }
    const data = this.#icons.get(id);
    return data ? { type: 'image/png', data } : null;
  }

  /** Búsqueda difusa por nombre (para el asistente). */
  find(query) {
    const q = query.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (!q) return null;
    const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const scored = this.items.map((a) => {
      const n = norm(a.name);
      const score = n === q ? 100 : n.startsWith(q) ? 80 : n.includes(q) ? 60 : q.split(/\s+/).every((w) => n.includes(w)) ? 40 : 0;
      return { a, score: score - n.length / 100 };
    }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score);
    return scored[0]?.a ?? null;
  }
}
