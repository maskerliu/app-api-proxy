import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

// 查询基准：真实 PouchDB 临时库，验证 1 万条筛选 p95 与 10 万条列表可加载
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-bench-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_BENCH_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_BENCH_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRepo } = await import('@main/repository/session.repo')
const docs = await import('@main/repository/session.docs')
const { ProxyMock } = await import('@shared/proxy.models')

const OWNER = 'bench-owner'
const SESSION_ID = 'ses_bench'
const BASE = 1_700_000_000_000
const TEN_K = 10_000
const HUNDRED_K = 100_000
const BATCH_SIZE = 500
const PAGE_SIZE = 100
const P95_LIMIT_MS = 500
const WARMUP = 5
const ROUNDS = 40

interface SeedSummary {
  method?: string
  host?: string
  statusCode?: number
  uid: string
  searchText?: string
}

function makeSummary(index: number) {
  const method = index % 3 === 0 ? 'POST' : 'GET'
  const host = index % 2 === 0 ? 'api.test' : 'other.test'
  const statusCode = index % 10 === 0 ? 500 : index % 10 === 1 ? 404 : 200
  const uid = index % 4 === 0 ? 'u2' : 'u1'
  const url = index % 5 === 0 ? `https://${host}/orders/${index}` : `https://${host}/items/${index}`
  const capturedAt = BASE + index
  const record = docs.buildRecordDoc(
    {
      id: index,
      type: ProxyMock.ProxyType.REQUEST_END,
      method,
      url,
      headers: { 'x-mock-host': host },
      statusCode,
      time: 10,
      isMock: index % 2 === 0,
    } as any,
    { sessionId: SESSION_ID, ownerUid: OWNER, uid, origin: 'proxy', capturedAt }
  )
  return docs.buildSummaryDoc(record, {
    sessionId: SESSION_ID,
    ownerUid: OWNER,
    uid,
    origin: 'proxy',
    seq: docs.captureSeq(capturedAt, index % 10_000),
  })
}

async function seed(repo: InstanceType<typeof SessionRepo>, count: number, collect: boolean) {
  const summaries: SeedSummary[] = []
  let batch: any[] = []
  for (let index = 0; index < count; index++) {
    const summary = makeSummary(index)
    batch.push(summary)
    if (collect) {
      summaries.push({
        method: summary.method,
        host: summary.host,
        statusCode: summary.statusCode,
        uid: summary.uid,
        searchText: summary.searchText,
      })
    }
    if (batch.length >= BATCH_SIZE) {
      await repo.putDocs(batch)
      batch = []
    }
  }
  if (batch.length > 0) await repo.putDocs(batch)
  return summaries
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1))
  return sorted[index]
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? 0,
  }
}

function format(value: number): string {
  return value.toFixed(1)
}

const FILTERS: Array<{ name: string; query: Record<string, unknown>; matches: (item: SeedSummary) => boolean }> = [
  { name: 'method', query: { method: 'GET' }, matches: (item) => item.method === 'GET' },
  { name: 'status 5xx', query: { statusClass: '5xx' }, matches: (item) => (item.statusCode ?? 0) >= 500 },
  { name: 'host', query: { host: 'other.test' }, matches: (item) => item.host === 'other.test' },
  { name: 'uid', query: { uid: 'u2' }, matches: (item) => item.uid === 'u2' },
  { name: 'keyword', query: { keyword: '/items/777' }, matches: (item) => (item.searchText ?? '').includes('/items/777') },
]

