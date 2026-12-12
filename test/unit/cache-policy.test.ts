import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

// 主进程缓存一加载就经 constants 找 electron；单测用最小替身，逻辑不碰库
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>"",getVersion:()=>"0.0.0-test"}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockCache } = await import('@main/service/mock.cache')
const { MEMO_CAPACITY, shouldRebuildSnapshot } = await import('@main/service/mock.cache.policy')
const { makeMatch, makeRecord } = await import('./fixtures')

function summary(id: string, match: any) {
  return {
    _id: id,
    ruleId: 'rule-1',
    url: 'http://api.test/v1/users',
    name: id,
    match,
    createdAt: 0,
    updatedAt: 0,
  }
}

function cacheWithRecords(records: Map<string, any>): any {
  const cache = new MockCache() as any
  cache.mockRepo = {
    listRecordSummaries: async () => [summary('rec_1', makeMatch())],
    getRecordById: async (id: string) => records.get(id) ?? null,
    onRecordChanged: () => { },
  }
  return cache
}

describe('快照重建阈值', () => {
  it('基线为 0 不触发；变化严格超过 10% 才重建', () => {
    assert.equal(shouldRebuildSnapshot(0, 100), false, '首次加载没有基线可比')
    assert.equal(shouldRebuildSnapshot(100, 110), false, '正好 10% 仍走增量')
    assert.equal(shouldRebuildSnapshot(100, 90), false)
    assert.equal(shouldRebuildSnapshot(100, 111), true)
    assert.equal(shouldRebuildSnapshot(100, 89), true)
    assert.equal(shouldRebuildSnapshot(5000, 5001), false, '小幅保存必须增量')
  })
})

describe('memo 容量', () => {
  it('超过容量淘汰最旧一条，旧键再次请求回到未命中', async () => {
    const cache = cacheWithRecords(new Map())
    for (let index = 0; index <= MEMO_CAPACITY; index++) {
      await cache.match('rule-1', { method: 'GET', url: `http://api.test/v1/users?id=${index}` })
    }
    const snapshot = (cache as any).snapshots.get('rule-1')
    assert.equal(snapshot.memo.size, MEMO_CAPACITY, 'memo 不允许无界增长')

    const before = cache.getStats().memoMisses
    await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users?id=0' })
    assert.equal(cache.getStats().memoMisses, before + 1, '最早的一条已被淘汰')
  })
})

describe('响应 LRU', () => {
  it('单条超过 2MB 不进入缓存，直接回源', async () => {
    const record = makeRecord({ id: 'rec_big' })
    record.response.body = 'x'.repeat(2 * 1024 * 1024)
    const cache = cacheWithRecords(new Map([['rec_big', record]]))

    assert.equal((await cache.getRecordForResponse('rule-1', 'rec_big'))?.id, 'rec_big')
    assert.equal(cache.getStats().responseSkipped, 1)
    assert.equal((cache as any).responseCache.size, 0)
  })

  it('条目数达到上限后淘汰最旧一条', async () => {
    const records = new Map<string, any>()
    for (let index = 0; index < 2001; index++) records.set(`rec_${index}`, makeRecord({ id: `rec_${index}` }))
    const cache = cacheWithRecords(records)

    for (let index = 0; index < 2001; index++) await cache.getRecordForResponse('rule-1', `rec_${index}`)
    assert.equal((cache as any).responseCache.size, 2000, '条目上限 2000')
    assert.equal((cache as any).responseCache.has('rec_0'), false, '最早写入的被淘汰')
    assert.equal((cache as any).responseCache.has('rec_2000'), true)
  })

  it('总量达到 64MB 后按最旧一条淘汰，命中不越过上限', async () => {
    const records = new Map<string, any>()
    for (let index = 0; index < 64; index++) {
      const record = makeRecord({ id: `rec_${index}` })
      record.response.body = 'x'.repeat(1024 * 1024)
      records.set(`rec_${index}`, record)
    }
    const cache = cacheWithRecords(records)

    await cache.getRecordForResponse('rule-1', 'rec_0')
    const bytesPerRecord = (cache as any).responseBytes
    const expected = Math.floor(64 * 1024 * 1024 / bytesPerRecord)
    for (let index = 1; index < 64; index++) await cache.getRecordForResponse('rule-1', `rec_${index}`)

    assert.equal((cache as any).responseCache.size, expected, '按总字节数收口，而不是只看到条目数')
    assert.equal((cache as any).responseBytes <= 64 * 1024 * 1024, true, '淘汰后总量回落到上限内')
    assert.equal((cache as any).responseCache.has('rec_0'), false, '最早写入的被淘汰')
    assert.equal((cache as any).responseCache.has('rec_63'), true)
  })
})
