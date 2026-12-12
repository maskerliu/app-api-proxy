import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { WebSocket } from 'ws'
import { ProxyMock } from '@shared/proxy.models'
import { startLabServer } from '../../tools/ws-lab/server.mjs'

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

const { SocketProxyService, SOCKET_LIMITS } = await import('@main/service/socket-proxy.service')

const UID = 'ws-it'
const pushed: ProxyMock.SocketRecord[] = []
const diagnostics = {
  requests: [] as any[],
  errors: [] as any[],
  recordRequest(entry: any) { this.requests.push(entry) },
  recordError(entry: any) { this.errors.push(entry) },
}
const pushService = {
  hasClient: (uid: string) => uid === UID,
  sendProxyMessage: (_uid: string, record: ProxyMock.SocketRecord) => { pushed.push(record) },
}
// 按 UID 注入上游延迟，用于覆盖「握手完成前上游积压」的上限分支
const delays = new Map<string, number>()
const proxyService = {
  getProxyConfig: (uid: string) => ({ status: false, delay: delays.get(uid) ?? 0 }),
}

const lab = startLabServer({ port: 0, host: '127.0.0.1', silent: true })
const labAddress = await lab.listen()
const labPort = labAddress.port

const service = new SocketProxyService()
;(service as any).pushService = pushService
;(service as any).proxyService = proxyService
;(service as any).diagnosticService = diagnostics

const proxyServer = http.createServer((_req, res) => {
  res.writeHead(404)
  res.end()
})
service.bindServer(proxyServer)
await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', () => resolve()))
const proxyPort = (proxyServer.address() as AddressInfo).port

const clients: WebSocket[] = []

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, message: string, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await delay(20)
  }
  assert.fail(message)
}

function proxyQuery(extra: string, host: string = `127.0.0.1:${labPort}`): string {
  return `__mock_host=${encodeURIComponent(host)}&__mock_uid=${UID}&${extra}`
}

async function waitForLabClient(name: string, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const list = await fetch(`http://127.0.0.1:${labPort}/api/clients`).then(res => res.json()) as Array<{ name: string }>
    if (list.some(it => it.name === name)) return
    await delay(20)
  }
  assert.fail(`lab client ${name} not registered`)
}

async function labPush(name: string, data: string) {
  const list = await fetch(`http://127.0.0.1:${labPort}/api/clients`).then(res => res.json()) as Array<{ id: string, name: string }>
  const target = list.find(it => it.name === name)
  assert.ok(target != null, `lab client ${name} not found`)
  await fetch(`http://127.0.0.1:${labPort}/api/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: target.id, data }),
  }).then(res => res.json())
}

interface Inbox {
  items: any[]
  next(predicate?: (msg: any) => boolean, timeout?: number): Promise<any>
}

interface OpenClient {
  ws: WebSocket
  inbox: Inbox
}

// 从建连开始缓存消息：欢迎帧可能与 open 在同一轮事件里到达
function createInbox(ws: WebSocket): Inbox {
  const items: any[] = []
  const waiters: { predicate: (msg: any) => boolean, resolve: (msg: any) => void, timer: any }[] = []

  ws.on('message', (data: any, isBinary: boolean) => {
    let item: any
    if (isBinary) {
      item = { binary: Buffer.from(data) }
    } else {
      try {
        item = JSON.parse(data.toString())
      } catch (err) {
        item = { raw: data.toString() }
      }
    }
    const index = waiters.findIndex(it => it.predicate(item))
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(item)
      return
    }
    items.push(item)
  })

  return {
    items,
    next(predicate = () => true, timeout = 3000) {
      const index = items.findIndex(predicate)
      if (index >= 0) return Promise.resolve(items.splice(index, 1)[0])
      return new Promise((resolve, reject) => {
        const waiter: any = {
          predicate,
          resolve,
          timer: setTimeout(() => {
            const i = waiters.indexOf(waiter)
            if (i >= 0) waiters.splice(i, 1)
            reject(new Error('timeout waiting for message'))
          }, timeout),
        }
        waiters.push(waiter)
      })
    },
  }
}

function openProxy(query: string, options: { protocols?: string[] } = {}): Promise<OpenClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/_proxy/ws?${query}`, options.protocols)
    clients.push(ws)
    const inbox = createInbox(ws)
    ws.once('open', () => resolve({ ws, inbox }))
    ws.once('error', reject)
  })
}

