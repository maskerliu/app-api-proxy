'use strict'
// macOS 图标生成器：icon.png 是满幅方形素材，直接当 Dock 图标会比别的 app 大一圈。
// 这里按 Apple 图标网格（1024 画布、主体 824、圆角 185，四周留 ~10% 透明边距）重排，
// 产出 icons/icon-mac.png（dev 下 app.dock.setIcon 用）与 icons/icon.icns（打包 bundle 用）。
// 换图标时重跑 `node tools/gen-mac-icon.cjs`，不手工维护这两张派生图。
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { execFileSync } = require('child_process')
const { decodePng, scaleArea } = require('./gen-installer-art.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'icons', 'icon.png')
const OUT_PNG = path.join(ROOT, 'icons', 'icon-mac.png')
const OUT_ICNS = path.join(ROOT, 'icons', 'icon.icns')

// Apple HIG 图标网格：画布 1024 时主体 824x824、圆角半径 185，按比例换算到任意档
const MASTER = 1024
const CONTENT_RATIO = 824 / 1024
const RADIUS_RATIO = 185 / 824

const ICONSET = [
  ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024]
]

// 圆角矩形覆盖率（1=全盖、0=不盖），标准 max-q SDF，按 1px smoothstep 过渡抗锯齿
function roundRectCoverage(x, y, size, radius) {
  const half = size / 2, r = radius
  const px = Math.abs(x + 0.5 - half) - (half - r)
  const py = Math.abs(y + 0.5 - half) - (half - r)
  const dist = Math.hypot(Math.max(px, 0), Math.max(py, 0)) + Math.min(Math.max(px, py), 0) - r
  if (dist <= -0.5) return 1
  if (dist >= 0.5) return 0
  const t = dist + 0.5
  return t * t * (3 - 2 * t)
}

function buildMaster(rgba, sw, sh) {
  const size = MASTER
  const content = Math.round(size * CONTENT_RATIO)
  const offset = Math.floor((size - content) / 2)
  const radius = content * RADIUS_RATIO
  // 源图先放大到主体尺寸，再按覆盖率切圆角；alpha 与覆盖率相乘
  const scaled = scaleArea(rgba, sw, sh, content, content)
  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const oo = (y * size + x) * 4
      const sy = y - offset, sx = x - offset
      if (sx < 0 || sy < 0 || sx >= content || sy >= content) continue
      const so = (sy * content + sx) * 4
      const cov = roundRectCoverage(sx, sy, content, radius)
      if (cov === 0) continue
      out[oo] = scaled[so]; out[oo + 1] = scaled[so + 1]; out[oo + 2] = scaled[so + 2]
      out[oo + 3] = Math.round(scaled[so + 3] * cov)
    }
  }
  return { w: size, h: size, rgba: out }
}

// RGBA 的最小 PNG 写出（filter 0 + deflate），gen-installer-art 的 writePng 只出 RGB，撑不住透明边距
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
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, crc])
}
function writeRgbaPng(file, { w, h, rgba }) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 6
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]))
}

function main() {
  const src = decodePng(fs.readFileSync(SRC))
  const master = buildMaster(src.rgba, src.w, src.h)
  writeRgbaPng(OUT_PNG, master)
  console.log(`[mac-icon] ${path.relative(ROOT, OUT_PNG)} ${master.w}x${master.h}（主体 ${Math.round(master.w * CONTENT_RATIO)}，留白 ${Math.round((1 - CONTENT_RATIO) * 50)}%）`)

  // iconutil 只认以 .iconset 结尾的目录名，mkdtemp 会追加随机后缀，所以随机名做父目录
  const tmpRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'appicon-'))
  const iconset = path.join(tmpRoot, 'AppApiProxy.iconset')
  fs.mkdirSync(iconset)
  try {
    for (const [name, size] of ICONSET) {
      const rgba = size === master.w ? master.rgba : scaleArea(master.rgba, master.w, master.h, size, size)
      writeRgbaPng(path.join(iconset, name), { w: size, h: size, rgba })
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', OUT_ICNS], { stdio: 'inherit' })
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
  const frames = execFileSync('sh', ['-c', `strings '${OUT_ICNS}' | grep -cE '^(ic|il|is|io)[0-9]{2}$' || true`]).toString().trim()
  console.log(`[mac-icon] ${path.relative(ROOT, OUT_ICNS)} 打包完成（${frames} 帧）`)
}

main()
