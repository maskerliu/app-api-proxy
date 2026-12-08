import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  closeUpstreamTransport, openUpstream, shouldRetryStaleSocket, type UpstreamTarget,
} from '@main/misc/upstream.transport'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CERT = fs.readFileSync(path.join(ROOT, 'cert/server.crt'))
const KEY = fs.readFileSync(path.join(ROOT, 'cert/server.key'))

interface CallResult {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
  protocol: string
  sockets: boolean[]
  retried: number
}

function targetOf(url: URL): UpstreamTarget {
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port: url.port || (url.protocol === 'https:' ? 443 : 80),
    host: url.host,
    path: `${url.pathname}${url.search}`,
  }
}

function call(url: URL, init: {
  method?: string
  headers?: http.OutgoingHttpHeaders
  body?: Buffer | null
  streamingBody?: Buffer
  timeoutMs?: number
} = {}): Promise<CallResult> {
  return new Promise((resolve, reject) => {
    const sockets: boolean[] = []
    let retried = 0
    const exchange = openUpstream(targetOf(url), {
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body ?? null,
      streaming: init.streamingBody != null,
      retryable: init.streamingBody == null,
      timeoutMs: init.timeoutMs ?? 5000,
      // 自签证书按 CA 注入，避免用 rejectUnauthorized:false 污染生产逻辑
      tls: url.protocol === 'https:' ? { ca: CERT } : undefined,
    }, {
      onSocket: (_socket, reused) => { sockets.push(reused) },
      onRetry: () => { retried++ },
      onResponse: (resp) => {
        const chunks: Buffer[] = []
        resp.body.on('data', (chunk: Buffer) => chunks.push(chunk))
        resp.body.on('end', () => resolve({
          status: resp.statusCode,
          headers: resp.headers,
          body: Buffer.concat(chunks).toString(),
          protocol: resp.protocol,
          sockets,
          retried,
        }))
        resp.body.on('error', reject)
      },
      onError: reject,
    })
    if (init.streamingBody != null) Readable.from([init.streamingBody]).pipe(exchange.writable)
    else exchange.end(init.body ?? null)
  })
}

function listen(server: http.Server | https.Server | http2.Http2SecureServer): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

