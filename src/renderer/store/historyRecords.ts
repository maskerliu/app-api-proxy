import { defineStore } from 'pinia'
import { ProxyMock } from '@shared/proxy.models'
import {
  deleteSessionRecords,
  getSessionRecord,
  getSessionRecords,
  getSessions,
  getSessionStorage,
  setSessionRecordFavorite,
} from '@shared/session.api'
import type {
  SessionDoc,
  SessionRecordDoc,
  SessionRecordQuery,
  SessionRecordSummaryDoc,
  SessionStorageInfo,
} from '@shared/session.models'
import { shortSessionLabel } from '../common/format'

/** 历史详情的头部元信息：只在历史模式下传给实时详情组件 */
export interface HistoryDetailMeta {
  sessionId?: string
  sessionLabel?: string
  uid?: string
  origin?: string
  replayOf?: string
  capturedAt?: number
}

/** 历史列表每页条数：比实时 40 条上限大，但保持单次渲染的可控规模 */
const HISTORY_PAGE_SIZE = 50
/** 会话下拉一次拉取的上限：会话数远小于记录数，不做二次分页 */
const SESSION_OPTIONS_LIMIT = 100

type StatusClass = NonNullable<SessionRecordQuery['statusClass']>

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '')
}

/** 历史 record 文档映射回 M01 的实时记录形状，详情与重放共用同一份映射 */
function toLiveRecord(doc: SessionRecordDoc): ProxyMock.ProxyRequestRecord {
  return {
    id: doc.liveId,
    type: ProxyMock.ProxyType.REQUEST_END,
    uid: doc.uid,
    method: doc.method,
    url: doc.url,
    statusCode: doc.statusCode,
    time: doc.time,
    isMock: doc.isMock,
    headers: doc.headers,
    requestData: doc.requestData,
    data: doc.data,
    requestBodySize: doc.requestBodySize,
    responseHeaders: doc.responseHeaders,
    responseData: doc.responseData,
    responseBodySize: doc.responseBodySize,
    mock: doc.mock,
    timings: doc.timings,
    origin: doc.origin,
    replayOf: doc.replayOf,
  }
}

