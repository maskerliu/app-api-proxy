import { ProxyMock } from '@shared/proxy.models'
import type {
  MockBodyCondition, MockBodyMatch, MockBodyMode, MockHeaderCondition, MockMatchLevel, MockMatchOrdering,
  MockMatchRule, MockMatchSuggestion, MockQueryCondition, MockQueryMatch, MockQueryOperator,
} from '@shared/mock.models'
import {
  MOCK_ANY_METHOD, MOCK_BODY_FIELD_OPERATORS, MOCK_BODY_MODES, MOCK_BODY_TEXT_OPERATORS, MOCK_HIGH_RISK_KEYS,
  MOCK_METHODS, MOCK_MATCH_LEVELS, MOCK_PATH_TYPES, MOCK_QUERY_OPERATORS, MOCK_SEMANTIC_KEYS, createDefaultBodyMatch,
  createDefaultMatch, ignoredKeysOf, isValuelessOperator,
  levelOf, normalizeHost, ignoreRowsOf,
} from '@shared/mock.models'
import { normalizeBodyMatch, normalizeMatchRule } from '@shared/mock.validation'
import { parseLooseUrl, PLACEHOLDER_HOSTNAME } from '@shared/url'

// 匹配 Tab 的纯展示工具：档位切换、摘要与差异预览都在渲染层完成，
// 执行仍以服务端 Matcher 为准（保存后由服务端重新编译）。

export const MATCH_LEVELS = MOCK_MATCH_LEVELS
export const MATCH_METHODS = MOCK_METHODS
export const PATH_TYPES = MOCK_PATH_TYPES
export const QUERY_OPERATORS = MOCK_QUERY_OPERATORS
export const BODY_MODES = MOCK_BODY_MODES
export const BODY_TEXT_OPERATORS = MOCK_BODY_TEXT_OPERATORS
export const BODY_FIELD_OPERATORS = MOCK_BODY_FIELD_OPERATORS
export const RISK_KEYS = new Set<string>(MOCK_HIGH_RISK_KEYS)
export const SEMANTIC_KEYS = new Set<string>(MOCK_SEMANTIC_KEYS)

export interface MatchSummary {
  method: string
  host: string
  path: string
  level: MockMatchLevel
  ignoredKeys: string[]
  queryKeyCount: number
  headerKeyCount: number
}

export interface LevelPresetDiff {
  addedKeys: string[]
  removedKeys: string[]
  ignoredAdded: string[]
  ignoredRemoved: string[]
  allowExtraFrom: boolean
  allowExtraTo: boolean
  headersCleared: number
  pathChanged: boolean
  levelChanged: boolean
  empty: boolean
}

export interface LevelPresetPreview {
  level: MockMatchLevel
  match: MockMatchRule
  diff: LevelPresetDiff
  changed: boolean
  reason?: 'sourceMissing' | 'noChange'
}

export interface MatchTestSeed {
  method: string
  url: string
  headers?: Record<string, string>
}

export interface QuerySuggestion {
  key: string
  value: string
}

function safeUrl(url: string): URL | null {
  const value = String(url ?? '').trim()
  return value === '' ? null : parseLooseUrl(value)
}

export function pathOfUrl(url: string): string {
  return safeUrl(url)?.pathname ?? ''
}

export function hostOfUrl(url: string): string {
  const parsed = safeUrl(url)
  if (parsed == null || parsed.hostname === PLACEHOLDER_HOSTNAME) return ''
  return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname
}

/** 记录缺失 match 时，用录制来源补一份默认条件，保证匹配 Tab 可直接编辑 */
export function ensureRecordMatch(record: ProxyMock.MockRecord): MockMatchRule | null {
  if (record == null) return null
  if (record.match != null) return record.match

  const sourceUrl = record.source?.url ?? record.url ?? ''
  if (sourceUrl === '' && record.url == null) return null
  record.match = createDefaultMatch({
    method: record.source?.method,
    host: hostOfUrl(sourceUrl),
    path: pathOfUrl(sourceUrl || record.url || ''),
    source: 'manual',
  })
  return record.match
}

/** 老记录可能只有 `{mode:'ignore'}` 或没有 body：进匹配 Tab 前补齐目标结构，关闭状态也保留条件行 */
export function ensureBodyMatch(match: MockMatchRule | null | undefined): MockBodyMatch | null {
  if (match == null) return null
  match.body = normalizeBodyMatch(match.body)
  return match.body
}

