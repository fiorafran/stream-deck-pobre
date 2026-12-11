// Cifrado de secretos en reposo con Windows DPAPI (ámbito: usuario actual + entropía propia).
// El script de PowerShell es fijo; los datos viajan sólo por stdin (nunca por argumentos).
import { spawn } from 'node:child_process';

const SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$in=[Console]::In.ReadToEnd().Trim()',
  "$ent=[Text.Encoding]::UTF8.GetBytes($env:BREPO_DPAPI_ENT)",
  '$b=[Convert]::FromBase64String($in)',
  "if($env:BREPO_DPAPI_MODE -eq 'protect'){ $o=[Security.Cryptography.ProtectedData]::Protect($b,$ent,'CurrentUser') } else { $o=[Security.Cryptography.ProtectedData]::Unprotect($b,$ent,'CurrentUser') }",
  '[Console]::Out.Write([Convert]::ToBase64String($o))',
].join('; ');

// Entropía propia (no secreta). LEGACY_ENTROPY: la del nombre anterior del proyecto, sólo para leer secretos antiguos.
const ENTROPY = 'BrepoDeck.secrets.v1';
const LEGACY_ENTROPY = 'NexoDeck.secrets.v1';

function run(mode, buf, entropy = ENTROPY) {
  if (process.platform !== 'win32') {
    console.warn('[dpapi] Plataforma no Windows: secretos SIN cifrar (sólo desarrollo).');
    return Promise.resolve(buf);
  }
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      windowsHide: true, env: { ...process.env, BREPO_DPAPI_MODE: mode, BREPO_DPAPI_ENT: entropy },
    });
    let out = '', err = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.stderr.on('data', (d) => (err += d));
    ps.on('error', reject);
    ps.on('close', (code) => {
      if (code !== 0) return reject(new Error(`DPAPI ${mode} falló: ${err.trim().split('\n')[0]}`));
      resolve(Buffer.from(out.trim(), 'base64'));
    });
    ps.stdin.end(buf.toString('base64'));
  });
}

export const protect = (buf) => run('protect', buf);
export const unprotect = (buf) => run('unprotect', buf);
/** Descifra con la entropía actual y, si falla, con la anterior. legacy=true indica que hay que volver a cifrar. */
export async function unprotectAny(buf) {
  try { return { plain: await run('unprotect', buf), legacy: false }; } catch (e) {
    try { return { plain: await run('unprotect', buf, LEGACY_ENTROPY), legacy: true }; } catch { throw e; }
  }
}
