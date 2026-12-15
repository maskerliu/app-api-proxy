import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  absoluteRequestUrl, buildCurl, curlRequestOfRecord, parseCurl, recordBodyText,
} from '@shared/curl'

describe('cURL 导出', () => {

  it('URL 补全优先取 x-mock-host，Host 仅兜底', () => {
    assert.equal(absoluteRequestUrl('https://a.com/x', {}), 'https://a.com/x')
    assert.equal(absoluteRequestUrl('/p?q=1', { 'x-mock-host': 'api.local:8080', host: 'proxy.local' }),
      'http://api.local:8080/p?q=1')
    assert.equal(absoluteRequestUrl('p?q=1', { host: 'proxy.local:3000' }), 'http://proxy.local:3000/p?q=1')
    assert.equal(absoluteRequestUrl('/p', {}), '/p')
  })

  it('文本请求体从 JSON 字符串字面量还原，JSON 对象体原样保留', () => {
    assert.equal(recordBodyText('"hello"'), 'hello')
    assert.equal(recordBodyText('{"a":1}'), '{"a":1}')
    assert.equal(recordBodyText(''), '')
    assert.equal(recordBodyText({ a: 1 }), '{\n  "a": 1\n}')
  })

  it('GET 的查询参数不当作请求体，POST 文本走 --data-raw', () => {
    const get = curlRequestOfRecord({
      method: 'GET',
      url: '/p?a=1',
      headers: { 'x-mock-host': 'api.local', accept: 'application/json' },
      requestData: { a: '1' },
    })
    assert.equal(get.url, 'http://api.local/p?a=1')
    assert.equal(get.body, null)

    const post = curlRequestOfRecord({
      method: 'POST',
      url: 'https://api.local/p',
      headers: { 'content-type': 'text/plain' },
      data: '"hello world"',
    })
    assert.equal(buildCurl(post), `curl -X POST 'https://api.local/p' -H 'content-type: text/plain' --data-raw 'hello world'`)
  })

  it('剔除内部头、Host 与长度头，敏感头默认打码', () => {
    const command = buildCurl({
      method: 'POST',
      url: 'https://api.local/p',
      headers: [
        { key: 'Host', value: 'proxy.local' },
        { key: 'Content-Length', value: '3' },
        { key: 'Connection', value: 'keep-alive' },
        { key: 'x-appmock-origin', value: 'composer' },
        { key: 'Authorization', value: 'Bearer secret' },
        { key: 'Proxy-Authorization', value: 'Basic abc' },
        { key: 'Cookie', value: 'sid=1' },
        { key: 'Accept', value: 'application/json' },
      ],
      body: { kind: 'text', value: 'abc' },
    })
    assert.ok(!command.includes('proxy.local'))
    assert.ok(!command.includes('Content-Length'))
    assert.ok(!command.includes('Connection:'))
    assert.ok(!command.includes('x-appmock-origin'))
    assert.ok(command.includes(`-H 'Authorization: ******'`))
    assert.ok(command.includes(`-H 'Proxy-Authorization: ******'`))
    assert.ok(command.includes(`-H 'Cookie: ******'`))
    assert.ok(command.includes(`-H 'Accept: application/json'`))
    assert.ok(command.includes(`--data-raw 'abc'`))
  })

  it('显式关闭打码后输出真实值，单引号按 shell 规则转义', () => {
    const command = buildCurl({
      method: 'GET',
      url: "https://api.local/it's",
      headers: [{ key: 'Authorization', value: "Bearer a'b" }],
    }, { maskSensitive: false })
    assert.equal(command,
      `curl -X GET 'https://api.local/it'\\''s' -H 'Authorization: Bearer a'\\''b'`)
  })

  it('Base64 请求体用 --data-binary', () => {
    const command = buildCurl({
      method: 'POST',
      url: 'https://api.local/p',
      body: { kind: 'base64', value: 'aGVsbG8=' },
    })
    assert.ok(command.includes(`--data-binary 'aGVsbG8='`))
  })
})

