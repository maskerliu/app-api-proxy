import { randomUUID } from 'crypto'
import type { ProxyMock } from '@shared/proxy.models'
import {
  SESSION_SCHEMA_VERSION,
  SESSION_SEARCH_TEXT_MAX,
  SESSION_SEQ_COUNTER_DIGITS,
  SESSION_RETENTION_DAYS_DEFAULT,
  SESSION_SIZE_LIMIT_BYTES,
  type SessionDoc,
  type SessionMetaDoc,
  type SessionRecordDoc,
  type SessionRecordSummaryDoc,
  type SessionRecordOrigin,
} from '@shared/session.models'

export const SESSION_TYPE = 'session'
export const SESSION_SUMMARY_TYPE = 'summary'
export const SESSION_RECORD_TYPE = 'record'
export const SESSION_META_TYPE = 'meta'
export const SESSION_META_ID = 'session_schema_meta'
export const SESSION_DESIGN_DOC = '_design/session'

/** 13 位时间的上界；视图分页的起始 key 用它 */
export const SESSION_SEQ_MAX = '9999999999999-9999'
const SESSION_SEQ_COUNTER_MAX = 10 ** SESSION_SEQ_COUNTER_DIGITS

export function newSessionId(): string {
  return `ses_${randomUUID()}`
}

export function newRecordId(): string {
  return `rec_${randomUUID()}`
}

export function newSummaryId(): string {
  return `sum_${randomUUID()}`
}

/**
 * 生成摘要的排序键：时间 + 毫秒内计数。
 * 固定宽度保证字典序与时间正序一致，且同一毫秒内多条记录不会并列；
 * 列表视图用 descending 取最新在前。
 */
export function captureSeq(capturedAt: number, counter = 0): string {
  const time = Number.isFinite(capturedAt) ? Math.floor(capturedAt) : Date.now()
  const slot = ((Math.floor(counter) % SESSION_SEQ_COUNTER_MAX) + SESSION_SEQ_COUNTER_MAX) % SESSION_SEQ_COUNTER_MAX
  return `${String(time).padStart(13, '0')}-${String(slot).padStart(SESSION_SEQ_COUNTER_DIGITS, '0')}`
}

function headerText(headers: any): string {
  if (headers == null || typeof headers !== 'object') return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(headers)) {
    if (value == null) continue
    parts.push(key)
    if (Array.isArray(value)) {
      for (const item of value) parts.push(String(item))
    } else {
      parts.push(String(value))
    }
  }
  return parts.join(' ')
}

/** 关键字只覆盖 URL、Host、Method、状态码与头摘要，不放 Body */
export function buildSearchText(
  record: Pick<SessionRecordDoc, 'method' | 'url' | 'host' | 'statusCode' | 'headers' | 'responseHeaders'>
): string {
  const raw = [
    record.method,
    record.url,
    record.host,
    record.statusCode == null ? '' : record.statusCode,
    headerText(record.headers),
    headerText(record.responseHeaders),
  ]
    .filter(it => it != null && it !== '')
    .join(' ')
  return raw.toLowerCase().slice(0, SESSION_SEARCH_TEXT_MAX)
}

export interface SummaryBuildInput {
  sessionId: string
  ownerUid: string
  uid: string
  origin: SessionRecordOrigin
  seq: string
  replayOf?: string
  correlationId?: string
  bytes?: number
  favorite?: boolean
}

export function buildSummaryDoc(
  record: SessionRecordDoc,
  input: SummaryBuildInput
): SessionRecordSummaryDoc {
  return {
    _id: newSummaryId(),
    type: SESSION_SUMMARY_TYPE,
    recordId: record._id,
    sessionId: input.sessionId,
    ownerUid: input.ownerUid,
    uid: input.uid,
    origin: input.origin,
    replayOf: input.replayOf,
    correlationId: input.correlationId,
    method: record.method,
    url: record.url,
    host: record.host,
    statusCode: record.statusCode,
    time: record.time,
    isMock: record.isMock,
    capturedAt: record.capturedAt,
    seq: input.seq,
    favorite: input.favorite,
    searchText: buildSearchText(record),
    bytes: input.bytes,
    schemaVersion: SESSION_SCHEMA_VERSION,
  }
}

