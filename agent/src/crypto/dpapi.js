// Cifrado de secretos en reposo con Windows DPAPI (ámbito: usuario actual + entropía propia).
// El script de PowerShell es fijo; los datos viajan sólo por stdin (nunca por argumentos).
import { spawn } from 'node:child_process';

const SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$in=[Console]::In.ReadToEnd().Trim()',
  "$ent=[Text.Encoding]::UTF8.GetBytes('NexoDeck.secrets.v1')",
  '$b=[Convert]::FromBase64String($in)',
  "if($env:NEXO_DPAPI_MODE -eq 'protect'){ $o=[Security.Cryptography.ProtectedData]::Protect($b,$ent,'CurrentUser') } else { $o=[Security.Cryptography.ProtectedData]::Unprotect($b,$ent,'CurrentUser') }",
  '[Console]::Out.Write([Convert]::ToBase64String($o))',
].join('; ');

function run(mode, buf) {
  if (process.platform !== 'win32') {
    console.warn('[dpapi] Plataforma no Windows: secretos SIN cifrar (sólo desarrollo).');
    return Promise.resolve(buf);
  }
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      windowsHide: true, env: { ...process.env, NEXO_DPAPI_MODE: mode },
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
