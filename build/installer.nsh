; 这份文件现在一个宏都不定义，但它必须存在：electron-builder 只有在 build/installer.nsh 找得到时
; 才把 build 目录加进 makensis 的 include 路径（NsisTarget.js:709-711 那个 if），而 build/installer.nsi
; 里的 !include "wizard.nsh" 走的就是这条路径。删掉这个文件，皮肤层会在真实构建里报「could not find」
; ——门禁用的是自己写死的 addincludedir，照样全绿，抓不到这种错。
;
; 原先这里定义的是 preInit / customUnInit 两枚 SHCore::SetProcessDpiAwareness(1)。运行期那条要赶在窗口
; 创建之前才生效，晚了会静默失败，进程退回 DPI unaware，系统把整个窗口按倍数位图拉伸，字和贴图一起糊。
; DPI 感知改由 build/installer.nsi 的 ManifestDPIAware true 写进 exe 的 manifest（编译期决定，卸载器
; 用同一次构建的 manifest 也跟着生效），运行期这条既多余又容易假成功，就一起撤了。
;
; 欢迎页相关的钩子同样故意不定义：欢迎页只是多点一次，Chrome 与网易云的向导都直接从安装位置那一页开始。
; 这条只对卸载器还成立——安装器的页面链早就不走模板了（build/installer.nsi 的 [SKIN] 分支不再
; include assistedInstaller.nsh，整条换成 build/wizard.nsh 的单窗口皮肤，第一页直接是「安装到哪」），
; customWelcomePage 对安装器根本不会被调用。卸载器的 MUI_UNPAGE_WELCOME / MUI_UNPAGE_FINISH 页链
; 也由 build/installer.nsi 照抄 assistedInstaller 自带（builder 对自定义脚本跳过卸载 pass，模板那份
; 进不来），yml 里 installerSidebar 的那张 sidebar 图就出现在这一前一后两页上
; （MUI_UNWELCOMEFINISHPAGE_BITMAP 只管卸载的欢迎页与完成页）。
