; NSIS 无边框皮肤探针 —— 不参与打包，只回答几何与机制问题。
;   node tools/installer-lab/make-lab-art.cjs
;   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/run-lab.ps1
; 答案落在同目录 lab.log，问题编号写在下面，日志行都带 [Tn] 前缀：
;   T1 原生向导控件的 id/class/矩形（Next/Cancel/Back、页面面积、进度条、状态文字、BrandingText）
;      答：三枚都是 Button 类的兄弟，id 1=Next（完成态文案变 &Close）、2=Cancel、3=Back；
;      1000=BrandingText、1016=分隔线（Static 399x2）；进度条 msctls_progress32、状态文字 Completed、
;      详情 SysListView32 与 Show details 全在 instfiles 那张嵌套 #32770（399x211）里，甩掉那层就一起没了。
;   T2 剥边框 + 按 DPI 改尺寸 + 圆角区域能不能成立
;      答：能。SetWindowLong 去掉 WS_CAPTION|WS_THICKFRAME、SetWindowPos 改客户区即可，圆角靠 Region。
;   T3 nsDialogs::Create 传入的控件 id 如何决定对话框矩形；像素坐标与 u 单位坐标差多少
;      答：nsDialogs::Create 传 id=0 时对话框只有 399x211（沿用向导页面积），要自己 SetWindowPos 撑满；
;      u 单位是 1/1000 客户区，和像素不等，皮肤层一律按像素算。
;   T4 STATIC+SS_REALSIZECONTROL 拉图、BUTTON+BS_BITMAP 贴图、SS_NOTIFY 收不收得到点击
;      答：两条贴图路线都成立（bg.bmp 拉满、btn-plain.bmp 贴原生 Next）。BS_BITMAP 不缩放，图多大控件开多大；
;      NSIS 之后还会往原生按钮上写文案，所以按钮上的字一律另开一枚不带 SS_NOTIFY 的 STATIC 压上去
;      （HTTRANSPARENT，点击穿到下面的兄弟）。裸建 STATIC 只要把控件 id 填成 IDOK/IDCANCEL，
;      点击就能借主对话框的 WM_COMMAND 干活——实测 id=2 的 ✕ 退出码 1。
;   T5 页面切走后上一页控件是否销毁；instfiles 页能否再建一套皮肤层（不 Show 只 ShowWindow）
;      答：nsDialogs 建的控件在 instfiles 进入完成态那刻被整体销毁（13 枚原生控件全活着，3 枚 nsDialogs 的没了）；
;      裸建 Win32 子窗口不受影响，所以完成态必须裸建。
;   T6 NSD_CreateTimer 在 Section 执行期间是否继续回调 —— 决定「百分比」能不能做
;      答：期间照回调，脚本驱动只增不减的百分比可行；但定时器随 nsDialogs 层一起死，完成态之后没有回调可用。
;   T7 原生进度条 GETRANGE/GETPOS 读数与 SETBARCOLOR 改色
;      答：读数可用；改色靠 PBM_SETBARCOLOR。原生条在嵌套页里，甩掉嵌套页就等于没了，百分比自己画。
;   T8 无边框窗口靠 WM_NCLBUTTONDOWN/HTCAPTION 拖动的手感；完成态能否原地画在存活的 inst 皮肤层上（不另起向导页）
;      答：拖动路线成立（SS_NOTIFY 的 STATIC 在按下时就发 STN_CLICKED，此时 OnDrag 发
;      WM_NCLBUTTONDOWN/HTCAPTION 能进移动循环），手感待真机目测。完成态可以原地画：
;      在 instfiles 的 Leave 函数里裸建子窗口 + 甩掉原生 chrome 与嵌套页，点原生 Next 直接装完退出（码 0）。
;      反面结论：另起一张自定义页（Page custom）来画完成态会崩在 0xC000041D，那页根本不该存在。
;      代价：完成态裸建的皮肤层接不到鼠标，拖动没了（原生三枚按钮之外没有可点的控件），只能靠 ✕ 与「立即体验」。
;   T9 文本 STATIC 压在贴图上会带一块按钮面灰底——换掉 #32770 的类画刷成白色能不能消掉
;      答：类画刷没用（读回来是 0，灰底是对话框过程替 WM_CTLCOLORSTATIC 回的 COLOR_BTNFACE）。
;      可行的是 SetCtlColors 把控件自己的背景填成它底下那块贴图的颜色，色一样就看不出方框；
;      参数是 0xRRGGBB 不是 0xBBGGRR（写反出来是橙色）。挂在主窗口下的裸建 STATIC 用它不崩（实测两枚按钮点完正常退出）。
;   另两条踩出来的硬规矩：主窗口默认没有 WS_CLIPCHILDREN，皮肤层与原生控件互不裁剪会互相糊掉，
;   要连 WS_CLIPSIBLINGS 一起补；System::Call 的字符串里 "$PLUGINSDIR\$2" 这种写法会被当成转义，
;   变量不展开，拼路径只能用正斜杠。
;   编译期的规矩不在这里答：探针回答的是几何与机制，编译期那几条（!include 的解析顺序与 cwd/stdin、
;   插件目录要指到 nsis-resources、页面回调的格子数、-WX 下哪些警告直接算失败、BOM 的正反向要求）
;   各自写在自己那条被踩到的位置上——run-lab.ps1 / check-skin.ps1 的头部、skin-check.nsi 的对应行，
;   以及 build/wizard.nsh 的文案块与页面链。这里只留指路牌，免得同一结论抄三份、改一处漏两处。
Unicode True
Name "NSIS Skin Lab"
InstallDir "$TEMP\nsis-lab"
RequestExecutionLevel user
Caption "NSIS Skin Lab"
BrandingText "lab-brand"
ShowInstDetails nevershow

!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "WinCore.nsh"
!include "nsDialogs.nsh"
!include "FileFunc.nsh"

; electron-builder 是把插件目录写成 !addplugindir 传进脚本的，探针照同样的路子；
; 不写这行会报 unknown plugin command，因为这份 NSIS 的 dll 放在 Plugins\x86-unicode 子目录里
!addplugindir "${NSISDIR}\Plugins\x86-unicode"
!ifdef LAB_RES_PLUGINS
  !addplugindir "${LAB_RES_PLUGINS}"
!endif

!define LAB_W 620
!define LAB_H 420
!define LAB_BAND 170
!define LAB_GWL_STYLE -16
!define LAB_GWL_EXSTYLE -20
!define LAB_WS_FRAME 0x00C40000          ; WS_CAPTION | WS_THICKFRAME
!define LAB_WS_CLIP_CHILD 0x02000000     ; WS_CLIPCHILDREN：父窗口擦背景时不许盖住子窗口
!define LAB_WS_CLIP_SIB 0x04000000       ; WS_CLIPSIBLINGS：兄弟窗口互绘时各剪各的矩形
!define LAB_WS_EX_EDGE 0x00000301        ; WS_EX_DLGMODALFRAME | WS_EX_CLIENTEDGE | WS_EX_WINDOWEDGE
!define LAB_SWP_FRAMECHANGED 0x0020
!define LAB_SWP_NOZORDER 0x0004
!define LAB_LR_LOADFROMFILE 0x00000010
!define LAB_IMAGE_BITMAP 0
!define LAB_HTCAPTION 2
!define LAB_PBS_SMOOTH 0x01
!ifndef BM_SETIMAGE
  !define BM_SETIMAGE 0x00F7
