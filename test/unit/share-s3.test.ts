import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import { registerHooks } from 'node:module'
import { MockError } from '@shared/mock.errors'

// `mock.share.s3` 复用 WebDAV 那份 `net` 传输层，所以 electron 替身必须先就位；
// 本文件一次网络都不发，`net.request` 一被调用就炸等于当场暴露「用例走了真链路」。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,' + [
          'export const app={getPath:()=>"",getVersion:()=>"0.0.0-test"}',
          'export const net={request:()=>{throw new Error("用例不许碰真传输层")}}',
        ].join(';'),
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createShareS3Client, judgeShareS3Status, parseShareS3ErrorCode, signShareS3Request,
} = await import('@main/service/mock.share.s3')
const { createShareS3Channel } = await import('@main/service/mock.share.s3.channel')
const { shareRequestBudgetOf } = await import('@shared/mock.share')

const CONFIG = {
  endpoint: 'https://acc.r2.cloudflarestorage.com',
  region: 'auto',
  bucket: 'mock-bucket',
  prefix: 'backups/mock',
}
const CREDENTIAL = { channel: 's3', accessKeyId: 'AKIAEXAMPLE0001', secretAccessKey: 'test-secret' } as const

interface Reply {
  status: number
  headers?: Record<string, string>
  text?: string
}

function fakeClient(replies: Reply[]) {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: string }[] = []
  const transport = async (request: { method: string; url: string; headers: Record<string, string>; body?: string }) => {
    calls.push(request)
    const reply = replies.shift()
    if (reply == null) throw new Error('用例没有为这次请求准备应答')
    return { status: reply.status, headers: reply.headers ?? {}, text: reply.text ?? '' }
  }
  const client = createShareS3Client(CONFIG, CREDENTIAL, {
    transport: transport as any,
    now: () => new Date('2026-01-02T03:04:05Z'),
    wait: async () => undefined,
  })
  return { calls, client }
}

describe('S3 客户端：签名与寻址', () => {
  it('默认 path-style：端点 + 桶 + 前缀 + 名字，每个路径段都编码', () => {
    const { client } = fakeClient([])
    assert.equal(client.urlOf('index.json'),
      'https://acc.r2.cloudflarestorage.com/mock-bucket/backups/mock/index.json')
    assert.equal(client.urlOf('scenes/abc 123.json'),
      'https://acc.r2.cloudflarestorage.com/mock-bucket/backups/mock/scenes/abc%20123.json')
  })

  it('forcePathStyle=false 才切 virtual-hosted', () => {
    const client = createShareS3Client({ ...CONFIG, forcePathStyle: false }, CREDENTIAL,
      { transport: (async () => ({ status: 200, headers: {}, text: '' })) as any })
    assert.equal(client.urlOf('index.json'),
      'https://mock-bucket.acc.r2.cloudflarestorage.com/backups/mock/index.json')
  })

  it('Signature V4 的四个可见要素：凭据范围、签名头清单、载荷哈希、确定性', () => {
    const url = new URL('https://acc.r2.cloudflarestorage.com/mock-bucket/backups/mock/index.json')
    const one = signShareS3Request({
      method: 'PUT', url, region: 'auto', credential: CREDENTIAL,
      amzDate: '20260102T030405Z', payload: '{"a":1}',
    })
    const two = signShareS3Request({
      method: 'PUT', url, region: 'auto', credential: CREDENTIAL,
      amzDate: '20260102T030405Z', payload: '{"a":1}',
    })
    assert.equal(one.signature, two.signature)
    assert.match(one.headers.authorization,
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE0001\/20260102\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/)
    assert.equal(one.headers['x-amz-content-sha256'],
      createHash('sha256').update('{"a":1}', 'utf8').digest('hex'))
    // 换方法、换正文、换区域都必须换签名：三者任一漏进规范串，同名不同内容的请求就会撞签
    const other = signShareS3Request({
      method: 'GET', url, region: 'auto', credential: CREDENTIAL,
      amzDate: '20260102T030405Z', payload: '',
    })
    assert.notEqual(other.signature, one.signature)
    assert.equal(other.headers['x-amz-content-sha256'], createHash('sha256').update('', 'utf8').digest('hex'))
  })
})

