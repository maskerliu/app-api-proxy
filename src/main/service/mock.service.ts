import { inject, injectable } from 'inversify'
import { ProxyMock } from '@shared/proxy.models'
import type {
  AnalyzeMockRequest, AnalyzeMockResponse, MatchMockRequest, MatchMockResponse, MockHitMeta,
  MockMatchWarning, RevertMockRequest,
} from '@shared/mock.models'
import { MOCK_RECORD_REJECT_LIMIT, ignoredKeysOf, levelOf } from '@shared/mock.models'

import { MockError } from '@shared/mock.errors'
import { normalizeMockRecord, sanitizeResponseHeaders, validateMockRecord } from '@shared/mock.validation'
import { IOC_TYPES } from "../constants"
import { MockRepo } from '../repository/mock.repo'
import { CacheMatchResult, MockCache } from './mock.cache'
import { MockMigrationRunner } from './mock.migration.runner'
import { analyzeMatchStability, deriveMatch } from './mock.derive'
import { DiagnosticService } from './diagnostic.service'
import { PushService } from './push.service'
import { requestEnd } from './proxy.record'

// 单测直接跑源码时没有 webpack 的 __DEV__ 注入，这里做一次安全取值
const DEV = typeof __DEV__ !== 'undefined' && __DEV__


export interface MockAttemptRequest {
  method?: string
  url: string
  headers?: Record<string, string | string[] | undefined>
  body?: Buffer | string
}

/** 代理链路结果：matched=false 表示继续转发，miss 供 REQUEST_END 展示 */
export type MockAttemptResult =
  | { matched: true; response: ProxyMock.MockResponse; meta: MockHitMeta }
  | { matched: false; meta: MockHitMeta }

const NO_MATCH_META: MockHitMeta = { hit: false }

/** 命中后要交给 Express 与推送的响应派生数据：同一响应定义在多次命中间共享 */
interface PreparedResponse {
  statusCode: number
  headers: ProxyMock.MockResponseHeaders
  data: any
  bytes: number
}

// 以响应定义为键：记录被替换或淘汰后随对象一起回收，不额外持有旧响应体
const PREPARED_RESPONSE_CACHE = new WeakMap<object, PreparedResponse>()


@injectable()
export class MockService {

  @inject(IOC_TYPES.PushService)
  private pushService: PushService

  @inject(IOC_TYPES.MockRepo)
  private mockRepo: MockRepo

  @inject(IOC_TYPES.MockCache)
  private mockCache: MockCache

  @inject(IOC_TYPES.MockMigration)
  private migration: MockMigrationRunner

  @inject(IOC_TYPES.DiagnosticService)
  private diagnosticService: DiagnosticService

  private clientMockStatus: Map<string, string> = new Map()
  // 重启后新 viewer 会拿到新 uid，用最后启用的场景兜底恢复
  private lastActiveRuleId: string | null = null

  public async init() {
    await this.mockRepo.init()
    await this.migration.run()
    this.mockCache.init()
    this.lastActiveRuleId = await this.mockRepo.getLastActiveRuleId()
  }

