import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

// 会话库的读写契约：真实 PouchDB 临时目录 + electron 的 userData 替身。
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-repo-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_REPO_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_REPO_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRepo } = await import('@main/repository/session.repo')
const docs = await import('@main/repository/session.docs')
const { SESSION_SCHEMA_VERSION } = await import('@shared/session.models')

const OWNER = 'owner-1'

function proxyRecord(id: number, url: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: 1,
    method: 'GET',
    url,
    headers: { 'x-mock-host': 'api.test', authorization: 'Bearer secret' },
    statusCode: 200,
    ...extra,
  } as any
}

function bundleOf(sessionId: string, index: number, capturedAt: number) {
  const record = docs.buildRecordDoc(
    proxyRecord(index, `https://api.test/items/${index}`),
    { sessionId, ownerUid: OWNER, uid: 'u1', origin: 'proxy', capturedAt }
  )
  const summary = docs.buildSummaryDoc(record, {
    sessionId,
    ownerUid: OWNER,
    uid: 'u1',
    origin: 'proxy',
    seq: docs.captureSeq(capturedAt, index),
  })
  return { record, summary }
}

describe('会话存储契约', () => {
  let repo: InstanceType<typeof SessionRepo>

  before(async () => {
    repo = new SessionRepo()
    await repo.init()
  })

  after(async () => {
    await repo.close()
    try {
      rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // Windows 下 PouchDB 视图库句柄可能延迟释放，临时目录交给系统清理
    }
  })

  it('init 幂等，建默认 meta', async () => {
    await repo.init()
    const meta = await repo.getMeta()
    assert.equal(meta?.version, SESSION_SCHEMA_VERSION)
    assert.equal(meta?.retentionDays, 7)
    assert.equal(meta?.droppedRecords, 0)
  })

  it('排序键按时间正序且同毫秒不并列', () => {
    assert.ok(docs.captureSeq(900, 0) < docs.captureSeq(1000, 0))
    assert.ok(docs.captureSeq(1000, 1) > docs.captureSeq(1000, 0))
  })

  it('searchText 覆盖 URL、方法、状态码与头，并截断', () => {
    const text = docs.buildSearchText({
      method: 'GET',
      url: 'https://api.test/items/1',
      host: 'api.test',
      statusCode: 200,
      headers: { authorization: 'Bearer secret' },
      responseHeaders: { 'content-type': 'application/json' },
    })
    assert.ok(text.includes('https://api.test/items/1'))
    assert.ok(text.includes('get'))
    assert.ok(text.includes('200'))
    assert.ok(text.includes('authorization'))
    assert.ok(text.includes('content-type'))
    const long = docs.buildSearchText({ url: 'https://api.test/' + 'a'.repeat(10000) })
    assert.ok(long.length <= 4096)
  })

  it('会话列表按开始时间倒序分页', async () => {
    for (const startedAt of [100, 200, 300]) {
      await repo.saveSession(docs.newSessionDoc({ ownerUid: OWNER, uid: 'u1', label: `会话 ${startedAt}`, startedAt }))
    }
    const first = await repo.listSessions(OWNER, { limit: 2 })
    assert.deepEqual(first.items.map(it => it.startedAt), [300, 200])
    assert.equal(first.hasMore, true)
    const second = await repo.listSessions(OWNER, { limit: 2, cursor: first.nextCursor })
    assert.deepEqual(second.items.map(it => it.startedAt), [100])
    assert.equal(second.hasMore, false)
  })

  it('摘要按 (sessionId, seq) 游标分页，无重复无遗漏', async () => {
    const sessionId = 'ses_paging'
    const base = 1_700_000_000_000
    const docsToWrite: any[] = []
    for (let i = 0; i < 5; i++) {
      const { record, summary } = bundleOf(sessionId, i, base - i * 10)
      docsToWrite.push(record, summary)
    }
    await repo.putDocs(docsToWrite)

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    for (;;) {
      const page = await repo.listSummaries(sessionId, { limit: 2, cursor })
      pages += 1
      seen.push(...page.items.map(it => it.recordId))
      if (!page.hasMore) break
      cursor = page.nextCursor
      assert.ok(cursor)
      assert.ok(pages < 10)
    }
    assert.equal(pages, 3)
    assert.equal(seen.length, 5)
    assert.equal(new Set(seen).size, 5)
    // 最新一条在最前
    assert.equal(seen[0], docsToWrite[0]._id)
  })

  it('详情按 recordId 取回完整记录', async () => {
    const sessionId = 'ses_detail'
    const { record } = bundleOf(sessionId, 1, 1_700_000_100_000)
    record.requestData = { hello: 'world' }
    await repo.putDocs([record])
    const stored = await repo.getRecord(record._id)
    assert.equal(stored?.requestData?.hello, 'world')
    assert.equal(stored?.sessionId, sessionId)
  })

  it('摘要查询在视图上按结构化条件过滤', async () => {
    const sessionId = 'ses_query'
    const base = 1_700_000_300_000
    const inputs = [
      { i: 0, method: 'GET', url: 'https://api.test/users/1', host: 'api.test', statusCode: 200, uid: 'u1', isMock: false, origin: 'proxy' },
      { i: 1, method: 'POST', url: 'https://api.test/users', host: 'api.test', statusCode: 201, uid: 'u1', isMock: false, origin: 'proxy' },
      { i: 2, method: 'GET', url: 'https://other.test/orders', host: 'other.test', statusCode: 500, uid: 'u2', isMock: true, origin: 'composer' },
      { i: 3, method: 'GET', url: 'https://api.test/offline', host: 'api.test', statusCode: undefined, uid: 'u2', isMock: false, origin: 'proxy' },
    ]
    const written: any[] = []
    for (const input of inputs) {
      const record = docs.buildRecordDoc(
        proxyRecord(input.i, input.url, { method: input.method, statusCode: input.statusCode, isMock: input.isMock }),
        { sessionId, ownerUid: OWNER, uid: input.uid, origin: input.origin, capturedAt: base - input.i * 10 }
      )
      record.host = input.host
      const summary = docs.buildSummaryDoc(record, {
        sessionId, ownerUid: OWNER, uid: input.uid, origin: input.origin,
        seq: docs.captureSeq(base - input.i * 10, input.i),
      })
      written.push(record, summary)
    }
    await repo.putDocs(written)

    const urls = async (query: any) =>
      (await repo.querySummaries({ ownerUid: OWNER, sessionId, ...query })).items.map(it => it.url)
    assert.deepEqual(await urls({ method: 'post' }), ['https://api.test/users'])
    assert.deepEqual(await urls({ host: 'other.test' }), ['https://other.test/orders'])
    assert.deepEqual(await urls({ statusClass: '5xx' }), ['https://other.test/orders'])
    assert.deepEqual(await urls({ statusClass: 'error' }), ['https://api.test/offline'])
    assert.deepEqual(await urls({ isMock: true }), ['https://other.test/orders'])
    assert.deepEqual(await urls({ origin: 'composer' }), ['https://other.test/orders'])
    assert.deepEqual(await urls({ uid: 'u2' }), ['https://other.test/orders', 'https://api.test/offline'])
    assert.deepEqual(await urls({ keyword: 'orders' }), ['https://other.test/orders'])
    assert.deepEqual(await urls({ from: base - 15, to: base - 5 }), ['https://api.test/users'])
    // 不带 sessionId 时走 owner 视图，仍能命中同一条
    assert.deepEqual(await urls({ sessionId: undefined, method: 'post' }), ['https://api.test/users'])
  })

  it('跨会话摘要分页无重复无遗漏', async () => {
    const owner = 'owner-page'
    const created: string[] = []
    for (let i = 0; i < 5; i++) {
      const sessionId = `ses_page_${i % 2}`
      const record = docs.buildRecordDoc(proxyRecord(i, `https://api.test/page/${i}`), {
        sessionId, ownerUid: owner, uid: 'u1', origin: 'proxy', capturedAt: 1_700_000_500_000 + i,
      })
      const summary = docs.buildSummaryDoc(record, {
        sessionId, ownerUid: owner, uid: 'u1', origin: 'proxy',
        seq: docs.captureSeq(1_700_000_500_000 + i, i),
      })
      created.push(summary._id)
      await repo.putDocs([record, summary])
    }

    const seen: string[] = []
    let cursor: string | undefined
    for (;;) {
      const page = await repo.querySummaries({ ownerUid: owner, limit: 2, cursor })
      seen.push(...page.items.map(it => it._id))
      if (!page.hasMore) break
      cursor = page.nextCursor
      assert.ok(cursor)
      assert.ok(seen.length <= 5)
    }
    assert.equal(seen.length, 5)
    assert.equal(new Set(seen).size, 5)
    assert.deepEqual(seen, [...created].reverse())
  })

  it('收藏写摘要，物理删除会同时删摘要与记录', async () => {
    const sessionId = 'ses_remove'
    const kept = bundleOf(sessionId, 20, 1_700_000_600_000)
    const dropped = bundleOf(sessionId, 21, 1_700_000_600_100)
    await repo.putDocs([kept.record, kept.summary, dropped.record, dropped.summary])

    const fetched = await repo.getSummaries([kept.summary._id, dropped.summary._id])
    assert.equal(fetched.length, 2)
    const target = fetched.find(it => it._id === kept.summary._id)
    assert.ok(target != null)
    target.favorite = true
    await repo.saveSummary(target)

    const favorite = await repo.querySummaries({ ownerUid: OWNER, sessionId, favorite: true })
    assert.deepEqual(favorite.items.map(it => it._id), [kept.summary._id])

    await repo.removeDocs([dropped.summary._id, dropped.record._id])
    assert.equal(await repo.getSummary(dropped.summary._id), null)
    assert.equal(await repo.getRecord(dropped.record._id), null)
    assert.equal((await repo.querySummaries({ ownerUid: OWNER, sessionId })).items.length, 1)
  })

  it('会话列表可按 uid 过滤', async () => {
    const owner = 'owner-uid'
    for (const [uid, startedAt] of [['u1', 10], ['u2', 20], ['u1', 30]] as const) {
      await repo.saveSession(docs.newSessionDoc({ ownerUid: owner, uid, label: uid, startedAt }))
    }
    const page = await repo.listSessions(owner, { uid: 'u1' })
    assert.deepEqual(page.items.map(it => it.startedAt), [30, 10])
    assert.equal(page.hasMore, false)
  })

})
