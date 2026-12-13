import { inject, injectable } from 'inversify'
import { ProxyMock } from '@shared/proxy.models'
import {
  SESSION_CLEANUP_INTERVAL_MS,
  SESSION_PENDING_MAX,
  SESSION_QUEUE_BYTES_MAX,
  SESSION_QUEUE_MAX,
  SESSION_WRITE_BATCH,
  SESSION_WRITE_INTERVAL_MS,
  type SessionDoc,
  type SessionMetaDoc,
} from '@shared/session.models'
import { IOC_TYPES, SESSION_SHUTDOWN_TIMEOUT_MS } from '../constants'
import { SessionRepo } from '../repository/session.repo'
import {
  buildRecordDoc,
  buildSummaryDoc,
  captureSeq,
  newSessionDoc,
} from '../repository/session.docs'

/** 队列与暂存上限可按环境收窄，便于单测覆盖溢出路径 */
export interface SessionRecordOptions {
  batchSize?: number
  flushIntervalMs?: number
  pendingMax?: number
  queueMax?: number
  queueBytesMax?: number
  /** 启动清理与 6 小时定时器；单测可关闭，避免与固定历史时间的用例互相干扰 */
  autoCleanup?: boolean
}

interface PendingStart {
  record: ProxyMock.ProxyRequestRecord
  at: number
}

interface SessionEntry {
  doc: SessionDoc
  /** 同一会话的保存串行执行：计数与重命名都会改同一份文档，并发 put 会撞 _rev */
  saving: Promise<void>
  /** 至少成功写过一次才算真实会话；只有内存会话的条目退出时不补 endedAt */
  persisted: boolean
}

interface QueueItem {
  ownerUid: string
  session: SessionEntry
  record: ProxyMock.ProxyRequestRecord
  capturedAt: number
  partial: boolean
  bytes: number
}

