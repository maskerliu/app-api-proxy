'use strict'
// 安装向导素材生成器：素材是从 icons/icon.png 派生的，不手工维护位图，
// 这样换图标时重跑一次即可，仓库里也不会再出现「本地有一张 16MB 的 4K 原图但没入库」那种输入。
//   node tools/gen-installer-art.cjs            正常只打一行结果，不合格的逐张列出并以非 0 退出
//   node tools/gen-installer-art.cjs --verbose  逐张列出尺寸、logo 位置与两项自检读数（改素材时用）
// 规格取自 NSIS：header 150x57、sidebar 164x314（对话框单位），一律 24bit 未压缩 BMP（NSIS 只保证 8/24bit）。
// header/sidebar 只落到卸载器的 MUI 页链上（那几页由 build/installer.nsi 照抄 assistedInstaller 的
// MUI_UNPAGE_* 自带，builder 对自定义脚本跳过卸载 pass；这两张被 builder 接成 MUI_HEADERIMAGE_BITMAP /
// MUI_UNWELCOMEFINISHPAGE_BITMAP），按 200% 出 2x；皮肤素材按 DPI 档各出一组（SKIN_STEPS）。
//
// 为什么 MUI 那两张要出 2x 而皮肤素材按档出：MUI2 的 MUI_[UN]WELCOMEFINISHPAGE_BITMAP_STRETCH 默认
// FitControl，用 ${NSD_SetStretchedImage} 把位图拉伸填满控件，控件是 109u×193u / 150u×57u 的对话框单位，
// 会随系统 DPI 一起放大（200% 下 sidebar 区域约 328×628）。只备 1x 就成了小图拉大：sidebar 里的 logo
// 和发丝线全糊，真机截图正是这个症状。MUI 只认编译期这一张图、没有按 DPI 选档的口子，所以直接给最大
// 档的 2x——200% 1:1 最清晰，150% 缩到 3/4、100% 缩到一半，缩小只会更紧不会更糊。
const MUI_SCALE = 2
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

// yarn pkg 把它挂在打包链最前面，日志里不该出现二十来行逐张明细；只有失败或 --verbose 才展开
const VERBOSE = process.argv.includes('--verbose') || process.argv.includes('-v')
const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'build')
// 预览 PNG 只是给改素材的人对一眼，默认丢在不入库的临时目录
const PREVIEW_DIR = process.env.ART_PREVIEW_DIR || path.join(ROOT, '.qoder', 'tmp', 'installer-art')

// NSIS 的槽位尺寸与留白（设计值，实际写出的是 × MUI_SCALE），改这里就够了。
// 发丝线也按倍数加粗：1 逻辑像素在 200% 下若仍画 1 物理像素，会被 MUI 缩成半像素而消失。
const HEADER = { file: 'wizard-header.bmp', w: 150, h: 57, logo: 24, logoX: 10, hairline: 'bottom', line: 1 }
const SIDEBAR = { file: 'wizard-sidebar.bmp', w: 164, h: 314, logo: 56, logoY: 22, hairline: 'right', line: 1 }
const WHITE = [255, 255, 255]
const HAIRLINE = [232, 234, 237]

