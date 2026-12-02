# AppApiProxy 单窗口无边框安装向导（皮肤层）—— 由 build/installer.nsi 在 addLangs 之后 include。
#
# 这一页替代的是模板的 assistedInstaller.nsh 页面链（欢迎页 / 安装模式三选一页 / 目录页 / 安装页 / 完成页），
# 解包、注册表、快捷方式、旧版本卸载与 --updated /S --force-run /D= 契约都还在 installer.nsi 与 installSection.nsh 里，
# 只有「页面」换了。initMultiUser 在本文件里自带一份（模板那份写在 assistedInstaller.nsh 末尾，我们不再 include 它）。
#
# 六条从探针（tools/installer-lab/lab.nsi，T1–T9）里踩出来的硬规矩，改这个文件前先读：
#   1. 主窗口默认没有 WS_CLIPCHILDREN，皮肤层与原生控件互不裁剪会互相糊掉（文字就是这么没的）；
#      每枚自建的子窗口还要带 WS_CLIPSIBLINGS，新建的控件默认落在兄弟 Z 序底部，要显式提到最前。
#   2. 完成态不能另起一张 nsDialogs 自定义页（会崩在 0xC000041D）：nsDialogs 建的控件在 instfiles
#      进入完成态那刻被整体销毁，定时器跟着死。完成态只能在 instfiles 的离开函数里裸建 Win32 子窗口原地画。
#      完成态还想跑定时器（hover）时，要在离开函数末尾把插件手里那个待销毁的句柄换成一张空对话框
#      （见 WizInstLeave），让安装页容器与它身上的 WizHoverTick 活过去；换之前必须把主窗口的 DLGPROC
#      还原成 NSIS 自己的，否则 Create 会把 ParentProc 存成「上一层」，下一条消息就自我递归。
#   3. 没有回调插件能子类化任意窗口，所以「按钮」用裸建 SS_NOTIFY STATIC + 控件 id=IDOK/IDCANCEL，
#      借主对话框的 WM_COMMAND 干活（NSIS 只认 LOWORD(wParam)，不校验点击出自哪枚控件）。
#      反过来，需要执行脚本代码的控件（更改 / 安装模式 / 最小化 / 拖动）必须留在 nsDialogs 层，
#      那里才有 ${NSD_OnClick}。而 nsDialogs 建的 BUTTON 加 BS_BITMAP 在开了视觉主题的机器上会被
#      按钮自绘盖掉，实测渲成一整块空灰框——贴图按钮只能是裸建 STATIC。
#   4. 贴在贴图上的文字 STATIC 会带一块 COLOR_BTNFACE 灰底（对话框过程替 WM_CTLCOLORSTATIC 回的，
#      换类画刷无效）。SetCtlColors 把控件自己的背景填成它底下那块贴图的颜色即可，参数是 0xRRGGBB；
#      而 PBM_SETBARCOLOR 要的是 COLORREF，那是 0x00BBGGRR，两处顺序相反，别抄同一个数。
#   5. 原生控件与原生页不是「藏起来」就完事：Section 一跑完 NSIS 会把向导按钮、品牌行与 MUI 页头
#      重新显示回来，嵌套的安装页 #32770 在 Section 一开始就自己摆回 (0,0) 并显示真进度。
#      它们的 id 还散在 1..4 / 1000..1017 / 1028 / 1034..1046 / 1256 几段里，逐段列必漏，所以统一走
#      WizSweepNative：按句柄白名单扫掉主窗口下所有不属于皮肤层的子窗口，局部再靠定时器一直扫。
#   6. System::Call 里 `i rN` 取的是插件自己缓存的上一次输出寄存器，不是当前的 $N——传句柄一律写 `i $N`。
#      字符串里反斜杠紧挨 $ 会被当转义（"$PLUGINSDIR\$2" 变量不展开），拼路径只能用正斜杠；
#      SendMessage 的 WM_SETTEXT 必须带 STR: 前缀。
#
# 尺寸单源：WIZ_* 是设计像素，只有 WizLayout 一处把它们乘 DPI 再除 96（截断取整），页面函数只读换算结果，
# 不要再拿设计像素去和已换算的值做加减（那样只在 100% DPI 下碰巧对得上）。
# 几何必须与 tools/gen-installer-art.cjs 里 LOGO / BTN_PRIMARY / BTN_CLOSE / BTN_MIN / RADIO 一一对应：NSIS 不校验
# 贴图与控件是否吻合，错了只会表现为拉伸或裁切，所以两边要同改。
# 贴图不缩放（Static 的 SS_REALSIZECONTROL 是整窗拉伸，位图只有一倍图时字和边一起糊），所以素材按
# DPI 档各出一组，WizLayout 把窗口 DPI 夹到最近的档、几何与贴图用同一档算——档位表两边同改，
# 这边是 WizLayout 的分段阈值，那边是 SKIN_STEPS。
# 每枚按钮出常态 / -hover / -down 三张（配色与 WIZ_BG_PRIMARY*、生成器的 BLUE_HOVER / BLUE_DOWN 同源）：
# 贴图静态不是 BUTTON 类，没有系统的悬停与按下态，只能靠 WizHoverTick 轮询光标自己换图。
# 探针验过像素与点击链路；本机 360 拦住了新编译的 NSIS 包，150% DPI 与真机手感仍待 yarn pkg 后目测。
# 编译期自查：tools/installer-lab/check-skin.ps1 用同一个 makensis 把本文件单独过一遍语法，
# check-installer.ps1 再把 installer.nsi 整脚本（含本文件）按 builder 的 define/flags/addLangs
# 契约编一遍（builder 传 -WX -INPUTCHARSET UTF8，中文字面量按 UTF-8 读，不需要 BOM）。

!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "nsDialogs.nsh"
!include "StrContains.nsh"

# ---- 几何（设计像素）----
!define /ifndef WIZ_W 620
# 高度是倒推的：色带 170 + 带底到「安装到」那一行留 30（与 WIZ_PAD 同量级）+ 那一行往下到窗口底 156
!define /ifndef WIZ_H 310
!define /ifndef WIZ_BAND 124
!define /ifndef WIZ_FOOTER 64
!define /ifndef WIZ_PAD 28
!define /ifndef WIZ_GAP 8
# logo 的位置与边长，与 tools/gen-installer-art.cjs 的 LOGO.size 同源（底色是品牌带色，见那边的 drawLogo）。
# 拖动条必须从 logo 右边缘起：它有一层不透明色带底刷（见 WizSkinBase），压上去就会把 logo 刷掉半截。
!define /ifndef WIZ_LOGO_X 28
!define /ifndef WIZ_LOGO_Y 28
!define /ifndef WIZ_LOGO_W 64
!define /ifndef WIZ_HEAD_X 110
!define /ifndef WIZ_HEAD_Y 46
!define /ifndef WIZ_HEAD_H 34
!define /ifndef WIZ_SUB_Y 84
!define /ifndef WIZ_BTN_W 150
!define /ifndef WIZ_BTN_H 40
!define /ifndef WIZ_BTN_BOTTOM 52      ; 主按钮顶边到窗口底边
!define /ifndef WIZ_CLOSE 32
!define /ifndef WIZ_TOP_Y 8
!define /ifndef WIZ_DRAG_H 56
!define /ifndef WIZ_ROW_H 22
!define /ifndef WIZ_LABEL_BOTTOM 156   ; 「安装到」那一行
!define /ifndef WIZ_EDIT_BOTTOM 128
!define /ifndef WIZ_EDIT_H 26
!define /ifndef WIZ_BROWSE_W 96
!define /ifndef WIZ_RADIO_BOTTOM 94
!define /ifndef WIZ_RADIO_W 150
!define /ifndef WIZ_RADIO_DOT 14        ; 圆点贴图边长，与 gen-installer-art.cjs 的 RADIO.size 同源
!define /ifndef WIZ_RADIO_GAP 6         ; 圆点右缘到文字左缘
!define /ifndef WIZ_BAR_BOTTOM 130     ; 进度条（安装态与完成态共用同一行）
!define /ifndef WIZ_BAR_H 14
!define /ifndef WIZ_PCT_W 60
!define /ifndef WIZ_STATUS_BOTTOM 100
!define /ifndef WIZ_RADIUS 12
!define /ifndef WIZ_FONT_BODY 13
!define /ifndef WIZ_FONT_HEAD 24
!define /ifndef WIZ_TIMER_MS 200
# hover / 按下态靠轮询，80ms 的手感就够；再密只是白烧 CPU，而且定时器在 Section 期间也照样在跑
!define /ifndef WIZ_HOVER_MS 80

# ---- 配色 ----
!define WIZ_C_TEXT 0x202020
!define WIZ_C_ON_PRIMARY 0xFFFFFF
!define WIZ_BG_BAND 0x00EAF4FE
!define WIZ_BG_WHITE 0x00FFFFFF
# 页脚与带下发丝线，与 gen-installer-art.cjs 的 FOOTER_BG / HAIRLINE 同色（原来烘在整窗底图里）
!define WIZ_BG_FOOTER 0x00F7F8FA
!define WIZ_C_HAIRLINE 0x00E8EAED
!define WIZ_BG_PRIMARY 0x001989FA
# 主按钮的 hover / 按下底色，与 gen-installer-art.cjs 的 BLUE_HOVER / BLUE_DOWN 同色。
# 贴在按钮上的那行字用 SetCtlColors 另画背景，换图时必须一起换，否则字会留一条旧色底。
!define WIZ_BG_PRIMARY_HOVER 0x003D9DFB
!define WIZ_BG_PRIMARY_DOWN 0x000F6FD4
# 进度条填充色是 COLORREF（0x00BBGGRR），同一个蓝要写成这样
!define WIZ_BAR_COLORREF 0x00FA8919

