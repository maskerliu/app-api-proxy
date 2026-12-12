import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, it } from 'node:test'
import { ProxyMock } from '@shared'
import { updateBaseDomain } from '@shared/base.api'
import { API_URL } from '@shared/api.const'
import {
  findRecordByUrl, findRecordForRequest, listRecordHistory, pushRecordHistory,
  recordRequestToRule, removeRecordHistory,
} from '@renderer/pages/proxy/mock/recording'
import { legacyRecord, makeMatch, makeRecord } from './fixtures'

interface Reply {
  status?: number
  code?: number
  msg?: string
  data?: unknown
}

interface Call {
  path: string
  body: any
  query: URLSearchParams
}

type Handler = (body: any, query: URLSearchParams) => Reply

const calls: Call[] = []
let handlers = new Map<string, Handler>()
let server = createServer(handleRequest)

function handleRequest(req: IncomingMessage, res: import('node:http').ServerResponse) {
  const chunks: Buffer[] = []
  req.on('data', chunk => chunks.push(chunk as Buffer))
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: any = null
    try {
      body = raw === '' ? null : JSON.parse(raw)
    } catch {
      body = raw
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    calls.push({ path: url.pathname, body, query: url.searchParams })
    const handler = handlers.get(url.pathname)
    if (handler == null) {
      res.statusCode = 404
      res.end()
      return
    }
    try {
      const reply = handler(body, url.searchParams)
      res.statusCode = reply.status ?? 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: reply.code ?? 8000, msg: reply.msg ?? 'ok', data: reply.data ?? null }))
    } catch (err) {
      res.statusCode = 500
      res.end(String(err))
    }
  })
}

function makeRule(input: Partial<ProxyMock.MockRule> = {}): ProxyMock.MockRule {
  return Object.assign(new ProxyMock.MockRule(), { _id: 'rule-1', _rev: '1', name: '规则 1', desc: '' }, input)
}

function makeRequest(input: Partial<ProxyMock.ProxyRequestRecord> = {}): ProxyMock.ProxyRequestRecord {
  return {
    id: 1,
    type: 1,
    method: 'GET',
    url: 'https://api.local/v1/users',
    statusCode: 200,
    headers: { 'x-client': 'test' },
    responseHeaders: { 'content-type': 'application/json' },
    responseData: '{"ok":true}',
    ...input,
  }
}

function callsOf(path: string) {
  return calls.filter(it => it.path === path)
}

function clearHistory() {
  for (const entry of listRecordHistory()) removeRecordHistory(entry.id)
}

before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  updateBaseDomain(`http://127.0.0.1:${port}`)
})

after(async () => {
  updateBaseDomain('')
  await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  handlers = new Map()
  calls.length = 0
  clearHistory()
})

describe('findRecordForRequest', () => {
  it('匹配命中时直接返回记录，不再走 URL 兜底', async () => {
    const matched = makeRecord({ id: 'rec-match' })
    handlers.set(API_URL.MATCH_MOCK_RECORD, () => ({ data: { matched: true, record: matched, meta: { degraded: true } } }))
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ data: legacyRecord('https://api.local/v1/users') }))

    const found = await findRecordForRequest('rule-1', makeRequest())

    assert.equal(found.record?.id, 'rec-match')
    assert.equal(found.degraded, true)
    assert.equal(callsOf(API_URL.GetMockRecordByUrl).length, 0)
  })

  it('匹配未命中时回退 URL，无 match 的旧记录标记 degraded', async () => {
    handlers.set(API_URL.MATCH_MOCK_RECORD, () => ({ data: { matched: false } }))
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ data: legacyRecord('https://api.local/v1/users', { id: 'rec-legacy' }) }))

    const found = await findRecordForRequest('rule-1', makeRequest())

    assert.equal(found.record?.id, 'rec-legacy')
    assert.equal(found.degraded, true)
  })

  it('URL 命中的记录已有 match 时不再复用，避免把匹配记录降级成 URL 记录', async () => {
    handlers.set(API_URL.MATCH_MOCK_RECORD, () => ({ data: { matched: false } }))
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ data: makeRecord({ id: 'rec-matched', match: makeMatch() }) }))

    const found = await findRecordForRequest('rule-1', makeRequest())

    assert.equal(found.record, null)
    assert.equal(found.degraded, false)
  })

  it('匹配接口失败不影响 URL 兜底', async () => {
    handlers.set(API_URL.MATCH_MOCK_RECORD, () => ({ status: 500, msg: 'boom' }))
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ data: legacyRecord('https://api.local/v1/users', { id: 'rec-fallback' }) }))

    const found = await findRecordForRequest('rule-1', makeRequest())

    assert.equal(found.record?.id, 'rec-fallback')
    assert.equal(callsOf(API_URL.GetMockRecordByUrl).length, 1)
  })

  it('ruleId 或 url 为空时不发请求', async () => {
    assert.deepEqual(await findRecordForRequest(null as unknown as string, makeRequest()), { record: null, degraded: false })
    assert.deepEqual(await findRecordForRequest('rule-1', makeRequest({ url: '' })), { record: null, degraded: false })
    assert.equal(calls.length, 0)
  })

  it('URL 查询失败按未找到处理', async () => {
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ status: 500, msg: 'boom' }))
    assert.equal(await findRecordByUrl('rule-1', 'https://api.local/v1/users'), null)
  })
})

