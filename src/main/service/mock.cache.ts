import { inject, injectable } from 'inversify'
import { createHash } from 'crypto'
import type { ProxyMock } from '@shared/proxy.models'
import type {
  MockLimitState, MockMatchExplain, MockMatchOrdering, MockMatchWarning, MockMissDiagnostic,
} from '@shared/mock.models'
import {
  MOCK_ANY_METHOD, hasBodyConditions, ignoredKeysOf, normalizeHost, recordLimitState,
} from '@shared/mock.models'
import { normalizeMockRecord } from '@shared/mock.validation'
import { parseLooseUrl, splitHostPort, stripTrailingSlash } from '@shared/url'
import { IOC_TYPES } from '../constants'
import { MockRecordChangeEvent, MockRepo } from '../repository/mock.repo'
import type { MockRecordSummary } from '../repository/mock.docs'
import { detectMatchWarnings } from './mock.conflict'
import { MEMO_CAPACITY, shouldRebuildSnapshot } from './mock.cache.policy'
import {
  CompiledMatchRecord, MatcherRequestInput, NormalizedRequest, compileRecord, diagnoseMiss,
  explainMatch, findBestMatch, normalizeRequest,
} from './mock.matcher'

// 匹配快照与响应缓存分离：快照只保留 match 相关字段，响应按需回源

// 单测直接跑源码时没有 webpack 的 __DEV__ 注入，这里做一次安全取值
const DEV = typeof __DEV__ !== 'undefined' && __DEV__

const RESPONSE_MAX_BYTES = 64 * 1024 * 1024
const RESPONSE_MAX_ENTRIES = 2000
const RESPONSE_SKIP_BYTES = 2 * 1024 * 1024

const EMPTY_RESPONSE: ProxyMock.MockResponseDef = {
  statusCode: 200, headers: {}, body: '', bodyType: 'json', delayMs: 0,
}

interface MemoEntry {
  matched: boolean
  recordId?: string | null
  ordering?: MockMatchOrdering
  degraded?: boolean
  miss?: MockMissDiagnostic
}

interface RuleSnapshot {
  ruleId: string
  version: number
  baselineCount: number
  exactPathMap: Map<string, CompiledMatchRecord[]>
  candidates: CandidateIndex
  all: CompiledMatchRecord[]
  byId: Map<string, CompiledMatchRecord>
  ids: Set<string>
  // 迁移未完成或历史记录缺少 match 时的 URL 兜底
  unmigrated: Map<string, ProxyMock.MockRecord>
  headerNames: Set<string>
  /** 任一记录参与 Body 判定即为真；为真时 memo 键才追加请求体摘要 */
  hasBodyConditions: boolean
  memo: Map<string, MemoEntry>
  // 冲突扫描需要包含停用/无效记录，因此单独保留轻量记录
  records: Map<string, ProxyMock.MockRecord>
  warningVersion: number
  warnings: MockMatchWarning[]
  compiledAt: number
}

export interface CacheMatchOptions {
  explain?: boolean
}

export interface CacheMatchResult {
  matched: boolean
  recordId?: string | null
  record?: ProxyMock.MockRecord
  ordering?: MockMatchOrdering
  degraded?: boolean
  explain?: MockMatchExplain
  miss?: MockMissDiagnostic
  elapsedMs: number
}

export interface MockCacheStats {
  compiledBuilds: number
  incrementalUpserts: number
  memoHits: number
  memoMisses: number
  responseHits: number
  responseMisses: number
  responseSkipped: number
  hitWithIgnoredKeys: number
  snapshotCount: number
}

function now(): number {
  return Number(performance.now())
}

function urlKey(url: string): string {
  const parsed = parseLooseUrl(url)
  if (parsed == null) return String(url ?? '')
  return `${parsed.pathname}${parsed.search}`
}

// ---------------- 候选索引 ----------------
// 非 exact 规则按「方法 / Host / 路径首段」分桶。无法静态收窄的维度落到通配桶，
// 查询时把通配桶一并取回，候选集合始终是旧「全量扫描」的超集，最终仍由 findBestMatch 判定。

export interface CandidateIndex {
  buckets: Map<string, CompiledMatchRecord[]>
  // recordId → 桶键，增量删除时不必重算分桶规则
  keys: Map<string, string>
}