!endif

; $8/$9 只给 Log 用（文件句柄与字符串），其余函数一律避开
Var LogFile
Var Dpi
Var WinW
Var WinH
Var Skinned
Var HFont
Var HFontBold
Var HFontBig
Var HDlg
Var HDlg2
Var HDlgPrev
Var HFinBg
Var HFinHead
Var HFinCta
Var HFinClose
Var HFinCtaBtn
Var HFinPct
Var FinImg
Var HBg
Var HEditPath
Var HBrowse
; 主页面裸建的两枚「借对话框命令干活」的控件，进安装页前要自己收掉
Var HMainCta
Var HMainCtaLbl
Var HMainClose
Var HRadioAll
Var HRadioUser
Var HBarMine
Var HPct
Var HHead
Var HStatus
Var HMin
Var HDrag
Var TickCount
Var TickSeenInPage
Var BarHwnd
Var BarId
Var TxtHwnd
Var TxtId
Var NextHwnd
Var NextId
Var ProbeTick
Var SectionDone
Var FinishShown
Var BarPos
Var BarMax
Var BarMin
Var BarPct
Var StepIdx
Var NativePos
Var MyPct

; Dump 专用，避免和调用方抢寄存器
Var DtParent
Var DtTag
Var DtLine
Var DtId
Var DtHwnd
Var DtA
Var DtB
Var DtC
Var DtD
Var DtPtr
Var DtX0
Var DtY0
Var DtCls
Var DtTxt
Var DtStyle
Var DtVis
Var FindClass
Var FindOut
Var FindId

!macro LogNew s
  Push "${s}"
  Call Log
!macroend

!macro LogVar s
  Push "$s"
  Call Log
!macroend

Function .onInit
  ; LogicLib 比较空串和 0 走的是字符串比较，'' != '0'，所以开关变量必须显式初始化
  StrCpy $Skinned 0
  StrCpy $ProbeTick 0
  StrCpy $SectionDone 0
  StrCpy $FinishShown 0
  StrCpy $TickCount 0
  StrCpy $MyPct 0
  StrCpy $LogFile "$EXEDIR\lab.log"
  Delete $LogFile
  !insertmacro LogNew "[init] exe=$EXEDIR"
  InitPluginsDir
  File /oname=$PLUGINSDIR\bg.bmp "art\bg.bmp"
  File /oname=$PLUGINSDIR\btn-plain.bmp "art\btn-plain.bmp"
  File /oname=$PLUGINSDIR\btn-close.bmp "art\btn-close.bmp"
  CreateDirectory "$TEMP\nsis-lab"
FunctionEnd

; 完成页进没进到，光看 lab.log 里那一行不够——再落一枚独立文件，两条路都哑了才是真没跑
Function .onGUIEnd
  Push "[end] onGUIEnd sectionDone=$SectionDone finishShown=$FinishShown ticks=$TickCount"
  Call Log
FunctionEnd

Function .onInstFailed
  Push "[end] inst failed"
  Call Log
FunctionEnd

Function Log
  Pop $8
  ClearErrors
  FileOpen $9 "$LogFile" "a"
  ${If} ${Errors}
    ClearErrors
    FileOpen $9 "$LogFile" "w"
    ${If} ${Errors}
      Return
    ${EndIf}
  ${EndIf}
  FileSeek $9 0 END
  FileWrite $9 "$8$\r$\n"
  FileClose $9
FunctionEnd

; 按 id 1..1200 扫 $DtParent 的子控件，逐条落日志（EnumChildWindows 要回调，NSIS 给不了）
; 结构体一律 System::Alloc + i rN 传入 + *$ptr(...) 读回，和仓库模板 getProcessInfo.nsh 的写法一致
Function Dump
  Pop $DtTag
  System::Alloc 8
  Pop $DtPtr
  System::Call '*$DtPtr(i 0, i 0)'
  System::Call 'USER32::ClientToScreen(i $DtParent, i $DtPtr) i.r1'
  System::Call '*$DtPtr(i.r2,i.r3)'
  System::Free $DtPtr
  StrCpy $DtX0 $2
  StrCpy $DtY0 $3
  Push "[$DtTag] parent=$DtParent clientOrigin=$DtX0,$DtY0 c2sRet=$1"
  Call Log
  !insertmacro LogNew "  dump scan begin"
  StrCpy $DtId 0
dump_next:
  IntOp $DtId $DtId + 1
  ${If} $DtId > 1400
    Goto dump_done
  ${EndIf}
  GetDlgItem $DtHwnd $DtParent $DtId
  ${If} $DtHwnd <> 0
    System::Alloc 16
    Pop $DtPtr
    System::Call 'USER32::GetWindowRect(i $DtHwnd, i $DtPtr) i.r1'
    System::Call '*$DtPtr(i.r2,i.r3,i.r4,i.r5)'
    System::Free $DtPtr
    IntOp $DtA $2 - $DtX0
    IntOp $DtB $3 - $DtY0
    IntOp $DtC $4 - $DtX0
    IntOp $DtD $5 - $DtY0
    System::Call 'USER32::GetClassNameW(i $DtHwnd, w .r0, i 128)'
    StrCpy $DtCls $0
    System::Call 'USER32::GetWindowTextW(i $DtHwnd, w .r0, i 128)'
    StrCpy $DtTxt $0
    System::Call 'USER32::GetWindowLongW(i $DtHwnd, i ${LAB_GWL_STYLE}) i .r0'
    StrCpy $DtStyle $0
    System::Call 'USER32::IsWindowVisible(i $DtHwnd) i .r0'
    StrCpy $DtVis $0
    StrCpy $DtLine "  id=$DtId hwnd=$DtHwnd vis=$DtVis rectRet=$1 rc=($DtA,$DtB)-($DtC,$DtD) cls=$DtCls style=$DtStyle txt=$DtTxt"
    Push $DtLine
    Call Log
  ${EndIf}
  Goto dump_next
dump_done:
  !insertmacro LogNew "  dump scan end"
FunctionEnd

Var WalkHwnd
Var WalkDepth
Var WalkChild
Var WalkLimit

