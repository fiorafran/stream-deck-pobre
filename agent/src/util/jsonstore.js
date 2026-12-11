import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`[store] ${path.basename(file)} ilegible: ${e.message}`);
    return typeof fallback === 'function' ? fallback() : structuredClone(fallback);
  }
}

/** Escritura atómica: archivo temporal + rename (evita JSON a medias si se corta la luz). */
export function writeJson(file, data) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
