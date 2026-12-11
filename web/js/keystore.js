// Guarda el par de claves ECDSA del dispositivo en IndexedDB. La clave privada es NO EXTRAÍBLE:
// ni este código ni un atacante con acceso a la página puede exportarla; sólo usarla para firmar.
const DB = 'brepodeck', STORE = 'keys';
const LEGACY_DB = 'nexodeck'; // nombre anterior del proyecto

function open(name = DB) {
  return new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

// Copia las claves de la base anterior (los CryptoKey no extraíbles se clonan sin exportarse) y la borra.
// Sólo se borra si la copia terminó bien; si falla, se reintenta en la próxima carga.
let migration;
function migrate() {
  return (migration ??= (async () => {
    try {
      const dbs = await indexedDB.databases?.();
      if (!dbs?.some((d) => d.name === LEGACY_DB)) return;
      const old = await open(LEGACY_DB);
      const entries = await new Promise((res, rej) => {
        const out = [], t = old.transaction(STORE), c = t.objectStore(STORE).openCursor();
        c.onsuccess = () => { const cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } };
        t.oncomplete = () => res(out); t.onerror = () => rej(t.error);
      });
      old.close();
      const db = await open();
      await new Promise((res, rej) => {
        const t = db.transaction(STORE, 'readwrite'), s = t.objectStore(STORE);
        for (const [k, v] of entries) {
          const r = s.add(v, k); // no pisa una clave nueva si ya existe
          r.onerror = (e) => { e.preventDefault(); e.stopPropagation(); };
        }
        t.oncomplete = res; t.onerror = () => rej(t.error);
      });
      db.close();
      indexedDB.deleteDatabase(LEGACY_DB);
    } catch (e) { console.warn('[keystore] migración', e); }
  })());
}

async function tx(mode, fn) {
  await migrate();
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req?.result); };
    t.onerror = () => { db.close(); rej(t.error); };
  });
}

export const keystore = {
  get: (k) => tx('readonly', (s) => s.get(k)),
  set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
  del: (k) => tx('readwrite', (s) => s.delete(k)),
};

export async function generateDeviceKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  await keystore.set('device', pair);
  return pair;
}

export async function signText(text) {
  const pair = await keystore.get('device');
  if (!pair) throw new Error('Este dispositivo no tiene clave: vuelve a emparejar');
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(text));
  return b64url(sig);
}

export function b64url(buf) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