; 递归遍历窗口树，把 class/矩形/文字全部落日志——原生进度条与状态文字到底挂在谁下面，靠这个看
Function WalkNode
  Pop $WalkHwnd
  Pop $WalkDepth
  IntOp $WalkLimit $WalkLimit + 1
  ${If} $WalkLimit > 120
    Return
  ${EndIf}
  System::Call 'USER32::GetClassNameW(i $WalkHwnd, w .r0, i 128)'
  StrCpy $DtCls $0
  System::Call 'USER32::GetWindowTextW(i $WalkHwnd, w .r0, i 128)'
  StrCpy $DtTxt $0
  System::Call 'USER32::IsWindowVisible(i $WalkHwnd) i.r1'
  System::Alloc 16
  Pop $DtPtr
  System::Call 'USER32::GetWindowRect(i $WalkHwnd, i $DtPtr) i.r2'
  System::Call '*$DtPtr(i.r3,i.r4,i.r5,i.r6)'
  System::Free $DtPtr
  IntOp $7 $5 - $3
  IntOp $8 $6 - $4
  Push "  d=$WalkDepth hwnd=$WalkHwnd vis=$1 size=$7x$8 cls=$DtCls txt=$DtTxt"
  Call Log
  ${If} $WalkDepth >= 3
    Return
  ${EndIf}
  System::Call 'USER32::GetWindow(i $WalkHwnd, i 5) i.r0'   ; GW_CHILD
  StrCpy $WalkChild $0
walk_next:
  ${If} $WalkChild == 0
    Return
  ${EndIf}
  IntOp $1 $WalkDepth + 1
  Push $WalkDepth
  Push $WalkChild
  Push $1
  Push $WalkChild
  Call WalkNode
  Pop $WalkChild
  Pop $WalkDepth
  System::Call 'USER32::GetWindow(i $WalkChild, i 2) i.r0'  ; GW_HWNDNEXT
  StrCpy $WalkChild $0
  Goto walk_next
FunctionEnd

; 找第一个 class 匹配的子孙（进度条、状态文字都靠 class 认，不靠猜 id）
Function FindByClass
  Pop $DtParent
  Pop $FindClass
  StrCpy $FindOut 0
  StrCpy $FindId 0
  StrCpy $DtId 0
find_next:
  IntOp $DtId $DtId + 1
  ${If} $DtId > 1400
    Goto find_done
  ${EndIf}
  GetDlgItem $DtHwnd $DtParent $DtId
  ${If} $DtHwnd <> 0
    System::Call 'USER32::GetClassNameW(i $DtHwnd, w .r0, i 128)'
    ${If} $0 == $FindClass
      StrCpy $FindOut $DtHwnd
      StrCpy $FindId $DtId
      Goto find_done
    ${EndIf}
  ${EndIf}
  Goto find_next
find_done:
  Push $FindId
  Push $FindOut
FunctionEnd

Function MakeFonts
  IntOp $1 13 * $Dpi
  IntOp $1 $1 / 96
  System::Call 'GDI32::CreateFontW(i -$1, i 0, i 0, i 0, i 400, i 0, i 0, i 0, i 1, i 0, i 2, i 5, i 32, w "Microsoft YaHei UI") i.r0'
  StrCpy $HFont $0
  IntOp $1 18 * $Dpi
  IntOp $1 $1 / 96
  System::Call 'GDI32::CreateFontW(i -$1, i 0, i 0, i 0, i 700, i 0, i 0, i 0, i 1, i 0, i 2, i 5, i 32, w "Microsoft YaHei UI") i.r0'
  StrCpy $HFontBold $0
  IntOp $1 24 * $Dpi
  IntOp $1 $1 / 96
  System::Call 'GDI32::CreateFontW(i -$1, i 0, i 0, i 0, i 700, i 0, i 0, i 0, i 1, i 0, i 2, i 5, i 32, w "Microsoft YaHei UI") i.r0'
  StrCpy $HFontBig $0
  Push "[T4] fonts h=$HFont bold=$HFontBold big=$HFontBig dpi=$Dpi"
  Call Log
FunctionEnd

Function SkinWindow
  ; 返回值一律用 ) i.rN 捕获，不靠 Pop——上一轮 dpi= 是空串，怀疑 Pop 取到的根本不是这条调用的返回
  System::Call 'USER32::GetDC(i $HWNDPARENT) i.r1'
  Push "[T2] GetDC=$1"
  Call Log
  System::Call 'GDI32::GetDeviceCaps(i r1, i 88) i.r2'
  Push "[T2] LOGPIXELSX via i r1=$2"
  Call Log
  System::Call 'GDI32::GetDeviceCaps(i $1, i 88) i.r3'
  Push "[T2] LOGPIXELSX via i $1=$3"
  Call Log
  System::Call 'USER32::ReleaseDC(i $HWNDPARENT, i r1) i.r4'
  ${If} $2 > 0
    StrCpy $Dpi $2
  ${Else}
    StrCpy $Dpi $3
  ${EndIf}
  ${If} $Dpi <= 0
    StrCpy $Dpi 96
    !insertmacro LogNew "[T2] dpi unreadable, fallback 96"
  ${EndIf}
  IntOp $WinW ${LAB_W} * $Dpi
  IntOp $WinW $WinW / 96
  IntOp $WinH ${LAB_H} * $Dpi
  IntOp $WinH $WinH / 96

  System::Call 'USER32::GetWindowLongW(i $HWNDPARENT, i ${LAB_GWL_STYLE}) i.r3'
  IntOp $4 $3 & ${LAB_WS_FRAME}
  IntOp $4 0 - $4
  IntOp $4 $4 - 1
  IntOp $3 $3 & $4
  ; 主窗口默认不带 WS_CLIPCHILDREN，皮肤层与原生控件互不裁剪：谁最后画谁把别人糊掉（实测文字就是这么没了的）
  IntOp $3 $3 | ${LAB_WS_CLIP_CHILD}
  System::Call 'USER32::SetWindowLongW(i $HWNDPARENT, i ${LAB_GWL_STYLE}, i r3) i.r5'
  System::Call 'USER32::GetWindowLongW(i $HWNDPARENT, i ${LAB_GWL_EXSTYLE}) i.r3'
  IntOp $4 $3 & ${LAB_WS_EX_EDGE}
  IntOp $4 0 - $4
  IntOp $4 $4 - 1
  IntOp $3 $3 & $4
  System::Call 'USER32::SetWindowLongW(i $HWNDPARENT, i ${LAB_GWL_EXSTYLE}, i r3) i.r6'
  Push "[T2] style before=$3 setStyleRet=$5 setExStyleRet=$6"
  Call Log

  System::Call 'USER32::GetSystemMetrics(i 0) i.r5'
  System::Call 'USER32::GetSystemMetrics(i 1) i.r6'
  IntOp $5 $5 - $WinW
  IntOp $5 $5 / 2
  IntOp $6 $6 - $WinH
  IntOp $6 $6 / 2
  System::Call 'USER32::SetWindowPos(i $HWNDPARENT, i 0, i r5, i r6, i $WinW, i $WinH, i ${LAB_SWP_FRAMECHANGED}|${LAB_SWP_NOZORDER}) i.r7'
  Push "[T2] setWindowPos ret=$7 want=${LAB_W}x${LAB_H} @$Dpi dpi -> $WinW x $WinH pos=$5,$6"
  Call Log
  Push $HWNDPARENT
  Call RectOf

  IntOp $7 12 * $Dpi
  IntOp $7 $7 / 96
  System::Call 'GDI32::CreateRoundRectRgn(i 0, i 0, i $WinW, i $WinH, i r7, i r7) i.r1'
  System::Call 'USER32::SetWindowRgn(i $HWNDPARENT, i r1, i 1) i.r2'
  Push "[T2] rgn=$1 setWindowRgn ret=$2 radius=$7"
  Call Log

  Call MakeFonts
