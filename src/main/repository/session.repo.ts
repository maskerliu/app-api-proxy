import path from 'path'
import { injectable } from 'inversify'
import PouchDB from 'pouchdb-node'
import {
  SESSION_CLEANUP_BATCH,
  SESSION_PAGE_SIZE_DEFAULT,
  SESSION_PAGE_SIZE_MAX,
  SESSION_RETENTION_DAYS_DEFAULT,
  SESSION_RETENTION_DAYS_MAX,
  SESSION_SCHEMA_VERSION,
  SESSION_SIZE_LIMIT_BYTES,
  type PageResult,
  type SessionDoc,
  type SessionMetaDoc,
  type SessionRecordDoc,
  type SessionRecordQuery,
  type SessionRecordSummaryDoc,
  type SessionStorageDoc,
} from '@shared/session.models'
import { USER_DATA_DIR } from '../constants'
import {
  SESSION_DESIGN_DOC,
  SESSION_META_ID,
  SESSION_SEQ_MAX,
  defaultMeta,
  sessionDesignDoc,
} from './session.docs'

export interface SessionPageOptions {
  cursor?: string
  limit?: number
}

export interface SessionListOptions extends SessionPageOptions {
  uid?: string
}

export interface SessionStats {
  usedBytes: number
  recordCount: number
  sessionCount: number
}

export interface SessionCleanupOptions {
  retentionDays?: number
  sizeLimitBytes?: number
  now?: number
  /** 本次运行正在写入的会话，清理永不触碰 */
  protectSessionIds?: Set<string>
}

export interface SessionCleanupResult extends SessionStats {
  removedRecords: number
  removedSessions: number
  lastCleanupAt: number
}

const DAY_MS = 24 * 60 * 60 * 1000

function clampRetention(days?: number): number {
  if (days == null || !Number.isFinite(days)) return SESSION_RETENTION_DAYS_DEFAULT
  return Math.min(SESSION_RETENTION_DAYS_MAX, Math.max(1, Math.floor(days)))
}

function summarizeSessions(sessions: SessionDoc[]): SessionStats {
  let usedBytes = 0
  let recordCount = 0
  for (const session of sessions) {
    usedBytes += Number(session.bytes ?? 0) || 0
    recordCount += Number(session.recordCount ?? 0) || 0
  }
  return { usedBytes, recordCount, sessionCount: sessions.length }
}

function addDelta(
  deltas: Map<string, { count: number; bytes: number }>,
  summary: SessionRecordSummaryDoc
): void {
  const delta = deltas.get(summary.sessionId) ?? { count: 0, bytes: 0 }
  delta.count += 1
  delta.bytes += Number(summary.bytes ?? 0) || 0
  deltas.set(summary.sessionId, delta)
}

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status
}

/** 状态码段：error 表示没有拿到响应（无 statusCode），与 4xx/5xx 分开 */
function statusMatches(statusCode: number | undefined, statusClass: string): boolean {
  if (statusClass === 'error') return statusCode == null
  if (statusCode == null) return false
  return Math.floor(statusCode / 100) === Number(statusClass.charAt(0))
}

/** 结构化条件在扫描视图时过滤；所有摘要查询都必须先对齐 owner */
function summaryMatches(doc: SessionRecordSummaryDoc, query: SessionRecordQuery): boolean {
  if (doc.ownerUid !== query.ownerUid) return false
  if (query.uid != null && query.uid !== '' && doc.uid !== query.uid) return false
  if (query.method != null && query.method !== ''
    && (doc.method ?? '').toUpperCase() !== query.method.toUpperCase()) return false
  if (query.host != null && query.host !== '' && doc.host !== query.host) return false
  if (query.statusClass != null && !statusMatches(doc.statusCode, query.statusClass)) return false
  if (query.isMock != null && doc.isMock !== query.isMock) return false
  if (query.origin != null && doc.origin !== query.origin) return false
  if (query.favorite != null && (doc.favorite === true) !== query.favorite) return false
  if (query.from != null && doc.capturedAt < query.from) return false
  if (query.to != null && doc.capturedAt > query.to) return false
  if (query.keyword != null && query.keyword !== '') {
    const keyword = query.keyword.toLowerCase()
    if (!(doc.searchText ?? '').includes(keyword)) return false
  }
  return true
}