const ANY_SEGMENT = '*'
const ANY_HOST = 'h:'
const WILDCARD_HOST = 'h:*'

export function createCandidateIndex(): CandidateIndex {
  return { buckets: new Map(), keys: new Map() }
}

function firstSegmentOf(path: string): string {
  const start = String(path ?? '').indexOf('/')
  if (start < 0) return ''
  const end = String(path).indexOf('/', start + 1)
  return end < 0 ? String(path).slice(start + 1) : String(path).slice(start + 1, end)
}

/** 只有完全字面的首段才能作为桶键；根路径、通配、正则一律走通配桶 */
function segmentKeyOf(compiled: CompiledMatchRecord): string {
  const path = String(compiled.match.path ?? '')
  if (compiled.pathType === 'regex' || !path.startsWith('/')) return ANY_SEGMENT
  const segment = firstSegmentOf(path)
  if (segment === '') return ANY_SEGMENT
  // glob 的 * 会跨段、? 只匹配单个字符、\ 是转义，首段含这些都收不窄
  if (compiled.pathType === 'glob'
    && (segment.includes('*') || segment.includes('?') || segment.includes('\\'))) {
    return ANY_SEGMENT
  }
  // 桶键统一小写：pathIgnoreCase 两种取值都落在同一桶，判定交给 checkRecord
  return segment.toLowerCase()
}

function hostKeyOf(compiled: CompiledMatchRecord): string {
  const host = String(compiled.host ?? '')
  if (host === '') return ANY_HOST
  if (host.includes('*')) return WILDCARD_HOST
  const parsed = splitHostPort(normalizeHost(host))
  return parsed.port == null ? `h:${parsed.host}` : `h:${parsed.host}:${parsed.port}`
}

function bucketKeyOf(compiled: CompiledMatchRecord): string {
  const method = compiled.method === '' ? MOCK_ANY_METHOD : compiled.method
  return `${method}|${hostKeyOf(compiled)}|${segmentKeyOf(compiled)}`
}

export function indexCandidate(index: CandidateIndex, compiled: CompiledMatchRecord) {
  const key = bucketKeyOf(compiled)
  const list = index.buckets.get(key) ?? []
  list.push(compiled)
  index.buckets.set(key, list)
  index.keys.set(compiled.recordId, key)
}

export function unindexCandidate(index: CandidateIndex, recordId: string) {
  const key = index.keys.get(recordId)
  if (key == null) return
  index.keys.delete(recordId)
  const list = index.buckets.get(key)
  if (list == null) return
  const next = list.filter(it => it.recordId !== recordId)
  if (next.length === 0) index.buckets.delete(key)
  else index.buckets.set(key, next)
}

export interface CandidateQuery {
  method: string
  host: string
  port: number | null
  path: string
}

function lookupKeys(path: string): string[] {
  const stripped = stripTrailingSlash(path, true)
  const values = stripped === path ? [path] : [path, stripped]
  // 只对补小写前已存在的键加小写版本，去重与顺序与原实现一致
  const size = values.length
  for (let i = 0; i < size; i++) {
    const lower = values[i].toLowerCase()
    if (!values.includes(lower)) values.push(lower)
  }
  return values
}

function pushUnique(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value)
}

function collectCandidates(list: CompiledMatchRecord[] | undefined,
  result: CompiledMatchRecord[], seen: Set<string>): void {
  for (const compiled of list ?? []) {
    if (seen.has(compiled.recordId)) continue
    seen.add(compiled.recordId)
    result.push(compiled)
  }
}