export function summaryOf(record: ProxyMock.MockRecord): MatchSummary | null {
  const match = record?.match
  if (match == null) return null
  return {
    method: match.method === MOCK_ANY_METHOD ? MOCK_ANY_METHOD : match.method,
    host: normalizeHost(match.host),
    path: match.path,
    level: levelOf(match),
    ignoredKeys: [...ignoredKeysOf(match.query?.conditions ?? [])],
    queryKeyCount: match.query?.conditions?.length ?? 0,
    headerKeyCount: match.headers?.conditions?.length ?? 0,
  }
}

/** 列表/详情共用的一行摘要：`POST api.example.com /v1/orders · 标准 · 忽略 ts,sign` */
export function summaryText(record: ProxyMock.MockRecord, t: (key: string, params?: any) => string): string {
  const summary = summaryOf(record)
  if (summary == null) {
    return record?.url ?? t('mock.match.noMatchYet')
  }
  const parts: string[] = []
  if (summary.method !== MOCK_ANY_METHOD) parts.push(summary.method)
  if (summary.host !== '') parts.push(summary.host)
  parts.push(summary.path)
  parts.push(t(`mock.match.level.${summary.level}`))
  if (summary.ignoredKeys.length > 0) {
    parts.push(t('mock.match.summaryIgnored', { keys: summary.ignoredKeys.join(',') }))
  }
  return parts.join(' ')
}

// 无录制来源或来源 URL 解析不了才返回 null；有来源但没 Query 时返回空数组，两者语义不同
function queryConditionsFrom(sourceUrl: string): MockQueryCondition[] | null {
  const parsed = safeUrl(sourceUrl)
  if (parsed == null) return null
  const conditions: MockQueryCondition[] = []
  parsed.searchParams.forEach((value, key) => {
    conditions.push({ key, op: 'equals', value, source: 'recording' })
  })
  return conditions
}

function conditionKeys(match: MockMatchRule): Set<string> {
  // 忽略行只在「忽略/恢复参与匹配」两条文案里计，混进条件增删会把同一件事说两遍
  return new Set((match.query?.conditions ?? []).filter(it => it.op !== 'ignore').map(it => it.key))
}

function diffKeys(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter(it => !before.has(it)).sort()
}

/** 档位预设的唯一实现：切档预览与本地应用共用，服务端只按保存后的条件匹配，不再另算一份 */
export function previewLevel(level: MockMatchLevel, record: ProxyMock.MockRecord): LevelPresetPreview {
  const current = normalizeMatchRule(record?.match)
  const sourceUrl = record?.source?.url ?? record?.url ?? ''

  if (level === 'custom') {
    const next = normalizeMatchRule({ ...current, level: 'custom' })
    next.level = 'custom'
    return { level, match: next, diff: emptyDiff(), changed: current.level !== 'custom', reason: 'noChange' }
  }

  if (level === 'loose') {
    const next = normalizeMatchRule({
      ...current,
      // 宽松档连忽略行一起清空：mode 已经表示整个 Query 不参与，留行等于把同一件事说两遍
      query: { mode: 'ignore', conditions: [], allowExtra: true, multiValue: 'any' },
      headers: { conditions: [] },
      derivation: current.derivation == null ? undefined : { ...current.derivation, autoIgnoredKeys: [] },
    })
    next.level = 'loose'
    return { level, match: next, diff: diffOf(current, next), changed: true }
  }

  if (level === 'strict') {
    const fromSource = queryConditionsFrom(sourceUrl)
    if (fromSource == null) {
      return { level, match: current, diff: emptyDiff(), changed: false, reason: 'sourceMissing' }
    }
    const next = normalizeMatchRule({
      ...current,
      query: { mode: 'match', conditions: fromSource, allowExtra: false, multiValue: current.query.multiValue },
      headers: { conditions: current.headers.conditions },
      derivation: {
        source: 'manual',
        autoIgnoredKeys: [],
        suggestions: current.derivation?.suggestions ?? [],
        pathParameterized: current.derivation?.pathParameterized ?? false,
        analyzedAt: current.derivation?.analyzedAt ?? 0,
      },
    })
    next.level = 'strict'
    return { level, match: next, diff: diffOf(current, next), changed: true }
  }

  // standard
  const ignored = new Set([
    ...ignoredKeysOf(current.query.conditions),
    ...(current.derivation?.autoIgnoredKeys ?? []),
  ])
  const fromSource = queryConditionsFrom(sourceUrl)
  // 忽略行按 D2 留在原位，重建的只有取值行；名单时代的 ignoreKeys 整格跟着走，这里等价
  const ignoreRows = current.query.conditions.filter(it => it.op === 'ignore')
  const conditions = [...ignoreRows, ...(fromSource ?? current.query.conditions)
    .filter(it => it.op !== 'ignore' && !ignored.has(it.key))]
  const next = normalizeMatchRule({
    ...current,
    query: {
      // 标准档的语义是 Query 参与匹配、允许多余参数。来源里没有 Query 取值时条件表为空，
      // 若把 mode 落回 ignore，结构就成了宽松档，单选框和摘要都停在宽松，点「应用」看起来没生效。
      mode: 'match',
      conditions,
      allowExtra: true,
      multiValue: current.query.multiValue,
    },
    headers: { conditions: [] },
  })
  // 回填实际档位：Path 类型不是 exact/glob 时结构仍可能落回 custom，不能写死 standard
  next.level = levelOf(next)
  return { level, match: next, diff: diffOf(current, next), changed: true }
}

