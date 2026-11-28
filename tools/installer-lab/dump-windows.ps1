# 从进程外面看 NSIS 安装器的窗口树：顶层窗口 + 子控件的类名/文本/矩形。
# 探针脚本自己写日志够不着的状态（比如卡在哪个页面），用这个补。
param(
  [string]$Exe = 'out\pagechain2.exe',
  [int]$WaitSec = 12,
  [switch]$Kill
)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$exePath = Join-Path $here $Exe
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;

public class WinDump {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumWindowsProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  public static uint Target;
  public static StringBuilder Report = new StringBuilder();

  public static void Run(uint pid) {
    Target = pid;
    Report.Length = 0;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != Target) return true;
      Dump(h, 0);
      EnumChildWindows(h, delegate(IntPtr c, IntPtr l2) { Dump(c, 1); return true; }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
  }

  static void Dump(IntPtr h, int top) {
    StringBuilder cls = new StringBuilder(256); GetClassName(h, cls, 256);
    StringBuilder txt = new StringBuilder(512); GetWindowText(h, txt, 512);
    RECT r; GetWindowRect(h, out r);
    Report.AppendLine(string.Format("{0} hwnd={1} vis={2} id={3} cls={4} txt={5} rect={6}x{7}@{8},{9}",
      top == 0 ? "TOP " : "  child", h, IsWindowVisible(h), GetDlgCtrlID(h), cls, txt,
      r.Right - r.Left, r.Bottom - r.Top, r.Left, r.Top));
  }

  public static string Out { get { return Report.ToString(); } }

  public static string Shot(IntPtr h, string file) {
    RECT r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty";
    using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      IntPtr hdc = g.GetHdc();
      bool ok = PrintWindow(h, hdc, 2);
      g.ReleaseHdc(hdc);
      b.Save(file, ImageFormat.Png);
      return (ok ? "shot " : "printwindow-fail ") + w + "x" + hh;
    }
  }
}
"@
$log = Join-Path $here 'out\pagechain.log'
Remove-Item $log -ErrorAction SilentlyContinue
$p = Start-Process -FilePath $exePath -PassThru
Start-Sleep -Seconds $WaitSec
[WinDump]::Run([uint32]$p.Id)
Write-Host "== windows of pid $($p.Id) =="
Write-Host ([WinDump]::Out)
$top = $p.MainWindowHandle
if ($top -ne [IntPtr]::Zero) { Write-Host ("shot : " + [WinDump]::Shot($top, (Join-Path $here 'out\pagedump.png'))) }
if (Test-Path $log) { Write-Host "== log =="; Get-Content $log | Write-Host }
if ($Kill) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