  public async mock(sessionId: number, uid: string | null, request: MockAttemptRequest,
    startTime: number, delay: number): Promise<MockAttemptResult> {

    // Mock 开关由 viewer 控制；设备请求沿用其所属 viewer 的启用状态
    const ruleId = this.activeRuleIdOf(uid)
    if (ruleId == null) return { matched: false, meta: NO_MATCH_META }

    const result = await this.mockCache.match(ruleId, request)
    if (!result.matched) {
      return { matched: false, meta: { hit: false, miss: result.miss } }
    }

    const record = result.record ?? await this.mockCache.getRecordForResponse(ruleId, result.recordId)
    if (record == null) {
      // 快照与存储短暂不一致（例如记录刚被删除）：按未命中处理
      return { matched: false, meta: { hit: false, miss: result.miss } }
    }

    this.diagnosticService.markMockHit(sessionId)
    const response = ProxyMock.effectiveResponse(record)
    const prepared = this.prepareResponse(response)
    const effectiveDelay = response.delayMs > 0 ? response.delayMs : delay
    const meta = this.hitMeta(record, result)

    const pushed = requestEnd({
      sessionId,
      url: request.url,
      elapsed: new Date().getTime() - startTime,
      statusCode: prepared.statusCode,
      responseHeaders: prepared.headers,
      responseData: this.toDisplayBody(response, prepared.data),
      responseBodySize: prepared.bytes,
      isMock: true,
      mock: meta,
    })
    this.pushService.sendProxyMessage(uid, pushed)
    return {
      matched: true,
      response: { statusCode: prepared.statusCode, headers: prepared.headers, data: prepared.data, delay: effectiveDelay },
      meta,
    }
  }

  /** 当前生效规则：本会话显式选择优先，尚未选择过时回退到上次持久化的启用规则 */
  private activeRuleOf(uid: string | null): string | null {
    if (uid != null) {
      const active = this.clientMockStatus.get(uid)
      if (active != null) return active
    }
    if (this.clientMockStatus.size === 0) return this.lastActiveRuleId
    return null
  }

  /** 设备请求沿用所属 viewer 的启用状态，代理侧分流与匹配必须共用这一口径 */
  private activeRuleIdOf(uid: string | null): string | null {
    return this.activeRuleOf(this.pushService.resolveOwnerUid(uid))
  }

  /** 代理请求体分流用：无生效规则时无需为匹配缓冲请求体 */
  public hasActiveRule(uid: string | null): boolean {
    return this.activeRuleIdOf(uid) != null
  }

  private hitMeta(record: ProxyMock.MockRecord, result: CacheMatchResult): MockHitMeta {
    const ignoredKeys = ignoredKeysOf(record.match?.query?.conditions)
    return {
      hit: true,
      recordId: record.id ?? undefined,
      level: record.match != null ? levelOf(record.match) : undefined,
      variantId: record.activeVariantId ?? undefined,
      ignoredKeys: ignoredKeys.length > 0 ? ignoredKeys : undefined,
      ordering: result.ordering,
      elapsedMs: result.elapsedMs,
      degraded: result.degraded === true ? true : undefined,
    }
  }

  /**
   * 命中后需要的状态码、响应头、响应体与字节数都只随响应定义变化。同一条记录会被反复命中，
   * 按响应定义缓存一次：JSON 只解析一次、二进制只解码一次、响应头只清洗一次，
   * 大响应体上省掉每次命中都要重做的整段开销。
   */
  private prepareResponse(response: ProxyMock.MockResponseDef): PreparedResponse {
    const cached = PREPARED_RESPONSE_CACHE.get(response)
    if (cached != null) return cached

    const prepared: PreparedResponse = {
      statusCode: this.statusCodeOf(response.statusCode),
      headers: sanitizeResponseHeaders(response.headers),
      ...this.resolveBody(response),
    }
    PREPARED_RESPONSE_CACHE.set(response, prepared)
    return prepared
  }

  /** 失败请求的 statusCode 可能是 -100 或空值，非法状态码会让 Express 直接抛 RangeError */
  private statusCodeOf(value: any): number {
    const raw = Number(value)
    return Number.isInteger(raw) && raw >= 100 && raw <= 599 ? raw : 200
  }

  /** 变体/基础响应里的 body 转为 Express send 可用的值，并给出与 `JSON.stringify` 一致的字节数 */
  private resolveBody(response: ProxyMock.MockResponseDef): { data: any, bytes: number } {
    const body = response.body
    if (body == null || body === '') return { data: null, bytes: 0 }
    if (response.bodyEncoding === 'base64' || response.bodyType === 'binary') {
      const data = Buffer.from(body, 'base64')
      return { data, bytes: data.length }
    }
    if (response.bodyType === 'json') {
      try {
        const data = JSON.parse(body)
        return { data, bytes: this.serializedBytes(data) }
      } catch (err) {
        // 非法 JSON 允许保存（用于测试异常解析），按原文返回
        return { data: body, bytes: Buffer.byteLength(body) }
      }
    }
    return { data: body, bytes: Buffer.byteLength(body) }
  }

