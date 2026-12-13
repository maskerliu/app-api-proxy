import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import express from 'express'
import { APPMOCK_INTERNAL_HEADERS, composerMetaOf } from '@shared/http-header'
import { ProxyMock } from '@shared/proxy.models'
import { requestEnd, requestStart } from '@main/service/proxy.record'

// 服务模块会经 constants.ts 引用 electron，单测环境用最小 app 替身
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.TMPDIR||"/tmp"}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ProxyService } = await import('@main/service/proxy.service')

describe('composerMetaOf 内部头解析', () => {
  it('缺省为真实客户端，内部头为空时不产生字段', () => {
    assert.deepEqual(composerMetaOf({}), {
      origin: 'proxy', bypassMock: false, replayOf: undefined, correlationId: undefined,
    })
    assert.deepEqual(composerMetaOf({
      'x-appmock-origin': '', 'x-appmock-bypass-mock': '', 'x-appmock-replay-of': '  ',
    }), {
      origin: 'proxy', bypassMock: false, replayOf: undefined, correlationId: undefined,
    })
  })

  it('一次性读出 composer 来源、直连标记与关联字段', () => {
    assert.deepEqual(composerMetaOf({
      'x-appmock-origin': 'composer',
      'x-appmock-bypass-mock': '1',
      'x-appmock-replay-of': 'rec_old',
      'x-appmock-correlation-id': 'corr-1',
    }), {
      origin: 'composer', bypassMock: true, replayOf: 'rec_old', correlationId: 'corr-1',
    })
  })
})

describe('记录来源字段', () => {
  it('START/END 带上来源并缺省为 proxy', () => {
    const start = requestStart({
      sessionId: 1, at: 1, url: '/x', method: 'GET', headers: {}, requestData: null, data: null,
      origin: 'composer', replayOf: 'rec_old', correlationId: 'corr-1',
    })
    assert.equal(start.origin, 'composer')
    assert.equal(start.replayOf, 'rec_old')
    assert.equal(start.correlationId, 'corr-1')

    const end = requestEnd({
      sessionId: 1, url: '/x', elapsed: 1, statusCode: 200, responseHeaders: {}, responseData: null,
      isMock: false, origin: 'composer', replayOf: 'rec_old', correlationId: 'corr-1',
    })
    assert.equal(end.origin, 'composer')
    assert.equal(end.replayOf, 'rec_old')
    assert.equal(end.correlationId, 'corr-1')

    const plain = requestStart({
      sessionId: 2, at: 2, url: '/y', method: 'GET', headers: {}, requestData: null, data: null,
    })
    assert.equal(plain.origin, 'proxy')
    assert.equal(plain.replayOf, undefined)
    assert.equal(plain.correlationId, undefined)
  })
})

const pushed: ProxyMock.ProxyRequestRecord[] = []
const upstreamHeaders: http.IncomingHttpHeaders[] = []
let mockCalls = 0

const upstream = http.createServer((req, res) => {
  upstreamHeaders.push(req.headers)
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('upstream')
})
await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', () => resolve()))
const upstreamPort = (upstream.address() as AddressInfo).port

const service = new ProxyService()
;(service as any).pushService = {
  hasClient: () => true,
  sendProxyMessage: (_uid: string, record: ProxyMock.ProxyRequestRecord) => { pushed.push(record) },
}
;(service as any).diagnosticService = { recordRequest() { /* 本组用例不关心诊断缓冲 */ }, recordError() { /* 同上 */ } }
// 规则已启用：若 bypass 失效，请求会命中 Mock 而不是到达上游
;(service as any).mockService = {
  hasActiveRule: () => true,
  mock: async () => {
    mockCalls += 1
    return {
      matched: true,
      response: { statusCode: 200, headers: {}, data: 'mock' },
      meta: { hit: true },
    }
  },
}

const app = express()
app.use((req, res) => { void service.handleRequest(req, res) })
const proxyServer = app.listen(0, '127.0.0.1')
await new Promise<void>(resolve => proxyServer.once('listening', () => resolve()))
const proxyPort = (proxyServer.address() as AddressInfo).port

after(() => {
  proxyServer.closeAllConnections()
  proxyServer.close()
  upstream.closeAllConnections()
  upstream.close()
})

function send(body: string): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, path: '/replay', method: 'POST',
      headers: {
        'x-mock-host': `http://127.0.0.1:${upstreamPort}`,
        'x-mock-uid': 'u1',
        'x-appmock-origin': 'composer',
        'x-appmock-bypass-mock': '1',
        'x-appmock-replay-of': 'rec_old',
        'x-appmock-correlation-id': 'corr-1',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

async function waitForEnd(): Promise<ProxyMock.ProxyRequestRecord> {
  for (let i = 0; i < 50; i++) {
    const found = pushed.find(it => it.type === ProxyMock.ProxyType.REQUEST_END)
    if (found != null) return found
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('未收到 REQUEST_END')
}

describe('直连上游与内部头剥离', () => {
  it('规则启用时 bypass 跳过 Mock，仍转发并把来源写进记录', async () => {
    const res = await send('{"replay":true}')
    assert.equal(res.status, 200)
    assert.equal(res.body, 'upstream')
    assert.equal(mockCalls, 0, 'bypass 不应进入 Mock 匹配')

    const end = await waitForEnd()
    assert.equal(end.origin, 'composer')
    assert.equal(end.replayOf, 'rec_old')
    assert.equal(end.correlationId, 'corr-1')
    assert.equal(end.isMock, false)

    const start = pushed.find(it => it.type === ProxyMock.ProxyType.REQUEST_START)
    assert.ok(start)
    assert.equal(start.origin, 'composer')
    assert.equal(start.correlationId, 'corr-1')

    const received = upstreamHeaders[0]
    for (const name of [...APPMOCK_INTERNAL_HEADERS, 'x-mock-host', 'x-mock-uid']) {
      assert.equal(received[name], undefined, `${name} 不应透传上游`)
    }
    assert.equal(received['content-type'], 'application/json')
  })
})
