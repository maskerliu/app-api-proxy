﻿# 整脚本编译门禁：把 build/installer.nsi 按 electron-builder 的真实契约完整编一遍。
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/check-installer.ps1
# check-skin.ps1 只单独编皮肤层；这份模拟 builder 生成前言的整条链路（NsisTarget.js 的
# computeCommonInstallerScriptHeader + executeMakensis）：StdUtils include、addincludedir、
# 7 枚 StdUtils 参数 flags 宏、addLangs（26 语言）、addplugindir、messages.yml/assistedMessages.yml
# 登记的 LangString、build/installer.nsh 自定义 include，再接 installer.nsi 原文，defines 与 -X
# 命令一并照抄传给同一个 makensis（-WX，把警告当错误，和 builder 默认一致）。
# 升级 electron-builder 时要对着 node_modules/app-builder-lib/out/targets/nsis/ 里的
# NsisTarget.js / nsisScriptGenerator.js / nsisLang.js 重新对一遍这张契约表。
#
# 与 check-skin.ps1 相同的两条硬规矩，缺一个报出来的错就不是构建时会报的那条：
#   1. 工作目录必须是 templates/nsis（NsisTarget.js:667 cwd: nsisTemplatesDir），stdin 脚本的
#      !include 按它解析——所以脚本必须走 stdin 管道（args 末尾的 '-'），不能落盘成文件喂 makensis。
#   2. 这份 .ps1 必须存成带 BOM 的 UTF-8（PowerShell 5.1 没 BOM 就按 cp936 解析，中文注释会撕成
#      语法错误），喂给 makensis 的内容不能带 BOM（builder 传 -INPUTCHARSET UTF8）。
#
# 哑值与实值的边界：LangString 只登记 ID×LCID、值一律 "x"——能不能编过只看 ID 有没有登记，值是
# 运行期文案；APP_GUID 等派生值用合法哑值；APP_64 指向本脚本现写的哑档（extractAppPackage 的
# File 编译期要读它）。反过来这几样必须真实存在：MUI_ICON / MUI_HEADERIMAGE_BITMAP 位图在编译期
# 就要读文件，installer.nsi 重定义后的 UNINSTALLER_OUT_FILE 会被 include/installer.nsh 的 File
# 打进包里——缺了红出来的是「先补素材」，不是 makensis 的莫名 File 错。
$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $lab)
$tpl = Join-Path $repo 'node_modules\app-builder-lib\templates\nsis'
if (-not (Test-Path $tpl)) { throw "找不到 NSIS 模板目录 $tpl（先 yarn install）" }
$out = Join-Path $lab 'out'
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 前置缺件检查：位图是 gen-installer-art.cjs 的派生物，图标与 dummy 卸载器是入库的源文件。
foreach ($p in @(
  (Join-Path $repo 'build\windows_installer.ico'),
  (Join-Path $repo 'build\wizard-header.bmp'),
  (Join-Path $repo 'build\wizard-sidebar.bmp'),
  (Join-Path $repo 'tools\dummy-uninstaller.exe')
)) {
  if (-not (Test-Path $p)) { throw "缺 $p（位图先跑 node tools/gen-installer-art.cjs）" }
}

$cache = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache'
$makensis = Get-ChildItem -Path $cache -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($null -eq $makensis) { throw "找不到 makensis（先跑一次 yarn pkg，让 builder 把 NSIS 下到 $cache）" }

# builder 的 addPluginDir 指向它自己下载的 nsis-resources，优先新布局 Cache\nsis\nsis-resources-*，
# 退回旧布局 Cache\nsis-resources-*\*。两处都没有就别硬跑：报出来的是门禁的缺件，不是脚本的毛病。
$plugin = $null
foreach ($dir in @((Join-Path $cache 'nsis'), $cache)) {
  if (-not (Test-Path $dir)) { continue }
  $hit = Get-ChildItem -Path $dir -Recurse -Depth 3 -Directory -Filter 'x86-unicode' -ErrorAction SilentlyContinue |
    Where-Object { $_.Parent.Name -eq 'plugins' -and (Test-Path (Join-Path $_.FullName 'StdUtils.dll')) } |
    Select-Object -First 1
  if ($null -ne $hit) { $plugin = $hit.FullName; break }
}
if ($null -eq $plugin) { throw "找不到 nsis-resources 的 x86-unicode 插件目录（在 $cache 下面），真实构建用的就是它" }

