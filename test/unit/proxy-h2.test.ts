import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import { registerHooks } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { ProxyMock } from '@shared/proxy.models'
import { closeUpstreamTransport } from '@main/misc/upstream.transport'

// ProxyService 的上游 https 走系统证书校验，测试用自签证书，只在本文件进程内放开校验
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CERT = fs.readFileSync(path.join(ROOT, 'cert/server.crt'))
const KEY = fs.readFileSync(path.join(ROOT, 'cert/server.key'))

const pushed: ProxyMock.ProxyRequestRecord[] = []
const diagnostics = {
  recordRequest() { /* 本组用例不关心诊断缓冲 */ },
  recordError() { /* 同上 */ },
}
const pushService = {
  hasClient: () => true,
  sendProxyMessage: (_uid: string, record: ProxyMock.ProxyRequestRecord) => { pushed.push(record) },
}
const mockService = {
  hasActiveRule: () => false,
  mock: async () => ({ matched: false }),
}

const service = new ProxyService()
;(service as any).pushService = pushService
;(service as any).diagnosticService = diagnostics
;(service as any).mockService = mockService

const app = express()
app.use((req, res) => { void service.handleRequest(req, res) })
const proxyServer = app.listen(0, '127.0.0.1')
await new Promise<void>(resolve => proxyServer.once('listening', () => resolve()))
const proxyPort = (proxyServer.address() as AddressInfo).port

const servers: (http.Server | https.Server | http2.Http2SecureServer)[] = []

after(async () => {
  proxyServer.closeAllConnections()
  proxyServer.close()
  // 先断开客户端会话与连接池，上游服务才能关干净
  closeUpstreamTransport()
  for (const server of servers) {
    ;(server as any).closeAllConnections?.()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
})

function listen(server: http.Server | https.Server | http2.Http2SecureServer): Promise<number> {
  servers.push(server)
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

function send(host: string, requestPath: string): Promise<{ status: number, body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, path: requestPath, method: 'GET',
      headers: { 'x-mock-host': host },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end()
  })
}

function endRecord(requestPath: string): ProxyMock.ProxyRequestRecord {
  const record = pushed.find(it => it.type === ProxyMock.ProxyType.REQUEST_END && it.url === requestPath)
  assert.ok(record, `未收到 ${requestPath} 的 REQUEST_END`)
  return record
}

describe('上游 HTTP/2 与 GOAWAY', () => {
  it('https 上游协商到 h2：ProxyService 记录 h2 并原样回包', async () => {
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('stream', (stream, headers) => {
      stream.respond({ ':status': 200, 'content-type': 'text/plain' })
      stream.end(`h2:${headers[':path']}`)
    })
    const port = await listen(server)

    const result = await send(`https://127.0.0.1:${port}`, '/h2-end-to-end')
    assert.equal(result.status, 200)
    assert.equal(result.body, 'h2:/h2-end-to-end')

    const record = endRecord('/h2-end-to-end')
    assert.equal(record.timings?.upstreamProtocol, 'h2')
    assert.equal(record.timings?.reused, false)
  })

  it('GOAWAY 后在途流照常完成，下一条请求换新会话', async () => {
    const sessions: http2.ServerHttp2Session[] = []
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('session', session => { sessions.push(session) })
    let slowId = 0
    let notifySlowStarted = () => {}
    const slowStarted = new Promise<void>(resolve => { notifySlowStarted = resolve })
    server.on('stream', (stream, headers) => {
      if (headers[':path'] === '/in-flight') {
        // 先交出响应头让代理开始下载，响应体留到 GOAWAY 之后再写
        stream.respond({ ':status': 200 })
        slowId = stream.id
        notifySlowStarted()
        setTimeout(() => stream.end('slow-ok'), 150)
        return
      }
      stream.respond({ ':status': 200 })
      stream.end(`h2:${headers[':path']}`)
    })
    const port = await listen(server)
    const host = `https://127.0.0.1:${port}`

    const pending = send(host, '/in-flight')
    await slowStarted
    // 优雅 GOAWAY：带上已处理的流号，在途流可以做完，新流必须换会话
    setTimeout(() => sessions[sessions.length - 1].goaway(0, slowId), 50)

    const slow = await pending
    assert.equal(slow.status, 200)
    assert.equal(slow.body, 'slow-ok')

    const next = await send(host, '/after-goaway')
    assert.equal(next.status, 200)
    assert.equal(next.body, 'h2:/after-goaway')
    assert.ok(sessions.length >= 2, 'GOAWAY 后新请求应重建会话')
  })

  it('GOAWAY 后响应体随会话一起销毁时，请求快速失败而不是挂起', async () => {
    const sessions: http2.ServerHttp2Session[] = []
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('session', session => { sessions.push(session) })
    let cutId = 0
    let notifyCutStarted = () => {}
    const cutStarted = new Promise<void>(resolve => { notifyCutStarted = resolve })
    server.on('stream', (stream) => {
      cutId = stream.id
      notifyCutStarted()
      // GOAWAY 先到，响应头与响应体随后一次写入：Node 在流结束时销毁会话，
      // 已缓冲未读的响应体一起丢掉，代理只会看到 close 而不是 end
      setTimeout(() => {
        stream.respond({ ':status': 200 })
        stream.end('cut-ok')
      }, 100)
    })
    const port = await listen(server)
    const host = `https://127.0.0.1:${port}`

    const pending = send(host, '/cut')
    await cutStarted
    sessions[0].goaway(0, cutId)

    const result = await pending
    assert.equal(result.status, 502)

    const record = endRecord('/cut')
    assert.equal(record.statusCode, -100)
    assert.match(String(record.responseData), /closed before end/)
  })

  it('h1-only https 上游回落 http/1.1，后续请求复用连接', async () => {
    const server = https.createServer({ key: KEY, cert: CERT }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('h1-only')
    })
    const port = await listen(server)
    const host = `https://127.0.0.1:${port}`

    const first = await send(host, '/h1-first')
    assert.equal(first.status, 200)
    assert.equal(first.body, 'h1-only')
    assert.equal(endRecord('/h1-first').timings?.upstreamProtocol, 'http/1.1')

    const second = await send(host, '/h1-second')
    assert.equal(second.status, 200)
    const record = endRecord('/h1-second')
    assert.equal(record.timings?.upstreamProtocol, 'http/1.1')
    assert.equal(record.timings?.reused, true)
  })
})