# ---- Win32 常量（NSIS 未定义的那些）----
!define WIZ_GWL_STYLE -16
!define WIZ_GWL_EXSTYLE -20
# 对话框自己的窗口过程存在 DWLP_DLGPROC 上（= DWLP_MSGRESULT + sizeof(LRESULT)，x86 下是 4），
# nsDialogs 就是用这个位置把主窗口的过程换成自己的 ParentProc，完成态要按同一个位置换回来
!define WIZ_DWLP_DLGPROC 4
!define WIZ_WS_FRAME 0x00C40000          ; WS_CAPTION | WS_THICKFRAME
!define WIZ_WS_CLIP_CHILD 0x02000000     ; WS_CLIPCHILDREN
!define WIZ_WS_CLIP_SIB 0x04000000       ; WS_CLIPSIBLINGS
!define WIZ_WS_EX_EDGE 0x00000301        ; WS_EX_DLGMODALFRAME | WS_EX_CLIENTEDGE | WS_EX_WINDOWEDGE
!define WIZ_SWP_FRAMECHANGED 0x0020
!define WIZ_SWP_MOVEONLY 0x0015          ; NOSIZE | NOZORDER | NOACTIVATE：只挪位置，不抢焦点
!define WIZ_SWP_TOPMOST 0x0013           ; NOSIZE | NOMOVE | NOACTIVATE：只改 Z 序（配 hwndInsertAfter=0 即 HWND_TOP）
!define WIZ_SWP_RESIZE 0x0014            ; NOZORDER | NOACTIVATE
!define WIZ_LR_LOADFROMFILE 0x00000010
!define WIZ_IMAGE_BITMAP 0
!define WIZ_HTCAPTION 2
!define WIZ_PBS_SMOOTH 0x01
!define WIZ_IDOK 1
!define WIZ_IDCANCEL 2
!define WIZ_BM_CLICK 0x00F5             ; 发给原生「安装/取消」按钮，等价于用户真按了一下
!define WIZ_HWND_BOTTOM 1              ; SetWindowPos 的 hwndInsertAfter：压到最底层
!define WIZ_SW_MINIMIZE 6
!define WIZ_SW_SHOW 5
!define WIZ_SM_CXSCREEN 0
!define WIZ_SM_CYSCREEN 1
!define WIZ_LOGPIXEL 88
!define WIZ_VK_LBUTTON 0x01
# RedrawWindow 的 RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN
!define WIZ_RDW_ALL 0x0181

Var WizDpi
# 档位的百分比写法，只用来拼贴图文件名（wizard-logo-150.bmp）
Var WizArtScale
Var WizSkinned
Var WizModeAll
Var WizPathShown
# 换算后的几何
Var WizW
Var WizH
Var WizPad
Var WizGap
Var WizRadius
Var WizHeadX
Var WizHeadY
Var WizHeadH
Var WizBandW
Var WizSubY
Var WizCloseSz
Var WizTopY
Var WizCloseX
Var WizMinX
Var WizDragX
Var WizDragW
Var WizDragH
Var WizBtnW
Var WizBtnH
Var WizBtnX
Var WizBtnY
# 按钮上那行字的顶边：文字框只有一行高，压在按钮中线上，按钮位图的圆角才露得出来
Var WizCtaTextY
Var WizRowH
Var WizLabelY
Var WizEditY
Var WizEditH
Var WizEditW
Var WizBrowseW
Var WizBrowseX
Var WizRadioY
Var WizRadioW
Var WizRadio2X
Var WizRadioDotSz
Var WizRadioDotY
Var WizRadioTextX
Var WizRadioText2X
Var WizRadioTextW
Var WizBarX
Var WizBarY
Var WizBarW
Var WizBarH
Var WizPctX
Var WizPctY
Var WizPctW
Var WizStatusY
# 底面的四块色 + logo：整窗底图改成控件画色块（见 WizSkinBase），这几块都不出贴图
Var WizBandH
Var WizFooterY
Var WizFooterH
Var WizHairlineY
Var WizHairlineH
Var WizLogoX
Var WizLogoY
Var WizLogoSz
# 字体
Var WizFont
Var WizFontBold
Var WizFontHead
# 控件句柄
Var WizDlg
Var WizBackdrop
Var WizBand
Var WizFooter
Var WizHairline
Var WizLogo
Var WizDlgPrev
Var WizEdit
Var WizBrowse
Var WizRadioUser
Var WizRadioAll
# 两枚选项的文字静态：点文字与点圆点走同一个回调，点击区才和原来那枚原生 radio 差不多大
Var WizRadioUserText
Var WizRadioAllText
Var WizBar
# 安装页那枚条子的句柄：完成态把同一枚挪到主窗口接着用，不新建（见 WizInstLeave）
Var WizBarKeep
Var WizPctText
Var WizStatus
Var WizHead
Var WizDrag
Var WizMin
Var WizCta
Var WizCtaLabel
Var WizClose
Var WizPct
# 1 = 安装 Section 正在跑。这段时间里 Nsis7z::Extract 自带消息泵，皮肤的两个定时器会被重入调用，
# 它们只能做已验证不碰全局栈的事（见 WizTick / WizHoverTick）。
Var WizInstalling
# hover / 按下态（贴图静态没有系统反馈，只能按光标位置换图，见 WizHoverTick）
Var WizPtr
# 装 nsDialogs 之前主窗口上原来的 DLGPROC（NSIS 自己的），完成态靠它把 ParentProc 换下来
Var WizParentProc
Var WizHoverPrev
Var WizDownPrev
Var WizImgCta
Var WizImgCtaOn
Var WizImgCtaDown
Var WizImgClose
Var WizImgCloseOn
Var WizImgCloseDown
Var WizImgMin
Var WizImgMinOn
Var WizImgMinDown
Var WizImgRadioOff
Var WizImgRadioOn

# ---- 文案 ----
# 不用 LangString：只给中性 id 0 时，makensis 会对「每个被引用的名字 × 每种插入的语言」报
# warning 6040 not set in language table，而 builder 默认带 -WX，第一条警告就直接失败；要给全，
# 就得照 builder 自己的做法（nsisLang 给每个未覆盖的语言补一份兜底）把 bundledLanguages 二十来种
# 逐个登记，皮肤层不值这个钱。这几句本来也定死中文，直接 !define 常量，引用处 $(WizX) 换成 ${WIZ_T_X}。
!define WIZ_T_HEAD_INSTALL "正在安装"
!define WIZ_T_HEAD_DONE "安装完成"
!define WIZ_T_INSTALL_TO "安装到"
!define WIZ_T_BROWSE "更改..."
!define WIZ_T_CTA_INSTALL "立即安装"
!define WIZ_T_CTA_LAUNCH "立即体验"
!define WIZ_T_FOR_ME "仅为当前用户"
!define WIZ_T_FOR_ALL "为所有用户"
!define WIZ_T_PICK_FOLDER "选择安装文件夹"
!define WIZ_T_STATUS_INSTALLING "正在安装，请稍候..."
!define WIZ_T_NEED_ADMIN "为所有用户安装需要管理员权限，提权未通过。"

# ---- 尺寸换算：设计像素 × 系统 DPI ÷ 96，全文件只有这一处乘法 ----
!macro WizScale out design
  IntOp ${out} ${design} * $WizDpi
  IntOp ${out} ${out} / 96
!macroend

; 皮肤贴图解包：五档全解进 $PLUGINSDIR，运行期只 LoadImageW 读窗口 DPI 对应的那一档。
; 这份清单写在本文件而不是抄在 installer.nsi 的 .onInit 里，为的是让「谁读哪张图」和「哪些图必须在场」
; 待在同一个文件里改动。File 找不到源文件是编译期错误，忘了先跑 gen-installer-art.cjs、素材改了名、
; 或少列一档都会当场红——而皮肤层读不到贴图是静默的（空白窗体），这条是它唯一自动的检查。
;
; InitPluginsDir 必须先行：$PLUGINSDIR 只有调过 InitPluginsDir 之后才有值。本宏在 .onInit 最顶上就跑，
; 而模板里最近的两次 InitPluginsDir（addLicenseFiles 分支、installSection.nsh 段首）都在它之后，
; yml 没配 license 时 .onInit 里干脆一次都没有——真机上 File 的 oname 于是展开成 "\wizard-logo-100.bmp"，
; 往当前盘根目录写盘被拒，弹出「不能打开要写入的文件」的错误框（2026-11 真机截图）。重复调用是幂等的，
; 后面 installSection.nsh 再调一次没有副作用。
!macro WizUnpackArt
  InitPluginsDir
  File "/oname=$PLUGINSDIR\wizard-logo-100.bmp" "${BUILD_RESOURCES_DIR}\wizard-logo-100.bmp"
  File "/oname=$PLUGINSDIR\wizard-logo-125.bmp" "${BUILD_RESOURCES_DIR}\wizard-logo-125.bmp"
  File "/oname=$PLUGINSDIR\wizard-logo-150.bmp" "${BUILD_RESOURCES_DIR}\wizard-logo-150.bmp"
  File "/oname=$PLUGINSDIR\wizard-logo-175.bmp" "${BUILD_RESOURCES_DIR}\wizard-logo-175.bmp"
  File "/oname=$PLUGINSDIR\wizard-logo-200.bmp" "${BUILD_RESOURCES_DIR}\wizard-logo-200.bmp"
  !insertmacro WizUnpackBtn "wizard-btn-primary"
  !insertmacro WizUnpackBtn "wizard-btn-close"
  !insertmacro WizUnpackBtn "wizard-btn-min"
  !insertmacro WizUnpackRadio
!macroend

; 一枚按钮 × 一个档位 = 三张（常态 / hover / 按下）。分开写三层宏是为了别把 30 行文件名手抄一遍：
; 漏一张只在编译期报错，改错名字则是运行期静默空白。
!macro WizUnpackBtnStep base step
  File "/oname=$PLUGINSDIR\${base}-${step}.bmp" "${BUILD_RESOURCES_DIR}\${base}-${step}.bmp"
  File "/oname=$PLUGINSDIR\${base}-hover-${step}.bmp" "${BUILD_RESOURCES_DIR}\${base}-hover-${step}.bmp"
  File "/oname=$PLUGINSDIR\${base}-down-${step}.bmp" "${BUILD_RESOURCES_DIR}\${base}-down-${step}.bmp"
!macroend

!macro WizUnpackBtn base
  !insertmacro WizUnpackBtnStep "${base}" 100
  !insertmacro WizUnpackBtnStep "${base}" 125
  !insertmacro WizUnpackBtnStep "${base}" 150
  !insertmacro WizUnpackBtnStep "${base}" 175
  !insertmacro WizUnpackBtnStep "${base}" 200
!macroend

; 单选圆点只出未选 / 选中两张，没有 hover 与按下态：原生 radio 也没有，鼠标悬停不会变样。
!macro WizUnpackRadioStep step
  File "/oname=$PLUGINSDIR\wizard-radio-off-${step}.bmp" "${BUILD_RESOURCES_DIR}\wizard-radio-off-${step}.bmp"
  File "/oname=$PLUGINSDIR\wizard-radio-on-${step}.bmp" "${BUILD_RESOURCES_DIR}\wizard-radio-on-${step}.bmp"
!macroend

!macro WizUnpackRadio
  !insertmacro WizUnpackRadioStep 100
  !insertmacro WizUnpackRadioStep 125
  !insertmacro WizUnpackRadioStep 150
  !insertmacro WizUnpackRadioStep 175
  !insertmacro WizUnpackRadioStep 200
!macroend