// 单窗口皮肤（build/wizard.nsh 用）。NSIS 不校验贴图与控件的尺寸是否吻合，错了只会表现为拉伸或裁切，
// 所以这几组数字是素材与脚本之间唯一的契约，两边都得改；wizard.nsh 里的 !define 与本节一一对应。
// base 是文件名前缀，实际写出的是 wizard-logo-125.bmp 这种带档位的名字（见下方 SKIN_STEPS）。
// 品牌带、页脚、发丝线、白底改由 wizard.nsh 的色块 STATIC 画，整张 620x310 的底图不再出：
// 那张图除了 64dp 的 logo 全是纯色矩形，按档出五张、200% 下每张 2.3MB，装包时还要全解到临时目录。
const LOGO = { base: 'wizard-logo', size: 64 }
const BTN_PRIMARY = { base: 'wizard-btn-primary', w: 150, h: 40, radius: 6 }
const BTN_CLOSE = { base: 'wizard-btn-close', w: 32, h: 32, ink: 2, pad: 9 }
const BTN_MIN = { base: 'wizard-btn-min', w: 32, h: 32, ink: 2, pad: 9 }
// 安装模式那两枚单选圆点。原生的 BS_AUTORADIOBUTTON 落在白卡上会带一块 COLOR_BTNFACE 灰底：
// 那是对话框过程替 WM_CTLCOLORBTN 回的色，MSDN 只说 owner-draw 按钮收这条消息，父窗口改画刷与
// SetCtlColors 都压不住，所以只能换成贴图静态。size 与 wizard.nsh 的 WIZ_RADIO_DOT 同源。
const RADIO = { base: 'wizard-radio', size: 14 }
const BLUE = [25, 137, 250]          // Vant 默认主色，与应用内 --van-primary-color 同源
// 贴图静态没有系统的 hover/按下态，三态只能各出一张图：主按钮提亮/压暗一档，
// 图标按钮铺一层浅底圆替代系统高亮。三张与 wizard.nsh 的 WIZ_BG_PRIMARY* 同色。
const BLUE_HOVER = [61, 157, 251]
const BLUE_DOWN = [15, 111, 212]
const ICON_HOVER_BG = [219, 230, 245]
const ICON_DOWN_BG = [203, 217, 237]
const BAND_BG = [234, 244, 254]
const FOOTER_BG = [247, 248, 250]
const GLYPH = [102, 102, 102]

// 皮肤素材按 DPI 档位各出一张：NSIS 的 Static 收到 SS_REALSIZECONTROL 只会把位图整窗拉伸，
// 只出 1x 那张的话 200% 屏上 cover 被拉成两倍、圆角和 logo 边缘全是糊的。字体那半的糊归 exe 的
// manifest 管（build/installer.nsi 的 ManifestDPIAware），贴图这半只能靠按档出图 + 1:1 摆放。
// 档位表与 build/wizard.nsh 的 WizLayout 是一体两面：那边把窗口实际 DPI 夹到最近的档，
// 出图尺寸与控件尺寸都用「设计像素 × 档 ÷ 100 向下取整」，两边算出来的像素数才能逐张相等。
// 取整方向必须是截断而不是四舍五入——NSIS 的 IntOp 除法就是截断的。
const SKIN_STEPS = [100, 125, 150, 175, 200]
const px = (design, step) => Math.floor(design * step / 100)

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG')
  let pos = 8
  let idat = []
  let ihdr = null
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const body = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      ihdr = { w: body.readUInt32BE(0), h: body.readUInt32BE(4), bd: body[8], ct: body[9], inter: body[12] }
    } else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (ihdr.bd !== 8 || ihdr.inter !== 0 || (ihdr.ct !== 6 && ihdr.ct !== 2)) {
    throw new Error(`只支持 8bit 非隔行的 RGB/RGBA，实际 bd=${ihdr?.bd} ct=${ihdr?.ct} inter=${ihdr?.inter}`)
  }
  const { w, h, ct } = ihdr
  const bpp = ct === 6 ? 4 : 3
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const out = Buffer.alloc(w * h * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      const v = line[x]
      if (filter === 1) line[x] = (v + a) & 0xff
      else if (filter === 2) line[x] = (v + b) & 0xff
      else if (filter === 3) line[x] = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        line[x] = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff
      } else if (filter !== 0) throw new Error(`未知滤波 ${filter}`)
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      out[o] = line[x * bpp]
      out[o + 1] = line[x * bpp + 1]
      out[o + 2] = line[x * bpp + 2]
      out[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255
    }
    prev = line
  }
  return { w, h, rgba: out }
}