# 哑的应用包档：APP_64 在真实构建里指向 7z 压缩产物，这里只要求「存在且 File 读得到」。
$dummyArchive = Join-Path $out 'app-64.7z'
[System.IO.File]::WriteAllBytes($dummyArchive, (New-Object byte[] 8))

# ---- 前言：照 computeCommonInstallerScriptHeader 的顺序拼 ----
$sb = New-Object System.Text.StringBuilder
# builder 走 -X 的那批命令（OutFile/Unicode/VIProductVersion/VIAddVersionKey×5/SetCompressor）。
# 这里改成前言首行而不是 -X 参数：PowerShell 5.1 给原生命令传参会撕碎内嵌引号，值里一旦带空格
# （LegalCopyright 就是）整个参数散架、makensis 拿到游离 token 当脚本名红掉；-X 的语义本来
# 就是「把这条命令当脚本头一行」，写进 stdin 完全等价，还顺带不挑仓库路径带不带空格。
# VIAddVersionKey 键集照 computeVersionKey()：五键齐才不触发 NSIS 9100（缺 FileDescription 当警告、
# -WX 判死）；VIProductVersion 要 X.X.X.X。
[void]$sb.AppendLine('OutFile "' + (Join-Path $out 'installer-check.exe') + '"')
[void]$sb.AppendLine('Unicode true')
[void]$sb.AppendLine('VIProductVersion 1.0.7.0')
[void]$sb.AppendLine('VIAddVersionKey /LANG=1033 ProductName "AppApiProxy"')
[void]$sb.AppendLine('VIAddVersionKey /LANG=1033 ProductVersion "1.0.7"')
[void]$sb.AppendLine('VIAddVersionKey /LANG=1033 LegalCopyright "Copyright (c) maskerliu"')
[void]$sb.AppendLine('VIAddVersionKey /LANG=1033 FileDescription "AppApiProxy"')
[void]$sb.AppendLine('VIAddVersionKey /LANG=1033 FileVersion "1.0.7"')
[void]$sb.AppendLine('SetCompressor zlib')
[void]$sb.AppendLine('!include "' + (Join-Path $tpl 'include\StdUtils.nsh') + '"')
[void]$sb.AppendLine('!addincludedir "' + (Join-Path $tpl 'include') + '"')

# flags 宏（nsisScriptGenerator.js flags() 的逐字输出）：7 枚 --参数开关，变量名照
# getVarNameForFlag + 去横杠转驼峰，allusers/currentuser 是特例。
$flagVars = [ordered]@{
  'updated'='isUpdated'; 'force-run'='isForceRun'; 'keep-shortcuts'='isKeepShortcuts';
  'no-desktop-shortcut'='isNoDesktopShortcut'; 'delete-app-data'='isDeleteAppData';
  'allusers'='isForAllUsers'; 'currentuser'='isForCurrentUser'
}
foreach ($f in $flagVars.Keys) {
  $v = $flagVars[$f]
  [void]$sb.AppendLine('!macro _' + $v + ' _a _b _t _f')
  [void]$sb.AppendLine('  ${StdUtils.TestParameter} $R9 "' + $f + '"')
  [void]$sb.AppendLine('  StrCmp "$R9" "true" `${_t}` `${_f}`')
  [void]$sb.AppendLine('!macroend')
  [void]$sb.AppendLine('!define ' + $v + ' `"" ' + $v + ' ""`')
}

# addLangs（nsisLang.js createAddLangsMacro）：installerLanguages 未配置时的 bundledLanguages 全集，
# 换算成 NSIS 的 MUI 语言名（es→SpanishInternational、nb_NO→Norwegian、pt_BR→PortugueseBR 特例）。
[void]$sb.AppendLine('!macro addLangs')
foreach ($n in @('English','German','French','SpanishInternational','SimpChinese','TradChinese','Japanese',
  'Korean','Italian','Dutch','Danish','Swedish','Norwegian','Finnish','Russian','Portuguese',
  'PortugueseBR','Polish','Ukrainian','Czech','Slovak','Hungarian','Arabic','Turkish','Thai','Vietnamese')) {
  [void]$sb.AppendLine('  !insertmacro MUI_LANGUAGE "' + $n + '"')
}
[void]$sb.AppendLine('!macroend')

