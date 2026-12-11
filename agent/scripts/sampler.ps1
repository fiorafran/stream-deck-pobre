# BrepoDeck sampler — proceso de SOLO LECTURA. Emite una línea JSON por ciclo en stdout.
# Fuentes: contadores de rendimiento de Windows (.NET), LibreHardwareMonitor/OpenHardwareMonitor (WMI),
# Get-Process, DriveInfo, Get-NetTCPConnection. Acepta por stdin: "interval <ms>" | "exit".
param([int]$IntervalMs = 1000)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Read-Cat([string]$name) {
  try { return ([System.Diagnostics.PerformanceCounterCategory]::new($name)).ReadCategory() } catch { return $null }
}
function Get-Rates($old, $new, [string]$counter) {
  $res = @{}
  if ($null -eq $old -or $null -eq $new) { return $res }
  $o = $old[$counter]; $c = $new[$counter]
  if ($null -eq $o -or $null -eq $c) { return $res }
  foreach ($k in $c.Keys) {
    if ($o.Contains($k)) { try { $res[$k] = [System.Diagnostics.CounterSample]::Calculate($o[$k].Sample, $c[$k].Sample) } catch {} }
  }
  return $res
}
function NxR($v, [int]$d = 1) { if ($null -eq $v) { return $null }; return [math]::Round([double]$v, $d) }
function Emit($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6)); [Console]::Out.Flush() }

# ───── información estática ─────
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$board = Get-CimInstance Win32_BaseBoard
$vram = @{}
Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.'HardwareInformation.qwMemorySize') { $vram[[string]$p.DriverDesc] = [int64]$p.'HardwareInformation.qwMemorySize' }
}
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{ name = $_.Name; driver = $_.DriverVersion; vram = $vram[[string]$_.Name] }
})
$nLogical = [int]$cpu.NumberOfLogicalProcessors
Emit @{
  type = 'static'
  cpu = @{ name = ($cpu.Name -replace '\s+', ' ').Trim(); cores = $cpu.NumberOfCores; threads = $nLogical; baseMhz = $cpu.MaxClockSpeed }
  gpus = $gpus
  os = @{ name = $os.Caption; version = $os.Version; build = $os.BuildNumber }
  machine = @{ maker = $cs.Manufacturer; model = $cs.Model; board = $board.Product; host = $env:COMPUTERNAME }
}

# ───── LibreHardwareMonitor ─────
$lhmNs = $null; $lhmHw = @(); $lhmRetry = 0
function Find-Lhm {
  foreach ($ns in 'root/LibreHardwareMonitor', 'root/OpenHardwareMonitor') {
    $h = Get-CimInstance -Namespace $ns -ClassName Hardware
    if ($h) {
      $script:lhmHw = @($h | ForEach-Object { @{ id = $_.Identifier; name = $_.Name; type = [string]$_.HardwareType; parent = $_.Parent } })
      return $ns
    }
  }
  return $null
}

$cats = @('Processor Information', 'PhysicalDisk', 'Network Interface', 'GPU Engine', 'GPU Adapter Memory')
$prev = @{}; foreach ($c in $cats) { $prev[$c] = Read-Cat $c }
$prevCpu = @{}; $prevProcT = [DateTime]::UtcNow
$tick = 0
$lastProcs = $null; $lastDrives = $null; $lastPorts = $null
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$readTask = $reader.ReadLineAsync()
Start-Sleep -Milliseconds 500