function clampLimit(limit?: number): number {
  if (limit == null || !Number.isFinite(limit)) return SESSION_PAGE_SIZE_DEFAULT
  return Math.min(SESSION_PAGE_SIZE_MAX, Math.max(1, Math.floor(limit)))
}

function parseCursor<T>(cursor: string | undefined, label: string): T | null {
  if (cursor == null || cursor === '') return null
  try {
    return JSON.parse(cursor) as T
  } catch {
    throw new Error(`invalid ${label} cursor`)
  }
}

@injectable()
export class SessionRepo {
  private pouchdb: PouchDB.Database
  private initTask: Promise<void> | null = null

  constructor() {
    this.pouchdb = new PouchDB(path.join(USER_DATA_DIR + '/biz_storage', 'Session.Store'))
  }

  /** 建视图与 meta；重复调用只执行一次。版本迁移留到后续 schema 版本 */
  public init(): Promise<void> {
    if (this.initTask == null) {
      this.initTask = this.initStorage().catch(err => {
        this.initTask = null
        throw err
      })
    }
    return this.initTask
  }

  private async initStorage() {
    await this.ensureDesignDoc()
    await this.ensureMeta()
  }

  private async ensureDesignDoc() {
    const design = sessionDesignDoc()
    try {
      const current = await this.pouchdb.get(SESSION_DESIGN_DOC) as unknown as SessionDesignDocLike
      if (JSON.stringify(current.views) === JSON.stringify(design.views)) return
      await this.pouchdb.put({ ...design, _rev: current._rev })
    } catch (err) {
      if (statusOf(err) !== 404) throw err
      await this.pouchdb.put(design)
    }
  }

  private async ensureMeta() {
    const meta = await this.getMeta()
    if (meta == null) {
      await this.pouchdb.put(defaultMeta())
      return
    }
    if (meta.version > SESSION_SCHEMA_VERSION) {
      throw new Error(
        `会话存储版本 ${meta.version} 高于当前支持的 ${SESSION_SCHEMA_VERSION}，请升级应用后再使用历史记录`
      )
    }
  }

  public async getMeta(): Promise<SessionMetaDoc | null> {
    try {
      const doc = await this.pouchdb.get(SESSION_META_ID)
      return doc as unknown as SessionMetaDoc
    } catch (err) {
      if (statusOf(err) === 404) return null
      throw err
    }
  }

  public async updateMeta(
    patch: Partial<Omit<SessionMetaDoc, '_id' | '_rev' | 'type'>>
  ): Promise<SessionMetaDoc> {
    const current = (await this.getMeta()) ?? defaultMeta()
    const next: SessionMetaDoc = {
      ...current,
      ...patch,
      _id: current._id,
      type: 'meta',
      updatedAt: Date.now(),
    }
    const result = await this.pouchdb.put(next)
    next._rev = result.rev
    return next
  }

  public async saveSession(doc: SessionDoc): Promise<void> {
    const result = await this.pouchdb.put(doc)
    // 计数是增量维护的：回填 _rev，后续批次才能在同一份会话文档上继续累加
    doc._rev = result.rev
  }

  /** 摘要与完整记录一起写；任一失败都抛出，由调用方标记降级 */
  public async saveRecordBundle(
    record: SessionRecordDoc,
    summary: SessionRecordSummaryDoc
  ): Promise<void> {
    await this.putDocs([record, summary])
  }

  public async putDocs(docs: SessionStorageDoc[]): Promise<void> {
    if (docs.length === 0) return
    const results = await this.pouchdb.bulkDocs(docs as any[]) as Array<{ error?: unknown }>
    const failed = results.find(it => it?.error != null)
    if (failed != null) {
      throw new Error(`会话文档写入失败: ${JSON.stringify(failed)}`)
    }
  }

  public async getSession(id: string): Promise<SessionDoc | null> {
    return this.getDoc<SessionDoc>(id)
  }

  public async getRecord(id: string): Promise<SessionRecordDoc | null> {
    return this.getDoc<SessionRecordDoc>(id)
  }