function emptyDiff(): LevelPresetDiff {
  return {
    addedKeys: [], removedKeys: [], ignoredAdded: [], ignoredRemoved: [],
    allowExtraFrom: true, allowExtraTo: true, headersCleared: 0, pathChanged: false,
    levelChanged: false, empty: true,
  }
}

function diffOf(before: MockMatchRule, after: MockMatchRule): LevelPresetDiff {
  const beforeKeys = conditionKeys(before)
  const afterKeys = conditionKeys(after)
  const beforeIgnored = new Set(ignoredKeysOf(before.query?.conditions ?? []))
  const afterIgnored = new Set(ignoredKeysOf(after.query?.conditions ?? []))
  const addedKeys = diffKeys(beforeKeys, afterKeys)
  const removedKeys = diffKeys(afterKeys, beforeKeys)
  const ignoredAdded = diffKeys(beforeIgnored, afterIgnored)
  const ignoredRemoved = diffKeys(afterIgnored, beforeIgnored)
  const allowExtraFrom = before.query?.allowExtra !== false
  const allowExtraTo = after.query?.allowExtra !== false
  const headersCleared = Math.max(0,
    (before.headers?.conditions?.length ?? 0) - (after.headers?.conditions?.length ?? 0))
  const pathChanged = before.path !== after.path || before.pathType !== after.pathType
  const levelChanged = before.level !== after.level

  return {
    addedKeys, removedKeys, ignoredAdded, ignoredRemoved,
    allowExtraFrom, allowExtraTo, headersCleared, pathChanged, levelChanged,
    empty: addedKeys.length === 0 && removedKeys.length === 0
      && ignoredAdded.length === 0 && ignoredRemoved.length === 0
      && allowExtraFrom === allowExtraTo && headersCleared === 0 && !pathChanged && !levelChanged,
  }
}

/** 档位预览的差异文案：一条改动一句，顺序固定为「加条件 → 删条件 → 忽略 → 恢复参与匹配 → 多值 → Header → Path」 */
export function diffLinesOf(preview: LevelPresetPreview | null, t: (key: string, params?: any) => string): string[] {
  if (preview == null || preview.reason === 'sourceMissing') return []
  const diff = preview.diff
  const lines: string[] = []
  if (diff.addedKeys.length > 0) lines.push(t('mock.match.diffAdd', { keys: diff.addedKeys.join(', ') }))
  if (diff.removedKeys.length > 0) lines.push(t('mock.match.diffRemove', { keys: diff.removedKeys.join(', ') }))
  if (diff.ignoredAdded.length > 0) lines.push(t('mock.match.diffIgnore', { keys: diff.ignoredAdded.join(', ') }))
  if (diff.ignoredRemoved.length > 0) {
    lines.push(t('mock.match.diffIgnoreRemove', { keys: diff.ignoredRemoved.join(', ') }))
  }
  if (diff.allowExtraFrom !== diff.allowExtraTo) {
    lines.push(t('mock.match.diffAllowExtra', { value: diff.allowExtraTo ? 'ON' : 'OFF' }))
  }
  if (diff.headersCleared > 0) lines.push(t('mock.match.diffHeaders', { count: diff.headersCleared }))
  if (diff.pathChanged) lines.push(t('mock.match.diffPath'))
  return lines
}

