import type { MockHitMeta } from './mock.models'
import type { ProxyMock } from './proxy.models'

/** 会话库文档版本；与 Mock.Rules 的四条版本线互不读写 */
export const SESSION_SCHEMA_VERSION = 1
/** 非收藏记录的默认保留天数 */
export const SESSION_RETENTION_DAYS_DEFAULT = 7
/** 可选的保留天数上限 */
export const SESSION_RETENTION_DAYS_MAX = 30
/** 会话库容量上限（字节），超出后从最旧的已结束会话开始清理 */
export const SESSION_SIZE_LIMIT_BYTES = 2 * 1024 * 1024 * 1024
export const SESSION_PAGE_SIZE_DEFAULT = 100
export const SESSION_PAGE_SIZE_MAX = 200
/** searchText 截断长度，避免头部过长把摘要撑大 */
export const SESSION_SEARCH_TEXT_MAX = 4096
/** 同一毫秒内排序计数的位数；seq 的字典序即时间倒序 */
export const SESSION_SEQ_COUNTER_DIGITS = 4
/** 写入队列达成批条数后立即 flush，不必等定时器 */
export const SESSION_WRITE_BATCH = 50
/** 队列未满一批时的最长等待时间 */
export const SESSION_WRITE_INTERVAL_MS = 200
/** START 暂存表上限：超过后淘汰最旧的未完成记录 */
export const SESSION_PENDING_MAX = 2000
/** 待写队列条数上限：溢出时丢最旧并累加 droppedRecords */
export const SESSION_QUEUE_MAX = 1000
/** 待写队列字节上限，避免 1MiB 预览把内存撑爆 */
export const SESSION_QUEUE_BYTES_MAX = 64 * 1024 * 1024
/** 清理批大小：每批删除的摘要/记录条数 */
export const SESSION_CLEANUP_BATCH = 200
/** 清理触发间隔：启动后一次，随后每 6 小时 */
export const SESSION_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000

export type SessionRecordOrigin = 'proxy' | 'composer'

export interface SessionDoc {
  _id: string
  _rev?: string
  type: 'session'
  ownerUid: string
  uid: string
  label: string
  startedAt: number
  endedAt?: number
  recordCount: number
  bytes: number
  schemaVersion: number
  updatedAt: number
}

export interface SessionRecordSummaryDoc {
  _id: string
  _rev?: string
  type: 'summary'
  recordId: string
  sessionId: string
  ownerUid: string
  uid: string
  origin: SessionRecordOrigin
  replayOf?: string
  correlationId?: string
  method?: string
  url?: string
  host?: string
  statusCode?: number
  time?: number
  isMock?: boolean
  capturedAt: number
  /**
   * 排序键：13 位时间 + 4 位毫秒内计数，字典序即时间正序且唯一。
   * 视图 key 与分页游标都依赖它，不能改用 capturedAt——并列时游标会漏行。
   */
  seq: string
  favorite?: boolean
  searchText?: string
  bytes?: number
  schemaVersion: number
}

export interface SessionRecordDoc {
  _id: string
  _rev?: string
  type: 'record'
  sessionId: string
  ownerUid: string
  uid: string
  origin: SessionRecordOrigin
  replayOf?: string
  correlationId?: string
  liveId: number
  method?: string
  url?: string
  host?: string
  statusCode?: number
  time?: number
  isMock?: boolean
  headers?: any
  responseHeaders?: any
  requestData?: any
  /** 请求体预览（M01 的 REQUEST_START 携带），历史详情复用实时详情时按同一字段展示 */
  data?: any
  responseData?: any
  requestBodySize?: number
  responseBodySize?: number
  mock?: MockHitMeta
  timings?: ProxyMock.RequestTiming
  /** 只拿到 START 或只拿到 END 时为 true */
  partial?: boolean
  capturedAt: number
  schemaVersion: number
}

export interface SessionMetaDoc {
  _id: string
  _rev?: string
  type: 'meta'
  version: number
  retentionDays: number
  sizeLimitBytes: number
  droppedRecords: number
  lastCleanupAt?: number
  updatedAt: number
}

export type SessionStorageDoc =
  | SessionDoc
  | SessionRecordSummaryDoc
  | SessionRecordDoc
  | SessionMetaDoc

export interface SessionRecordQuery {
  ownerUid: string
  uid?: string
  sessionId?: string
  method?: string
  host?: string
  statusClass?: '2xx' | '3xx' | '4xx' | '5xx' | 'error'
  isMock?: boolean
  origin?: SessionRecordOrigin
  favorite?: boolean
  from?: number
  to?: number
  keyword?: string
  cursor?: string
  limit?: number
}

export interface PageResult<T> {
  items: T[]
  nextCursor?: string
  hasMore: boolean
}

/** `GET /_appmock/sessionStorage` 的返回：保留配置、用量与存储状态 */
export interface SessionStorageInfo {
  retentionDays: number
  sizeLimitBytes: number
  usedBytes: number
  recordCount: number
  sessionCount: number
  droppedRecords: number
  lastCleanupAt?: number
  storageState: 'ready' | 'degraded'
  error?: string
}
