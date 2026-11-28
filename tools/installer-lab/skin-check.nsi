# 皮肤层的编译门禁：不打包应用，只把 build/wizard.nsh 单独过一遍 makensis。
#
# 为什么要单独过：语法、未定义的宏、LogicLib 拼错、寄存器写串这些错误全都能在编译期抓到，
# 编译不依赖能不能把包装下去，所以它是唯一每次改动都必跑的闸门。
#
# 它同时也是真机目测皮肤页的载体：完整的 AppApiProxy-Setup 里塞着整个应用，每次改动都要等网络
# 下载与压缩，而这份只嵌页面层和皮肤素材，一百多 KB，双击就能看到真窗口，跑的正是 build/wizard.nsh
# 这一份（installer-lab 里那些独立探针不含它，量不到当前代码）。
# 早先记的「新编译的 NSIS 产物被安全软件拦着不许运行」并不成立——那是这份脚本没写
# RequestExecutionLevel、默认申请管理员弹出的 UAC 被取消，跟安全软件拦产物是两回事。
# 页面层的排版目测走这条路，装出来的包对不对仍然只能等 yarn pkg + 真机。
#
# 这份脚本模仿 electron-builder 生成的前言（NsisTarget.computeFinalScript 里那批 defines 与 flags），
# 只留 build/wizard.nsh 与它 include 的模板真正会读到的那几个符号；模板以后加了新依赖，
# 这里编译会报「未定义」，届时照报错补一条 define，不要在 wizard.nsh 里加 !ifndef 兜底。
# 它不复制解包与安装 section，所以验的是「页面层能不能编译」，不是「装出来的包对不对」。
#
# 跑法用 check-skin.ps1（它负责传 REPO_DIR 与 PLUGIN_DIR，并把 cwd 设到 templates\nsis、脚本走
# stdin）；手动复现得照这三条一起写，少一条报出来的就不是构建时会报的那条：
#   cd <仓库根>\node_modules\app-builder-lib\templates\nsis
#   makensis -WX -INPUTCHARSET UTF8 "-DREPO_DIR=<仓库根>" "-DPLUGIN_DIR=<nsis-resources 的 x86-unicode>" - < <仓库根>\tools\installer-lab\skin-check.nsi

Unicode true

# 与真实构建同一条：DPI 感知必须写进 exe 的 manifest（编译期），不能只靠 .onInit 里那句
# SHCore::SetProcessDpiAwareness——那条要赶在窗口创建之前才生效，晚了就静默失败，进程退回
# DPI unaware，系统把整个窗口按倍数位图拉伸，字和图一起糊（200% 屏上肉眼即见）。
# 只认 notset|true|false：true 是 system DPI aware，这份 NSIS（3.04.1）没有 permonitor 可选。
ManifestDPIAware true

# 同样对齐真实构建：perMachine 没设，installer.nsi 走的是 !else 那条 RequestExecutionLevel user
# （per-user 装，选「所有用户」时才由 multiUser 在运行期临时提权）。门禁此前一条都没写，NSIS 就按
# 默认给 manifest 申请管理员——双击先弹 UAC，而本机安全软件对陌生程序的提权请求直接取消，
# Start-Process 报「操作已被用户取消」，读数看起来像「新编译的 NSIS 产物被拦着不许运行」，
# 其实是门禁自己多要了一次权限。少了这一行，装不出来的原因会在产物身上，得先排除脚本。
RequestExecutionLevel user

# 与 builder 的前言一致：模板目录靠 makensis 的工作目录解析（check-skin.ps1 已把 cwd 设成
# templates\nsis，脚本走 stdin——这两点都得照抄，否则 multiUser.nsh 会被 NSIS 自带的
# Include\MultiUser.nsh 抢走，只差一个首字母大小写），build 目录则和真实构建一样用 !addincludedir。
!addincludedir "${REPO_DIR}\node_modules\app-builder-lib\templates\nsis\include"
!addincludedir "${REPO_DIR}\build"