// 面积平均（含小数覆盖权重）：256→24 这种整数倍以外的比例也不能靠采样单点，否则图标会毛
function scaleArea(src, sw, sh, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4)
  for (let y = 0; y < dh; y++) {
    const y0 = (y * sh) / dh, y1 = ((y + 1) * sh) / dh
    for (let x = 0; x < dw; x++) {
      const x0 = (x * sw) / dw, x1 = ((x + 1) * sw) / dw
      let r = 0, g = 0, b = 0, a = 0, cover = 0
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0)
        if (wy <= 0) continue
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0)
          if (wx <= 0) continue
          const wgt = wx * wy
          const o = (sy * sw + sx) * 4
          const al = src[o + 3] / 255
          // 按透明度加权平均颜色，边缘才不会把透明像素的黑边带进来
          r += src[o] * al * wgt; g += src[o + 1] * al * wgt; b += src[o + 2] * al * wgt
          a += src[o + 3] * wgt
          cover += wgt
        }
      }
      const o = (y * dw + x) * 4
      const alpha = a / cover
      // r/g/b 累加时乘的是 alpha/255，而权重和 a 用的是 0~255 的 alpha，除回来要补乘 255，
      // 漏掉它整张图会等比压暗到接近纯黑（形状仍对，所以只看尺寸自检抓不到）
      out[o] = a > 0 ? Math.round(255 * r / a) : 0
      out[o + 1] = a > 0 ? Math.round(255 * g / a) : 0
      out[o + 2] = a > 0 ? Math.round(255 * b / a) : 0
      out[o + 3] = Math.round(alpha)
    }
  }
  return out
}

function canvas(w, h) {
  const rgb = Buffer.alloc(w * h * 3)
  rgb.fill(0)
  return { w, h, rgb }
}

function fillWhite(cv) {
  for (let i = 0; i < cv.w * cv.h; i++) {
    cv.rgb[i * 3] = WHITE[0]; cv.rgb[i * 3 + 1] = WHITE[1]; cv.rgb[i * 3 + 2] = WHITE[2]
  }
}

function blit(cv, sprite, sw, sh, ox, oy) {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const dx = ox + x, dy = oy + y
      if (dx < 0 || dy < 0 || dx >= cv.w || dy >= cv.h) continue
      const a = sprite[(y * sw + x) * 4 + 3] / 255
      if (a === 0) continue
      const so = (y * sw + x) * 4, dobj = (dy * cv.w + dx) * 3
      for (let c = 0; c < 3; c++) {
        cv.rgb[dobj + c] = Math.round(sprite[so + c] * a + cv.rgb[dobj + c] * (1 - a))
      }
    }
  }
}

function hairline(cv, edge, thickness = 1) {
  const [r, g, b] = HAIRLINE
  for (let t = 0; t < thickness; t++) {
    if (edge === 'bottom') {
      const row = cv.h - 1 - t
      for (let x = 0; x < cv.w; x++) { const o = (row * cv.w + x) * 3; cv.rgb[o] = r; cv.rgb[o + 1] = g; cv.rgb[o + 2] = b }
    } else {
      const col = cv.w - 1 - t
      for (let y = 0; y < cv.h; y++) { const o = (y * cv.w + col) * 3; cv.rgb[o] = r; cv.rgb[o + 1] = g; cv.rgb[o + 2] = b }
    }
  }
}

function writeBmp(file, cv) {
  const rowBytes = Math.ceil(cv.w * 3 / 4) * 4
  const pixels = rowBytes * cv.h
  const buf = Buffer.alloc(54 + pixels)
  buf.write('BM', 0, 'ascii')
  buf.writeUInt32LE(buf.length, 2)
  buf.writeUInt32LE(54, 10)
  buf.writeUInt32LE(40, 14)
  buf.writeInt32LE(cv.w, 18)
  buf.writeInt32LE(cv.h, 22)   // 正数 = 自下而上的常规序
  buf.writeUInt16LE(1, 26)
  buf.writeUInt16LE(24, 28)
  buf.writeUInt32LE(0, 30)      // biCompression = BI_RGB；写成别的值 LoadImage 直接返回 NULL
  buf.writeUInt32LE(pixels, 34)
  buf.writeInt32LE(2835, 38)    // 72 dpi = 2835 像素/米
  buf.writeInt32LE(2835, 42)
  for (let y = 0; y < cv.h; y++) {
    const src = (y * cv.w) * 3
    const dst = 54 + (cv.h - 1 - y) * rowBytes
    for (let x = 0; x < cv.w; x++) {
      buf[dst + x * 3] = cv.rgb[src + x * 3 + 2]
      buf[dst + x * 3 + 1] = cv.rgb[src + x * 3 + 1]
      buf[dst + x * 3 + 2] = cv.rgb[src + x * 3]
    }
  }
  fs.writeFileSync(file, buf)
  return buf.length
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, body) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), body])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