// 忽略键来源：自动分析写入 vs 建议待应用 vs 手动添加
export type IgnoreSource = 'auto' | 'suggestion' | 'manual'

export function ignoreSourceOf(match: MockMatchRule | null | undefined, key: string): IgnoreSource {
  const derivation = match?.derivation
  if ((derivation?.autoIgnoredKeys?.indexOf(key) ?? -1) >= 0) return 'auto'
  if (derivation?.suggestions?.some(it => it.key === key) === true) return 'suggestion'
  return 'manual'
}

// 档位应用与忽略写入两处都可能碰到整段缺失的老规则，补的是同一份空壳
function ensureQuery(match: MockMatchRule): MockQueryMatch {
  if (match.query == null) match.query = { mode: 'match', conditions: [], allowExtra: true, multiValue: 'any' }
  return match.query
}

/** 「+」加一行空条件：只插行、不动开关。空键名本来就不参与匹配，Query 参数关掉时新行跟着整块置灰才对得上；
 *  面板头现在只有这一枚「+」，Query 与 Header 都从它出发，加 Header 行更不该被顺带拨动 Query 的开关 */
export function addQueryCondition(match: MockMatchRule): MockQueryCondition {
  const query = ensureQuery(match)
  const condition: MockQueryCondition = { key: '', op: 'equals', value: '', source: 'manual' }
  // 新行插在顶部：条件之间是 AND，顺序无语义，排在最前才和「展开后第一眼就是它」对得上
  query.conditions.unshift(condition)
  return condition
}

/** 点录制里的键值对补条件：这是明确要按它匹配，「Query 参数参与匹配」随之拨到开 */
export function applyQuerySuggestion(match: MockMatchRule, item: QuerySuggestion): MockQueryCondition {
  const condition = addQueryCondition(match)
  condition.key = item.key
  condition.value = item.value
  match.query.mode = 'match'
  return condition
}

/**
 * 把分析算出的自动忽略键落成忽略行：并表后「哪些键被忽略」只从条件表派生，
 * derivation.autoIgnoredKeys 本身不改变匹配。取值行留着不删——忽略行优先，命中即跳过，
 * 所以 ✕ 撤销摘掉的是那一行，底下被压住的取值行原地复原。
 */
export function applyAutoIgnoredKeys(match: MockMatchRule, keys: string[] | undefined): void {
  const query = ensureQuery(match)
  // 只补缺的、接在末尾：与手动加行同一口径（都 push 在末尾），手动键的次序不会被分析结果打乱
  query.conditions.push(...ignoreRowsOf(keys, query.conditions, 'manual'))
}

/** 稳定性面板的建议行：Path 参数化另有自己的区块；E3/E4 已落成忽略行的不再摆出来，点它没有可发生的变化 */
export function stabilitySuggestionsOf(match: MockMatchRule | null | undefined): MockMatchSuggestion[] {
  const ignored = new Set(ignoredKeysOf(match?.query?.conditions ?? []))
  return (match?.derivation?.suggestions ?? []).filter(it => it.reason !== 'pathParameterizable'
    && (it.evidence === 'E5' || !ignored.has(it.key)))
}

// 一行放不下太多，且首屏能点到的键才是有用的键；超出部分仍可走「+」手输
const QUERY_SUGGEST_LIMIT = 8

/** 录制来源里尚未进条件的 Query 键值对：一键补条件用，已忽略的键不推荐，否则会和忽略状态自相矛盾 */
export function querySuggestionsOf(record: ProxyMock.MockRecord,
  match: MockMatchRule | null | undefined): QuerySuggestion[] {
  const fromSource = queryConditionsFrom(record?.source?.url ?? record?.url ?? '')
  if (fromSource == null) return []

  // 忽略行也是条件表里的行，键名一样在这里出现，不必另算一格
  const used = new Set((match?.query?.conditions ?? []).map(it => it.key))
  const result: QuerySuggestion[] = []
  for (const it of fromSource) {
    // 同名键的第二个值不该再出现一次，queryConditionsFrom 按出现顺序给的是首个值
    if (used.has(it.key) || result.some(s => s.key === it.key)) continue
    result.push({ key: it.key, value: it.value })
    if (result.length >= QUERY_SUGGEST_LIMIT) break
  }
  return result
}

export type ConditionLocation = 'query' | 'header'