export function queryCandidates(index: CandidateIndex, exactPathMap: Map<string, CompiledMatchRecord[]>,
  request: CandidateQuery): CompiledMatchRecord[] {
  const result: CompiledMatchRecord[] = []
  const seen = new Set<string>()

  for (const key of lookupKeys(request.path)) collectCandidates(exactPathMap.get(key), result, seen)

  // 规则全部是 exact 时没有非精确桶，不必再拼一遍通配键做十几次空查表
  if (index.buckets.size === 0) return result

  // 各维度先去重再遍历：同一请求里这些键最多出现一次，避免每个请求新建一串临时 Set
  const segment = firstSegmentOf(request.path).toLowerCase()
  const segments: string[] = []
  pushUnique(segments, segment === '' ? ANY_SEGMENT : segment)
  pushUnique(segments, ANY_SEGMENT)

  const hosts: string[] = []
  pushUnique(hosts, `h:${request.host}:${request.port ?? ''}`)
  pushUnique(hosts, `h:${request.host}`)
  pushUnique(hosts, ANY_HOST)
  pushUnique(hosts, WILDCARD_HOST)

  const methods: string[] = []
  pushUnique(methods, request.method)
  pushUnique(methods, MOCK_ANY_METHOD)

  // 带端口与不带端口各占一桶；再补「任意 Host」「通配 Host」两个兜底桶
  for (const method of methods) {
    for (const host of hosts) {
      for (const seg of segments) {
        collectCandidates(index.buckets.get(`${method}|${host}|${seg}`), result, seen)
      }
    }
  }
  return result
}

function estimateBytes(record: ProxyMock.MockRecord): number {
  const response = record.response
  const bodyBytes = Buffer.byteLength(response?.body ?? '')
  const headerBytes = Buffer.byteLength(JSON.stringify(response?.headers ?? {}))
  const variantBytes = (record.variants ?? [])
    .reduce((sum, it) => sum + Buffer.byteLength(it?.body ?? ''), 0)
  return bodyBytes + headerBytes + variantBytes + 256
}

@injectable()
export class MockCache {

  @inject(IOC_TYPES.MockRepo)
  private mockRepo: MockRepo

  private snapshots = new Map<string, RuleSnapshot>()
  private loading = new Map<string, Promise<RuleSnapshot>>()
  // 每次失效自增；加载中的快照只有在代次未变时才允许回填，避免把旧数据写回缓存
  private epoch = 0
  private responseCache = new Map<string, { record: ProxyMock.MockRecord; bytes: number }>()
  private responseBytes = 0
  private stats = {
    compiledBuilds: 0,
    incrementalUpserts: 0,
    memoHits: 0,
    memoMisses: 0,
    responseHits: 0,
    responseMisses: 0,
    responseSkipped: 0,
    hitWithIgnoredKeys: 0,
  }

  private initialized = false

  public init() {
    // 服务可能随配置变更多次 start，重复订阅会让同一事件被处理多次
    if (this.initialized) return
    this.initialized = true
    this.mockRepo.onRecordChanged(event => this.onRecordChanged(event))
  }

  public async match(ruleId: string, input: MatcherRequestInput,
    options?: CacheMatchOptions): Promise<CacheMatchResult> {
    const started = now()
    if (ruleId == null) return { matched: false, elapsedMs: 0 }

    const snapshot = await this.ensureSnapshot(ruleId)
    const request = normalizeRequest(input)
    const memoKey = this.memoKey(snapshot, request)

    if (options?.explain !== true) {
      const memo = snapshot.memo.get(memoKey)
      if (memo != null) {
        snapshot.memo.delete(memoKey)
        snapshot.memo.set(memoKey, memo)
        this.stats.memoHits++
        return { ...memo, elapsedMs: Number((now() - started).toFixed(3)) }
      }
      this.stats.memoMisses++
    }

    const candidates = queryCandidates(snapshot.candidates, snapshot.exactPathMap, request)
    const hit = findBestMatch(candidates, request)
    const elapsedMs = Number((now() - started).toFixed(3))

    if (hit != null) {
      const ignoredKeys = ignoredKeysOf(hit.compiled.queryConditions)
      if (ignoredKeys.length > 0) this.stats.hitWithIgnoredKeys++
      const result: CacheMatchResult = {
        matched: true,
        recordId: hit.compiled.recordId,
        ordering: hit.ordering,
        degraded: false,
        explain: options?.explain === true
          ? explainMatch(hit.compiled, request, hit.ordering, elapsedMs)
          : undefined,
        elapsedMs,
      }
      this.storeMemo(snapshot, memoKey, result)
      return result
    }

    // 迁移未完成：未编译记录按录制 URL 兜底，必须标记 degraded
    const fallback = this.findUnmigrated(snapshot, input.url)
    if (fallback != null) {
      const result: CacheMatchResult = {
        matched: true,
        recordId: fallback.id,
        record: fallback,
        degraded: true,
        elapsedMs,
      }
      this.storeMemo(snapshot, memoKey, result)
      return result
    }

    const miss = diagnoseMiss(snapshot.all, request) ?? undefined
    const result: CacheMatchResult = { matched: false, miss, elapsedMs }
    this.storeMemo(snapshot, memoKey, result)
    return result
  }

