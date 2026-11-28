# AppApiProxy 的 Windows 安装脚本 —— app-builder-lib@26.18.1 模板 installer.nsi 的 fork。
#
# 为什么自带一份而不是用模板：安装向导要做成单窗口无边框的品牌皮肤，页面层必须整个换掉，
# 而模板的页面链（assistedInstaller.nsh → MUI 向导页 + multiUserUi 的三选一页）没有留出「只换皮肤不换流程」的口子。
# 解包、multiUser/UAC 提权、注册表、快捷方式、旧版本卸载与 --updated /S --force-run /D= 契约全部照抄模板，
# 改动都用 [SKIN] 标出，一共五处：安装器不再 include assistedInstaller.nsh；
# 页面层改 include wizard.nsh，块的位置照模板 assistedInstaller 那一块（在 addLangs 之前，MUI 页链
# 插在 MUI_LANGUAGE 之后会被 -WX 判死）；.onInit 里多解一包皮肤位图（清单在 wizard.nsh 的 WizUnpackArt）；
# UNINSTALLER_OUT_FILE 定义成 dummy 占位（见下）；文末整段移植卸载器（un.* 函数 + un 段）。
# initMultiUser 由 wizard.nsh 自带一份（模板那份写在 assistedInstaller.nsh 末尾，这里不再 include 它）。
# wizard.nsh 只有原生 Page（没有 MUI_PAGE_* 宏）、皮肤文案是 !define 常量，不依赖 LangString，
# 页链位置对它无感；MUI_LANGUAGE 仍排在页链之后，卸载器与原生提示照常用语言表。
# 卸载器同样不再是模板 pass 的产物（原因见下），WriteUninstaller 只会带上本文件里的 un.* 代码，
# 所以 MUI 卸载页链跟在 wizard 之后、卸载段在文末照抄 uninstaller.nsh / assistedInstaller.nsh；
# wizard-header/sidebar 两张图仍由 builder 的 MUI_HEADERIMAGE / MUI_UNWELCOMEFINISHPAGE_BITMAP
# 接到卸载页上，继续有用。
#
# electron-builder 见到 build/installer.nsi 就自动用它（nsis.script 缺省值），配置里不必再指一次。
# 升级 electron-builder 时要 diff 一次 node_modules/app-builder-lib/templates/nsis/installer.nsi，
# 模板动了哪几行就跟着动哪几行，别把 fork 越拖越远。
#
# [SKIN] builder 对自定义 installer.nsi 跳过卸载器编译 pass（NsisTarget.js 的
# computeScriptAndSignUninstaller 对 isCustomScript 直接 return），UNINSTALLER_OUT_FILE 因此根本
# 不会被定义（不是「指向不存在的文件」），而模板 include/installer.nsh 的
# File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}" 引用它会编译失败。
# undef + 定义成 dummy 文件让它嵌进去，安装时 WriteUninstaller 会覆盖成真正的卸载器；
# 路径用 ${PROJECT_DIR} 拼（builder 同样传这个 define，NsisTarget.js:273），不绑定仓库位置。
!ifdef UNINSTALLER_OUT_FILE
  !undef UNINSTALLER_OUT_FILE
!endif
!define UNINSTALLER_OUT_FILE "${PROJECT_DIR}\tools\dummy-uninstaller.exe"

# BUILD_RESOURCES_DIR 与 PROJECT_DIR 一样，由 builder 在 executeMakensis 的 defines 里传进来
# （NsisTarget.js:274，指向 build/ 目录），wizard.nsh 的 WizUnpackArt 拿它定位素材源文件。
# 这里不再兜底重定义：真跑要是没传，${BUILD_RESOURCES_DIR} 就是未知常量，-WX 当场红。

Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory

!include "common.nsh"
!include "MUI2.nsh"
!include "multiUser.nsh"
!include "allowOnlyOneInstallerInstance.nsh"

