import { defineStore } from 'pinia'
import { ProxyMock } from '@shared/proxy.models'


// 单条响应在主进程已截断到 1MB，40 条是展示上限，避免长时间挂机内存持续增长
export const MAX_RECORDS = 40

type RecordItem = ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord

function isSocket(record: RecordItem): record is ProxyMock.SocketRecord {
  return record.type === ProxyMock.ProxyType.SOCKET
}

function isLiveSocket(record: RecordItem): boolean {
  return isSocket(record) && record.wsPhase !== 'close'
}

// 失败行保留下来供排查：HTTP 4xx/5xx 与带错误码的 WS 关闭行不参与淘汰
function isFailedRecord(record: RecordItem | undefined): boolean {
  if (record == null) return false
  if (isSocket(record)) return record.wsPhase === 'close' && record.errorCode != null
  return Number((record as ProxyMock.ProxyRequestRecord).statusCode ?? 0) >= 400
}

function urlMatches(url: unknown, keyword: string): boolean {
  return String(url ?? '').indexOf(keyword) != -1
}

export const ProxyRecordStore = defineStore('ProxyRecords', {
  state: () => {
    return {
      proxyTypes: [String(ProxyMock.ProxyType.REQUEST), String(ProxyMock.ProxyType.SOCKET)],
      filterKeyword: '' as string | number,
      // 当前客户端作用域：空串表示不按 uid 过滤（尚未选中任何客户端时）
      sourceUid: '' as string,
      curRecordId: -1,
      records: new Map() as Map<number, RecordItem>,
      // 记录插入顺序，淘汰时按队列头部清理
      order: [] as number[],
      // 因超过展示上限被清理的条数，列表页据此提示一次
      trimmedCount: 0,
    }
  },
  getters: {
    // 过滤只影响展示，原始记录保留，清空关键字后可以恢复
    visibleRecords(state): RecordItem[] {
      const types = state.proxyTypes
      const keyword = String(state.filterKeyword ?? '')
      const hasKeyword = keyword.length > 0
      const sourceUid = state.sourceUid
      // 勾选项在每次重算里先折算成布尔标记：记录条数 × 每条多次 indexOf 变成每条一次判空
      const showRequest = types.indexOf(String(ProxyMock.ProxyType.REQUEST)) != -1
      const showSocket = types.indexOf(String(ProxyMock.ProxyType.SOCKET)) != -1
      const showStatistics = types.indexOf(String(ProxyMock.ProxyType.STATISTICS)) != -1

      const result: RecordItem[] = []
      for (let i = state.order.length - 1; i >= 0; i--) {
        const record = state.records.get(state.order[i])
        if (record == null) continue
        // 列表只展示所选客户端发起的记录，其余客户端的请求仍在内存里，切回去即可见
        if (sourceUid !== '' && record.uid !== sourceUid) continue

        if (record.type == ProxyMock.ProxyType.REQUEST_START
          || record.type == ProxyMock.ProxyType.REQUEST_END) {
          // 请求记录的关键字为空时 indexOf('') 恒为 0，与原先只判勾选一致
          if (!showRequest || !urlMatches((record as ProxyMock.ProxyRequestRecord).url, keyword)) continue
        } else if (isSocket(record)) {
          if (!showSocket || (hasKeyword && !urlMatches(record.url, keyword))) continue
        } else if (record.type == ProxyMock.ProxyType.STATISTICS) {
          if (!showStatistics) continue
        } else if (hasKeyword && !urlMatches((record as ProxyMock.ProxyRequestRecord).url, keyword)) {
          continue
        }

        result.push(record)
      }
      // Socket 连接始终排在最前
      result.sort((a, b) => {
        const aIsSocket = isSocket(a) ? 0 : 1
        const bIsSocket = isSocket(b) ? 0 : 1
        return aIsSocket - bIsSocket
      })
      return result
    },
    // 5030 入口徽标：只统计仍在进行的连接，不受列表淘汰影响
    activeSocketCount(state): number {
      let count = 0
      state.records.forEach(it => {
        if (!isLiveSocket(it)) return
        if (state.sourceUid !== '' && it.uid !== state.sourceUid) return
        count++
      })
      return count
    },
  },
  actions: {
    // 切换客户端作用域：列表与 5030 徽标一起换到该 uid，选中项不属于新作用域时清空
    setSourceUid(uid: string | null) {
      const next = uid ?? ''
      if (this.sourceUid === next) return
      this.sourceUid = next
      if (next === '') return
      const cur = this.records.get(this.curRecordId)
      if (cur != null && cur.uid !== next) this.curRecordId = -1
    },
    // 刷新/新窗口时恢复仍在进行的连接（只补缺失项，不覆盖实时帧）
    applySocketSnapshot(records: ProxyMock.SocketRecord[]) {
      for (const record of records ?? []) {
        if (this.records.has(record.id)) continue
        this.insertRecord(record)
      }
    },
    insertRecord(record: RecordItem) {
      if (!this.records.has(record.id)) this.order.push(record.id)
      this.records.set(record.id, record)
      this.trimRecords()
    },
    updateRecord(record: RecordItem) {
      switch (record.type) {
        case ProxyMock.ProxyType.REQUEST_START:
          this.insertRecord(record)
          break
        case ProxyMock.ProxyType.STATISTICS:
          // 埋点记录也复用通用响应预览，结束记录的 JSON 文本按普通请求同样的口径解析
          if (record.responseData != null) {
            record.responseData = this.parseResponseData(record.responseData)
          }
          this.insertRecord(record)
          break
        case ProxyMock.ProxyType.REQUEST_END:
          if (!this.records.has(record.id)) { return }
          let proxyRecord = record as ProxyMock.ProxyRequestRecord
          let tmpRecord = this.records.get(record.id) as ProxyMock.ProxyRequestRecord
          tmpRecord.isMock = proxyRecord.isMock
          tmpRecord.type = proxyRecord.type
          tmpRecord.responseHeaders = proxyRecord.responseHeaders
          tmpRecord.responseData = this.parseResponseData(proxyRecord.responseData)
          tmpRecord.responseBodySize = proxyRecord.responseBodySize
          tmpRecord.statusCode = proxyRecord.statusCode
          tmpRecord.time = proxyRecord.time
          // 命中/未命中元数据随 REQUEST_END 合并，详情页据此渲染 Mock 区块
          tmpRecord.mock = proxyRecord.mock
          // 真实转发的阶段耗时同样只在这条结束记录里，必须一起合并
          tmpRecord.timings = proxyRecord.timings
          break
        case ProxyMock.ProxyType.SOCKET:
          this.updateSocketRecord(record as ProxyMock.SocketRecord)
          break
        default:
          console.error("unsupport record type")
      }

      // 淘汰逻辑会跳过当前选中项，这里仅做兜底
      if (this.curRecordId != -1 && !this.records.has(this.curRecordId)) this.curRecordId = -1
    },
    updateSocketRecord(record: ProxyMock.SocketRecord) {
      const existing = this.records.get(record.id) as ProxyMock.SocketRecord
      if (existing == null) {
        // 失败连接只推 close；刷新后也可能先收到 frames/close，都按新行补入
        record.frames = record.wsPhase === 'frames' ? (record.frames ?? []) : []
        this.insertRecord(record)
        return
      }

      if (record.wsPhase === 'frames') {
        // 原地追加、超限从头部裁掉：每批只有新增帧参与操作，不再整表 concat + slice 拷一遍旧帧
        const frames = existing.frames ?? (existing.frames = [])
        for (const frame of record.frames ?? []) frames.push(frame)
        // 主进程已按同一个上限截断，这里兜底防止窗口重开/异常批次突破上限
        const overflow = frames.length - ProxyMock.SOCKET_MAX_FRAMES
        if (overflow > 0) frames.splice(0, overflow)
        existing.frameCount = record.frameCount ?? existing.frameCount
        existing.droppedFrames = record.droppedFrames ?? existing.droppedFrames
        existing.bytesSent = record.bytesSent ?? existing.bytesSent
        existing.bytesReceived = record.bytesReceived ?? existing.bytesReceived
        existing.wsPhase = 'frames'
        return
      }

      if (record.wsPhase === 'open') {
        existing.wsPhase = 'open'
        existing.url = record.url ?? existing.url
        existing.subprotocol = record.subprotocol ?? existing.subprotocol
        existing.requestHeaders = record.requestHeaders ?? existing.requestHeaders
        existing.responseHeaders = record.responseHeaders ?? existing.responseHeaders
        return
      }

      // close：不删行，把关闭码/原因/关闭方与时长并进原记录，列表里仍可复查
      existing.wsPhase = 'close'
      existing.closeCode = record.closeCode ?? existing.closeCode
      existing.closeReason = record.closeReason ?? existing.closeReason
      existing.closeBy = record.closeBy ?? existing.closeBy
      existing.time = record.time ?? existing.time
      existing.errorCode = record.errorCode ?? existing.errorCode
      existing.errorMessage = record.errorMessage ?? existing.errorMessage
      existing.bytesSent = record.bytesSent ?? existing.bytesSent
      existing.bytesReceived = record.bytesReceived ?? existing.bytesReceived
      existing.frameCount = record.frameCount ?? existing.frameCount
      existing.droppedFrames = record.droppedFrames ?? existing.droppedFrames
    },
    removeRecord(id: number) {
      const idx = this.order.indexOf(id)
      if (idx >= 0) this.order.splice(idx, 1)
      this.records.delete(id)
      if (this.curRecordId === id) this.curRecordId = -1
    },
    trimRecords() {
      while (this.order.length > MAX_RECORDS) {
        // 选中项、进行中的连接与失败行不参与淘汰，避免详情、5030 徽标或排查线索丢失
        const evictedIdx = this.order.findIndex(id => id !== this.curRecordId
          && !isLiveSocket(this.records.get(id))
          && !isFailedRecord(this.records.get(id)))
        if (evictedIdx < 0) break
        const [evicted] = this.order.splice(evictedIdx, 1)
        this.records.delete(evicted)
        this.trimmedCount++
      }
    },
    parseResponseData(data: any) {
      if (data == null) return null
      if (typeof data !== 'string') return data
      try {
        return JSON.parse(data)
      } catch (err) {
        // 非 JSON 响应（如 text/plain、错误信息）直接按原文展示
        return data
      }
    },
    clearRecords(): void {
      this.records.clear()
      this.order.length = 0
      this.curRecordId = -1
      this.trimmedCount = 0
    },
    curRecord() {
      return this.records.get(this.curRecordId)
    }
  }
})