/** 合表后的一行视图模型：底层仍是 query.conditions 与 headers.conditions 两个数组，location 只决定读写哪一个 */
export interface ConditionRow {
  location: ConditionLocation
  condition: MockQueryCondition | MockHeaderCondition
  /** 两种「不参与」都要置灰：Query 参数整段关掉时每一行都不参与；参与时忽略行连同被它压住的那个同键取值行都不参与 */
  inert: boolean
}

export function conditionRowsOf(match: MockMatchRule | null | undefined): ConditionRow[] {
  if (match == null) return []
  const query = match.query
  const inertAll = query?.mode === 'ignore'
  const ignored = new Set(ignoredKeysOf(query?.conditions ?? []))
  const queryRows = (query?.conditions ?? []).map(condition => ({
    location: 'query' as ConditionLocation, condition, inert: inertAll || ignored.has(condition.key),
  }))
  const headerRows = (match.headers?.conditions ?? []).map(condition => ({
    location: 'header' as ConditionLocation, condition, inert: false,
  }))
  return [...queryRows, ...headerRows]
}

// 只有键名的载体不同：Query 条件用 key，Header 条件用 name
export function conditionName(row: ConditionRow): string {
  return row.location === 'query'
    ? (row.condition as MockQueryCondition).key
    : (row.condition as MockHeaderCondition).name
}

export function setConditionName(row: ConditionRow, value: string): void {
  if (row.location === 'query') (row.condition as MockQueryCondition).key = value
  else (row.condition as MockHeaderCondition).name = value
}

/** 切换位置即把整行搬到另一个数组：op/value/来源原样带走，落在新组的开头 */
export function relocateCondition(match: MockMatchRule, row: ConditionRow, next: ConditionLocation): void {
  if (next === row.location) return
  const name = conditionName(row)
  const { op, value, ignoreCase, source } = row.condition
  removeCondition(match, row)
  if (next === 'query') match.query.conditions.unshift({ key: name, op, value, ignoreCase, source })
  else match.headers.conditions.unshift({ name, op, value, ignoreCase, source })
}

/**
 * 摘掉忽略行时把这个键从 derivation.autoIgnoredKeys 里一并抹掉：那份名单本身不参与匹配，
 * 但 standard 档重建条件时拿的是「行上的忽略 ∪ 名单」，不抹就是界面上取消了忽略、下次切档又自己捞回来。
 * 条件表的 ✕ 与稳定性面板的 ✕ 共用这一颗，两处才算同一件事。
 */
function dropAutoIgnoredKey(match: MockMatchRule, key: string): void {
  const auto = match.derivation?.autoIgnoredKeys
  if (auto == null) return
  const index = auto.indexOf(key)
  if (index >= 0) auto.splice(index, 1)
}

// 两个数组的元素类型不同，先同宽成 A|B 再按对象身份定位，否则 indexOf 的参数会被推成交集
export function removeCondition(match: MockMatchRule, row: ConditionRow): void {
  const list: Array<MockQueryCondition | MockHeaderCondition> = row.location === 'query'
    ? match.query.conditions
    : match.headers.conditions
  const index = list.indexOf(row.condition)
  if (index < 0) return
  list.splice(index, 1)
  // 只有 Query 的忽略行与名单有关；搬到 Header 的那一行同理——它已经不在 Query 的忽略集里了，留名单里才是漏账
  if (row.location === 'query' && (row.condition as MockQueryCondition).op === 'ignore') {
    dropAutoIgnoredKey(match, conditionName(row))
  }
}

export function addHeaderCondition(match: MockMatchRule, name: string = ''): MockHeaderCondition {
  if (match.headers == null) match.headers = { conditions: [] }
  const condition: MockHeaderCondition = { name, op: 'equals', value: '', source: 'manual' }
  // 与 addQueryCondition 同款：合表后两类新行都落在列表开头，切换位置也才有同一归宿
  match.headers.conditions.unshift(condition)
  return condition
}

/** 新增行默认运算符：文本 `contains`、JSON/表单 `equals`（与查询条件表同一套控件与间距） */
export function addBodyCondition(match: MockMatchRule): MockBodyCondition {
  const body = match.body ?? (match.body = createDefaultBodyMatch())
  const condition: MockBodyCondition = body.mode === 'json'
    ? { path: '', op: 'equals', value: '' }
    : body.mode === 'form'
      ? { key: '', op: 'equals', value: '' }
      : { op: 'contains', value: '' }
  body.conditions.unshift(condition)
  return condition
}