describe('S3 状态码翻译', () => {
  const judge = (status: number, extra: Record<string, unknown> = {}) => {
    const err = judgeShareS3Status(status, { method: 'GET', stage: 'read', headers: {}, ...extra })
    assert.ok(err != null, `预期 ${status} 报错`)
    return err
  }

  it('404 的两种含义靠 <Code> 分开', () => {
    assert.equal(judge(404, { body: '<Error><Code>NoSuchBucket</Code></Error>' }).code, 'remotePathMissing')
    assert.equal(judge(404, { body: '<Error><Code>NoSuchKey</Code></Error>' }).code, 'remoteNotFound')
    assert.equal(judge(404, { body: '<Error><Code>NoSuchKey</Code></Error>', listed: true }).code, 'remoteCorrupted')
    assert.equal(judge(404, { body: '<Error><Code>NoSuchBucket</Code></Error>', listed: true }).code, 'remotePathMissing')
  })

  it('403 归签名/权限；301/400 归路径或区域；5xx/429 归不可达', () => {
    assert.equal(judge(403).code, 'remoteForbidden')
    assert.ok(judge(403).detail.includes('auth=sigv4'))
    assert.equal(judge(301).code, 'remotePathMissing')
    assert.equal(judge(400).code, 'remotePathMissing')
    assert.equal(judge(500).code, 'remoteUnreachable')
    assert.equal(judge(429).code, 'remoteUnreachable')
    assert.equal(judge(503, { headers: { 'retry-after': '7' } }).detail.includes('retry=7'), true)
    assert.equal(judgeShareS3Status(200, { method: 'GET', stage: 'read', headers: {} }), null)
  })

  it('错误 XML 里的 Code 解析不受空白与换行影响', () => {
    assert.equal(parseShareS3ErrorCode('<Error>\n  <Code> NoSuchKey </Code>\n</Error>'), 'NoSuchKey')
    assert.equal(parseShareS3ErrorCode('not xml'), null)
  })
})

describe('S3 四方法通道', () => {
  it('exists 只读状态码：200 为真、404 为假，HEAD 的 404 不当失败', async () => {
    const { calls, client } = fakeClient([{ status: 200 }, { status: 404, text: '<Error><Code>NoSuchKey</Code></Error>' }])
    const channel = createShareS3Channel(client)
    assert.equal(await channel.exists('index.json'), true)
    assert.equal(await channel.exists('index.json'), false)
    assert.deepEqual(calls.map(call => call.method), ['HEAD', 'HEAD'])
  })

  it('read 的 404 按 listed 分报；2xx 但正文不是 JSON 报形状', async () => {
    const missing = fakeClient([{ status: 404, text: '<Error><Code>NoSuchKey</Code></Error>' }])
    await assert.rejects(() => createShareS3Channel(missing.client).read('index.json'),
      (err: unknown) => err instanceof MockError && err.code === 'remoteNotFound')
    const listed = fakeClient([{ status: 404, text: '<Error><Code>NoSuchKey</Code></Error>' }])
    await assert.rejects(() => createShareS3Channel(listed.client).read('scenes/a.json', { missing: 'remoteCorrupted' }),
      (err: unknown) => err instanceof MockError && err.code === 'remoteCorrupted')
    const html = fakeClient([{ status: 200, text: '<html>login</html>' }])
    await assert.rejects(() => createShareS3Channel(html.client).read('index.json'),
      (err: unknown) => err instanceof MockError && err.code === 'remoteShapeUnknown')
  })

  it('write 一次 PUT 到正式名，不再有 .part / MOVE', async () => {
    const { calls, client } = fakeClient([{ status: 200 }])
    const result = await createShareS3Channel(client).write('index.json', '{"v":1}')
    assert.equal(result.bytes, 7)
    assert.deepEqual(calls.map(call => call.method), ['PUT'])
    assert.ok(calls[0].url.endsWith('/mock-bucket/backups/mock/index.json'))
    assert.equal(calls[0].body, '{"v":1}')
  })

  it('assertWritable 是 PUT + DELETE；删除失败不升级成「不能备份」', async () => {
    const ok = fakeClient([{ status: 200 }, { status: 204 }])
    await createShareS3Channel(ok.client).assertWritable()
    assert.deepEqual(ok.calls.map(call => call.method), ['PUT', 'DELETE'])
    assert.ok(ok.calls[0].url.endsWith('/probe.cap-a'))

    // 只有 PutObject 权限的桶：DELETE 回 403，写权限仍然成立
    const readOnlyDelete = fakeClient([{ status: 200 }, { status: 403, text: '<Error><Code>AccessDenied</Code></Error>' }])
    await createShareS3Channel(readOnlyDelete.client).assertWritable()
  })

  it('写侧 503 不重试（与 WebDAV 同一条纪律）', async () => {
    const { calls, client } = fakeClient([{ status: 503 }])
    await assert.rejects(() => createShareS3Channel(client).write('index.json', '{}'),
      (err: unknown) => err instanceof MockError && err.code === 'remoteUnreachable')
    assert.equal(calls.length, 1)
  })

  it('读侧 503 退避重试后成功', async () => {
    const { calls, client } = fakeClient([{ status: 503 }, { status: 200, text: '{"v":1}' }])
    const result = await createShareS3Channel(client).read('index.json')
    assert.equal(result.text, '{"v":1}')
    assert.equal(calls.length, 2)
  })
})

describe('S3 的请求预算', () => {
  it('一个文件一个请求，探针 2、集合 0；清单写两次时总数照加', () => {
    const budget = shareRequestBudgetOf({ channel: 's3', perFile: 1, probe: 2, collection: 0 },
      { shards: 10, manifest: 2 })
    assert.equal(budget.files, 12)
    assert.equal(budget.requests, 14)
  })
})