  public async getCompiled(ruleId: string): Promise<RuleSnapshot> {
    return this.ensureSnapshot(ruleId)
  }

  public async getLimitState(ruleId: string): Promise<MockLimitState> {
    const snapshot = await this.ensureSnapshot(ruleId)
    return recordLimitState(snapshot.ids.size)
  }

  /** 冲突提示按快照版本懒计算；只提示不自动禁用 */
  public async getWarnings(ruleId: string): Promise<MockMatchWarning[]> {
    if (ruleId == null) return []
    const started = DEV ? now() : 0
    const snapshot = await this.ensureSnapshot(ruleId)
    if (snapshot.warningVersion !== snapshot.version) {
      snapshot.warnings = detectMatchWarnings([...snapshot.records.values()])
      snapshot.warningVersion = snapshot.version
      if (DEV) {
        const elapsed = Number((now() - started).toFixed(1))
        console.debug(`[mock] detectWarnings rule=${ruleId} records=${snapshot.records.size} warnings=${snapshot.warnings.length} ${elapsed}ms`)
      }
    }
    return snapshot.warnings
  }

  public upsert(record: ProxyMock.MockRecord) {
    if (record?.ruleId == null || record.id == null) return
    // 保存后响应体可能已变化，必须让下一次命中回源
    this.invalidateResponse(record.id)

    const snapshot = this.snapshots.get(record.ruleId)
    if (snapshot == null) return

    this.removeCompiled(snapshot, record.id)
    this.dropUnmigrated(snapshot, record.id)
    snapshot.ids.add(record.id)
    this.stats.incrementalUpserts++

    const nextCount = snapshot.ids.size
    if (shouldRebuildSnapshot(snapshot.baselineCount, nextCount)) {
      // 记录规模变化超过 10% 时交给下一次请求全量重建，避免增量维护成本超过重建
      this.invalidate(record.ruleId)
      return
    }

    this.addRecord(snapshot, record)
    snapshot.version++
    snapshot.memo.clear()
  }

  public remove(ruleId: string | null | undefined, recordId: string) {
    this.invalidateResponse(recordId)
    if (ruleId == null) return
    const snapshot = this.snapshots.get(ruleId)
    if (snapshot == null) return

    this.removeCompiled(snapshot, recordId)
    this.dropUnmigrated(snapshot, recordId)
    snapshot.ids.delete(recordId)
    snapshot.version++
    snapshot.memo.clear()
  }

  public invalidate(ruleId: string | null | undefined) {
    if (ruleId == null) return
    this.epoch++
    this.snapshots.delete(ruleId)
    this.invalidateResponsesOfRule(ruleId)
  }

  public invalidateAll() {
    this.epoch++
    this.snapshots.clear()
    this.loading.clear()
    this.responseCache.clear()
    this.responseBytes = 0
  }

  public async getRecordForResponse(ruleId: string, recordId: string | null | undefined): Promise<ProxyMock.MockRecord | null> {
    if (recordId == null) return null
    const cached = this.responseCache.get(recordId)
    if (cached != null) {
      this.responseCache.delete(recordId)
      this.responseCache.set(recordId, cached)
      this.stats.responseHits++
      return cached.record
    }

    this.stats.responseMisses++
    const record = await this.mockRepo.getRecordById(recordId)
    if (record == null) return null

    const bytes = estimateBytes(record)
    if (bytes > RESPONSE_SKIP_BYTES) {
      // 单条超大响应不进入缓存，直接回源，避免内存被单条记录拖垮
      this.stats.responseSkipped++
      return record
    }

    this.putResponse(record, bytes)
    return record
  }

  public invalidateResponse(recordId: string) {
    if (recordId == null) return
    const cached = this.responseCache.get(recordId)
    if (cached == null) return
    this.responseCache.delete(recordId)
    this.responseBytes -= cached.bytes
  }

  public getStats(): MockCacheStats {
    return { ...this.stats, snapshotCount: this.snapshots.size }
  }