FunctionEnd

; 原生向导按钮与 BrandingText：先认出 id 再藏，别按死数字猜
Function HideNativeChrome
  Push "Button"
  Push $HWNDPARENT
  Call FindByClass
  Pop $1
  Pop $2
  StrCpy $NextHwnd $1
  StrCpy $NextId $2
  ${If} $NextHwnd != 0
    ShowWindow $NextHwnd 0
    ShowWindow $2 0
  ${EndIf}
  ; Back/Cancel 同为 Button，逐个 id 试探太脆，这里直接按 NSIS 固定 id 藏掉并记录读数
  ${For} $3 1 4
    GetDlgItem $4 $HWNDPARENT $3
    ${If} $4 != 0
      ShowWindow $4 0
      Push "[T1] hid native id=$3 hwnd=$4"
      Call Log
    ${EndIf}
  ${Next}
  GetDlgItem $4 $HWNDPARENT 1000
  ${If} $4 != 0
    Push "[T1] id1000 hwnd=$4 (BrandingText 候选)"
    Call Log
  ${EndIf}
FunctionEnd

; 建一层铺满客户区的皮肤。parent 传 $HDlg（nsDialogs 对话框）或 $HWNDPARENT（直接挂主窗口）
Var SkinTag

Function CreateSkinLayer
  Pop $SkinTag
  nsDialogs::Create 1018
  Pop $HDlg
  System::Call 'USER32::GetParent(i $HDlg) i.r1'
  Push "[T3] layer $SkinTag dlg=$HDlg parent=$1 hwndparent=$HWNDPARENT static1018=$TxtHwnd"
  Call Log
  Push $HDlg
  Call RectOf
  System::Call 'USER32::SetWindowPos(i $HDlg, i 0, i 0, i 0, i $WinW, i $WinH, i 0x0014) i.r1'
  Push "[T3] resize dlg to $WinW x $WinH ret=$1"
  Call Log
  Push $HDlg
  Call RectOf
  ${If} $SkinTag == "inst"
    StrCpy $HDlg2 $HDlg
  ${EndIf}
  StrCpy $DtParent $HDlg
  Push "[T3] dialog rect for $SkinTag"
  Call Dump

  ; T9：文本 STATIC 的背景是父对话框 WM_CTLCOLORSTATIC 返回的类画刷（#32770 默认是按钮面灰 240,240,240），
  ; 换掉整类画刷成白色，看压在贴图上的文字是不是不再带灰底。注意这是改类不是改窗口，本机所有 #32770 一起跟着变
  System::Call 'gdi32::CreateSolidBrush(i 0x00FFFFFF) i.r1'
  IntOp $5 0 - 101
  System::Call 'USER32::SetClassLongW(i $HDlg, i $5, i r1) i.r2'
  Push "[T9] white class brush old=$2 new=$1 idx=$5"
  Call Log

  ; 背景图：SS_REALSIZECONTROL 让一张 620x420 的图跟着 DPI 尺寸拉伸
  ${If} ${FileExists} "$PLUGINSDIR\bg.bmp"
    !insertmacro LogNew "[T4] bg.bmp exists in pluginsdir"
  ${Else}
    !insertmacro LogNew "[T4] bg.bmp MISSING in pluginsdir"
  ${EndIf}
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\bg.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r1'
  Push "[T4] LoadImage bg.bmp=$1"
  Call Log
  ; BgImage 的图名是位置参数：写成 /BITMAP "x" 会把 /BITMAP 当成文件名吃掉
  BgImage::SetBg /NOREPEAT /HWND $HDlg "$PLUGINSDIR\bg.bmp"
  Pop $2
  Push "[T4] BgImage SetBg ret=$2"
  Call Log
  ; 整窗贴图：这枚 STATIC 必须是对话框的第一个子控件，后面的文本控件才压在它上面
  nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_BITMAP}|${SS_REALSIZECONTROL} 0 0 0 $WinW $WinH "" $HDlg
  Pop $HBg
  SendMessage $HBg ${STM_SETIMAGE} 0 $1
  Push "[T4] bg static hwnd=$HBg img=$1 size=$WinW x $WinH"
  Call Log
  !insertmacro LogNew "[T4] bg done"

  ; 拖动条：盖在品牌带上，点击即进入系统移动循环。它是一枚无字 STATIC，不设色就是一整块灰（实测盖住标题）
  IntOp $2 $WinW - 200
  nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_NOTIFY} 0 0 0 $2 56 "" $HDlg
  Pop $HDrag
  SetCtlColors $HDrag 0x202020 0x00EAF4FE
  ${NSD_OnClick} $HDrag OnDrag
  !insertmacro LogNew "[T4] drag done"

  ; 最小化留在 nsDialogs 层（要靠 ${NSD_OnClick} 才能执行脚本代码）；关闭不放这儿了，
  ; 见下面裸建 id=IDCANCEL 的那枚——退出用不着回调插件
  IntOp $2 $WinW - 46
  nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_NOTIFY}|${SS_CENTER} 0 $2 12 30 30 "—" "" $HDlg
  Pop $HMin
  SendMessage $HMin ${WM_SETFONT} $HFont 1
  SetCtlColors $HMin 0x202020 0x00EAF4FE
  ${NSD_OnClick} $HMin OnMin
  !insertmacro LogNew "[T4] min done"

  ${If} $SkinTag == "main"
    ; 标题与说明：文本一律真控件，位图只放装饰，这样换语言不用重画图
    ; T9 的正式验法：在 nsDialogs 层的文字 STATIC 上调 SetCtlColors，看它和 nsDialogs 自己的子类化
    ; 会不会抢同一条 WNDPROC 链（页面一前进就崩），以及灰底是不是真能消掉。
    ; 上面那条 SetClassLongW 换类画刷的试验已经否掉了，留在这段注释里只说明「为什么不走那条路」
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 110 46 300 34 "AppApiProxy" $HDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $HFontBig 1
    SetCtlColors $1 0x202020 0x00EAF4FE
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 110 84 300 22 "HTTP / WebSocket 代理与 Mock 工具  1.0.6" $HDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $HFont 1
    SetCtlColors $1 0x202020 0x00EAF4FE

    IntOp $2 $WinH - 150
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 28 $2 100 22 "安装到" $HDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $HFont 1
    SetCtlColors $1 0x202020 0x00FFFFFF

    IntOp $2 $WinH - 118
    IntOp $3 $WinW - 28
    IntOp $4 $3 - 100
    IntOp $4 $4 - 28
    nsDialogs::CreateControl "EDIT" ${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${ES_AUTOHSCROLL} ${WS_EX_CLIENTEDGE} 28 $2 $4 26 "$INSTDIR" $HDlg
    Pop $HEditPath
    SendMessage $HEditPath ${WM_SETFONT} $HFont 1

    IntOp $5 $3 - 96
    nsDialogs::CreateControl "BUTTON" ${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${BS_TEXT} 0 $5 $2 96 26 "更改..." $HDlg
    Pop $HBrowse
    SendMessage $HBrowse ${WM_SETFONT} $HFont 1
    ${NSD_OnClick} $HBrowse OnBrowse

    IntOp $2 $WinH - 84
    nsDialogs::CreateControl "BUTTON" ${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${BS_AUTORADIOBUTTON} 0 28 $2 150 22 "仅为当前用户" $HDlg
    Pop $HRadioUser
    SendMessage $HRadioUser ${WM_SETFONT} $HFont 1
    IntOp $3 28 + 170
    nsDialogs::CreateControl "BUTTON" ${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${BS_AUTORADIOBUTTON} 0 $3 $2 150 22 "为所有用户" $HDlg
    Pop $HRadioAll
    SendMessage $HRadioAll ${WM_SETFONT} $HFont 1

    ; 主按钮不放在 nsDialogs 层：BS_BITMAP 在启用视觉主题的机器上会被按钮自绘盖掉，
    ; 实测渲成一整块空灰框（完成态那枚同样做法的裸建 STATIC 是蓝的，差别就在这层主题）。
    ; 改成裸建 SS_NOTIFY STATIC + 控件 id=IDOK——点击等于按下一步，脚本一行回调都不用写
    IntOp $2 $WinW - 28
    IntOp $2 $2 - 150
    IntOp $3 $WinH - 52
    System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR/btn-plain.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r9'
    System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_NOTIFY}|${SS_BITMAP}, i $2, i $3, i 150, i 40, i $HWNDPARENT, i 1, i 0, p 0) i.r4'
    StrCpy $HMainCta $4
    SendMessage $HMainCta ${STM_SETIMAGE} 0 $9
    Push $HMainCta
    Call BringTop
    IntOp $2 $WinW - 28
    IntOp $2 $2 - 150
    IntOp $3 $WinH - 52
    System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "立即安装", i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_CENTER}, i $2, i $3, i 150, i 40, i $HWNDPARENT, i 0, i 0, p 0) i.r4'
    StrCpy $HMainCtaLbl $4
    SendMessage $HMainCtaLbl ${WM_SETFONT} $HFontBold 1
    SetCtlColors $HMainCtaLbl 0xFFFFFF 0x001989FA
    Push $HMainCtaLbl
    Call BringTop
    ; 关闭：裸建 SS_NOTIFY STATIC，控件 id 填 IDCANCEL，走的就是按下原生 Cancel 那条路
    IntOp $2 $WinW - 40
    System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR/btn-close.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r9'
    System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_NOTIFY}|${SS_BITMAP}, i $2, i 8, i 32, i 32, i $HWNDPARENT, i 2, i 0, p 0) i.r4'
    StrCpy $HMainClose $4
    SendMessage $HMainClose ${STM_SETIMAGE} 0 $9
    Push $HMainClose
    Call BringTop
    Push "[T4] main raw cta=$HMainCta lbl=$HMainCtaLbl close=$HMainClose at ($2,$3)"
    Call Log
  ${Else}
    StrCpy $HHead "正在安装"
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 110 46 320 34 "$HHead" $HDlg
    Pop $HHead
    SendMessage $HHead ${WM_SETFONT} $HFontBig 1
    SetCtlColors $HHead 0x202020 0x00EAF4FE
    !insertmacro LogNew "[T4] head done"

    ; 我们自己的进度条 + 百分比（T6/T7 的读数往这里写）
    IntOp $2 $WinH - 130
    IntOp $3 $WinW - 56
    nsDialogs::CreateControl "msctls_progress32" ${WS_CHILD}|${WS_VISIBLE}|${LAB_PBS_SMOOTH} 0 28 $2 $3 10 "" $HDlg
    Pop $HBarMine
    SendMessage $HBarMine ${PBM_SETRANGE32} 0 100
    SendMessage $HBarMine ${PBM_SETBARCOLOR} 0 0x00F98919
    !insertmacro LogNew "[T4] bar done"
    IntOp $4 $WinW - 28
    IntOp $4 $4 - 60
    IntOp $2 $WinH - 112
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_RIGHT}|${SS_NOPREFIX} 0 $4 $2 60 20 "0%" $HDlg
    Pop $HPct
    SendMessage $HPct ${WM_SETFONT} $HFont 1
    SetCtlColors $HPct 0x202020 0x00FFFFFF
    !insertmacro LogNew "[T4] pct done"
    IntOp $2 $WinH - 88
    nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX} 0 28 $2 $3 20 "-" $HDlg
    Pop $1
    SendMessage $1 ${WM_SETFONT} $HFont 1
    SetCtlColors $1 0x202020 0x00FFFFFF
    StrCpy $HStatus $1
    !insertmacro LogNew "[T4] status done"
    ; 完成态的按钮不在这层：nsDialogs 层的控件进完成态就被销毁了（T5），见 CreateFinishLayerOnParent
  ${EndIf}

  ShowWindow $HDlg 5
  Push "[T3] layer $SkinTag created dlg=$HDlg shown"
  Call Log