// 只为自查用：把画布写成 PNG，好让工具直接看像素
function writePng(file, cv) {
  const stride = cv.w * 3
  const raw = Buffer.alloc((stride + 1) * cv.h)
  for (let y = 0; y < cv.h; y++) {
    raw[y * (stride + 1)] = 0
    cv.rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(cv.w, 0); ihdr.writeUInt32BE(cv.h, 4)
  ihdr[8] = 8; ihdr[9] = 2
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]))
}

// 预览放大：150×57 这种原尺寸直接在查看器里糊成一团，放大 4 倍才看得出边缘与留白
function upscale(cv, k) {
  const out = canvas(cv.w * k, cv.h * k)
  for (let y = 0; y < out.h; y++) {
    for (let x = 0; x < out.w; x++) {
      const so = ((Math.floor(y / k) * cv.w) + Math.floor(x / k)) * 3
      const dobj = (y * out.w + x) * 3
      out.rgb[dobj] = cv.rgb[so]; out.rgb[dobj + 1] = cv.rgb[so + 1]; out.rgb[dobj + 2] = cv.rgb[so + 2]
    }
  }
  return out
}

// 两处内容级自检，不是尺寸自检：
// 1) 缩放前后按 alpha 加权的平均色必须一致，否则整张图会被等比压暗/偏色（形状照样对）
// 2) 写出去的 BMP 读回来要和画布逐像素相等，否则 R-G-B 顺序或行序错了没人发现
function alphaMean(px, n) {
  let r = 0, g = 0, b = 0, a = 0
  for (let i = 0; i < n; i++) {
    const al = px[i * 4 + 3]
    a += al
    r += px[i * 4] * al; g += px[i * 4 + 1] * al; b += px[i * 4 + 2] * al
  }
  return a > 0 ? [r / a, g / a, b / a] : [0, 0, 0]
}

function readBmpRgb(file) {
  const buf = fs.readFileSync(file)
  const w = buf.readInt32LE(18), h = buf.readInt32LE(22)
  const rowBytes = Math.ceil(w * 3 / 4) * 4
  const off = buf.readUInt32LE(10)
  const rgb = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = off + (h - 1 - y) * rowBytes + x * 3
      const d = (y * w + x) * 3
      rgb[d] = buf[s + 2]; rgb[d + 1] = buf[s + 1]; rgb[d + 2] = buf[s]
    }
  }
  return { w, h, rgb }
}

// 半开区间填色块，[x0,y0) 到 [x1,y1)
function fill(cv, x0, y0, x1, y1, [r, g, b]) {
  for (let y = Math.max(0, y0); y < Math.min(cv.h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(cv.w, x1); x++) {
      const o = (y * cv.w + x) * 3
      cv.rgb[o] = r; cv.rgb[o + 1] = g; cv.rgb[o + 2] = b
    }
  }
}

// 4x 超采样画圆角矩形：NSIS 的 BS_BITMAP 不缩放贴图，圆角只能预先烘进位图。
// 四角填 bg 而不是留白——贴图是压在底图的哪个色块上，四角就得跟那个色块一致，否则露出一圈白边。
function rounded(w, h, radius, [r, g, b], bg) {
  const k = 4, big = canvas(w * k, h * k)
  for (let i = 0; i < big.w * big.h; i++) {
    big.rgb[i * 3] = bg[0]; big.rgb[i * 3 + 1] = bg[1]; big.rgb[i * 3 + 2] = bg[2]
  }
  for (let y = 0; y < big.h; y++) {
    for (let x = 0; x < big.w; x++) {
      const rr = radius * k
      const inside = x >= rr && x <= big.w - rr ? true
        : y >= rr && y <= big.h - rr ? true
        : ((x < rr ? rr - x : x - (big.w - rr)) ** 2 + (y < rr ? rr - y : y - (big.h - rr)) ** 2) <= rr * rr
      if (!inside) continue
      const o = (y * big.w + x) * 3
      big.rgb[o] = r; big.rgb[o + 1] = g; big.rgb[o + 2] = b
    }
  }
  // 4x→1x 只能自己盒式降采样：upscale() 是整数倍放大，喂分数会得到非整数边长
  const out = canvas(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sr = 0, sg = 0, sb = 0
      for (let sy = 0; sy < k; sy++) {
        for (let sx = 0; sx < k; sx++) {
          const o = ((y * k + sy) * big.w + x * k + sx) * 3
          sr += big.rgb[o]; sg += big.rgb[o + 1]; sb += big.rgb[o + 2]
        }
      }
      const d = (y * w + x) * 3
      out.rgb[d] = Math.round(sr / (k * k)); out.rgb[d + 1] = Math.round(sg / (k * k)); out.rgb[d + 2] = Math.round(sb / (k * k))
    }
  }
  return out
}

