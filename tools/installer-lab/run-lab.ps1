# NSIS 皮肤探针的一键回路：编译 → 运行 → 逐张截图 → 吐日志。
# 不经过 electron-builder，改一行 lab.nsi 十几秒就能看到像素。
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/run-lab.ps1
param(
  [int]$Shots = 26,
  [int]$EveryMs = 900,
  [switch]$BuildOnly,
  [switch]$Keep
)

$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent $MyInvocation.MyCommand.Path
$cache = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache'
$makensis = Get-ChildItem -Path $cache -Filter makensis.exe -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match 'nsis-3\.0\.4\.1' } | Select-Object -First 1
if ($null -eq $makensis) { throw '找不到缓存里的 makensis.exe（先跑一次 yarn pkg 让 electron-builder 下载）' }
$nsisRoot = $makensis.DirectoryName
$resRoot = Get-ChildItem -Path $cache -Directory -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match 'nsis-resources-3\.4\.1' -and (Test-Path (Join-Path $_.FullName 'plugins\x86-unicode')) } |
  Select-Object -First 1

$outDir = Join-Path $lab 'out'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$exe = Join-Path $outDir 'lab.exe'
$log = Join-Path $outDir 'lab.log'
Remove-Item $exe, $log -ErrorAction SilentlyContinue

# 参数对齐 electron-builder 的 executeMakensis：-WX（警告即错）+ UTF8 输入；
# 插件目录走脚本里的 !addplugindir（-XAddPluginDir 不是合法编译命令），资源插件目录用 define 传进去
$nsisArgs = @('-WX', '-INPUTCHARSET', 'UTF8', "-XOutFile $exe")
if ($null -ne $resRoot) { $nsisArgs += "-DLAB_RES_PLUGINS=$(Join-Path $resRoot.FullName 'plugins\x86-unicode')" }
$nsisArgs += (Join-Path $lab 'lab.nsi')

Push-Location $lab
try {
  Write-Host "== makensis =="
  & $makensis.FullName @nsisArgs
  if ($LASTEXITCODE -ne 0) { throw "makensis 退出码 $LASTEXITCODE" }
} finally { Pop-Location }
Write-Host "== built $exe =="
if ($BuildOnly) { return }

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public class Shot {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static string Save(IntPtr h, string file) {
    RECT r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty " + w + "x" + hh;
    using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      IntPtr hdc = g.GetHdc();
      bool ok = PrintWindow(h, hdc, 2);
      g.ReleaseHdc(hdc);
      b.Save(file, ImageFormat.Png);
      return (ok ? "shot " : "printwindow-fail ") + w + "x" + hh + " vis=" + IsWindowVisible(h);
    }
  }
}
"@

Write-Host "== run =="
$p = Start-Process -FilePath $exe -PassThru
$exitCode = $null
for ($i = 1; $i -le $Shots; $i++) {
  if ($p.WaitForExit(0)) {
    $p.WaitForExit()
    $exitCode = $p.ExitCode
    Write-Host "process exited before shot $i with code 0x$('{0:X8}' -f $exitCode)"
    break
  }
  Start-Sleep -Milliseconds $EveryMs
  $p.Refresh()
  $h = $p.MainWindowHandle
  $file = Join-Path $outDir ("shot-{0:d2}.png" -f $i)
  if ($h -eq [IntPtr]::Zero) { Write-Host "shot $i : no window handle"; continue }
  Write-Host ("shot $i : " + [Shot]::Save($h, $file))
}
if (-not $Keep) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
if ($null -eq $exitCode -and $p.WaitForExit(3000)) {
  Write-Host ("== exit code 0x{0:X8} ==" -f $p.ExitCode)
}

Write-Host "== log =="
if (Test-Path $log) { Get-Content $log | Write-Host } else { Write-Host "no log at $log" }
Write-Host "== out: $outDir =="
