import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

// 记录旁路契约：真实 PouchDB 临时目录 + electron 的 userData 替身。
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-record-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_RECORD_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_RECORD_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRecordService } = await import('@main/service/session-record.service')
const { SessionRepo } = await import('@main/repository/session.repo')
const { ProxyMock } = await import('@shared/proxy.models')

const BASE = 1_700_000_000_000

function startRecord(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: ProxyMock.ProxyType.REQUEST_START,
    uid: 'u1',
    url: `https://api.test/items/${id}`,
    method: 'POST',
    headers: { 'x-mock-host': 'api.test', 'content-type': 'application/json' },
    requestData: { id },
    requestBodySize: 9,
    data: JSON.stringify({ id }),
    timestamp: BASE + id,
    ...extra,
  } as any
}

function endRecord(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: ProxyMock.ProxyType.REQUEST_END,
    uid: 'u1',
    url: `https://api.test/items/${id}`,
    statusCode: 200,
    responseHeaders: { 'content-type': 'application/json' },
    responseData: JSON.stringify({ ok: true }),
    responseBodySize: 11,
    time: 12,
    isMock: false,
    ...extra,
  } as any
}

async function onlySession(repo: InstanceType<typeof SessionRepo>, ownerUid: string) {
  const page = await repo.listSessions(ownerUid)
  assert.equal(page.items.length, 1)
  return page.items[0]
}