// 关闭用的叉。控件是 32x32 的点击区，但墨迹只画在中间那块（四周收 pad）：画满整框时叉尖顶到窗口
// 右边缘、还被圆角削掉一角，看着就像按钮贴错了位置。
// ink 是叉臂偏离对角线的容差（等于半条线宽），按档位放大才能保证加粗的是线条而不是只有画布
function paintCross(cv, size, [r, g, b], ink, pad) {
  const n = size - pad * 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - pad, dy = y - pad
      const on = dx >= 0 && dy >= 0 && dx < n && dy < n
        && (Math.abs(dx - dy) < ink || Math.abs(dx - (n - 1 - dy)) < ink)
      if (!on) continue
      const o = (y * size + x) * 3
      cv.rgb[o] = r; cv.rgb[o + 1] = g; cv.rgb[o + 2] = b
    }
  }
}

function cross(size, inkColor, bg, ink = 2, pad = 0) {
  const cv = canvas(size, size)
  fill(cv, 0, 0, size, size, bg)
  paintCross(cv, size, inkColor, ink, pad)
  return cv
}

// 最小化那根横杠。与关闭叉共用 pad/ink：叉臂的垂直厚度约 1.4×ink，横杠取同一厚度，两枚按钮并排
// 才像一对。原先这里是字形 "─"（U+2500）压出来的，雅黑 Bold 里 U+2500 仍是细线、还带 ClearType
// 的彩色边，和粗叉摆在一起就是真机截图里那副「一细线一粗叉」的样子（2026-11 真机截图）。
function paintBar(cv, size, [r, g, b], ink, pad) {
  const n = size - pad * 2
  const thickness = Math.max(1, Math.round(ink * 1.4))
  const y0 = pad + Math.floor((n - thickness) / 2)
  fill(cv, pad, y0, pad + n, y0 + thickness, [r, g, b])
}

function bar(size, inkColor, bg, ink = 2, pad = 0) {
  const cv = canvas(size, size)
  fill(cv, 0, 0, size, size, bg)
  paintBar(cv, size, inkColor, ink, pad)
  return cv
}

// 图标按钮的三种状态：常态只有字形（底就是品牌带色），hover/按下先铺一层浅底圆再叠同一支字形。
// 圆交给 4x 超采样的 rounded 画——32px 上直接硬画整圆，边缘的阶梯比字形本身还显眼。
function iconState(kind, size, inkColor, bg, ink, pad, disc) {
  if (!disc) return kind === 'cross' ? cross(size, inkColor, bg, ink, pad) : bar(size, inkColor, bg, ink, pad)
  const cv = rounded(size, size, Math.round(size / 2), disc, bg)
  if (kind === 'cross') paintCross(cv, size, inkColor, ink, pad)
  else paintBar(cv, size, inkColor, ink, pad)
  return cv
}