# [SKIN] DPI 感知必须写在 exe 的 manifest 里（编译期），这件事不能交给运行期的
# SHCore::SetProcessDpiAwareness：那条要赶在窗口创建之前才生效，晚了就静默失败，进程退回 DPI
# unaware，系统把整个窗口按倍数位图拉伸——200% 屏上字和贴图一起发糊，而包照样能装、没有任何报错。
# 这份 NSIS（3.04.1）只认 notset|true|false，true = system DPI aware，没有 permonitor 可选；
# wizard.nsh 的 WizLayout 读 GetDeviceCaps(LOGPIXELSX) 拿到的就是这个系统缩放倍数。
ManifestDPIAware true

# [SKIN] common.nsh 的 ShowUninstDetails nevershow 挂在 BUILD_UNINSTALLER 下（模板只有卸载 pass
# 才生效），单 pass 恒不定义就丢了——这里直接补上，卸载页行为与真实构建一致（少补的话
# MUI_UNPAGE_INSTFILES 会多出「显示详情」开关）。
ShowUninstDetails nevershow

!ifdef BUILD_UNINSTALLER
  !ifmacrodef customUnInstallSection
    !define MUI_COMPONENTSPAGE_NODESC
    !insertmacro MUI_UNPAGE_COMPONENTS
  !endif
!endif

!ifdef INSTALL_MODE_PER_ALL_USERS
  !ifdef BUILD_UNINSTALLER
    RequestExecutionLevel user
  !else
    RequestExecutionLevel admin
  !endif
!else
  RequestExecutionLevel user
!endif

!ifdef BUILD_UNINSTALLER
  SilentInstall silent
!else
  Var appExe
  Var launchLink
!endif

!ifdef ONE_CLICK
  !include "oneClick.nsh"
!else
  !ifdef BUILD_UNINSTALLER
    !include "assistedInstaller.nsh"
  !endif
!endif

# [SKIN] 页面链块 —— 位置照模板：assistedInstaller.nsh 在模板里就是从这里进来的，页链必须在
# addLangs 之前，MUI 对「MUI_UNPAGE_* 插在 MUI_LANGUAGE 之后」有一句警告，-WX 直接判死
# （check-installer.ps1 抓过这个错）。安装页是 wizard.nsh 的原生 Page（没有 MUI_PAGE_* 宏），
# 不受 MUI 的语言顺序约束；皮肤文案是 !define 常量、不登记 LangString，也不依赖 addLangs。
!ifndef ONE_CLICK
  !ifndef BUILD_UNINSTALLER
    # [SKIN] 安装页面层换成单窗口无边框皮肤（自带 initMultiUser，所以上面不再 include assistedInstaller.nsh）
    !include "wizard.nsh"
  !endif

  # [SKIN] 卸载页链 —— 照抄 assistedInstaller.nsh 的 un 段（模板里它跟着 assistedInstaller 一起进来，
  # 本文件不 include 它，这段只能自己带上）。MUI_UNPAGE_* 建的是卸载器自己的页链，驱动的是文末
  # 从 uninstaller.nsh 移植来的 un 段；wizard-sidebar/header 两张图靠 builder 传入的
  # MUI_UNWELCOMEFINISHPAGE_BITMAP / MUI_HEADERIMAGE_BITMAP 落到这些页上。
  # 没有这条页链 WriteUninstaller 照样能编（un 段在），但卸载器没有任何页面，un 段不会执行——
  # 从 ARP 点卸载等于什么都没发生。
  # PAGE_INSTALL_MODE（卸载三选一页）不移植：multiUserUi.nsh 拿 BUILD_UNINSTALLER 区分
  # install/uninstall 两种展开，本构建单 pass 编译、它恒不定义，那页会错展成安装页。
  # ARP 的 UninstallString 自带 /currentuser|/allusers，un.onInit 的 initMultiUser 足以定位
  # 注册表上下文；少页只影响「per-user 与 per-machine 两种安装并存、又手动裸跑卸载器」的极端场景。
  !ifndef removeDefaultUninstallWelcomePage
    !ifmacrodef customUnWelcomePage
      !insertmacro customUnWelcomePage
    !else
      !insertmacro MUI_UNPAGE_WELCOME
    !endif
  !endif
  !insertmacro MUI_UNPAGE_INSTFILES
  !ifmacrodef customUninstallPage
    !insertmacro customUninstallPage
  !endif
  !insertmacro MUI_UNPAGE_FINISH
!endif

!insertmacro addLangs

