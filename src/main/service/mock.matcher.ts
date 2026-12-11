import type { ProxyMock } from '@shared/proxy.models'
import type {
  MockBodyCondition, MockBodyMode, MockExplainCondition, MockExplainDimension, MockExplainIgnoredKey,
  MockHeaderCondition, MockMatchDimensionName, MockMatchExplain, MockMatchOrdering, MockMatchRule,
  MockMissDiagnostic, MockMissFailure, MockMissSuggestion, MockQueryCondition, MockQueryOperator,
} from '@shared/mock.models'
import {
  MOCK_ANY_METHOD, MOCK_MAX_PATH_LENGTH, MOCK_SENSITIVE_KEYS, bodyConditionCountOf, ignoredKeysOf,
  isBodyConditionComplete, normalizeHost,
} from '@shared/mock.models'
import { normalizeMatchRule } from '@shared/mock.validation'
import { headerValuesOf, MOCK_HOST_HEADER } from '@shared/http-header'
import {
  decodeQueryPart, normalizePathname, pathSegments, PLACEHOLDER_BASE, queryParts, splitHostPort,
  stripTrailingSlash,
} from '@shared/url'
import { testBody, testBodyPassed } from './mock.body'

// Matcher：只做 CPU 计算，不读库、不写库、不抛业务异常。
// 热路径（testMatch / compare）不构造字符串；只有最终命中与 top-1 诊断才物化文案。

export interface NormalizedQueryValue {
  values: string[]
  // 该键的每次出现都带 '='；?a 与 ?a= 因此在 equals '' 时可区分
  hasEquals: boolean
}

export interface NormalizedRequest {
  method: string
  host: string
  port: number | null
  path: string
  query: Map<string, NormalizedQueryValue>
  headers: Map<string, string[]>
  rawUrl: string
  /** 请求体原文：Body 判定用，不落库、不写历史 */
  body?: Buffer | string
}

export interface MatcherRequestInput {
  method?: string
  url: string
  headers?: Record<string, string | string[] | undefined>
  body?: Buffer | string
}

interface PreparedCondition {
  key: string
  op: MockQueryOperator
  value: string
  ignoreCase: boolean
  regex: RegExp | null
}

/** Host 条件是静态的，解析结果随记录编译一次，判定时只与请求比较 */
interface CompiledHost {
  host: string
  port: number | null
}

export interface CompiledMatchRecord {
  recordId: string
  record: ProxyMock.MockRecord
  match: MockMatchRule
  method: string
  host: string
  pathType: MockMatchRule['pathType']
  specificity: number
  conditionCount: number
  priority: number | null
  updatedAt: number
  testPath: (path: string) => boolean
  queryConditions: PreparedCondition[]
  headerConditions: PreparedCondition[]
  // Host 条件是静态的，解析结果随记录编译一次，判定时只与请求比较
  hostPattern: CompiledHost | null
}

export interface MatchedCandidate {
  compiled: CompiledMatchRecord
  ordering: MockMatchOrdering
}

export interface MatchRecordsOptions {
  explain?: boolean
  elapsedMs?: number
}

const SENSITIVE_KEY_SET = new Set<string>(MOCK_SENSITIVE_KEYS)
const PATH_SPECIFICITY: Record<MockMatchRule['pathType'], number> = {
  exact: 4,
  prefix: 3,
  glob: 2,
  regex: 1,
}
const REGEX_CACHE_LIMIT = 512
const REGEX_CACHE = new Map<string, RegExp | null>()

export function pathSpecificity(type: MockMatchRule['pathType']): number {
  return PATH_SPECIFICITY[type] ?? 0
}

export function isSensitiveKey(key: string): boolean {
  const lower = String(key ?? '').toLowerCase()
  return SENSITIVE_KEY_SET.has(lower) || lower === 'access_token' || lower.endsWith('_token')
}

export function maskValue(key: string, value: string): string {
  return isSensitiveKey(key) ? '***' : value
}

// ---------------- 归一化 ----------------

function parseQuery(rawUrl: string): Map<string, NormalizedQueryValue> {
  const result = new Map<string, NormalizedQueryValue>()

  for (const part of queryParts(rawUrl)) {
    const eq = part.indexOf('=')
    const rawKey = eq < 0 ? part : part.slice(0, eq)
    const key = decodeQueryPart(rawKey)
    const hasEquals = eq >= 0
    const value = hasEquals ? decodeQueryPart(part.slice(eq + 1)) : ''

    const entry = result.get(key)
    if (entry == null) {
      result.set(key, { values: [value], hasEquals })
    } else {
      entry.values.push(value)
      entry.hasEquals = entry.hasEquals && hasEquals
    }
  }
  return result
}