; 裸建一枚贴在主窗口上的贴图静态。id 填 IDOK/IDCANCEL 就等于按下原生「下一步」/「取消」。
; 寄存器约定：$9 存句柄、$8 存图片、$7 给 BringTop，调用方用完立刻 StrCpy 走。
!macro WizArtStatic bmp x y w h id
  System::Call 'USER32::LoadImageW(i 0, w "${bmp}", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${WIZ_WS_CLIP_SIB}|${SS_NOTIFY}|${SS_BITMAP}, i ${x}, i ${y}, i ${w}, i ${h}, i $HWNDPARENT, i ${id}, i 0, p 0) i.r9'
  SendMessage $9 ${STM_SETIMAGE} 0 $8
  Push $9
  Call WizBringTop
!macroend

; 裸建一枚文字静态。不带 SS_NOTIFY 的对鼠标是透明的，压在贴图上不抢点击。
!macro WizTextStatic text x y w h font fg bg align
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "${text}", i ${WS_CHILD}|${WS_VISIBLE}|${WIZ_WS_CLIP_SIB}|${align}, i ${x}, i ${y}, i ${w}, i ${h}, i $HWNDPARENT, i 0, i 0, p 0) i.r9'
  SendMessage $9 ${WM_SETFONT} ${font} 1
  SetCtlColors $9 ${fg} ${bg}
  Push $9
  Call WizBringTop
!macroend

; 建在 nsDialogs 容器里的贴图静态，句柄直接 Pop 到调用方给的变量。点击走 NSD_OnClick：
; 容器内控件的 WM_COMMAND 到不了主窗口的对话框过程，id=IDOK 那招只在裸建于主窗口时有效。
!macro WizArtCtl bmp x y w h outVar
  System::Call 'USER32::LoadImageW(i 0, w "${bmp}", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_BITMAP}|${SS_NOTIFY} 0 ${x} ${y} ${w} ${h} "" $WizDlg
  Pop ${outVar}
  SendMessage ${outVar} ${STM_SETIMAGE} 0 $8
!macroend

; 建在容器里的文字静态。不带 SS_NOTIFY 依旧对鼠标透明，点击落回下面那枚按钮贴图。
!macro WizTextCtl text x y w h font fg bg align outVar
  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${align} 0 ${x} ${y} ${w} ${h} "${text}" $WizDlg
  Pop ${outVar}
  SendMessage ${outVar} ${WM_SETFONT} ${font} 1
  SetCtlColors ${outVar} ${fg} ${bg}
!macroend

; 裸建一枚纯色块。空文字静态照样会用 SetCtlColors 给的画刷铺满整块（拖动条那枚就是这么铺色带的），
; 所以白底、品牌带、页脚、发丝线都由它画，不再出整窗底图。
!macro WizColorStatic x y w h bg
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "", i ${WS_CHILD}|${WS_VISIBLE}|${WIZ_WS_CLIP_SIB}, i ${x}, i ${y}, i ${w}, i ${h}, i $HWNDPARENT, i 0, i 0, p 0) i.r9'
  SetCtlColors $9 ${bg} ${bg}
  Push $9
  Call WizBringTop
!macroend

; 容器里的纯色块：句柄 Pop 到调用方变量，铺色原理同上。
!macro WizColorCtl x y w h bg outVar
  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP} 0 ${x} ${y} ${w} ${h} "" $WizDlg
  Pop ${outVar}
  SetCtlColors ${outVar} ${bg} ${bg}
!macroend

; 贴在「立即安装 / 立即体验」上的那行字换底色。SetCtlColors 在运行期只把颜色块挂到控件的
; GWLP_USERDATA 上（exec.c 的 EW_SETCTLCOLORS），自己不触发重绘：不补这一下，按钮贴图换成 hover 色之后，
; 中间那条文字底仍是常态蓝，看着就是「hover 没铺满整个按钮」。
!macro WizCtaLabelBg bg
  SetCtlColors $WizCtaLabel ${WIZ_C_ON_PRIMARY} ${bg}
  System::Call 'USER32::InvalidateRect(i $WizCtaLabel, p 0, i 1)'
!macroend

; 模板那份在 assistedInstaller.nsh 末尾，逐行照抄：它决定 $installMode、$hasPerMachineInstallation
; 与升级时的默认 INSTDIR，Section 里的静默提权分支和 installSection.nsh 都读这几个值。
!macro initMultiUser
  !ifdef INSTALL_MODE_PER_ALL_USERS
    !insertmacro setInstallModePerAllUsers
  !else
    ${If} ${UAC_IsInnerInstance}
    ${AndIfNot} ${UAC_IsAdmin}
      # special return value for outer instance so it knows we did not have admin rights
      SetErrorLevel 0x666666
      Quit
    ${endIf}

    # checks registry for previous installation path (both for upgrading, reinstall, or uninstall)
    StrCpy $hasPerMachineInstallation "0"
    StrCpy $hasPerUserInstallation "0"

    ReadRegStr $perMachineInstallationFolder HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $perMachineInstallationFolder != ""
      StrCpy $hasPerMachineInstallation "1"
    ${endif}

    ReadRegStr $perUserInstallationFolder HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $perUserInstallationFolder != ""
      StrCpy $hasPerUserInstallation "1"
    ${endif}

    ${GetParameters} $R0
    ${GetOptions} $R0 "/allusers" $R1
    ${IfNot} ${Errors}
      StrCpy $hasPerMachineInstallation "1"
      StrCpy $hasPerUserInstallation "0"
    ${EndIf}

    ${GetOptions} $R0 "/currentuser" $R1
    ${IfNot} ${Errors}
      StrCpy $hasPerMachineInstallation "0"
      StrCpy $hasPerUserInstallation "1"
    ${EndIf}

    ${if} $hasPerUserInstallation == "1"
    ${andif} $hasPerMachineInstallation == "0"
      !insertmacro setInstallModePerUser
    ${elseif} $hasPerUserInstallation == "0"
      ${andif} $hasPerMachineInstallation == "1"
      !insertmacro setInstallModePerAllUsers
    ${else}
      # 没有历史安装（或两种都在）时按默认档走
      !ifdef INSTALL_MODE_PER_ALL_USERS_DEFAULT
        !insertmacro setInstallModePerAllUsers
      !else
        !insertmacro setInstallModePerUser
      !endif
    ${endif}
  !endif
!macroend

Function WizBringTop
  Pop $7
  System::Call 'USER32::SetWindowPos(i $7, i 0, i 0, i 0, i 0, i 0, i ${WIZ_SWP_TOPMOST}) i.r6'
FunctionEnd

; 压到最底层（hwndInsertAfter=1），只改 Z 序。底面的色块与 logo 要用它，而且必须等这一页所有控件都建完
; 之后再压：容器里的兄弟是后建的反倒落在底面色块下面，建完底面当场压等于没压——品牌带一铺上就把
; 品牌名、副标题、路径行整片盖掉（外部对同一句柄补一次 HWND_BOTTOM，文字立刻全部回来，抓图像素对过）。
Function WizBringBottom
  Pop $7
  System::Call 'USER32::SetWindowPos(i $7, i ${WIZ_HWND_BOTTOM}, i 0, i 0, i 0, i 0, i ${WIZ_SWP_TOPMOST}) i.r6'
FunctionEnd

; Z 序收口：不靠创建顺序赌运气，显式排一遍。实测这一层里后建的兄弟会落到底面色块下面去，
; 所以贴图上的文字要压回贴图之上，拖动条与底面色块一起沉到底（拖动条横贯整条品牌带，
; 浮在它上面的最小化与关闭叉不抬回来就会被它连图带点击一起吃掉）。
; 顺序：文字回顶 → 最小化/关闭/logo 回顶 → 拖动条沉底 → 发丝线 → 品牌带 → 页脚 → 白底最后沉底。
; 每多沉一枚就排在上一枚之下，所以发丝线要排在品牌带之前沉：它压在带子最后 1px 上，得在带子之上。
Function WizSkinZOrder
  ${If} $WizCtaLabel != 0
    Push $WizCtaLabel
    Call WizBringTop
  ${EndIf}
  Push $WizMin
  Call WizBringTop
  Push $WizClose
  Call WizBringTop
  Push $WizLogo
  Call WizBringTop
  Push $WizDrag
  Call WizBringBottom
  Push $WizHairline
  Call WizBringBottom
  Push $WizBand
  Call WizBringBottom
  Push $WizFooter
  Call WizBringBottom
  Push $WizBackdrop
  Call WizBringBottom
FunctionEnd

; 容器里的贴图静态收得到点击，但 WM_COMMAND 出不了容器、到不了主窗口的对话框过程，
; 所以代按原生那枚同 id 的按钮：走的仍是 NSIS 自己的「下一步 / 取消」路径。
; 代按原生按钮。这里刻意只用 GetDlgItem / SendMessage 两条内建指令而不是 System::Call：
; 安装期间用户点关闭时，这段代码是在 Nsis7z::Extract 的消息泵里被重入执行的，插件调用会把
; extractUsing7za 压在栈上的 $OUTDIR 顶掉（见 WizTick 的说明）。
Function WizOnClickNext
  Pop $1
  GetDlgItem $2 $HWNDPARENT ${WIZ_IDOK}
  SendMessage $2 ${WIZ_BM_CLICK} 0 0
FunctionEnd

Function WizOnClickCancel
  Pop $1
  GetDlgItem $2 $HWNDPARENT ${WIZ_IDCANCEL}
  SendMessage $2 ${WIZ_BM_CLICK} 0 0
FunctionEnd

; 页面层那批控件（主页面在容器里，完成态裸建在主窗口上）每一页都会重建一轮，句柄从换页那一刻起就是死的；
; 后面的页拿它们只当「这一层还没画」的判据，所以只置空，不再 DestroyWindow。
; 全部置空还有一个用处：WizSweepNative 按句柄认「自己的层」，留着死句柄万一被系统回收给某枚原生控件，
; 那一枚就会被误当成自己的、留在客户区里。
Function WizResetMainCtlHandles
  StrCpy $WizCtaLabel 0
  StrCpy $WizCta 0
  StrCpy $WizClose 0
  StrCpy $WizMin 0
  StrCpy $WizDrag 0
  StrCpy $WizBackdrop 0
  StrCpy $WizBand 0
  StrCpy $WizFooter 0
  StrCpy $WizHairline 0
  StrCpy $WizLogo 0
  StrCpy $WizHead 0
  StrCpy $WizBar 0
  StrCpy $WizPctText 0
  StrCpy $WizStatus 0
  StrCpy $WizEdit 0
  StrCpy $WizBrowse 0
  StrCpy $WizRadioUser 0
  StrCpy $WizRadioAll 0
  StrCpy $WizRadioUserText 0
  StrCpy $WizRadioAllText 0
FunctionEnd

