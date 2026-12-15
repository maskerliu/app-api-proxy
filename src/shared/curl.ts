// cURL 导出与导入的纯实现：渲染层与单测共用，不依赖 node 内置模块或 UI 库。
//
// 导出统一按 PRD 附录口径剥掉内部头与逐跳头，敏感头默认打码；
// 导入只做语法解析与最小校验，不展开 shell 变量、不做命令替换与管道重定向。

import {
  APPMOCK_INTERNAL_HEADERS,
  isHeaderName,
  MOCK_HOST_HEADER,
  MOCK_SENSITIVE_HEADERS,
  MOCK_UID_HEADER,
  pickHeader,
  type HeaderMap,
} from './http-header'

/** 打码后的占位串：整段替换，避免从长度反推真实值 */
export const CURL_SECRET_MASK = '******'

/**
 * 导出时一律剔除：Host/Content-Length/Connection/Transfer-Encoding 与代理内部头。
 * 不整包套用逐跳头名单：`Proxy-Authorization` 要求默认打码而不是被直接丢弃。
 */
const CURL_SKIP_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  MOCK_HOST_HEADER,
  MOCK_UID_HEADER,
  ...APPMOCK_INTERNAL_HEADERS,
].map(name => name.toLowerCase()))

const CURL_SENSITIVE_HEADERS = new Set(MOCK_SENSITIVE_HEADERS.map(name => name.toLowerCase()))

export interface CurlHeader {
  key: string
  value: string
}

export type CurlBodyKind = 'text' | 'base64' | 'form' | 'file'

export interface CurlFormField {
  key: string
  value?: string
  fileName?: string
}

export type CurlBody =
  | { kind: 'text' | 'base64' | 'file'; value: string }
  | { kind: 'form'; fields: CurlFormField[] }

export interface CurlRequest {
  method: string
  url: string
  headers?: CurlHeader[]
  body?: CurlBody | null
}

export interface CurlExportOptions {
  /** 默认打码；只有用户显式选择「显示真实值」时才传 false */
  maskSensitive?: boolean
}

/** 一条代理记录里导出 cURL 需要的最小字段；历史与实时记录共用同一形状 */
export interface CurlRecordInput {
  method?: string
  url?: string
  headers?: HeaderMap
  requestData?: unknown
  data?: unknown
}

export type CurlParseFailureReason =
  | 'empty'
  | 'command'
  | 'quote'
  | 'unsupported'
  | 'file'
  | 'header'
  | 'url'
  | 'syntax'

export interface CurlParseFailure {
  ok: false
  /** 与 PRD 错误码一致：解析失败统一报 M10-E07 */
  code: 'M10-E07'
  reason: CurlParseFailureReason
  /** 具体参数名或错误细节，供 UI 拼进提示 */
  detail?: string
}

export interface CurlParseSuccess {
  ok: true
  method: string
  url: string
  headers: CurlHeader[]
  body?: string
  /** import 的 -F / --form：file 项只保留文件名，内容需要用户在界面重新选择 */
  form?: CurlFormField[]
}

export type CurlParseResult = CurlParseSuccess | CurlParseFailure

/** shell 单引号是最稳的字面量写法：内部单引号用 '\'' 断开再续上 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function headerEntriesOf(headers: HeaderMap | undefined): CurlHeader[] {
  if (headers == null) return []
  const entries: CurlHeader[] = []
  for (const [key, raw] of Object.entries(headers)) {
    if (raw == null) continue
    entries.push({ key, value: Array.isArray(raw) ? raw.join(', ') : String(raw) })
  }
  return entries
}

/** 把导出拼成可直接粘贴到终端的单行命令 */
export function buildCurl(request: CurlRequest, options: CurlExportOptions = {}): string {
  const mask = options.maskSensitive !== false
  const parts = ['curl', '-X', String(request.method ?? 'GET').trim().toUpperCase() || 'GET', shellQuote(request.url ?? '')]

  for (const header of request.headers ?? []) {
    const key = String(header.key ?? '').trim()
    if (key === '' || CURL_SKIP_HEADERS.has(key.toLowerCase())) continue
    const value = mask && CURL_SENSITIVE_HEADERS.has(key.toLowerCase())
      ? CURL_SECRET_MASK
      : String(header.value ?? '')
    parts.push('-H', shellQuote(`${key}: ${value}`))
  }

  if (request.body != null) {
    if (request.body.kind === 'form') {
      for (const field of request.body.fields) {
        const key = String(field.key ?? '').trim()
        if (key === '') continue
        const value = field.fileName != null ? `${key}=@${field.fileName}` : `${key}=${field.value ?? ''}`
        parts.push('-F', shellQuote(value))
      }
    } else if (request.body.kind === 'file') {
      if (request.body.value !== '') parts.push('--data-binary', shellQuote(`@${request.body.value}`))
    } else if (request.body.value !== '') {
      parts.push(request.body.kind === 'base64' ? '--data-binary' : '--data-raw', shellQuote(request.body.value))
    }
  }

  return parts.join(' ')
}