  public async getSummary(id: string): Promise<SessionRecordSummaryDoc | null> {
    return this.getDoc<SessionRecordSummaryDoc>(id)
  }

  /** 批量取摘要：删除前先核对 owner，并拿到关联的 recordId */
  public async getSummaries(ids: string[]): Promise<SessionRecordSummaryDoc[]> {
    if (ids.length === 0) return []
    const rows = await this.pouchdb.allDocs({ keys: ids, include_docs: true })
    const items: SessionRecordSummaryDoc[] = []
    for (const row of rows.rows as any[]) {
      if (row.doc != null) items.push(row.doc as SessionRecordSummaryDoc)
    }
    return items
  }

  public async saveSummary(doc: SessionRecordSummaryDoc): Promise<void> {
    const result = await this.pouchdb.put(doc)
    doc._rev = result.rev
  }

  /** 物理删除：摘要与完整记录一起删，缺 id 的跳过（可能已被清理） */
  public async removeDocs(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    const rows = await this.pouchdb.allDocs({ keys: ids }) as any
    const docs = rows.rows
      .filter((row: any) => row.value != null)
      .map((row: any) => ({ _id: row.id, _rev: row.value.rev, _deleted: true }))
    if (docs.length === 0) return
    const results = await this.pouchdb.bulkDocs(docs as any[]) as Array<{ error?: unknown }>
    const failed = results.find(it => it?.error != null)
    if (failed != null) {
      throw new Error(`会话文档删除失败: ${JSON.stringify(failed)}`)
    }
  }

  /** 存储用量以会话文档的增量计数为准，不扫全部摘要 */
  public async stats(): Promise<SessionStats> {
    return summarizeSessions(await this.scanSessions())
  }

  /**
   * 清理：先删超期非收藏，再删空会话，最后按容量从最旧已结束会话开始删。
   * 本次运行正在写入的会话由 protectSessionIds 保护；每批 200 条。
   */
  public async cleanup(options: SessionCleanupOptions = {}): Promise<SessionCleanupResult> {
    const now = options.now ?? Date.now()
    const retentionDays = clampRetention(options.retentionDays)
    const sizeLimit = Math.max(1, options.sizeLimitBytes ?? SESSION_SIZE_LIMIT_BYTES)
    const protect = options.protectSessionIds ?? new Set<string>()
    const cutoff = now - retentionDays * DAY_MS

    const sessions = new Map<string, SessionDoc>()
    for (const doc of await this.scanSessions()) sessions.set(doc._id, doc)

    const deltas = new Map<string, { count: number; bytes: number }>()
    let removedRecords = await this.removeExpired(cutoff, protect, deltas)
    let removedSessions = 0

    // 先把超期删除量落到会话文档；清空的已结束会话直接删掉
    for (const [sessionId, delta] of deltas) {
      const doc = sessions.get(sessionId)
      if (doc == null) continue
      doc.recordCount = Math.max(0, doc.recordCount - delta.count)
      doc.bytes = Math.max(0, doc.bytes - delta.bytes)
      doc.updatedAt = now
      if (doc.recordCount === 0 && doc.endedAt != null) {
        await this.removeDocs([doc._id])
        sessions.delete(sessionId)
        removedSessions += 1
      } else {
        await this.saveSession(doc)
      }
    }

    let usedBytes = summarizeSessions([...sessions.values()]).usedBytes
    if (usedBytes > sizeLimit) {
      const candidates = [...sessions.values()]
        .filter(it => it.endedAt != null && !protect.has(it._id))
        .sort((a, b) => a.startedAt - b.startedAt)
      for (const session of candidates) {
        if (usedBytes <= sizeLimit) break
        // 同会话先删非收藏，仍超限再动收藏
        const trimmed = await this.trimSession(session, false, sizeLimit, usedBytes)
        usedBytes -= trimmed.bytes
        removedRecords += trimmed.count
        if (usedBytes > sizeLimit) {
          const favorites = await this.trimSession(session, true, sizeLimit, usedBytes)
          usedBytes -= favorites.bytes
          removedRecords += favorites.count
        }
        if (session.recordCount === 0) {
          usedBytes -= Math.max(0, session.bytes)
          await this.removeDocs([session._id])
          sessions.delete(session._id)
          removedSessions += 1
        } else {
          session.updatedAt = now
          await this.saveSession(session)
        }
      }
    }

    const stats = summarizeSessions([...sessions.values()])
    await this.updateMeta({ lastCleanupAt: now })
    return { removedRecords, removedSessions, ...stats, lastCleanupAt: now }
  }