FunctionEnd

Function OnDrag
  Pop $1
  SendMessage $HWNDPARENT ${WM_NCLBUTTONDOWN} ${LAB_HTCAPTION} 0
FunctionEnd

Function OnMin
  ShowWindow $HWNDPARENT 6
FunctionEnd

Function OnBrowse
  !insertmacro LogNew "[T4] browse clicked"
  System::Call '*(i,i,i,i) i.r0'
  StrCpy $1 "$TEMP\nsis-lab"
FunctionEnd

; 「立即安装」与关闭都不走回调：裸建控件的 id 是 IDOK / IDCANCEL，主对话框自己认（见 T4 与 T8）

; 定时器回调：读原生条，写我们自己的条与百分比。
; 读数一律先进 Var，寄存器随便留给调用方——Section 里手动驱动时不能踩到调用方的循环变量。
Function OnTick
  IntOp $TickCount $TickCount + 1
  ; 原生安装页在 Section 一开始就自己摆回 (0,0) 并显示出来，pre 里甩掉一次不够，得跟着定时器一直甩
  Call HideNativeInstPage
  ${If} $BarHwnd != 0
    SendMessage $BarHwnd ${PBM_GETPOS} 0 0 $1
    StrCpy $BarPos $1
    SendMessage $BarHwnd ${PBM_GETRANGE} 1 0 $1
    StrCpy $BarMax $1
    SendMessage $BarHwnd ${PBM_GETRANGE} 0 0 $1
    StrCpy $BarMin $1
    ${If} $BarMax > 0
      IntOp $1 $BarPos * 100
      IntOp $1 $1 / $BarMax
      StrCpy $BarPct $1
    ${Else}
      StrCpy $BarPct -1
    ${EndIf}
    StrCpy $MyPct $BarPct
  ${EndIf}
  ${If} $HBarMine != 0
    SendMessage $HBarMine ${PBM_SETPOS} 0 $MyPct
    SendMessage $HPct ${WM_SETTEXT} 0 "STR:$MyPct%"
  ${EndIf}
  ; 完成态不靠这里推进：定时器随 nsDialogs 层一起死（T6），而且 Section 期间发 WM_COMMAND 会打乱页面状态机。
  ; 正式实现里这一步是用户点「立即安装」，由裸建控件的 id=IDOK 交给主对话框
  ${If} $TickSeenInPage == 1
    IntOp $1 $TickCount % 5
    ${If} $1 == 0
      Push "[T6] tick=$TickCount nativeBar=$BarHwnd id=$BarId pos=$BarPos min=$BarMin max=$BarMax pct=$MyPct"
      Call Log
    ${EndIf}
  ${EndIf}
