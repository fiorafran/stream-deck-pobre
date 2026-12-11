# BrepoDeck actuator — ejecuta SOLO un conjunto cerrado de operaciones nativas.
# Protocolo: una línea JSON por petición en stdin {id, op, a} -> una línea JSON en stdout {id, ok, r|e}.
# Las operaciones y tipos se re-validan aquí aunque el agente ya los haya validado (defensa en profundidad).
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NxNative {
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool LockWorkStation();

  const uint KEYUP = 2, UNICODE = 4, EXTENDED = 1;
  static bool IsExt(ushort vk) {
    return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C || vk == 0xA3 || vk == 0xA5 || (vk >= 0xA6 && vk <= 0xB7) || vk == 0x2C;
  }
  static INPUT K(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i;
  }
  static void Send(List<INPUT> l) { SendInput((uint)l.Count, l.ToArray(), Marshal.SizeOf(typeof(INPUT))); }

  public static void Combo(int[] vks) {
    var l = new List<INPUT>();
    foreach (int v in vks) l.Add(K((ushort)v, 0, IsExt((ushort)v) ? EXTENDED : 0));
    for (int i = vks.Length - 1; i >= 0; i--) l.Add(K((ushort)vks[i], 0, KEYUP | (IsExt((ushort)vks[i]) ? EXTENDED : 0)));
    Send(l);
  }
  public static void Text(string s) {
    var l = new List<INPUT>();
    foreach (char c in s) { l.Add(K(0, c, UNICODE)); l.Add(K(0, c, UNICODE | KEYUP)); }
    Send(l);
  }
  public static uint FgPid() { uint p; GetWindowThreadProcessId(GetForegroundWindow(), out p); return p; }
  public static string FgTitle() { var sb = new StringBuilder(256); GetWindowText(GetForegroundWindow(), sb, 256); return sb.ToString(); }
  public static uint IdleMs() {
    LASTINPUTINFO l = new LASTINPUTINFO(); l.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    GetLastInputInfo(ref l); return unchecked((uint)Environment.TickCount - l.dwTime);
  }
  public static void MonitorOff() { PostMessage(new IntPtr(0xFFFF), 0x0112, new IntPtr(0xF170), new IntPtr(2)); }
  // Win10/11 no siempre despierta con SC_MONITORPOWER -1: se añade un movimiento de ratón imperceptible (1 px ida y vuelta).
  public static void MonitorOn() {
    PostMessage(new IntPtr(0xFFFF), 0x0112, new IntPtr(0xF170), new IntPtr(-1));
    var l = new List<INPUT>();
    foreach (int d in new int[] { 1, -1 }) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = d; i.u.mi.dy = 0; i.u.mi.dwFlags = 1; l.Add(i); }
    Send(l);
  }

  public static string IconPng(string path) {
    using (var ico = System.Drawing.Icon.ExtractAssociatedIcon(path))
    using (var bmp = ico.ToBitmap())
    using (var ms = new System.IO.MemoryStream()) {
      bmp.Save(ms, System.Drawing.Imaging.ImageFormat.Png);
      return Convert.ToBase64String(ms.ToArray());
    }
  }
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
  int GetChannelCount(out uint c);
  int SetMasterVolumeLevel(float l, ref Guid ctx); int SetMasterVolumeLevelScalar(float l, ref Guid ctx);
  int GetMasterVolumeLevel(out float l); int GetMasterVolumeLevelScalar(out float l);
  int SetChannelVolumeLevel(uint ch, float l, ref Guid ctx); int SetChannelVolumeLevelScalar(uint ch, float l, ref Guid ctx);
  int GetChannelVolumeLevel(uint ch, out float l); int GetChannelVolumeLevelScalar(uint ch, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IAudioSessionManager2 {
  int GetAudioSessionControl(IntPtr g, int f, out IntPtr c); int GetSimpleAudioVolume(IntPtr g, int f, out IntPtr v);
  int GetSessionEnumerator(out IAudioSessionEnumerator e);
}
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IAudioSessionEnumerator { int GetCount(out int n); int GetSession(int i, out IAudioSessionControl2 s); }
[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IAudioSessionControl2 {
  int GetState(out int st); int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string n); int SetDisplayName(IntPtr a, IntPtr b);
  int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string p); int SetIconPath(IntPtr a, IntPtr b);
  int GetGroupingParam(out Guid g); int SetGroupingParam(IntPtr a, IntPtr b);
  int RegisterAudioSessionNotification(IntPtr n); int UnregisterAudioSessionNotification(IntPtr n);
  int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id); int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
  int GetProcessId(out uint pid); [PreserveSig] int IsSystemSoundsSession();
}
[Guid("87CE5498-68D6-44E5-9215-6F892F7979C2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface ISimpleAudioVolume {
  int SetMasterVolume(float l, ref Guid ctx); int GetMasterVolume(out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
// Algunas builds de Windows 11 (p. ej. 26300) ya no exponen ISimpleAudioVolume en la sesión: se usa el volumen por canal.
[Guid("1C158861-B533-4B30-B1CF-E853E51C59B8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IChannelAudioVolume {
  int GetChannelCount(out uint n);
  int SetChannelVolume(uint i, float l, ref Guid ctx); int GetChannelVolume(uint i, out float l);
}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), ComImport]
interface IMMDeviceEnumerator { int NotImpl1(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice ep); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }

public class NxSession { public string Key; public string Name; public uint Pid; public string Path; public float Volume; public bool Muted; public bool Active; }

public static class NxAudio {
  public static int Skipped;
  static IMMDevice Dev() {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
    IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    return dev;
  }
  static IAudioEndpointVolume Ep() {
    Guid iid = typeof(IAudioEndpointVolume).GUID; object o;
    Marshal.ThrowExceptionForHR(Dev().Activate(ref iid, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolume)o;
  }
  // Sesiones del dispositivo de salida por defecto. Clave estable = nombre del proceso en minúsculas ("system" = sonidos del sistema).
  static List<KeyValuePair<string, IAudioSessionControl2>> Raw() {
    Guid iid = typeof(IAudioSessionManager2).GUID; object o;
    Marshal.ThrowExceptionForHR(Dev().Activate(ref iid, 23, IntPtr.Zero, out o));
    IAudioSessionEnumerator en; Marshal.ThrowExceptionForHR(((IAudioSessionManager2)o).GetSessionEnumerator(out en));
    int n; en.GetCount(out n);
    var list = new List<KeyValuePair<string, IAudioSessionControl2>>();
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 c; if (en.GetSession(i, out c) != 0 || c == null) continue;
      int st; c.GetState(out st); if (st == 2) continue; // expirada
      string key;
      if (c.IsSystemSoundsSession() == 0) key = "system";
      else {
        uint pid; c.GetProcessId(out pid);
        try { key = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { continue; }
      }
      list.Add(new KeyValuePair<string, IAudioSessionControl2>(key, c));
    }
    return list;
  }
  // Las interfaces de sesión no tienen proxy registrado: se usan desde un hilo MTA propio (PowerShell corre en STA).
  static T Mta<T>(Func<T> f) {
    T r = default(T); Exception err = null;
    var t = new System.Threading.Thread(() => { try { r = f(); } catch (Exception e) { err = e; } });
    t.SetApartmentState(System.Threading.ApartmentState.MTA); t.Start(); t.Join();
    if (err != null) throw err; return r;
  }
  public static List<NxSession> Sessions() { return Mta(() => SessionsImpl()); }
  public static int SetSession(string key, float level, int mute) { return Mta(() => SetSessionImpl(key, level, mute)); }
  // Nivel previo al "silencio" cuando sólo hay volumen por canal (no tiene mute propio).
  static readonly Dictionary<string, float> Saved = new Dictionary<string, float>();
  static bool Read(string key, IAudioSessionControl2 c, out float vol, out bool muted) {
    vol = 0; muted = false;
    var v = c as ISimpleAudioVolume;
    if (v != null) { v.GetMasterVolume(out vol); v.GetMute(out muted); return true; }
    var ch = c as IChannelAudioVolume; if (ch == null) return false;
    uint n; ch.GetChannelCount(out n);
    for (uint i = 0; i < n; i++) { float l; ch.GetChannelVolume(i, out l); vol = Math.Max(vol, l); }
    muted = vol == 0f && Saved.ContainsKey(key);
    return true;
  }
  static bool Write(string key, IAudioSessionControl2 c, float level, int mute) {
    Guid g = Guid.Empty;
    var v = c as ISimpleAudioVolume;
    if (v != null) {
      if (level >= 0) v.SetMasterVolume(Math.Max(0f, Math.Min(1f, level)), ref g);
      if (mute >= 0) v.SetMute(mute == 1, ref g);
      return true;
    }
    var ch = c as IChannelAudioVolume; if (ch == null) return false;
    uint n; ch.GetChannelCount(out n);
    var cur = new float[n]; float max = 0;
    for (uint i = 0; i < n; i++) { ch.GetChannelVolume(i, out cur[i]); max = Math.Max(max, cur[i]); }
    float target = -1;
    if (mute == 1) { if (max > 0 && !Saved.ContainsKey(key)) Saved[key] = max; target = 0; }
    else if (mute == 0) { float s; target = Saved.TryGetValue(key, out s) ? s : (max > 0 ? max : 1f); }
    if (level >= 0) target = Math.Max(0f, Math.Min(1f, level));
    if (target < 0) return true;
    // Escala todos los canales conservando el balance.
    for (uint i = 0; i < n; i++) ch.SetChannelVolume(i, max > 0 ? target * cur[i] / max : target, ref g);
    return true;
  }
  static List<NxSession> SessionsImpl() {
    var map = new Dictionary<string, NxSession>();
    foreach (var kv in Raw()) {
      var c = kv.Value; float vol; bool m; int st;
      if (!Read(kv.Key, c, out vol, out m)) { Skipped++; continue; }
      c.GetState(out st);
      NxSession s;
      if (!map.TryGetValue(kv.Key, out s)) {
        s = new NxSession(); s.Key = kv.Key; s.Volume = vol; s.Muted = m;
        uint pid; c.GetProcessId(out pid); s.Pid = pid;
        if (kv.Key == "system") s.Name = "Sonidos del sistema";
        else {
          try {
            var p = System.Diagnostics.Process.GetProcessById((int)pid);
            try { s.Path = p.MainModule.FileName; var d = p.MainModule.FileVersionInfo.FileDescription; s.Name = string.IsNullOrWhiteSpace(d) ? p.ProcessName : d.Trim(); }
            catch { s.Name = p.ProcessName; }
          } catch { s.Name = kv.Key; }
        }
        map[kv.Key] = s;
      } else { s.Volume = Math.Max(s.Volume, vol); s.Muted = s.Muted && m; }
      if (st == 1) s.Active = true;
    }
    return new List<NxSession>(map.Values);
  }
  static int SetSessionImpl(string key, float level, int mute) {
    int n = 0;
    foreach (var kv in Raw()) {
      if (kv.Key != key) continue;
      if (Write(key, kv.Value, level, mute)) n++;
    }
    if (mute == 0 || level >= 0) Saved.Remove(key);
    return n;
  }
  public static float Get() { float v; Ep().GetMasterVolumeLevelScalar(out v); return v; }
  public static bool Muted() { bool m; Ep().GetMute(out m); return m; }
  public static void Set(float v) { Guid g = Guid.Empty; Ep().SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, v)), ref g); }
  public static void Mute(bool m) { Guid g = Guid.Empty; Ep().SetMute(m, ref g); }
}
'@

