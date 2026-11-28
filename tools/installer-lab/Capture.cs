using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

// 抓取安装向导窗口的两条通道，都在这里做完，PowerShell 侧只留一次方法调用。
//
// 为什么要两条：BitBlt（CopyFromScreen）截的是「屏幕上这一块」，谁压在上面就截到谁——
// 从 IDE 里起脚本时 SetForegroundWindow 被前台锁定拒绝，截回来的一直是 IDE 自己的窗口，
// 而读数看着像一张正常截图，最容易骗过的就是这种假信号。PrintWindow 是向窗口本身要内容，
// 与遮挡无关，代价是个别自绘控件可能画不全，所以两条都出、对着看。
//
// 调用方（Windows PowerShell）本身是 DPI unaware：GetWindowRect 与 CopyFromScreen 拿到的坐标
// 被系统虚拟化过，200% 屏上 1240x712 的窗口在这里是 620x356，图是等比缩小回来的。
// 几何读数因此仍按 1 设计像素=1 图像像素成立，但字与图的锐利度不能靠这张图判断，
// 那一条只能看 GetDpiForWindow 的返回值（192 说明皮肤真按 200% 档出的图，没被系统拉伸）。
public class Cap {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);

  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_SHOWWINDOW = 0x40, PW_RENDERFULLCONTENT = 0x2;

  public static string Run(IntPtr h, string bitBltPath, string printWinPath) {
    StringBuilder log = new StringBuilder();
    RECT r0;
    GetWindowRect(h, out r0);
    uint selfDpi = GetDpiForWindow(h);

    bool top = SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);

    // 谁真的压在这块屏幕区域上：拿窗口中心点反查，句柄不等于目标就说明 BitBlt 那张不可信
    IntPtr at = WindowFromPoint(new Point((r0.Left + r0.Right) / 2, (r0.Top + r0.Bottom) / 2));
    uint ownerPid;
    GetWindowThreadProcessId(at, out ownerPid);
    uint selfPid;
    GetWindowThreadProcessId(h, out selfPid);

    RECT r;
    GetWindowRect(h, out r);
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    log.AppendLine("rect=(" + r.Left + "," + r.Top + ")-(" + r.Right + "," + r.Bottom + ") size=" + w + "x" + hh);
    log.AppendLine("dpiOfWindow=" + selfDpi + " topMostSet=" + top);
    log.AppendLine("windowFromCenter=" + at + " pid=" + ownerPid + " (target pid=" + selfPid + ", 相等才说明目标在最上面)");

    if (w > 0 && hh > 0) {
      using (Bitmap b1 = new Bitmap(w, hh)) {
        using (Graphics g1 = Graphics.FromImage(b1)) {
          g1.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(w, hh));
        }
        b1.Save(bitBltPath, ImageFormat.Png);
      }
      log.AppendLine("saved " + bitBltPath);

      // 底色涂成品红：PrintWindow 画不全时留下的就是大片品红，不会被误读成「界面是白的」
      bool ok = false;
      using (Bitmap b2 = new Bitmap(w, hh)) {
        using (Graphics g2 = Graphics.FromImage(b2)) {
          g2.Clear(Color.Magenta);
          IntPtr hdc = g2.GetHdc();
          ok = PrintWindow(h, hdc, PW_RENDERFULLCONTENT);
          g2.ReleaseHdc(hdc);
        }
        b2.Save(printWinPath, ImageFormat.Png);
      }
      log.AppendLine("saved " + printWinPath + " (PrintWindow=" + ok + ")");
    }
    return log.ToString();
  }
}
