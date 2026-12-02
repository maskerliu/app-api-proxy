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
const { makeMatch, makeRecord, condition } = await import('./fixtures')
const { matchRecords, normalizeRequest } = await import('@main/service/mock.matcher')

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

function cacheWithSummaries(items: Array<{ id: string; match: any }>): any {
  const cache = new MockCache() as any
  cache.mockRepo = {
    listRecordSummaries: async () => items.map(it => summary(it.id, it.match)),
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

describe('候选索引', () => {
  it('prefix / glob / regex 分别按路径首段命中', async () => {
    const cache = cacheWithSummaries([
      { id: 'rec_prefix', match: makeMatch({ path: '/v1', pathType: 'prefix' }) },
      { id: 'rec_glob', match: makeMatch({ path: '/api/*/detail', pathType: 'glob' }) },
      { id: 'rec_regex', match: makeMatch({ path: '^/order/\\d+$', pathType: 'regex' }) },
    ])

    assert.equal((await cache.match('rule-1', { method: 'GET', url: '/v1/users' })).recordId, 'rec_prefix')
    assert.equal((await cache.match('rule-1', { method: 'GET', url: '/api/100/detail' })).recordId, 'rec_glob')
    assert.equal((await cache.match('rule-1', { method: 'GET', url: '/order/42' })).recordId, 'rec_regex')
  })

  it('同路径不同方法各自分桶，不互相遮蔽', async () => {
    const cache = cacheWithSummaries([
      { id: 'rec_get', match: makeMatch({ method: 'GET', path: '/v1', pathType: 'prefix' }) },
      { id: 'rec_post', match: makeMatch({ method: 'POST', path: '/v1', pathType: 'prefix' }) },
    ])

    assert.equal((await cache.match('rule-1', { method: 'POST', url: '/v1/users' })).recordId, 'rec_post')
    assert.equal((await cache.match('rule-1', { method: 'GET', url: '/v1/users' })).recordId, 'rec_get')
  })

  it('通配 Host、根前缀与 ANY 方法仍参与候选', async () => {
    const cache = cacheWithSummaries([
      { id: 'rec_wild', match: makeMatch({ method: 'ANY', host: '*.dev.test', path: '/', pathType: 'prefix' }) },
    ])
    const hit = await cache.match('rule-1', {
      method: 'PATCH', url: '/anything', headers: { 'x-mock-host': 'api.dev.test' },
    })
    assert.equal(hit.recordId, 'rec_wild')
  })

  it('索引候选与全量扫描结果一致（随机差分）', async () => {
    let seed = 20261202
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]

    const pathTypes = ['exact', 'prefix', 'glob', 'regex'] as const
    const items: Array<{ id: string; match: any }> = []
    for (let index = 0; index < 160; index++) {
      const pathType = pick(pathTypes)
      let path: string
      if (pathType === 'exact') path = `/api/item/${index % 17}`
      else if (pathType === 'prefix') path = pick(['/', '/api', '/api/v1', '/v2'])
      else if (pathType === 'glob') path = pick(['/api/*/detail', '/*/users', '/v?/list'])
      else path = pick(['^/order/\\d+$', '^/api/.*', '^/v[12]/users$'])

      items.push({
        id: `rec_${index}`,
        match: makeMatch({
          method: pick(['ANY', 'GET', 'POST']),
          host: pick(['', 'api.test', '*.test', 'other.test']),
          pathType,
          path,
          pathIgnoreCase: random() < 0.2,
          conditions: random() < 0.4 ? [condition('role', pick(['admin', 'user']))] : [],
        }),
      })
    }

    const cache = cacheWithSummaries(items)
    const records = items.map(it => makeRecord({ id: it.id, match: it.match }))
    const paths = ['/api/item/1', '/api/item/9', '/api/v1/users', '/api/100/detail',
      '/order/42', '/v2/users', '/v1/users', '/api/x/users', '/missing', '/']
    const hosts = ['api.test', 'api.test:8080', 'other.test', 'unknown.test', 'dev.test']

    for (let index = 0; index < 400; index++) {
      const method = pick(['GET', 'POST', 'PUT'])
      const url = `${pick(paths)}?role=${pick(['admin', 'user'])}&ts=${index}`
      const input = { method, url, headers: { 'x-mock-host': pick(hosts) } }
      const indexed = await cache.match('rule-1', input)
      const brute = matchRecords(records, normalizeRequest(input))
      const label = `${method} ${input.headers['x-mock-host']}${url}`
      assert.equal(indexed.matched, brute.matched, `${label} 命中判定不一致`)
      assert.equal(indexed.recordId, brute.recordId, `${label} 命中记录不一致`)
    }
  })
})
