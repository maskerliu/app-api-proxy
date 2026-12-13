// HTTP 头取值的唯一实现。主进程与渲染进程共用，不得依赖 node 内置模块或 UI 库。

export const MOCK_HOST_HEADER = 'x-mock-host'
export const MOCK_UID_HEADER = 'x-mock-uid'
export const VERIFY_CONN_ID_HEADER = 'X-Verify-Conn-Id'

// Composer/重放回环时注入的来源标记，只在本机代理内部使用，必须随其他内部头一起剥离
export const APPMOCK_ORIGIN_HEADER = 'x-appmock-origin'
export const APPMOCK_BYPASS_MOCK_HEADER = 'x-appmock-bypass-mock'
export const APPMOCK_REPLAY_OF_HEADER = 'x-appmock-replay-of'
export const APPMOCK_CORRELATION_ID_HEADER = 'x-appmock-correlation-id'

export const APPMOCK_INTERNAL_HEADERS = [
  APPMOCK_ORIGIN_HEADER, APPMOCK_BYPASS_MOCK_HEADER,
  APPMOCK_REPLAY_OF_HEADER, APPMOCK_CORRELATION_ID_HEADER,
] as const

export const HEADER_NAME_REG = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export const HOP_BY_HOP_HEADERS = [
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]

/**
 * 导出脱敏清单（PRD 附录 B.2 是唯一真源，别再在选项说明里重列一份）。
 * 与逐跳头同处维护：两者都是「头名单」而非「头值处理」，比较一律先小写归一。
 */
export const MOCK_SENSITIVE_HEADERS = [
  'authorization', 'cookie', 'set-cookie', 'proxy-authorization', 'x-token', 'x-access-token', 'x-auth-token',
] as const

export type HeaderValue = string | string[] | undefined
export type HeaderMap = Record<string, HeaderValue>

export function isHeaderName(name: string): boolean {
  return HEADER_NAME_REG.test(String(name ?? ''))
}

/** Connection 头里显式声明的逐跳头同样要丢弃 */
export function splitConnectionTokens(value: HeaderValue): string[] {
  const raw = String(value ?? '')
  // 单令牌（如 keep-alive、close）占绝大多数：直接归一化返回，省掉 split/map/filter 三次数组分配
  if (raw.indexOf(',') < 0) {
    const token = raw.trim().toLowerCase()
    return token.length > 0 ? [token] : []
  }
  return raw
    .split(',')
    .map(it => it.trim().toLowerCase())
    .filter(it => it.length > 0)
}

/**
 * 值级取单值。不 trim、空串不转 null：调用方要用判空语义时显式套 emptyToNull，
 * 否则「头不存在」和「头为空」会被合并成同一种情况。
 */
export function headerFirst(value: HeaderValue): string | null {
  const first = Array.isArray(value) ? value[0] : value
  return first == null ? null : String(first)
}

/** 值级取多值，逐项 trim；头缺失返回 null，用于区分缺失与空值 */
export function headerValuesOf(value: HeaderValue): string[] | null {
  if (value == null) return null
  // 单值头占绝大多数：直接返回单元素数组，省掉 filter/map 两次遍历与闭包
  if (!Array.isArray(value)) return [String(value).trim()]
  return value.filter(it => it != null).map(it => String(it).trim())
}

export function emptyToNull(value: string | null | undefined): string | null {
  return value == null || value.trim() === '' ? null : value
}

/** map 级取单值，大小写不敏感。存储层与渲染进程的 header key 大小写不可控，必须走这里 */
export function pickHeader(headers: HeaderMap | undefined, name: string): string | null {
  return headerFirst(rawOf(headers, name))
}

/** map 级取多值，大小写不敏感 */
export function pickHeaderList(headers: HeaderMap | undefined, name: string): string[] | null {
  return headerValuesOf(rawOf(headers, name))
}

export type RequestOrigin = 'proxy' | 'composer'

/** 一次解析四个内部头，代理分流与记录写入共用同一份判定 */
export interface ComposerMeta {
  origin: RequestOrigin
  bypassMock: boolean
  replayOf?: string
  correlationId?: string
}

/** 缺省来源是真实客户端；只有显式标了 composer 才改归属 */
export function composerMetaOf(headers: HeaderMap | undefined): ComposerMeta {
  const origin = pickHeader(headers, APPMOCK_ORIGIN_HEADER)?.trim() === 'composer' ? 'composer' : 'proxy'
  const replayOf = emptyToNull(pickHeader(headers, APPMOCK_REPLAY_OF_HEADER))
  const correlationId = emptyToNull(pickHeader(headers, APPMOCK_CORRELATION_ID_HEADER))
  return {
    origin,
    bypassMock: pickHeader(headers, APPMOCK_BYPASS_MOCK_HEADER)?.trim() === '1',
    replayOf: replayOf ?? undefined,
    correlationId: correlationId ?? undefined,
  }
}

function rawOf(headers: HeaderMap | undefined, name: string): HeaderValue {
  if (headers == null || name == null) return undefined
  // Node/Express 已经把 header 名转成小写，先命中这条路径，避免每次遍历整个 map
  const lower = String(name).toLowerCase()
  if (Object.prototype.hasOwnProperty.call(headers, lower)) return headers[lower]
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key]
  }
  return undefined
}
