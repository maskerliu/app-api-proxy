import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { after, before, describe, it } from 'node:test'
import type { AddressInfo } from 'node:net'
import { DiagnosticService } from '@main/service/diagnostic.service'

const service = new DiagnosticService()

let statusServer: http.Server
let statusPort = 0
let silentServer: net.Server
let silentPort = 0
const silentSockets = new Set<net.Socket>()
let closedPort = 0

before(async () => {
  statusServer = http.createServer((req, res) => {
    if (req.url === '/missing') {
      res.writeHead(404)
      res.end('not found')
      return
    }
    res.writeHead(200)
    res.end('ok')
  })
  await new Promise<void>(resolve => statusServer.listen(0, '127.0.0.1', () => resolve()))
  statusPort = (statusServer.address() as AddressInfo).port

  // 接受 TCP 连接但从不回包，用于触发 HTTP 探测超时
  silentServer = net.createServer(socket => {
    silentSockets.add(socket)
    socket.on('close', () => silentSockets.delete(socket))
  })
  await new Promise<void>(resolve => silentServer.listen(0, '127.0.0.1', () => resolve()))
  silentPort = (silentServer.address() as AddressInfo).port

  // 先占一个端口再释放，拿到本机必定拒绝连接的端口
  const temp = net.createServer()
  await new Promise<void>(resolve => temp.listen(0, '127.0.0.1', () => resolve()))
  closedPort = (temp.address() as AddressInfo).port
  await new Promise<void>(resolve => temp.close(() => resolve()))
})

after(async () => {
  for (const socket of silentSockets) socket.destroy()
  silentSockets.clear()
  await new Promise<void>(resolve => silentServer.close(() => resolve()))
  statusServer.closeAllConnections()
  await new Promise<void>(resolve => statusServer.close(() => resolve()))
})

describe('分层诊断本地服务', () => {
  it('本地 http 服务逐层通过并带回状态码', async () => {
    const result = await service.diagnose(`http://127.0.0.1:${statusPort}/ok`)
    assert.equal(result.ok, true)
    assert.deepEqual(result.steps.map(it => it.step), ['dns', 'tcp', 'http'])
    assert.ok(result.steps.every(it => it.ok))
    assert.equal(result.steps[0].detail, '127.0.0.1')
    assert.equal(result.steps[2].statusCode, 200)
    assert.equal(result.statusCode, 200)
  })

  it('HTTP 404 也算可达，非 2xx 原样返回', async () => {
    const result = await service.diagnose(`http://127.0.0.1:${statusPort}/missing`)
    assert.equal(result.ok, true)
    assert.equal(result.statusCode, 404)
  })

  it('DNS 解析失败时停在 dns 层', async () => {
    const result = await service.diagnose('http://no-such-host.invalid/')
    assert.equal(result.ok, false)
    assert.equal(result.steps.length, 1)
    assert.equal(result.steps[0].step, 'dns')
    assert.equal(result.steps[0].ok, false)
    assert.ok(result.steps[0].detail.length > 0)
  })

  it('端口未监听时 DNS 通过、停在 tcp 层', async () => {
    const result = await service.diagnose(`http://127.0.0.1:${closedPort}/`)
    assert.equal(result.ok, false)
    assert.deepEqual(result.steps.map(it => it.step), ['dns', 'tcp'])
    assert.equal(result.steps[0].ok, true)
    assert.equal(result.steps[1].ok, false)
    assert.match(result.steps[1].detail, /ECONNREFUSED|refused|timeout/i)
  })

  it('https 指向明文服务时停在 tls 层', async () => {
    const result = await service.diagnose(`https://127.0.0.1:${statusPort}/`)
    assert.equal(result.ok, false)
    assert.deepEqual(result.steps.map(it => it.step), ['dns', 'tcp', 'tls'])
    assert.equal(result.steps[2].ok, false)
    assert.ok(result.steps[2].detail.length > 0)
  })

  it('HTTP 探测超时按预算报错', async () => {
    await assert.rejects(
      (service as any).probeHttp(new URL(`http://127.0.0.1:${silentPort}/`), 50),
      /http timeout/,
    )
  })

  it('协议不在白名单或目标为空时直接拒绝', async () => {
    await assert.rejects(service.diagnose('ftp://example.com/'), /unsupported protocol: ftp:/)
    await assert.rejects(service.diagnose('   '), /target is required/)
  })
})
