import zlib from 'zlib'
import type {
  MockBodyCondition, MockBodyMatch, MockBodyMode,
} from '@shared/mock.models'
import {
  MOCK_MAX_BODY_MATCH_BYTES, bodyConditionCountOf, isBodyConditionComplete,
} from '@shared/mock.models'
import { decodeQueryPart } from '@shared/url'
import type { NormalizedQueryValue } from './mock.matcher'

// Body 判定与解码：只被主进程引用，不读写库。
// 同一请求只构造一份视图，匹配结束即随请求对象释放。

export type BodyViewStatus = 'ok' | 'empty' | 'tooLarge' | 'unreadable'
export type BodyFailReason = 'tooLarge' | 'unreadable' | 'parseFailed'

export interface NormalizedBodyView {
  status: BodyViewStatus
  /** 解码后的字节数；超限时是尝试解出的长度 */
  bytes: number
  text?: string
  json?: unknown
  jsonParsed?: boolean
  jsonError?: boolean
  form?: Map<string, NormalizedQueryValue>
  /** 忽略大小写判定用的小写正文，按视图懒计算一次 */
  lowerText?: string
}

/** `NormalizedRequest` 结构上满足它；单独声明避免与 matcher 形成类型环 */
export interface BodyRequestView {
  body?: Buffer | string
  headers: Map<string, string[]>
}

export interface BodyConditionResult {
  index: number
  key: string
  op: string
  passed: boolean
  actual?: string
}

export interface BodyTestResult {
  passed: boolean
  /** false 表示关闭/空条件，未真正评估 */
  evaluated: boolean
  count: number
  reason?: BodyFailReason
  bytes: number
  results: BodyConditionResult[]
}

const BODY_REGEX_CACHE = new Map<string, RegExp | null>()
const BODY_REGEX_LIMIT = 512
const VIEW_CACHE = new WeakMap<BodyRequestView, NormalizedBodyView>()
// 字符集声明解析在每个请求体上都会走到，正则只编译一次
const CHARSET_REG = /charset\s*=\s*"?([^;"\s]+)/i

function headerOf(headers: Map<string, string[]> | undefined, name: string): string {
  return headers?.get(name)?.[0] ?? ''
}

function isOutputLimitError(err: any): boolean {
  return err?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|output length/i.test(String(err?.message ?? ''))
}

/** 按 content-encoding 逐层解压；与 `ProxyService.decodeContent` 同序 */
function decodeBody(body: Buffer, encoding: string): Buffer {
  const z = zlib as any
  const options = { maxOutputLength: MOCK_MAX_BODY_MATCH_BYTES + 1 }
  return String(encoding ?? '').split(',').map(it => it.trim().toLowerCase()).filter(Boolean).reverse()
    .reduce((payload, it) => {
      switch (it) {
        case 'gzip':
        case 'x-gzip':
          return z.gunzipSync(payload, options)
        case 'deflate':
          try {
            return z.inflateSync(payload, options)
          } catch (err) {
            return z.inflateRawSync(payload, options)
          }
        case 'br':
          return z.brotliDecompressSync(payload, options)
        case 'zstd':
          if (typeof z.zstdDecompressSync !== 'function') throw new Error('zstd unsupported')
          return z.zstdDecompressSync(payload, options)
        case 'identity':
          return payload
        default:
          throw new Error(`unsupported content-encoding: ${it}`)
      }
    }, body)
}

function decodeText(body: Buffer, contentType: string): string | null {
  const charset = CHARSET_REG.exec(String(contentType ?? ''))?.[1]?.trim().toLowerCase()
  try {
    const decoder = new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8', { fatal: true })
    return decoder.decode(body)
  } catch (err) {
    return null
  }
}

/**
 * 解压、限长、解码为文本：超限与不可读都不抛异常，交给调用方决定该维是否命中。
 */
