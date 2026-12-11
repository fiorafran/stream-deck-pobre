// PKI local: CA ECDSA P-256 con Name Constraints + certificado de servidor con SAN de IP privadas.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { seq, set, int, oid, utf8, bool, octet, bitstr, ctx, time } from './asn1.js';
import { dataPath } from '../paths.js';
import { readJson, writeJson } from '../util/jsonstore.js';

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', o: '2.5.4.10',
  basic: '2.5.29.19', ku: '2.5.29.15', eku: '2.5.29.37', san: '2.5.29.17',
  ski: '2.5.29.14', aki: '2.5.29.35', nc: '2.5.29.30', serverAuth: '1.3.6.1.5.5.7.3.1',
};
const DAY = 86400e3;
const PERMITTED_V4 = [
  ['127.0.0.0', '255.0.0.0'], ['10.0.0.0', '255.0.0.0'], ['172.16.0.0', '255.240.0.0'],
  ['192.168.0.0', '255.255.0.0'], ['169.254.0.0', '255.255.0.0'],
];

const ipBytes = (ip) => Buffer.from(ip.split('.').map(Number));
const dname = (cn) => seq(set(seq(oid(OID.o), utf8('BrepoDeck'))), set(seq(oid(OID.cn), utf8(cn))));
const ext = (id, critical, value) => (critical ? seq(oid(id), bool(true), octet(value)) : seq(oid(id), octet(value)));
// P-256 SPKI sin comprimir: los últimos 65 bytes son la clave pública (04||X||Y).
const keyId = (spki) => crypto.createHash('sha1').update(spki.subarray(spki.length - 65)).digest();

function serial() {
  const b = crypto.randomBytes(16);
  b[0] = (b[0] & 0x7f) | 0x10;
  return b;
}

function signCert(tbs, caKey) {
  const sig = crypto.sign('sha256', tbs, { key: caKey, dsaEncoding: 'der' });
  return seq(tbs, seq(oid(OID.ecdsaSha256)), bitstr(sig));
}

export const toPem = (der, label = 'CERTIFICATE') =>
  `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

export function createCA() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const cn = `BrepoDeck Local CA ${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const subject = dname(cn);
  const nb = new Date(Date.now() - DAY);
  const na = new Date(nb.getTime() + 3650 * DAY);
  const permitted = [
    ...PERMITTED_V4.map(([a, m]) => seq(ctx(7, false, Buffer.concat([ipBytes(a), ipBytes(m)])))),
    seq(ctx(2, false, Buffer.from('localhost'))),
  ];
  const tbs = seq(
    ctx(0, true, int(2)), int(serial()), seq(oid(OID.ecdsaSha256)), subject,
    seq(time(nb), time(na)), subject, spki,
    ctx(3, true, seq(
      ext(OID.basic, true, seq(bool(true), int(0))),
      ext(OID.ku, true, bitstr(Buffer.from([0x06]), 1)), // keyCertSign | cRLSign
      ext(OID.ski, false, octet(keyId(spki))),
      ext(OID.nc, true, seq(ctx(0, true, ...permitted))),
    )),
  );
  const der = signCert(tbs, privateKey);
  return { cn, certDer: der, keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }), keyIdBuf: keyId(spki) };
}

export function createLeaf(ca, { ips, dns }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const nb = new Date(Date.now() - DAY);
  const na = new Date(nb.getTime() + 365 * DAY);
  const tbs = seq(
    ctx(0, true, int(2)), int(serial()), seq(oid(OID.ecdsaSha256)), dname(ca.cn),
    seq(time(nb), time(na)), dname('localhost'), spki,
    ctx(3, true, seq(
      ext(OID.basic, true, seq()),
      ext(OID.ku, true, bitstr(Buffer.from([0x80]), 7)), // digitalSignature
      ext(OID.eku, false, seq(oid(OID.serverAuth))),
      ext(OID.san, false, seq(
        ...dns.map((d) => ctx(2, false, Buffer.from(d))),
        ...ips.map((ip) => ctx(7, false, ipBytes(ip))),
      )),
      ext(OID.ski, false, octet(keyId(spki))),
      ext(OID.aki, false, seq(ctx(0, false, ca.keyIdBuf))),
    )),
  );
  return { certDer: signCert(tbs, crypto.createPrivateKey(ca.keyPem)), keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }), notAfter: na.toISOString() };
}

export const fingerprint = (der) =>
  crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g).join(':');

/**
 * Garantiza CA + certificado de servidor válidos para las IPs actuales.
 * Secretos (claves privadas) en el almacén DPAPI; certificados públicos en disco.
 */
export async function ensurePki(secrets, ips) {
  const metaFile = dataPath('pki.json');
  const meta = readJson(metaFile, {});
  let caPem = fs.existsSync(dataPath('ca.crt')) ? fs.readFileSync(dataPath('ca.crt'), 'utf8') : null;

  if (!caPem || !secrets.get('caKey') || !meta.caCN) {
    const ca = createCA();
    caPem = toPem(ca.certDer);
    fs.writeFileSync(dataPath('ca.crt'), caPem);
    fs.writeFileSync(dataPath('ca.der.crt'), ca.certDer);
    await secrets.set('caKey', ca.keyPem);
    meta.caCN = ca.cn;
    meta.caKeyId = ca.keyIdBuf.toString('hex');
    meta.leafHosts = null;
    console.log('[pki] Nueva CA local creada. Instálala en el móvil (ver docs/INSTALACION.md).');
  }

  const caDer = new crypto.X509Certificate(caPem).raw;
  const hostsKey = [...ips].sort().join(',');
  const leafExists = fs.existsSync(dataPath('server.crt')) && secrets.get('leafKey');
  const expiring = !meta.leafNotAfter || Date.parse(meta.leafNotAfter) - Date.now() < 30 * DAY;

  if (!leafExists || expiring || meta.leafHosts !== hostsKey) {
    const ca = { cn: meta.caCN, keyPem: secrets.get('caKey'), keyIdBuf: Buffer.from(meta.caKeyId, 'hex') };
    const leaf = createLeaf(ca, { ips: ['127.0.0.1', ...ips], dns: ['localhost'] });
    fs.writeFileSync(dataPath('server.crt'), toPem(leaf.certDer));
    await secrets.set('leafKey', leaf.keyPem);
    meta.leafHosts = hostsKey;
    meta.leafNotAfter = leaf.notAfter;
    console.log(`[pki] Certificado de servidor emitido para: localhost, 127.0.0.1${ips.length ? ', ' + ips.join(', ') : ''}`);
  }
  writeJson(metaFile, meta);

  const leafPem = fs.readFileSync(dataPath('server.crt'), 'utf8');
  return {
    key: secrets.get('leafKey'),
    cert: leafPem + caPem,
    caPem,
    caDer,
    caFingerprint: fingerprint(caDer),
  };
}
