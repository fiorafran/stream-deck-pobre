import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AGENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_ROOT = path.resolve(AGENT_ROOT, '..', 'web');
export const SCRIPTS_DIR = path.join(AGENT_ROOT, 'scripts');
export const TOOLS_DIR = path.join(AGENT_ROOT, 'tools');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

/** Carpeta de datos. Si sólo existe la del nombre anterior (NexoDeck) se renombra; si no se puede (archivos abiertos), se sigue usando. */
function resolveDataDir() {
  if (process.env.BREPO_DATA) return process.env.BREPO_DATA;
  const dir = path.join(LOCAL, 'BrepoDeck'), legacy = path.join(LOCAL, 'NexoDeck');
  if (!fs.existsSync(dir) && fs.existsSync(legacy)) {
    try { fs.renameSync(legacy, dir); console.log(`[datos] Carpeta migrada: ${legacy} → ${dir}`); } catch (e) {
      console.warn(`[datos] No se pudo renombrar ${legacy} (${e.code}); se usa tal cual. Cierra lo que la tenga abierta y reinicia.`);
      return legacy;
    }
  }
  return dir;
}
export const DATA_DIR = resolveDataDir();

export const dataPath = (...p) => path.join(DATA_DIR, ...p);

/** Crea la carpeta de datos y la restringe al usuario actual + SYSTEM (sin herencia). */
export function ensureDataDir() {
  const fresh = !fs.existsSync(DATA_DIR);
  fs.mkdirSync(dataPath('logs'), { recursive: true });
  fs.mkdirSync(dataPath('cache'), { recursive: true });
  if (fresh && process.platform === 'win32' && process.env.USERNAME) {
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
    execFile('icacls.exe', [DATA_DIR, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'],
      { windowsHide: true }, () => {});
  }
}