; CreateFontW 的高度是有符号值：负数按字符高度、正数按单元格高度，这里要负数
Function WizMakeFont
  Pop $2
  Pop $3
  IntOp $2 0 - $2
  System::Call 'GDI32::CreateFontW(i $2, i 0, i 0, i 0, i $3, i 0, i 0, i 0, i 1, i 0, i 2, i 5, i 32, w "Microsoft YaHei UI") i.r0'
  Push $0
FunctionEnd

Function WizMakeFonts
  !insertmacro WizScale $1 ${WIZ_FONT_BODY}
  Push 400
  Push $1
  Call WizMakeFont
  Pop $WizFont
  Push 700
  Push $1
  Call WizMakeFont
  Pop $WizFontBold
  !insertmacro WizScale $1 ${WIZ_FONT_HEAD}
  Push 700
  Push $1
  Call WizMakeFont
  Pop $WizFontHead
FunctionEnd

; 读窗口所在 DC 的 DPI 并按它排一次版。这个值可信的前提是 exe 的 manifest 里声明了 DPI 感知
; （build/installer.nsi 的 ManifestDPIAware true）；没声明时进程是 DPI unaware，GetDeviceCaps 只会
; 回来 96，界面靠系统的位图拉伸放大——尺寸看着对了，字和贴图全是糊的。拿到读数后先夹到素材备好的档位。
Function WizLayout
  System::Call 'USER32::GetDC(i $HWNDPARENT) i.r1'
  System::Call 'GDI32::GetDeviceCaps(i $1, i ${WIZ_LOGPIXEL}) i.r2'
  System::Call 'USER32::ReleaseDC(i $HWNDPARENT, i $1) i.r3'
  ; 量化到档位而不是照抄窗口 DPI：贴图只能按 100/125/150/175/200 出成有限的几张整数图，
  ; 133% 这种自定义缩放要的是 620×133÷96=858 像素宽的窗口（IntOp 截断），而按 150% 档出的控件尺寸不存在——
  ; 留在实际 DPI 上就只能靠拉伸把它填进去，糊的正是这次要修的东西。阈值取相邻两档 DPI（96/120/144/168/192）
  ; 的中点，端档之外（89%、250%）夹到最近的 100%/200%；GetDeviceCaps 万一读回 0 也落进第一档，等于原来那条兜底。
  ; 与 tools/gen-installer-art.cjs 的 SKIN_STEPS 同改。
  ${If} $2 < 108
    StrCpy $WizDpi 96
    StrCpy $WizArtScale "100"
  ${elseif} $2 < 132
    StrCpy $WizDpi 120
    StrCpy $WizArtScale "125"
  ${elseif} $2 < 156
    StrCpy $WizDpi 144
    StrCpy $WizArtScale "150"
  ${elseif} $2 < 180
    StrCpy $WizDpi 168
    StrCpy $WizArtScale "175"
  ${else}
    StrCpy $WizDpi 192
    StrCpy $WizArtScale "200"
  ${endif}

  !insertmacro WizScale $WizW ${WIZ_W}
  !insertmacro WizScale $WizH ${WIZ_H}
  # 底面的品牌带 / 页脚 / 发丝线 / logo 也走同一套换算：色块的像素边界必须和原来那张底图逐像素对齐
  !insertmacro WizScale $WizBandH ${WIZ_BAND}
  !insertmacro WizScale $WizFooterH ${WIZ_FOOTER}
  IntOp $WizFooterY $WizH - $WizFooterH
  !insertmacro WizScale $WizHairlineH 1
  IntOp $WizHairlineY $WizBandH - $WizHairlineH
  !insertmacro WizScale $WizLogoX ${WIZ_LOGO_X}
  !insertmacro WizScale $WizLogoY ${WIZ_LOGO_Y}
  !insertmacro WizScale $WizLogoSz ${WIZ_LOGO_W}
  !insertmacro WizScale $WizPad ${WIZ_PAD}
  !insertmacro WizScale $WizGap ${WIZ_GAP}
  !insertmacro WizScale $WizRadius ${WIZ_RADIUS}
  !insertmacro WizScale $WizHeadX ${WIZ_HEAD_X}
  !insertmacro WizScale $WizHeadY ${WIZ_HEAD_Y}
  !insertmacro WizScale $WizHeadH ${WIZ_HEAD_H}
  !insertmacro WizScale $WizSubY ${WIZ_SUB_Y}
  !insertmacro WizScale $WizCloseSz ${WIZ_CLOSE}
  !insertmacro WizScale $WizTopY ${WIZ_TOP_Y}
  !insertmacro WizScale $WizDragH ${WIZ_DRAG_H}
  !insertmacro WizScale $WizBtnW ${WIZ_BTN_W}
  !insertmacro WizScale $WizBtnH ${WIZ_BTN_H}
  !insertmacro WizScale $WizRowH ${WIZ_ROW_H}
  !insertmacro WizScale $WizEditH ${WIZ_EDIT_H}
  !insertmacro WizScale $WizBrowseW ${WIZ_BROWSE_W}
  !insertmacro WizScale $WizRadioW ${WIZ_RADIO_W}
  !insertmacro WizScale $WizRadioDotSz ${WIZ_RADIO_DOT}
  !insertmacro WizScale $WizBarH ${WIZ_BAR_H}
  !insertmacro WizScale $WizPctW ${WIZ_PCT_W}

  IntOp $WizCloseX $WizW - $WizCloseSz
  IntOp $WizCloseX $WizCloseX - $WizTopY
  IntOp $WizMinX $WizCloseX - $WizCloseSz
  # 拖动条从 logo 右侧起、只铺到最小化左侧：logo 那一段留给 logo 贴图自己画
  !insertmacro WizScale $1 ${WIZ_LOGO_X}
  !insertmacro WizScale $WizDragX ${WIZ_LOGO_W}
  IntOp $WizDragX $WizDragX + $1
  IntOp $WizDragW $WizMinX - $WizDragX
  IntOp $WizBandW $WizW - $WizHeadX
  IntOp $WizBandW $WizBandW - $WizCloseSz
  IntOp $WizBandW $WizBandW - $WizTopY

  # 从窗口底边往上量的行：主按钮在页脚色带里，其余行都留在白底里
  !insertmacro WizScale $1 ${WIZ_BTN_BOTTOM}
  IntOp $WizBtnY $WizH - $1
  IntOp $WizBtnX $WizW - $WizPad
  IntOp $WizBtnX $WizBtnX - $WizBtnW
  # 文字框比按钮矮，剩下的空间对半份给上下：这样这一行字的中心正好落在按钮中心线上
  IntOp $1 $WizBtnH - $WizRowH
  IntOp $1 $1 / 2
  IntOp $WizCtaTextY $WizBtnY + $1

  !insertmacro WizScale $1 ${WIZ_LABEL_BOTTOM}
  IntOp $WizLabelY $WizH - $1
  !insertmacro WizScale $1 ${WIZ_EDIT_BOTTOM}
  IntOp $WizEditY $WizH - $1
  IntOp $WizBrowseX $WizW - $WizPad
  IntOp $WizBrowseX $WizBrowseX - $WizBrowseW
  IntOp $WizEditW $WizBrowseX - $WizPad
  IntOp $WizEditW $WizEditW - $WizGap

  !insertmacro WizScale $1 ${WIZ_RADIO_BOTTOM}
  IntOp $WizRadioY $WizH - $1
  IntOp $WizRadio2X $WizPad + $WizRadioW
  IntOp $WizRadio2X $WizRadio2X + $WizGap
  # 圆点在行内垂直居中；文字从圆点右缘起，宽度取整枚 radio 剩下的那段
  IntOp $1 $WizRowH - $WizRadioDotSz
  IntOp $1 $1 / 2
  IntOp $WizRadioDotY $WizRadioY + $1
  !insertmacro WizScale $1 ${WIZ_RADIO_GAP}
  IntOp $WizRadioTextX $WizPad + $WizRadioDotSz
  IntOp $WizRadioTextX $WizRadioTextX + $1
  IntOp $WizRadioText2X $WizRadio2X + $WizRadioDotSz
  IntOp $WizRadioText2X $WizRadioText2X + $1
  IntOp $WizRadioTextW $WizRadioW - $WizRadioDotSz
  IntOp $WizRadioTextW $WizRadioTextW - $1

  !insertmacro WizScale $1 ${WIZ_BAR_BOTTOM}
  IntOp $WizBarY $WizH - $1
  StrCpy $WizBarX $WizPad
  IntOp $WizPctX $WizW - $WizPad
  IntOp $WizPctX $WizPctX - $WizPctW
  IntOp $WizBarW $WizPctX - $WizBarX
  IntOp $WizBarW $WizBarW - $WizGap
  # 百分比那格和进度条共用一条中线：文字框比条高，上下各挪出去一半
  IntOp $1 $WizRowH - $WizBarH
  IntOp $1 $1 / 2
  IntOp $WizPctY $WizBarY - $1

  !insertmacro WizScale $1 ${WIZ_STATUS_BOTTOM}
  IntOp $WizStatusY $WizH - $1
FunctionEnd

; 无边框单窗口：摘掉边框样式、按 DPI 改尺寸并居中、切圆角区域。只做一次。
Function WizSkinWindow
  Call WizLayout
  System::Call 'USER32::GetWindowLongW(i $HWNDPARENT, i ${WIZ_GWL_STYLE}) i.r3'
  IntOp $4 $3 & ${WIZ_WS_FRAME}
  IntOp $4 0 - $4
  IntOp $4 $4 - 1
  IntOp $3 $3 & $4
  IntOp $3 $3 | ${WIZ_WS_CLIP_CHILD}
  System::Call 'USER32::SetWindowLongW(i $HWNDPARENT, i ${WIZ_GWL_STYLE}, i $3) i.r5'
  System::Call 'USER32::GetWindowLongW(i $HWNDPARENT, i ${WIZ_GWL_EXSTYLE}) i.r3'
  IntOp $4 $3 & ${WIZ_WS_EX_EDGE}
  IntOp $4 0 - $4
  IntOp $4 $4 - 1
  IntOp $3 $3 & $4
  System::Call 'USER32::SetWindowLongW(i $HWNDPARENT, i ${WIZ_GWL_EXSTYLE}, i $3) i.r6'

  System::Call 'USER32::GetSystemMetrics(i ${WIZ_SM_CXSCREEN}) i.r5'
  System::Call 'USER32::GetSystemMetrics(i ${WIZ_SM_CYSCREEN}) i.r6'
  IntOp $5 $5 - $WizW
  IntOp $5 $5 / 2
  IntOp $6 $6 - $WizH
  IntOp $6 $6 / 2
  System::Call 'USER32::SetWindowPos(i $HWNDPARENT, i 0, i $5, i $6, i $WizW, i $WizH, i ${WIZ_SWP_FRAMECHANGED}) i.r7'

  System::Call 'GDI32::CreateRoundRectRgn(i 0, i 0, i $WizW, i $WizH, i $WizRadius, i $WizRadius) i.r1'
  System::Call 'USER32::SetWindowRgn(i $HWNDPARENT, i $1, i 1) i.r2'

  Call WizMakeFonts