!ifmacrodef customHeader
  !insertmacro customHeader
!endif

Function .onInit
  Call setInstallSectionSpaceRequired

  # [SKIN] 皮肤位图先解到 $PLUGINSDIR：WizSkinBase 用 LoadImageW 按文件名去读，读不到只返回空句柄——
  # 装出来是个没有底图的空白窗体，而编译和打包一声不响，所以这一步只能显式做，没有闸门会替我们兜。
  # 清单本身写在 wizard.nsh 的 WizUnpackArt 里（和那几行读图代码在同一个文件，改档位不会只改一边）。
  # 素材由 yarn pkg 前的 gen-installer-art.cjs 现生成在 build/（派生物不入库），BUILD_RESOURCES_DIR
  # 是 builder 定义好的 build 目录绝对路径。少了哪一张，File 在编译期就会「找不到文件」红掉，
  # 这算是这条链路唯一自动的检查。
  !ifndef ONE_CLICK
    !ifndef BUILD_UNINSTALLER
      !insertmacro WizUnpackArt
    !endif
  !endif

  SetOutPath $INSTDIR
  ${LogSet} on

  !ifmacrodef preInit
    !insertmacro preInit
  !endif

  !ifdef DISPLAY_LANG_SELECTOR
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !ifdef BUILD_UNINSTALLER
    WriteUninstaller "${UNINSTALLER_OUT_FILE}"
    !insertmacro quitSuccess
  !else
    !insertmacro check64BitAndSetRegView

    !ifdef ONE_CLICK
      !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
    !else
      ${IfNot} ${UAC_IsInnerInstance}
        !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
      ${EndIf}
    !endif

    !insertmacro initMultiUser

    !ifmacrodef customInit
      !insertmacro customInit
    !endif

    !ifmacrodef addLicenseFiles
      InitPluginsDir
      !insertmacro addLicenseFiles
    !endif
  !endif
FunctionEnd

!ifndef BUILD_UNINSTALLER
  !include "installUtil.nsh"
!endif

Section "install" INSTALL_SECTION_ID
  !ifndef BUILD_UNINSTALLER
    # If we're running a silent upgrade of a per-machine installation, elevate so extracting the new app will succeed.
    # For a non-silent install, the elevation will be triggered when the install mode is selected in the UI,
    # but that won't be executed when silent.
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !ifndef ONE_CLICK
          ${if} $hasPerMachineInstallation == "1" # set in onInit by initMultiUser
          ${andIf} ${Silent}
            ${ifNot} ${UAC_IsAdmin}
              ShowWindow $HWNDPARENT ${SW_HIDE}
              !insertmacro UAC_RunElevated
              ${Switch} $0
                ${Case} 0
                  ${Break}
                ${Case} 1223 ;user aborted
                  ${Break}
                ${Default}
                  MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "Unable to elevate, error $0"
                  ${Break}
              ${EndSwitch}
              Quit
            ${else}
              !insertmacro setInstallModePerAllUsers
            ${endIf}
          ${endIf}
      !endif
    !endif
    !include "installSection.nsh"
    # [SKIN] 安装时生成真正的卸载器，覆盖上面嵌入的 dummy。
    WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"
  !endif
SectionEnd

