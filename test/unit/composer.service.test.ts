import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'

// 服务模块会经 constants.ts 引用 electron，单测环境用最小 app 替身
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.TMPDIR||"/tmp"};export const BrowserWindow=class{}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { ComposerService } = await import('@main/service/composer.service')
const { COMPOSER_MAX_BODY, ComposerError } = await import('@shared/composer.models')

interface Received {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}

const received: Received[] = []

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    received.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    })
    if (req.url === '/_proxy/hang') return
    if (req.url === '/_proxy/redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/should-not' })
      res.end()
      return
    }
    res.writeHead(201, { 'content-type': 'text/plain' })
    res.end('should-not-return')
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
const port = (server.address() as AddressInfo).port

after(() => {
  server.closeAllConnections()
  server.close()
})

function makeService(timeoutMs = 2000) {
  const service = new ComposerService({ timeoutMs })
  ;(service as any).pushService = { hasClient: (uid: string | null) => uid === 'u1' }
  ;(service as any).commonService = { serverConfig: { protocol: 'http', port } }
  return service
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (err) {
    assert.ok(err instanceof ComposerError)
    return err.code
  }
  assert.fail('应当抛出 ComposerError')
}

function send(service: InstanceType<typeof ComposerService>, extra: Record<string, unknown> = {}) {
  return service.send({
    uid: 'u1',
    method: 'POST',
    url: 'http://api.example.test/items?q=1',
    headers: [
      { key: 'Accept', value: 'application/json' },
      { key: 'Host', value: 'evil.test' },
      { key: 'x-mock-host', value: 'evil.test' },
      { key: 'x-appmock-origin', value: 'proxy' },
      { key: 'Connection', value: 'close' },
    ],
    body: { kind: 'json', text: '{"a":1}' },
    mode: 'proxy',
    ...extra,
  } as any)
}

function last(): Received {
  return received[received.length - 1]!
}

describe('ComposerService 回环发送', () => {
  it('只回传关联 id、状态码与耗时，内部头由服务端重写', async () => {
    const result = await send(makeService())
    assert.match(result.correlationId, /^[0-9a-f-]{36}$/)
    assert.equal(result.statusCode, 201)
    assert.ok(result.timeMs >= 0)
    assert.deepEqual(Object.keys(result).sort(), ['correlationId', 'statusCode', 'timeMs'])

    const hit = last()
    assert.equal(hit.method, 'POST')
    // 回环必须先落到 /_proxy 才会进代理链路并产生记录
    assert.equal(hit.url, '/_proxy/items?q=1')
    assert.equal(hit.body, '{"a":1}')
    assert.equal(hit.headers['accept'], 'application/json')
    assert.equal(hit.headers['x-mock-host'], 'http://api.example.test')
    assert.equal(hit.headers['x-mock-uid'], 'u1')
    assert.equal(hit.headers['x-appmock-origin'], 'composer')
    assert.equal(hit.headers['x-appmock-correlation-id'], result.correlationId)
    assert.equal(hit.headers['x-appmock-bypass-mock'], undefined)
    // 用户填的 Host/内部头/逐跳头不会带到回环请求上；Connection 可能由 Node 按连接策略补回
    assert.notEqual(hit.headers['host'], 'evil.test')
    assert.notEqual(hit.headers['connection'], 'close')
  })

  it('upstream 模式注入直连标记，proxy 模式不注入', async () => {
    const service = makeService()
    await send(service, { mode: 'upstream' })
    assert.equal(last().headers['x-appmock-bypass-mock'], '1')
    await send(service, { mode: 'proxy' })
    assert.equal(last().headers['x-appmock-bypass-mock'], undefined)
  })

  it('回放来源透传为内部头', async () => {
    await send(makeService(), { replayOf: 'rec_old' })
    assert.equal(last().headers['x-appmock-replay-of'], 'rec_old')
  })

  it('不跟随重定向，只返回首个状态码', async () => {
    const result = await send(makeService(), { url: `http://127.0.0.1:${port}/redirect` })
    assert.equal(result.statusCode, 302)
    assert.equal(received.filter(it => it.url === '/_proxy/should-not').length, 0)
  })

  it('用户名密码、非 http(s) 与非法方法一律拒绝', async () => {
    const service = makeService()
    assert.equal(await codeOf(send(service, { url: 'http://u:p@api.test/x' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { url: 'ftp://api.test/x' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { url: 'not a url' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { method: '' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { uid: 'offline' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { mode: 'other' })), 'M10-E05')
    assert.equal(await codeOf(send(service, { body: { kind: 'xml', text: '' } })), 'M10-E05')
  })

  it('请求体超过 10MiB 返回 M10-E04', async () => {
    const big = 'a'.repeat(COMPOSER_MAX_BODY + 1)
    assert.equal(await codeOf(send(makeService(), { body: { kind: 'text', text: big } })), 'M10-E04')
  })

  it('form-data 自动生成 boundary，文本与文件按字段编码', async () => {
    await send(makeService(), {
      body: {
        kind: 'formData',
        form: [
          { key: 'name', type: 'text', value: 'alice' },
          {
            key: 'file', type: 'file', fileName: 'a.txt', mime: 'text/plain',
            base64: Buffer.from('hi').toString('base64'),
          },
        ],
      },
    })
    const hit = last()
    assert.match(String(hit.headers['content-type']), /^multipart\/form-data; boundary=/)
    assert.ok(hit.body.includes('Content-Disposition: form-data; name="name"\r\n\r\nalice\r\n'))
    assert.ok(hit.body.includes('filename="a.txt"'))
    assert.ok(hit.body.includes('\r\n\r\nhi\r\n'))
  })

  it('urlencoded 与 binary 补齐 Content-Type，缺文件返回 M10-E05', async () => {
    const service = makeService()
    await send(service, { body: { kind: 'formUrlencoded', fields: [['a', '1'], ['b', '2']] } })
    let hit = last()
    assert.equal(hit.headers['content-type'], 'application/x-www-form-urlencoded')
    assert.equal(hit.body, 'a=1&b=2')

    await send(service, {
      body: {
        kind: 'binary', fileName: 'a.bin', mime: 'application/octet-stream',
        base64: Buffer.from('BIN').toString('base64'),
      },
    })
    hit = last()
    assert.equal(hit.headers['content-type'], 'application/octet-stream')
    assert.equal(hit.body, 'BIN')

    assert.equal(await codeOf(send(service, {
      body: { kind: 'formData', form: [{ key: 'f', type: 'file', fileName: 'a.txt' }] },
    })), 'M10-E05')
  })

  it('15s 级超时返回 M10-E06', async () => {
    assert.equal(await codeOf(send(makeService(50), { url: `http://127.0.0.1:${port}/hang` })), 'M10-E06')
  })
})
