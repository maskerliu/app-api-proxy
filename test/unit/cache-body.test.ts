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
const { normalizeBodyMatch } = await import('@shared/mock.validation')
const { makeMatch } = await import('./fixtures')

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

function cacheWith(match: any): any {
  const cache = new MockCache() as any
  cache.mockRepo = {
    listRecordSummaries: async () => [summary('rec_1', match)],
    onRecordChanged: () => { },
  }
  return cache
}

function withBody(match: any): any {
  match.body = normalizeBodyMatch({
    enabled: true,
    mode: 'text',
    multiValue: 'any',
    conditions: [{ op: 'equals', value: 'ping' }],
  } as never)
  return match
}

describe('Body 与 match memo', () => {
  it('参与 Body 时不同正文各自判定，不被 memo 串味', async () => {
    const cache = cacheWith(withBody(makeMatch()))
    const hit = await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'ping' })
    const miss = await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'pong' })
    const missAgain = await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'pong' })
    const hitAgain = await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'ping' })

    assert.equal(hit.matched, true)
    assert.equal(miss.matched, false)
    assert.equal(missAgain.matched, false)
    assert.equal(hitAgain.matched, true)
  })

  it('不参与 Body 时沿用旧 memo 行为', async () => {
    const cache = cacheWith(makeMatch())
    assert.equal((await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'a' })).matched, true)
    assert.equal((await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'b' })).matched, true)
  })

  it('开启但条件为空与关闭同结果', async () => {
    const empty = makeMatch()
    empty.body = normalizeBodyMatch({ enabled: true, mode: 'text', conditions: [] } as never)
    const cache = cacheWith(empty)
    assert.equal((await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'a' })).matched, true)
    assert.equal((await cache.match('rule-1', { method: 'GET', url: 'http://api.test/v1/users', body: 'b' })).matched, true)
  })
})