/**
 * 代理记录里的 URL 是请求行原文：直连请求只有 path，host 在请求头里。
 * 导出与预填都要先补成绝对地址，否则终端里的 cURL 没有目标。
 */
export function absoluteRequestUrl(rawUrl: string, headers?: HeaderMap): string {
  const raw = String(rawUrl ?? '').trim()
  if (raw === '') return raw
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw
  if (raw.startsWith('//')) return `http:${raw}`

  // 真实目标优先取代理注入的 x-mock-host；Host 头是代理自身地址，只能兜底
  const target = pickHeader(headers, MOCK_HOST_HEADER) ?? pickHeader(headers, 'host')
  if (target == null || target.trim() === '') return raw
  try {
    const origin = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `http://${target}`).origin
    return `${origin}${raw.startsWith('/') ? raw : `/${raw}`}`
  } catch {
    return raw
  }
}

/**
 * 主进程把文本类请求体存成 JSON 字符串字面量：能解析出字符串时取原值，
 * 否则保留原串（JSON body 不做二次序列化，避免大整数精度丢失）。
 */
export function recordBodyText(data: unknown): string {
  if (data == null) return ''
  if (typeof data !== 'string') {
    try {
      return JSON.stringify(data, null, 2)
    } catch {
      return String(data)
    }
  }
  try {
    const parsed = JSON.parse(data)
    return typeof parsed === 'string' ? parsed : data
  } catch {
    return data
  }
}

function bodyOfRecord(record: CurlRecordInput, contentType: string, method: string): CurlBody | null {
  if (method === 'GET' || method === 'HEAD') return null

  if (contentType.includes('x-www-form-urlencoded') && record.requestData != null
    && typeof record.requestData === 'object') {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(record.requestData as Record<string, unknown>)) {
      if (Array.isArray(value)) value.forEach(item => params.append(key, String(item ?? '')))
      else if (value != null) params.append(key, String(value))
    }
    return { kind: 'text', value: params.toString() }
  }

  if (record.data != null) {
    const text = recordBodyText(record.data)
    if (text !== '') return { kind: 'text', value: text }
  }
  return null
}

/** 代理记录 → cURL 请求模型 */
export function curlRequestOfRecord(record: CurlRecordInput): CurlRequest {
  const method = String(record.method ?? 'GET').trim().toUpperCase() || 'GET'
  const headers = record.headers
  return {
    method,
    url: absoluteRequestUrl(record.url ?? '', headers),
    headers: headerEntriesOf(headers),
    body: bodyOfRecord(record, String(pickHeader(headers, 'content-type') ?? '').toLowerCase(), method),
  }
}

function fail(reason: CurlParseFailureReason, detail?: string): CurlParseFailure {
  return { ok: false, code: 'M10-E07', reason, detail }
}

/** 解析 shell 词法：单引号内原样保留，双引号内只认 \"、\\、\$、\` 四种转义 */
function tokenize(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasToken = false

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]

    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null
      } else if (ch === '\\' && i + 1 < command.length) {
        const next = command[i + 1]
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next
          i += 1
        } else {
          current += ch
        }
      } else {
        current += ch
      }
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }

    if (ch === '\\' && i + 1 < command.length) {
      current += command[i + 1]
      hasToken = true
      i += 1
      continue
    }

    if (/\s/.test(ch)) {
      if (hasToken || current !== '') {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    current += ch
    hasToken = true
  }

  if (quote != null) throw new Error('quote')
  if (hasToken || current !== '') tokens.push(current)
  return tokens
}

const CURL_VALUE_OPTIONS = new Set([
  '-X', '--request',
  '-H', '--header',
  '-d', '--data', '--data-raw', '--data-binary',
  '-F', '--form', '--form-string',
  '--url',
  '-u', '--user',
])