FunctionEnd

Function PageMain
  ${If} $Skinned != 1
    Call SkinWindow
    Call HideNativeChrome
    StrCpy $Skinned 1
    StrCpy $DtParent $HWNDPARENT
    Push "T1"
    Call Dump
  ${EndIf}
  Push "main"
  Call CreateSkinLayer
  StrCpy $DtParent $HWNDPARENT
  Push "[T3] parent children after layer"
  Call Dump
  ; 页面函数返回、nsDialogs 的消息循环跑起来之后，原生按钮才真正摆好位置，
  ; 页面初始化阶段量到的矩形全是 (0,0)-(0,0)——所以几何复核必须放进定时器里
  ${NSD_CreateTimer} OnProbeTick 300
  nsDialogs::Show
FunctionEnd

Function OnProbeTick
  IntOp $ProbeTick $ProbeTick + 1
  ${If} $ProbeTick == 2
    Push $HWNDPARENT
    Call RectOf
    Push $HDlg
    Call RectOf
    StrCpy $DtParent $HWNDPARENT
    Push "T1-post"
    Call Dump
    Push "[T3] dialog rect after show"
    StrCpy $DtParent $HDlg
    Call Dump
  ${EndIf}
FunctionEnd

; 页面切走后上一页的控件还在不在——T5 只认 IsWindow 的读数，不认句柄非零
Function AliveOf
  Pop $1
  System::Call 'USER32::IsWindow(i r1) i.r2'
  Push "[T5] alive=$2 hwnd=$1"
  Call Log
FunctionEnd

; 量一个窗口的屏幕矩形并落日志（主窗口与 nsDialogs 对话框都要量，只靠 Dump 的相对坐标看不出改尺寸有没有生效）
Function RectOf
  Pop $1
  System::Alloc 16
  Pop $DtPtr
  System::Call 'USER32::GetWindowRect(i r1, i $DtPtr) i.r2'
  System::Call '*$DtPtr(i.r3,i.r4,i.r5,i.r6)'
  System::Free $DtPtr
  IntOp $7 $5 - $3
  IntOp $0 $6 - $4
  Push "[T2] rect hwnd=$1 ret=$2 rc=($3,$4)-($5,$6) size=$7x$0"
  Call Log
FunctionEnd

Function PageMainLeave
  ${NSD_GetText} $HEditPath $INSTDIR
  Push "[leave] INSTDIR=$INSTDIR ticks=$TickCount"
  Call Log
FunctionEnd

; 原生安装页是主窗口下的一个嵌套 #32770 对话框（进度条、状态文字、详情列表都在里面），
; 它比皮肤层更晚创建、画在皮肤层上面，所以要么藏掉整块、要么自己伸手进去改
Function HideNativeInstPage
  System::Call 'USER32::FindWindowExW(i $HWNDPARENT, i 0, w "#32770", p 0) i.r1'
  Push "[T7] first 32770 under parent=$1 ourDlg=$HDlg"
  Call Log
hide_next:
  ${If} $1 == 0
    Return
  ${EndIf}
  ${If} $1 != $HDlg
    System::Call 'USER32::ShowWindow(i $1, i 0) i.r2'
    ; 只 ShowWindow 0 挡不住：Section 一跑完 NSIS 自己又把它显示出来（9 秒后外部枚举 vis=True）。
    ; 连藏带甩，矩形移出客户区之后它再怎么显示也看不见，里面的进度条与状态文字跟着一起走
    System::Call 'USER32::SetWindowPos(i $1, i 0, i -2000, i -2000, i 0, i 0, i 0x0015) i.r3'
    Push "[T7] hid native inst page dialog=$1 ret=$2 moved=$3"
    Call Log
  ${EndIf}
  ; 兄弟句柄要用 $1 传进去：i r1 当输入在这里取到的是上一次调用留下的寄存器，第二趟直接返回 0
  System::Call 'USER32::FindWindowExW(i $HWNDPARENT, i $1, w "#32770", p 0) i.r1'
  Goto hide_next
FunctionEnd

; 完成态画不成「原地换」也另不起新页：nsDialogs 建的层在 instfiles 进入完成态那刻就被销毁，
; 另起一张自定义页去重建，点原生 Next 走过去反而崩在 0xC000041D（这页本来也不该存在）。
; 最终路线是 CreateFinishLayerOnParent——裸建 Win32 子窗口原地画，原生 Next 改贴图当「立即体验」

Function DestroyRaw
  Pop $1
  ${If} $1 != 0
    System::Call 'USER32::IsWindow(i r1) i.r2'
    ${If} $2 != 0
      System::Call 'USER32::DestroyWindow(i r1) i.r3'
    ${EndIf}
  ${EndIf}
FunctionEnd

; 裸建的控件没人登记、也就没人销毁（T5 的反面），页面前进时必须自己收掉，否则下一层还挂着上一版的按钮
Function DestroyMainRaw
  Push $HMainCtaLbl
  Call DestroyRaw
  Push $HMainCta
  Call DestroyRaw
  Push $HMainClose
  Call DestroyRaw
  StrCpy $HMainCtaLbl 0
  StrCpy $HMainCta 0
  StrCpy $HMainClose 0
FunctionEnd

