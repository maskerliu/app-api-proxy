# Per-window PrintWindow capture for the lab installer.
# The screen copy is useless when the editor covers the installer and SetForegroundWindow is denied,
# and PrintWindow on the top-level window came back grey while the DOM said every child was visible.
# So capture each #32770 dialog (the nsDialogs skin layers and the native nested pages) on its own.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/capture-child.ps1 -WaitSec 9
param(
  [int]$WaitSec = 9,
  [string]$Exe = "",
  [string]$Prefix = "child",
  [switch]$All,
  [switch]$Blt,
  [int]$ClickX = 0,
  [int]$ClickY = 0,
  [switch]$RealClick
)

$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($Exe -eq "") { $Exe = Join-Path $lab 'out\lab.exe' }
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
public class ChildShot {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnableWindow(IntPtr h, bool enable);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, IntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("user32.dll")] public static extern bool SwitchToThisWindow(IntPtr h, bool alt);
  [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dst, int x, int y, int w, int hh, IntPtr src, int sx, int sy, uint op);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);

  // SetForegroundWindow 在这个会话里被拒，SwitchToThisWindow 也叫不动别的程序的窗口，
  // 但 TOPMOST 不需要前台权限：临时把被测窗口提到最顶，抓完再撤
  public static string Topmost(IntPtr h, bool on) {
    IntPtr after = on ? new IntPtr(-1) : new IntPtr(-2);   // HWND_TOPMOST / HWND_NOTOPMOST
    bool ok = SetWindowPos(h, after, 0, 0, 0, 0, 0x0013);
    return (ok ? "topmost " : "topmost-fail ") + on;
  }

  // 屏幕真值：CopyFromScreen 抓窗口矩形那块桌面。PrintWindow/BitBlt 都可能是旧帧，桌面不会
  public static string ScreenOf(IntPtr h, string file) {    RECT r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty";
    using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      g.CopyFromScreen(r.Left, r.Top, 0, 0, b.Size);
      b.Save(file, ImageFormat.Png);
    }
    return "screen " + w + "x" + hh + " @" + r.Left + "," + r.Top;
  }

  public static string Blt(IntPtr h, string file) {
    RECT r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty";
    IntPtr src = GetWindowDC(h);
    if (src == IntPtr.Zero) return "no-window-dc";
    try {
      using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
      using (Graphics g = Graphics.FromImage(b)) {
        IntPtr dst = g.GetHdc();
        bool ok = BitBlt(dst, 0, 0, w, hh, src, 0, 0, 0x00CC0020);
        g.ReleaseHdc(dst);
        b.Save(file, ImageFormat.Png);
        return (ok ? "blt " : "bitblt-fail ") + w + "x" + hh;
      }
    } finally { ReleaseDC(h, src); }
  }

  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  public static IntPtr TopForPid(uint target) {    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == target && IsWindowVisible(h)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static string Info(IntPtr h) {
    RECT r; GetWindowRect(h, out r);
    StringBuilder cls = new StringBuilder(128); GetClassName(h, cls, 128);
    StringBuilder txt = new StringBuilder(256); GetWindowText(h, txt, 256);
    return string.Format("cls={0} txt={1} rect=({2},{3})-({4},{5}) size={6}x{7} vis={8}",
      cls, txt, r.Left, r.Top, r.Right, r.Bottom, r.Right - r.Left, r.Bottom - r.Top, IsWindowVisible(h));
  }

  public static string Save(IntPtr h, string file, uint flags) {    RECT r; if (!GetWindowRect(h, out r)) return "no-rect";
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w <= 0 || hh <= 0) return "empty " + w + "x" + hh;
    using (Bitmap b = new Bitmap(w, hh, PixelFormat.Format32bppArgb))
    using (Graphics g = Graphics.FromImage(b)) {
      IntPtr hdc = g.GetHdc();
      bool ok = PrintWindow(h, hdc, flags);
      g.ReleaseHdc(hdc);
      b.Save(file, ImageFormat.Png);
      return (ok ? "ok " : "fail ") + w + "x" + hh;
    }
  }

  public static IntPtr[] Dialogs(IntPtr top) {
    System.Collections.Generic.List<IntPtr> list = new System.Collections.Generic.List<IntPtr>();
    EnumChildWindows(top, (h, l) => {
      StringBuilder cls = new StringBuilder(64); GetClassName(h, cls, 64);
      if (cls.ToString() == "#32770") list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }

  // EnumChildWindows walks in Z-order, topmost first — the index is the stacking order
  public static IntPtr[] Children(IntPtr top) {
    System.Collections.Generic.List<IntPtr> list = new System.Collections.Generic.List<IntPtr>();
    EnumChildWindows(top, (h, l) => { list.Add(h); return true; }, IntPtr.Zero);
    return list.ToArray();
  }

  public static string ZInfo(IntPtr h) {
    IntPtr prev = GetWindow(h, 2);   // GW_HWNDPREV
    IntPtr next = GetWindow(h, 3);   // GW_HWNDNEXT
    return string.Format("prev={0} next={1}", prev.ToInt64(), next.ToInt64());
  }

  // 把「点击」投递给落在指定客户区位置的那枚可见控件，验改造过的控件还认不认点击。
  // 按真实命中测试的规矩来：Button 直接 BM_CLICK；STATIC 只有带 SS_NOTIFY 才算可点，
  // 不带的对鼠标是透明的（HTTRANSPARENT），点击会穿到 Z 序里它下面的兄弟身上。
  // EnumChildWindows 本身就是按 Z 序自顶向下走的，所以第一个命中的就是真鼠标会撞上的那枚。
  public static string ClickAt(IntPtr top, int relX, int relY) {
    RECT tr; if (!GetWindowRect(top, out tr)) return "no-top-rect";
    int sx = tr.Left + relX, sy = tr.Top + relY;
    IntPtr hit = IntPtr.Zero; string hitCls = "";
    EnumChildWindows(top, (h, l) => {
      StringBuilder cls = new StringBuilder(64); GetClassName(h, cls, 64);
      string c = cls.ToString();
      if (!IsWindowVisible(h)) return true;
      bool clickable = c == "Button";
      if (c == "Static") clickable = (GetWindowLong(h, -16) & 0x0100) != 0;   // SS_NOTIFY
      if (!clickable) return true;
      RECT r; GetWindowRect(h, out r);
      if (sx >= r.Left && sx < r.Right && sy >= r.Top && sy < r.Bottom) { hit = h; hitCls = c; return false; }
      return true;
    }, IntPtr.Zero);
    if (hit == IntPtr.Zero) return "nothing-clickable-at";
    if (hitCls == "Button") {
      // 完成态里 NSIS 会把 Cancel 禁掉，禁用按钮上的 BM_CLICK 什么也不发。
      // 这里先解禁再点，测的是「NSIS 认不认这条 IDCANCEL」，不是按钮本来该不该可用
      EnableWindow(hit, true);
      SendMessage(hit, 0x00F5, IntPtr.Zero, IntPtr.Zero);   // BM_CLICK
      return "bm-clicked " + hit.ToInt64();
    }
    int id = GetWindowLong(hit, -12);   // GWL_ID：裸建控件能干活全靠这个编号是 IDOK / IDCANCEL
    SendMessage(GetParent(hit), 0x0111, new IntPtr(id & 0xFFFF), hit);   // WM_COMMAND + STN_CLICKED(0)
    return "stn-clicked id=" + id + " hwnd=" + hit.ToInt64();
  }

  // 真鼠标点击：先确认那一点上确实是本进程的窗口（别的程序盖在上面就不点，免得把点击打到别人的界面）
  public static string RealClick(IntPtr top, int relX, int relY) {
    RECT tr; if (!GetWindowRect(top, out tr)) return "no-top-rect";
    POINT pt = new POINT(); pt.X = tr.Left + relX; pt.Y = tr.Top + relY;
    IntPtr hit = WindowFromPoint(pt);
    IntPtr root = GetAncestor(hit, 2);   // GA_ROOT
    if (root != top) return "occluded hit=" + hit.ToInt64();
    SetCursorPos(pt.X, pt.Y);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);   // LEFTDOWN
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);   // LEFTUP
    return string.Format("real-click at {0},{1} hit={2}", pt.X, pt.Y, hit.ToInt64());
  }
}
"@