export const HistoryRecordStore = defineStore('HistoryRecords', {
  state: () => ({
    /** 历史归属的 viewer uid；服务端按 ownerUid 隔离窗口数据 */
    ownerUid: '',
    sessions: [] as SessionDoc[],
    /** 空串表示全部会话 */
    sessionId: '',
    keyword: '',
    statusClass: '' as '' | StatusClass,
    favoriteOnly: false,
    items: [] as SessionRecordSummaryDoc[],
    cursor: '',
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: '',
    storage: null as SessionStorageInfo | null,
    storageError: '',
    /** 批量选择：关闭时行点击不改变选择，避免和后续的详情查看抢点击 */
    selectMode: false,
    selected: [] as string[],
    inited: false,
    /** 请求序号：筛选条件快速切换时丢弃过期响应，避免旧结果覆盖新结果 */
    requestSeq: 0,
    /** 当前打开详情的摘要 id，用于行高亮 */
    activeId: '',
    detail: null as SessionRecordDoc | null,
    detailLoading: false,
    detailError: '',
    detailSeq: 0,
  }),
  getters: {
    selectedCount: (state) => state.selected.length,
    hasFilters: (state) => state.keyword !== '' || state.statusClass !== '' || state.favoriteOnly,
    /** 历史 record 文档映射回 M01 的实时记录形状，详情组件无需区分来源 */
    detailRecord(state): ProxyMock.ProxyRequestRecord | null {
      const doc = state.detail
      return doc == null ? null : toLiveRecord(doc)
    },
    detailMeta(state): HistoryDetailMeta | null {
      const doc = state.detail
      if (doc == null) return null
      const session = state.sessions.find(it => it._id === doc.sessionId)
      return {
        sessionId: doc.sessionId,
        sessionLabel: session == null ? undefined : shortSessionLabel(session.label),
        uid: doc.uid,
        origin: doc.origin,
        replayOf: doc.replayOf,
        capturedAt: doc.capturedAt,
      }
    },
  },
  actions: {
    /** 历史只按 owner 隔离：实时列表的客户端作用域不带进历史，会话下拉负责收窄 */
    configure(ownerUid: string) {
      const owner = ownerUid ?? ''
      if (this.ownerUid === owner) return
      this.ownerUid = owner
      this.resetData()
    },
    resetData() {
      this.sessions = []
      this.sessionId = ''
      this.keyword = ''
      this.statusClass = ''
      this.favoriteOnly = false
      this.items = []
      this.cursor = ''
      this.hasMore = false
      this.error = ''
      this.storage = null
      this.storageError = ''
      this.selectMode = false
      this.selected = []
      this.inited = false
      this.loading = false
      this.loadingMore = false
      this.requestSeq += 1
      this.activeId = ''
      this.detail = null
      this.detailLoading = false
      this.detailError = ''
      this.detailSeq += 1
    },
    /** 切到历史页时调用：已有数据不重复拉，避免来回切标签反复打服务端 */
    async ensureLoaded() {
      if (this.inited || this.ownerUid === '') return
      this.inited = true
      await Promise.all([this.loadSessions(), this.loadStorage()])
      await this.loadRecords(true)
    },
    async refresh() {
      if (this.ownerUid === '') return
      this.inited = true
      await Promise.all([this.loadSessions(), this.loadStorage()])
      await this.loadRecords(true)
    },
    async loadSessions() {
      if (this.ownerUid === '') return
      const ownerUid = this.ownerUid
      try {
        const page = await getSessions({ ownerUid, limit: SESSION_OPTIONS_LIMIT })
        if (ownerUid !== this.ownerUid) return
        this.sessions = page?.items ?? []
      } catch {
        // 会话下拉失败不影响记录列表，错误由记录列表与存储条呈现
        if (ownerUid !== this.ownerUid) return
        this.sessions = []
      }
    },
    async loadStorage() {
      try {
        const info = await getSessionStorage()
        this.storage = info ?? null
        this.storageError = ''
      } catch (err) {
        this.storage = null
        this.storageError = errorText(err)
      }
    },
    async loadRecords(reset: boolean) {
      if (this.ownerUid === '') return
      if (reset) {
        this.loading = true
        this.loadingMore = false
        this.error = ''
      } else {
        if (!this.hasMore || this.loadingMore) return
        this.loadingMore = true
      }
      const seq = ++this.requestSeq
      try {
        const page = await getSessionRecords({
          ownerUid: this.ownerUid,
          sessionId: this.sessionId || undefined,
          statusClass: this.statusClass || undefined,
          favorite: this.favoriteOnly ? true : undefined,
          keyword: this.keyword || undefined,
          cursor: reset ? undefined : this.cursor || undefined,
          limit: HISTORY_PAGE_SIZE,
        })
        if (seq !== this.requestSeq) return
        if (page == null) throw new Error('empty session record page')
        this.items = reset ? page.items : [...this.items, ...page.items]
        this.cursor = page.nextCursor ?? ''
        this.hasMore = page.hasMore
        if (reset) this.selected = []
      } catch (err) {
        if (seq !== this.requestSeq) return
        this.error = errorText(err)
        if (reset) {
          this.items = []
          this.cursor = ''
          this.hasMore = false
        }
      } finally {
        if (seq === this.requestSeq) {
          this.loading = false
          this.loadingMore = false
        }
      }
    },
    loadMore() {
      return this.loadRecords(false)
    },
    setSession(sessionId: string) {
      if (this.sessionId === sessionId) return
      this.sessionId = sessionId
      return this.loadRecords(true)
    },
    setKeyword(keyword: string) {
      const next = (keyword ?? '').trim()
      if (this.keyword === next) return
      this.keyword = next
      return this.loadRecords(true)
    },
    setStatusClass(statusClass: '' | StatusClass) {
      if (this.statusClass === statusClass) return
      this.statusClass = statusClass
      return this.loadRecords(true)
    },
    setFavoriteOnly(enabled: boolean) {
      if (this.favoriteOnly === enabled) return
      this.favoriteOnly = enabled
      return this.loadRecords(true)
    },
    /** 打开历史详情：列表只有摘要，完整请求/响应按 recordId 再取一次 */
    async openRecord(item: SessionRecordSummaryDoc) {
      if (this.activeId === item._id && this.detail != null) return
      const seq = ++this.detailSeq
      this.activeId = item._id
      this.detailLoading = true
      this.detailError = ''
      try {
        const doc = await getSessionRecord(this.ownerUid, item.recordId)
        if (seq !== this.detailSeq) return
        this.detail = doc ?? null
        if (doc == null) this.detailError = errorText('record not found')
      } catch (err) {
        if (seq !== this.detailSeq) return
        this.detail = null
        this.detailError = errorText(err)
      } finally {
        if (seq === this.detailSeq) this.detailLoading = false
      }
    },
    /** 详情加载失败后的重试：仍按当前摘要重新取一次 */
    retryDetail() {
      const item = this.items.find(it => it._id === this.activeId)
      if (item != null) return this.openRecord(item)
    },
    /** 行内重放要完整记录：当前详情就是它时直接复用，否则按 recordId 再取一次 */
    async fetchRecordForReplay(item: SessionRecordSummaryDoc): Promise<ProxyMock.ProxyRequestRecord | null> {
      if (this.detail != null && this.detail._id === item.recordId) return toLiveRecord(this.detail)
      try {
        const doc = await getSessionRecord(this.ownerUid, item.recordId)
        return doc == null ? null : toLiveRecord(doc)
      } catch {
        return null
      }
    },
    /**
     * 按持久化 recordId 打开详情，供「重放自」标签回跳。
     * 目标不在当前筛选列表里时直接取详情，不改动筛选条件。
     */
    async openRecordById(recordId: string): Promise<boolean> {
      if (recordId === '') return false
      const item = this.items.find(it => it.recordId === recordId)
      if (item != null) {
        await this.openRecord(item)
        return this.detail != null
      }

      const seq = ++this.detailSeq
      this.activeId = ''
      this.detailLoading = true
      this.detailError = ''
      try {
        const doc = await getSessionRecord(this.ownerUid, recordId)
        if (seq !== this.detailSeq) return false
        this.detail = doc ?? null
        return doc != null
      } catch {
        if (seq === this.detailSeq) this.detail = null
        return false
      } finally {
        if (seq === this.detailSeq) this.detailLoading = false
      }
    },
    async toggleFavorite(item: SessionRecordSummaryDoc) {
      const next = item.favorite !== true
      try {
        const updated = await setSessionRecordFavorite(this.ownerUid, item._id, next)
        if (updated == null) return
        item.favorite = updated.favorite
        // 只看收藏时取消收藏，当前行不再满足筛选，直接从列表与选择集移除
        if (this.favoriteOnly && !next) {
          this.items = this.items.filter(it => it._id !== item._id)
          this.selected = this.selected.filter(it => it !== item._id)
        }
      } catch {
        // 接口层已提示，保留原状态供用户重试
      }
    },
    toggleSelectMode() {
      this.selectMode = !this.selectMode
      if (!this.selectMode) this.selected = []
    },
    toggleSelect(id: string) {
      if (this.selected.includes(id)) {
        this.selected = this.selected.filter(it => it !== id)
      } else {
        this.selected = [...this.selected, id]
      }
    },
    selectAll() {
      this.selected = this.items.map(it => it._id)
    },
    clearSelection() {
      this.selected = []
    },
    async removeSelected() {
      if (this.selected.length === 0) return 0
      const ids = [...this.selected]
      try {
        const removed = await deleteSessionRecords(this.ownerUid, ids)
        const gone = new Set(ids)
        this.items = this.items.filter(it => !gone.has(it._id))
        this.selected = []
        // 删掉的恰好是当前详情时，关掉右侧详情，避免展示已不存在的记录
        if (gone.has(this.activeId)) {
          this.activeId = ''
          this.detail = null
          this.detailError = ''
          this.detailSeq += 1
        }
        await this.loadStorage()
        // 当前页被删空但后面还有数据时自动补一页，避免列表停在空状态
        if (this.items.length === 0 && this.hasMore) await this.loadRecords(false)
        return removed
      } catch {
        return 0
      }
    },
  },
})