// 单选圆点：未选是一圈灰环，选中是蓝环加实心蓝点，环与点之间留白（系统主题 radio 就是这个观感）。
// 底色必须是白：它压在白色卡片上，底图上的四角与环外都得是 WIZ_BG_WHITE 那个白，否则会露出一圈方框。
// 逐子像素按到圆心的距离判断落色，不用 blit 贴小圆——半像素的白角会把环擦掉一块。
function radio(size, [r, g, b], on) {
  const k = 4
  const out = canvas(size, size)
  const c = size / 2
  const ro = size / 2 - 0.5                    // 环外缘，留半像素给抗锯齿
  const ri = ro - Math.max(1, size / 12)       // 环内缘：环厚约 1.2 设计像素
  const rd = ri * 0.5                          // 选中时的实心点半径
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0, sg = 0, sb = 0
      for (let sy = 0; sy < k; sy++) {
        for (let sx = 0; sx < k; sx++) {
          const dx = x + (sx + 0.5) / k - c
          const dy = y + (sy + 0.5) / k - c
          const d = Math.sqrt(dx * dx + dy * dy)
          const ink = d <= ro && (d > ri || (on && d <= rd))
          sr += ink ? r : WHITE[0]; sg += ink ? g : WHITE[1]; sb += ink ? b : WHITE[2]
        }
      }
      const o = (y * size + x) * 3
      out.rgb[o] = Math.round(sr / (k * k))
      out.rgb[o + 1] = Math.round(sg / (k * k))
      out.rgb[o + 2] = Math.round(sb / (k * k))
    }
  }
  return out
}