  /** 与 Express send 对对象的序列化口径一致 */
  private serializedBytes(data: any): number {
    if (data == null) return 0
    return Buffer.byteLength(typeof data === 'string' ? data : JSON.stringify(data))
  }

  /**
   * 推送给 UI 的响应体：JSON 还原为对象，二进制输出 base64 文本。
   * `data` 是 `resolveBody` 的产物——JSON 已经在那边解析过一次，这里只做「二进制取原文、其余照搬」，
   * 不再对同一个 body 重新 `JSON.parse`（代理命中是热路径，响应体越大这次重复解析越贵）。
   */
  private toDisplayBody(response: ProxyMock.MockResponseDef, data: any): any {
    if (response.body == null || response.body === '') return null
    // 二进制在推送侧要的是原始 base64 文本，而 `data` 已经是 Buffer
    if (response.bodyEncoding === 'base64' || response.bodyType === 'binary') return response.body
    return data
  }

  async searchMockRules(uid: string, keyword: string) {
    const activeRuleId = this.activeRuleOf(uid)
    try {
      let rules = await this.mockRepo.search('name', keyword, ['_id', 'name', 'desc'])
      rules.forEach(it => {
        it.isMock = activeRuleId != null && activeRuleId === it._id
      })
      return rules
    } catch (err) {
      console.error('searchMockRules', err)
      throw '服务查询失败'
    }
  }

  async getActiveMockRule(uid: string) {
    return this.activeRuleOf(uid) ?? ''
  }

  getActiveMockCount(): number {
    if (this.clientMockStatus.size > 0) return this.clientMockStatus.size
    return this.lastActiveRuleId != null ? 1 : 0
  }

  async getMockRuleDetail(uid: string, ruleId: string) {
    const started = Date.now()
    let result = await this.mockRepo.getRule(ruleId)
    if (result == null) throw new MockError('ruleMissing')
    result.isMock = this.activeRuleOf(uid) === result._id
    const detail = Object.assign(result, { limitState: await this.mockCache.getLimitState(ruleId) })
    if (DEV) {
      console.debug(`[mock] getMockRuleDetail rule=${ruleId} records=${detail.limitState?.count ?? 0} ${Date.now() - started}ms`)
    }
    return detail
  }

  async getMockRecords(ruleId: string, offset?: string, limit?: string) {
    const started = Date.now()
    const pageOffset = Number.parseInt(String(offset ?? '0'))
    const pageSize = Number.parseInt(String(limit ?? '100'))
    const page = await this.mockRepo.listRecords(ruleId,
      Number.isFinite(pageOffset) ? pageOffset : 0,
      Number.isFinite(pageSize) ? pageSize : 100)
    await this.attachWarnings(ruleId, page.items)
    if (DEV) {
      console.debug(`[mock] getMockRecords rule=${ruleId} items=${page.items.length} hasMore=${page.hasMore} ${Date.now() - started}ms`)
    }
    return page
  }

  /** 列表接口附带冲突标记（重复 / 遮蔽 / 不可达 / 无效），不持久化 */
  private async attachWarnings(ruleId: string, items: ProxyMock.MockRecord[]) {
    if (items.length === 0) return
    const warnings = await this.mockCache.getWarnings(ruleId)
    if (warnings.length === 0) return

    const grouped = new Map<string, MockMatchWarning[]>()
    for (const warning of warnings) {
      const list = grouped.get(warning.recordId) ?? []
      list.push(warning)
      grouped.set(warning.recordId, list)
    }
    for (const item of items) {
      if (item.id == null) continue
      const list = grouped.get(item.id)
      if (list != null) item.matchWarnings = list
    }
  }