FunctionEnd

; 原生那一层（1=Next 2=Cancel 3=Back、1000=BrandingText、1016=分隔线、1028=品牌底、
; 1034=页头底、1037/1038=页头文字、1046=页头图、1256=品牌文字，以及嵌套安装页 #32770）
; 与皮肤层一样挂在主窗口下，而且 NSIS 在每个状态切换点都会把它们重新显示回来（探针实测：
; 置灰、ShowWindow 0 都撑不过一次切换；Section 结束时又重新 vis=True）。id 散在好几段里逐个列容易漏，
; 所以按「不是我们自己的就甩出去」整层扫一遍：枚举主窗口全部子窗口（class 与标题都给 NULL），
; 留下皮肤层那几枚句柄，其余连藏带挪到客户区外——子窗口按父窗口客户区裁剪，甩出去就看不见也点不着。
Function WizSweepNative
  System::Call 'USER32::FindWindowExW(i $HWNDPARENT, i 0, p 0, p 0) i.r1'
wiz_sweep_next:
  ${If} $1 == 0
    Return
  ${EndIf}
  ${If} $1 == $WizDlg
  ${OrIf} $1 == $WizBackdrop
  ${OrIf} $1 == $WizBand
  ${OrIf} $1 == $WizFooter
  ${OrIf} $1 == $WizHairline
  ${OrIf} $1 == $WizLogo
  ${OrIf} $1 == $WizHead
  ${OrIf} $1 == $WizBar
  ${OrIf} $1 == $WizPctText
  ${OrIf} $1 == $WizStatus
  ${OrIf} $1 == $WizCta
  ${OrIf} $1 == $WizCtaLabel
  ${OrIf} $1 == $WizClose
    # 自己那一层：安装页是容器，完成态是裸建的这几枚
  ${Else}
    System::Call 'USER32::ShowWindow(i $1, i 0) i.r2'
    System::Call 'USER32::SetWindowPos(i $1, i 0, i -2000, i -2000, i 0, i 0, i ${WIZ_SWP_MOVEONLY}) i.r3'
  ${EndIf}
  # hwndChildAfter 必须把当前句柄当输入传：i r1 那样写取到的是上一次调用的寄存器，第二趟就返回 0
  System::Call 'USER32::FindWindowExW(i $HWNDPARENT, i $1, p 0, p 0) i.r1'
  Goto wiz_sweep_next
FunctionEnd

; 三态贴图一次读齐：常态用于鼠标退出时换回，hover / 按下各一张。只给这一页真的存在的按钮读数
; （安装页没有主按钮），句柄为 0 的按钮 WizHoverTick 也不会去碰。
!macro WizLoadBtnArts base outNormal outHover outDown
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\${base}-$WizArtScale.bmp", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
  StrCpy ${outNormal} $8
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\${base}-hover-$WizArtScale.bmp", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
  StrCpy ${outHover} $8
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\${base}-down-$WizArtScale.bmp", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
  StrCpy ${outDown} $8
!macroend

Function WizLoadHoverArt
  ; 换页时上一页的控件句柄已经作废，先全清一遍再按本页有的按钮重新读
  StrCpy $WizHoverPrev 0
  StrCpy $WizDownPrev 0
  StrCpy $WizImgCta 0
  StrCpy $WizImgCtaOn 0
  StrCpy $WizImgCtaDown 0
  StrCpy $WizImgClose 0
  StrCpy $WizImgCloseOn 0
  StrCpy $WizImgCloseDown 0
  StrCpy $WizImgMin 0
  StrCpy $WizImgMinOn 0
  StrCpy $WizImgMinDown 0
  StrCpy $WizImgRadioOff 0
  StrCpy $WizImgRadioOn 0
  ${If} $WizCta != 0
    !insertmacro WizLoadBtnArts "wizard-btn-primary" $WizImgCta $WizImgCtaOn $WizImgCtaDown
  ${EndIf}
  ${If} $WizClose != 0
    !insertmacro WizLoadBtnArts "wizard-btn-close" $WizImgClose $WizImgCloseOn $WizImgCloseDown
  ${EndIf}
  ${If} $WizMin != 0
    !insertmacro WizLoadBtnArts "wizard-btn-min" $WizImgMin $WizImgMinOn $WizImgMinDown
  ${EndIf}
  ; 圆点在 WizMain 建页时先摆的是未选图，选中图要等这里读完才能换上（首绘那一瞬的画面在 Show 之前，看不见）
  ${If} $WizRadioUser != 0
    System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\wizard-radio-off-$WizArtScale.bmp", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
    StrCpy $WizImgRadioOff $8
    System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\wizard-radio-on-$WizArtScale.bmp", i ${WIZ_IMAGE_BITMAP}, i 0, i 0, i ${WIZ_LR_LOADFROMFILE}) i.r8'
    StrCpy $WizImgRadioOn $8
    Call WizApplyModeArt
  ${EndIf}
FunctionEnd

; 贴图圆点不会自己换图：切档、进页都要按 $WizModeAll 手动摆一次未选 / 选中。
Function WizApplyModeArt
  ${If} $WizRadioUser == 0
    Return
  ${EndIf}
  ${If} $WizImgRadioOn == 0
    Return
  ${EndIf}
  ${If} $WizModeAll == 1
    SendMessage $WizRadioUser ${STM_SETIMAGE} 0 $WizImgRadioOff
    SendMessage $WizRadioAll ${STM_SETIMAGE} 0 $WizImgRadioOn
  ${Else}
    SendMessage $WizRadioUser ${STM_SETIMAGE} 0 $WizImgRadioOn
    SendMessage $WizRadioAll ${STM_SETIMAGE} 0 $WizImgRadioOff
  ${EndIf}
FunctionEnd

; 贴图静态没有系统的 hover / 按下反馈：不是 BUTTON 类，没有主题态可切，也不会自己换图。
; 所以每 tick 量一次光标：命中哪枚就把它的贴图换成 -hover / -down，离开再换回来。
; 坐标一律 ScreenToClient 到主窗口客户区再比矩形——主页面/安装页的控件在容器里但容器就在 (0,0)，
; 完成态那层直接挂在主窗口上，两种布局是同一套坐标；不用 WindowFromPoint 是因为压在主按钮上的
; 那行文字静态会让命中落到文字上，还要额外判断穿不穿透。
Function WizHoverTick
  ; 安装期间这个回调是在 Nsis7z::Extract 的消息泵里被重入的：下面 IsIconic / GetCursorPos /
  ; GetAsyncKeyState 全是读窗口或插件调用，会把 extractUsing7za 压在栈上的 $OUTDIR 顶掉
  ; （详见 WizTick 的说明）。安装只有几秒到几十秒，这段时间先不换图，鼠标点下去照样生效。
  ${If} $WizInstalling == 1
    Return
  ${EndIf}
  ${If} $WizImgCtaOn == 0
  ${AndIf} $WizImgCloseOn == 0
    Return
  ${EndIf}
  ; 最小化时客户区坐标没有意义，算出来的命中会乱跳
  System::Call 'USER32::IsIconic(i $HWNDPARENT) i.r1'
  ${If} $1 != 0
    Return
  ${EndIf}

  System::Alloc 8
  Pop $WizPtr
  System::Call 'USER32::GetCursorPos(i $WizPtr) i.r1'
  System::Call 'USER32::ScreenToClient(i $HWNDPARENT, i $WizPtr) i.r2'
  System::Call '*$WizPtr(i.r3, i.r4)'
  System::Free $WizPtr

  StrCpy $1 0                            ; 命中：1 主按钮 / 2 关闭 / 3 最小化
  IntOp $5 $WizBtnX + $WizBtnW
  IntOp $6 $WizBtnY + $WizBtnH
  ${If} $WizCta != 0
  ${AndIf} $3 >= $WizBtnX
  ${AndIf} $3 < $5
  ${AndIf} $4 >= $WizBtnY
  ${AndIf} $4 < $6
    StrCpy $1 1
  ${EndIf}
  ${If} $1 == 0
    IntOp $5 $WizCloseX + $WizCloseSz
    IntOp $6 $WizTopY + $WizCloseSz
    ${If} $WizClose != 0
    ${AndIf} $3 >= $WizCloseX
    ${AndIf} $3 < $5
    ${AndIf} $4 >= $WizTopY
    ${AndIf} $4 < $6
      StrCpy $1 2
    ${EndIf}
  ${EndIf}
  ${If} $1 == 0
    IntOp $5 $WizMinX + $WizCloseSz
    ${If} $WizMin != 0
    ${AndIf} $3 >= $WizMinX
    ${AndIf} $3 < $5
    ${AndIf} $4 >= $WizTopY
    ${AndIf} $4 < $6
      StrCpy $1 3
    ${EndIf}
  ${EndIf}

  ; 按下态：贴图静态收不到 WM_LBUTTONDOWN（只有松开时的那次点击通知），
  ; 左键当前是否按着只能问 GetAsyncKeyState
  StrCpy $2 0
  ${If} $1 != 0
    System::Call 'USER32::GetAsyncKeyState(i ${WIZ_VK_LBUTTON}) i.r5'
    IntOp $5 $5 & 0x8000
    ${If} $5 != 0
      StrCpy $2 1
    ${EndIf}
  ${EndIf}

  ${If} $1 == $WizHoverPrev
  ${AndIf} $2 == $WizDownPrev
    Return
  ${EndIf}

  ; 从一枚跳到另一枚，先把上一枚还原；同一枚只是态变了就直接换新态，省一次闪烁
  ${If} $1 != $WizHoverPrev
    ${If} $WizHoverPrev == 1
      ${If} $WizCta != 0
        SendMessage $WizCta ${STM_SETIMAGE} 0 $WizImgCta
        !insertmacro WizCtaLabelBg ${WIZ_BG_PRIMARY}
      ${EndIf}
    ${ElseIf} $WizHoverPrev == 2
      ${If} $WizClose != 0
        SendMessage $WizClose ${STM_SETIMAGE} 0 $WizImgClose
      ${EndIf}
    ${ElseIf} $WizHoverPrev == 3
      ${If} $WizMin != 0
        SendMessage $WizMin ${STM_SETIMAGE} 0 $WizImgMin
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $1 == 1
    ${If} $2 == 1
      SendMessage $WizCta ${STM_SETIMAGE} 0 $WizImgCtaDown
      !insertmacro WizCtaLabelBg ${WIZ_BG_PRIMARY_DOWN}
    ${Else}
      SendMessage $WizCta ${STM_SETIMAGE} 0 $WizImgCtaOn
      !insertmacro WizCtaLabelBg ${WIZ_BG_PRIMARY_HOVER}
    ${EndIf}
  ${ElseIf} $1 == 2
    ${If} $2 == 1
      SendMessage $WizClose ${STM_SETIMAGE} 0 $WizImgCloseDown
    ${Else}
      SendMessage $WizClose ${STM_SETIMAGE} 0 $WizImgCloseOn
    ${EndIf}
  ${ElseIf} $1 == 3
    ${If} $2 == 1
      SendMessage $WizMin ${STM_SETIMAGE} 0 $WizImgMinDown
    ${Else}
      SendMessage $WizMin ${STM_SETIMAGE} 0 $WizImgMinOn
    ${EndIf}
  ${EndIf}

  StrCpy $WizHoverPrev $1
  StrCpy $WizDownPrev $2