# [SKIN] 卸载器整段 —— uninstaller.nsh（app-builder-lib@26.18.1 模板）逐行照抄。
# builder 对自定义 installer.nsi 跳过卸载器编译 pass（见文件头），WriteUninstaller 产出的卸载器
# 只含本文件里的 un.* 代码，模板那份进不来，这段必须自己带上。
# 代码本体不改一字（含恒不编译的 ONE_CLICK 分支，留着方便日后对模板 diff）；与模板的事实性差别
# 都在这几条注释里：
#   1. 整段包在 !define BUILD_UNINSTALLER / !undef 之间——模板的卸载 pass 全程带着这个 define 编译，
#      本构建单 pass 恒不定义；而 NSIS 宏体里的 !ifdef 在「展开时」求值，正好用它把这一段的展开
#      拨到卸载侧：${GetProcessInfo} 的 Call 带上 un. 前缀、setInstallModePerAllUsers 找回 UAC
#      提权分支（裸跑卸载器清 per-machine 安装时不再静默无权限）。un._GetProcessInfo 的包装也
#      在这补：getProcessInfo.nsh 只在 BUILD_UNINSTALLER 下定义它，而那份 include 是 .onInit 里
#      展开 ALLOW_ONLY_ONE_INSTALLER_INSTANCE 时才发生的，那时这个 define 还没出现。
#   2. un.checkAppRunning 展开的是去掉 Var 行的 CHECK_APP_RUNNING 宏体：宏里的
#      Var /GLOBAL CmdPath / PowerShellPath（连同 IS_POWERSHELL_AVAILABLE 的 IsPowerShellAvailable）
#      已被安装段（installSection.nsh）先展开声明过，二次声明 makensis 直接红（模板靠双 pass 天然
#      各展开一次）；指令逐行等价，卸载器运行期是独立进程，StrCpy 和 PowerShell 探测必须自己
#      再做一遍，不能省。
# 交互卸载 = MUI 欢迎页确认 → instfiles 页跑本段；--updated /S 静默升级走 un.atomicRMDir
# 改名腾空（installSection.nsh 的 uninstallOldVersion 就是用这个契约调它）；
# 清理范围 = $INSTDIR、桌面/开始菜单快捷方式、UNINSTALL/INSTALL 两个注册表键，
# --delete-app-data 才动 $APPDATA（yml 未开启 DELETE_APP_DATA_ON_UNINSTALL）。

!define BUILD_UNINSTALLER

# [SKIN] getProcessInfo.nsh 卸载侧的包装——等价于它 !ifdef BUILD_UNINSTALLER 分支那三行，
# 宏体 FUNC_GETPROCESSINFO 是它自己的，不是新代码。
Function un._GetProcessInfo
  !insertmacro FUNC_GETPROCESSINFO
FunctionEnd

Function un.checkAppRunning
  StrCpy $CmdPath "$SYSDIR\cmd.exe"
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  !ifmacrodef customCheckAppRunning
    !insertmacro customCheckAppRunning
  !else
    # IS_POWERSHELL_AVAILABLE（allowOnlyOneInstallerInstance.nsh）的宏体去掉首行 Var——
    # 三个 Var 都已由安装段先展开的 CHECK_APP_RUNNING 声明过，这里不能再出 Var 行。
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"`
    Pop $0
    ${if} $0 == 0
      nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if ((Get-ExecutionPolicy -Scope Process) -eq 'Restricted') { exit 1 } else { exit 0 }"`
      Pop $0
    ${endIf}
    ${if} $0 != 0
      StrCpy $0 1
    ${endIf}
    StrCpy $IsPowerShellAvailable $0
    !insertmacro _CHECK_APP_RUNNING
  !endif
FunctionEnd

Function un.onInit
  SetOutPath $INSTDIR
  ${LogSet} on

  !insertmacro check64BitAndSetRegView

  # Parse command line for /S flag and set silent mode
  ${GetParameters} $R0
  ${GetOptions} $R0 "/S" $R1
  ${IfNot} ${Errors}
    SetSilent silent
  ${EndIf}

  ${If} ${Silent}
    call un.checkAppRunning
  ${else}
    !ifdef ONE_CLICK
      MessageBox MB_OKCANCEL "$(areYouSureToUninstall)" IDOK +2
      Quit

      # one-click installer executes uninstall section in the silent mode, but we must show message dialog if silent mode was not explicitly set by user (using /S flag)
      call un.checkAppRunning
      SetSilent silent
    !endif
  ${endIf}

  !insertmacro initMultiUser

  !ifmacrodef customUnInit
    !insertmacro customUnInit
  !endif
FunctionEnd