function handshakeFailure(query: string): Promise<{ status?: number, code?: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/_proxy/ws?${query}`)
    clients.push(ws)
    ws.once('unexpected-response', (_req, res) => {
      const code = res.headers['x-mock-ws-error']
      res.resume()
      resolve({ status: res.statusCode, code: typeof code === 'string' ? code : undefined })
    })
    ws.once('error', reject)
  })
}

after(async () => {
  for (const ws of clients) {
    try {
      ws.terminate()
    } catch (err) {
      // ignore
    }
  }
  service.closeAll()
  await new Promise<void>(resolve => proxyServer.close(() => resolve()))
  await lab.close()
})

describe('SocketProxyService 上限契约', () => {
  it('并发、帧、消息与背压上限与文档一致', () => {
    assert.deepEqual(SOCKET_LIMITS, {
      maxConnections: 128,
      maxPendingFrames: 1000,
      maxPendingBytes: 4 * 1024 * 1024,
      maxMessageBytes: 50 * 1024 * 1024,
      maxBufferedBytes: 8 * 1024 * 1024,
    })
  })
})

describe('SocketProxyService 经 /_proxy 端到端', () => {
  it('查询参数接入：欢迎帧、命令头被剥离、快照可见', async () => {
    const { ws, inbox } = await openProxy(proxyQuery('name=it-a&echo=1'))
    const welcome = await inbox.next(msg => msg.kind === 'welcome')

    assert.equal(welcome.path, '/ws')
    assert.equal(welcome.query.name, 'it-a')
    assert.equal(welcome.query.echo, '1')
    assert.equal(welcome.query.__mock_host, undefined)
    assert.equal(welcome.query.__mock_uid, undefined)
    assert.equal(ws.extensions, '')

    await waitFor(() => service.getActiveConnections().length === 1, 'open connection not exposed')
    const openRecord = pushed.find(it => it.wsPhase === 'open')
    assert.ok(openRecord != null)
    assert.equal(openRecord.url, `ws://127.0.0.1:${labPort}/ws?name=it-a&echo=1`)
    assert.equal(openRecord.type, ProxyMock.ProxyType.SOCKET)
    assert.equal(openRecord.wsId, openRecord.id)

    assert.ok(diagnostics.requests.some(it => it.method === 'WS' && it.uid === UID && it.uidKnown === true))
    ws.close(1000, 'done')
  })

  it('文本与二进制双向转发并批量推送帧', async () => {
    const { ws, inbox } = await openProxy(proxyQuery('name=it-b&echo=1'))
    await inbox.next(msg => msg.kind === 'welcome')

    ws.send('hello')
    const echo = await inbox.next(msg => msg.kind === 'echo')
    assert.equal(echo.payload, 'hello')

    const binary = Buffer.from([1, 2, 3, 250])
    ws.send(binary)
    await waitFor(() => pushed.some(it => it.wsPhase === 'frames'
      && (it.frames ?? []).some(f => f.opcode === 'binary' && f.data === binary.toString('base64'))),
    'binary frame not pushed')

    const allFrames = pushed.filter(it => it.wsPhase === 'frames').flatMap(it => it.frames ?? [])
    const textUp = allFrames.find(f => f.dir === 'c2s' && f.opcode === 'text' && f.data === 'hello')
    const echoFrame = allFrames.find(f => f.dir === 's2c' && f.opcode === 'text'
      && f.data.includes('"kind":"echo"') && f.data.includes('"payload":"hello"'))
    assert.ok(textUp != null, 'c2s text frame missing')
    assert.ok(echoFrame != null, 's2c echo frame missing')

    ws.close(1000, 'done')
    await waitFor(() => service.getActiveConnections().length === 0, 'connection not released')
  })

  it('ping/pong 端到端穿透并记录帧', async () => {
    const { ws, inbox } = await openProxy(proxyQuery('name=it-ping&echo=1'))
    await inbox.next(msg => msg.kind === 'welcome')

    let pongData: Buffer | null = null
    ws.once('pong', (data: Buffer) => { pongData = Buffer.from(data) })
    ws.ping('hb')
    await waitFor(() => pongData != null, 'pong not forwarded to client')
    assert.deepEqual(pongData, Buffer.from('hb'), 'pong 必须原样携带心跳内容')

    const encoded = Buffer.from('hb').toString('base64')
    await waitFor(() => {
      const frames = pushed.filter(it => it.wsPhase === 'frames').flatMap(it => it.frames ?? [])
      return frames.some(f => f.dir === 'c2s' && f.opcode === 'ping' && f.data === encoded)
        && frames.some(f => f.dir === 's2c' && f.opcode === 'pong' && f.data === encoded)
    }, 'ping/pong frames not recorded')

    ws.close(1000, 'done')
    await waitFor(() => service.getActiveConnections().length === 0, 'ping connection not released')
  })

  it('客户端关闭时记录关闭码、原因与关闭方', async () => {
    const before = pushed.length
    const { ws, inbox } = await openProxy(proxyQuery('name=it-c&echo=0'))
    await inbox.next(msg => msg.kind === 'welcome')

    ws.close(4001, 'client bye')
    await waitFor(() => pushed.slice(before).some(it => it.wsPhase === 'close'), 'close record not pushed')

    const close = pushed.slice(before).find(it => it.wsPhase === 'close')
    assert.equal(close.closeCode, 4001)
    assert.equal(close.closeReason, 'client bye')
    assert.equal(close.closeBy, 'client')
    assert.equal(service.getActiveConnections().length, 0)
  })

  it('缺少目标地址返回 400 + WS-E01', async () => {
    const failure = await handshakeFailure('name=it-d')
    assert.equal(failure.status, 400)
    assert.equal(failure.code, ProxyMock.SocketErrorCode.MISSING_TARGET)
    assert.ok(diagnostics.errors.some(it => it.error.includes(ProxyMock.SocketErrorCode.MISSING_TARGET)))
  })

  it('上游不可达返回 502 + WS-E04', async () => {
    const closed = http.createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', () => resolve()))
    const closedPort = (closed.address() as AddressInfo).port
    await new Promise<void>(resolve => closed.close(() => resolve()))

    const failure = await handshakeFailure(proxyQuery('name=it-e', `127.0.0.1:${closedPort}`))
    assert.equal(failure.status, 502)
    assert.equal(failure.code, ProxyMock.SocketErrorCode.CONNECT_FAILED)

    await waitFor(() => pushed.some(it => it.wsPhase === 'close'
      && it.errorCode === ProxyMock.SocketErrorCode.CONNECT_FAILED), 'failed connection not pushed')
  })

  it('未注册 uid 不广播，只在诊断缓冲留痕', async () => {
    const sentBefore = pushed.length
    const requestsBefore = diagnostics.requests.length
    const query = `__mock_host=${encodeURIComponent(`127.0.0.1:${labPort}`)}&__mock_uid=offline-uid&name=it-f&echo=1`
    const { ws, inbox } = await openProxy(query)
    const welcome = await inbox.next(msg => msg.kind === 'welcome')
    assert.equal(welcome.query.name, 'it-f')

    ws.close(1000, 'done')
    await waitFor(() => diagnostics.requests.length > requestsBefore, 'offline uid request not recorded')
    // 未注册 uid 不推给任何 viewer，避免把别人的连接串写进当前会话
    assert.equal(pushed.length, sentBefore)
    await waitFor(() => service.getActiveConnections().length === 0)
  })
})