FunctionEnd

; 皮肤层公共部分：底面（白底 / 品牌带 / 页脚 / 发丝线 / logo）+ 品牌名 + 品牌带上的拖动条与最小化 + 关闭叉。
; 全部建在容器 $WizDlg 里：裸建在主窗口上的静态够不到鼠标点击之外的消息，而且会被容器整片盖掉
; （容器在显示时才插进主窗口的 Z 序，压在上面），贴图与按钮文字一旦裸建就一律不显形。
; 关闭/主按钮的点击不再挂 id=IDOK/IDCANCEL，改由 NSD_OnClick 代按原生按钮，见 WizOnClickNext。
Function WizSkinBase
  nsDialogs::Create 1018
  Pop $WizDlg
  System::Call 'USER32::SetWindowPos(i $WizDlg, i 0, i 0, i 0, i $WizW, i $WizH, i ${WIZ_SWP_RESIZE}) i.r1'

  ; 原先这里是一张整窗底图：它除了 64dp 的 logo 全是纯色矩形，按档出五张（200% 那张 1240x620 ≈ 2.3MB），
  ; 装包时每张都要解到临时目录。改成控件画色块后画面逐像素不变，素材只剩一枚 64dp 的 logo。
  ; 色块靠 SetCtlColors 铺满整块：空文字静态会拿这条消息回的画刷擦背景（WizDrag 那枚一直这么铺色带）。
  !insertmacro WizColorCtl 0 0 $WizW $WizH ${WIZ_BG_WHITE} $WizBackdrop
  !insertmacro WizColorCtl 0 0 $WizW $WizBandH ${WIZ_BG_BAND} $WizBand
  !insertmacro WizColorCtl 0 $WizFooterY $WizW $WizFooterH ${WIZ_BG_FOOTER} $WizFooter
  !insertmacro WizColorCtl 0 $WizHairlineY $WizW $WizHairlineH ${WIZ_C_HAIRLINE} $WizHairline
  !insertmacro WizArtCtl "$PLUGINSDIR\wizard-logo-$WizArtScale.bmp" $WizLogoX $WizLogoY $WizLogoSz $WizLogoSz $WizLogo
  ; 底面这几块压最底层这一下要留到整页控件建完再做，理由见 WizBringBottom 与 WizSkinZOrder

  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 $WizHeadX $WizHeadY $WizBandW $WizHeadH "${PRODUCT_NAME}" $WizDlg
  Pop $WizHead
  SendMessage $WizHead ${WM_SETFONT} $WizFontHead 1
  SetCtlColors $WizHead ${WIZ_C_TEXT} ${WIZ_BG_BAND}

  ; 拖动条盖在品牌带上：SS_NOTIFY 在按下时就发 STN_CLICKED，此时发
  ; WM_NCLBUTTONDOWN/HTCAPTION 能进系统移动循环（机制探针验过，手感要真机目测）。
  ; 它带一层不透明色带底刷（静态不设底刷会露出对话框脸灰），所以起点必须避开 logo 那块贴图：
  ; 从 x=0 铺满时，它那 56 单位高的底色会盖掉 logo 的上半截（2026-11 真机截图：白卡从拖动条底边才开始）。
  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_NOTIFY} 0 $WizDragX 0 $WizDragW $WizDragH "" $WizDlg
  Pop $WizDrag
  SetCtlColors $WizDrag ${WIZ_C_TEXT} ${WIZ_BG_BAND}
  ${NSD_OnClick} $WizDrag WizOnDrag

  ; 最小化与关闭叉是同一套贴图：两枚都按 32x32 控件、收同样的 pad 画同样的墨色。
  ; 原先最小化是字形 "─"（U+2500），雅黑 Bold 里它仍是细线、还带 ClearType 彩边，和粗叉并排不像一对。
  !insertmacro WizArtCtl "$PLUGINSDIR\wizard-btn-min-$WizArtScale.bmp" $WizMinX $WizTopY $WizCloseSz $WizCloseSz $WizMin
  ${NSD_OnClick} $WizMin WizOnMin

  !insertmacro WizArtCtl "$PLUGINSDIR\wizard-btn-close-$WizArtScale.bmp" $WizCloseX $WizTopY $WizCloseSz $WizCloseSz $WizClose
  ${NSD_OnClick} $WizClose WizOnClickCancel
FunctionEnd

Function WizOnDrag
  Pop $1
  SendMessage $HWNDPARENT ${WM_NCLBUTTONDOWN} ${WIZ_HTCAPTION} 0
FunctionEnd

Function WizOnMin
  Pop $1
  ShowWindow $HWNDPARENT ${WIZ_SW_MINIMIZE}
FunctionEnd

Function WizOnBrowse
  Pop $1
  ${NSD_GetText} $WizEdit $2
  nsDialogs::SelectFolderDialog /NOUNLOAD "${WIZ_T_PICK_FOLDER}" "$2"
  Pop $3
  ${If} $3 != error
    StrCpy $2 $3
  ${EndIf}
  SendMessage $WizEdit ${WM_SETTEXT} 0 "STR:$2"
FunctionEnd

; 安装模式：切档就按该档的默认路径重算 INSTDIR 并回填编辑框。
; 路径单源在 multiUser.nsh 的 setInstallModePer*（读注册表 + 已知文件夹 + /D 覆盖），这里不重抄一份。
Function WizSetMode
  Pop $1
  StrCpy $WizModeAll $1
  ${If} $1 == 1
    !insertmacro setInstallModePerAllUsers
  ${else}
    !insertmacro setInstallModePerUser
  ${endif}
  StrCpy $WizPathShown $INSTDIR
  ${If} $WizEdit != 0
    SendMessage $WizEdit ${WM_SETTEXT} 0 "STR:$INSTDIR"
  ${EndIf}
FunctionEnd

Function WizOnRadioUser
  Pop $1
  Push 0
  Call WizSetMode
  Call WizApplyModeArt
FunctionEnd

Function WizOnRadioAll
  Pop $1
  Push 1
  Call WizSetMode
  Call WizApplyModeArt
FunctionEnd

Function WizMainPre
  ${If} $WizSkinned != 1
    Call WizSkinWindow
    Call WizSweepNative
    StrCpy $WizSkinned 1
  ${EndIf}
  !ifndef INSTALL_MODE_PER_ALL_USERS
    # 提权后的内层实例没有选择权：它存在就是为了装给所有用户，直接跳过这一页（模板 multiUserUi 同此处理）
    ${If} ${UAC_IsInnerInstance}
    ${AndIf} ${UAC_IsAdmin}
      !insertmacro setInstallModePerAllUsers
      Abort
    ${endIf}
  !endif
FunctionEnd