  private onRecordChanged(event: MockRecordChangeEvent) {
    if (event?.type === 'reset') {
      this.invalidateAll()
      return
    }
    // 批量写（导入）按批作废整个场景：逐条 upsert 会把同一份快照编译 N 遍，
    // 而导入的条目本身不要求立刻参与命中——下一次 ensureSnapshot 整体重建
    if (event?.type === 'invalidate') {
      if (event.ruleId != null) this.invalidate(event.ruleId)
      return
    }
    if (event?.type === 'upsert' && event.record != null) {
      this.upsert(event.record)
      return
    }
    if (event?.type === 'remove') {
      if (event.recordId == null) {
        this.invalidate(event.ruleId)
        return
      }
      this.remove(event.ruleId, event.recordId)
    }
  }

  private async ensureSnapshot(ruleId: string): Promise<RuleSnapshot> {
    const existing = this.snapshots.get(ruleId)
    if (existing != null) return existing

    let loading = this.loading.get(ruleId)
    if (loading == null) {
      loading = this.loadSnapshot(ruleId)
      this.loading.set(ruleId, loading)
      loading.finally(() => this.loading.delete(ruleId)).catch(() => { })
    }
    return loading
  }

  private async loadSnapshot(ruleId: string): Promise<RuleSnapshot> {
    const started = DEV ? now() : 0
    const epoch = this.epoch
    const summaries = await this.mockRepo.listRecordSummaries(ruleId)
    const snapshot = this.createSnapshot(ruleId, summaries.length)
    for (const summary of summaries) {
      snapshot.ids.add(summary._id)
      this.addSummary(snapshot, summary)
    }
    // 加载期间若发生过失效，绝不能把这份旧快照写回；当前请求继续用返回值，下次重新加载
    if (epoch === this.epoch) this.snapshots.set(ruleId, snapshot)
    this.stats.compiledBuilds++
    if (DEV) {
      const elapsed = Number((now() - started).toFixed(1))
      console.debug(`[mock] loadSnapshot rule=${ruleId} records=${summaries.length} compiled=${snapshot.all.length} ${elapsed}ms`)
    }
    return snapshot
  }

  private createSnapshot(ruleId: string, count: number): RuleSnapshot {
    return {
      ruleId,
      version: 0,
      baselineCount: count,
      exactPathMap: new Map(),
      candidates: createCandidateIndex(),
      all: [],
      byId: new Map(),
      ids: new Set(),
      unmigrated: new Map(),
      headerNames: new Set(),
      hasBodyConditions: false,
      memo: new Map(),
      records: new Map(),
      warningVersion: -1,
      warnings: [],
      compiledAt: Date.now(),
    }
  }

  private addSummary(snapshot: RuleSnapshot, summary: MockRecordSummary) {
    const record = normalizeMockRecord({
      id: summary._id,
      ruleId: summary.ruleId,
      name: summary.name ?? '',
      url: summary.url ?? summary.source?.url ?? '',
      match: summary.match,
      matchInvalid: summary.matchInvalid,
      source: summary.source,
      createdAt: summary.createdAt,
      updatedAt: summary.updatedAt,
    })
    this.addRecord(snapshot, record)
  }

  private addRecord(snapshot: RuleSnapshot, record: ProxyMock.MockRecord) {
    // 快照只收已落库记录；无 id 的草稿不应进入索引
    if (record.id == null) return
    // 快照不持有响应体，响应统一由 LRU 提供
    const light: ProxyMock.MockRecord = {
      ...record,
      response: EMPTY_RESPONSE,
      variants: [],
      activeVariantId: null,
    }
    snapshot.records.set(record.id, light)

    const compiled = compileRecord(light)
    if (compiled == null) {
      if (record.match == null && record.url) snapshot.unmigrated.set(urlKey(record.url), record)
      return
    }
    this.insertCompiled(snapshot, compiled)
  }

  private insertCompiled(snapshot: RuleSnapshot, compiled: CompiledMatchRecord) {
    snapshot.byId.set(compiled.recordId, compiled)
    snapshot.all.push(compiled)

    const match = compiled.match
    if (match.pathType === 'exact') {
      for (const key of this.exactKeys(match.path, match.pathIgnoreCase, match.ignoreTrailingSlash)) {
        const list = snapshot.exactPathMap.get(key) ?? []
        list.push(compiled)
        snapshot.exactPathMap.set(key, list)
      }
    } else {
      indexCandidate(snapshot.candidates, compiled)
    }

    for (const condition of compiled.headerConditions) snapshot.headerNames.add(condition.key)
    if (hasBodyConditions(compiled.match)) snapshot.hasBodyConditions = true
  }

