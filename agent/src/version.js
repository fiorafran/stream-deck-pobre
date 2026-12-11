// Versión única del agente: la de package.json (semver). Súbela ahí al publicar cambios.
import fs from 'node:fs';
export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