export function normalizeBodyView(raw: Buffer | string | undefined | null,
  headers?: Map<string, string[]> | Record<string, string | string[] | undefined>): NormalizedBodyView {
  const headerMap = headers instanceof Map
    ? headers
    : new Map(Object.keys(headers ?? {}).map(name => {
      const record = headers ?? {}
      return [name.toLowerCase(), normalizeHeaderValues(record[name])]
    }))
  const buffer = raw == null ? null : Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
  if (buffer == null || buffer.length === 0) {
    return { status: 'empty', bytes: 0, text: '' }
  }

  let decoded: Buffer
  try {
    decoded = decodeBody(buffer, headerOf(headerMap, 'content-encoding'))
  } catch (err) {
    return isOutputLimitError(err)
      ? { status: 'tooLarge', bytes: MOCK_MAX_BODY_MATCH_BYTES + 1 }
      : { status: 'unreadable', bytes: buffer.length }
  }

  if (decoded.length > MOCK_MAX_BODY_MATCH_BYTES) {
    return { status: 'tooLarge', bytes: decoded.length }
  }

  const text = decodeText(decoded, headerOf(headerMap, 'content-type'))
  if (text == null) return { status: 'unreadable', bytes: decoded.length }
  return { status: 'ok', bytes: decoded.length, text }
}

function normalizeHeaderValues(value: string | string[] | undefined): string[] {
  if (value == null) return []
  return Array.isArray(value) ? value.map(it => String(it)) : [String(value)]
}

/** 同一请求只算一次；缓存在请求对象上，随请求释放 */
export function bodyViewOf(request: BodyRequestView): NormalizedBodyView {
  const cached = VIEW_CACHE.get(request)
  if (cached != null) return cached
  const view = normalizeBodyView(request.body, request.headers)
  VIEW_CACHE.set(request, view)
  return view
}

function ensureJson(view: NormalizedBodyView): void {
  if (view.jsonParsed === true) return
  view.jsonParsed = true
  try {
    view.json = JSON.parse(view.text ?? '')
  } catch (err) {
    view.jsonError = true
  }
}

/** 按 `&` 拆分，键值都走 `decodeQueryPart`（`+` 等于空格）；保留 hasEquals 区分空值与缺键 */
export function parseFormBody(text: string): Map<string, NormalizedQueryValue> {
  const result = new Map<string, NormalizedQueryValue>()
  for (const part of String(text ?? '').split('&')) {
    if (part === '') continue
    const eq = part.indexOf('=')
    const key = decodeQueryPart(eq < 0 ? part : part.slice(0, eq))
    const hasEquals = eq >= 0
    const value = hasEquals ? decodeQueryPart(part.slice(eq + 1)) : ''
    const entry = result.get(key)
    if (entry == null) result.set(key, { values: [value], hasEquals })
    else {
      entry.values.push(value)
      entry.hasEquals = entry.hasEquals && hasEquals
    }
  }
  return result
}

function formOf(view: NormalizedBodyView): Map<string, NormalizedQueryValue> {
  if (view.form == null) view.form = parseFormBody(view.text ?? '')
  return view.form
}

type JsonPathToken = string | number

function tokenizeJsonPath(path: string): JsonPathToken[] | null {
  if (path === '') return null
  const tokens: JsonPathToken[] = []
  let i = 0
  while (i < path.length) {
    if (path[i] === '[') {
      const end = path.indexOf(']', i)
      if (end < 0) return null
      const raw = path.slice(i + 1, end)
      if (!/^\d+$/.test(raw)) return null
      tokens.push(Number(raw))
      i = end + 1
      continue
    }
    if (path[i] === '.') {
      // 文法不允许前导点；手改出来的按缺失处理
      if (i === 0) return null
      i++
      continue
    }
    let start = i
    while (i < path.length && path[i] !== '.' && path[i] !== '[') i++
    const key = path.slice(start, i)
    if (key === '') return null
    tokens.push(key)
  }
  return tokens.length === 0 ? null : tokens
}

export interface JsonPathResolution {
  found: boolean
  kind?: 'container' | 'scalar'
  literal?: string
}

function jsonScalarLiteral(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

/** 逐段下钻：缺失、容器、标量三态由调用方按运算符判定 */
export function resolveJsonPath(root: unknown, path: string): JsonPathResolution {
  const tokens = tokenizeJsonPath(String(path ?? ''))
  if (tokens == null) return { found: false }

  let current: unknown = root
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(current) || token >= current.length) return { found: false }
      current = current[token]
      continue
    }
    if (current == null || typeof current !== 'object' || Array.isArray(current)) return { found: false }
    if (!Object.prototype.hasOwnProperty.call(current, token)) return { found: false }
    current = (current as Record<string, unknown>)[token]
  }

  if (current !== null && typeof current === 'object') return { found: true, kind: 'container' }
  return { found: true, kind: 'scalar', literal: jsonScalarLiteral(current) }
}

