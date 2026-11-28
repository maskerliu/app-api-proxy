'use strict'
// 探针素材：只为回答「位图能不能按窗口缩放画出来、按钮位图能不能带真字」这两个问题，
// 规格与配色故意和 tools/gen-installer-art.cjs 保持一致，免得探针验过的东西到正式素材里又变一遍。
//   node tools/installer-lab/make-lab-art.cjs
const path = require('path')
const art = require('../gen-installer-art.cjs')

const OUT = path.join(__dirname, 'art')
const W = 620, H = 420, BAND = 170
const BLUE = [25, 137, 250]        // Vant 默认主色，与应用内 --van-primary-color 同源
const BAND_BG = [234, 244, 254]

function rect(cv, x0, y0, x1, y1, [r, g, b]) {
  for (let y = y0; y < y1 && y < cv.h; y++) {
    for (let x = x0; x < x1 && x < cv.w; x++) {
      const o = (y * cv.w + x) * 3
      cv.rgb[o] = r; cv.rgb[o + 1] = g; cv.rgb[o + 2] = b
    }
  }
}

// 圆角矩形：4x 超采样后降采样，半径边缘才不会有锯齿台阶。
// BMP 没有 alpha，圆角外面那圈必须填白（贴在哪块底色上就得先按那块底色画）
function rounded(w, h, radius, [r, g, b]) {
  const k = 4, big = art.canvas(w * k, h * k)
  art.fillWhite(big)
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
  const out = art.canvas(w, h)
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

function main() {
  require('fs').mkdirSync(OUT, { recursive: true })
  const icon = art.decodePng(require('fs').readFileSync(path.join(__dirname, '..', '..', 'icons', 'icon.png')))

  const bg = art.canvas(W, H)
  art.fillWhite(bg)
  rect(bg, 0, 0, W, BAND, BAND_BG)
  art.blit(bg, art.scaleArea(icon.rgba, icon.w, icon.h, 64, 64), 64, 64, 28, 53)
  rect(bg, 0, BAND - 1, W, BAND, art.HAIRLINE)
  rect(bg, 0, H - 64, W, H, [247, 248, 250])
  art.writeBmp(path.join(OUT, 'bg.bmp'), bg)
  art.writePng(path.join(OUT, 'bg-preview.png'), bg)

  const btn = rounded(150, 40, 6, BLUE)
  art.writeBmp(path.join(OUT, 'btn-plain.bmp'), btn)

  // 完成态的关闭只能借原生 Cancel 贴图（BS_BITMAP 不缩放，所以图多大按钮就得开多大）；
  // 底色填品牌带那一块，贴上去才看不出方框
  const close = art.canvas(32, 32)
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const on = Math.abs(x - y) < 2 || Math.abs(x - (31 - y)) < 2
      const c = on ? [0x66, 0x66, 0x66] : BAND_BG
      const o = (y * 32 + x) * 3
      close.rgb[o] = c[0]; close.rgb[o + 1] = c[1]; close.rgb[o + 2] = c[2]
    }
  }
  art.writeBmp(path.join(OUT, 'btn-close.bmp'), close)

  console.log(`bg.bmp ${W}x${H}  band=${BAND}  btn-plain.bmp 150x40 r6 #${BLUE.map(v => v.toString(16).padStart(2, '0')).join('')}  btn-close.bmp 32x32`)
}

main()
