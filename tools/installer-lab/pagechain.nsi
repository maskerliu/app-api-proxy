; 最小复现：instfiles 之后到底能不能接 Page custom。
; 编译：makensis -WX pagechain.nsi   运行后看同目录的 pagechain.log
!include LogicLib.nsh
!include nsDialogs.nsh
!ifndef WS_CHILD
  !define WS_CHILD 0x40000000
  !define WS_VISIBLE 0x10000000
!endif
Name "pagechain"
OutFile "out\pagechain2.exe"
RequestExecutionLevel user
Unicode True
!define LOG "$EXEDIR\pagechain.log"

!macro MARK s
  Push "${s}"
  Call Log
!macroend

Function Log
  Pop $8
  ClearErrors
  FileOpen $9 "${LOG}" "a"
  ${If} ${Errors}
    Return
  ${EndIf}
  FileSeek $9 0 END
  FileWrite $9 "$8$\r$\n"
  FileClose $9
FunctionEnd

Var Fired
Var Fired2
Var Seen
Var Done

Function .onInit
  Delete "${LOG}"
  StrCpy $Fired 0
  StrCpy $Fired2 0
  StrCpy $Seen 0
  StrCpy $Done 0
  !insertmacro MARK "init"
FunctionEnd

Function .onGUIEnd
  !insertmacro MARK "guiend seen=$Seen fired=$Fired"
FunctionEnd

Function PageA
  !insertmacro MARK "A creator"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    !insertmacro MARK "A nsDialogs error"
    Abort
  ${EndIf}
  nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE} 0 10 10 200 20 "page A" $0
  ${NSD_CreateTimer} AutoNext 900
  nsDialogs::Show
  !insertmacro MARK "A after Show"
FunctionEnd

Function AutoNext
  ${If} $Fired == 0
    StrCpy $Fired 1
    !insertmacro MARK "A auto-next"
    SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
  ${EndIf}
FunctionEnd

Function PageALeave
  !insertmacro MARK "A leave"
FunctionEnd

Function PageBPre
  !insertmacro MARK "B pre"
  ${NSD_CreateTimer} ClickWhenDone 300
FunctionEnd

Function ClickWhenDone
  ${If} $Done == 1
  ${AndIf} $Fired2 == 0
    StrCpy $Fired2 1
    !insertmacro MARK "B click next after section, seen=$Seen fired2=$Fired2"
    SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
  ${EndIf}
  IntOp $Seen $Seen + 1
FunctionEnd

Function PageBShow
  !insertmacro MARK "B show"
FunctionEnd

Function PageBLeave
  !insertmacro MARK "B leave"
FunctionEnd

Function PageC
  !insertmacro MARK "C creator"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    !insertmacro MARK "C nsDialogs error"
    Abort
  ${EndIf}
  nsDialogs::CreateControl "STATIC" ${WS_CHILD}|${WS_VISIBLE} 0 10 10 200 20 "page C after instfiles" $0
  nsDialogs::Show
  !insertmacro MARK "C after Show"
FunctionEnd

Function PageCLeave
  !insertmacro MARK "C leave"
FunctionEnd

Page custom PageA PageALeave
Page instfiles PageBPre PageBShow PageBLeave
PageEx custom
  PageCallbacks PageC PageCLeave
  Caption " "
PageExEnd

Section
  !insertmacro MARK "section enter"
  Sleep 500
  StrCpy $Done 1
  !insertmacro MARK "section end"
  Sleep 1500
  !insertmacro MARK "section exit, seen=$Seen fired=$Fired"
SectionEnd
