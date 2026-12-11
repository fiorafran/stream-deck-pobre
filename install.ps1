<#
  BrepoDeck — instalador para Windows 10/11.
  Uso:  doble clic en instalar.cmd   (o)   powershell -ExecutionPolicy Bypass -File install.ps1
        -Yes        acepta todas las opciones sin preguntar
        -NoStart    no arranca el agente al terminar
        -Uninstall  quita tareas programadas y reglas de firewall (no borra tus datos)
  Nada se expone a Internet: las reglas de firewall sólo admiten la subred local en redes privadas.
#>
param([switch]$Yes, [switch]$NoStart, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$Root  = Split-Path -Parent $MyInvocation.MyCommand.Path
$Agent = Join-Path $Root 'agent'
$Data  = Join-Path $env:LOCALAPPDATA 'BrepoDeck'

function Say($t, $c = 'Cyan') { Write-Host $t -ForegroundColor $c }
function Ok($t)   { Write-Host "  OK  $t" -ForegroundColor Green }
function Warn($t) { Write-Host "  !!  $t" -ForegroundColor Yellow }
function Ask($q, $def = $true) {
  if ($Yes) { return $true }
  $h = if ($def) { '[S/n]' } else { '[s/N]' }
  $a = Read-Host "  ? $q $h"
  if ([string]::IsNullOrWhiteSpace($a)) { return $def }
  return $a -match '^(s|si|sí|y|yes)$'
}
function Invoke-Elevated([string]$script) {
  # Ejecuta un bloque como administrador (un único aviso UAC) y espera a que termine.
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
  $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc
  return $p.ExitCode
}
function Get-Ports {
  $port = 8443; $boot = 8080
  $cfg = Join-Path $Data 'config.json'
  if (Test-Path $cfg) {
    try { $j = Get-Content $cfg -Raw | ConvertFrom-Json; if ($j.port) { $port = [int]$j.port }; if ($j.bootstrapPort) { $boot = [int]$j.bootstrapPort } } catch { }
  }
  return @($port, $boot)
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

Write-Host ''
Say '  ███ BrepoDeck — instalación ███' 'Magenta'
Write-Host ''

# ───────── Desinstalar ─────────
if ($Uninstall) {
  Say 'Quitando tareas programadas y reglas de firewall…'
  $code = Invoke-Elevated @'
Get-ScheduledTask -TaskPath '\BrepoDeck\' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
Get-NetFirewallRule -DisplayName 'BrepoDeck*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
# Nombre anterior del proyecto
Get-ScheduledTask -TaskPath '\NexoDeck\' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
Get-NetFirewallRule -DisplayName 'NexoDeck*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
'@
  if ($code -eq 0) { Ok 'Hecho.' } else { Warn "El proceso elevado terminó con código $code." }
  Write-Host "  Tus datos (claves, dispositivos, auditoría) siguen en $Data. Bórralos a mano si quieres empezar de cero."
  return
}

# ───────── 1. Node.js ─────────
Say '1/5  Node.js'
$node = Get-Command node -ErrorAction SilentlyContinue
$major = 0
if ($node) { $major = [int]((& node -v) -replace '^v(\d+).*', '$1') }
if ($major -lt 20) {
  if ($node) { Warn "Tienes Node $(& node -v); hace falta 20 o superior." } else { Warn 'Node.js no está instalado.' }
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw 'No hay winget. Instala Node.js LTS desde https://nodejs.org y vuelve a ejecutar este instalador.' }
  if (-not (Ask 'Instalar Node.js LTS con winget?')) { throw 'Node.js 20+ es obligatorio.' }
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  Refresh-Path
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node se instaló pero no aparece en el PATH. Cierra esta ventana y vuelve a ejecutar el instalador.' }
}
Ok "Node $(& node -v)"

# ───────── 2. Dependencias ─────────
Say '2/5  Dependencias del agente'
Push-Location $Agent
try {
  # --ignore-scripts: no se ejecuta código de terceros durante la instalación.
  & npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
  if ($LASTEXITCODE -ne 0) { throw 'npm ci falló.' }
} finally { Pop-Location }
Ok 'Instaladas'

# ───────── 3. Cortafuegos ─────────
Say '3/5  Cortafuegos (para conectar por Wi-Fi/LAN; por USB no hace falta)'
$ports = Get-Ports
$profiles = Get-NetConnectionProfile -ErrorAction SilentlyContinue
if ($profiles | Where-Object NetworkCategory -eq 'Public') {
  Warn 'Tu red está marcada como Pública. Las reglas sólo funcionan en redes Privadas:'
  Warn 'Configuración > Red e Internet > (tu red) > Tipo de perfil de red: Privada.'
}
if (Ask "Permitir los puertos $($ports[0]) y $($ports[1]) sólo desde tu red local (perfil Privado)?") {
  $code = Invoke-Elevated @"
Get-NetFirewallRule -DisplayName 'BrepoDeck (HTTPS)','BrepoDeck (CA bootstrap)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'BrepoDeck (HTTPS)' -Direction Inbound -Protocol TCP -LocalPort $($ports[0]) -Profile Private -RemoteAddress LocalSubnet -Action Allow | Out-Null
New-NetFirewallRule -DisplayName 'BrepoDeck (CA bootstrap)' -Direction Inbound -Protocol TCP -LocalPort $($ports[1]) -Profile Private -RemoteAddress LocalSubnet -Action Allow | Out-Null
"@
  if ($code -eq 0) { Ok 'Reglas creadas' } else { Warn 'No se pudieron crear (¿cancelaste el aviso de administrador?). Puedes repetirlo luego con: node src\cli.js firewall' }
} else { Write-Host '  Omitido.' }

# ───────── 4. Sensores (LibreHardwareMonitor) ─────────
Say '4/5  Sensores y FPS: temperaturas, voltajes, ventiladores, potencia y FPS de los juegos'
if (Ask 'Instalar y configurar LibreHardwareMonitor? (instala un driver de lectura de sensores)' $false) {
  $lhmPkg = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
  $have = (Get-ChildItem $lhmPkg -Filter 'LibreHardwareMonitor*' -Directory -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\LibreHardwareMonitor")
  if (-not $have) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      winget install --id LibreHardwareMonitor.LibreHardwareMonitor -e --accept-source-agreements --accept-package-agreements
    } else { Warn 'Sin winget: descárgalo de https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases' }
  }
  Push-Location $Agent
  try { & node src/cli.js lhm-setup } catch { Warn $_.Exception.Message } finally { Pop-Location }
} else { Write-Host '  Omitido (puedes hacerlo más tarde: node src\cli.js lhm-setup).' }
if (Ask 'Activar el contador de FPS de los juegos? (añade tu usuario al grupo «Usuarios del registro de rendimiento»; no instala nada)') {
  Push-Location $Agent
  try { & node src/cli.js fps-setup } catch { Warn $_.Exception.Message } finally { Pop-Location }
} else { Write-Host '  Omitido (puedes hacerlo más tarde: node src\cli.js fps-setup).' }