describe('recordRequestToRule', () => {
  it('无既有记录时新建并启用规则', async () => {
    handlers.set(API_URL.MATCH_MOCK_RECORD, () => ({ data: { matched: false } }))
    handlers.set(API_URL.GetMockRecordByUrl, () => ({ data: null }))
    handlers.set(API_URL.SaveMockRecord, () => ({ data: { id: 'rec-new', updatedAt: 111 } }))
    handlers.set(API_URL.SaveMockRule, () => ({ data: 'rule-1' }))

    const rule = makeRule()
    const result = await recordRequestToRule({
      rule,
      request: makeRequest({ method: 'POST', statusCode: 201, responseData: { ok: true } }),
      enable: true,
    })

    assert.equal(result.created, true)
    assert.equal(result.previous, null)
    assert.equal(result.enabled, true)
    assert.equal(result.enableError, undefined)
    assert.equal(result.record.id, 'rec-new')
    assert.equal(result.record.updatedAt, 111)
    assert.equal(result.record.response.statusCode, 201)
    assert.equal(result.record.response.bodyType, 'json')
    assert.equal(callsOf(API_URL.SaveMockRule).length, 1)
    assert.equal(callsOf(API_URL.SaveMockRule)[0].body.isMock, true)
  })

  it('复用既有记录时保留 id/名称/匹配条件/变体/创建时间，只刷新响应', async () => {
    const existing = legacyRecord('https://api.local/v1/users', {
      id: 'rec-legacy', name: '旧记录', createdAt: 99, updatedAt: 5,
    })
    existing.match = makeMatch({ path: '/v1/users' })
    existing.variants = [{ id: 'v1', name: '变体 1', response: ProxyMock.defaultResponse(), active: false }]
    existing.activeVariantId = 'v1'
    // cloneRecord 走 JSON 深拷贝，undefined 值的键会被丢掉，快照按同样口径比较
    const snapshot = JSON.parse(JSON.stringify(existing))
    handlers.set(API_URL.SaveMockRecord, () => ({ data: { id: 'rec-legacy', updatedAt: 200 } }))

    const result = await recordRequestToRule({
      rule: makeRule(),
      request: makeRequest({ statusCode: 503 }),
      enable: false,
      existing,
    })

    assert.equal(result.created, false)
    assert.equal(result.enabled, false)
    assert.equal(result.record.id, 'rec-legacy')
    assert.equal(result.record.name, '旧记录')
    assert.equal(result.record.createdAt, 99)
    assert.equal(result.record.match?.path, '/v1/users')
    assert.equal(result.record.variants?.length, 1)
    assert.equal(result.record.activeVariantId, 'v1')
    assert.equal(result.record.response.statusCode, 503)
    assert.deepEqual(result.previous, snapshot)
    assert.notEqual(result.previous, existing)
    assert.equal(callsOf(API_URL.SaveMockRecord)[0].query.get('expectedUpdatedAt'), '5')
  })

  it('保存接口未返回记录时抛错，不静默继续', async () => {
    handlers.set(API_URL.SaveMockRecord, () => ({ data: null }))
    await assert.rejects(
      recordRequestToRule({ rule: makeRule(), request: makeRequest(), enable: false, existing: makeRecord() }),
      /保存记录未返回结果/,
    )
  })

  it('记录保存成功但启用失败时返回 enableError，已保存结果不丢', async () => {
    handlers.set(API_URL.SaveMockRecord, () => ({ data: { id: 'rec-saved', updatedAt: 300 } }))
    handlers.set(API_URL.SaveMockRule, () => ({ status: 500, msg: 'boom' }))

    const result = await recordRequestToRule({
      rule: makeRule(),
      request: makeRequest(),
      enable: true,
      existing: makeRecord({ id: 'rec-old', updatedAt: 10 }),
    })

    assert.equal(result.enabled, false)
    assert.ok((result.enableError ?? '').length > 0)
    assert.equal(result.record.id, 'rec-saved')
    assert.equal(callsOf(API_URL.SaveMockRule).length, 1)
  })
})

describe('录制历史', () => {
  function entry(index: number): Parameters<typeof pushRecordHistory>[0] {
    return {
      ruleId: 'rule-1',
      recordId: `rec-${index}`,
      ruleName: '规则 1',
      recordName: `记录 ${index}`,
      url: `https://api.local/v1/${index}`,
      created: true,
      enabled: false,
      previous: null,
    }
  }

  it('只保留最近 10 条，最新在最前', () => {
    for (let i = 0; i < 12; i += 1) pushRecordHistory(entry(i))
    const list = listRecordHistory()
    assert.equal(list.length, 10)
    assert.equal(list[0].recordName, '记录 11')
    assert.equal(list[9].recordName, '记录 2')
  })

  it('按 id 撤销单条，未知 id 不改变列表', () => {
    const list = pushRecordHistory(entry(1))
    assert.equal(list.length, 1)
    const afterRemove = removeRecordHistory(list[0].id)
    assert.equal(afterRemove.length, 0)
    assert.equal(removeRecordHistory('missing').length, 0)
  })
})