export function normalizeRequest(input: MatcherRequestInput): NormalizedRequest {
  const rawUrl = String(input?.url ?? '')
  const method = String(input?.method ?? '').trim().toUpperCase()

  let pathname = '/'
  try {
    pathname = new URL(rawUrl, PLACEHOLDER_BASE).pathname
  } catch (err) {
    const question = rawUrl.indexOf('?')
    const hash = rawUrl.indexOf('#')
    const end = [question, hash].filter(it => it >= 0).sort((a, b) => a - b)[0]
    pathname = end == null ? rawUrl : rawUrl.slice(0, end)
  }
  const path = normalizePathname(pathname)

  const headers = new Map<string, string[]>()
  const sourceHeaders = input?.headers ?? {}
  for (const name of Object.keys(sourceHeaders)) {
    const values = headerValuesOf(sourceHeaders[name])
    if (values != null) headers.set(name.toLowerCase(), values)
  }

  const rawHost = (headers.get(MOCK_HOST_HEADER)?.[0] ?? headers.get('host')?.[0] ?? '').trim()
  const parsedHost = splitHostPort(normalizeHost(rawHost))

  return {
    method,
    host: parsedHost.host,
    port: parsedHost.port,
    path,
    query: parseQuery(rawUrl),
    headers,
    rawUrl,
    body: input?.body,
  }
}

// ---------------- Path / 条件编译 ----------------

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function globToPattern(glob: string): string {
  let result = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '\\') {
      i++
      if (i < glob.length) result += escapeRegExpChar(glob[i])
      continue
    }
    if (ch === '*') {
      result += '.*'
      continue
    }
    if (ch === '?') {
      result += '[^/]'
      continue
    }
    result += escapeRegExpChar(ch)
  }
  return result
}

function compileRegex(pattern: string, flags: string): RegExp | null {
  const key = `${flags}/${pattern}`
  if (REGEX_CACHE.has(key)) {
    const cached = REGEX_CACHE.get(key) ?? null
    REGEX_CACHE.delete(key)
    REGEX_CACHE.set(key, cached)
    return cached
  }

  let compiled: RegExp | null = null
  try {
    compiled = new RegExp(`^(?:${pattern})$`, flags)
  } catch (err) {
    // 运行期编译失败按不命中处理，绝不让请求链路崩溃
    compiled = null
  }

  REGEX_CACHE.set(key, compiled)
  while (REGEX_CACHE.size > REGEX_CACHE_LIMIT) {
    const oldest = REGEX_CACHE.keys().next().value
    if (oldest != null) REGEX_CACHE.delete(oldest)
  }
  return compiled
}

function pathForCompare(path: string, ignoreCase: boolean, ignoreTrailingSlash: boolean): string {
  const value = ignoreCase ? path.toLowerCase() : path
  return ignoreTrailingSlash ? stripTrailingSlash(value, true) : value
}

function createPathTester(match: MockMatchRule): (path: string) => boolean {
  const ignoreCase = !!match.pathIgnoreCase
  const ignoreSlash = match.ignoreTrailingSlash !== false
  const pattern = pathForCompare(match.path, ignoreCase, ignoreSlash)

  switch (match.pathType) {
    case 'exact':
      return path => pathForCompare(path, ignoreCase, ignoreSlash) === pattern
    case 'prefix':
      return path => pathForCompare(path, ignoreCase, ignoreSlash).startsWith(pattern)
    case 'glob': {
      const reg = compileRegex(globToPattern(pattern), ignoreCase ? 'i' : '')
      if (reg == null) return () => false
      return path => reg.test(pathForCompare(path.slice(0, MOCK_MAX_PATH_LENGTH), ignoreCase, ignoreSlash))
    }
    case 'regex': {
      const reg = compileRegex(match.path, ignoreCase ? 'i' : '')
      if (reg == null) return () => false
      return path => reg.test(path.slice(0, MOCK_MAX_PATH_LENGTH))
    }
    default:
      return () => false
  }
}

function prepareConditions(conditions?: Array<MockQueryCondition | MockHeaderCondition>,
  lowerCaseKey: boolean = false): PreparedCondition[] {
  return (conditions ?? []).map(condition => {
    const rawKey = 'key' in condition ? condition.key : condition.name
    const key = String(rawKey ?? '')
    const ignoreCase = !!condition.ignoreCase
    return {
      key: lowerCaseKey ? key.toLowerCase() : key,
      op: condition.op,
      value: condition.value == null ? '' : String(condition.value),
      ignoreCase,
      regex: condition.op === 'regex'
        ? compileRegex(String(condition.value ?? ''), ignoreCase ? 'i' : '')
        : null,
    }
  })
}