Function PageInstPre
  StrCpy $TickSeenInPage 1
  Push "[T5] instfiles pre: main-layer controls still alive? bg=$HBg rawCta=$HMainCta dlg=$HDlg"
  Call Log
  Push $HBg
  Call AliveOf
  Push $HDlg
  Call AliveOf
  ; 上一页的 nsDialogs 容器到这一刻还活着（实测），它盖不住的东西会漏进新页面：先收裸建的，再把它甩出客户区
  Call DestroyMainRaw
  StrCpy $HDlgPrev $HDlg
  System::Call 'USER32::SetWindowPos(i $HDlgPrev, i 0, i -2000, i -2000, i 0, i 0, i 0x0015) i.r1'
  Push "[T5] moved previous nsDialogs container $HDlgPrev offscreen ret=$1"
  Call Log
  Push "inst"
  Call CreateSkinLayer

  Push "msctls_progress32"
  Push $HWNDPARENT
  Call FindByClass
  Pop $BarHwnd
  Pop $BarId
  Push "Static"
  Push $HWNDPARENT
  Call FindByClass
  Pop $TxtHwnd
  Pop $TxtId
  ${If} $BarHwnd != 0
    SendMessage $BarHwnd ${PBM_GETRANGE} 1 0 $1
    SendMessage $BarHwnd ${PBM_GETRANGE} 0 0 $2
    SendMessage $BarHwnd ${PBM_GETPOS} 0 0 $3
    Push "[T7] native bar id=$BarId min=$2 max=$1 pos=$3"
    Call Log
    SendMessage $BarHwnd ${PBM_SETBARCOLOR} 0 0x00F98919
  ${EndIf}
  Push "[T1] native status id=$TxtId hwnd=$TxtHwnd"
  Call Log
  ; NSIS 在 instfiles 页会把 Back 重新显示出来，皮肤页每进一次都要再藏一遍
  Call HideNativeChrome
  Call HideNativeInstPage

  ${NSD_CreateTimer} OnTick 200
  StrCpy $TickSeenInPage 1
  Push "[T6] timer created before section"
  Call Log
FunctionEnd

Section
  !insertmacro LogNew "[T7] section enter"
  Push "[T7] section begin ticks=$TickCount instdir=$INSTDIR"
  Call Log
  ; 原生条的真实位置只能在 Section 跑起来、页面画完之后量，pre 函数里它还没显示
  Push $BarHwnd
  Call RectOf
  Push $TxtHwnd
  Call RectOf
  StrCpy $DtParent $HWNDPARENT
  Push "[T7] native tree during section"
  Call Dump
  Push $TxtHwnd
  Call RectOf
  StrCpy $DtParent $TxtHwnd
  Push "[T7] page-area children during section"
  Call Dump
  StrCpy $WalkLimit 0
  Push 0
  Push $HWNDPARENT
  Call WalkNode
  Push "[T7] window tree walked"
  Call Log
  StrCpy $DtParent $HDlg
  Push "[T7] our inst layer children during section"
  Call Dump
  ${For} $StepIdx 1 30
    File /oname=$TEMP\nsis-lab\x.bin "art\btn-plain.bmp"
    Sleep 80
    SendMessage $BarHwnd ${PBM_GETPOS} 0 0 $NativePos
    IntOp $1 $StepIdx * 100
    IntOp $MyPct $1 / 30
    ; 定时器不跳的话，百分比就只能在 Section 里自己驱动——这里两种都留下读数
    Call OnTick
    Push "[T7] step $StepIdx nativePos=$NativePos ticks=$TickCount pct=$MyPct"
    Call Log
  ${Next}
  Push "[T7] section end ticks=$TickCount"
  Call Log
  StrCpy $SectionDone 1
SectionEnd

Function PageInstLeave
  Push "[T5] instfiles leave ran, ticks=$TickCount"
  Call Log
  Push $HBarMine
  Call AliveOf
  Push $HDlg
  Call AliveOf
  Push $HHead
  Call AliveOf
  Push "[T8] no Next posted here: 实测在 Leave 里发过去下一页并不进来，改让定时器在函数返回后再发"
  Call Log
  ; 但定时器也一起死了：它随 inst 那层注册在 nsDialogs 的「当前页」名下，页面一进完成态整张表就清空
  ; （日志到此为止、[T6] tick 再没出现过）。所以问题不是「完成态怎么画」，是「哪一层不会被清空」——
  ; 不经 nsDialogs::Create 建对话框、直接把控件挂到 $HWNDPARENT 上，就没有任何东西在页面结束时销毁它
  Call CreateFinishLayerOnParent
FunctionEnd