# ───── "Now playing" vía WinRT (opcional; si falla, se ignora) ─────
$script:mediaOk = $false
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $script:mediaOk = $true
} catch {}
function Await($op, [Type]$t) { $task = $script:asTask.MakeGenericMethod($t).Invoke($null, @($op)); if (-not $task.Wait(1500)) { return $null }; $task.Result }
function Get-NowPlaying {
  if (-not $script:mediaOk) { return $null }
  try {
    if (-not $script:mgr) { $script:mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) }
    $s = $script:mgr.GetCurrentSession(); if (-not $s) { return $null }
    $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    return @{ title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle; status = [string]$s.GetPlaybackInfo().PlaybackStatus; app = $s.SourceAppUserModelId }
  } catch { return $null }
}

$MEDIA = @{ playpause = 0xB3; next = 0xB0; prev = 0xB1; stop = 0xB2; volup = 0xAF; voldown = 0xAE; mute = 0xAD }

function Invoke-Op($op, $a) {
  switch ($op) {
    'ping' { return 'pong' }
    'status' {
      $fgPid = [NxNative]::FgPid(); $name = $null
      try { $name = (Get-Process -Id $fgPid).ProcessName } catch {}
      $vol = $null; $mute = $null
      try { $vol = [math]::Round([NxAudio]::Get() * 100); $mute = [NxAudio]::Muted() } catch {}
      return @{ fg = @{ pid = $fgPid; name = $name; title = [NxNative]::FgTitle() }; idleMs = [NxNative]::IdleMs(); volume = $vol; muted = $mute; media = (Get-NowPlaying) }
    }
    'media' {
      $k = [string]$a.key; if (-not $MEDIA.ContainsKey($k)) { throw 'tecla multimedia no permitida' }
      [NxNative]::Combo(@($MEDIA[$k])); return $true
    }
    'keys' {
      $v = @($a.vks | ForEach-Object { [int]$_ })
      if ($v.Count -lt 1 -or $v.Count -gt 6) { throw 'combinación inválida' }
      foreach ($x in $v) { if ($x -lt 1 -or $x -gt 254) { throw 'código de tecla inválido' } }
      [NxNative]::Combo([int[]]$v); return $true
    }
    'text' {
      $s = [string]$a.s; if ($s.Length -gt 500) { throw 'texto demasiado largo' }
      [NxNative]::Text($s); return $true
    }
    'volume' { $l = [double]$a.level; if ($l -lt 0 -or $l -gt 100) { throw 'rango' }; [NxAudio]::Set([float]($l / 100)); return $true }
    'mute' { [NxAudio]::Mute([bool]$a.on); return $true }
    'monitorOff' { [NxNative]::MonitorOff(); return $true }
    'monitorOn' { [NxNative]::MonitorOn(); return $true }
    'sessions' {
      $master = @{ volume = [math]::Round([NxAudio]::Get() * 100); muted = [NxAudio]::Muted() }
      $list = @([NxAudio]::Sessions() | Sort-Object { -not $_.Active }, Name | ForEach-Object {
          @{ key = $_.Key; name = $_.Name; pid = $_.Pid; path = $_.Path; volume = [math]::Round($_.Volume * 100); muted = $_.Muted; active = $_.Active } })
      return @{ master = $master; sessions = $list }
    }
    'sessionVolume' {
      $k = [string]$a.key; $l = [double]$a.level
      if ($k -notmatch '^[a-z0-9._ -]{1,64}$') { throw 'aplicación inválida' }
      if ($l -lt 0 -or $l -gt 100) { throw 'rango' }
      $n = [NxAudio]::SetSession($k, [float]($l / 100), -1); if ($n -eq 0) { throw 'esa aplicación no tiene audio activo' }; return $n
    }
    'sessionMute' {
      $k = [string]$a.key; if ($k -notmatch '^[a-z0-9._ -]{1,64}$') { throw 'aplicación inválida' }
      $n = [NxAudio]::SetSession($k, -1, [int][bool]$a.on); if ($n -eq 0) { throw 'esa aplicación no tiene audio activo' }; return $n
    }
    'lock' { return [NxNative]::LockWorkStation() }
    'icon' {
      $p = [string]$a.path
      if (-not [System.IO.Path]::IsPathRooted($p) -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { throw 'ruta inválida' }
      return [NxNative]::IconPng($p)
    }
    default { throw 'operación no permitida' }
  }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $r = Invoke-Op ([string]$req.op) $req.a
    $resp = @{ id = $id; ok = $true; r = $r }
  } catch {
    $resp = @{ id = $id; ok = $false; e = [string]$_.Exception.Message }
  }
  [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}