[void]$sb.AppendLine('!addplugindir /x86-unicode "' + $plugin + '"')

# LangString（nsisLang.js addCustomMessageFileInclude 把 messages.yml / assistedMessages.yml 写进
# 临时 messages.nsh 再 include；这里直接展开成等价的 LangString 行）。值是运行期文案、与编译无关，
# 一律 "x"；ID×LCID 必须覆盖全——NSIS 对「装了某语言、该语言没登记某串」也当警告，-WX 会红。
# LCID 顺序照 bundledLanguages（langs.js lcid 表）。
$langLcids = @(1033,1031,1036,3082,2052,1028,1041,1042,1040,1043,1030,1053,1044,1035,1049,
  2070,1046,1045,1058,1029,1051,1038,1025,1055,1054,1066)
$msgIds = @(
  # messages.yml
  'win7Required','x64WinRequired','appRunning','appCannotBeClosed','installing',
  'areYouSureToUninstall','decompressionFailed','uninstallFailed','appClosing',
  # assistedMessages.yml
  'chooseInstallationOptions','chooseUninstallationOptions','whichInstallationShouldBeRemoved',
  'whoShouldThisApplicationBeInstalledFor','selectUserMode','whichInstallationRemove',
  'freshInstallForAll','freshInstallForCurrent','onlyForMe','forAll','loginWithAdminAccount',
  'perUserInstallExists','perUserInstall','perMachineInstallExists','perMachineInstall',
  'reinstallUpgrade','uninstall'
)
foreach ($id in $msgIds) {
  foreach ($lcid in $langLcids) {
    [void]$sb.AppendLine('LangString ' + $id + ' ' + $lcid + ' "x"')
  }
}

# 自定义 include（NsisTarget.js:709-711）：build/installer.nsh 存在才会把 build 目录挂进 include
# 路径——installer.nsi 的 !include "wizard.nsh" 走的就是这条。照抄这一步，门禁才能抓到
# 「builder 侧 include 路径缺了」这类错（check-skin.ps1 自己写死 addincludedir，抓不到）。
[void]$sb.AppendLine('!addincludedir "' + (Join-Path $repo 'build') + '"')
[void]$sb.AppendLine('!include "' + (Join-Path $repo 'build\installer.nsh') + '"')