; 完成态直接铺在主窗口上：控件一律 CreateWindowExW 裸建，不经 nsDialogs。
; 依据是同一时刻的外部枚举——原生控件 13 枚全在、nsDialogs 建的三枚全没了，
; 只有裸建的那枚 Static 还挂着（RAW-SURVIVED 探针），所以清账的是 nsDialogs 的「当前页对话框」登记表，
; 不是 NSIS 在销毁别人的子窗口。裸建的东西没人登记，也就没人销毁。
Function CreateFinishLayerOnParent
  ; 底图先建。裸建的子窗口落在 Z 序底部（实测后建的反而更靠下，原生控件全压在它上面），所以每建一枚都要自己提一层
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\bg.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r1'
  StrCpy $FinImg $1
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_BITMAP}|${SS_REALSIZECONTROL}, i 0, i 0, i $WinW, i $WinH, i $HWNDPARENT, i 0, i 0, p 0) i.r2'
  StrCpy $HFinBg $2
  SendMessage $HFinBg ${STM_SETIMAGE} 0 $FinImg
  Push $HFinBg
  Call BringTop
  Push "[T8] raw bg on parent hwnd=$HFinBg img=$FinImg"
  Call Log

  ; 原生 Back/Cancel/BrandingText 在 Section 跑完后会自己重新显示出来，藏是藏不住的（上一轮实测：
  ; Leave 里 ShowWindow 0 了，9 秒后枚举回来它们仍是 vis=True）。改把矩形甩出客户区——
  ; 子窗口按父窗口客户区裁剪，甩出去就看不见也点不着，而 NSIS 只重画可见性、不重摆它们的位置
  Call MoveNativeChromeAway
  Call HideNativeInstPage

  ; 标题与百分比
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "安装完成", i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_LEFTNOWORDWRAP}|${SS_NOPREFIX}, i 110, i 46, i 320, i 34, i $HWNDPARENT, i 0, i 0, p 0) i.r2'
  StrCpy $HFinHead $2
  SendMessage $HFinHead ${WM_SETFONT} $HFontBig 1
  ; T9：灰底消不掉是因为父窗口替 WM_CTLCOLORSTATIC 回了 COLOR_BTNFACE。这里不跟它斗，
  ; 用 SetCtlColors 把控件自己的背景填成它底下那块贴图的颜色——色一样就看不出边框。
  ; 注意 SetCtlColors 的参数是 0xRRGGBB（实测写 0xFA8919 出来是橙色，不是我们那个蓝）
  SetCtlColors $HFinHead 0x202020 0x00EAF4FE
  Push $HFinHead
  Call BringTop
  IntOp $2 $WinH - 112
  IntOp $3 $WinW - 28
  IntOp $3 $3 - 60
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "100%", i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_RIGHT}|${SS_NOPREFIX}, i $3, i $2, i 60, i 20, i $HWNDPARENT, i 0, i 0, p 0) i.r4'
  StrCpy $HFinPct $4
  SendMessage $HFinPct ${WM_SETFONT} $HFont 1
  SetCtlColors $HFinPct 0x202020 0x00FFFFFF
  Push $HFinPct
  Call BringTop
  Push "[T8] raw head=$HFinHead pct=$HFinPct at ($3,$2)"
  Call Log

  ; 「立即体验」也不借原生 Next 了，改成裸建 SS_NOTIFY STATIC 并把控件 id 填成 IDOK(1)：
  ; 原生那枚有两个毛病——NSIS 会往它身上写文案（得靠 BS_BITMAP 压住），而且它的可用态不由我们决定。
  ; 主对话框只认 WM_COMMAND 里的编号、不校验点击出自哪枚控件，所以这张贴图静态发出 STN_CLICKED
  ; 就等于按了下一步。图上的字仍由下一枚不带 SS_NOTIFY 的裸建 STATIC 压上来（点击对它透明）
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\btn-plain.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r9'
  IntOp $2 $WinW - 28
  IntOp $2 $2 - 150
  IntOp $3 $WinH - 52
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_NOTIFY}|${SS_BITMAP}, i $2, i $3, i 150, i 40, i $HWNDPARENT, i 1, i 0, p 0) i.r4'
  StrCpy $HFinCtaBtn $4
  SendMessage $HFinCtaBtn ${STM_SETIMAGE} 0 $9
  Push $HFinCtaBtn
  Call BringTop
  ; 完成态的关闭不借原生 Cancel 贴图：页面一进完成态 NSIS 自己会把它禁掉，禁用按钮会把彩色贴图糊成一片灰
  ; （实测 ✕ 渲成 160 灰）。改成裸建一枚 SS_NOTIFY 的 STATIC，控件 id 直接填 IDCANCEL(2)——
  ; 裸建控件的消息我们接不到，但向导主对话框接得到，而 NSIS 只认 LOWORD(wParam) 那个编号、
  ; 不校验点击出自哪枚控件，所以这条 STN_CLICKED 与按下原生 Cancel 走同一条退出路（实测退出码 1）
  System::Call 'USER32::LoadImageW(i 0, w "$PLUGINSDIR\btn-close.bmp", i ${LAB_IMAGE_BITMAP}, i 0, i 0, i ${LAB_LR_LOADFROMFILE}) i.r9'
  IntOp $2 $WinW - 40
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", p 0, i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_NOTIFY}|${SS_BITMAP}, i $2, i 8, i 32, i 32, i $HWNDPARENT, i 2, i 0, p 0) i.r4'
  StrCpy $HFinClose $4
  SendMessage $HFinClose ${STM_SETIMAGE} 0 $9
  Push $HFinClose
  Call BringTop
  Push "[T8] raw close as IDCANCEL hwnd=$HFinClose img=$9 at ($2,8)"
  Call Log
  ; 压在按钮上的文字：STATIC 不带 SS_NOTIFY 对鼠标是透明的（命中测试返回 HTTRANSPARENT），
  ; 点击会落到 Z 序里在它下面的那枚贴图静态上。BringTop 用的是全局寄存器 $1/$2，几何得重算
  IntOp $2 $WinW - 28
  IntOp $2 $2 - 150
  IntOp $3 $WinH - 52
  System::Call 'USER32::CreateWindowExW(i 0, w "Static", w "立即体验", i ${WS_CHILD}|${WS_VISIBLE}|${LAB_WS_CLIP_SIB}|${SS_CENTER}, i $2, i $3, i 150, i 40, i $HWNDPARENT, i 0, i 0, p 0) i.r4'
  StrCpy $HFinCta $4
  SendMessage $HFinCta ${WM_SETFONT} $HFontBold 1
  SetCtlColors $HFinCta 0xFFFFFF 0x001989FA
  Push $HFinCta
  Call BringTop
  ; 建完自己 invalidated 一遍：新窗口虽然 vis=True，父窗口不重画时也可能一直挂着旧帧
  System::Call 'USER32::RedrawWindow(i $HWNDPARENT, p 0, i 0, i 0x0181) i.r4'
  StrCpy $FinishShown 1
  Push "[T8] finish redraw ret=$4"
  Call Log
FunctionEnd

; 把一枚窗口提到兄弟最前，位置尺寸不动（HWND_TOP=0，NOSIZE|NOMOVE|NOACTIVATE）
Function BringTop
  Pop $1
  System::Call 'USER32::SetWindowPos(i r1, i 0, i 0, i 0, i 0, i 0, i 0x0013) i.r2'
FunctionEnd

; 把会自己冒出来的原生控件甩出客户区：id 1=Next(IDOK) 2=Cancel 3=Back，1000=BrandingText，1016=分隔线
Function MoveNativeChromeAway
  ${For} $2 1 4
    GetDlgItem $3 $HWNDPARENT $2
    ${If} $3 != 0
      System::Call 'USER32::SetWindowPos(i $3, i 0, i -2000, i -2000, i 0, i 0, i 0x0015) i.r4'
      Push "[T8] moved id=$2 hwnd=$3 offscreen ret=$4"
      Call Log
    ${EndIf}
  ${Next}
  ${For} $2 1000 1017
    GetDlgItem $3 $HWNDPARENT $2
    ${If} $3 != 0
      System::Call 'USER32::SetWindowPos(i $3, i 0, i -2000, i -2000, i 0, i 0, i 0x0015) i.r4'
      Push "[T8] moved id=$2 hwnd=$3 offscreen ret=$4"
      Call Log
    ${EndIf}
  ${Next}
FunctionEnd

Function PageInstShow
  Push "[T5] instfiles show ran, ticks=$TickCount"
  Call Log
  Push $HBarMine
  Call AliveOf
FunctionEnd

; 「立即体验」要执行脚本代码（拉起程序），而完成态里唯一还会被调到的脚本入口是下一页的进入函数。
; 第二张 instfiles 页没有 section 可跑，pre 一进来就把程序拉起来再退出——不碰 nsDialogs，也就没有 0xC000041D
Function PageFinishPre
  Push "[T8] second instfiles page entered — this is the hook for 立即体验"
  Call Log
  Quit
FunctionEnd

Page custom PageMain PageMainLeave
Page instfiles PageInstPre PageInstShow PageInstLeave
Page instfiles PageFinishPre
; T8 的结论：完成态不再另起向导页。PageFinishPage 那层是 nsDialogs 建的，页面一切换就把上一层的
; 控件清账，而且它自己也要在离开时再被清一次——点「立即体验」走进去只会撞在 0xC000041D 上。
; 完成态原地画在 instfiles 离开函数里，原生 Next 就是那枚「立即体验」，点它等于装完退出

; 探针不用 LangString；正式脚本要 MUI 语言是因为卸载器页面仍走原生向导
