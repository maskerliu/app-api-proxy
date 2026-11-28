'use strict'
// 皮肤层离屏预览：把 build/wizard.nsh 的几何复现成一份纯 HTML，用真素材（build/wizard-*.bmp）摆位，
// 底面那四块纯色（白底/品牌带/页脚/发丝线）在 wizard.nsh 里是 SetCtlColors 的 STATIC，这里用同色 div 复现，
// 再用 Chrome headless 截图。存在的理由只有一个——本机安全软件拦住新编译的 NSIS 包运行，真机目测排不上队，
// 而这次改的偏偏是「高 DPI 下糊不糊」这种只能用眼睛看的东西。
//   node tools/installer-lab/preview-skin.cjs
// 它证不了的事（报告里要照此声明）：文字是 Chrome 的光栅化不是 GDI ClearType，编辑框/按钮/单选框是近似
// 样式不是原生控件，圆角是 CSS 抗锯齿而不是 SetWindowRgn 的硬边区域。它对「贴图是否 1:1、控件是否落在
// 该落的位置、文字在 static 框里靠哪一边」才是有效证据。
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const BUILD = path.join(ROOT, 'build')
const OUT = path.join(__dirname, 'out')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const STEPS = [100, 125, 150, 175, 200]

// 与 build/wizard.nsh 的 !define WIZ_* 一一对应，改那边要改这边；对错了自检会把素材尺寸不符当场抛出来
const D = {
  W: 620, H: 310, BAND: 124, FOOTER: 64, PAD: 28, GAP: 8, HEAD_X: 110, HEAD_Y: 46, HEAD_H: 34,
  SUB_Y: 84, BTN_W: 150, BTN_H: 40, BTN_BOTTOM: 52, CLOSE: 32, TOP_Y: 8, DRAG_H: 56, ROW_H: 22,
  LABEL_BOTTOM: 156, EDIT_BOTTOM: 128, EDIT_H: 26, BROWSE_W: 96, RADIO_BOTTOM: 94, RADIO_W: 150,
  BAR_BOTTOM: 130, BAR_H: 14, PCT_W: 60, STATUS_BOTTOM: 100, RADIUS: 12, FONT_BODY: 13, FONT_HEAD: 24,
  LOGO_X: 28, LOGO_Y: 28, LOGO_W: 64
}
const C = {
  text: '#202020', band: '#eaf4fe', white: '#ffffff', primary: '#1989fa', onPrimary: '#ffffff',
  // 页脚与发丝线，与 wizard.nsh 的 WIZ_BG_FOOTER / WIZ_C_HAIRLINE 同色
  footer: '#f7f8fa', hairline: '#e8eaed'
}
const INSTDIR = 'C:\\Users\\liuzf\\AppData\\Local\\Programs\\AppApiProxy'
const PKG = require(path.join(ROOT, 'package.json'))
const PRODUCT = PKG.productName || 'AppApiProxy'

// NSIS 那边是 IntOp 先乘后除、向零截断：design × dpi ÷ 96，而 dpi = 96 × 档 ÷ 100
const S = (step, design) => Math.trunc(design * Math.trunc(96 * step / 100) / 96)

function bmpSize(file) {
  const b = fs.readFileSync(path.join(BUILD, file))
  return { w: b.readInt32LE(18), h: b.readInt32LE(22) }
}

// WIZ_* 的 define 名 → 这里的变量名（少一处映射就会算出 undefined，自检按尺寸不符拦下）
const KEYS = {
  w: 'W', h: 'H', pad: 'PAD', gap: 'GAP', headX: 'HEAD_X', headY: 'HEAD_Y', headH: 'HEAD_H',
  subY: 'SUB_Y', btnW: 'BTN_W', btnH: 'BTN_H', close: 'CLOSE', topY: 'TOP_Y', dragH: 'DRAG_H',
  row: 'ROW_H', editH: 'EDIT_H', browseW: 'BROWSE_W', radioW: 'RADIO_W', barH: 'BAR_H',
  pctW: 'PCT_W', radius: 'RADIUS', font_body: 'FONT_BODY', font_head: 'FONT_HEAD',
  logoX: 'LOGO_X', logoY: 'LOGO_Y', logoW: 'LOGO_W'
}