  // 深链定位与冲突恢复：按记录 id 取单条
  async getMockRecord(recordId: string) {
    return this.mockRepo.getRecordById(recordId)
  }

  // 录制前重复检测：规则内命中路径唯一
  async getMockRecordByUrl(ruleId: string, url: string) {
    return this.mockRepo.getRecord(ruleId, url)
  }

  async saveMockRule(uid: string, rule?: ProxyMock.MockRule) {
    if (rule == null) throw new MockError('ruleMissing')
    const isMock = rule.isMock === true

    // 规模护栏：超过 1 万条记录拒绝启用，禁止静默截断
    if (isMock && rule._id != null) {
      const count = await this.mockRepo.countRecords(rule._id)
      if (count > MOCK_RECORD_REJECT_LIMIT) {
        throw new MockError('recordTooMany', `records=${count}`)
      }
    }

    delete rule.isMock
    const result = await this.mockRepo.save(rule)
    await this.updateMockSettings(uid, result, isMock, rule.name)
    return result
  }

  async saveMockRecord(record: ProxyMock.MockRecord, expectedUpdatedAt?: number | string) {
    if (record?.ruleId == null) throw new MockError('ruleMissing')

    const issues = validateMockRecord(record)
    if (issues.length > 0) {
      const error = new MockError(issues[0].code as any, issues[0].detail)
      ;(error as any).issues = issues
      throw error
    }

    // Query 参数到这里还是字符串，直接比较会让每次保存都判定为冲突
    const expected = expectedUpdatedAt == null || expectedUpdatedAt === '' ? null : Number(expectedUpdatedAt)
    if (expected != null && !Number.isFinite(expected)) throw new MockError('matchMissing', 'expectedUpdatedAt')

    // 旧编辑器只保存 url：写入时就派生 match（含 E2 噪声键忽略），避免游离开匹配引擎
    const normalized = normalizeMockRecord(record)
    if (normalized.match == null) {
      const derived = deriveMatch(normalized, normalized.url || normalized.source?.url || '')
      if (derived != null) normalized.match = derived
    }
    return this.mockRepo.saveRecord(normalized, expected)
  }

  async deleteMockRecord(recordId: string) {
    if (recordId == null) throw new MockError('recordMissing')
    return this.mockRepo.removeRecord(recordId)
  }

  /**
   * 批量把记录的启用位打开（结果页「启用这 N 条」）。
   * 与 `saveMockRecord` 不同，这里刻意不吃校验与派生那一套：动的是库里已经落过的 doc 的一个布尔字段，
   * 重新校验只会把「当年写得下、如今规则变了写不下」的记录变成点击的失败原因。
   */
  async enableMockRecords(recordIds: string[]) {
    return this.mockRepo.enableRecords(recordIds)
  }

  // ---- R1 匹配引擎 API（R1C-19） ----

  /** 测试匹配与录制去重共用入口；未命中返回 miss，不抛业务异常 */
  async matchMockRecord(request: MatchMockRequest): Promise<MatchMockResponse> {
    if (request?.url == null) throw new MockError('matchMissing')

    const ruleId = request.ruleId ?? this.lastActiveRuleId
    if (ruleId == null) return { matched: false, meta: NO_MATCH_META }

    const result = await this.mockCache.match(ruleId, {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: request.body,
    }, { explain: true })

    if (!result.matched) return { matched: false, meta: { hit: false, miss: result.miss } }

    const record = result.record ?? await this.mockCache.getRecordForResponse(ruleId, result.recordId)
    if (record == null) return { matched: false, meta: { hit: false, miss: result.miss } }

    return {
      matched: true,
      recordId: record.id ?? undefined,
      record,
      explain: result.explain,
      meta: this.hitMeta(record, result),
    }
  }

