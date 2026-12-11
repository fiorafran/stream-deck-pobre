// Almacén de secretos: un único blob JSON cifrado con DPAPI (secrets.bin).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { protect, unprotectAny } from './dpapi.js';
import { dataPath } from '../paths.js';

export class SecretStore {
  #data = {};
  #file = dataPath('secrets.bin');

  async load() {
    if (!fs.existsSync(this.#file)) { this.#data = {}; return this; }
    const { plain, legacy } = await unprotectAny(fs.readFileSync(this.#file));
    this.#data = JSON.parse(plain.toString('utf8'));
    if (legacy) await this.#save(); // migración: se vuelve a cifrar con la entropía actual
    return this;
  }

  get(k) { return this.#data[k]; }

  async set(k, v) {
    if (v === undefined) delete this.#data[k]; else this.#data[k] = v;
    await this.#save();
  }

  async #save() {
    const blob = await protect(Buffer.from(JSON.stringify(this.#data), 'utf8'));
    const tmp = `${this.#file}.tmp`;
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, this.#file);
  }

  /** Devuelve (creando si falta) una clave aleatoria de 32 bytes en base64. */
  async ensureKey(name) {
    if (!this.#data[name]) await this.set(name, crypto.randomBytes(32).toString('base64'));
    return Buffer.from(this.#data[name], 'base64');
  }
}