describe('cURL 导入', () => {

  it('解析常见 GET 与带请求头的 POST', () => {
    const get = parseCurl(`curl 'https://api.local/p?a=1&b=2'`)
    assert.equal(get.ok, true)
    assert.equal(get.ok && get.method, 'GET')
    assert.equal(get.ok && get.url, 'https://api.local/p?a=1&b=2')

    const post = parseCurl(`curl -X POST https://api.local/p -H 'Content-Type: application/json' --data-raw '{"a":1}'`)
    assert.equal(post.ok, true)
    assert.equal(post.ok && post.method, 'POST')
    assert.deepEqual(post.ok && post.headers, [{ key: 'Content-Type', value: 'application/json' }])
    assert.equal(post.ok && post.body, '{"a":1}')
  })

  it('支持 --url、短选项贴值、双引号转义与续行', () => {
    const result = parseCurl([
      'curl --url "https://api.local/p" \\',
      '  -XPOST -H "X-Trace: a\\"b" \\',
      '  -d "hello world"',
    ].join('\n'))
    assert.equal(result.ok, true)
    assert.equal(result.ok && result.method, 'POST')
    assert.equal(result.ok && result.url, 'https://api.local/p')
    assert.deepEqual(result.ok && result.headers, [{ key: 'X-Trace', value: 'a"b' }])
    assert.equal(result.ok && result.body, 'hello world')
  })

  it('-u 转成 Basic Authorization，多条 -d 按 & 连接', () => {
    const result = parseCurl(`curl https://api.local/p -u user:pass -d a=1 -d b=2`)
    assert.equal(result.ok, true)
    assert.deepEqual(result.ok && result.headers, [{ key: 'Authorization', value: 'Basic dXNlcjpwYXNz' }])
    assert.equal(result.ok && result.body, 'a=1&b=2')
  })

  it('无害开关静默忽略', () => {
    const result = parseCurl(`curl -s -k --compressed -L https://api.local/p`)
    assert.equal(result.ok, true)
    assert.equal(result.ok && result.url, 'https://api.local/p')
  })

  it('不支持的参数、文件体与引号问题给出对应原因', () => {
    const cert = parseCurl(`curl https://api.local/p --cert client.pem`)
    assert.equal(!cert.ok && cert.reason, 'unsupported')

    const proxy = parseCurl(`curl https://api.local/p -x http://127.0.0.1:8080`)
    assert.equal(!proxy.ok && proxy.reason, 'unsupported')

    const file = parseCurl(`curl https://api.local/p -d @body.json`)
    assert.equal(!file.ok && file.reason, 'file')

    const quote = parseCurl(`curl 'https://api.local/p`)
    assert.equal(!quote.ok && quote.reason, 'quote')

    const badHeader = parseCurl(`curl https://api.local/p -H 'broken-header'`)
    assert.equal(!badHeader.ok && badHeader.reason, 'header')
  })

  it('解析 -F 表单字段与文件引用', () => {
    const result = parseCurl(`curl https://api.local/p -F name=alice -F 'avatar=@"/tmp/a.png";type=image/png'`)
    assert.equal(result.ok, true)
    assert.equal(result.ok && result.method, 'POST')
    assert.equal(result.ok && result.body, undefined)
    assert.deepEqual(result.ok && result.form, [
      { key: 'name', value: 'alice' },
      { key: 'avatar', fileName: '/tmp/a.png' },
    ])
  })

  it('导出 form-data 与 binary 时使用 -F 与 --data-binary @file', () => {
    const form = buildCurl({
      method: 'POST',
      url: 'https://api.local/p',
      headers: [],
      body: { kind: 'form', fields: [{ key: 'a', value: '1' }, { key: 'f', fileName: 'a.png' }] },
    })
    assert.match(form, /-F 'a=1'/)
    assert.match(form, /-F 'f=@a\.png'/)
    const file = buildCurl({
      method: 'POST',
      url: 'https://api.local/p',
      headers: [],
      body: { kind: 'file', value: 'a.bin' },
    })
    assert.match(file, /--data-binary '@a\.bin'/)
  })

  it('空命令、非 curl 命令与缺少 URL 分别报错', () => {
    assert.equal(parseCurl('').ok, false)
    const command = parseCurl('wget https://api.local/p')
    assert.equal(!command.ok && command.reason, 'command')
    const missing = parseCurl('curl -X POST -H \'a: b\'')
    assert.equal(!missing.ok && missing.reason, 'url')
    assert.equal(!missing.ok && missing.code, 'M10-E07')
  })
})