# ───────── 5. Arranque automático ─────────
Say '5/5  Arranque automático'
if (Ask 'Arrancar BrepoDeck al iniciar sesión? (ventana minimizada, sin privilegios de administrador)') {
  $nodeExe = (Get-Command node).Source
  $cli = Join-Path $Agent 'src\cli.js'
  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c start `"BrepoDeck`" /min `"$nodeExe`" `"$cli`" start" -WorkingDirectory $Agent
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $trigger.Delay = 'PT20S'
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0
  try {
    Register-ScheduledTask -TaskPath '\BrepoDeck\' -TaskName 'Agente' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Ok 'Tarea \BrepoDeck\Agente creada'
  } catch { Warn "No se pudo crear la tarea: $($_.Exception.Message)" }
} else { Write-Host '  Omitido.' }

Write-Host ''
Say 'Listo. Ahora, en el móvil:' 'Green'
Write-Host '  1. Conéctalo a la misma Wi-Fi (o por USB, ver docs\INSTALACION.md).'
Write-Host '  2. Abre en Chrome la dirección http://<IP-del-PC>:8080 que muestra la consola e instala la CA.'
Write-Host '  3. Escanea el QR o escribe el PIN de 6 dígitos (válido 3 minutos).'
Write-Host '  4. Menú de Chrome > "Añadir a pantalla de inicio" para usarlo a pantalla completa.'
Write-Host ''
if (-not $NoStart) {
  Say 'Arrancando el agente con el emparejamiento abierto (Q para salir)…'
  Push-Location $Agent
  try { & node src/cli.js start --pair } finally { Pop-Location }
}