# ---- defines：照 buildInstaller + configureDefines 的键值（值是派生/压缩产物，哑值即可）----
$defines = [ordered]@{
  APP_ID='com.github.maskerliu.AppApiProxy'
  APP_GUID='c8034a7e-0000-4000-8000-000000000000'    # 真实值 UUIDv5(appId)，注册表键名用它拼，哑值合法即可
  UNINSTALL_APP_KEY='c8034a7e-0000-4000-8000-000000000000'
  PRODUCT_NAME='AppApiProxy'
  PRODUCT_FILENAME='AppApiProxy'
  APP_FILENAME='AppApiProxy'
  APP_DESCRIPTION='AppApiProxy'
  VERSION='1.0.7'
  PROJECT_DIR=$repo
  BUILD_RESOURCES_DIR=(Join-Path $repo 'build')
  APP_PACKAGE_NAME='AppApiProxy'
  COMPANY_NAME='maskerliu'
  APP_INSTALLER_STORE_FILE='appapiproxy-updater\installer.exe'   # 运行期缓存文件名，哑值
  COMPRESSION_METHOD='7z'
  COMPRESS='auto'
  ESTIMATED_SIZE='1'
  SHORTCUT_NAME='AppApiProxy'
  UNINSTALL_DISPLAY_NAME='AppApiProxy'
  MUI_ICON=(Join-Path $repo 'build\windows_installer.ico')
  MUI_UNICON=(Join-Path $repo 'build\windows_installer.ico')
  MUI_HEADERIMAGE_BITMAP=(Join-Path $repo 'build\wizard-header.bmp')
  MUI_WELCOMEFINISHPAGE_BITMAP=(Join-Path $repo 'build\wizard-sidebar.bmp')
  MUI_UNWELCOMEFINISHPAGE_BITMAP=(Join-Path $repo 'build\wizard-sidebar.bmp')
  APP_64=$dummyArchive
  APP_64_NAME='app-64.7z'
  APP_64_HASH='AB'
  APP_64_UNPACKED_SIZE='1'
}
# 空值 define（builder 传 -DNAME 不带等号，脚本里 !ifdef 判真）：
#   UNINSTALLER_OUT_FILE  builder 对自定义脚本跳过卸载 pass，只留这个空 define（NsisTarget.js:405），
#                         installer.nsi 靠 !ifdef + !undef + 重定义把它接到 dummy 卸载器上
#   MUI_HEADERIMAGE(_RIGHT) / *_BITMAP    yml installerHeader → 头图（非 oneClick 分支）
#   MULTIUSER_INSTALLMODE_ALLOW_ELEVATION  allowElevation 未关
#   INSTALL_MODE_PER_ALL_USERS_REQUIRED    非 oneClick 必有（NsisTarget.js:555）
#   allowToChangeInstallationDirectory     yml 为 true
#   RECREATE_DESKTOP_SHORTCUT              createDesktopShortcut: true → ALWAYS 策略
#   DO_NOT_CREATE_START_MENU_SHORTCUT      createStartMenuShortcut: false
# 对应地，这些在真实构建里也不出现（installer.nsi 的 !ifdef 分支各取所需）：ONE_CLICK、
# INSTALL_MODE_PER_ALL_USERS、DELETE_APP_DATA_ON_UNINSTALL、UNINSTALLER_ICON（yml 未配
# uninstallIcon，build/ 下也没有 uninstallerIcon.ico）、APP_PRODUCT_FILENAME（APP_FILENAME 与
# productFilename 同名）、UNINSTALL_REGISTRY_KEY_2（GUID 无反斜杠）、UNINSTALL_URL_*（无 homepage）。
$nullDefines = @(
  'UNINSTALLER_OUT_FILE',
  'MUI_HEADERIMAGE',
  'MUI_HEADERIMAGE_RIGHT',
  'MULTIUSER_INSTALLMODE_ALLOW_ELEVATION',
  'INSTALL_MODE_PER_ALL_USERS_REQUIRED',
  'allowToChangeInstallationDirectory',
  'RECREATE_DESKTOP_SHORTCUT',
  'DO_NOT_CREATE_START_MENU_SHORTCUT'
)

# ---- makensis 参数 ----
# -X 命令已挪进前言首行（见上），这里只剩 -WX/-INPUTCHARSET 与 defines。
$args = @('-WX', '-INPUTCHARSET', 'UTF8')
foreach ($k in $defines.Keys) { $args += ('-D' + $k + '=' + $defines[$k]) }
foreach ($k in $nullDefines) { $args += ('-D' + $k) }
$args += '-'

# 前言 + installer.nsi 原文（computeFinalScript 的等价物：无 license/文件关联，直接拼接）。
$nsi = Get-Content -Raw -Encoding UTF8 (Join-Path $repo 'build\installer.nsi')
$script = $sb.ToString() + $nsi

# 管道给原生命令时 PowerShell 5.1 默认按 ASCII 编码，中文会被替换成问号——显式换成 UTF-8（无 BOM），
# -INPUTCHARSET UTF8 才名副其实。
$OutputEncoding = New-Object System.Text.UTF8Encoding $false

Write-Host ("makensis:   " + $makensis.FullName)
Write-Host ("PLUGIN_DIR: $plugin")
Push-Location $tpl
$script | & $makensis.FullName @args
$code = $LASTEXITCODE
Pop-Location
if ($code -eq 0) {
  Write-Host 'installer-check: 编译通过（证明整脚本在 builder 契约下 -WX 成立，不证明装出来的包对——那要 yarn pkg + 真机）'
} else {
  Write-Host ("installer-check: 编译失败 exit=" + $code)
}
exit $code
