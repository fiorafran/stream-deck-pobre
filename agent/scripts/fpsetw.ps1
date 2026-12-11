# BrepoDeck fps - FPS de cualquier juego/app con las trazas ETW de Windows (lo mismo que usa PresentMon),
# sin dependencias. SOLO LECTURA: escucha eventos de "presentacion de fotograma" de DXGI, D3D9 y DxgKrnl.
# Requiere administrador o pertenecer al grupo "Usuarios del registro de rendimiento" (S-1-5-32-559).
#   Modo normal:      emite cada ~500 ms una linea JSON {"t":..,"p":{"<pid>":{"n":nombre,"s":fuente,"ft":[ms...]}}}
#                     y termina (cerrando la sesion ETW) al recibir "exit" o cerrarse stdin.
#   -Discover <seg>:  cuenta eventos por proveedor/id/proceso y escribe un JSON en -Out (diagnostico).
#   -ParentPid <pid>: termina si ese proceso (el agente) desaparece, aunque stdin no se cierre.
param([int]$Discover = 0, [string]$Out = '', [string]$Session = 'BrepoDeckFPS', [int]$ParentPid = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class NxEtw {
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern uint StartTraceW(out ulong h, string name, IntPtr props);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern uint ControlTraceW(ulong h, string name, IntPtr props, uint code);
  [DllImport("advapi32.dll")] static extern uint EnableTraceEx2(ulong h, ref Guid prov, uint code, byte level, ulong any, ulong all, uint timeout, IntPtr p);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern ulong OpenTraceW(IntPtr logfile);
  [DllImport("advapi32.dll")] static extern uint ProcessTrace(ulong[] h, uint count, IntPtr s, IntPtr e);
  [DllImport("advapi32.dll")] static extern uint CloseTrace(ulong h);
  [UnmanagedFunctionPointer(CallingConvention.Winapi)] delegate void EventCb(IntPtr rec);

  // Proveedores (manifiestos de Windows; mismos que PresentMon)
  public static readonly Guid DXGI = new Guid("CA11C036-0102-4A2D-A6AD-F03CFED5D3C9");
  public static readonly Guid D3D9 = new Guid("783ACA0A-790E-4D7F-8451-AA850511C6B9");
  public static readonly Guid DXGK = new Guid("802EC45A-1E99-4B83-9920-87C98277BA9D");

  // Eventos de presentacion: DXGI Present_Start=42, D3D9 Present_Start=1, DxgKrnl Present_Info=184
  public static int DxgiId = 42, D3d9Id = 1, DxgkId = 184;

  static string sessionName;
  static ulong session, consumer;
  static EventCb cb;            // se mantiene vivo: lo usa codigo nativo
  static Thread worker;
  static bool discover;
  static readonly object gate = new object();
  static readonly Dictionary<string, long> counts = new Dictionary<string, long>();
  class Proc { public long Last; public string Src; public long LastPreferred; public List<double> Ft = new List<double>(); }
  static readonly Dictionary<int, Proc> procs = new Dictionary<int, Proc>();
  static readonly Dictionary<int, string> names = new Dictionary<int, string>();
  public static uint LastError;

  static IntPtr Props(string name) {
    int size = 120 + (name.Length + 1) * 2 + 1024;
    IntPtr p = Marshal.AllocHGlobal(size);
    for (int i = 0; i < size; i++) Marshal.WriteByte(p, i, 0);
    Marshal.WriteInt32(p, 0, size);            // Wnode.BufferSize
    Marshal.WriteInt32(p, 40, 1);              // Wnode.ClientContext = QPC
    Marshal.WriteInt32(p, 44, 0x00020000);     // WNODE_FLAG_TRACED_GUID
    Marshal.WriteInt32(p, 48, 64);             // BufferSize (KB)
    Marshal.WriteInt32(p, 64, 0x00000100);     // LogFileMode = EVENT_TRACE_REAL_TIME_MODE
    Marshal.WriteInt32(p, 68, 1);              // FlushTimer (s)
    Marshal.WriteInt32(p, 116, 120);           // LoggerNameOffset
    return p;
  }

  public static void StopSession(string name) {
    IntPtr p = Props(name);
    try { ControlTraceW(0, name, p, 1); } finally { Marshal.FreeHGlobal(p); } // 1 = EVENT_TRACE_CONTROL_STOP
  }

  /// Devuelve 0 si arranca; si no, el codigo Win32 (5 = acceso denegado).
  public static uint Start(string name, bool discoverMode) {
    sessionName = name; discover = discoverMode;
    StopSession(name); // sesion huerfana de una ejecucion anterior
    IntPtr p = Props(name);
    uint r = StartTraceW(out session, name, p);
    Marshal.FreeHGlobal(p);
    if (r != 0) { LastError = r; return r; }
    Guid g;
    g = DXGI; r = EnableTraceEx2(session, ref g, 1, 4, ulong.MaxValue, 0, 0, IntPtr.Zero); if (r != 0) { LastError = r; }
    g = D3D9; r = EnableTraceEx2(session, ref g, 1, 4, ulong.MaxValue, 0, 0, IntPtr.Zero); if (r != 0) { LastError = r; }
    // DxgKrnl es muy ruidoso: solo la palabra clave Present (0x8000000), que incluye Present_Info.
    g = DXGK; r = EnableTraceEx2(session, ref g, 1, 4, discoverMode ? ulong.MaxValue : 0x8000000UL, 0, 0, IntPtr.Zero); if (r != 0) { LastError = r; }

    cb = OnEvent;
    IntPtr lf = Marshal.AllocHGlobal(448);
    for (int i = 0; i < 448; i++) Marshal.WriteByte(lf, i, 0);
    IntPtr nm = Marshal.StringToHGlobalUni(name);
    Marshal.WriteIntPtr(lf, 8, nm);                                  // LoggerName
    Marshal.WriteInt32(lf, 28, 0x00000100 | 0x10000000);             // REAL_TIME | EVENT_RECORD
    Marshal.WriteIntPtr(lf, 424, Marshal.GetFunctionPointerForDelegate(cb)); // EventRecordCallback
    consumer = OpenTraceW(lf);
    if (consumer == ulong.MaxValue) { LastError = (uint)Marshal.GetLastWin32Error(); Stop(); return LastError == 0 ? 1u : LastError; }
    worker = new Thread(() => { ProcessTrace(new ulong[] { consumer }, 1, IntPtr.Zero, IntPtr.Zero); });
    worker.IsBackground = true;
    worker.Start();
    return 0;
  }

  static int stopped;
  /// Cierra la sesion aunque PowerShell termine de golpe: al salir el proceso y cuando muere el agente.
  public static void Guard(int parentPid) {
    AppDomain.CurrentDomain.ProcessExit += (s, e) => Stop();
    if (parentPid <= 0) return;
    System.Diagnostics.Process parent;
    try { parent = System.Diagnostics.Process.GetProcessById(parentPid); } catch { Stop(); Environment.Exit(0); return; }
    var t = new Thread(() => { try { parent.WaitForExit(); } catch { } Stop(); Environment.Exit(0); });
    t.IsBackground = true;
    t.Start();
  }

  public static void Stop() {
    if (Interlocked.Exchange(ref stopped, 1) == 1) return;
    try { if (consumer != 0 && consumer != ulong.MaxValue) CloseTrace(consumer); } catch { }
    try { StopSession(sessionName); } catch { }
  }

  static int Src(IntPtr r, out int id) {
    long a = Marshal.ReadInt64(r, 24), b = Marshal.ReadInt64(r, 32);
    id = (ushort)Marshal.ReadInt16(r, 40);
    byte[] g = new byte[16];
    Marshal.Copy(r + 24, g, 0, 16);
    Guid prov = new Guid(g);
    if (prov == DXGI) return 1;
    if (prov == D3D9) return 2;
    if (prov == DXGK) return 3;
    return 0;
  }

  static void OnEvent(IntPtr r) {
    try {
      int id; int src = Src(r, out id);
      if (src == 0) return;
      int pid = Marshal.ReadInt32(r, 12);
      long ts = Marshal.ReadInt64(r, 16); // FILETIME (100 ns)
      lock (gate) {
        if (discover) {
          string k = src + ":" + id + ":" + pid;
          long c; counts.TryGetValue(k, out c); counts[k] = c + 1;
          return;
        }
        bool present = (src == 1 && id == DxgiId) || (src == 2 && id == D3d9Id) || (src == 3 && id == DxgkId);
        if (!present || pid <= 4) return;
        Proc p;
        if (!procs.TryGetValue(pid, out p)) { p = new Proc(); procs[pid] = p; }
        bool preferred = src != 3;
        if (preferred) p.LastPreferred = ts;
        // Si el proceso presenta por DXGI/D3D9, se ignoran sus eventos del kernel (contarian doble).
        else if (p.LastPreferred != 0 && ts - p.LastPreferred < 20000000) return;
        string s = src == 1 ? "dxgi" : src == 2 ? "d3d9" : "dxgk";
        if (p.Src != s) { p.Src = s; p.Last = 0; }
        if (p.Last != 0) {
          double ms = (ts - p.Last) / 10000.0;
          if (ms > 0 && ms < 1000) p.Ft.Add(ms);
        }
        p.Last = ts;
      }
    } catch { }
  }

  static string Name(int pid) {
    string n;
    if (names.TryGetValue(pid, out n)) return n;
    try { n = System.Diagnostics.Process.GetProcessById(pid).ProcessName; } catch { n = ""; }
    names[pid] = n;
    return n;
  }

  static string Esc(string s) {
    var sb = new StringBuilder();
    foreach (char c in s) { if (c == '"' || c == '\\') sb.Append('\\'); if (c >= ' ') sb.Append(c); }
    return sb.ToString();
  }

  /// Intervalos acumulados desde la ultima llamada, por proceso.
  public static string Drain() {
    var sb = new StringBuilder("{\"t\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + ",\"p\":{");
    bool first = true;
    lock (gate) {
      foreach (var kv in procs) {
        if (kv.Value.Ft.Count == 0) continue;
        if (!first) sb.Append(','); first = false;
        sb.Append('"').Append(kv.Key).Append("\":{\"n\":\"").Append(Esc(Name(kv.Key))).Append("\",\"s\":\"").Append(kv.Value.Src).Append("\",\"ft\":[");
        for (int i = 0; i < kv.Value.Ft.Count; i++) { if (i > 0) sb.Append(','); sb.Append(Math.Round(kv.Value.Ft[i], 2).ToString(System.Globalization.CultureInfo.InvariantCulture)); }
        sb.Append("]}");
        kv.Value.Ft.Clear();
      }
    }
    return sb.Append("}}").ToString();
  }

  public static string Counts() {
    var sb = new StringBuilder("[");
    bool first = true;
    lock (gate) {
      foreach (var kv in counts) {
        string[] k = kv.Key.Split(':');
        int pid = int.Parse(k[2]);
        string prov = k[0] == "1" ? "DXGI" : k[0] == "2" ? "D3D9" : "DxgKrnl";
        if (!first) sb.Append(','); first = false;
        sb.Append("{\"prov\":\"").Append(prov).Append("\",\"id\":").Append(k[1]).Append(",\"pid\":").Append(pid)
          .Append(",\"name\":\"").Append(Esc(Name(pid))).Append("\",\"n\":").Append(kv.Value).Append('}');
      }
    }
    return sb.Append(']').ToString();
  }
}
'@

function Emit([string]$s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }

$r = [NxEtw]::Start($Session, $Discover -gt 0)
if ($r -ne 0) {
  $msg = if ($r -eq 5) { 'access' } else { "win32:$r" }
  if ($Discover -gt 0 -and $Out) { Set-Content -LiteralPath $Out -Value "{`"error`":`"$msg`"}" -Encoding UTF8 }
  Emit "{`"error`":`"$msg`",`"code`":$r}"
  exit 3
}

try {
  if ($Discover -gt 0) {
    Start-Sleep -Seconds $Discover
    $json = [NxEtw]::Counts()
    if ($Out) { Set-Content -LiteralPath $Out -Value $json -Encoding UTF8 } else { Emit $json }
    return
  }
  [NxEtw]::Guard($ParentPid)
  Emit '{"ready":true}'
  # Console.In es sincrono (ReadLineAsync bloquearia): se usa un StreamReader sobre stdin.
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
  $readTask = $reader.ReadLineAsync()
  while ($true) {
    if ($readTask.Wait(500)) {
      $line = $readTask.Result
      if ($null -eq $line -or $line -eq 'exit') { break }
      $readTask = $reader.ReadLineAsync()
    }
    try { Emit ([NxEtw]::Drain()) } catch { break } # salida cerrada: el agente ya no lee
  }
} finally {
  [NxEtw]::Stop()
}