Function un.atomicRMDir
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R3 "$INSTDIR$R0\*.*"
  FindFirst $R1 $R2 $R3

  loop:
    StrCmp $R2 "" break

    StrCmp $R2 "." continue
    StrCmp $R2 ".." continue

    IfFileExists "$INSTDIR$R0\$R2\*.*" isDir isNotDir

    isDir:
      CreateDirectory "$PLUGINSDIR\old-install$R0\$R2"

      Push "$R0\$R2"
      Call un.atomicRMDir
      Pop $R3

      ${if} $R3 != 0
        Goto done
      ${endIf}

      Goto continue

    isNotDir:
      ClearErrors
      Rename "$INSTDIR$R0\$R2" "$PLUGINSDIR\old-install$R0\$R2"

      # Ignore errors when renaming ourselves.
      StrCmp "$R0\$R2" "${UNINSTALL_FILENAME}" 0 +2
      ClearErrors

      IfErrors 0 +3
      StrCpy $R3 "$INSTDIR$R0\$R2"
      Goto done

    continue:
      FindNext $R1 $R2
      Goto loop

  break:
    StrCpy $R3 0

  done:
    FindClose $R1

    StrCpy $R0 $R3

    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

Function un.restoreFiles
  Exch $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $R3 "$PLUGINSDIR\old-install$R0\*.*"
  FindFirst $R1 $R2 $R3

  loop:
    StrCmp $R2 "" break

    StrCmp $R2 "." continue
    StrCmp $R2 ".." continue

    IfFileExists "$INSTDIR$R0\$R2\*.*" isDir isNotDir

    isDir:
      CreateDirectory "$INSTDIR$R0\$R2"

      Push "$R0\$R2"
      Call un.restoreFiles
      Pop $R3

      Goto continue

    isNotDir:
      Rename "$PLUGINSDIR\old-install$R0\$R2" "$INSTDIR$R0\$R2"

    continue:
      FindNext $R1 $R2
      Goto loop

  break:
    StrCpy $R0 0
    FindClose $R1

    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

!ifndef UNINSTALL_SECTION_NAME
  !define UNINSTALL_SECTION_NAME "Uninstall"
!endif

Section "un.${UNINSTALL_SECTION_NAME}"
  SectionIn RO
  # for assisted installer we check it here to show progress
  !ifndef ONE_CLICK
    ${IfNot} ${Silent}
      call un.checkAppRunning
    ${endIf}
  !endif

  !insertmacro setLinkVars

  !ifmacrodef customUnInstall
    !insertmacro customUnInstall
  !endif

  # delete the installed files
  !ifmacrodef customRemoveFiles
    !insertmacro customRemoveFiles
  !else
    ${if} ${isUpdated}
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "File is busy, aborting: $R0"

        # Attempt to restore previous directory
        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}

    ${endif}

    # Move out of $INSTDIR so it can be removed
    SetOutPath $TEMP
    # Remove all files (or remaining shallow directories from the block above)
    RMDir /r $INSTDIR
  !endif

  ${ifNot} ${isKeepShortcuts}
    WinShell::UninstAppUserModelId "${APP_ID}"

    !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
    !endif

    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      WinShell::UninstShortcut "$oldStartMenuLink"

      Delete "$oldStartMenuLink"
      ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" MenuDirectory
      ${ifNot} $R1 == ""
        RMDir "$SMPROGRAMS\$R1"
      ${endIf}
    !endif
  ${endIf}

  # refresh the desktop
  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'

  !ifmacrodef unregisterFileAssociations
    !insertmacro unregisterFileAssociations
  !endif

  Var /GLOBAL isDeleteAppData
  StrCpy $isDeleteAppData "0"

  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${if} ${Errors}
    !ifdef DELETE_APP_DATA_ON_UNINSTALL
      ${ifNot} ${isUpdated}
        StrCpy $isDeleteAppData "1"
      ${endif}
    !endif
  ${else}
    StrCpy $isDeleteAppData "1"
  ${endIf}

  ${if} $isDeleteAppData == "1"
    # electron always uses per user app data
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    # electron use package.json name for cache,indexdb etc.
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}

  DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
  !endif
  DeleteRegKey SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}"

  !ifdef ONE_CLICK
    !insertmacro quitSuccess
  !endif
SectionEnd

!ifmacrodef customUnInstallSection
  !insertmacro customUnInstallSection
!endif

# [SKIN] BUILD_UNINSTALLER 包到 un 段为止，不外溢——后面的代码都该按安装侧展开。
!undef BUILD_UNINSTALLER

Function setInstallSectionSpaceRequired
  !insertmacro setSpaceRequired ${INSTALL_SECTION_ID}
FunctionEnd