function geom(step) {
  const g = {}
  for (const k in KEYS) g[k] = S(step, D[KEYS[k]])
  // 底面的四块色与 logo：整窗底图已拆掉，白底/品牌带/页脚/发丝线改由 wizard.nsh 的色块 STATIC 画
  g.bandH = S(step, D.BAND)
  g.footerH = S(step, D.FOOTER)
  g.footerY = g.h - g.footerH
  g.hairlineH = S(step, 1)
  g.hairlineY = g.bandH - g.hairlineH
  g.logoSz = S(step, D.LOGO_W)
  g.closeX = g.w - g.close - g.topY
  g.minX = g.closeX - g.close
  // 拖动条从 logo 右边缘起（wizard.nsh 的 WizLayout 同此），盖在 logo 上会把 logo 刷掉半截
  g.dragX = g.logoX + g.logoSz
  g.dragW = g.minX - g.dragX
  g.bandW = g.w - g.headX - g.close - g.topY
  // 从窗口底边往上量的行，与 WizLayout 同序
  g.btnY = g.h - S(step, D.BTN_BOTTOM)
  g.btnX = g.w - g.pad - g.btnW
  g.labelY = g.h - S(step, D.LABEL_BOTTOM)
  g.editY = g.h - S(step, D.EDIT_BOTTOM)
  g.browseX = g.w - g.pad - g.browseW
  g.editW = g.browseX - g.pad - g.gap
  g.radioY = g.h - S(step, D.RADIO_BOTTOM)
  g.radio2X = g.pad + g.radioW + g.gap
  g.barY = g.h - S(step, D.BAR_BOTTOM)
  g.barX = g.pad
  g.pctX = g.w - g.pad - g.pctW
  g.barW = g.pctX - g.barX - g.gap
  g.pctY = g.barY - Math.trunc((g.row - g.barH) / 2)
  g.ctaTextY = g.btnY + Math.trunc((g.btnH - g.row) / 2)
  g.statusY = g.h - S(step, D.STATUS_BOTTOM)
  return g
}

const url = (p) => 'file:///' + p.replace(/\\/g, '/')

// Windows 的 STATIC 不带 SS_CENTERIMAGE 时文字在框里顶对齐。皮肤层除了按钮文字与百分比那格
// （那两处现在带 SS_CENTERIMAGE）其余都是顶对齐，这里照此复现：vc 为真才垂直居中。
// line-height 拉成框高是 GDI 居中的近似，像素级的字位仍以真机目测为准。
function st(text, o) {
  const align = o.align === 'center' ? 'center' : o.align === 'right' ? 'right' : 'left'
  return `<div class="t" style="left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;`
    + `line-height:${o.vc ? o.h + 'px' : 'normal'};`
    + `color:${o.fg};background:${o.bg};font-size:${o.fs}px;font-weight:${o.fw || 400};text-align:${align}">${text}</div>`
}

// 贴图一律按档 1:1 摆放：Static 带 SS_REALSIZECONTROL 后只整窗拉伸，不行；素材按档出、控件按同档算，
// 两边对不上就当场抛，避免交出一张布局看着对、其实素材已被拉伸的图。
function art(step, kind, o) {
  const file = `wizard-${kind}-${step}.bmp`
  const real = bmpSize(file)
  if (real.w !== o.w || real.h !== o.h) {
    throw new Error(`自检失败：${file} 实际 ${real.w}x${real.h}，按档算出来的控件是 ${o.w}x${o.h}——`
      + '素材表与 preview-skin.cjs/wizard.nsh 的几何已经不同源，这张预览无效')
  }
  return `<img class="a" src="${url(path.join(BUILD, file))}" style="left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px">`
}