function conditionSpecificityCount(match: MockMatchRule): number {
  let count = 0
  if (match.method !== MOCK_ANY_METHOD) count++
  if (match.host !== '') count++
  if (match.query.mode === 'match') {
    // 忽略行不比任何东西，把它算进条件数会让「加了忽略」的规则反而压过取值更多的规则
    count += match.query.conditions.filter(it => it.op !== 'ignore').length
    if (match.query.allowExtra === false) count++
  }
  count += match.headers.conditions.length
  // Body 只在参与且有有效条件时计入；关闭或空条件不改变排序
  count += bodyConditionCountOf(match.body)
  return count
}

export function compileRecord(record: ProxyMock.MockRecord): CompiledMatchRecord | null {
  if (record?.match == null || record.id == null || record.match.enabled === false || record.matchInvalid != null) return null
  const match = normalizeMatchRule(record.match)
  const queryConditions = prepareConditions(match.query.conditions)
  const parsedHost = match.host === '' ? null : splitHostPort(normalizeHost(match.host))
  return {
    recordId: record.id,
    record,
    match,
    method: match.method,
    host: match.host,
    pathType: match.pathType,
    specificity: pathSpecificity(match.pathType),
    conditionCount: conditionSpecificityCount(match),
    priority: match.priority,
    updatedAt: record.updatedAt ?? 0,
    testPath: createPathTester(match),
    queryConditions,
    headerConditions: prepareConditions(match.headers.conditions, true),
    hostPattern: parsedHost,
  }
}

// ---------------- 条件判定 ----------------

function hostMatches(pattern: CompiledHost | null, request: NormalizedRequest): boolean {
  if (pattern == null) return true
  if (pattern.host.startsWith('*.')) {
    const base = pattern.host.slice(2)
    if (pattern.host === '*') return true
    if (!request.host.endsWith(`.${base}`)) return false
  } else if (pattern.host !== request.host) {
    return false
  }
  return pattern.port == null || pattern.port === request.port
}

function methodMatches(conditionMethod: string, request: NormalizedRequest): boolean {
  if (conditionMethod === MOCK_ANY_METHOD || conditionMethod === '') return true
  return conditionMethod === request.method
}

function matchesValue(value: string, expected: string, ignoreCase: boolean): boolean {
  return ignoreCase ? value.toLowerCase() === expected.toLowerCase() : value === expected
}