// 不改动请求内容、也不影响预填的常用开关：静默忽略，避免从浏览器复制的命令整条失败
const CURL_IGNORED_OPTIONS = new Set([
  '-s', '--silent', '-S', '--show-error', '-v', '--verbose',
  '-i', '--include', '-L', '--location', '-k', '--insecure',
  '--compressed', '-g', '--globoff', '--http1.1', '--http2',
])

const CURL_FILE_OPTIONS = new Set(['-F', '--form', '--form-string'])
const CURL_CERT_OPTIONS = new Set(['--cert', '--cert-type', '--key', '--cacert', '--capath'])
const CURL_PROXY_OPTIONS = new Set(['-x', '--proxy', '--proxy-user', '--noproxy'])

/** 短选项允许把值直接粘在后面（-XPOST、-H'a: b'），长选项允许 --url=... */
function splitOption(token: string): { option: string, inlineValue?: string } {
  if (token.startsWith('--')) {
    const index = token.indexOf('=')
    if (index > 2) return { option: token.slice(0, index), inlineValue: token.slice(index + 1) }
    return { option: token }
  }
  if (token.length > 2 && '-XHdu'.includes(token[1])) {
    return { option: token.slice(0, 2), inlineValue: token.slice(2) }
  }
  return { option: token }
}

function base64Of(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** 把常见 cURL 命令解析成 Composer 预填数据；失败统一返回 M10-E07 */
export function parseCurl(command: string): CurlParseResult {
  const normalized = String(command ?? '').replace(/\\\r?\n/g, ' ')
  let tokens: string[]
  try {
    tokens = tokenize(normalized)
  } catch {
    return fail('quote')
  }
  if (tokens.length === 0) return fail('empty')
  if (tokens[0].toLowerCase() !== 'curl') return fail('command')

  let method = ''
  let url = ''
  const headers: CurlHeader[] = []
  const dataParts: string[] = []
  const formFields: CurlFormField[] = []

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]

    if (!token.startsWith('-') || token === '-') {
      if (url !== '') return fail('syntax', token)
      url = token
      continue
    }

    const { option, inlineValue } = splitOption(token)

    if (CURL_IGNORED_OPTIONS.has(option)) continue
    if (CURL_CERT_OPTIONS.has(option)) return fail('unsupported', option)
    if (CURL_PROXY_OPTIONS.has(option)) return fail('unsupported', option)
    if (!CURL_VALUE_OPTIONS.has(option)) return fail('unsupported', option)

    const value = inlineValue ?? tokens[i + 1]
    if (value == null) return fail('syntax', option)
    if (inlineValue == null) i += 1

    if (option === '-X' || option === '--request') {
      method = value.trim().toUpperCase()
      continue
    }

    if (option === '--url') {
      if (url !== '') return fail('syntax', option)
      url = value
      continue
    }

    if (option === '-H' || option === '--header') {
      const index = value.indexOf(':')
      if (index <= 0) return fail('header', value)
      const key = value.slice(0, index).trim()
      if (!isHeaderName(key)) return fail('header', key)
      headers.push({ key, value: value.slice(index + 1).trim() })
      continue
    }

    if (option === '-u' || option === '--user') {
      const index = value.indexOf(':')
      const user = index < 0 ? value : value.slice(0, index)
      const password = index < 0 ? '' : value.slice(index + 1)
      headers.push({ key: 'Authorization', value: `Basic ${base64Of(`${user}:${password}`)}` })
      continue
    }

    // -F / --form / --form-string：只解析键值与文件名，文件内容由界面重新选择
    if (CURL_FILE_OPTIONS.has(option)) {
      const index = value.indexOf('=')
      if (index <= 0) return fail('syntax', option)
      const key = value.slice(0, index)
      const raw = value.slice(index + 1)
      if (raw.startsWith('@') && option !== '--form-string') {
        // 兼容 Postman 的 'file=@"/path/a.png";type=image/png' 写法
        const fileName = raw.slice(1).split(';')[0].replace(/^"(.*)"$/, '$1')
        formFields.push({ key, fileName })
      } else {
        formFields.push({ key, value: raw })
      }
      continue
    }

    // -d / --data / --data-raw / --data-binary：多条按 cURL 语义用 & 连接
    if (value.startsWith('@')) return fail('file', value)
    dataParts.push(value)
  }

  if (url === '') return fail('url')

  return {
    ok: true,
    method: method || (dataParts.length > 0 || formFields.length > 0 ? 'POST' : 'GET'),
    url,
    headers,
    body: formFields.length > 0 ? undefined : (dataParts.length > 0 ? dataParts.join('&') : undefined),
    form: formFields.length > 0 ? formFields : undefined,
  }
}
