# 跑最小复现：起进程、等若干秒、杀掉、把日志吐出来。
param([int]$WaitSec = 8, [switch]$Shot)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $here 'out\pagechain2.exe'
$log = Join-Path $here 'out\pagechain.log'
Remove-Item $log -ErrorAction SilentlyContinue
$p = Start-Process -FilePath $exe -PassThru
if ($Shot) {
  Add-Type -AssemblyName System.Drawing
  Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public class Shot2 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT2 r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT2 { public int Left, Top, Right, Bottom; }
  public static string Save(IntPtr h, string file) {
    RECT2 r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty " + w + "x" + hh;
    using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      IntPtr hdc = g.GetHdc();
      bool ok = PrintWindow(h, hdc, 2);
      g.ReleaseHdc(hdc);
      if (!ok) { g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, hh)); ok = true; }
      b.Save(file, ImageFormat.Png);
      return (ok ? "shot " : "printwindow-fail ") + w + "x" + hh;
    }
  }
}
"@
}
Start-Sleep -Seconds $WaitSec
if ($Shot -and -not $p.WaitForExit(0) -and $p.MainWindowHandle -ne [IntPtr]::Zero) {
  Write-Host ("final shot : " + [Shot2]::Save($p.MainWindowHandle, (Join-Path $here 'out\pagechain.png')))
}
if (-not $p.WaitForExit(0)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Write-Host 'killed' }
else { Write-Host ("exited 0x{0:X8}" -f $p.ExitCode) }
if (Test-Path $log) { Get-Content $log | Write-Host } else { Write-Host 'no log' }
