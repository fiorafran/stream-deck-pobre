# BrepoDeck — configura LibreHardwareMonitor (se ejecuta UNA vez, elevado, lanzado por `node src/cli.js lhm-setup`).
# 1) Cierra LHM si está abierto  2) aplica la configuración segura  3) tarea programada al iniciar sesión (elevada, sin UAC)  4) lo arranca.
# LHM sólo acepta IPs de interfaces de red (si no, escucha en todas): una regla de firewall bloquea el puerto desde la red
# (el tráfico de loopback no pasa por el firewall). Autenticación Basic con un token aleatorio: LHM re-hashea el valor
# guardado al cargarlo, así que la contraseña efectiva es siempre el valor actual del .config (lo lee el agente).
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$User,
  [Parameter(Mandatory)][string]$Token,
  [int]$Port = 8085,
  [string]$Log
)
$ErrorActionPreference = 'Stop'
function Out-Log($m) { if ($Log) { Add-Content -LiteralPath $Log -Value $m -Encoding UTF8 } }
try {
  if (-not (Test-Path -LiteralPath $Exe)) { throw "No existe $Exe" }
  $taskName = 'LibreHardwareMonitor'; $taskPath = '\BrepoDeck\'

  # 1) Cerrar instancias (la tarea o el proceso) para que no sobrescriban la configuración al salir.
  Stop-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue
  Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force
  # Restos del nombre anterior del proyecto (NexoDeck): tarea y regla de firewall.
  Get-ScheduledTask -TaskPath '\NexoDeck\' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
  Get-NetFirewallRule -DisplayName 'NexoDeck*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Start-Sleep -Milliseconds 800

  # 2) Configuración (LibreHardwareMonitor.config junto al ejecutable).
  $cfgPath = [IO.Path]::ChangeExtension($Exe, '.config')
  $xml = New-Object System.Xml.XmlDocument
  if (Test-Path -LiteralPath $cfgPath) { $xml.Load($cfgPath) } else { $xml.LoadXml('<?xml version="1.0" encoding="utf-8"?><configuration><appSettings /></configuration>') }
  $app = $xml.SelectSingleNode('/configuration/appSettings')
  if (-not $app) { $app = $xml.DocumentElement.AppendChild($xml.CreateElement('appSettings')) }
  $settings = [ordered]@{
    startMinMenuItem = 'true'; minTrayMenuItem = 'true'; minCloseMenuItem = 'true'
    runWebServerMenuItem = 'true'; listenerIp = '127.0.0.1'; listenerPort = "$Port"
    authenticationEnabled = 'true'; authenticationUserName = 'brepodeck'; authenticationPassword = $Token
  }
  foreach ($k in $settings.Keys) {
    $n = $app.SelectSingleNode("add[@key='$k']")
    if (-not $n) { $n = $app.AppendChild($xml.CreateElement('add')); $n.SetAttribute('key', $k) }
    $n.SetAttribute('value', $settings[$k])
  }
  $xml.Save($cfgPath)
  Out-Log "config: $cfgPath"

  # 2b) Firewall: bloquear el puerto de LHM desde cualquier red (prevalece sobre reglas de permitir).
  Get-NetFirewallRule -DisplayName 'BrepoDeck: bloquear LHM desde la red' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'BrepoDeck: bloquear LHM desde la red' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Block -Profile Any | Out-Null
  Out-Log "firewall: bloqueo TCP $Port entrante"

  # 3) Tarea programada: al iniciar sesión de ESTE usuario, con privilegios elevados (sin aviso UAC en cada arranque).
  $action = New-ScheduledTaskAction -Execute $Exe -WorkingDirectory (Split-Path -LiteralPath $Exe)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
  $trigger.Delay = 'PT15S'
  $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Highest
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 7
  Register-ScheduledTask -TaskPath $taskPath -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $set -Description 'Sensores para BrepoDeck (servidor web con autenticación, bloqueado desde la red por firewall).' -Force | Out-Null
  Out-Log "task: $taskPath$taskName"

  # 4) Arrancar ya.
  Start-ScheduledTask -TaskPath $taskPath -TaskName $taskName
  Out-Log 'OK'
} catch {
  Out-Log "ERROR: $($_.Exception.Message)"
  exit 1
}
