import { BrowserWindow } from "electron"
import { Request } from "express"
import { File } from "formidable"
import { readFileSync, rmSync } from "fs"
import JSONBig from 'json-bigint'
import { NetworkInterfaceInfo, networkInterfaces } from 'os'
import { BizContext, LocalIP, UserDevice, UserNetwork } from '@shared/base.models'
import { pickHeader } from '@shared/http-header'
import { APP_NAME } from "../constants"

const ipRegex = /(192|169)\.(172|168|254)\.(99|59|164)\.[1-9]\d{0,2}/
// 虚拟网卡的名字里常带 eth（vEthernet、veth），会被下面的名称白名单一并收进来，可设备连不上它们；
// 口径与发布脚本的排除表保持一致。
const VIRTUAL_IFACE = /veth|hyper-v|vmware|virtualbox|wsl|docker|tailscale|zerotier|virtual/i

export namespace BizNetwork {
  export const Method_Get = 'get'
  export const Method_Post = 'post'
  export const Method_Patch = 'patch'
  export const BIZ_HEADER_TOKEN = 'x-token'
  export const BIZ_HEADER_UA = 'x-ua'
  export const BIZ_HEADER_DEVICE = 'x-did'
  export const BIZ_HEADER_NETWORK = 'x-network'

  export const MIME_MULTIPART = 'multipart/form-data'
  export const MIME_JSON = 'application/json'
  export const MIME_TEXT = 'text/plain'
  export const MIME_IMAGE = 'image/jpeg'
  export const MIME_FORM = 'application/x-www-form-urlencoded'
}

export function collectLocalIPs(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): LocalIP[] {
  const ips: LocalIP[] = []
  for (const devName in interfaces) {
    const iface = interfaces[devName]
    if (iface == null) continue
    for (const alias of iface) {
      if (alias.family === "IPv4" && alias.address !== "127.0.0.1" &&
        !ipRegex.test(alias.address) &&
        (devName.toLowerCase().indexOf('wlan') !== -1 ||
          devName.toLowerCase().indexOf('eth') !== -1 ||
          devName.toLowerCase().indexOf('en') !== -1 ||
          devName.indexOf('以太网') !== -1)) {
        ips.push({
          name: devName,
          netmask: alias.netmask,
          family: alias.family,
          mac: alias.mac,
          internal: alias.internal,
          cidr: alias.cidr,
          address: alias.address,
        })
      }
    }
  }
  // 只装了虚拟网卡的机器过滤后会拿到空列表，设备反而一个地址都看不见，此时退回未过滤的结果
  const physical = ips.filter(it => !VIRTUAL_IFACE.test(it.name))
  return physical.length > 0 ? physical : ips
}

export function getLocalIPs(): LocalIP[] {
  return collectLocalIPs(networkInterfaces())
}

/** 已选地址仍在当前网卡列表里就沿用，否则回到第一块可用网卡 */
export function resolveServerIp(currentIp: string | undefined, ips: LocalIP[]): string {
  if (currentIp != null && ips.some(it => it.address === currentIp)) return currentIp
  return ips[0]?.address ?? '127.0.0.1'
}

/** 网卡列表的指纹：只跟「哪块网卡、哪个地址」有关，枚举顺序变化不算变化 */
export function localIPsSignature(ips: LocalIP[]): string {
  return ips.map(it => `${it.name}|${it.address}`).sort().join(',')
}
export function parseContext(req: Request): BizContext {

  const network = pickHeader(req.headers, BizNetwork.BIZ_HEADER_NETWORK)
  let netType = UserNetwork.UNKNOWN
  switch (network?.toLowerCase()) {
    case '2g':
      netType = UserNetwork.G2
      break
    case '3g':
      netType = UserNetwork.G3
      break
    case '4g':
      netType = UserNetwork.G4
      break
    case '5g':
      netType = UserNetwork.G5
      break
    case 'wifi':
      netType = UserNetwork.WIFI
      break
    case 'ethernet':
      netType = UserNetwork.Ethernet
      break
    default:
      netType = UserNetwork.UNKNOWN
  }

  let scheme = '', appId = '', appVersion = '', channel = ''
  let deviceInfo: UserDevice = { os: '', version: '', brand: '', model: '' }
  const ua = pickHeader(req.headers, BizNetwork.BIZ_HEADER_UA)
  if (ua != null) {
    const regArr = ua.match(/[0-9A-Za-z\/\.\s:-]+/g) ?? []
    scheme = regArr[0] ?? ''
    const [os = '', version = ''] = (regArr[1] ?? '').trim().split(' ')
    const [brand = '', model = ''] = (regArr[3] ?? '').trim().split(':')
    const [parsedAppId = '', parsedAppVersion = ''] = (regArr[2] ?? '').trim().split(' ')
    appId = parsedAppId
    appVersion = parsedAppVersion
    channel = regArr[4] ?? ''
    deviceInfo = { os, version, brand, model }
  } else {
    const regArr = pickHeader(req.headers, 'user-agent')?.match(/[\(]*[0-9A-Za-z;,_.\s\/]+[\)]*/g) ?? []
    scheme = regArr[0]?.trim() ?? ''
    const os = (regArr[1] ?? '').trim().replace(/^\(|\)$/g, '').split(';')[0].trim()
    const [brand = ''] = (regArr[4] ?? '').trim().split(' ')
    deviceInfo = { os, version: '', brand, model: '' }
  }

  let context: BizContext = {
    scheme,
    token: pickHeader(req.headers, BizNetwork.BIZ_HEADER_TOKEN) ?? undefined,
    did: pickHeader(req.headers, BizNetwork.BIZ_HEADER_DEVICE),
    network: netType,
    deviceInfo,
    appId,
    version: appVersion,
    channel
  }
  return context
}

export function parseJsonBody(req: Request) {
  try {
    return JSONBig.parse(req.body)
  } catch (error) {
    console.log('parse json body error', error)
  }
}

/**
 * 取上传内容的 utf-8 文本，不做任何 mimetype 猜测：
 * 浏览器给的 mimetype 由操作系统 MIME 表决定，可能是 application/json、application/octet-stream 或空串，
 * 按类型分派会把「格式不对」变成「内部错误」。
 * 空串时 formidable 根本不把它当文件（见 Formidable.js 的 `if (!part.mimetype)`），
 * 内容会以字符串留在 fields 里，所以这里两种形状都要接住。
 * 文件是不是规则包由服务端按包内 format 字段判断。
 */
export function fetchFormFileText(part?: File | File[] | string | string[]): string | undefined {
  const item = Array.isArray(part) ? part[0] : part
  if (typeof item === 'string') return item
  if (item?.filepath == null) return undefined
  return readFileSync(item.filepath, 'utf-8')
}

/** formidable 解析后不会自清临时文件；50MB 级上传必须由调用方显式删除 */
export function removeUploadedFiles(files: Array<File>): void {
  for (const file of files ?? []) {
    if (file?.filepath == null) continue
    try {
      rmSync(file.filepath, { force: true })
    } catch (err) {
      console.warn(`remove upload temp file failed: ${file.filepath}`, (err as Error)?.message ?? err)
    }
  }
}

export function getAppWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows()
    .find((it, idx, _) => { return it.title == APP_NAME })
}