function close(server: http.Server | https.Server | http2.Http2SecureServer): Promise<void> {
  return new Promise((resolve) => { server.close(() => resolve()) })
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const servers: (http.Server | https.Server | http2.Http2SecureServer)[] = []

after(async () => {
  // 先关客户端会话与连接池，服务端的会话才会随之释放
  closeUpstreamTransport()
  for (const server of servers) await close(server)
})

describe('上游传输适配', () => {
  it('显式 keep-alive：http 目标第二条请求复用连接', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    servers.push(server)
    const port = await listen(server)

    const first = await call(new URL(`http://127.0.0.1:${port}/reuse`))
    const second = await call(new URL(`http://127.0.0.1:${port}/reuse`))

    assert.equal(first.status, 200)
    assert.equal(first.protocol, 'http/1.1')
    assert.deepEqual(first.sockets, [false])
    assert.deepEqual(second.sockets, [true])
  })

  it('https 目标协商到 h2：同会话多路复用，只有首条计连接', async () => {
    let sessions = 0
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('session', () => { sessions++ })
    server.on('stream', (stream) => {
      stream.respond({ ':status': 200, 'content-type': 'text/plain' })
      stream.end('h2')
    })
    servers.push(server)
    const port = await listen(server)

    const first = await call(new URL(`https://127.0.0.1:${port}/h2`))
    const second = await call(new URL(`https://127.0.0.1:${port}/h2`))

    assert.equal(first.status, 200)
    assert.equal(first.body, 'h2')
    assert.equal(first.protocol, 'h2')
    assert.deepEqual(first.sockets, [false])
    assert.deepEqual(second.sockets, [true])
    assert.equal(sessions, 1)
  })

  it('h2 流式请求体：探测完成后仍能完整送达', async () => {
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('stream', (stream) => {
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('end', () => {
        stream.respond({ ':status': 200, 'content-type': 'text/plain' })
        stream.end(Buffer.concat(chunks))
      })
    })
    servers.push(server)
    const port = await listen(server)

    const payload = Buffer.from(JSON.stringify({ hello: 'h2' }))
    const result = await call(new URL(`https://127.0.0.1:${port}/echo`), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(payload.length) },
      streamingBody: payload,
    })

    assert.equal(result.status, 200)
    assert.equal(result.body, payload.toString())
  })

  it('只支持 h1 的 https 目标：回落一次并负缓存，后续不再探测', async () => {
    let secureConnections = 0
    const server = https.createServer({ key: KEY, cert: CERT }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('h1')
    })
    server.on('secureConnection', () => { secureConnections++ })
    servers.push(server)
    const port = await listen(server)

    const first = await call(new URL(`https://127.0.0.1:${port}/h1`))
    assert.equal(first.status, 200)
    assert.equal(first.body, 'h1')
    // 第一次是探测握手，随后重置耗时并新建 h1 连接
    assert.deepEqual(first.sockets, [false, false])
    assert.equal(first.retried, 1)
    const connectionsAfterFirst = secureConnections
    assert.ok(connectionsAfterFirst >= 1)

    const second = await call(new URL(`https://127.0.0.1:${port}/h1`))
    assert.equal(second.status, 200)
    assert.deepEqual(second.sockets, [true])
    assert.equal(second.retried, 0)
    // 走负缓存，没有再次探测；连接复用自 agent，服务端不会再建连
    assert.equal(secureConnections, connectionsAfterFirst)
  })

  it('h2 会话关闭后下一次请求重建会话', async () => {
    let sessions = 0
    const serverSessions: http2.ServerHttp2Session[] = []
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('session', (session) => {
      sessions++
      serverSessions.push(session)
    })
    server.on('stream', (stream) => {
      stream.respond({ ':status': 200, 'content-type': 'text/plain' })
      stream.end('ok')
    })
    servers.push(server)
    const port = await listen(server)

    const first = await call(new URL(`https://127.0.0.1:${port}/session`))
    assert.equal(first.status, 200)

    serverSessions[0].close()
    await delay(100)

    const second = await call(new URL(`https://127.0.0.1:${port}/session`))
    assert.equal(second.status, 200)
    assert.equal(sessions, 2)
    assert.deepEqual(second.sockets, [false])
  })

  it('响应头超时：按失败上报并取消上游请求', async () => {
    const server = http.createServer(() => { /* 收到请求后不响应 */ })
    servers.push(server)
    const port = await listen(server)

    await assert.rejects(
      call(new URL(`http://127.0.0.1:${port}/hang`), { timeoutMs: 150 }),
      /proxy timeout/,
    )
  })

  it('服务端并发上限小于首批并发：排队执行，不把 REFUSED_STREAM 抛给调用方', async () => {
    const server = http2.createSecureServer({
      key: KEY, cert: CERT, allowHTTP1: true, settings: { maxConcurrentStreams: 4 },
    })
    server.on('stream', (stream) => {
      stream.on('error', () => {})
      setTimeout(() => {
        stream.respond({ ':status': 200, 'content-type': 'text/plain' })
        stream.end('ok')
      }, 30)
    })
    servers.push(server)
    const port = await listen(server)

    const results = await Promise.all(
      Array.from({ length: 20 }, () => call(new URL(`https://127.0.0.1:${port}/burst`))),
    )
    assert.equal(results.every(r => r.status === 200), true)
  })

  it('复用会话上等到响应头超时：淘汰会话，下一条请求重建连接', async () => {
    let streams = 0
    const server = http2.createSecureServer({ key: KEY, cert: CERT, allowHTTP1: true })
    server.on('stream', (stream) => {
      stream.on('error', () => {})
      streams++
      if (streams === 2) return // 第二条故意不响应，模拟上游半关闭
      stream.respond({ ':status': 200, 'content-type': 'text/plain' })
      stream.end('ok')
    })
    servers.push(server)
    const port = await listen(server)
    const url = new URL(`https://127.0.0.1:${port}/evict`)

    const first = await call(url)
    assert.equal(first.status, 200)
    assert.deepEqual(first.sockets, [false])

    await assert.rejects(call(url, { timeoutMs: 300 }), /proxy timeout/)

    const third = await call(url)
    assert.equal(third.status, 200)
    // 旧会话已被淘汰，第三条重新建连接而不是继续复用
    assert.deepEqual(third.sockets, [false])
  })
})

describe('复用连接失效重试判定', () => {
  it('仅幂等、无流式体、未写入且复用连接上的 reset 才重试', () => {
    const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    assert.equal(shouldRetryStaleSocket({
      reused: true, method: 'GET', bodyKind: 'none', written: false, error: reset,
    }), true)
    assert.equal(shouldRetryStaleSocket({
      reused: false, method: 'GET', bodyKind: 'none', written: false, error: reset,
    }), false)
    assert.equal(shouldRetryStaleSocket({
      reused: true, method: 'POST', bodyKind: 'buffer', written: false, error: reset,
    }), false)
    assert.equal(shouldRetryStaleSocket({
      reused: true, method: 'GET', bodyKind: 'stream', written: false, error: reset,
    }), false)
    assert.equal(shouldRetryStaleSocket({
      reused: true, method: 'GET', bodyKind: 'none', written: true, error: reset,
    }), false)
    assert.equal(shouldRetryStaleSocket({
      reused: true, method: 'PUT', bodyKind: 'none', written: false,
      error: new Error('socket hang up'),
    }), true)
  })
})