function page(step, state, o) {
  const g = geom(step)
  let out = ''
  // 底面：白底 + 品牌带 + 页脚 + 带下 1px 发丝线，都是 wizard.nsh 里 SetCtlColors 铺出来的纯色 STATIC，
  // 这里按同一套几何用 div 复现。层序照 WizSkinZOrder：白底最低，发丝线压在带子上。
  out += `<div class="a" style="left:0;top:0;width:${g.w}px;height:${g.h}px;background:${C.white}"></div>`
  out += `<div class="a" style="left:0;top:${g.footerY}px;width:${g.w}px;height:${g.footerH}px;background:${C.footer}"></div>`
  out += `<div class="a" style="left:0;top:0;width:${g.w}px;height:${g.bandH}px;background:${C.band}"></div>`
  out += `<div class="a" style="left:0;top:${g.hairlineY}px;width:${g.w}px;height:${g.hairlineH}px;background:${C.hairline}"></div>`
  out += art(step, 'logo', { x: g.logoX, y: g.logoY, w: g.logoSz, h: g.logoSz })

  // 拖动条：wizard.nsh 里它是一枚带不透明色带底刷的 STATIC，压在哪就把哪块盖成纯色带。
  // 它从 logo 右边缘起，所以预览里能看出 logo 有没有被刷掉。
  out += `<div style="position:absolute;left:${g.dragX}px;top:0;width:${g.minX - g.dragX}px;height:${g.dragH}px;background:${C.band}"></div>`

  const head = state === 'main' ? PRODUCT : state === 'install' ? '正在安装' : '安装完成'
  out += st(head, { x: g.headX, y: g.headY, w: g.bandW, h: g.headH, fs: g.font_head, fw: 700, fg: C.text, bg: C.band })
  if (state === 'main') out += st(`${PKG.description} ${PKG.version}`, { x: g.headX, y: g.subY, w: g.bandW, h: g.row, fs: g.font_body, fg: C.text, bg: C.band })
  // 最小化只在头两页有：完成态那层是裸建的，WizInstLeave 没有重建它。
  if (state !== 'finish') out += art(step, 'btn-min', { x: g.minX, y: g.topY, w: g.close, h: g.close })
  out += art(step, 'btn-close', { x: g.closeX, y: g.topY, w: g.close, h: g.close })

  if (state === 'main') {
    out += st('安装到', { x: g.pad, y: g.labelY, w: g.bandW, h: g.row, fs: g.font_body, fg: C.text, bg: C.white })
    out += `<div class="edit" style="left:${g.pad}px;top:${g.editY}px;width:${g.editW}px;height:${g.editH}px;font-size:${g.font_body}px">${o.instdir || INSTDIR}</div>`
    out += `<div class="btn" style="left:${g.browseX}px;top:${g.editY}px;width:${g.browseW}px;height:${g.editH}px;font-size:${g.font_body}px">更改...</div>`
    out += `<div class="radio" style="left:${g.pad}px;top:${g.radioY}px;width:${g.radioW}px;height:${g.row}px;font-size:${g.font_body}px"><input type="radio" checked><span>仅为当前用户</span></div>`
    out += `<div class="radio" style="left:${g.radio2X}px;top:${g.radioY}px;width:${g.radioW}px;height:${g.row}px;font-size:${g.font_body}px"><input type="radio"><span>为所有用户</span></div>`
  } else {
    const pct = state === 'install' ? 42 : 100
    out += `<div class="bar" style="left:${g.barX}px;top:${g.barY}px;width:${g.barW}px;height:${g.barH}px"><i style="width:${Math.round(g.barW * pct / 100)}px"></i></div>`
    out += st(`${pct}%`, { x: g.pctX, y: g.pctY, w: g.pctW, h: g.row, fs: g.font_body, fg: C.text, bg: C.white, align: 'right', vc: true })
    if (state === 'install') out += st('正在安装，请稍候...', { x: g.barX, y: g.statusY, w: g.barW, h: g.row, fs: g.font_body, fg: C.text, bg: C.white })
  }
  // 主按钮：贴图 + 压在上面的一枚不带 SS_NOTIFY 的文字 Static
  if (state !== 'install') {
    out += art(step, 'btn-primary', { x: g.btnX, y: g.btnY, w: g.btnW, h: g.btnH })
    out += st(state === 'finish' ? '立即体验' : '立即安装',
      { x: g.btnX, y: g.ctaTextY, w: g.btnW, h: g.row, fs: g.font_body, vc: true, fw: 700, fg: C.onPrimary, bg: C.primary, align: 'center' })
  }
  return { g, body: out }
}

