# The processor's clock (% of its base frequency, over 100 in turbo) and the hottest ACPI thermal zone (deg C), one
# line a sample on stdout: "<unix ms> <clock %> <deg C or nan>". Started by cpuClock.mjs beside a scene run and killed
# after it. PDH's English counter names work on any Windows language (typeperf and Get-Counter take only the local
# ones), and one long-lived process samples for well under a millisecond a second (a WMI query costs about 280 ms).
param([int]$IntervalMs = 1000)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WeedCpuClockPdh {
  // A null data source is the live counters (PowerShell would pass "" for a null string: a log file of that name).
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] public static extern int PdhOpenQueryW(IntPtr src, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] public static extern int PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] public static extern int PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)] public static extern int PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint bytes, out uint count, IntPtr items);
  const uint DOUBLE_NOCAP100 = 0x00000200 | 0x00008000;
  // The largest valid value across a counter's instances (PDH_FMT_COUNTERVALUE_ITEM_W: name pointer, status, double).
  public static double Max(IntPtr counter) {
    uint bytes = 0, count = 0;
    PdhGetFormattedCounterArrayW(counter, DOUBLE_NOCAP100, ref bytes, out count, IntPtr.Zero);
    if (bytes == 0) return double.NaN;
    IntPtr buf = Marshal.AllocHGlobal((int)bytes);
    try {
      if (PdhGetFormattedCounterArrayW(counter, DOUBLE_NOCAP100, ref bytes, out count, buf) != 0) return double.NaN;
      int stride = IntPtr.Size + 16;
      double best = double.NaN;
      for (int i = 0; i < count; i++) {
        IntPtr item = IntPtr.Add(buf, i * stride + IntPtr.Size);
        if (Marshal.ReadInt32(item) != 0) continue;
        double v = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(IntPtr.Add(item, 8)));
        if (double.IsNaN(best) || v > best) best = v;
      }
      return best;
    } finally { Marshal.FreeHGlobal(buf); }
  }
}
'@

$query = [IntPtr]::Zero
if ([WeedCpuClockPdh]::PdhOpenQueryW([IntPtr]::Zero, [IntPtr]::Zero, [ref]$query) -ne 0) { exit 1 }
$clock = [IntPtr]::Zero
$zone = [IntPtr]::Zero
if ([WeedCpuClockPdh]::PdhAddEnglishCounterW($query, '\Processor Information(_Total)\% Processor Performance', [IntPtr]::Zero, [ref]$clock) -ne 0) { exit 2 }
$hasZone = [WeedCpuClockPdh]::PdhAddEnglishCounterW($query, '\Thermal Zone Information(*)\High Precision Temperature', [IntPtr]::Zero, [ref]$zone) -eq 0
[void][WeedCpuClockPdh]::PdhCollectQueryData($query)
$inv = [cultureinfo]::InvariantCulture
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
for (;;) {
  Start-Sleep -Milliseconds $IntervalMs
  if ([WeedCpuClockPdh]::PdhCollectQueryData($query) -ne 0) { continue }
  $pct = [WeedCpuClockPdh]::Max($clock)
  $temp = [double]::NaN
  if ($hasZone) { $temp = [WeedCpuClockPdh]::Max($zone) / 10 - 273.15 }
  $ms = [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds
  $line = '{0} {1} {2}' -f $ms, $pct.ToString('F1', $inv), $temp.ToString('F1', $inv)
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