Function WizMain
  ; NSIS 的自定义页只有「创建 + 离开」两格回调（docs 4.5.3），没有 pre 那格，所以前置判断
  ; 只能在创建函数开头自己 Call。被 Call 的函数里 Abort 会把整个创建回调一起掐掉、这一页
  ; 不出现——MUI 的 MUI_PAGE_FUNCTION_CUSTOM 用的就是同一招，builder 的 skipPageIfUpdated
  ; 也是靠它在升级时跳过页面。
  Call WizMainPre
  Call WizSkinBase

  ; 副标题：文字一律真控件，位图只放装饰——控件跟着 DPI 重排，不用为每个倍数重出图；文案本身定死中文。
  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 $WizHeadX $WizSubY $WizBandW $WizRowH "${APP_DESCRIPTION} ${VERSION}" $WizDlg
  Pop $1
  SendMessage $1 ${WM_SETFONT} $WizFont 1
  SetCtlColors $1 ${WIZ_C_TEXT} ${WIZ_BG_BAND}

  ; 安装路径行。allowToChangeInstallationDirectory 关掉时只剩一个只读的位置说明
  !ifdef allowToChangeInstallationDirectory
    nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 $WizPad $WizLabelY $WizBandW $WizRowH "${WIZ_T_INSTALL_TO}" $WizDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $WizFont 1
    SetCtlColors $1 ${WIZ_C_TEXT} ${WIZ_BG_WHITE}

    nsDialogs::CreateControl "EDIT" ${DEFAULT_STYLES}|${WS_TABSTOP}|${ES_AUTOHSCROLL} ${WS_EX_CLIENTEDGE} $WizPad $WizEditY $WizEditW $WizEditH "$INSTDIR" $WizDlg
    Pop $WizEdit
    SendMessage $WizEdit ${WM_SETFONT} $WizFont 1

    nsDialogs::CreateControl "BUTTON" ${DEFAULT_STYLES}|${WS_TABSTOP}|${BS_TEXT} 0 $WizBrowseX $WizEditY $WizBrowseW $WizEditH "${WIZ_T_BROWSE}" $WizDlg
    Pop $WizBrowse
    SendMessage $WizBrowse ${WM_SETFONT} $WizFont 1
    ${NSD_OnClick} $WizBrowse WizOnBrowse
  !else
    nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 $WizPad $WizEditY $WizBandW $WizRowH "$INSTDIR" $WizDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $WizFont 1
    SetCtlColors $1 ${WIZ_C_TEXT} ${WIZ_BG_WHITE}
  !endif

  ; 安装模式：默认仅当前用户，切「所有用户」在离开这一页时提权。
  ; 不用原生 BS_AUTORADIOBUTTON：它的圆点与文字底色是对话框过程替 WM_CTLCOLORBTN 画的 COLOR_BTNFACE，
  ; 落在白卡上就是一块灰，父窗口改画刷与 SetCtlColors 都去不掉（MSDN：这条消息只发给 owner-draw 按钮）。
  ; 改成一枚未选/选中可换的贴图圆点（WizApplyModeArt）+ 一枚文字静态，两者的点击都回到 WizSetMode。
  !ifndef INSTALL_MODE_PER_ALL_USERS
    !insertmacro WizArtCtl "$PLUGINSDIR\wizard-radio-off-$WizArtScale.bmp" $WizPad $WizRadioDotY $WizRadioDotSz $WizRadioDotSz $WizRadioUser
    ${NSD_OnClick} $WizRadioUser WizOnRadioUser
    !insertmacro WizTextCtl "${WIZ_T_FOR_ME}" $WizRadioTextX $WizRadioY $WizRadioTextW $WizRowH $WizFont ${WIZ_C_TEXT} ${WIZ_BG_WHITE} ${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX}|${SS_CENTERIMAGE}|${SS_NOTIFY} $WizRadioUserText
    ${NSD_OnClick} $WizRadioUserText WizOnRadioUser

    !insertmacro WizArtCtl "$PLUGINSDIR\wizard-radio-off-$WizArtScale.bmp" $WizRadio2X $WizRadioDotY $WizRadioDotSz $WizRadioDotSz $WizRadioAll
    ${NSD_OnClick} $WizRadioAll WizOnRadioAll
    !insertmacro WizTextCtl "${WIZ_T_FOR_ALL}" $WizRadioText2X $WizRadioY $WizRadioTextW $WizRowH $WizFont ${WIZ_C_TEXT} ${WIZ_BG_WHITE} ${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX}|${SS_CENTERIMAGE}|${SS_NOTIFY} $WizRadioAllText
    ${NSD_OnClick} $WizRadioAllText WizOnRadioAll

    ${If} $installMode == "all"
      Push 1
      Call WizSetMode
    ${else}
      Push 0
      Call WizSetMode
    ${endif}
  !endif

  ; 主按钮：贴图 + 压在其上的文字，两枚都建在容器里（裸建在主窗口上的静态会被容器整片盖掉，
  ; 抓图像素对过）；点击不再借 id=IDOK，改由 NSD_OnClick 代按原生那枚「安装」。
  !insertmacro WizArtCtl "$PLUGINSDIR\wizard-btn-primary-$WizArtScale.bmp" $WizBtnX $WizBtnY $WizBtnW $WizBtnH $WizCta
  ${NSD_OnClick} $WizCta WizOnClickNext
  !insertmacro WizTextCtl "${WIZ_T_CTA_INSTALL}" $WizBtnX $WizCtaTextY $WizBtnW $WizRowH $WizFontBold ${WIZ_C_ON_PRIMARY} ${WIZ_BG_PRIMARY} ${SS_CENTER}|${SS_CENTERIMAGE} $WizCtaLabel

  Call WizSkinZOrder
  ; 贴图静态没有系统的 hover / 按下态，三态靠定时器轮询光标换图（见 WizHoverTick）。
  ; 定时器必须建在 nsDialogs::Show 之前：Show 跑的是这一页的消息环，之后就没有脚本入口了。
  Call WizLoadHoverArt
  ${NSD_CreateTimer} WizHoverTick ${WIZ_HOVER_MS}
  nsDialogs::Show
FunctionEnd

Function WizMainLeave
  !ifndef INSTALL_MODE_PER_ALL_USERS
    Push $WizModeAll
    Call WizSetMode
  !endif
  ${If} $WizEdit != 0
    ${NSD_GetText} $WizEdit $1
    ${If} $1 != ""
    ${andIf} $1 != $WizPathShown
      # 用户改过路径就用他的；没改就保留 setInstallModePer* 算出来的默认值
      StrCpy $INSTDIR $1
    ${EndIf}
  ${EndIf}
  # 与模板 instFilesPre 同一条 sanitize：路径里不含安装目录名就补一层，免得直接装进 Program Files 根
  ${StrContains} $2 "${APP_FILENAME}" $INSTDIR
  ${If} $2 == ""
    StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
  ${EndIf}

  !ifndef INSTALL_MODE_PER_ALL_USERS
    ${If} $WizModeAll == 1
    ${andIf} ${UAC_IsInnerInstance}
      # 内层实例已经不是管理员（提权被拒或 RunAs 走了非管理员账号），别再往下走
      SetErrorLevel 0x666666
      Quit
    ${endIf}
    ${If} $WizModeAll == 1
    ${andIfNot} ${UAC_IsAdmin}
      ShowWindow $HWNDPARENT ${SW_HIDE}
      !insertmacro UAC_RunElevated
      ${Switch} $0
        ${Case} 0
          ${If} $1 = 3
          ${OrIf} $2 = 0x666666
            MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "${WIZ_T_NEED_ADMIN}"
          ${EndIf}
          ${Break}
        ${Case} 1223
          ${Break}
        ${Case} 1062
          MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "${WIZ_T_NEED_ADMIN}"
          ${Break}
        ${Default}
          MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "${WIZ_T_NEED_ADMIN}"
          ${Break}
      ${EndSwitch}
      ShowWindow $HWNDPARENT ${SW_SHOW}
      BringToFront
      # 提权没成功就留在这一页，不带着「所有用户」的标记往下装（模板 multiUserUi 同此）
      ${IfNot} ${UAC_IsAdmin}
        Abort
      ${EndIf}
    ${endIf}
  !endif
FunctionEnd

Function WizInstPre
  ${If} $WizSkinned != 1
    Call WizSkinWindow
    StrCpy $WizSkinned 1
  ${EndIf}
  Call WizResetMainCtlHandles
  ; 上一页的 nsDialogs 容器到这一刻还活着，它盖不住的东西会漏进新页面：先甩出客户区
  ${If} $WizDlg != 0
    StrCpy $WizDlgPrev $WizDlg
    System::Call 'USER32::SetWindowPos(i $WizDlgPrev, i 0, i -2000, i -2000, i 0, i 0, i ${WIZ_SWP_MOVEONLY}) i.r1'
  ${EndIf}

  ; 记下主窗口此刻的 DLGPROC（这时还是 NSIS 自己的 DialogProc）：下面 WizSkinBase 里的 nsDialogs::Create
  ; 会把它换成插件的 ParentProc，完成态要靠这个原值把它换回去，见 WizInstLeave 末尾那段。
  System::Call 'USER32::GetWindowLongW(i $HWNDPARENT, i ${WIZ_DWLP_DLGPROC}) i.r1'
  StrCpy $WizParentProc $1
  Call WizSkinBase
  SendMessage $WizHead ${WM_SETTEXT} 0 "STR:${WIZ_T_HEAD_INSTALL}"

  ; 自己的进度条 + 百分比 + 状态行（原生那条在甩掉的嵌套页里，看不见）
  nsDialogs::CreateControl "msctls_progress32" ${DEFAULT_STYLES}|${WIZ_PBS_SMOOTH} 0 $WizBarX $WizBarY $WizBarW $WizBarH "" $WizDlg
  Pop $WizBar
  SendMessage $WizBar ${PBM_SETRANGE32} 0 100
  SendMessage $WizBar ${PBM_SETBARCOLOR} 0 ${WIZ_BAR_COLORREF}

  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_RIGHT}|${SS_NOPREFIX}|${SS_CENTERIMAGE} 0 $WizPctX $WizPctY $WizPctW $WizRowH "0%" $WizDlg
  Pop $WizPctText
  SendMessage $WizPctText ${WM_SETFONT} $WizFont 1
  SetCtlColors $WizPctText ${WIZ_C_TEXT} ${WIZ_BG_WHITE}

  nsDialogs::CreateControl "STATIC" ${DEFAULT_STYLES}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 $WizBarX $WizStatusY $WizBarW $WizRowH "${WIZ_T_STATUS_INSTALLING}" $WizDlg
  Pop $WizStatus
  SendMessage $WizStatus ${WM_SETFONT} $WizFont 1
  SetCtlColors $WizStatus ${WIZ_C_TEXT} ${WIZ_BG_WHITE}

  StrCpy $WizPct 0
  Call WizSweepNative
  Call WizSkinZOrder
  ; instfiles 页不能走 nsDialogs::Show：Show 会把插件的消息环跑起来，Section 就永远等在后面。
  ; 只 ShowWindow 显出来，再显式抬到最前——容器是后建的，按兄弟 Z 序却落在下面，不提这一下
  ; 会被主窗口上更早建好的 MUI 页头与品牌行盖住（2026-11 真机截图：整窗只见原生灰底与页头）。
  System::Call 'USER32::ShowWindow(i $WizDlg, i ${WIZ_SW_SHOW}) i.r1'
  Push $WizDlg
  Call WizBringTop
  ; 读数轮询只管安装期间，完成态在 WizInstLeave 里显式 KillTimer（容器那刻还没死，不停它会去改完成态的条子）
  ${NSD_CreateTimer} WizTick ${WIZ_TIMER_MS}
  ; 安装期间的「最小化 / 关闭」也要有 hover：这一页没有主按钮，WizLoadHoverArt 只读确实存在的两枚
  Call WizLoadHoverArt
  ${NSD_CreateTimer} WizHoverTick ${WIZ_HOVER_MS}
FunctionEnd

; 安装期间的进度读数。这段回调不是在 NSIS 自己的消息环里被调用的，而是被 Nsis7z::Extract 内部那个
; 消息泵重入调用的——此刻 extractUsing7za 正把 $OUTDIR 压在全局栈上：
;     Push $OUTDIR / Nsis7z::Extract / Pop $R0 / SetOutPath $R0
; 重入里只要执行了「读窗口」的指令（System::Call、带返回值 var 的 SendMessage、FindWindowExW），
; 栈上就会多留一项，那个 Pop $R0 于是弹到插件的参数（真机 2026-11：$OUTDIR 变成
; "$PLUGINSDIR\System.dll"，随后 File 往这个不存在的目录写卸载器，弹「不能打开要写入的文件」）。
; 所以这里只留已验证平衡的指令：整数运算、StrCpy、PBM_SETPOS、WM_SETTEXT。
; 代价是读不到原生进度条的真实读数，改成按刻度减速的爬坡，封顶 95，最后 5% 由完成态钉住。
Function WizTick
  IntOp $0 95 - $WizPct
  IntOp $0 $0 / 10
  ${If} $0 < 1
    StrCpy $0 1
  ${EndIf}
  IntOp $WizPct $WizPct + $0
  ${If} $WizPct > 95
    StrCpy $WizPct 95
  ${EndIf}
  ${If} $WizBar != 0
    ; PBM_SETPOS 的 wParam 是新位置、lParam 才是重绘标志（MSDN）。两格写反过：位置恒传 0，
    ; 于是条子整场安装都停在 0%，只有完成态那一次写死 100 的能看见。
    SendMessage $WizBar ${PBM_SETPOS} $WizPct 1
    SendMessage $WizPctText ${WM_SETTEXT} 0 "STR:$WizPct%"
  ${EndIf}