  private removeCompiled(snapshot: RuleSnapshot, recordId: string) {
    snapshot.records.delete(recordId)
    const compiled = snapshot.byId.get(recordId)
    if (compiled == null) return
    snapshot.byId.delete(recordId)
    snapshot.all = snapshot.all.filter(it => it.recordId !== recordId)
    unindexCandidate(snapshot.candidates, recordId)
    snapshot.exactPathMap.forEach((list, key) => {
      const next = list.filter(it => it.recordId !== recordId)
      if (next.length === 0) snapshot.exactPathMap.delete(key)
      else if (next.length !== list.length) snapshot.exactPathMap.set(key, next)
    })
  }

  private dropUnmigrated(snapshot: RuleSnapshot, recordId: string) {
    snapshot.unmigrated.forEach((record, key) => {
      if (record.id === recordId) snapshot.unmigrated.delete(key)
    })
  }

  private exactKeys(path: string, ignoreCase: boolean, ignoreTrailingSlash: boolean): string[] {
    const values = new Set<string>([path])
    if (ignoreTrailingSlash) values.add(stripTrailingSlash(path, true))
    if (ignoreCase) {
      for (const value of [...values]) values.add(value.toLowerCase())
    }
    return [...values]
  }

  private findUnmigrated(snapshot: RuleSnapshot, url: string): ProxyMock.MockRecord | null {
    if (snapshot.unmigrated.size === 0) return null
    return snapshot.unmigrated.get(urlKey(url)) ?? null
  }

  private bodyDigest(request: NormalizedRequest): string {
    const raw = request.body
    const payload = raw == null ? Buffer.alloc(0) : Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const contentType = request.headers.get('content-type')?.[0] ?? ''
    const contentEncoding = request.headers.get('content-encoding')?.[0] ?? ''
    return createHash('sha1')
      .update(payload as any)
      .update('\0').update(contentType)
      .update('\0').update(contentEncoding)
      .digest('hex')
  }

  private memoKey(snapshot: RuleSnapshot, request: NormalizedRequest): string {
    const query: string[] = []
    for (const key of [...request.query.keys()].sort()) {
      const entry = request.query.get(key)
      if (entry == null) continue
      query.push(`${key}=${entry.hasEquals ? 1 : 0}:${entry.values.join(',')}`)
    }
    const headers: string[] = []
    // 按请求实有头部反查：请求头数量远小于「全规则声明过的头名」，大规则集下不必逐个声明名做查表
    for (const [name, values] of request.headers) {
      if (snapshot.headerNames.has(name)) headers.push(`${name}:${values.join(',')}`)
    }
    const base = `${request.method}|${request.host}|${request.port ?? ''}|${request.path}?${query.join('&')}#${headers.sort().join('&')}`
    // 没有 Body 条件的场景沿用旧键，历史 memo 行为完全不变
    return snapshot.hasBodyConditions ? `${base}#b:${this.bodyDigest(request)}` : base
  }

  private storeMemo(snapshot: RuleSnapshot, key: string, value: MemoEntry) {
    snapshot.memo.delete(key)
    snapshot.memo.set(key, value)
    if (snapshot.memo.size > MEMO_CAPACITY) {
      const oldest = snapshot.memo.keys().next().value
      if (oldest != null) snapshot.memo.delete(oldest)
    }
  }

  private putResponse(record: ProxyMock.MockRecord, bytes: number) {
    if (record.id == null) return
    this.invalidateResponse(record.id)
    while (this.responseCache.size >= RESPONSE_MAX_ENTRIES
      || this.responseBytes + bytes > RESPONSE_MAX_BYTES) {
      const oldest = this.responseCache.keys().next().value
      if (oldest == null) break
      this.invalidateResponse(oldest)
    }
    this.responseCache.set(record.id, { record, bytes })
    this.responseBytes += bytes
  }

  private invalidateResponsesOfRule(ruleId: string) {
    for (const [recordId, entry] of this.responseCache) {
      if (entry.record.ruleId === ruleId) this.invalidateResponse(recordId)
    }
  }
}