describe('记录旁路与 START/END 合并', () => {
  let repo: InstanceType<typeof SessionRepo>
  let service: InstanceType<typeof SessionRecordService>

  before(async () => {
    repo = new SessionRepo()
    // 队列上限压到 2 条，让溢出用例不必写满 1000 条；其余用例每次只入队一条
    service = new SessionRecordService({ queueMax: 2, batchSize: 100, autoCleanup: false })
    ;(service as any).repo = repo
    await service.init()
  })

  after(async () => {
    await service.shutdown()
    await repo.close()
    try {
      rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // Windows 下 PouchDB 视图库句柄可能延迟释放，临时目录交给系统清理
    }
  })

  it('START + END 合并为完整记录并计入会话', async () => {
    service.observe('owner-merge', startRecord(1))
    service.observe('owner-merge', endRecord(1))
    await service.flush()

    const session = await onlySession(repo, 'owner-merge')
    assert.equal(session.recordCount, 1)
    const page = await repo.listSummaries(session._id)
    assert.equal(page.items.length, 1)

    const record = await repo.getRecord(page.items[0].recordId)
    assert.equal(record?.method, 'POST')
    assert.equal(record?.requestData?.id, 1)
    assert.equal(record?.statusCode, 200)
    assert.equal(record?.responseData, JSON.stringify({ ok: true }))
    assert.equal(record?.partial, undefined)
  })

  it('只有 END 时标记 partial 并仍落盘', async () => {
    service.observe('owner-partial', endRecord(2))
    await service.flush()

    const session = await onlySession(repo, 'owner-partial')
    const page = await repo.listSummaries(session._id)
    const record = await repo.getRecord(page.items[0].recordId)
    assert.equal(record?.partial, true)
    assert.equal(record?.method, undefined)
    assert.equal(record?.statusCode, 200)
  })

  it('第二条 START 的请求体预览覆盖第一条，Mock 标记保留', async () => {
    service.observe('owner-stream', startRecord(3, { data: null, requestBodySize: 0 }))
    service.observe('owner-stream', startRecord(3, { data: JSON.stringify({ stream: 1 }), requestBodySize: 15 }))
    service.observe('owner-stream', endRecord(3, { isMock: true, mock: { hit: true } }))
    await service.flush()

    const session = await onlySession(repo, 'owner-stream')
    const page = await repo.listSummaries(session._id)
    const record = await repo.getRecord(page.items[0].recordId)
    assert.equal(record?.requestBodySize, 15)
    assert.equal(record?.requestData?.id, 3)
    assert.equal(record?.isMock, true)
    assert.equal(record?.partial, undefined)
  })

  it('乱序完成的同毫秒记录 seq 不重复', async () => {
    for (const [id, timestamp] of [[30, BASE + 300], [31, BASE + 400], [32, BASE + 300]] as const) {
      service.observe('owner-seq', startRecord(id, { timestamp }))
      service.observe('owner-seq', endRecord(id))
      await service.flush()
    }

    const session = await onlySession(repo, 'owner-seq')
    const page = await repo.listSummaries(session._id)
    assert.equal(page.items.length, 3)
    assert.equal(new Set(page.items.map(it => it.seq)).size, 3)
  })

  it('统计、WS 与无 owner 的记录不落盘', async () => {
    service.observe('owner-skip', {
      id: 4,
      type: ProxyMock.ProxyType.STATISTICS,
      uid: 'u1',
      statistics: { bps: [] },
    } as any)
    service.observe('owner-skip', {
      id: 5,
      type: ProxyMock.ProxyType.SOCKET,
      uid: 'u1',
      wsPhase: 'open',
      wsId: 1,
    } as any)
    service.observe(null, endRecord(6))
    await service.flush()

    const page = await repo.listSessions('owner-skip')
    assert.equal(page.items.length, 0)
  })

  it('队列满时丢最旧记录并累加 droppedRecords', async () => {
    for (const id of [10, 11, 12]) service.observe('owner-drop', endRecord(id))
    await service.flush()

    const meta = await repo.getMeta()
    assert.equal(meta?.droppedRecords, 1)

    const session = await onlySession(repo, 'owner-drop')
    assert.equal(session.recordCount, 2)
    const page = await repo.listSummaries(session._id)
    assert.deepEqual(page.items.map(it => it.url).sort(), [
      'https://api.test/items/11',
      'https://api.test/items/12',
    ])
  })

  it('同一 owner + uid 本次运行复用会话，startedAt 取首条记录时间', async () => {
    service.observe('owner-life', startRecord(40, { timestamp: BASE + 40 }))
    service.observe('owner-life', endRecord(40))
    await service.flush()
    service.observe('owner-life', startRecord(41, { timestamp: BASE + 41 }))
    service.observe('owner-life', endRecord(41))
    await service.flush()

    const session = await onlySession(repo, 'owner-life')
    assert.equal(session.recordCount, 2)
    assert.equal(session.startedAt, BASE + 40)
    assert.equal(session.endedAt, undefined)
    const page = await repo.listSummaries(session._id)
    assert.equal(page.items.length, session.recordCount)
  })

  it('重启后同一 uid 新建会话，退出只结束自己写的会话', async () => {
    const restarted = new SessionRecordService({ autoCleanup: false })
    ;(restarted as any).repo = repo
    await restarted.init()
    restarted.observe('owner-life', startRecord(42, { timestamp: BASE + 42 }))
    restarted.observe('owner-life', endRecord(42))
    await restarted.flush()

    const sessions = await repo.listSessions('owner-life')
    assert.equal(sessions.items.length, 2)
    assert.equal(new Set(sessions.items.map(it => it._id)).size, 2)

    await restarted.shutdown()
    const afterShutdown = await repo.listSessions('owner-life')
    assert.ok(afterShutdown.items.find(it => it.recordCount === 1)?.endedAt != null)
    // 仍在本次进程里的会话由原来的 service 继续写入，不被重启实例结束
    assert.equal(afterShutdown.items.find(it => it.recordCount === 2)?.endedAt, undefined)
  })

  it('shutdown 后重新 init 能恢复写入', async () => {
    const revived = new SessionRecordService({ autoCleanup: false })
    ;(revived as any).repo = repo
    await revived.init()
    revived.observe('owner-revive', startRecord(70))
    revived.observe('owner-revive', endRecord(70))
    await revived.flush()
    await revived.shutdown()

    // 端口切换会 stop 后再 start：同一个实例必须能重新打开队列
    await revived.init()
    revived.observe('owner-revive', startRecord(71))
    revived.observe('owner-revive', endRecord(71))
    await revived.flush()

    const sessions = await repo.listSessions('owner-revive')
    assert.equal(sessions.items.length, 2)
    assert.equal(sessions.items.reduce((sum, it) => sum + it.recordCount, 0), 2)
    await revived.shutdown()
  })

  it('重命名只改标签并即时反映到会话列表', async () => {
    service.observe('owner-rename', startRecord(50))
    service.observe('owner-rename', endRecord(50))
    await service.flush()

    const before = await onlySession(repo, 'owner-rename')
    const renamed = await service.rename('owner-rename', before._id, '  联调会话  ')
    assert.equal(renamed.label, '联调会话')
    assert.equal(renamed.recordCount, before.recordCount)
    assert.equal(renamed.startedAt, before.startedAt)

    const page = await repo.listSessions('owner-rename')
    assert.equal(page.items[0].label, '联调会话')
    assert.ok(page.items[0].updatedAt >= before.updatedAt)
  })

  it('重启后能重命名历史会话，已结束时间保持不变', async () => {
    const writer = new SessionRecordService({ autoCleanup: false })
    ;(writer as any).repo = repo
    await writer.init()
    writer.observe('owner-history', startRecord(60))
    writer.observe('owner-history', endRecord(60))
    await writer.flush()
    await writer.shutdown()

    const history = await onlySession(repo, 'owner-history')
    const renamed = await service.rename('owner-history', history._id, '历史会话')
    assert.equal(renamed.label, '历史会话')
    assert.equal(renamed.endedAt, history.endedAt)
  })

  it('跨 owner 或空名称的重命名被拒绝', async () => {
    const session = await onlySession(repo, 'owner-rename')
    await assert.rejects(() => service.rename('owner-other', session._id, '别人的会话'))
    await assert.rejects(() => service.rename('owner-rename', session._id, '   '))
  })
})

describe('写入降级', () => {
  it('写入失败重试一次后只标记降级，不向调用方抛错', async () => {
    const meta = {
      _id: 'session_schema_meta',
      type: 'meta',
      version: 1,
      retentionDays: 7,
      sizeLimitBytes: 1024,
      droppedRecords: 0,
      updatedAt: 0,
    } as any
    let writes = 0
    const fakeRepo = {
      init: async () => undefined,
      getMeta: async () => meta,
      updateMeta: async (patch: any) => ({ ...meta, ...patch }),
      putDocs: async () => {
        writes += 1
        throw new Error('disk full')
      },
      saveSession: async () => undefined,
    }

    const service = new SessionRecordService({ autoCleanup: false })
    ;(service as any).repo = fakeRepo
    await service.init()

    assert.doesNotThrow(() => {
      service.observe('owner-broken', startRecord(20))
      service.observe('owner-broken', endRecord(20))
    })
    await service.flush()

    assert.equal(writes, 2)
    assert.equal(service.storageState, 'degraded')
    assert.match(service.error, /disk full/)
    await service.shutdown()
  })
})
