import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

// 历史链路集成：真实 PouchDB 临时目录，串起写入、退出、重启、查询与降级
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-history-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_HISTORY_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_HISTORY_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRecordService } = await import('@main/service/session-record.service')
const { SessionRepo } = await import('@main/repository/session.repo')
const docs = await import('@main/repository/session.docs')
const { ProxyMock } = await import('@shared/proxy.models')

const OWNER = 'owner-history'
const OTHER_OWNER = 'owner-other'
const BASE = 1_700_000_000_000

function startRecord(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: ProxyMock.ProxyType.REQUEST_START,
    uid: 'u1',
    url: `https://api.test/items/${id}`,
    method: 'POST',
    headers: { 'x-mock-host': 'api.test', authorization: 'Bearer secret' },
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

function summaryBundle(
  sessionId: string,
  ownerUid: string,
  index: number,
  input: { method: string; host: string; statusCode: number; uid: string }
) {
  const capturedAt = BASE + index
  const url = index % 5 === 0
    ? `https://${input.host}/orders/${index}`
    : `https://${input.host}/items/${index}`
  const record = docs.buildRecordDoc(
    {
      id: index,
      type: ProxyMock.ProxyType.REQUEST_END,
      method: input.method,
      url,
      headers: { 'x-mock-host': input.host },
      statusCode: input.statusCode,
      time: 10,
      isMock: false,
    } as any,
    { sessionId, ownerUid, uid: input.uid, origin: 'proxy', capturedAt }
  )
  const summary = docs.buildSummaryDoc(record, {
    sessionId,
    ownerUid,
    uid: input.uid,
    origin: 'proxy',
    seq: docs.captureSeq(capturedAt, index % 10_000),
  })
  return { record, summary }
}

describe('历史记录集成', () => {
  let repo: InstanceType<typeof SessionRepo>
  let service: InstanceType<typeof SessionRecordService>

  before(async () => {
    repo = new SessionRepo()
    await repo.init()
    service = new SessionRecordService({ autoCleanup: false })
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

  it('AC-M10-01 三条请求退出重启后会话与详情一致', async () => {
    for (const id of [1, 2, 3]) {
      service.observe(OWNER, startRecord(id, {
        method: id === 2 ? 'GET' : 'POST',
        headers: { 'x-mock-host': 'api.test', authorization: `Bearer ${id}` },
        data: JSON.stringify({ id }),
      }))
      service.observe(OWNER, endRecord(id, {
        statusCode: id === 3 ? 500 : 200,
        responseData: JSON.stringify({ ok: id }),
        time: 10 + id,
      }))
    }
    await service.flush()
    await service.shutdown()
    await repo.close()

    // 模拟应用重启：同一数据目录重新打开
    repo = new SessionRepo()
    await repo.init()
    service = new SessionRecordService({ autoCleanup: false })
    ;(service as any).repo = repo
    await service.init()

    const sessions = await repo.listSessions(OWNER)
    assert.equal(sessions.items.length, 1)
    assert.equal(sessions.items[0].recordCount, 3)
    assert.ok(sessions.items[0].endedAt != null)

    const page = await repo.listSummaries(sessions.items[0]._id, { limit: 10 })
    assert.equal(page.items.length, 3)
    for (const id of [1, 2, 3]) {
      const summary = page.items.find(it => it.url?.endsWith(`/items/${id}`))
      assert.ok(summary != null)
      const record = await repo.getRecord(summary.recordId)
      assert.equal(record?.requestData?.id, id)
      assert.equal(record?.data, JSON.stringify({ id }))
      assert.equal(record?.headers.authorization, `Bearer ${id}`)
      assert.equal(record?.statusCode, id === 3 ? 500 : 200)
      assert.equal(record?.time, 10 + id)
      assert.equal(record?.responseData, JSON.stringify({ ok: id }))
    }
  })

  it('AC-M10-02/08 筛选、分页与 owner/uid 隔离', async () => {
    const session = docs.newSessionDoc({ ownerUid: OWNER, uid: 'u1', label: '筛选会话', startedAt: BASE })
    await repo.saveSession(session)

    const written: any[] = []
    for (let index = 0; index < 400; index++) {
      const input = {
        method: index % 3 === 0 ? 'POST' : 'GET',
        host: index % 2 === 0 ? 'api.test' : 'other.test',
        statusCode: index % 10 === 0 ? 500 : index % 10 === 1 ? 404 : 200,
        uid: index % 4 === 0 ? 'u2' : 'u1',
      }
      const bundle = summaryBundle(session._id, OWNER, index, input)
      written.push(bundle.record, bundle.summary)
    }
    await repo.putDocs(written)

    const otherSession = docs.newSessionDoc({ ownerUid: OTHER_OWNER, uid: 'u9', label: '他人会话', startedAt: BASE })
    await repo.saveSession(otherSession)
    const otherDocs: any[] = []
    for (let index = 0; index < 10; index++) {
      const bundle = summaryBundle(otherSession._id, OTHER_OWNER, index, {
        method: 'GET', host: 'other.test', statusCode: 200, uid: 'u9',
      })
      otherDocs.push(bundle.record, bundle.summary)
    }
    await repo.putDocs(otherDocs)

    const query = (extra: Record<string, unknown>) =>
      repo.querySummaries({ ownerUid: OWNER, sessionId: session._id, limit: 200, ...extra })

    assert.equal((await query({ method: 'post' })).items.length, 134)
    assert.equal((await query({ statusClass: '5xx' })).items.length, 40)
    assert.equal((await query({ statusClass: '4xx' })).items.length, 40)
    assert.equal((await query({ host: 'other.test' })).items.length, 200)
    assert.equal((await query({ uid: 'u2' })).items.length, 100)
    assert.equal((await query({ keyword: '/orders/' })).items.length, 80)
    assert.equal((await query({ method: 'post', keyword: '/orders/' })).items.length, 27)

    // 跨 owner 隔离：别人的记录不会出现在当前 owner 的任意查询里
    assert.equal((await repo.querySummaries({ ownerUid: OTHER_OWNER, limit: 50 })).items.length, 10)
    const mine = await repo.querySummaries({ ownerUid: OWNER, limit: 200 })
    assert.ok(mine.items.every(it => it.ownerUid === OWNER))

    // 游标分页：400 条按 37 条一页取完，无重复、无遗漏
    const seen: string[] = []
    let cursor: string | undefined
    for (;;) {
      const page = await repo.querySummaries({
        ownerUid: OWNER, sessionId: session._id, limit: 37, cursor,
      })
      seen.push(...page.items.map(it => it._id))
      if (!page.hasMore) break
      assert.ok(page.nextCursor)
      cursor = page.nextCursor
      assert.ok(seen.length <= 400)
    }
    assert.equal(seen.length, 400)
    assert.equal(new Set(seen).size, 400)

    // 未注册 UID 不落盘：owner 为空时 observe 直接返回，不创建会话
    service.observe('', startRecord(900))
    service.observe(null, endRecord(900))
    await service.flush()
    assert.equal((await repo.listSessions('')).items.length, 0)
  })

  it('AC-M10-08 存储写入失败只降级，不向调用方抛错', async () => {
    const original = repo.putDocs.bind(repo)
    ;(repo as any).putDocs = async () => {
      throw new Error('disk full')
    }
    assert.doesNotThrow(() => {
      service.observe(OWNER, startRecord(901))
      service.observe(OWNER, endRecord(901))
    })
    await service.flush()
    assert.equal(service.storageState, 'degraded')
    assert.match(service.error, /disk full/)
    ;(repo as any).putDocs = original
  })
})
