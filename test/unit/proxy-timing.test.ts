import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import express from 'express'
import { ProxyMock } from '@shared/proxy.models'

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

const pushed: ProxyMock.ProxyRequestRecord[] = []
const diagnostics = {
  recordRequest() { /* 本组用例不关心诊断缓冲 */ },
  recordError() { /* 同上 */ },
}
const pushService = {
  hasClient: () => true,
  sendProxyMessage: (_uid: string, record: ProxyMock.ProxyRequestRecord) => { pushed.push(record) },
}
// 未命中 Mock，让请求走真实转发
const mockService = {
  mock: async () => ({ matched: false }),
}

const upstream = http.createServer((req, res) => {
  switch (req.url) {
    case '/wait':
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('ok')
      }, 150)
      return
    case '/slow-body':
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('a'.repeat(2048))
      setTimeout(() => res.end('b'.repeat(2048)), 150)
      return
    case '/hang':
      // 收到请求后不响应，用于验证超时路径（用例里把超时临时改小）
      return
    default:
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
  }
})
await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', () => resolve()))
const upstreamPort = (upstream.address() as AddressInfo).port

const service = new ProxyService()
;(service as any).pushService = pushService
;(service as any).diagnosticService = diagnostics
;(service as any).mockService = mockService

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

function send(path: string): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, path, method: 'GET',
      headers: { 'x-mock-host': `http://127.0.0.1:${upstreamPort}` },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end()
  })
}

function sendTo(port: number, path: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, path, method: 'GET',
      headers: { 'x-mock-host': `http://127.0.0.1:${port}` },
    }, (res) => {
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode ?? 0 }))
    })
    req.on('error', reject)
    req.end()
  })
}

function endRecord(path: string): ProxyMock.ProxyRequestRecord {
  const record = pushed.find(it => it.type === ProxyMock.ProxyType.REQUEST_END && it.url === path)
  assert.ok(record, `未收到 ${path} 的 REQUEST_END`)
  return record
}

function phaseSum(timings: ProxyMock.RequestTiming): number {
  return (timings.dnsMs ?? 0) + (timings.tcpMs ?? 0) + (timings.tlsMs ?? 0)
    + (timings.sendMs ?? 0) + (timings.waitMs ?? 0) + (timings.downloadMs ?? 0)
}

describe('真实转发的阶段耗时', () => {
  it('上游等待 150ms：waitMs 为主体，各段之和加代理开销等于总耗时', async () => {
    const res = await send('/wait')
    assert.equal(res.status, 200)

    const record = endRecord('/wait')
    const timings = record.timings
    assert.ok(timings)
    assert.equal(timings.reused, false)
    assert.ok((timings.waitMs ?? 0) >= 120, `waitMs=${timings.waitMs}`)
    assert.ok(timings.dnsMs != null)
    assert.ok(timings.tcpMs != null)
    assert.ok(timings.sendMs != null)
    assert.ok(timings.downloadMs != null)
    assert.ok((timings.overheadMs ?? -1) >= 0)
    assert.equal(phaseSum(timings) + (timings.overheadMs ?? 0), record.time)
  })

  it('慢响应体：响应下载明显长于上游等待', async () => {
    const res = await send('/slow-body')
    assert.equal(res.status, 200)

    const timings = endRecord('/slow-body').timings
    assert.ok(timings)
    assert.ok((timings.downloadMs ?? 0) >= 100, `downloadMs=${timings.downloadMs}`)
    assert.ok((timings.downloadMs ?? 0) > (timings.waitMs ?? 0))
  })

  it('同 host 连续两条：第二条复用连接，DNS/TCP/TLS 记 0', async () => {
    // 单独起一个从未连过的上游，避免复用前面用例留在连接池里的 socket
    const keepAliveUpstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>(resolve => keepAliveUpstream.listen(0, '127.0.0.1', () => resolve()))
    const keepAlivePort = (keepAliveUpstream.address() as AddressInfo).port
    try {
      await sendTo(keepAlivePort, '/reuse')
      await sendTo(keepAlivePort, '/reuse')
    } finally {
      keepAliveUpstream.closeAllConnections()
      keepAliveUpstream.close()
    }

    const records = pushed.filter(it => it.type === ProxyMock.ProxyType.REQUEST_END && it.url === '/reuse')
    assert.equal(records.length, 2)
    const [first, second] = records

    assert.equal(first.timings?.reused, false)
    assert.equal(second.timings?.reused, true)
    assert.equal(second.timings?.dnsMs, 0)
    assert.equal(second.timings?.tcpMs, 0)
    assert.equal(second.timings?.tlsMs, 0)
    assert.ok(second.timings?.sendMs != null)
    assert.ok(second.timings?.waitMs != null)
    assert.ok(second.timings?.overheadMs != null)
    assert.equal(phaseSum(second.timings) + (second.timings.overheadMs ?? 0), second.time)
  })

  it('连接失败：只保留已完成阶段，不算代理开销', async () => {
    // 先占一个端口再关掉，确保目标端口无人监听
    const closed = http.createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', () => resolve()))
    const refusedPort = (closed.address() as AddressInfo).port
    await new Promise<void>(resolve => closed.close(() => resolve()))

    const res = await sendTo(refusedPort, '/refused')
    assert.equal(res.status, 502)

    const record = endRecord('/refused')
    assert.equal(record.statusCode, -100)
    assert.ok(record.timings)
    assert.equal(record.timings.reused, false)
    assert.equal(record.timings.dnsMs, undefined)
    assert.equal(record.timings.overheadMs, undefined)
    assert.equal(record.timings.waitMs, undefined)
    assert.equal(record.timings.downloadMs, undefined)
  })

  it('上游超时：记录 -100，且没有下载与代理开销阶段', async () => {
    const original = (ProxyService as any).PROXY_DEF_TIMEOUT
    ;(ProxyService as any).PROXY_DEF_TIMEOUT = 120
    try {
      const res = await send('/hang')
      assert.equal(res.status, 502)

      const record = endRecord('/hang')
      assert.equal(record.statusCode, -100)
      assert.ok(record.timings)
      assert.equal(record.timings.overheadMs, undefined)
      assert.equal(record.timings.downloadMs, undefined)
      assert.equal(record.timings.waitMs, undefined)
    } finally {
      ;(ProxyService as any).PROXY_DEF_TIMEOUT = original
    }
  })
})
