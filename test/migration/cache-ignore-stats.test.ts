import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

// 技术设计 5.3 的 `stats.hitWithIgnoredKeys` 今天零断言（第 12 节 R6-K7）：并表把这颗计数从顶层名单
// 改成读忽略行，改错不报错，症状只是统计页那一项静默归零——所以本文件补的是第一条，不是回归的一条。
// 它住在主进程缓存里，模块一加载就要 electron 的 `app.getPath`，因此按 test/migration 那批的替身口径起；
// 但不碰库：这条计数只需要 `listRecordSummaries` 一把读原语，真库那半边断言留给迁移批次。

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-cache-ignore-stats-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.MOCK_MIGRATION_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.MOCK_MIGRATION_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockCache } = await import('@main/service/mock.cache')
const { condition, makeMatch } = await import('../unit/fixtures')

function summary(id: string, path: string) {
  return {
    _id: id, ruleId: 'rule-1', name: id, url: '',
    match: makeMatch({ path, conditions: [condition('role', 'admin')], ignoreKeys: ['ts', 'sign'] }),
    createdAt: 0, updatedAt: 0,
  }
}

function plainSummary(id: string, path: string) {
  return {
    _id: id, ruleId: 'rule-1', name: id, url: '',
    match: makeMatch({ path, conditions: [condition('role', 'admin')] }),
    createdAt: 0, updatedAt: 0,
  }
}

/** 独立实例：统计不跨用例，读数只反映本次流程 */
function cacheWith(summaries: any[]) {
  const cache = new MockCache() as any
  cache.mockRepo = { listRecordSummaries: async () => summaries, onRecordChanged: () => { } }
  return cache
}

describe('stats.hitWithIgnoredKeys', () => {
  it('命中带忽略行的规则计一次', async () => {
    const cache = cacheWith([summary('rec_ignore', '/v1/users')])
    const result = await cache.match('rule-1', { method: 'GET', url: '/v1/users?role=admin&ts=1' })

    assert.equal(result.matched, true)
    assert.equal(result.recordId, 'rec_ignore')
    assert.equal(cache.getStats().hitWithIgnoredKeys, 1)
  })

  it('不带忽略行的规则不计数', async () => {
    const cache = cacheWith([plainSummary('rec_plain', '/v1/users')])
    const result = await cache.match('rule-1', { method: 'GET', url: '/v1/users?role=admin' })

    assert.equal(result.matched, true)
    assert.equal(cache.getStats().hitWithIgnoredKeys, 0)
  })

  it('只把取值行选成忽略档不算忽略', async () => {
    const cache = cacheWith([{
      _id: 'rec_exists', ruleId: 'rule-1', name: 'rec_exists', url: '',
      match: makeMatch({ path: '/v1/users', conditions: [condition('ts', '', 'exists')] }),
      createdAt: 0, updatedAt: 0,
    }])
    await cache.match('rule-1', { method: 'GET', url: '/v1/users?role=admin&ts=1' })
    assert.equal(cache.getStats().hitWithIgnoredKeys, 0)
  })

  it('v4 库里那份顶层名单（还没搬成行）读进来照样算忽略——后台分批没跑完的那段窗口就靠这条', async () => {
    const legacy: any = makeMatch({ path: '/v1/users', conditions: [condition('role', 'admin')] })
    legacy.query.allowExtra = false
    legacy.query.ignoreKeys = ['ts']
    delete legacy.query.conditions
    legacy.query.conditions = [condition('role', 'admin')]
    const cache = cacheWith([{
      _id: 'rec_v4', ruleId: 'rule-1', name: 'rec_v4', url: '', match: legacy, createdAt: 0, updatedAt: 0,
    }])

    const result = await cache.match('rule-1', { method: 'GET', url: '/v1/users?role=admin&ts=1' })
    assert.equal(result.matched, true, '名单没搬成行就等价于「没忽略」，严格档会从命中变不命中')
    assert.equal(cache.getStats().hitWithIgnoredKeys, 1, '统计也要看得见那行，别只修匹配不修读数')
  })

  it('memo 命中不重算，计数仍只算真匹配那一次', async () => {
    const cache = cacheWith([summary('rec_ignore', '/v1/users')])
    const request = { method: 'GET', url: '/v1/users?role=admin&ts=1' }
    await cache.match('rule-1', request)
    await cache.match('rule-1', request)

    assert.equal(cache.getStats().hitWithIgnoredKeys, 1)
    assert.equal(cache.getStats().memoHits, 1)
  })
})