  /** 扫非收藏摘要视图，只处理 cutoff 之前的行 */
  private async removeExpired(
    cutoff: number,
    protect: Set<string>,
    deltas: Map<string, { count: number; bytes: number }>
  ): Promise<number> {
    let removed = 0
    let startkey: any = [0, '']
    for (;;) {
      const rows = await this.pouchdb.query(this.viewName('summaries_for_cleanup'), {
        startkey,
        endkey: [cutoff, {}],
        limit: SESSION_CLEANUP_BATCH,
        include_docs: true,
      })
      if (rows.rows.length === 0) break
      const ids: string[] = []
      for (const row of rows.rows as any[]) {
        const summary = row.doc as SessionRecordSummaryDoc
        if (protect.has(summary.sessionId)) continue
        ids.push(summary._id, summary.recordId)
        addDelta(deltas, summary)
        removed += 1
      }
      if (ids.length > 0) await this.removeDocs(ids)
      const last = rows.rows[rows.rows.length - 1].key as [number, string]
      startkey = [last[0], `${last[1]}\u0000`]
      if (rows.rows.length < SESSION_CLEANUP_BATCH) break
    }
    return removed
  }

  /** 按收藏位逐批删会话内摘要；删除后视图立即少了这些行，不需要游标 */
  private async trimSession(
    session: SessionDoc,
    favorite: boolean,
    sizeLimit: number,
    usedBytes: number
  ): Promise<{ count: number; bytes: number }> {
    let removed = 0
    let freed = 0
    for (;;) {
      if (usedBytes - freed <= sizeLimit) break
      const rows = await this.pouchdb.query(this.viewName('summaries_by_favorite'), {
        startkey: [session._id, favorite ? true : null, SESSION_SEQ_MAX],
        endkey: [session._id, favorite ? true : null],
        descending: true,
        limit: SESSION_CLEANUP_BATCH,
        include_docs: true,
      })
      if (rows.rows.length === 0) break
      const ids: string[] = []
      for (const row of rows.rows as any[]) {
        const summary = row.doc as SessionRecordSummaryDoc
        const bytes = Number(summary.bytes ?? 0) || 0
        ids.push(summary._id, summary.recordId)
        freed += bytes
        removed += 1
        session.bytes = Math.max(0, session.bytes - bytes)
        session.recordCount = Math.max(0, session.recordCount - 1)
      }
      await this.removeDocs(ids)
      if (rows.rows.length < SESSION_CLEANUP_BATCH) break
    }
    return { count: removed, bytes: freed }
  }

  private async scanSessions(): Promise<SessionDoc[]> {
    const rows = await this.pouchdb.allDocs({
      startkey: 'ses_',
      endkey: 'ses_\ufff0',
      include_docs: true,
    })
    const docs: SessionDoc[] = []
    for (const row of rows.rows as any[]) {
      if (row.doc != null) docs.push(row.doc as SessionDoc)
    }
    return docs
  }

  public async listSessions(
    ownerUid: string,
    options: SessionListOptions = {}
  ): Promise<PageResult<SessionDoc>> {
    const limit = clampLimit(options.limit)
    const cursor = parseCursor<[string, number, string]>(options.cursor, 'session')
    if (cursor != null && cursor[0] !== ownerUid) throw new Error('invalid session cursor')
    const uid = options.uid
    const fetchSize = Math.max(limit + 1, 200)
    let startkey: any = cursor ?? [ownerUid, Number.MAX_SAFE_INTEGER, {}]
    let skip = cursor == null ? 0 : 1
    let hasMore = false
    const items: SessionDoc[] = []
    for (;;) {
      const rows = await this.pouchdb.query(this.viewName('sessions'), {
        startkey,
        endkey: [ownerUid],
        descending: true,
        limit: fetchSize,
        skip,
        include_docs: true,
      })
      for (const row of rows.rows) {
        const doc = row.doc as unknown as SessionDoc
        if (uid != null && uid !== '' && doc.uid !== uid) continue
        if (items.length === limit) {
          hasMore = true
          break
        }
        items.push(doc)
      }
      if (hasMore || rows.rows.length < fetchSize) break
      startkey = rows.rows[rows.rows.length - 1].key
      skip = 1
    }
    const last = items[items.length - 1]
    return {
      items,
      nextCursor: hasMore && last != null
        ? JSON.stringify([last.ownerUid, last.startedAt, last._id])
        : undefined,
      hasMore,
    }
  }