describe('SocketProxyService 上限与背压', () => {
  it('第 129 条并发连接返回 503 + WS-E10，前 128 条不受影响', async () => {
    const opened: OpenClient[] = []
    try {
      opened.push(...await Promise.all(
        Array.from({ length: SOCKET_LIMITS.maxConnections },
          (_, i) => openProxy(proxyQuery(`name=cap-${i}&echo=0`))),
      ))
      assert.equal(opened.length, SOCKET_LIMITS.maxConnections)

      const failure = await handshakeFailure(proxyQuery('name=cap-overflow&echo=0'))
      assert.equal(failure.status, 503)
      assert.equal(failure.code, ProxyMock.SocketErrorCode.TOO_MANY_CONNECTIONS)
    } finally {
      for (const item of opened) {
        try {
          item.ws.terminate()
        } catch (err) {
          // ignore
        }
      }
    }
    await waitFor(() => service.getActiveConnections().length === 0, 'capacity connections not released', 5000)
  })

  it('帧窗口滚动保留：主进程不按总帧数丢帧，droppedFrames 保持 0', async () => {
    const before = pushed.length
    const total = 1200
    const { ws, inbox } = await openProxy(proxyQuery('name=window&echo=1'))
    await inbox.next(msg => msg.kind === 'welcome')

    for (let i = 0; i < total; i++) ws.send(`f-${i}`)
    await waitFor(() => {
      const frames = pushed.slice(before).filter(it => it.wsPhase === 'frames').flatMap(it => it.frames ?? [])
      return frames.filter(f => f.dir === 's2c' && f.opcode === 'text').length >= total + 1
    }, 'echo frames not fully relayed', 15000)

    ws.close(1000, 'done')
    await waitFor(() => pushed.slice(before).some(it => it.wsPhase === 'close'), 'close record not pushed', 5000)

    const close = pushed.slice(before).find(it => it.wsPhase === 'close')
    assert.equal(close.droppedFrames, 0)
    assert.ok(close.frameCount >= total * 2 + 1, `frameCount=${close.frameCount}`)
    const frames = pushed.slice(before).filter(it => it.wsPhase === 'frames').flatMap(it => it.frames ?? [])
    assert.ok(frames.filter(f => f.dir === 'c2s' && f.opcode === 'text').length >= total)
    assert.ok(frames.filter(f => f.dir === 's2c' && f.opcode === 'text').length >= total + 1)
    // 帧序号连续增长，超过 1,000 帧后主进程仍继续记录
    assert.ok(Math.max(...frames.map(f => f.seq)) >= total * 2 + 1)
    await waitFor(() => service.getActiveConnections().length === 0)
  })

  it('客户端停读、待发超过 8MB 时以 1013 关闭并记录 backpressure', async () => {
    const before = pushed.length
    const errorsBefore = diagnostics.errors.length
    const { ws, inbox } = await openProxy(proxyQuery('name=backpressure&echo=1'))
    await inbox.next(msg => msg.kind === 'welcome')

    // 暂停底层 socket 模拟客户端不回读，代理侧 bufferedAmount 会持续增长
    ws.pause()
    try {
      const chunk = Buffer.alloc(1024 * 1024, 7)
      for (let i = 0; i < 24; i++) {
        try {
          ws.send(chunk, { binary: true })
        } catch (err) {
          break
        }
        if (i % 4 === 3) await delay(50)
      }
      await waitFor(() => diagnostics.errors.slice(errorsBefore).some(
        it => it.error.includes('backpressure exceeded')), 'backpressure not detected', 20000)
      await waitFor(() => pushed.slice(before).some(it => it.wsPhase === 'close'
        && it.errorCode === ProxyMock.SocketErrorCode.INTERNAL_ERROR), 'backpressure close not pushed', 5000)

      const close = pushed.slice(before).find(it => it.wsPhase === 'close')
      assert.equal(close.closeCode, 1013)
      assert.equal(close.closeReason, 'backpressure')
    } finally {
      ws.resume()
      try {
        ws.terminate()
      } catch (err) {
        // ignore
      }
    }
    await waitFor(() => service.getActiveConnections().length === 0, 'backpressure connection not released')
  })

  it('握手完成前上游积压超过 4MB 时按 502 + WS-E04 中止', async () => {
    const errorsBefore = diagnostics.errors.length
    delays.set(UID, 1500)
    try {
      const failure = handshakeFailure(proxyQuery('name=slow&echo=0'))
      await waitForLabClient('slow')
      const payload = 'x'.repeat(1_600_000)
      for (let i = 0; i < 3; i++) await labPush('slow', payload)

      const result = await failure
      assert.equal(result.status, 502)
      assert.equal(result.code, ProxyMock.SocketErrorCode.CONNECT_FAILED)
      assert.ok(diagnostics.errors.slice(errorsBefore).some(
        it => it.error.includes('too many frames before client handshake')))
    } finally {
      delays.set(UID, 0)
    }
    await waitFor(() => service.getActiveConnections().length === 0, 'slow connection not released')
  })

  it('目标写成 https 但上游是明文 ws 时 TLS 握手失败，返回 502 + WS-E05', async () => {
    const failure = await handshakeFailure(
      proxyQuery('name=tls-fail&echo=0', `https://127.0.0.1:${labPort}`))
    assert.equal(failure.status, 502)
    assert.equal(failure.code, ProxyMock.SocketErrorCode.TLS_FAILED)
  })
})