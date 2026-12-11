import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AGENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_ROOT = path.resolve(AGENT_ROOT, '..', 'web');
export const SCRIPTS_DIR = path.join(AGENT_ROOT, 'scripts');
export const TOOLS_DIR = path.join(AGENT_ROOT, 'tools');

export const DATA_DIR = process.env.NEXO_DATA
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'NexoDeck');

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