function html(step, state, o) {
  const { g, body } = page(step, state, o)
  return `<!doctype html><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box;font-family:"Microsoft YaHei UI","Microsoft YaHei",sans-serif}
body{background:#5a6472;overflow:hidden}
.win{position:absolute;left:0;top:0;width:${g.w}px;height:${g.h}px;border-radius:${g.radius}px;overflow:hidden;box-shadow:0 0 0 1px rgba(0,0,0,.4)}
.a{position:absolute}
.t{position:absolute;line-height:normal;white-space:nowrap;overflow:hidden}
.edit{position:absolute;display:flex;align-items:center;padding-left:3px;border:1px solid #7f9db9;background:#fff;color:${C.text}}
.btn{position:absolute;display:flex;align-items:center;justify-content:center;border:1px solid #adadad;background:#fdfdfd;color:#1e1e1e;border-radius:${Math.max(2, Math.round(g.radius / 3))}px}
.radio{position:absolute;display:flex;align-items:center;gap:${g.gap}px;color:${C.text}}
.radio input{width:1em;height:1em}
.bar{position:absolute;border:1px solid #d0d0d0;background:#fff;padding:1px}
.bar i{display:block;height:100%;background:${C.primary}}
</style><div class="win">${body}</div>`
}

function shot(step, state, o, name) {
  const { g } = page(step, state, o)
  const htmlFile = path.join(OUT, `preview-${name}.html`)
  const png = path.join(OUT, `preview-${name}.png`)
  const markup = html(step, state, o)
  // 自检：几何里漏一个键会得到 NaN/undefined，CSS 认不了就静默按 0 处理，画出来是「控件跑到角落里」
  // 这种看着像布局缺陷的假信号。宁可这里抛，也不要交出一张自证失败的图。
  const bad = markup.match(/(?:NaN|undefined)px/g)
  if (bad) throw new Error(`自检失败：${name} 有 ${bad.length} 处几何是 NaN/undefined（${bad[0]}…），键名与 WIZ_* 对不上`)
  fs.writeFileSync(htmlFile, markup)
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aap-skin-shot-'))
  try {
    execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
      `--user-data-dir=${profile}`, `--window-size=${g.w},${g.h}`, `--screenshot=${png}`, url(htmlFile)],
      { stdio: ['ignore', 'ignore', 'pipe'] })
  } finally {
    fs.rmSync(profile, { recursive: true, force: true })
  }
  if (!fs.existsSync(png)) throw new Error(`Chrome 没写出 ${png}`)
  console.log(`shot tools/installer-lab/out/preview-${name}.png  窗口 ${g.w}x${g.h}  ${(fs.statSync(png).size / 1024).toFixed(0)}KB`)
  return png
}

function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log(`自检：档位 ${STEPS.join('/')}，逐张比对素材实际像素与按档算出的控件尺寸`)
  for (const step of STEPS) {
    const g = geom(step)
    art(step, 'logo', { x: g.logoX, y: g.logoY, w: g.logoSz, h: g.logoSz })
    art(step, 'btn-primary', { x: g.btnX, y: g.btnY, w: g.btnW, h: g.btnH })
    art(step, 'btn-close', { x: g.closeX, y: g.topY, w: g.close, h: g.close })
    art(step, 'btn-min', { x: g.minX, y: g.topY, w: g.close, h: g.close })
    console.log(`  ${step}%  logo ${g.logoSz}  带 ${g.w}x${g.bandH}  页脚 y${g.footerY}h${g.footerH}  发丝线 y${g.hairlineY}h${g.hairlineH}  btn ${g.btnW}x${g.btnH}  close ${g.close}x${g.close}  字 ${g.font_head}/${g.font_body}`)
  }
  const shots = [
    [100, 'main', {}, 'main-100'],
    [150, 'main', {}, 'main-150'],
    [200, 'main', {}, 'main-200'],
    [150, 'install', {}, 'install-150'],
    [150, 'finish', {}, 'finish-150'],
  ]
  for (const [step, state, o, name] of shots) shot(step, state, o, name)
  console.log(`共 ${shots.length} 张`)
}

main()