  /**
   * 摘要分页：有 sessionId 时扫会话内视图，否则扫 owner 视图。
   * 其余条件在视图扫描过程中过滤，游标始终是「最后一条返回记录」的视图键，
   * 下一页从该键之后继续，未命中的行只会被重复扫描，不会漏或重。
   */
  public async querySummaries(
    query: SessionRecordQuery
  ): Promise<PageResult<SessionRecordSummaryDoc>> {
    const limit = clampLimit(query.limit)
    const prefix = query.sessionId != null && query.sessionId !== ''
      ? query.sessionId
      : query.ownerUid
    const cursor = parseCursor<[string, string]>(query.cursor, 'summary')
    if (cursor != null && cursor[0] !== prefix) throw new Error('invalid summary cursor')
    const view = prefix === query.sessionId ? 'summaries' : 'summaries_by_owner'
    const fetchSize = Math.max(limit + 1, 500)
    let startkey: any = cursor ?? [prefix, SESSION_SEQ_MAX]
    let skip = cursor == null ? 0 : 1
    let hasMore = false
    const items: SessionRecordSummaryDoc[] = []
    for (;;) {
      const rows = await this.pouchdb.query(this.viewName(view), {
        startkey,
        endkey: [prefix],
        descending: true,
        limit: fetchSize,
        skip,
        include_docs: true,
      })
      for (const row of rows.rows) {
        const doc = row.doc as unknown as SessionRecordSummaryDoc
        if (!summaryMatches(doc, query)) continue
        if (items.length === limit) {
          hasMore = true
          break
        }
        items.push(doc)
      }
      if (hasMore || rows.rows.length < fetchSize) break
      startkey = rows.rows[rows.rows.length - 1].key
      skip = 1
    }
    const last = items[items.length - 1]
    return {
      items,
      nextCursor: hasMore && last != null ? JSON.stringify([prefix, last.seq]) : undefined,
      hasMore,
    }
  }

  public async listSummaries(
    sessionId: string,
    options: SessionPageOptions = {}
  ): Promise<PageResult<SessionRecordSummaryDoc>> {
    const limit = clampLimit(options.limit)
    const cursor = parseCursor<[string, string]>(options.cursor, 'summary')
    if (cursor != null && cursor[0] !== sessionId) throw new Error('invalid summary cursor')
    const rows = await this.pouchdb.query(this.viewName('summaries'), {
      startkey: cursor ?? [sessionId, SESSION_SEQ_MAX],
      endkey: [sessionId],
      descending: true,
      limit: limit + 1,
      skip: cursor == null ? 0 : 1,
      include_docs: true,
    })
    const pageRows = rows.rows.slice(0, limit)
    const hasMore = rows.rows.length > limit
    return {
      items: pageRows.map(row => row.doc as unknown as SessionRecordSummaryDoc),
      nextCursor: hasMore ? JSON.stringify(pageRows[pageRows.length - 1].key) : undefined,
      hasMore,
    }
  }

  public async close(): Promise<void> {
    this.initTask = null
    await this.pouchdb.close()
  }

  private viewName(name: string): string {
    return `${SESSION_DESIGN_DOC.replace('_design/', '')}/${name}`
  }

  private async getDoc<T>(id: string): Promise<T | null> {
    try {
      const doc = await this.pouchdb.get(id)
      return doc as unknown as T
    } catch (err) {
      if (statusOf(err) === 404) return null
      throw err
    }
  }
}

interface SessionDesignDocLike {
  views: Record<string, { map: string }>
  _rev?: string
}