# builder 前言里的 addPluginDir(pluginArch, getNsisPluginsPath(...))：它用的是自己那份
# nsis-resources 插件，不是 NSIS 自带的。少这一行，makensis 会拿 NSIS 目录里的 StdUtils.dll
# 去接 builder 的 include\StdUtils.nsh，编到 ${StdUtils.GetAllParameters} 就报「Plugin not
# found」（multiUser 的 GetDParameter 走的正是它）；真实构建没这条错误，说明报的是门禁自己的毛病。
# PLUGIN_DIR 由 check-skin.ps1 从 electron-builder 缓存里找出来传进来。
!addplugindir /x86-unicode "${PLUGIN_DIR}"

!include "StdUtils.nsh"

# builder 的 scriptGenerator.flags(["updated", ...]) 生成的 LogicLib 自定义判断，这里手抄一份
!macro _isUpdated _a _b _t _f
  ${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" `${_t}` `${_f}`
!macroend
!define isUpdated `"" isUpdated ""`

# yml 里 oneClick:false + allowElevation 默认开 + perMachine 未设，所以是这一组 define
!define APP_64
!define MULTIUSER_INSTALLMODE_ALLOW_ELEVATION
!define INSTALL_MODE_PER_ALL_USERS_REQUIRED
!define allowToChangeInstallationDirectory
!define PRODUCT_NAME "AppApiProxy"
!define PRODUCT_FILENAME "AppApiProxy"
!define APP_FILENAME "AppApiProxy"
!define APP_GUID "00000000-0000-0000-0000-000000000000"
!define UNINSTALL_APP_KEY "AppApiProxy"
!define APP_DESCRIPTION "HTTP/WebSocket proxy and mock tool"
!define VERSION "1.0.0"
# builder 在 executeMakensis 的 defines 里给的就是 buildResourcesDir 的绝对路径（NsisTarget.js:274），
# 皮肤素材那条 File 靠它定位，这里同值。
!define BUILD_RESOURCES_DIR "${REPO_DIR}\build"

!include "MUI2.nsh"
!include "common.nsh"
!include "multiUser.nsh"

# installer.nsi 里为了同一件事也定义了它：皮肤页链没有 MUI_PAGE_*，-WX 会把那条提醒判成错误
!define MUI_DISABLE_INSERT_LANGUAGE_AFTER_PAGES_WARNING
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

# installer.nsi 的 install 段头部就有这两条 Var（第 46-47 行，且排在 !include "wizard.nsh"
# 之前）。皮肤页的「立即体验」用 !insertmacro StartApp，而 StartApp 与 assistedInstaller 的
# StartApp 都读 $launchLink；NSIS 按行解析，声明落在引用之后会报 warning 6000 unknown
# variable，-WX 下即失败。$appExe 在真实构建里由 installSection 赋值、这里用不到，声明了反而
# 撞 warning 6001「没引用白占内存」，所以只补 launchLink 这一条。
Var launchLink

# 这一行与 installer.nsi 里的写法逐字相同，走的是同一条 addincludedir 解析路径
!include "wizard.nsh"

OutFile "${REPO_DIR}\tools\installer-lab\out\skin-check.exe"
InstallDir "$PROGRAMFILES64\AppApiProxy"

Function .onInit
  !insertmacro initMultiUser
  # 与 installer.nsi 的 [SKIN] 分支同一条宏（清单在 wizard.nsh）。放进门禁是因为 File 的存在性检查
  # 发生在编译期：素材改名、少了某一档、或忘了先跑 gen-installer-art.cjs，真实构建会红，这里也得同样红
  # ——皮肤层 LoadImageW 读不到图是不报错的，这条是它唯一的自动检查。
  !insertmacro WizUnpackArt
FunctionEnd

Section "install" SEC01
  SetOutPath "$INSTDIR"
  # 真实构建里这条赋值在 installSection.nsh:74（有开始菜单快捷方式时取 $newStartMenuLink）。
  # 少了它，$launchLink 只剩 StartApp 里那个字符串参数，编译器算「没被指令引用过」，-WX 报
  # warning 6001 白占内存——门禁的错，不是皮肤的错。
  StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
SectionEnd