function compileBodyRegex(pattern: string, ignoreCase: boolean): RegExp | null {
  const key = `${ignoreCase ? 'i' : ''}/${pattern}`
  if (BODY_REGEX_CACHE.has(key)) return BODY_REGEX_CACHE.get(key) ?? null

  let compiled: RegExp | null = null
  try {
    // 搜索式：不加 ^…$ 锚点
    compiled = new RegExp(pattern, ignoreCase ? 'i' : '')
  } catch (err) {
    compiled = null
  }
  BODY_REGEX_CACHE.set(key, compiled)
  while (BODY_REGEX_CACHE.size > BODY_REGEX_LIMIT) {
    const oldest = BODY_REGEX_CACHE.keys().next().value
    if (oldest == null) break
    BODY_REGEX_CACHE.delete(oldest)
  }
  return compiled
}

function compareText(a: string, b: string, ignoreCase: boolean): boolean {
  return ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b
}

function conditionKeyOf(condition: MockBodyCondition, mode: MockBodyMode, index: number): string {
  if (mode === 'json') return String((condition as { path?: string }).path ?? '')
  if (mode === 'form') return String((condition as { key?: string }).key ?? '')
  return `#${index + 1}`
}

/** 正文最长 1MB，忽略大小写时按视图只小写一次，供多条条件与多个候选复用 */
function lowerTextOf(view: NormalizedBodyView): string {
  if (view.lowerText == null) view.lowerText = (view.text ?? '').toLowerCase()
  return view.lowerText
}

function textPassed(item: { op: string; value?: string; ignoreCase?: boolean },
  view: NormalizedBodyView): boolean {
  const text = view.text ?? ''
  const value = item.value ?? ''
  if (item.op === 'equals') {
    return item.ignoreCase ? lowerTextOf(view) === value.toLowerCase() : text === value
  }
  if (item.op === 'contains') {
    return item.ignoreCase ? lowerTextOf(view).includes(value.toLowerCase()) : text.includes(value)
  }
  const reg = compileBodyRegex(value, !!item.ignoreCase)
  return reg != null && reg.test(text)
}

function testText(condition: MockBodyCondition, view: NormalizedBodyView, index: number): BodyConditionResult {
  const item = condition as { op: string; value: string; ignoreCase?: boolean }
  const passed = textPassed(item, view)
  // 文本方式一律不回显正文，仅保留期望值
  return { index, key: conditionKeyOf(condition, 'text', index), op: item.op, passed }
}

function jsonPassed(item: { path: string; op: string; value?: string; ignoreCase?: boolean },
  resolution: JsonPathResolution): boolean {
  if (item.op === 'exists') return resolution.found
  if (item.op === 'notExists') return !resolution.found
  if (resolution.kind !== 'scalar') return false
  if (item.op === 'equals') return compareText(resolution.literal ?? '', item.value ?? '', !!item.ignoreCase)
  const reg = compileBodyRegex(item.value ?? '', !!item.ignoreCase)
  return reg != null && reg.test(resolution.literal ?? '')
}

function testJson(condition: MockBodyCondition, view: NormalizedBodyView, index: number): BodyConditionResult {
  const item = condition as { path: string; op: string; value: string; ignoreCase?: boolean }
  const resolution = resolveJsonPath(view.json, item.path)
  const actual = !resolution.found ? '(缺失)'
    : resolution.kind === 'container' ? '(容器)' : (resolution.literal ?? '')
  const passed = jsonPassed(item, resolution)
  return { index, key: conditionKeyOf(condition, 'json', index), op: item.op, passed, actual }
}

function formPassed(item: { key: string; op: string; value?: string; ignoreCase?: boolean },
  body: MockBodyMatch, entry: NormalizedQueryValue | undefined): boolean {
  if (item.op === 'exists') return entry != null
  if (item.op === 'notExists') return entry == null
  if (entry == null) return false
  const expected = item.value ?? ''
  const ignoreCase = !!item.ignoreCase
  if (item.op === 'equals') {
    const values = entry.values
    // 空期望值配「不带等号」的键不算匹配，与 Query 条件同一口径
    if (expected === '' && !entry.hasEquals) return false
    if (body.multiValue === 'all') {
      if (values.length === 0) return false
      for (const value of values) {
        if (!compareText(value, expected, ignoreCase)) return false
      }
      return true
    }
    for (const value of values) {
      if (compareText(value, expected, ignoreCase)) return true
    }
    return false
  }

  const regex = compileBodyRegex(expected, ignoreCase)
  if (regex == null) return false
  const values = entry.values
  if (body.multiValue === 'all') {
    if (values.length === 0) return false
    for (const value of values) {
      if (!regex.test(value)) return false
    }
    return true
  }
  for (const value of values) {
    if (regex.test(value)) return true
  }
  return false
}

