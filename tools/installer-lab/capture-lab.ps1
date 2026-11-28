# Real-screen capture of the running lab installer.
# PrintWindow has been giving blank/stale frames while NSIS sits in the instfiles page,
# so this BitBlts the window rect off the screen DC instead.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/capture-lab.ps1 -WaitSec 9
param(
  [int]$WaitSec = 9,
  [string]$Exe = "",
  [int]$Index = 0
)

$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($Exe -eq "") { $Exe = Join-Path $lab 'out\lab.exe' }
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Join-Path $lab 'WinEnum.cs') -ReferencedAssemblies 'System.Drawing'

# Windows PowerShell 默认按 DPI unaware 跑，GetWindowRect 与 CopyFromScreen 拿到的是系统虚拟化后
# 的一半坐标：200% 屏上 1240x712 的窗口只会截回一张 620x356 的缩小图，档位发糊、圆角被抹平都看不出来。
# 必须在建任何窗口和 DC 之前声明成 system DPI aware，截到的才是屏幕上真实的那一块。
[void][WinEnum]::SetProcessDPIAware()

$p = Start-Process -FilePath $Exe -PassThru
Start-Sleep -Seconds $WaitSec
$p.Refresh()
$pid32 = [uint32]$p.Id
$wins = [WinEnum]::ForPid($pid32)
Write-Host ("windows for pid {0}: {1}" -f $pid32, $wins.Length)
foreach ($w in $wins) {
  $r = New-Object WinEnum+RECT
  [void][WinEnum]::GetWindowRect($w, [ref]$r)
  $sb = New-Object System.Text.StringBuilder 256
  [void][WinEnum]::GetWindowText($w, $sb, 256)
  Write-Host ("hwnd={0} rect=({1},{2})-({3},{4}) dpi={5} txt={6}" -f $w, $r.Left, $r.Top, $r.Right, $r.Bottom, [WinEnum]::GetDpiForWindow($w), $sb.ToString())
}
if ($wins.Length -le $Index) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; throw "no window at index $Index" }
$h = $wins[$Index]
# the installer can sit behind the editor; CopyFromScreen only sees what is actually on top
[void][WinEnum]::ShowWindow($h, 5)
[void][WinEnum]::BringWindowToTop($h)
[void][WinEnum]::SetForegroundWindow($h)
# 前台锁定会拒绝 SetForegroundWindow，TopMost 不会——没有这一步，BitBlt 截到的是压在上面的 IDE 窗口
[void][WinEnum]::SetWindowPos($h, [WinEnum]::HWND_TOPMOST, 0, 0, 0, 0, ([WinEnum]::SWP_NOMOVE -bor [WinEnum]::SWP_NOSIZE -bor [WinEnum]::SWP_SHOWWINDOW))
Start-Sleep -Milliseconds 600
$rc = New-Object WinEnum+RECT
[void][WinEnum]::GetWindowRect($h, [ref]$rc)
$w = $rc.Right - $rc.Left
$hh = $rc.Bottom - $rc.Top
Write-Host ("capture rect w=$w h=$hh at " + $rc.Left + "," + $rc.Top)
$bmp = New-Object System.Drawing.Bitmap ($w, $hh)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rc.Left, $rc.Top, 0, 0, (New-Object System.Drawing.Size ($w, $hh)))
$png = Join-Path $lab ("out\screen-{0:d2}.png" -f $Index)
$bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Host ("saved $png ($w x $hh)")

# 第二条通道：PrintWindow 直接向窗口要内容，与被谁压着、被屏幕边缘裁掉都无关。
# 两条都留着，读数不一致时才知道该信哪条（BitBlt 会连压在上面的 IDE 一起截进来）。
$bmp2 = New-Object System.Drawing.Bitmap ($w, $hh)
$g2 = [System.Drawing.Graphics]::FromImage($bmp2)
$g2.Clear([System.Drawing.Color]::Magenta)
$hdc2 = $g2.GetHdc()
$ok = [WinEnum]::PrintWindow($h, $hdc2, [WinEnum]::PW_RENDERFULLCONTENT)
$g2.ReleaseHdc($hdc2)
$png2 = Join-Path $lab ("out\printwin-{0:d2}.png" -f $Index)
$bmp2.Save($png2, [System.Drawing.Imaging.ImageFormat]::Png)
$g2.Dispose(); $bmp2.Dispose()
Write-Host ("saved $png2 (PrintWindow=$ok)")
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