export interface BuildRecordInput {
  sessionId: string
  ownerUid: string
  uid: string
  origin: SessionRecordOrigin
  replayOf?: string
  correlationId?: string
  capturedAt: number
  partial?: boolean
}

/** 把 M01 的实时记录转成落库文档；只保留预览，不复制 50MiB 转发上限的 Body */
export function buildRecordDoc(
  record: ProxyMock.ProxyRequestRecord,
  input: BuildRecordInput
): SessionRecordDoc {
  return {
    _id: newRecordId(),
    type: SESSION_RECORD_TYPE,
    sessionId: input.sessionId,
    ownerUid: input.ownerUid,
    uid: input.uid,
    origin: input.origin,
    replayOf: input.replayOf,
    correlationId: input.correlationId,
    liveId: record.id,
    method: record.method,
    url: record.url,
    host: hostOf(record.url, record.headers),
    statusCode: record.statusCode,
    time: record.time,
    isMock: record.isMock,
    headers: record.headers,
    responseHeaders: record.responseHeaders,
    requestData: record.requestData,
    data: record.data,
    responseData: record.responseData,
    requestBodySize: record.requestBodySize,
    responseBodySize: record.responseBodySize,
    mock: record.mock,
    timings: record.timings,
    partial: input.partial,
    capturedAt: input.capturedAt,
    schemaVersion: SESSION_SCHEMA_VERSION,
  }
}

/** Host 优先取请求头的 x-mock-host，其次取 URL 的 host */
export function hostOf(url?: string, headers?: any): string | undefined {
  const mockHost = headers?.['x-mock-host']
  if (typeof mockHost === 'string' && mockHost !== '') return mockHost
  if (url == null || url === '') return undefined
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

export function newSessionDoc(input: {
  ownerUid: string
  uid: string
  label: string
  startedAt: number
}): SessionDoc {
  return {
    _id: newSessionId(),
    type: SESSION_TYPE,
    ownerUid: input.ownerUid,
    uid: input.uid,
    label: input.label,
    startedAt: input.startedAt,
    recordCount: 0,
    bytes: 0,
    schemaVersion: SESSION_SCHEMA_VERSION,
    updatedAt: Date.now(),
  }
}

export function defaultMeta(now = Date.now()): SessionMetaDoc {
  return {
    _id: SESSION_META_ID,
    type: SESSION_META_TYPE,
    version: SESSION_SCHEMA_VERSION,
    retentionDays: SESSION_RETENTION_DAYS_DEFAULT,
    sizeLimitBytes: SESSION_SIZE_LIMIT_BYTES,
    droppedRecords: 0,
    updatedAt: now,
  }
}

export interface SessionDesignDoc {
  _id: string
  views: Record<string, { map: string }>
}

/**
 * 查询走设计文档视图而不是 pouchdb-find：
 * find 在 1 万条摘要上第一页要 500ms+，bookmark 在排序键并列或唯一时都不可用，
 * 范围游标会静默漏行。视图 key 末列是唯一排序键 seq，分页用 startkey 回退。
 */
export function sessionDesignDoc(): SessionDesignDoc {
  return {
    _id: SESSION_DESIGN_DOC,
    views: {
      sessions: {
        map: `function (doc) { if (doc.type === 'session') { emit([doc.ownerUid, doc.startedAt, doc._id], null) } }`,
      },
      summaries: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.seq], null) } }`,
      },
      summaries_by_owner: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.ownerUid, doc.seq], null) } }`,
      },
      summaries_by_status: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.statusCode, doc.seq], null) } }`,
      },
      summaries_by_host: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.host, doc.seq], null) } }`,
      },
      summaries_by_method: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.method, doc.seq], null) } }`,
      },
      summaries_by_mock: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.isMock, doc.seq], null) } }`,
      },
      summaries_by_origin: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.origin, doc.seq], null) } }`,
      },
      summaries_by_favorite: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.favorite, doc.seq], null) } }`,
      },
      summaries_by_keyword: {
        map: `function (doc) { if (doc.type === 'summary') { emit([doc.sessionId, doc.searchText], null) } }`,
      },
      // 清理只扫非收藏摘要：收藏不会因超期被删，单独放进按时间有序的视图
      summaries_for_cleanup: {
        map: `function (doc) { if (doc.type === 'summary' && doc.favorite !== true) { emit([doc.capturedAt, doc._id], null) } }`,
      },
    },
  }
}