function testForm(condition: MockBodyCondition, body: MockBodyMatch, view: NormalizedBodyView,
  index: number): BodyConditionResult {
  const item = condition as { key: string; op: string; value: string; ignoreCase?: boolean }
  const entry = formOf(view).get(item.key)
  const actual = entry == null ? '(缺失)' : entry.values.join(', ')
  const passed = formPassed(item, body, entry)
  return { index, key: conditionKeyOf(condition, 'form', index), op: item.op, passed, actual }
}

/** 单条件只判真假：命中扫描不看逐条结果，省掉 `actual` 与结果对象 */
function conditionPassed(condition: MockBodyCondition, body: MockBodyMatch,
  view: NormalizedBodyView): boolean {
  if (body.mode === 'json') {
    const item = condition as { path: string; op: string; value?: string; ignoreCase?: boolean }
    return jsonPassed(item, resolveJsonPath(view.json, item.path))
  }
  if (body.mode === 'form') {
    const item = condition as { key: string; op: string; value?: string; ignoreCase?: boolean }
    return formPassed(item, body, formOf(view).get(item.key))
  }
  return textPassed(condition as { op: string; value?: string; ignoreCase?: boolean }, view)
}

interface BodyConditionPlan {
  count: number
  conditions: MockBodyCondition[]
}

const BODY_PLAN_CACHE = new WeakMap<MockBodyMatch, BodyConditionPlan>()

/** 有效条件随记录编译后不变，按 body 对象缓存，避免每个候选每次请求重复过滤 */
function bodyPlanOf(body: MockBodyMatch): BodyConditionPlan {
  if (body == null) return { count: 0, conditions: [] }
  const cached = BODY_PLAN_CACHE.get(body)
  if (cached != null) return cached
  const count = bodyConditionCountOf(body)
  const source = Array.isArray(body.conditions) ? body.conditions : []
  const conditions = count === 0 ? [] : source.filter(it => isBodyConditionComplete(it, body.mode))
  const plan = { count, conditions }
  BODY_PLAN_CACHE.set(body, plan)
  return plan
}

/**
 * 判定三种方式；关闭或空条件直接通过且不构造视图。
 * 三种方式的多行条件之间全部 AND。
 */
export function testBody(body: MockBodyMatch, request: BodyRequestView): BodyTestResult {
  const plan = bodyPlanOf(body)
  const count = plan.count
  if (count === 0) {
    return { passed: true, evaluated: false, count: 0, bytes: 0, results: [] }
  }

  const view = bodyViewOf(request)
  if (view.status === 'tooLarge') {
    return { passed: false, evaluated: true, count, reason: 'tooLarge', bytes: view.bytes, results: [] }
  }
  if (view.status === 'unreadable') {
    return { passed: false, evaluated: true, count, reason: 'unreadable', bytes: view.bytes, results: [] }
  }

  const conditions = plan.conditions
  if (body.mode === 'json') {
    ensureJson(view)
    if (view.jsonError === true) {
      return { passed: false, evaluated: true, count: conditions.length, reason: 'parseFailed', bytes: view.bytes, results: [] }
    }
  }
  if (body.mode === 'form') formOf(view)

  const results = conditions.map((condition, index) => {
    if (body.mode === 'json') return testJson(condition, view, index)
    if (body.mode === 'form') return testForm(condition, body, view, index)
    return testText(condition, view, index)
  })
  return {
    passed: results.every(it => it.passed),
    evaluated: true,
    count: conditions.length,
    bytes: view.bytes,
    results,
  }
}

/**
 * 只回答「是否通过」，与 `testBody` 同一判定顺序和口径，但不构造逐条结果。
 * 命中扫描对每个候选都要判一次，逐条结果只有命中解释与未命中诊断才需要。
 */
export function testBodyPassed(body: MockBodyMatch, request: BodyRequestView): boolean {
  const plan = bodyPlanOf(body)
  if (plan.count === 0) return true

  const view = bodyViewOf(request)
  if (view.status === 'tooLarge' || view.status === 'unreadable') return false

  if (body.mode === 'json') {
    ensureJson(view)
    if (view.jsonError === true) return false
  }
  if (body.mode === 'form') formOf(view)

  for (const condition of plan.conditions) {
    if (!conditionPassed(condition, body, view)) return false
  }
  return true
}
