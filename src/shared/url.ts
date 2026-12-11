// URL / 路径 / Query 取值的唯一实现。主进程与渲染进程共用，不得依赖 node 内置模块或 UI 库。
import { emptyToNull } from './http-header'

/** 占位主机名：用它判断「原串里根本没有真实主机」。 */
export const PLACEHOLDER_HOSTNAME = 'placeholder.local'

/** 相对地址解析用的占位 base。 */
export const PLACEHOLDER_BASE = `http://${PLACEHOLDER_HOSTNAME}`

const SCHEME_REG = /^[a-z][a-z\d+\-.]*:\/\//i

export type UrlTargetFailure = 'invalid' | 'unsupported'

/** 上游地址解析失败：invalid 是地址本身不可解析，unsupported 是协议不在白名单内。 */
export class UrlTargetError extends Error {
  constructor(readonly code: UrlTargetFailure, readonly detail: string) {
    super(code === 'invalid' ? `invalid target: ${detail}` : `unsupported protocol: ${detail}`)
  }
}

/** 裸 host（无协议）按 http 处理，协议白名单外一律拒绝；错误由调用方转成自己的错误码与文案。 */
export function toAbsoluteTarget(raw: string, allowedProtocols: string[]): URL {
  const value = String(raw ?? '').trim()
  const withScheme = SCHEME_REG.test(value) ? value : `http://${value}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch (err) {
    throw new UrlTargetError('invalid', value)
  }
  if (allowedProtocols.indexOf(url.protocol) < 0) throw new UrlTargetError('unsupported', url.protocol)
  return url
}

/** 宽松解析：相对串按 PLACEHOLDER_BASE 补全，空串得到根路径，解析不了返回 null。 */
export function parseLooseUrl(raw: string): URL | null {
  try {
    return new URL(String(raw ?? ''), PLACEHOLDER_BASE)
  } catch (err) {
    return null
  }
}

/** 用于比较的规范路径：decodeURI（不把 %2F 还原成分隔符）+ 折叠重复分隔符 + 补前导斜杠。 */
export function normalizePathname(pathname: string): string {
  const raw = String(pathname ?? '')
  let value: string
  try {
    value = decodeURI(raw)
  } catch (err) {
    value = raw
  }
  value = value.replace(/\/{2,}/g, '/')
  return value.startsWith('/') ? value : `/${value}`
}

/**
 * keepRoot=true 用于「路径本身」的比较键：根路径保持 '/'，空串保持空串
 * （否则 path 为空的规则会多出 '/' 这个键，把根路径请求也匹配上）。
 * keepRoot=false 用于拼接上游路径：允许返回空串。
 */
export function stripTrailingSlash(path: string, keepRoot = false): string {
  const value = String(path ?? '')
  if (keepRoot && value.length <= 1) return value
  const stripped = value.replace(/\/+$/, '')
  return keepRoot ? stripped || '/' : stripped
}

export function pathSegments(path: string): string[] {
  return String(path ?? '').split('/').filter(it => it !== '')
}

/**
 * 埋点抓包服务的路径约定。设置里的「埋点规则服务」允许填服务根、带 /et 的前缀，
 * 或已经写全的 ingest 入口；三种写法都要能派生出同一个转发入口与查看入口。
 */
const STAT_INGEST_PATH = '/api/verify/ingest'
const STAT_VERIFY_PATH = '/verify'

/** 把配置值归一到「服务根 + 可选的 /et 前缀」；空串、解析失败或协议不支持返回 null。 */
function statServerBase(raw: string): URL | null {
  let url: URL
  try {
    url = toAbsoluteTarget(raw, ['http:', 'https:'])
  } catch (err) {
    return null
  }
  url.search = ''
  url.hash = ''
  url.pathname = stripTrailingSlash(url.pathname).replace(/\/api\/verify\/ingest$/, '') || '/'
  return url
}

function statEndpoint(raw: string, suffix: string): URL | null {
  const url = statServerBase(raw)
  if (url == null) return null
  // 根路径拼 /et 时不能带出 "//"，URL 对象本身会把空 pathname 序列化回 "/"
  const path = url.pathname === '/' ? '' : url.pathname
  const prefix = path.endsWith('/et') ? path : `${path}/et`
  url.pathname = `${prefix}${suffix}`
  return url
}

/** 埋点上报的转发入口：`<服务>/et/api/verify/ingest`。 */
export function statIngestUrl(raw: string): URL | null {
  return statEndpoint(raw, STAT_INGEST_PATH)
}

/** 埋点抓包页入口：`<服务>/et/verify`。 */
export function statVerifyUrl(raw: string): URL | null {
  return statEndpoint(raw, STAT_VERIFY_PATH)
}

/**
 * 埋点请求的归类路径：设置里可以填完整 URL 或纯路径，只取 pathname 参与比较，
 * 因此代理侧收到的请求不必与配置同主机；空串或解析失败返回 null。
 */
export function statRequestPath(raw: string): string | null {
  const value = String(raw ?? '').trim()
  if (value === '') return null
  const url = parseLooseUrl(value)
  if (url == null) return null
  return stripTrailingSlash(normalizePathname(url.pathname), true)
}

/** 原始 query 片段：不 decode、丢空片段；'#' 只在出现于 '?' 之后时才截断（路径里的 # 属于路径）。 */
export function queryParts(rawUrl: string): string[] {
  const raw = String(rawUrl ?? '')
  const queryIndex = raw.indexOf('?')
  if (queryIndex < 0) return []
  const hashIndex = raw.indexOf('#', queryIndex)
  return raw.slice(queryIndex + 1, hashIndex < 0 ? undefined : hashIndex)
    .split('&')
    .filter(it => it !== '')
}

/** 表单式 query：'+' 是空格。解码失败返回已替换 '+' 的原文。 */
export function decodeQueryPart(value: string): string {
  const raw = String(value ?? '')
  // 不含 % 与 + 时解码是恒等变换：直接返回原文，省掉 replace 与 decodeURIComponent 两遍扫描
  if (raw.indexOf('%') < 0 && raw.indexOf('+') < 0) return raw
  const plus = raw.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(plus)
  } catch (err) {
    return plus
  }
}

/** 转发链路式 query：'+' 原样保留，只在解码失败时返回原文。 */
export function decodeRawToken(value: string): string {
  const raw = String(value ?? '')
  // decodeURIComponent 对不含 % 的串是恒等变换，且不会抛异常
  if (raw.indexOf('%') < 0) return raw
  try {
    return decodeURIComponent(raw)
  } catch (err) {
    return raw
  }
}

/** 取控制参数（如 __mock_uid）：按键名解码后比较，取第一次出现，空值视为缺失。 */
export function queryTokenOf(rawUrl: string, key: string): string | null {
  for (const part of queryParts(rawUrl)) {
    const eq = part.indexOf('=')
    const rawKey = eq >= 0 ? part.slice(0, eq) : part
    if (decodeRawToken(rawKey) !== key) continue
    return emptyToNull(decodeRawToken(eq >= 0 ? part.slice(eq + 1) : ''))
  }
  return null
}

const SENSITIVE_QUERY_KEY = /^(access_token|api_key|apikey|auth|authorization|client_secret|code|id_token|key|password|passwd|pwd|refresh_token|secret|sig|signature|token)$/i

/** 报告/分享用的 URL 脱敏：只替换 query 里像令牌的参数值，其余字节保持原样。 */
export function maskUrlTokens(rawUrl: string): string {
  const raw = String(rawUrl ?? '')
  const queryIndex = raw.indexOf('?')
  if (queryIndex < 0) return raw
  const hashIndex = raw.indexOf('#', queryIndex)
  const head = raw.slice(0, queryIndex + 1)
  const body = raw.slice(queryIndex + 1, hashIndex < 0 ? undefined : hashIndex)
  const tail = hashIndex < 0 ? '' : raw.slice(hashIndex)
  let changed = false
  const parts = body.split('&').map(part => {
    const eq = part.indexOf('=')
    if (eq < 0) return part
    if (!SENSITIVE_QUERY_KEY.test(decodeQueryPart(part.slice(0, eq)))) return part
    changed = true
    return `${part.slice(0, eq + 1)}***`
  })
  return changed ? `${head}${parts.join('&')}${tail}` : raw
}

/** 主机与端口：IPv6 取方括号内，端口非纯数字时整体视为主机名。 */
export function splitHostPort(value: string): { host: string; port: number | null } {
  const host = String(value ?? '').trim().toLowerCase()
  if (host === '') return { host: '', port: null }

  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    if (end > 0) {
      const hostname = host.slice(1, end)
      const rest = host.slice(end + 1)
      const matched = /^:(\d+)$/.exec(rest)
      return { host: hostname, port: matched == null ? null : Number(matched[1]) }
    }
  }

  const colon = host.lastIndexOf(':')
  if (colon > 0 && /^\d+$/.test(host.slice(colon + 1))) {
    return { host: host.slice(0, colon), port: Number(host.slice(colon + 1)) }
  }
  return { host, port: null }
}