// 整窗底图：白底 + 品牌带 + 带底一条发丝线 + 页脚色块 + logo，每条尺寸各自按档换算后再取整。
// 取整后带底发丝线与页脚之间的白底高度会比设计稿差一两个像素，看不出来，也不影响控件——
// 控件的位置全部由 wizard.nsh 用同一套换算算出来。
// logo 一枚顶替原来的整窗底图：底色直接用品牌带色，因为它就贴在 WIZ_BG_BAND 那块色块上，
// 四角若留白会露出一圈白框。其余部分（色带、页脚、发丝线、白底）由 wizard.nsh 的 STATIC 画。
function drawLogo(icon, step) {
  const s = px(LOGO.size, step)
  const cv = canvas(s, s)
  fill(cv, 0, 0, s, s, BAND_BG)
  blit(cv, scaleArea(icon.rgba, icon.w, icon.h, s, s), s, s, 0, 0)
  return cv
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.mkdirSync(PREVIEW_DIR, { recursive: true })
  const icon = decodePng(fs.readFileSync(path.join(ROOT, 'icons', 'icon.png')))
  let checked = 0, failed = 0
  // 逐张明细先攒着：默认只在失败时打印，--verbose 才全部展开
  const report = []
  const addReport = (ok, lines) => report.push({ ok, lines })
  for (const spec of [HEADER, SIDEBAR]) {
    // 设计值 × MUI_SCALE 出图：logo 与留白同比例放大，1 逻辑像素的发丝线加粗到 MUI_SCALE 像素。
    const w = spec.w * MUI_SCALE, h = spec.h * MUI_SCALE, logo = spec.logo * MUI_SCALE
    const sprite = scaleArea(icon.rgba, icon.w, icon.h, logo, logo)
    const cv = canvas(w, h)
    fillWhite(cv)
    const ox = spec.logoX != null ? spec.logoX * MUI_SCALE : Math.round((w - logo) / 2)
    const oy = spec.logoY != null ? spec.logoY * MUI_SCALE : Math.round((h - logo) / 2)
    blit(cv, sprite, logo, logo, ox, oy)
    hairline(cv, spec.hairline, spec.line * MUI_SCALE)
    const bytes = writeBmp(path.join(OUT_DIR, spec.file), cv)
    writePng(path.join(PREVIEW_DIR, spec.file.replace('.bmp', '-preview.png')), cv)
    writePng(path.join(PREVIEW_DIR, spec.file.replace('.bmp', '-preview@4x.png')), upscale(cv, 2))

    // 自检 1：缩放前后的 alpha 加权平均色
    const srcMean = alphaMean(icon.rgba, icon.w * icon.h)
    const spriteMean = alphaMean(sprite, logo * logo)
    const dMean = Math.max(...srcMean.map((v, i) => Math.abs(v - spriteMean[i])))
    // 自检 2：BMP 读回来逐像素比对画布
    const rt = readBmpRgb(path.join(OUT_DIR, spec.file))
    let diff = 0
    for (let i = 0; i < cv.rgb.length; i++) if (cv.rgb[i] !== rt.rgb[i]) diff++
    const ok = rt.w === w && rt.h === h && diff === 0 && dMean <= 2
    addReport(ok, [
      `${ok ? 'OK  ' : 'FAIL'} ${spec.file} ${w}x${h} ${MUI_SCALE}x 24bit ${(bytes / 1024).toFixed(1)}KB `
        + `logo ${logo}px @(${ox},${oy}) ${spec.hairline} 发丝线 ${spec.line * MUI_SCALE}px #${HAIRLINE.map(v => v.toString(16).padStart(2, '0')).join('')}`,
      `       平均色 原图 ${srcMean.map(v => v.toFixed(1)).join('/')} → 素材 ${spriteMean.map(v => v.toFixed(1)).join('/')}（差 ${dMean.toFixed(2)}）`
        + `；BMP 回读 ${rt.w}x${rt.h} 逐像素不符=${diff}`
    ])
    checked++
    if (!ok) failed++
  }
  // 单窗口皮肤，每个 DPI 档一组：logo、主按钮、关闭叉、最小化横杠、单选圆点。底图上的文字一律由控件画、不烘进位图——这样换文案不用重画图，
  // 而档位之间也不用各画一套字；「立即体验」那枚借来的原生按钮同理，它的字是另开一枚裸建 STATIC 压上去的。
  // 每档独立取整，方向是截断：125% 那档的主按钮是 150×125÷100=187.5 → 187 像素宽，四舍五入成 188 就会
  // 和 wizard.nsh 用 IntOp 算出来的控件宽度差一像素，贴图又被拉伸。
  // 三枚按钮各出三态（常态 / hover / 按下）：脚本侧没有系统反馈可用，只能靠换图，见 wizard.nsh 的 WizHoverTick。
  const iconSpec = (spec, kind, step, disc) => iconState(
    kind, px(spec.w, step), GLYPH, BAND_BG, px(spec.ink, step), px(spec.pad, step), disc)
  const primarySpec = (step, color) => rounded(
    px(BTN_PRIMARY.w, step), px(BTN_PRIMARY.h, step), px(BTN_PRIMARY.radius, step), color, FOOTER_BG)
  const skinSpecs = [
    [LOGO.base, LOGO.size, LOGO.size, (step) => drawLogo(icon, step)],
    [BTN_PRIMARY.base, BTN_PRIMARY.w, BTN_PRIMARY.h, (step) => primarySpec(step, BLUE)],
    [`${BTN_PRIMARY.base}-hover`, BTN_PRIMARY.w, BTN_PRIMARY.h, (step) => primarySpec(step, BLUE_HOVER)],
    [`${BTN_PRIMARY.base}-down`, BTN_PRIMARY.w, BTN_PRIMARY.h, (step) => primarySpec(step, BLUE_DOWN)],
    [BTN_CLOSE.base, BTN_CLOSE.w, BTN_CLOSE.h, (step) => iconSpec(BTN_CLOSE, 'cross', step, null)],
    [`${BTN_CLOSE.base}-hover`, BTN_CLOSE.w, BTN_CLOSE.h, (step) => iconSpec(BTN_CLOSE, 'cross', step, ICON_HOVER_BG)],
    [`${BTN_CLOSE.base}-down`, BTN_CLOSE.w, BTN_CLOSE.h, (step) => iconSpec(BTN_CLOSE, 'cross', step, ICON_DOWN_BG)],
    [BTN_MIN.base, BTN_MIN.w, BTN_MIN.h, (step) => iconSpec(BTN_MIN, 'bar', step, null)],
    [`${BTN_MIN.base}-hover`, BTN_MIN.w, BTN_MIN.h, (step) => iconSpec(BTN_MIN, 'bar', step, ICON_HOVER_BG)],
    [`${BTN_MIN.base}-down`, BTN_MIN.w, BTN_MIN.h, (step) => iconSpec(BTN_MIN, 'bar', step, ICON_DOWN_BG)],
    [`${RADIO.base}-off`, RADIO.size, RADIO.size, (step) => radio(px(RADIO.size, step), GLYPH, false)],
    [`${RADIO.base}-on`, RADIO.size, RADIO.size, (step) => radio(px(RADIO.size, step), BLUE, true)],
  ]
  for (const step of SKIN_STEPS) {
    for (const [base, designW, designH, draw] of skinSpecs) {
      const file = `${base}-${step}.bmp`
      const cv = draw(step)
      const bytes = writeBmp(path.join(OUT_DIR, file), cv)
      writePng(path.join(PREVIEW_DIR, file.replace('.bmp', '-preview.png')), cv)
      const rt = readBmpRgb(path.join(OUT_DIR, file))
      let diff = 0
      for (let i = 0; i < cv.rgb.length; i++) if (cv.rgb[i] !== rt.rgb[i]) diff++
      // 回读尺寸必须等于 floor(设计像素 × 档 ÷ 100)，否则 wizard.nsh 按同一条公式开的控件会把它拉伸
      const ok = rt.w === px(designW, step) && rt.h === px(designH, step) && diff === 0
      addReport(ok, [`${ok ? 'OK  ' : 'FAIL'} ${file} ${cv.w}x${cv.h} 24bit ${(bytes / 1024).toFixed(1)}KB BMP 回读逐像素不符=${diff}`])
      checked++
      if (!ok) failed++
    }
  }
  // 汇总只报各组基础几何，三态各自一张属于实现细节，不必逐个念出来
  const geo = [
    [LOGO.base, LOGO.size, LOGO.size],
    [BTN_PRIMARY.base, BTN_PRIMARY.w, BTN_PRIMARY.h],
    [BTN_CLOSE.base, BTN_CLOSE.w, BTN_CLOSE.h],
    [BTN_MIN.base, BTN_MIN.w, BTN_MIN.h],
    [RADIO.base, RADIO.size, RADIO.size],
  ]
    .map(([base, dw, dh]) => `${base.replace('wizard-', '')} ${px(dw, SKIN_STEPS[0])}x${px(dh, SKIN_STEPS[0])}→${px(dw, SKIN_STEPS[SKIN_STEPS.length - 1])}x${px(dh, SKIN_STEPS[SKIN_STEPS.length - 1])}`)
    .join('、')
  const mui = `${HEADER.file.replace('wizard-', '').replace('.bmp', '')} ${HEADER.w * MUI_SCALE}x${HEADER.h * MUI_SCALE}、`
    + `${SIDEBAR.file.replace('wizard-', '').replace('.bmp', '')} ${SIDEBAR.w * MUI_SCALE}x${SIDEBAR.h * MUI_SCALE}（2x）`
  const bad = report.filter((r) => !r.ok)
  if (VERBOSE) {
    for (const r of report) for (const line of r.lines) console.log(line)
    console.log(`预览 PNG → ${path.relative(ROOT, PREVIEW_DIR)}`)
  } else if (bad.length > 0) {
    // 只展开不合格的那几张，别的照旧走一行汇总
    for (const r of bad) for (const line of r.lines) console.log(line)
  }
  if (bad.length > 0) {
    console.log(`[installer art] ${failed}/${checked} 张不合格（明细见上；--verbose 看全部 ${checked} 张）`)
    process.exitCode = 1
    return
  }
  console.log(`[installer art] ${checked} 张已生成 → build/：MUI ${mui} + 皮肤 ${skinSpecs.length * SKIN_STEPS.length} 张 ${SKIN_STEPS.join('/')} 五档，按钮各出常态/hover/按下三态、单选圆点出未选/选中两态、logo 单张（${geo}）`)
  console.log('[installer art] 自检通过：BMP 回读逐像素一致、logo 缩放平均色差 ≤2；逐张明细用 --verbose')
}

if (require.main === module) main()

// 探针（tools/installer-lab）要画同一套色板、同一份 BMP 写出，不复制一份实现
module.exports = { decodePng, scaleArea, canvas, fillWhite, fill, blit, hairline, rounded, cross, writeBmp, writePng, readBmpRgb, upscale, alphaMean, WHITE, HAIRLINE }