$p = Start-Process -FilePath $Exe -PassThru
Start-Sleep -Seconds $WaitSec
$p.Refresh()
$top = [ChildShot]::TopForPid([uint32]$p.Id)
Write-Host ("top hwnd={0} {1}" -f $top, [ChildShot]::Info($top))
Write-Host ("top print: " + [ChildShot]::Save($top, (Join-Path $lab ("out\$Prefix-top.png")), 2))
if ($Blt) {
  # 先提到最顶再抓桌面：PrintWindow/BitBlt 拿到的可能是页面切换前的旧帧，只有桌面像素骗不了人
  Write-Host ([ChildShot]::Topmost($top, $true))
  Start-Sleep -Milliseconds 500
  Write-Host ("top screen: " + [ChildShot]::ScreenOf($top, (Join-Path $lab ("out\$Prefix-scr.png"))))
  Write-Host ("top blt: " + [ChildShot]::Blt($top, (Join-Path $lab ("out\$Prefix-blt.png"))))
  Write-Host ([ChildShot]::Topmost($top, $false))
}
$i = 0
foreach ($d in [ChildShot]::Dialogs($top)) {
  $i++
  Write-Host ("dialog {0} hwnd={1} {2}" -f $i, $d, [ChildShot]::Info($d))
  Write-Host ("  print: " + [ChildShot]::Save($d, (Join-Path $lab ("out\$Prefix-$i" + ".png")), 2))
}
Write-Host ("dialogs scanned=$i")
if ($All) {
  # 皮肤层里的控件到底是「被销毁了」还是「活着但没画」，只有把主窗口的全部子窗口按 Z 序摊开才看得出来
  $k = 0
  foreach ($c in [ChildShot]::Children($top)) {
    $k++
    Write-Host ("z{0:d2} hwnd={1} {2} {3}" -f $k, $c, [ChildShot]::Info($c), [ChildShot]::ZInfo($c))
  }
  Write-Host ("children scanned=$k")
}
if ($ClickX -gt 0) {
  # 先看清活着的东西，再点一下，然后重数一遍：页面有没有因此前进，看的就是第二次枚举里多出来的那层
  if ($RealClick) { Write-Host ("click: " + [ChildShot]::RealClick($top, $ClickX, $ClickY)) }
  else { Write-Host ("click: " + [ChildShot]::ClickAt($top, $ClickX, $ClickY)) }
  Start-Sleep -Seconds 2
  $p.Refresh()
  if ($p.HasExited) { Write-Host ("after click: exited code=0x{0:X8}" -f $p.ExitCode) }
  else {
    $t2 = [ChildShot]::TopForPid([uint32]$p.Id)
    Write-Host ("after click top={0} {1}" -f $t2, [ChildShot]::Info($t2))
    $n = 0
    foreach ($c in [ChildShot]::Children($t2)) {
      $n++
      Write-Host ("z{0:d2} hwnd={1} {2}" -f $n, $c, [ChildShot]::Info($c))
    }
  }
}
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