export function removeBodyCondition(match: MockMatchRule, condition: MockBodyCondition): void {
  const conditions = match.body?.conditions
  if (conditions == null) return
  const index = conditions.indexOf(condition)
  if (index >= 0) conditions.splice(index, 1)
}

/** 切换方式即清空旧行：三种方式的行结构不同，留着只会让判定读到上一个方式的字段 */
export function switchBodyMode(match: MockMatchRule, mode: MockBodyMode): void {
  const body = match.body ?? (match.body = createDefaultBodyMatch())
  if (body.mode === mode) return
  body.mode = mode
  body.conditions = []
}

export function bodyOperatorKeys(mode: MockBodyMode): readonly string[] {
  return mode === 'text' ? BODY_TEXT_OPERATORS : BODY_FIELD_OPERATORS
}

export function bodyOperatorNeedsValue(op: string): boolean {
  return op !== 'exists' && op !== 'notExists'
}

export function bodyKeyOf(condition: MockBodyCondition, mode: MockBodyMode): string {
  if (mode === 'json') return (condition as { path?: string }).path ?? ''
  if (mode === 'form') return (condition as { key?: string }).key ?? ''
  return ''
}

export function setBodyKey(condition: MockBodyCondition, mode: MockBodyMode, value: string): void {
  if (mode === 'json') (condition as { path: string }).path = value
  else if (mode === 'form') (condition as { key: string }).key = value
}

/**
 * 忽略行的唯一单行写入点：未命中面板的「忽略该参数」与手动加行都从这里进，同键已有忽略行时不重复插。
 * 稳定性面板的批量键走 `applyAutoIgnoredKeys`——那颗追加到末尾（一批键插顶部会打乱手动行的次序），
 * 这一颗插到顶部（要和「展开后第一眼就是它」对上）。
 * 只有 Query 一条路径：Header 侧本期没有忽略语义，界面不给这一档运算符。
 */
export function addIgnoreRow(match: MockMatchRule, key: string): boolean {
  const query = ensureQuery(match)
  const rows = ignoreRowsOf([key], query.conditions, 'manual')
  if (rows.length === 0) return false
  query.conditions.unshift(...rows)
  return true
}

/**
 * 「取消忽略」的删除侧：只摘该键的忽略行，同键的取值行原地复原——并表前名单删掉即条件复原，
 * 这份语义靠「两种行本来就分着躺」才留得住，删成「按键删光所有行」就把取值条件一起删了。
 */
export function removeIgnoreRow(match: MockMatchRule, key: string): boolean {
  const rows = match?.query?.conditions
  if (rows == null) return false
  // 倒序摘干净同键的每一行忽略：外部包或手改 JSON 可以留下重复行，只摘第一条会让「取消忽略」看着没反应
  let removed = false
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].op === 'ignore' && rows[i].key === key) {
      rows.splice(i, 1)
      removed = true
    }
  }
  // 按键取消忽略要的是「这枚键不再被忽略」，所以没行可删也抹账，不留一份下次切到 standard 档会捞回来的名单
  dropAutoIgnoredKey(match, key)
  return removed
}

/**
 * 运算符下拉按参数位置分流：忽略档只给 Query 行。
 * 行上已经带着忽略时仍把它列回选项——从 Query 搬到 Header 的那一行否则显示成空白格，
 * 用户看不见是哪一行的哪一格让保存失败，也改不掉它。
 */
export function operatorKeysFor(location: ConditionLocation, current?: MockQueryOperator): MockQueryOperator[] {
  if (location === 'query' || current === 'ignore') return [...QUERY_OPERATORS]
  return QUERY_OPERATORS.filter(it => it !== 'ignore')
}

export function operatorNeedsValue(op: MockQueryOperator): boolean {
  return !isValuelessOperator(op)
}

/** 测试匹配默认填充录制时的 Method + URL */
export function testSeedOf(record: ProxyMock.MockRecord): MatchTestSeed {
  const url = record?.source?.url ?? record?.url ?? ''
  const method = record?.source?.method ?? record?.match?.method ?? MOCK_ANY_METHOD
  return { method, url, headers: record?.source?.headers as Record<string, string> }
}

export function orderingLabelKey(ordering: MockMatchOrdering): string {
  const known: MockMatchOrdering[] = ['manual-priority', 'path-specificity', 'condition-count', 'updated-at', 'record-id']
  return known.indexOf(ordering) >= 0 ? `mock.ordering.${ordering}` : 'mock.ordering.updated-at'
}