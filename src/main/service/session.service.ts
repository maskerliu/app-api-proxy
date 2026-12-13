import { inject, injectable } from 'inversify'
import {
  SESSION_RETENTION_DAYS_DEFAULT,
  SESSION_SIZE_LIMIT_BYTES,
  type PageResult,
  type SessionDoc,
  type SessionRecordDoc,
  type SessionRecordQuery,
  type SessionRecordSummaryDoc,
  type SessionStorageInfo,
} from '@shared/session.models'
import { IOC_TYPES } from '../constants'
import { SessionRepo } from '../repository/session.repo'
import { SessionRecordService } from './session-record.service'

/** 清空与批量删除按批处理，避免一次 bulkDocs 塞入过多文档 */
const REMOVE_BATCH = 200

/**
 * 历史读面：会话列表、摘要分页、详情、收藏、删除与清空。
 * 会话文档的计数只由 `SessionRecordService` 写，本服务只把删除量交给它扣减。
 */
@injectable()
export class SessionService {
  @inject(IOC_TYPES.SessionRepo)
  private repo: SessionRepo
  @inject(IOC_TYPES.SessionRecordService)
  private recorder: SessionRecordService

  public listSessions(
    ownerUid: string,
    uid?: string,
    cursor?: string,
    limit?: number
  ): Promise<PageResult<SessionDoc>> {
    this.requireOwner(ownerUid)
    return this.repo.listSessions(ownerUid, { uid, cursor, limit })
  }

  public listRecords(query: SessionRecordQuery): Promise<PageResult<SessionRecordSummaryDoc>> {
    this.requireOwner(query.ownerUid)
    return this.repo.querySummaries(query)
  }

  /** 存储状态：保留配置、用量与降级信息，供历史面板顶部展示 */
  public async getStorageInfo(): Promise<SessionStorageInfo> {
    const [meta, stats] = await Promise.all([this.repo.getMeta(), this.repo.stats()])
    return {
      retentionDays: meta?.retentionDays ?? SESSION_RETENTION_DAYS_DEFAULT,
      sizeLimitBytes: meta?.sizeLimitBytes ?? SESSION_SIZE_LIMIT_BYTES,
      usedBytes: stats.usedBytes,
      recordCount: stats.recordCount,
      sessionCount: stats.sessionCount,
      droppedRecords: meta?.droppedRecords ?? 0,
      lastCleanupAt: meta?.lastCleanupAt,
      storageState: this.recorder.storageState,
      error: this.recorder.error || undefined,
    }
  }

  public async getRecord(ownerUid: string, id: string): Promise<SessionRecordDoc> {
    this.requireOwner(ownerUid)
    if (id == null || id === '') throw new Error('缺少记录 ID')
    const record = await this.repo.getRecord(id)
    if (record == null || record.ownerUid !== ownerUid) throw new Error('记录不存在或已被清理')
    return record
  }

  public async setFavorite(
    ownerUid: string,
    summaryId: string,
    favorite: boolean
  ): Promise<SessionRecordSummaryDoc> {
    this.requireOwner(ownerUid)
    if (summaryId == null || summaryId === '') throw new Error('缺少记录 ID')
    if (typeof favorite !== 'boolean') throw new Error('缺少收藏状态')
    const summary = await this.repo.getSummary(summaryId)
    if (summary == null || summary.ownerUid !== ownerUid) throw new Error('记录不存在或已被清理')
    summary.favorite = favorite ? true : undefined
    await this.repo.saveSummary(summary)
    return summary
  }

  /** 批量删除：只认本 owner 的摘要，跨 owner 的 id 直接忽略 */
  public async deleteRecords(ownerUid: string, ids: string[]): Promise<number> {
    this.requireOwner(ownerUid)
    if (!Array.isArray(ids) || ids.length === 0) throw new Error('缺少要删除的记录')
    const wanted = [...new Set(ids.filter(it => typeof it === 'string' && it !== ''))]
    if (wanted.length === 0) throw new Error('缺少要删除的记录')

    const summaries = (await this.repo.getSummaries(wanted))
      .filter(it => it.ownerUid === ownerUid)
    return this.removeSummaries(summaries)
  }

  /** 清空：不传 sessionId 表示当前 owner 的全部历史；会话文档保留，计数归零 */
  public async clearRecords(ownerUid: string, sessionId?: string): Promise<number> {
    this.requireOwner(ownerUid)
    const scope = sessionId == null || sessionId === '' ? undefined : sessionId
    if (scope != null) {
      const session = await this.repo.getSession(scope)
      if (session == null || session.ownerUid !== ownerUid) {
        throw new Error('会话不存在或不属于当前客户端')
      }
    }

    let removed = 0
    for (;;) {
      // 每轮都从最新一条重新取：删掉的记录会从视图消失，不需要维护游标
      const page = await this.repo.querySummaries({
        ownerUid,
        sessionId: scope,
        limit: REMOVE_BATCH,
      })
      if (page.items.length === 0) break
      const count = await this.removeSummaries(page.items)
      if (count === 0) break
      removed += count
    }
    return removed
  }

  /** 摘要与完整记录一起删，再按会话扣减计数 */
  private async removeSummaries(summaries: SessionRecordSummaryDoc[]): Promise<number> {
    if (summaries.length === 0) return 0
    const groups = new Map<string, { count: number; bytes: number }>()
    for (const summary of summaries) {
      const group = groups.get(summary.sessionId) ?? { count: 0, bytes: 0 }
      group.count += 1
      group.bytes += Number(summary.bytes ?? 0) || 0
      groups.set(summary.sessionId, group)
    }

    await this.repo.removeDocs(summaries.flatMap(it => [it._id, it.recordId]))
    for (const [sessionId, group] of groups) {
      await this.recorder.applyRecordRemoval(sessionId, group.count, group.bytes)
    }
    return summaries.length
  }

  private requireOwner(ownerUid: string): void {
    if (ownerUid == null || ownerUid === '') throw new Error('缺少 ownerUid')
  }
}
