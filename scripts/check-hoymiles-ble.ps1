# Windows PowerShell 5.1. Discovery only. No connections or changes to pairing.
param(
  [ValidateRange(5,3600)][int]$Seconds = 90,
  [ValidatePattern('^[a-zA-Z0-9]{8,20}$')][string]$Serial
)
$ErrorActionPreference = 'Stop'
$framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$refs = @(
  "$env:windir\System32\WinMetadata\Windows.Devices.winmd",
  "$env:windir\System32\WinMetadata\Windows.Foundation.winmd",
  "$framework\System.Runtime.WindowsRuntime.dll",
  "$framework\System.Runtime.dll",
  'System.dll','System.Core.dll','System.Runtime.InteropServices.WindowsRuntime.dll'
)
$src = @'
using System;
using System.Text.RegularExpressions;
using Windows.Devices.Bluetooth.Advertisement;

public static class SolarCheck {
  public static void Run(int seconds, string serial) {
    var watcher = new BluetoothLEAdvertisementWatcher();
    // Request scan responses too. Some devices only include their name there.
    watcher.ScanningMode = BluetoothLEScanningMode.Active;
    int events = 0, named = 0, candidates = 0, exact = 0, best = -150;
    object gate = new object();
    watcher.Received += (sender, e) => {
      string name = e.Advertisement.LocalName ?? "";
      bool match = !String.IsNullOrEmpty(serial) && name.EndsWith(serial, StringComparison.OrdinalIgnoreCase);
      lock (gate) {
        events++;
        if (name.Length > 0) named++;
        if (match) exact++;
        if (!match && !Regex.IsMatch(name, @"(?i)^(RMI|HMS|MIS|Hoymiles|DTU|HMF|HMT|HYS|HMW)[-_ ]")) return;
        candidates++;
        if (match || String.IsNullOrEmpty(serial)) best = Math.Max(best, (int)e.RawSignalStrengthInDBm);
      }
    };
    watcher.Start();
    try {
      for (int n = 1; n <= seconds; ++n) {
        System.Threading.Thread.Sleep(1000);
        if (watcher.Status != BluetoothLEAdvertisementWatcherStatus.Started)
          throw new Exception("Bluetooth scan stopped: " + watcher.Status);
        if (n % 15 != 0 && n != seconds) continue;
        lock (gate) {
          Console.WriteLine("{0}s | anúncios: {1} | com nome: {2} | candidatos: {3}", n, events, named, candidates);
          if (!String.IsNullOrEmpty(serial)) Console.WriteLine("Com o serial informado: {0}", exact);
          if (best > -150) Console.WriteLine("Melhor sinal: {0} dBm", best);
        }
      }
    } finally { watcher.Stop(); }
  }
}
'@
$params = New-Object System.CodeDom.Compiler.CompilerParameters
$params.GenerateInMemory = $true
$params.ReferencedAssemblies.AddRange([string[]]$refs)
$result = (New-Object Microsoft.CSharp.CSharpCodeProvider).CompileAssemblyFromSource($params, $src)
if ($result.Errors.HasErrors) { throw ($result.Errors | Out-String) }
$result.CompiledAssembly.GetType("SolarCheck").GetMethod("Run").Invoke($null, @($Seconds, $Serial))