function evaluateCondition(condition: PreparedCondition, entry: NormalizedQueryValue | undefined,
  multiValue: 'any' | 'all'): boolean {
  // 忽略行永不进判定：落到末尾的 regex 兜底分支会被当成非法正则，整条规则静默永不命中
  if (condition.op === 'ignore') return true
  if (condition.op === 'exists') return entry != null
  if (condition.op === 'notExists') return entry == null
  if (entry == null) return false

  const values = entry.values
  if (condition.op === 'equals') {
    const expected = condition.value
    // 空期望值配「不带等号」的键不算匹配，多值与单值同一口径
    if (expected === '' && !entry.hasEquals) return false
    if (multiValue === 'all') {
      if (values.length === 0) return false
      for (const value of values) {
        if (!matchesValue(value, expected, condition.ignoreCase)) return false
      }
      return true
    }
    for (const value of values) {
      if (matchesValue(value, expected, condition.ignoreCase)) return true
    }
    return false
  }

  if (condition.regex == null) return false
  const regex = condition.regex
  if (multiValue === 'all') {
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

/**
 * 忽略集/声明集由条件行自身派生。编译入口不为此加字段——忽略信息本来就在那份数组里，
 * 加字段等于第三套真相（设计 6.3）；数组在编译快照里是稳定的，用 WeakMap 记一次结果，
 * 避免每个候选每次请求都重建集合。
 */
interface QueryKeySets {
  ignored: Set<string>
  declared: Set<string>
}

const QUERY_KEYS_CACHE = new WeakMap<PreparedCondition[], QueryKeySets>()

function queryKeysOf(conditions: PreparedCondition[]): QueryKeySets {
  const cached = QUERY_KEYS_CACHE.get(conditions)
  if (cached != null) return cached
  const ignored = new Set<string>()
  const declared = new Set<string>()
  for (const condition of conditions) {
    declared.add(condition.key)
    if (condition.op === 'ignore') ignored.add(condition.key)
  }
  const value = { ignored, declared }
  QUERY_KEYS_CACHE.set(conditions, value)
  return value
}

function testQuery(compiled: CompiledMatchRecord, request: NormalizedRequest): boolean {
  const match = compiled.match
  if (match.query.mode === 'ignore') return true

  const keys = queryKeysOf(compiled.queryConditions)
  if (match.query.allowExtra === false) {
    for (const key of request.query.keys()) {
      if (!keys.ignored.has(key) && !keys.declared.has(key)) return false
    }
  }

  const multiValue = match.query.multiValue === 'all' ? 'all' : 'any'
  for (const condition of compiled.queryConditions) {
    if (keys.ignored.has(condition.key)) continue
    if (!evaluateCondition(condition, request.query.get(condition.key), multiValue)) return false
  }
  return true
}

/** Header 没有 `?a` 与 `?a=` 的区别，hasEquals 恒为 true；直接按值数组判定，省掉每次构造包装对象 */
function evaluateValues(condition: PreparedCondition, values: string[] | undefined,
  multiValue: 'any' | 'all'): boolean {
  if (condition.op === 'ignore') return true
  if (condition.op === 'exists') return values != null
  if (condition.op === 'notExists') return values == null
  if (values == null) return false

  if (condition.op === 'equals') {
    const expected = condition.value
    if (multiValue === 'all') {
      if (values.length === 0) return false
      for (const value of values) {
        if (!matchesValue(value, expected, condition.ignoreCase)) return false
      }
      return true
    }
    for (const value of values) {
      if (matchesValue(value, expected, condition.ignoreCase)) return true
    }
    return false
  }

  if (condition.regex == null) return false
  const regex = condition.regex
  if (multiValue === 'all') {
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

function testHeaders(compiled: CompiledMatchRecord, request: NormalizedRequest): boolean {
  for (const condition of compiled.headerConditions) {
    if (!evaluateValues(condition, request.headers.get(condition.key), 'any')) return false
  }
  return true
}

export interface MatchCheck {
  passed: boolean
  method: boolean
  host: boolean
  path: boolean
  query: boolean
  header: boolean
  body: boolean
  /** false 表示前序维度失败、Body 未评估，诊断不得据此生成 Body 失败项 */
  bodyEvaluated: boolean
}

export function checkRecord(compiled: CompiledMatchRecord, request: NormalizedRequest): MatchCheck {
  const method = methodMatches(compiled.method, request)
  if (!method) {
    return { passed: false, method, host: false, path: false, query: false, header: false, body: false, bodyEvaluated: false }
  }

  const host = hostMatches(compiled.hostPattern, request)
  if (!host) {
    return { passed: false, method, host, path: false, query: false, header: false, body: false, bodyEvaluated: false }
  }

  const path = compiled.testPath(request.path)
  if (!path) {
    return { passed: false, method, host, path, query: false, header: false, body: false, bodyEvaluated: false }
  }

  const query = testQuery(compiled, request)
  if (!query) {
    return { passed: false, method, host, path, query, header: false, body: false, bodyEvaluated: false }
  }

  const header = testHeaders(compiled, request)
  if (!header) {
    return { passed: false, method, host, path, query, header, body: false, bodyEvaluated: false }
  }

  const body = testBody(compiled.match.body, request)
  return {
    passed: body.passed, method, host, path, query, header,
    body: body.passed, bodyEvaluated: body.evaluated,
  }
}

/**
 * 命中扫描只需要真假：维度顺序与 `checkRecord` 完全一致，
 * 但不为每个候选构造维度对象与 Body 逐条结果。
 */
export function passesRecord(compiled: CompiledMatchRecord, request: NormalizedRequest): boolean {
  if (!methodMatches(compiled.method, request)) return false
  if (!hostMatches(compiled.hostPattern, request)) return false
  if (!compiled.testPath(request.path)) return false
  if (!testQuery(compiled, request)) return false
  if (!testHeaders(compiled, request)) return false
  return testBodyPassed(compiled.match.body, request)
}

// ---------------- 排序 ----------------

function compareCandidates(a: CompiledMatchRecord, b: CompiledMatchRecord): { order: number; ordering: MockMatchOrdering } {
  if (a.priority != null || b.priority != null) {
    if (a.priority == null) return { order: -1, ordering: 'manual-priority' }
    if (b.priority == null) return { order: 1, ordering: 'manual-priority' }
    if (a.priority !== b.priority) {
      return { order: a.priority > b.priority ? 1 : -1, ordering: 'manual-priority' }
    }
  }
  if (a.specificity !== b.specificity) {
    return { order: a.specificity > b.specificity ? 1 : -1, ordering: 'path-specificity' }
  }
  if (a.conditionCount !== b.conditionCount) {
    return { order: a.conditionCount > b.conditionCount ? 1 : -1, ordering: 'condition-count' }
  }
  if (a.updatedAt !== b.updatedAt) {
    return { order: a.updatedAt > b.updatedAt ? 1 : -1, ordering: 'updated-at' }
  }
  if (a.recordId !== b.recordId) {
    return { order: a.recordId < b.recordId ? 1 : -1, ordering: 'record-id' }
  }
  return { order: 0, ordering: 'record-id' }
}

export function findBestMatch(records: CompiledMatchRecord[], request: NormalizedRequest): MatchedCandidate | null {
  let best: CompiledMatchRecord | null = null
  // 同时记住第二名：排序依据是「第一名靠哪一维压过第二名」，而不是「它替换过谁」
  let runnerUp: CompiledMatchRecord | null = null

  for (const compiled of records) {
    if (!passesRecord(compiled, request)) continue
    if (best == null) {
      best = compiled
      continue
    }
    const compared = compareCandidates(compiled, best)
    if (compared.order > 0) {
      // 旧第一名此前赢过所有其他人，替换后自然是新的第二名
      runnerUp = best
      best = compiled
    } else if (runnerUp == null || compareCandidates(compiled, runnerUp).order > 0) {
      runnerUp = compiled
    }
  }

  if (best == null) return null
  // 只有一个候选时没有比较对象，沿用 record-id
  const ordering: MockMatchOrdering = runnerUp == null
    ? 'record-id'
    : compareCandidates(best, runnerUp).ordering
  return { compiled: best, ordering }
}

// ---------------- 命中解释 ----------------

function formatQueryActual(entry: NormalizedQueryValue | undefined): string {
  if (entry == null) return '(缺失)'
  if (entry.values.length === 0) return entry.hasEquals ? '' : '(无值)'
  return entry.values.join(', ')
}

function actualHeader(request: NormalizedRequest, name: string): string {
  const values = request.headers.get(name)
  return values == null ? '(缺失)' : values.join(', ')
}

/** 解释与判定共用「有效条件行」顺序：testBody 的 index 也按这份过滤后的列表计 */
function completeBodyConditions(match: MockMatchRule): MockBodyCondition[] {
  return match.body.conditions.filter(it => isBodyConditionComplete(it, match.body.mode))
}

function bodyExpectedOf(condition: MockBodyCondition, mode: MockBodyMode): string {
  if (mode === 'json') {
    const item = condition as { path: string; op: string; value: string }
    return item.op === 'exists' || item.op === 'notExists'
      ? `${item.path} ${item.op}`
      : `${item.path} ${item.op} ${item.value}`
  }
  if (mode === 'form') {
    const item = condition as { key: string; op: string; value: string }
    return item.op === 'exists' || item.op === 'notExists'
      ? `${item.key} ${item.op}`
      : `${item.key} ${item.op} ${item.value}`
  }
  const item = condition as { op: string; value: string }
  return `${item.op} ${item.value}`
}

/** JSON 路径取末端键名脱敏；表单键本身就是末端 */
function bodyLeafKey(key: string): string {
  const matched = /([A-Za-z_$][A-Za-z0-9_$-]*)$/.exec(String(key ?? ''))
  return matched?.[1] ?? key
}

function bodyActualOf(item: { key: string; actual?: string }): string | undefined {
  // 文本方式不回显正文；JSON/表单按末端键名脱敏并截断
  if (item.actual == null) return undefined
  const masked = maskValue(bodyLeafKey(item.key), item.actual)
  return masked.length > 200 ? masked.slice(0, 200) : masked
}

export function explainMatch(compiled: CompiledMatchRecord, request: NormalizedRequest,
  ordering: MockMatchOrdering, elapsedMs: number): MockMatchExplain {
  const match = compiled.match
  const check = checkRecord(compiled, request)
  const maxPerDimension = 20
  const conditions: MockExplainCondition[] = []
  let truncated = false

  if (match.query.mode === 'match') {
    const prepared = compiled.queryConditions
    const ignored = queryKeysOf(prepared).ignored
    const multiValue = match.query.multiValue === 'all' ? 'all' : 'any'
    prepared.slice(0, maxPerDimension).forEach((condition, index) => {
      const entry = request.query.get(condition.key)
      conditions.push({
        dimension: 'query',
        index,
        key: condition.key,
        op: condition.op,
        passed: ignored.has(condition.key) || evaluateCondition(condition, entry, multiValue),
        ignored: ignored.has(condition.key),
        expected: maskValue(condition.key, `${condition.key} ${condition.op} ${condition.value}`),
        actual: maskValue(condition.key, formatQueryActual(entry)),
      })
    })
    if (prepared.length > maxPerDimension) truncated = true
  }

  const headerPrepared = compiled.headerConditions
  headerPrepared.slice(0, maxPerDimension).forEach((condition, index) => {
    conditions.push({
      dimension: 'header',
      index,
      key: condition.key,
      op: condition.op,
      passed: evaluateValues(condition, request.headers.get(condition.key), 'any'),
      ignored: false,
      expected: maskValue(condition.key, `${condition.key} ${condition.op} ${condition.value}`),
      actual: maskValue(condition.key, actualHeader(request, condition.key)),
    })
  })
  if (headerPrepared.length > maxPerDimension) truncated = true

  const bodyResult = testBody(match.body, request)
  if (bodyResult.results.length > 0) {
    const bodyConditions = completeBodyConditions(match)
    bodyResult.results.slice(0, maxPerDimension).forEach(item => {
      const condition = bodyConditions[item.index]
      conditions.push({
        dimension: 'body',
        index: item.index,
        key: item.key,
        op: item.op as MockExplainCondition['op'],
        passed: item.passed,
        ignored: false,
        expected: condition == null ? item.op : bodyExpectedOf(condition, match.body.mode),
        actual: bodyActualOf(item),
      })
    })
    if (bodyResult.results.length > maxPerDimension) truncated = true
  }

  const dimensions: MockExplainDimension[] = [
    { dimension: 'method', passed: check.method },
    { dimension: 'host', passed: check.host },
    { dimension: 'path', passed: check.path },
    {
      dimension: 'query',
      passed: check.query,
      matchedCount: conditions.filter(it => it.dimension === 'query' && it.passed).length,
      totalCount: conditions.filter(it => it.dimension === 'query').length,
    },
    {
      dimension: 'header',
      passed: check.header,
      matchedCount: conditions.filter(it => it.dimension === 'header' && it.passed).length,
      totalCount: conditions.filter(it => it.dimension === 'header').length,
    },
    {
      dimension: 'body',
      passed: check.body,
      matchedCount: bodyResult.results.filter(it => it.passed).length,
      totalCount: bodyResult.results.length,
      reason: bodyResult.reason,
    },
  ]

  const derivation = match.derivation
  const autoIgnored = new Set(derivation?.autoIgnoredKeys ?? [])
  const ignoredKeys: MockExplainIgnoredKey[] = ignoredKeysOf(match.query.conditions).map(key => ({
    key,
    evidence: autoIgnored.has(key) ? (isSensitiveKey(key) ? 'E2' : 'E1') : 'manual',
  }))

  return {
    recordId: compiled.recordId,
    level: match.level,
    dimensions,
    conditions,
    ignoredKeys,
    ordering,
    elapsedMs,
    truncated,
  }
}

// ---------------- 未命中诊断（两阶段） ----------------

function sharedSegmentCount(a: string[], b: string[]): number {
  let shared = 0
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++
  return shared
}

/** 路径分段与其去重集合：诊断对每条候选都要用，请求侧一次算好，记录侧随编译结果缓存 */
interface PathProfile {
  segments: string[]
  unique: Set<string>
}

const PATH_PROFILES = new WeakMap<MockMatchRule, PathProfile>()

function pathProfileOf(path: string): PathProfile {
  const segments = pathSegments(path)
  return { segments, unique: new Set(segments) }
}

function recordPathProfile(match: MockMatchRule): PathProfile {
  const cached = PATH_PROFILES.get(match)
  if (cached != null) return cached
  const profile = pathProfileOf(match.path)
  PATH_PROFILES.set(match, profile)
  return profile
}

function pathSimilarity(a: PathProfile, aPath: string, b: PathProfile, bPath: string): number {
  const sa = a.segments
  const sb = b.segments
  if (sa.length === 0 || sb.length === 0) return aPath === bPath ? 1 : 0

  const shared = sharedSegmentCount(sa, sb)
  const prefixRatio = shared / Math.max(sa.length, sb.length)
  // 与原实现同一口径：交集按 a 侧出现次数计（a 里重复的分段各算一次），并集按两侧去重后的总量
  let intersection = 0
  for (const segment of sa) {
    if (b.unique.has(segment)) intersection++
  }
  let commonUnique = 0
  for (const segment of a.unique) {
    if (b.unique.has(segment)) commonUnique++
  }
  const union = a.unique.size + b.unique.size - commonUnique
  const jaccard = union === 0 ? 0 : intersection / union
  const first = sa[0] === sb[0] ? 1 : 0
  return 0.4 * first + 0.35 * prefixRatio + 0.25 * jaccard
}

function normalizedEditDistance(a: string, b: string): number {
  const left = a.slice(0, 512)
  const right = b.slice(0, 512)
  const max = Math.max(left.length, right.length)
  if (max === 0) return 0

  let previous = new Array(right.length + 1)
  let current = new Array(right.length + 1)
  for (let j = 0; j <= right.length; j++) previous[j] = j

  for (let i = 1; i <= left.length; i++) {
    current[0] = i
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
    }
    const swap = previous
    previous = current
    current = swap
  }
  return previous[right.length] / max
}

function failureSuggestion(dimension: MockMatchDimensionName): MockMissSuggestion {
  // Header 没有「忽略键」这个动作，建议必须落在用户能点的地方
  if (dimension === 'query') return 'ignore-key'
  if (dimension === 'method' || dimension === 'host' || dimension === 'path' || dimension === 'body'
    || dimension === 'header') return 'edit-record'
  return 'loosen'
}

/**
 * 逐维独立评估，不复用 `checkRecord` 的短路结果：那个函数在第一个失败维度就返回，
 * 后面的维度全是 false，照它生成失败项会把「根本没看」写成「不匹配」。
 */
function buildFailures(compiled: CompiledMatchRecord, request: NormalizedRequest): MockMissFailure[] {
  const match = compiled.match
  const failures: MockMissFailure[] = []

  if (!methodMatches(compiled.method, request)) {
    failures.push({
      dimension: 'method',
      expected: compiled.method,
      actual: request.method === '' ? MOCK_ANY_METHOD : request.method,
      suggestion: failureSuggestion('method'),
    })
  }
  if (!hostMatches(compiled.hostPattern, request)) {
    failures.push({
      dimension: 'host',
      expected: compiled.host,
      actual: request.host === '' ? '(空)' : request.host,
      suggestion: failureSuggestion('host'),
    })
  }
  if (!compiled.testPath(request.path)) {
    failures.push({
      dimension: 'path',
      expected: `${match.pathType} ${match.path}`,
      actual: request.path,
      suggestion: failureSuggestion('path'),
    })
  }
  if (match.query.mode === 'match' && !testQuery(compiled, request)) {
    const multiValue = match.query.multiValue === 'all' ? 'all' : 'any'
    const ignored = queryKeysOf(compiled.queryConditions).ignored
    const prepared = compiled.queryConditions
    const failed = prepared.find(condition => {
      if (ignored.has(condition.key)) return false
      return !evaluateCondition(condition, request.query.get(condition.key), multiValue)
    })
    if (failed != null) {
      failures.push({
        dimension: 'query',
        key: failed.key,
        expected: maskValue(failed.key, `${failed.key} ${failed.op} ${failed.value}`),
        actual: maskValue(failed.key, formatQueryActual(request.query.get(failed.key))),
        detail: 'conditionMismatch',
        suggestion: 'ignore-key',
      })
    } else {
      const declared = new Set(prepared.map(it => it.key))
      const extra = [...request.query.keys()].filter(key => !ignored.has(key) && !declared.has(key))
      failures.push({
        dimension: 'query',
        expected: '(不允许额外参数)',
        actual: extra.slice(0, 10).join(', '),
        detail: 'extraKeys',
        suggestion: 'loosen',
      })
    }
  }
  if (compiled.headerConditions.length > 0 && !testHeaders(compiled, request)) {
    const prepared = compiled.headerConditions
    const failed = prepared.find(condition =>
      !evaluateValues(condition, request.headers.get(condition.key), 'any'))
    if (failed != null) {
      failures.push({
        dimension: 'header',
        key: failed.key,
        expected: maskValue(failed.key, `${failed.key} ${failed.op} ${failed.value}`),
        actual: maskValue(failed.key, actualHeader(request, failed.key)),
        detail: 'conditionMismatch',
        suggestion: 'edit-record',
      })
    }
  }
  const bodyResult = testBody(match.body, request)
  if (bodyResult.evaluated && !bodyResult.passed) {
    if (bodyResult.reason === 'tooLarge') {
      failures.push({
        dimension: 'body',
        expected: '请求体 ≤1MB',
        actual: `${bodyResult.bytes} 字节`,
        detail: 'bodyOversize',
        suggestion: 'edit-record',
      })
    } else if (bodyResult.reason === 'unreadable') {
      failures.push({
        dimension: 'body',
        expected: '可解码文本',
        actual: '(不可读)',
        detail: 'bodyUnreadable',
        suggestion: 'edit-record',
      })
    } else if (bodyResult.reason === 'parseFailed') {
      failures.push({
        dimension: 'body',
        expected: '合法 JSON',
        actual: '(解析失败)',
        detail: 'bodyParseFailed',
        suggestion: 'edit-record',
      })
    } else {
      const failedIndex = bodyResult.results.findIndex(it => !it.passed)
      const failed = bodyResult.results[failedIndex]
      if (failed != null) {
        const condition = completeBodyConditions(match)[failedIndex]
        failures.push({
          dimension: 'body',
          key: failed.key,
          expected: condition == null ? failed.op : bodyExpectedOf(condition, match.body.mode),
          actual: bodyActualOf(failed) ?? '',
          detail: 'conditionMismatch',
          suggestion: 'edit-record',
        })
      }
    }
  }
  return failures
}

interface ScoredCandidate {
  compiled: CompiledMatchRecord
  score: number
}

// 诊断只取前 5 名，不必为整份候选集排序
const DIAGNOSE_TOP_LIMIT = 5

/** 按分数降序插入；同分时排在已有同分项之后，与稳定排序后截断的结果一致 */
function pushTopCandidate(list: ScoredCandidate[], candidate: ScoredCandidate) {
  let index = list.length
  while (index > 0 && list[index - 1].score < candidate.score) index--
  if (index >= DIAGNOSE_TOP_LIMIT) return
  list.splice(index, 0, candidate)
  if (list.length > DIAGNOSE_TOP_LIMIT) list.pop()
}

/**
 * 廉价评分：维度标记必须复刻 `checkRecord` 的短路顺序，前序维度失败时后续维度一律按 false 记分。
 * 评分只用 Path 相似度与前四个维度，因此这里不评估 Body——未命中诊断不必为每条候选解码请求体。
 */
function scoreCandidate(compiled: CompiledMatchRecord, request: NormalizedRequest,
  requestProfile: PathProfile): number {
  const method = methodMatches(compiled.method, request)
  const host = method && hostMatches(compiled.hostPattern, request)
  const path = host && compiled.testPath(request.path)
  const query = path && testQuery(compiled, request)
  const header = query && testHeaders(compiled, request)

  const similarity = pathSimilarity(recordPathProfile(compiled.match), compiled.match.path,
    requestProfile, request.path)
  let score = similarity * 0.4
  if (method) score += 0.2
  if (host) score += 0.15
  if (query) score += 0.15
  if (header) score += 0.1
  return Math.min(1, score)
}

/**
 * 两阶段：先用 Path 分段 + 维度通过数做廉价评分，
 * 只对少量高分候选计算编辑距离并物化失败原因。
 */
export function diagnoseMiss(records: CompiledMatchRecord[], request: NormalizedRequest): MockMissDiagnostic | null {
  if (records.length === 0) return null

  const top: ScoredCandidate[] = []
  // 请求路径只拆一次：每条候选的相似度都要用它，逐条重拆等于把同一份分段算了 N 遍
  const requestProfile = pathProfileOf(request.path)
  for (const compiled of records) {
    pushTopCandidate(top, { compiled, score: scoreCandidate(compiled, request, requestProfile) })
  }

  let best: ScoredCandidate | null = null
  for (const candidate of top) {
    const sourceSegments = recordPathProfile(candidate.compiled.match).segments
    const requestSegments = requestProfile.segments
    const shared = sharedSegmentCount(sourceSegments, requestSegments)
    const sharesFirstTwo = shared >= 2 || (sourceSegments.length < 2 && shared === sourceSegments.length)
    // 前两段就对上时无需再算编辑距离，短路掉这段 O(512²) 的 DP
    if (sharesFirstTwo
      || normalizedEditDistance(candidate.compiled.match.path, request.path) <= 0.35) {
      best = candidate
      break
    }
  }

  if (best == null) return null

  const failures = buildFailures(best.compiled, request)
  const suggestion = failures.find(it => it.dimension === 'query' || it.dimension === 'header')?.suggestion
    ?? 'edit-record'

  return {
    recordId: best.compiled.recordId,
    recordName: best.compiled.record.name || best.compiled.match.path,
    score: Number(best.score.toFixed(3)),
    failures,
    suggestion,
    candidateCount: records.length,
  }
}

// ---------------- 对外入口 ----------------

export function matchRecords(records: ProxyMock.MockRecord[], request: NormalizedRequest,
  options?: MatchRecordsOptions): { matched: boolean; record?: ProxyMock.MockRecord; recordId?: string; ordering?: MockMatchOrdering; explain?: MockMatchExplain; miss?: MockMissDiagnostic } {
  const compiled = (records ?? []).map(compileRecord).filter(it => it != null)
  const hit = findBestMatch(compiled, request)
  if (hit == null) {
    return { matched: false, miss: diagnoseMiss(compiled, request) ?? undefined }
  }

  const elapsedMs = options?.elapsedMs ?? 0
  return {
    matched: true,
    record: hit.compiled.record,
    recordId: hit.compiled.recordId,
    ordering: hit.ordering,
    explain: options?.explain
      ? explainMatch(hit.compiled, request, hit.ordering, elapsedMs)
      : undefined,
  }
}