FunctionEnd

Function WizInstShow
  ; Section 从这一刻之后开始跑（7z 解包就在里面），定时器从此只能在 WizInstalling=1 下做安全动作
  StrCpy $WizInstalling 1
  ; 页面显示这一刻 NSIS 才把嵌套安装页摆回 (0,0)，再扫一遍并压回最前
  Call WizSweepNative
  Push $WizDlg
  Call WizBringTop
FunctionEnd

; 完成态原地画：instfiles 页没有 nsDialogs 的消息环，这一层的控件收不到脚本回调，所以全部裸建在
; 主窗口上，只借 id=IDOK/IDCANCEL 前进一页或退出。但安装页那个容器到这一刻还活着，
; 它会把裸建的贴图与文字整片盖住（抓图像素对过），所以先把容器藏掉再画这一层。容器只藏不销毁：
; 它身上的 hover 定时器是完成态唯一还能跑脚本的通道（做法见函数末尾）。
Function WizInstLeave
  ; 安装跑完了，下面换成完成态：定时器从这里起回到 NSIS 自己的消息环，可以重新读窗口
  StrCpy $WizInstalling 0
  ; 进度条的轮询只属于安装期间：容器还要活到用户按「立即体验」，定时器会继续跑。
  ; 下面会把同一枚条子推到 100%，不停掉的话它 200ms 后就把 100 写回 95。
  ${NSD_KillTimer} WizTick
  ; 条子下面要接着用（SetParent 到主窗口），先留好句柄再清控件表
  StrCpy $WizBarKeep $WizBar
  Call WizResetMainCtlHandles
  ${If} $WizDlg != 0
    System::Call 'USER32::ShowWindow(i $WizDlg, i 0) i.r1'
    # 句柄从这里起不再代表皮肤层，清掉让 WizSweepNative 把它当系统窗口按住（已是隐藏态，扫到无副作用）
    StrCpy $WizDlg 0
  ${EndIf}

  # 完成态这层也画色块 + logo，与安装页同一套几何（见 WizSkinBase）：底图不再整张进包。
  # 裸建时每建一枚就抬到最前，所以叠序 = 建序的逆序：白底、带、页脚、发丝线、logo，logo 最后抬到最上。
  !insertmacro WizColorStatic 0 0 $WizW $WizH ${WIZ_BG_WHITE}
  StrCpy $WizBackdrop $9
  !insertmacro WizColorStatic 0 0 $WizW $WizBandH ${WIZ_BG_BAND}
  StrCpy $WizBand $9
  !insertmacro WizColorStatic 0 $WizFooterY $WizW $WizFooterH ${WIZ_BG_FOOTER}
  StrCpy $WizFooter $9
  !insertmacro WizColorStatic 0 $WizHairlineY $WizW $WizHairlineH ${WIZ_C_HAIRLINE}
  StrCpy $WizHairline $9
  # 底面先提到最前，后面的文字与按钮再依次压上去。不抬这几下，裸建的子窗口按兄弟 Z 序落在底部，
  # 会被主窗口上的 MUI 页头（id 1034/1046）与品牌行（1028/1256）盖住——真机上就是顶部一条白、底下一行字。
  !insertmacro WizArtStatic "$PLUGINSDIR\wizard-logo-$WizArtScale.bmp" $WizLogoX $WizLogoY $WizLogoSz $WizLogoSz 0
  StrCpy $WizLogo $9

  !insertmacro WizTextStatic "${WIZ_T_HEAD_DONE}" $WizHeadX $WizHeadY $WizBandW $WizHeadH $WizFontHead ${WIZ_C_TEXT} ${WIZ_BG_BAND} ${SS_LEFTNOWORDWRAP}
  StrCpy $WizHead $9

  # 完成态的条子不新建：新建一枚的第一帧是从空开始的，视觉主题会把这次 0→100 演成一段填充动画
  # （真机 2026-11：进度走完后很短的时间内又重走一遍）。把安装期那枚已经走到 95% 的条子 SetParent
  # 到主窗口继续用即可，它保留读数与主题，只补最后 5%。此刻容器还在 (0,0)，条子的客户端坐标与主窗口
  # 一致，位置不用重算；稍后容器被 WizSweepNative 扫走也不会把它带走（它已不是容器的子窗口）。
  ${If} $WizBarKeep != 0
    System::Call 'USER32::IsWindow(i $WizBarKeep) i.r1'
    ${If} $1 != 0
      System::Call 'USER32::SetParent(i $WizBarKeep, i $HWNDPARENT) i.r1'
    ${Else}
      # 容器那层万一先没了：退回新建一枚，宁可闪这一下也不能没有条子
      StrCpy $WizBarKeep 0
    ${EndIf}
  ${EndIf}
  StrCpy $WizBar $WizBarKeep
  ${If} $WizBar == 0
    System::Call 'USER32::CreateWindowExW(i 0, w "msctls_progress32", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${WIZ_WS_CLIP_SIB}|${WIZ_PBS_SMOOTH}, i $WizBarX, i $WizBarY, i $WizBarW, i $WizBarH, i $HWNDPARENT, i 0, i 0, p 0) i.r9'
    StrCpy $WizBar $9
  ${EndIf}
  SendMessage $WizBar ${PBM_SETRANGE32} 0 100
  SendMessage $WizBar ${PBM_SETBARCOLOR} 0 ${WIZ_BAR_COLORREF}
  SendMessage $WizBar ${PBM_SETPOS} 100 1
  # 和上面几枚裸控件一样要显式抬到最前：底面已经占了 Z 序顶端，条子默认落在它下面被整片盖住，
  # 完成态就只剩「100%」这行字、条子不见（安装页同一枚条子是靠 WizSkinZOrder 把底面沉底）
  Push $WizBar
  Call WizBringTop
  System::Call 'USER32::ShowWindow(i $WizBar, i ${WIZ_SW_SHOW}) i.r1'

  !insertmacro WizTextStatic "100%" $WizPctX $WizPctY $WizPctW $WizRowH $WizFont ${WIZ_C_TEXT} ${WIZ_BG_WHITE} ${SS_RIGHT}|${SS_CENTERIMAGE}
  StrCpy $WizPctText $9

  !insertmacro WizArtStatic "$PLUGINSDIR\wizard-btn-primary-$WizArtScale.bmp" $WizBtnX $WizBtnY $WizBtnW $WizBtnH ${WIZ_IDOK}
  StrCpy $WizCta $9
  !insertmacro WizTextStatic "${WIZ_T_CTA_LAUNCH}" $WizBtnX $WizCtaTextY $WizBtnW $WizRowH $WizFontBold ${WIZ_C_ON_PRIMARY} ${WIZ_BG_PRIMARY} ${SS_CENTER}|${SS_CENTERIMAGE}
  StrCpy $WizCtaLabel $9
  !insertmacro WizArtStatic "$PLUGINSDIR\wizard-btn-close-$WizArtScale.bmp" $WizCloseX $WizTopY $WizCloseSz $WizCloseSz ${WIZ_IDCANCEL}
  StrCpy $WizClose $9

  # Section 结束那一刻 NSIS 把原生按钮、品牌行与 MUI 页头又显示回来（探针实测 9 秒后仍 vis=True），
  # 画完这一层要再整层扫一遍
  ; 「立即体验」与 ✕ 是新裸建的，贴图句柄得重读一遍。hover 定时器不在这里重建——插件收到这次
  ; WM_NOTIFY_OUTER_NEXT、处理完本函数返回后就会销毁 g_dialog.hwDialog，安装页容器与它上面的定时器
  ; 正是在这一刻一起死的（这正是之前完成态完全没有 hover 的原因）。先把 DLGPROC 换回 NSIS 自己的，
  ; 否则下面这次 Create 会把 ParentProc 自己存成「上一层」，下一条消息就自我递归；再 Create 一张空
  ; 对话框把 g_dialog.hwDialog 挪过去：插件销毁的是这张空的，容器与那只 80ms 定时器就活到完成态。
  ; 新的这张不建控件也不 Show，Create 按 1018（IDC_CHILDRECT）的矩形摆，本身没有 WS_VISIBLE。
  ; 取不到原 DLGPROC 就整段跳过：宁可完成态没有 hover，也不能让 Create 把 ParentProc 存成「上一层」。
  Call WizLoadHoverArt
  ${If} $WizParentProc != 0
    System::Call 'USER32::SetWindowLongW(i $HWNDPARENT, i ${WIZ_DWLP_DLGPROC}, i $WizParentProc) i.r1'
    nsDialogs::Create 1018
    Pop $1
  ${EndIf}
  Call WizSweepNative
  System::Call 'USER32::RedrawWindow(i $HWNDPARENT, p 0, i 0, i ${WIZ_RDW_ALL}) i.r1'
FunctionEnd

; 「立即体验」= 点它（id=IDOK）前进一页。第二张安装页没有 section 可跑，进入函数是这一刻之后
; 唯一还会被调到的脚本入口：在这里拉起程序再退出。不碰 nsDialogs，也就没有 0xC000041D。
Function WizFinishPre
  ; 进最后一页时 NSIS 又显示一遍原生 chrome；皮肤那几枚句柄还立着，扫一遍把它们藏回去
  Call WizSweepNative
  # 不能 !insertmacro StartApp：common.nsh 的 StartApp 宏体第一行是 Var /GLOBAL startAppArgs，
  # 而单 pass 里 installSection.nsh 的静默/强制启动分支已经展开过一次 doStartApp→StartApp，
  # 宏再展开一次就是变量重复声明，makensis 直接报 variable "startAppArgs" already declared。
  # 模板的交互式完成页同样不插这个宏，它自带的 Function StartApp 把这四行平展开
  # （见 assistedInstaller.nsh），这里照抄；$1 只在 Quit 前用，不占安装页的寄存器。
  ${if} ${isUpdated}
    StrCpy $1 "--updated"
  ${else}
    StrCpy $1 ""
  ${endif}
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  Quit
FunctionEnd

; 页面链：自定义页只收「创建 + 离开」两格（PageCallbacks 给三个参数会被判成语法错误，MUI 那种
; 三参写法是包在 PageEx instfiles / directory 里的，中间那格是 show 函数）；前置判断挪进创建函数
; 开头自己 Call，见 WizMain。安装页与完成页是内置 instfiles 页，三参 = pre + show + leave，
; 最后一张只给 pre——它没有 section 可跑，pre 里拉起程序再退出。
PageEx custom
  PageCallbacks WizMain WizMainLeave
PageExEnd

Page instfiles WizInstPre WizInstShow WizInstLeave
Page instfiles WizFinishPre