while ($true) {
  $t0 = [DateTime]::UtcNow
  if ($readTask.IsCompleted) {
    $line = $readTask.Result
    if ($null -eq $line -or $line -eq 'exit') { break }
    if ($line -match '^interval (\d{3,5})$') { $IntervalMs = [int]$Matches[1] }
    $readTask = $reader.ReadLineAsync()
  }

  $cur = @{}; foreach ($c in $cats) { $cur[$c] = Read-Cat $c }

  # CPU
  $util = Get-Rates $prev['Processor Information'] $cur['Processor Information'] '% Processor Utility'
  if ($util.Count -eq 0) { $util = Get-Rates $prev['Processor Information'] $cur['Processor Information'] '% Processor Time' }
  $perf = Get-Rates $prev['Processor Information'] $cur['Processor Information'] '% Processor Performance'
  $freq = $null
  $pi = $cur['Processor Information']
  if ($pi -and $pi['Processor Frequency'] -and $pi['Processor Frequency']['_Total']) { $freq = $pi['Processor Frequency']['_Total'].RawValue }
  $cores = @($util.Keys | Where-Object { $_ -match '^\d+,\d+$' } | Sort-Object { [int](($_ -split ',')[0]) * 1000 + [int](($_ -split ',')[1]) } | ForEach-Object { NxR ([math]::Min(100, $util[$_])) 0 })
  $mhz = $null
  if ($freq -and $perf['_Total']) { $mhz = NxR ($freq * $perf['_Total'] / 100) 0 }

  # Discos (E/S)
  $dr = Get-Rates $prev['PhysicalDisk'] $cur['PhysicalDisk'] 'Disk Read Bytes/sec'
  $dw = Get-Rates $prev['PhysicalDisk'] $cur['PhysicalDisk'] 'Disk Write Bytes/sec'
  $di = Get-Rates $prev['PhysicalDisk'] $cur['PhysicalDisk'] '% Idle Time'
  $disks = @($dr.Keys | Where-Object { $_ -ne '_Total' } | ForEach-Object { @{ name = $_; read = NxR $dr[$_] 0; write = NxR $dw[$_] 0; active = NxR ([math]::Max(0, 100 - [math]::Min(100, $di[$_]))) 0 } })

  # Red
  $nr = Get-Rates $prev['Network Interface'] $cur['Network Interface'] 'Bytes Received/sec'
  $ns = Get-Rates $prev['Network Interface'] $cur['Network Interface'] 'Bytes Sent/sec'
  $net = @($nr.Keys | ForEach-Object { @{ name = $_; rx = NxR $nr[$_] 0; tx = NxR $ns[$_] 0 } })

  # GPU: suma por proceso de cada motor, máximo entre motores por adaptador (como el Administrador de tareas)
  $ge = Get-Rates $prev['GPU Engine'] $cur['GPU Engine'] 'Utilization Percentage'
  $agg = @{}
  foreach ($k in $ge.Keys) {
    if ($k -match 'luid_(0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+_eng_\d+_engtype_(.+)$') {
      $key = $Matches[1] + '|' + $Matches[2]
      if (-not $agg.ContainsKey($key)) { $agg[$key] = 0.0 }
      $agg[$key] += $ge[$k]
    }
  }
  $adapters = @{}
  foreach ($k in $agg.Keys) {
    $luid, $eng = $k -split '\|', 2
    if (-not $adapters.ContainsKey($luid)) { $adapters[$luid] = @{ luid = $luid; util = 0.0; engines = @{} } }
    $v = [math]::Min(100, $agg[$k]); $adapters[$luid].engines[$eng] = NxR $v 0
    if ($v -gt $adapters[$luid].util) { $adapters[$luid].util = $v }
  }
  $gm = $cur['GPU Adapter Memory']
  if ($gm) {
    foreach ($inst in $gm['Dedicated Usage'].Keys) {
      if ($inst -match 'luid_(0x[0-9a-f]+_0x[0-9a-f]+)') {
        $luid = $Matches[1]
        if (-not $adapters.ContainsKey($luid)) { $adapters[$luid] = @{ luid = $luid; util = 0.0; engines = @{} } }
        $adapters[$luid].dedicated = $gm['Dedicated Usage'][$inst].RawValue
        $adapters[$luid].shared = $gm['Shared Usage'][$inst].RawValue
      }
    }
  }
  $gpuOut = @($adapters.Values | ForEach-Object { $_.util = NxR $_.util 0; $_ })

  # Sensores (LHM)
  $sensors = $null
  if ($null -eq $lhmNs -and $lhmRetry -le 0) { $lhmNs = Find-Lhm; $lhmRetry = 30 }
  $lhmRetry--
  if ($lhmNs) {
    if ($tick % 60 -eq 0) { $null = Find-Lhm }
    $s = Get-CimInstance -Namespace $lhmNs -ClassName Sensor
    if ($s) {
      $sensors = @($s | Where-Object { $_.SensorType -in 'Temperature', 'Voltage', 'Fan', 'Power', 'Clock', 'Load', 'Control', 'Data', 'SmallData', 'Throughput', 'Level' } |
        ForEach-Object { @{ id = $_.Identifier; n = $_.Name; t = [string]$_.SensorType; v = NxR $_.Value 2; p = $_.Parent } })
    } else { $lhmNs = $null }
  }

  # Procesos (cada 3 ciclos)
  if ($tick % 3 -eq 0) {
    $now = [DateTime]::UtcNow; $dt = ($now - $prevProcT).TotalSeconds; $prevProcT = $now
    $list = @(Get-Process | Select-Object Id, ProcessName, CPU, WorkingSet64)
    $rows = New-Object System.Collections.Generic.List[object]
    $newCpu = @{}
    foreach ($p in $list) {
      $c = [double]$p.CPU; $newCpu[$p.Id] = $c
      $pct = 0
      if ($prevCpu.ContainsKey($p.Id) -and $dt -gt 0) { $pct = ($c - $prevCpu[$p.Id]) / $dt / $nLogical * 100 }
      $rows.Add(@{ pid = $p.Id; name = $p.ProcessName; cpu = NxR ([math]::Max(0, $pct)) 1; mem = $p.WorkingSet64 })
    }
    $prevCpu = $newCpu
    $lastProcs = @{
      count = $list.Count
      cpu = @($rows | Where-Object { $_.pid -ne 0 } | Sort-Object { $_.cpu } -Descending | Select-Object -First 8)
      mem = @($rows | Sort-Object { $_.mem } -Descending | Select-Object -First 12)
    }
  }

  # Unidades (cada 10 ciclos)
  if ($tick % 10 -eq 0) {
    $lastDrives = @([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq 'Fixed' } | ForEach-Object {
      @{ name = $_.Name.TrimEnd('\'); label = $_.VolumeLabel; total = $_.TotalSize; free = $_.AvailableFreeSpace; fs = $_.DriveFormat } })
  }

  # Puertos en escucha (cada 30 ciclos) — vigilancia de seguridad
  $ports = $null
  if ($tick % 30 -eq 0) {
    $names = @{}; foreach ($p in (Get-Process | Select-Object Id, ProcessName)) { $names[$p.Id] = $p.ProcessName }
    $ports = @(Get-NetTCPConnection -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess -Unique | ForEach-Object {
      @{ addr = [string]$_.LocalAddress; port = [int]$_.LocalPort; pid = [int]$_.OwningProcess; proc = $names[[int]$_.OwningProcess] } })
  }

  $out = @{ type = 'tick'; cpu = @{ total = NxR ([math]::Min(100, $util['_Total'])) 1; cores = $cores; mhz = $mhz }; disks = $disks; net = $net; gpu = $gpuOut; procs = $lastProcs; drives = $lastDrives }
  if ($sensors) { $out.lhm = @{ hw = $lhmHw; s = $sensors } }
  if ($ports) { $out.ports = $ports }
  Emit $out

  $prev = $cur
  $tick++
  $elapsed = ([DateTime]::UtcNow - $t0).TotalMilliseconds
  Start-Sleep -Milliseconds ([int][math]::Max(100, $IntervalMs - $elapsed))
}
