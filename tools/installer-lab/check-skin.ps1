# 皮肤层编译门禁：用 builder 同一个 makensis 把 build/wizard.nsh 单独编一遍。
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/installer-lab/check-skin.ps1
# 只编译、不运行：新编出来的 skin-check.exe 在本机被安全软件拦着执行，
# 但语法与宏解析的错误在编译期就会报出来，这是当前唯一还能自动跑的闸门。
#
# 两个照抄真实构建的细节，缺一个报出来的错就不是构建时会报的那条：
#   1. 工作目录必须是 node_modules/app-builder-lib/templates/nsis（NsisTarget.js:667 cwd: nsisTemplatesDir）。
#   2. 脚本走 stdin（builder 用 args.push("-") 把生成的前言+installer.nsi 一起喂进去）。
# NSIS 先按「脚本所在目录」解析 !include，stdin 的脚本目录就是当前工作目录。这两条不满足时，
# !include "multiUser.nsh" 会命中 NSIS 自带的 Include\MultiUser.nsh（只差首字母大小写），
# 于是 setInstallModePerUser / initMultiUser 全部变成未定义宏。
#
# 编码是反过来的两件事：这份 .ps1 自己必须存成带 BOM 的 UTF-8，PowerShell 5.1 读不到 BOM 就按
# cp936 解析，中文注释会把字符串撕成语法错误；它喂给 makensis 的 .nsi/.nsh 反倒不要 BOM——builder
# 传的是 -INPUTCHARSET UTF8，加了 BOM 会把第一行当成一条命令。用编辑器改完这份脚本要顺手确认
# 前三字节还是 EF BB BF。
$ErrorActionPreference = 'Stop'
$lab = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent (Split-Path -Parent $lab)
$tpl = Join-Path $repo 'node_modules\app-builder-lib\templates\nsis'
if (-not (Test-Path $tpl)) { throw "找不到 NSIS 模板目录 $tpl（先 yarn install）" }
New-Item -ItemType Directory -Force -Path (Join-Path $lab 'out') | Out-Null

$cache = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache'
$makensis = Get-ChildItem -Path $cache -Recurse -Filter makensis.exe -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($null -eq $makensis) { throw "找不到 makensis（先跑一次 yarn pkg，让 builder 把 NSIS 下到 $cache）" }

# builder 的 addPluginDir 指向它自己下载的 nsis-resources，优先新布局 Cache\nsis\nsis-resources-*，
# 退回旧布局 Cache\nsis-resources-*\*。两处都没有就别硬跑：报出来的是门禁的缺件，不是皮肤的毛病。
$plugin = $null
foreach ($dir in @((Join-Path $cache 'nsis'), $cache)) {
  if (-not (Test-Path $dir)) { continue }
  $hit = Get-ChildItem -Path $dir -Recurse -Depth 3 -Directory -Filter 'x86-unicode' -ErrorAction SilentlyContinue |
    Where-Object { $_.Parent.Name -eq 'plugins' -and (Test-Path (Join-Path $_.FullName 'StdUtils.dll')) } |
    Select-Object -First 1
  if ($null -ne $hit) { $plugin = $hit.FullName; break }
}
if ($null -eq $plugin) { throw "找不到 nsis-resources 的 x86-unicode 插件目录（在 $cache 下面），真实构建用的就是它" }

# -WX：builder 默认也把警告当错误（未引用的函数、未使用的 Var 都会红），所以这里同样严格
$nsi = Get-Content -Raw -Encoding UTF8 (Join-Path $lab 'skin-check.nsi')
$args = @('-WX', '-INPUTCHARSET', 'UTF8', "-DREPO_DIR=$repo", "-DPLUGIN_DIR=$plugin", '-')
Write-Host ("makensis:   " + $makensis.FullName)
Write-Host ("PLUGIN_DIR: $plugin")
Push-Location $tpl
$nsi | & $makensis.FullName @args
$code = $LASTEXITCODE
Pop-Location
if ($code -eq 0) {
  Write-Host 'skin-check: 编译通过（只证明页面层语法成立，不证明装出来的包对不对——那要 yarn pkg + 真机）'
} else {
  Write-Host ("skin-check: 编译失败 exit=" + $code)
}
exit $code