  /** 预览单条请求的派生匹配条件（E1/E2 与 Path 参数化建议） */
  async analyzeMockMatch(_uid: string, request: AnalyzeMockRequest): Promise<AnalyzeMockResponse> {
    if (request?.ruleId == null) throw new MockError('ruleMissing')

    let record: ProxyMock.MockRecord | null = null
    if (request.recordId != null) {
      record = await this.mockRepo.getRecordById(request.recordId)
      if (record == null) throw new MockError('recordMissing')
    } else {
      if (request.url == null || String(request.url).trim() === '') throw new MockError('matchMissing')
      record = {
        id: 'draft',
        ruleId: request.ruleId,
        name: '',
        url: request.url,
        response: ProxyMock.defaultResponse(),
        variants: [],
        activeVariantId: null,
        source: { method: request.method, url: request.url },
        createdAt: 0,
        updatedAt: 0,
      }
    }

    // 时间戳在这一刻落，随派生结果回给界面；缺了它「上次分析」在重新分析后会清空
    const [analyzed] = analyzeMatchStability([record], { source: 'recording', analyzedAt: Date.now() })
    if (analyzed?.derivation == null) throw new MockError('matchMissing')
    return {
      derivation: analyzed.derivation,
      autoIgnoredKeys: analyzed.autoIgnoredKeys,
      suggestions: analyzed.suggestions,
      pathParameterized: analyzed.pathParameterized,
      pathOriginal: analyzed.pathOriginal,
      pathSuggested: analyzed.pathSuggested,
    }
  }

  async getMockMigrationReport() {
    return this.migration.getMigrationReport()
  }

  async revertMockMatch(request: RevertMockRequest) {
    if (request?.scope !== 'record' && request?.scope !== 'all') throw new MockError('recordMissing')
    return this.migration.revertMatch(request)
  }

  isMigrationPending(): boolean {
    return this.mockRepo.isMigrationPending()
  }

  async getMockMatchWarnings(ruleId: string): Promise<MockMatchWarning[]> {
    if (ruleId == null) throw new MockError('ruleMissing')
    return this.mockCache.getWarnings(ruleId)
  }

  async deleteMockRule(uid: string, ruleId: string) {
    const rule = await this.mockRepo.getRule(ruleId)
    let removeResult = await this.mockRepo.delete(ruleId)
    if (removeResult) await this.migration.clearRuleFromReport(ruleId)
    await this.updateMockSettings(uid, ruleId, false, rule?.name)
    return removeResult ? '成功删除记录' : 'Mock规则删除失败'
  }

  public clearClientState(uid: string) {
    this.clientMockStatus.delete(uid)
  }

  private async updateMockSettings(uid: string, ruleId: string, isMock: boolean, ruleName?: string) {
    if (isMock) {
      if (uid != null) this.clientMockStatus.set(uid, ruleId)
      await this.persistLastActiveRuleId(ruleId)
      this.pushService.broadcastMockStatus({ ruleId, ruleName, enabled: true })
      return
    }

    const owned = uid != null && this.clientMockStatus.get(uid) === ruleId
    if (owned) this.clientMockStatus.delete(uid)
    if (this.lastActiveRuleId === ruleId) await this.persistLastActiveRuleId(null)
    // 其他窗口仍在用的规则不广播关闭，避免把别人的开关一起关掉
    if (owned || this.lastActiveRuleId == null) {
      this.pushService.broadcastMockStatus({ ruleId: null, ruleName, enabled: false })
    }
  }

  /** 启用状态写入 meta，重启后 viewer 换新 uid 也能恢复 */
  private async persistLastActiveRuleId(ruleId: string | null) {
    const next = ruleId ?? null
    if (this.lastActiveRuleId === next) return
    this.lastActiveRuleId = next
    await this.mockRepo.setLastActiveRuleId(next)
  }
}