type ObservedRecord =
  | ProxyMock.ProxyRequestRecord
  | ProxyMock.ProxyStatRecord
  | ProxyMock.SocketRecord

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 默认标签：客户端 UID 是会话归属里唯一稳定的标识，重名时再由用户手动改名 */
function defaultLabel(uid: string, at: number): string {
  const date = new Date(at)
  const time = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    + ` ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  return `${uid} · ${time}`
}

/** 队列与会话计数只需要近似体积：预览正文已在 requestBodySize / responseBodySize 里 */
function recordBytes(record: ProxyMock.ProxyRequestRecord): number {
  const request = Number(record.requestBodySize ?? 0) || 0
  const response = Number(record.responseBodySize ?? 0) || 0
  return request + response + 2048
}

function mergeRecord(
  start: ProxyMock.ProxyRequestRecord,
  end: ProxyMock.ProxyRequestRecord
): ProxyMock.ProxyRequestRecord {
  return {
    ...start,
    ...end,
    id: end.id,
    uid: end.uid ?? start.uid,
    url: end.url ?? start.url,
    method: start.method,
    headers: start.headers,
    requestData: start.requestData,
    // 第二次 START 才带请求体预览与实际大小，END 没有这两个字段
    requestBodySize: start.requestBodySize ?? end.requestBodySize,
    data: start.data ?? end.data,
    timestamp: start.timestamp ?? end.timestamp,
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

@injectable()
export class SessionRecordService {
  @inject(IOC_TYPES.SessionRepo)
  private repo: SessionRepo

  private readonly batchSize: number
  private readonly flushIntervalMs: number
  private readonly pendingMax: number
  private readonly queueMax: number
  private readonly queueBytesMax: number
  private readonly autoCleanup: boolean

  // START 暂存表：key 为 owner + uid + 记录 id，Map 的插入顺序即淘汰顺序
  private pending: Map<string, PendingStart> = new Map()
  // 按 owner + uid 映射本次运行创建的会话；进程退出即结束
  private sessions: Map<string, SessionEntry> = new Map()
  private queue: QueueItem[] = []
  private queueBytes = 0
  private pendingDropped = 0

  private meta: SessionMetaDoc | null = null
  private ready = false
  private stopped = false
  private degraded = false
  private lastError = ''
  private initTask: Promise<void> | null = null
  private flushTask: Promise<void> | null = null
  private flushTimer: NodeJS.Timeout | null = null
  private cleanupTimer: NodeJS.Timeout | null = null

  // 同一毫秒内多条记录用递增计数区分 seq；按毫秒记计数，乱序完成的请求也不会撞键
  private seqCounters: Map<number, number> = new Map()

  constructor(options: SessionRecordOptions = {}) {
    this.batchSize = options.batchSize ?? SESSION_WRITE_BATCH
    this.flushIntervalMs = options.flushIntervalMs ?? SESSION_WRITE_INTERVAL_MS
    this.pendingMax = options.pendingMax ?? SESSION_PENDING_MAX
    this.queueMax = options.queueMax ?? SESSION_QUEUE_MAX
    this.queueBytesMax = options.queueBytesMax ?? SESSION_QUEUE_BYTES_MAX
    this.autoCleanup = options.autoCleanup ?? true
  }

  public get storageState(): 'ready' | 'degraded' {
    return this.degraded ? 'degraded' : 'ready'
  }

  public get error(): string {
    return this.lastError
  }

  /** 初始化失败只标记降级，代理转发与实时列表不受影响 */
  public async init(): Promise<void> {
    // 端口变更等场景会 stop() 后再 start()：这里恢复写队列与清理定时器
    this.stopped = false
    if (this.initTask != null) {
      await this.initTask
      if (this.ready) {
        this.resume()
        return
      }
    }
    this.initTask = this.open().catch(err => {
      this.initTask = null
      this.markDegraded(err)
    })
    await this.initTask
    if (this.ready) this.resume()
  }

  private async open(): Promise<void> {
    await this.repo.init()
    this.meta = await this.repo.getMeta()
    // 初始化过程中已经被 stop（例如退出），不要重新拉起定时器
    if (this.stopped) return
    this.ready = true
    this.degraded = false
    this.lastError = ''
  }

  /** 首次打开与 stop 后重启共用：恢复 flush 调度与定期清理 */
  private resume(): void {
    if (this.queue.length > 0) this.scheduleFlush()
    if (this.autoCleanup && this.cleanupTimer == null) this.startCleanup()
  }

  /** 本次运行正在写入的会话，清理时必须跳过 */
  public get activeSessionIds(): Set<string> {
    const ids = new Set<string>()
    for (const entry of this.sessions.values()) ids.add(entry.doc._id)
    return ids
  }

  private startCleanup(): void {
    void this.runCleanup()
    this.cleanupTimer = setInterval(() => void this.runCleanup(), SESSION_CLEANUP_INTERVAL_MS)
    this.cleanupTimer.unref?.()
  }

  /** 清理失败不降级写入；记录日志后等下一个周期重试 */
  private async runCleanup(): Promise<void> {
    try {
      const meta = this.meta ?? await this.repo.getMeta()
      if (meta == null || this.stopped) return
      const result = await this.repo.cleanup({
        retentionDays: meta.retentionDays,
        sizeLimitBytes: meta.sizeLimitBytes,
        protectSessionIds: this.activeSessionIds,
      })
      this.meta = { ...meta, lastCleanupAt: result.lastCleanupAt }
    } catch (err) {
      console.warn(`session cleanup failed: ${errorText(err)}`)
    }
  }

  // 推送旁路：只做内存合并，不等待磁盘
  public observe(ownerUid: string | null, record: ObservedRecord): void {
    if (this.stopped || ownerUid == null || ownerUid === '') return

    const type = record.type
    if (type === ProxyMock.ProxyType.STATISTICS || type === ProxyMock.ProxyType.SOCKET) return
    if (type === ProxyMock.ProxyType.REQUEST_START) {
      this.stageStart(ownerUid, record as ProxyMock.ProxyRequestRecord)
      return
    }
    if (type === ProxyMock.ProxyType.REQUEST_END) {
      this.finishRequest(ownerUid, record as ProxyMock.ProxyRequestRecord)
    }
  }

  private stageStart(ownerUid: string, record: ProxyMock.ProxyRequestRecord): void {
    const key = this.pendingKey(ownerUid, record)
    // 同一 id 的第二条 START 带请求体预览，覆盖旧的并移到队尾
    this.pending.delete(key)
    this.pending.set(key, { record, at: record.timestamp ?? Date.now() })
    while (this.pending.size > this.pendingMax) {
      const oldest = this.pending.keys().next().value
      if (oldest == null) break
      this.pending.delete(oldest)
    }
  }

  private finishRequest(ownerUid: string, end: ProxyMock.ProxyRequestRecord): void {
    const key = this.pendingKey(ownerUid, end)
    const start = this.pending.get(key)
    this.pending.delete(key)

    const merged = start == null ? end : mergeRecord(start.record, end)
    const capturedAt = start?.at ?? Date.now()
    const uid = merged.uid ?? ownerUid
    const session = this.ensureSession(ownerUid, uid, capturedAt)

    this.enqueue({
      ownerUid,
      session,
      record: merged,
      capturedAt,
      partial: start == null,
      bytes: recordBytes(merged),
    })
  }

  private pendingKey(ownerUid: string, record: ProxyMock.ProxyRequestRecord): string {
    return `${ownerUid}\u0000${record.uid ?? ''}\u0000${record.id}`
  }

  private ensureSession(ownerUid: string, uid: string, at: number): SessionEntry {
    const key = `${ownerUid}\u0000${uid}`
    const current = this.sessions.get(key)
    if (current != null) return current

    const entry: SessionEntry = {
      doc: newSessionDoc({ ownerUid, uid, label: defaultLabel(uid, at), startedAt: at }),
      saving: Promise.resolve(),
      persisted: false,
    }
    this.sessions.set(key, entry)
    return entry
  }

  private enqueue(item: QueueItem): void {
    this.queue.push(item)
    this.queueBytes += item.bytes
    while (this.queue.length > this.queueMax || this.queueBytes > this.queueBytesMax) {
      const dropped = this.queue.shift()
      if (dropped == null) break
      this.queueBytes -= dropped.bytes
      this.pendingDropped += 1
    }
    this.queueBytes = Math.max(0, this.queueBytes)
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (!this.ready || this.stopped || this.flushTimer != null) return
    const wait = this.queue.length >= this.batchSize ? 0 : this.flushIntervalMs
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, wait)
    this.flushTimer.unref?.()
  }

  /** 手动触发一次 flush；测试与退出流程共用 */
  public flush(): Promise<void> {
    if (!this.ready) return Promise.resolve()
    if (this.flushTask == null) {
      this.flushTask = this.drain().finally(() => {
        this.flushTask = null
        if (!this.stopped && this.queue.length > 0) this.scheduleFlush()
      })
    }
    return this.flushTask
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const items = this.queue.splice(0, this.batchSize)
      let bytes = 0
      for (const item of items) bytes += item.bytes
      this.queueBytes = Math.max(0, this.queueBytes - bytes)

      const docs = items.map(item => this.buildDocs(item))
      try {
        await this.repo.putDocs(docs.flatMap(it => [it.record, it.summary]))
      } catch (err) {
        try {
          await this.repo.putDocs(docs.flatMap(it => [it.record, it.summary]))
        } catch (retryError) {
          this.markDegraded(retryError)
          continue
        }
      }
      await this.commit(items)
    }
    await this.persistDropped()
  }

  private buildDocs(item: QueueItem) {
    const record = buildRecordDoc(item.record, {
      sessionId: item.session.doc._id,
      ownerUid: item.ownerUid,
      uid: item.session.doc.uid,
      origin: item.record.origin ?? 'proxy',
      replayOf: item.record.replayOf,
      correlationId: item.record.correlationId,
      capturedAt: item.capturedAt,
      partial: item.partial || undefined,
    })
    const summary = buildSummaryDoc(record, {
      sessionId: item.session.doc._id,
      ownerUid: item.ownerUid,
      uid: item.session.doc.uid,
      origin: record.origin,
      replayOf: record.replayOf,
      correlationId: record.correlationId,
      seq: this.nextSeq(item.capturedAt),
      bytes: item.bytes,
    })
    return { record, summary }
  }

  /** 只有写入成功的记录才进入会话计数；会话文档写失败只降级，不回滚记录 */
  private async commit(items: QueueItem[]): Promise<void> {
    const touched = new Set<SessionEntry>()
    for (const item of items) {
      item.session.doc.recordCount += 1
      item.session.doc.bytes += item.bytes
      item.session.doc.updatedAt = Date.now()
      touched.add(item.session)
    }
    for (const entry of touched) {
      try {
        await this.saveEntry(entry)
        entry.persisted = true
      } catch (err) {
        this.markDegraded(err)
      }
    }
  }

  /** 串行保存同一会话，避免计数与重命名交错提交时互相顶掉 _rev */
  private saveEntry(entry: SessionEntry): Promise<void> {
    const task = entry.saving.catch(() => undefined).then(() => this.repo.saveSession(entry.doc))
    entry.saving = task
    return task
  }

  /**
   * 重命名会话：本次运行内的会话直接改内存文档，历史会话从库里读。
   * 只动 label 与 updatedAt，计数与结束时间保持原样。
   */
  public async rename(ownerUid: string, sessionId: string, label: string): Promise<SessionDoc> {
    if (ownerUid == null || ownerUid === '' || sessionId == null || sessionId === '') {
      throw new Error('缺少会话参数')
    }
    const text = typeof label === 'string' ? label.trim() : ''
    if (text === '') throw new Error('会话名称不能为空')

    const active = this.findSession(sessionId)
    if (active != null) {
      if (active.doc.ownerUid !== ownerUid) throw new Error('会话不存在或不属于当前客户端')
      active.doc.label = text
      active.doc.updatedAt = Date.now()
      await this.saveEntry(active)
      active.persisted = true
      return active.doc
    }

    const doc = await this.repo.getSession(sessionId)
    if (doc == null || doc.ownerUid !== ownerUid) throw new Error('会话不存在或不属于当前客户端')
    doc.label = text
    doc.updatedAt = Date.now()
    await this.repo.saveSession(doc)
    return doc
  }

  private findSession(sessionId: string): SessionEntry | null {
    for (const entry of this.sessions.values()) {
      if (entry.doc._id === sessionId) return entry
    }
    return null
  }

  /**
   * 手动删除/清空后扣减会话计数：会话文档只由本服务写，避免和内存计数撞 _rev。
   * 历史会话从库里读最新一份再扣；记录已不存在时直接跳过。
   */
  public async applyRecordRemoval(
    sessionId: string,
    removedCount: number,
    removedBytes: number
  ): Promise<void> {
    if (removedCount <= 0) return
    const apply = (doc: SessionDoc) => {
      doc.recordCount = Math.max(0, doc.recordCount - removedCount)
      doc.bytes = Math.max(0, doc.bytes - removedBytes)
      doc.updatedAt = Date.now()
    }

    const active = this.findSession(sessionId)
    if (active != null) {
      apply(active.doc)
      await this.saveEntry(active)
      active.persisted = true
      return
    }

    const doc = await this.repo.getSession(sessionId)
    if (doc == null) return
    apply(doc)
    await this.repo.saveSession(doc)
  }

  private async persistDropped(): Promise<void> {
    const dropped = this.pendingDropped
    if (dropped <= 0) return
    try {
      const meta = this.meta ?? await this.repo.getMeta()
      const next = await this.repo.updateMeta({
        droppedRecords: (meta?.droppedRecords ?? 0) + dropped,
      })
      this.meta = next
      this.pendingDropped -= dropped
    } catch (err) {
      this.markDegraded(err)
    }
  }

  private nextSeq(at: number): string {
    const time = Number.isFinite(at) ? Math.floor(at) : Date.now()
    const counter = (this.seqCounters.get(time) ?? -1) + 1
    this.seqCounters.set(time, counter)
    // 只保留最近 256 个毫秒槽，长时间挂机也不会一直增长
    if (this.seqCounters.size > 256) {
      const oldest = this.seqCounters.keys().next().value
      if (oldest != null && oldest !== time) this.seqCounters.delete(oldest)
    }
    return captureSeq(time, counter)
  }

  private markDegraded(err: unknown): void {
    this.degraded = true
    this.lastError = errorText(err)
    console.warn('session record write failed:', this.lastError)
  }

  /** 停止定时器并尝试写完队列；未写完的记录允许丢失，不阻塞退出 */
  public async shutdown(): Promise<void> {
    this.stopped = true
    if (this.cleanupTimer != null) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    if (this.flushTimer != null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.pending.clear()
    await Promise.race([
      this.flush().catch(() => undefined),
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, SESSION_SHUTDOWN_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
    await this.endSessions()
  }

  /** 应用退出时给本次运行创建且已落过盘的会话补 endedAt；没能写成的记录不生成空会话 */
  private async endSessions(): Promise<void> {
    const endedAt = Date.now()
    for (const entry of this.sessions.values()) {
      if (!entry.persisted) continue
      entry.doc.endedAt = endedAt
      entry.doc.updatedAt = endedAt
      try {
        await this.saveEntry(entry)
      } catch (err) {
        this.markDegraded(err)
      }
    }
    this.sessions.clear()
  }
}