async function checkSingleSession(repo: InstanceType<typeof SessionRepo>, summaries: SeedSummary[]) {
  const lines: string[] = []
  const timings: number[] = []

  for (const filter of FILTERS) {
    const expected = summaries.filter(filter.matches).length
    assert.ok(expected > 0, `${filter.name} 暂无命中数据`)

    const first = await repo.querySummaries({
      ownerUid: OWNER,
      sessionId: SESSION_ID,
      limit: PAGE_SIZE,
      ...filter.query,
    })
    assert.equal(first.items.length, Math.min(PAGE_SIZE, expected), `${filter.name} 首屏条数不符`)
    assert.ok(first.items.every(it => filter.matches(it as unknown as SeedSummary)), `${filter.name} 返回了不匹配的记录`)
    assert.equal(first.hasMore, expected > PAGE_SIZE, `${filter.name} hasMore 不符`)

    // 分页可继续：从游标取第二页，和首屏不重叠
    if (first.hasMore) {
      const second = await repo.querySummaries({
        ownerUid: OWNER,
        sessionId: SESSION_ID,
        limit: PAGE_SIZE,
        cursor: first.nextCursor,
        ...filter.query,
      })
      assert.ok(second.items.length > 0, `${filter.name} 第二页为空`)
      const seen = new Set(first.items.map(it => it._id))
      assert.ok(second.items.every(it => !seen.has(it._id)), `${filter.name} 第二页与首屏重叠`)
    }

    for (let round = 0; round < WARMUP + ROUNDS; round++) {
      const started = performance.now()
      await repo.querySummaries({
        ownerUid: OWNER,
        sessionId: SESSION_ID,
        limit: PAGE_SIZE,
        ...filter.query,
      })
      const cost = performance.now() - started
      if (round >= WARMUP) timings.push(cost)
    }
  }

  const result = stats(timings)
  lines.push(`[1 万条 · 混合筛选 ${timings.length} 次] p50=${format(result.p50)} p95=${format(result.p95)} max=${format(result.max)} ms`)
  assert.ok(result.p95 < P95_LIMIT_MS, `1 万条筛选 p95 ${format(result.p95)}ms 超过 ${P95_LIMIT_MS}ms`)
  return { lines, p95: result.p95 }
}

async function checkHundredThousand(repo: InstanceType<typeof SessionRepo>) {
  const started = performance.now()
  const first = await repo.querySummaries({ ownerUid: OWNER, limit: PAGE_SIZE })
  const firstMs = performance.now() - started
  assert.equal(first.items.length, PAGE_SIZE, '10 万条首屏条数不符')
  assert.equal(first.hasMore, true, '10 万条首屏应还有下一页')

  const second = await repo.querySummaries({ ownerUid: OWNER, limit: PAGE_SIZE, cursor: first.nextCursor })
  assert.equal(second.items.length, PAGE_SIZE, '10 万条第二页条数不符')
  assert.equal(new Set([...first.items, ...second.items].map(it => it._id)).size, PAGE_SIZE * 2, '10 万条分页出现重复')

  return `[10 万条 · 列表首屏含索引构建] ${format(firstMs)} ms，第二页 ${PAGE_SIZE} 条可继续加载`
}

async function freshRepo(current: InstanceType<typeof SessionRepo> | null) {
  if (current != null) await current.close()
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(DATA_DIR, { recursive: true, force: true })
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
  const repo = new SessionRepo()
  await repo.init()
  return repo
}

async function main() {
  let repo: InstanceType<typeof SessionRepo> | null = null
  try {
    repo = await freshRepo(null)
    const summaries = await seed(repo, TEN_K, true)
    assert.equal(summaries.length, TEN_K)
    const single = await checkSingleSession(repo, summaries)

    repo = await freshRepo(repo)
    await seed(repo, HUNDRED_K, false)
    const hundred = await checkHundredThousand(repo)

    console.log(`\n${single.lines.join('\n')}\n${hundred}`)
    console.log(`\n[bench] 会话查询 2 项通过（p95 阈值 ${P95_LIMIT_MS}ms）`)
    process.exit(0)
  } catch (err) {
    console.error(err)
    process.exit(1)
  } finally {
    if (repo != null) await repo.close().catch(() => undefined)
    try {
      rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // Windows 下 PouchDB 句柄可能延迟释放，临时目录交给系统清理
    }
  }
}

await main()
