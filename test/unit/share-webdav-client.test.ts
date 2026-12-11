import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { MockError } from '@shared/mock.errors'
import { MOCK_SHARE_MAX_FILE_BYTES } from '@shared/mock.share'
import type { MockShareCredential } from '@shared/mock.share.credential'

// `mock.share.webdav.ts` 顶层 import 了 electron 的 `net`（真传输层），但这一整组用例一律注入替身：
// 「状态码 → 错误码」「URL 编码」「认证头」三件事都能离线定值，而 §4.1 那张表里
// `net` 自己的四条约束只能靠探针与真实端点量（技术设计 §12 矩阵），用替身冒充就是把未测写成已测。
// 替身里的 `net.request` 一被调用就炸，正是为了把「这条用例走了真传输层」当场暴露出来。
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
  MOCK_SHARE_WEBDAV_METHODS, assertShareWebDavJsonBody, createShareWebDavClient,
  joinShareWebDavUrl, judgeShareWebDavStatus, normalizeShareWebDavBase, parseShareWebDavAuth,
  shareWebDavBasicHeaderOf, toShareWebDavError,
} = await import('@main/service/mock.share.webdav')
const { MOCK_SHARE_MANIFEST_FILE, MOCK_SHARE_SCENE_DIR } = await import('@shared/mock.share')

/**
 * WebDAV 协议客户端（S-B2，技术设计 §4 与 §6）的等价类用例，逐条对着 §11 那张表跑。
 *
 * 不起服务器也不起 Electron：`transport` 这一层就是为了让状态码、头、正文能被喂成确定值才存在的。
 * 「这条链真跑起来是什么样」（坚果云是不是 Basic、`Overwrite: F` 有没有被遵守、`HEAD` 报不报体积）
 * 只能由技术设计 §12 那张带日期的矩阵回答，本文件一条都不冒充。
 */

interface Reply {
  status?: number
  headers?: Record<string, string>
  text?: string
  error?: unknown
}

interface Call {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
  maxBytes: number
}

function stubTransport(replies: Reply[]): { transport: any; calls: Call[] } {
  const calls: Call[] = []
  const transport = async (request: any, options: any) => {
    calls.push({ ...request, maxBytes: options.maxBytes })
    const next = replies.shift()
    if (next == null) throw new Error('用例没安排这一次请求：多问了一次')
    if (next.error != null) throw next.error
    const headers: Record<string, string> = {}
    // 真传输层交回头一律小写（§4.1：`www-authenticate` 读不到就会把 Digest 报成「密码错」），替身照同一条契约
    for (const [key, value] of Object.entries(next.headers ?? {})) headers[key.toLowerCase()] = String(value)
    return { status: next.status ?? 200, headers, text: next.text ?? '' }
  }
  return { transport, calls }
}

function stubWait() {
  const delays: number[] = []
  return { delays, wait: async (ms: number) => { delays.push(ms) } }
}

const CRED: MockShareCredential = {
  baseUrl: 'https://dav.example.com/dav/AppApiProxy',
  username: 'liu@example.com',
  secret: 'app-passwd-不该出现在任何读数里',
}

function client(replies: Reply[]) {
  const { transport, calls } = stubTransport(replies)
  const wait = stubWait()
  return { calls, delays: wait.delays, instance: createShareWebDavClient(CRED, { transport, wait: wait.wait }) }
}

async function rejectCode(promise: Promise<unknown>): Promise<MockError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof MockError) return err
    throw err
  }
  assert.fail('应抛出 MockError')
}

/** 同步那一侧的同一件事：`normalizeShareWebDavBase` 与两把形态闸门都是直接抛，不返回 Promise */
function thrown(run: () => unknown): MockError {
  try {
    run()
  } catch (err) {
    assert.ok(err instanceof MockError, String(err))
    return err
  }
  assert.fail('应抛出 MockError')
}

describe('方法集与 URL：集合基址不是订阅地址', () => {
  it('§4 那张表的方法都在，而 COPY/LOCK 仍在类型里就不存在（`MKCOL` 是 Q-B7 裁出来的那枚固定名例外）', () => {
    for (const method of ['GET', 'HEAD', 'PUT', 'MOVE', 'DELETE', 'OPTIONS']) {
      assert.ok(MOCK_SHARE_WEBDAV_METHODS.includes(method as any), method)
    }
    // `PROPFIND` 多出来那一格只服务能力探测（§5.1 第四行）；读路径清单驱动，一条都不用它
    assert.ok(MOCK_SHARE_WEBDAV_METHODS.includes('PROPFIND'))
    // 「不自动建目录」这条自律原先写在类型里（方法集没有 `MKCOL`），用户裁 Q-B7 = 候选 ① 之后它挪到了通道层：
    // 只有 `scenes/` 那一枚固定名、一个实例最多一次。协议层不再拦创建，所以拦它的用例在 `share-webdav-channel.test.ts`。
    assert.ok(MOCK_SHARE_WEBDAV_METHODS.includes('MKCOL'))
    for (const forbidden of ['COPY', 'LOCK', 'UNCHECKOUT', 'SEARCH', 'PROPPATCH']) {
      assert.ok(!(MOCK_SHARE_WEBDAV_METHODS as readonly string[]).includes(forbidden),
        `冒出来一个方法就是拆掉「不改名 / 不持锁」那条自律：${forbidden}`)
    }
  })

  it('规范化到目录：缺尾斜杠补上，连续斜杠折叠', () => {
    assert.equal(normalizeShareWebDavBase('https://h/dav/AppApiProxy'), 'https://h/dav/AppApiProxy/')
    assert.equal(normalizeShareWebDavBase('https://h/dav//AppApiProxy//'), 'https://h/dav/AppApiProxy/')
    // 只填到主机名也要是个集合：根集合确实是合法 WebDAV 地址（群晖常这样挂）
    assert.equal(normalizeShareWebDavBase('https://h'), 'https://h/')
    assert.equal(normalizeShareWebDavBase('  https://h/dav/  '), 'https://h/dav/')
  })

  it('分段各编码一次，且不二次编码：中文补码、%20 保持 %20', () => {
    assert.equal(normalizeShareWebDavBase('https://h/dav/备份 目录'), 'https://h/dav/%E5%A4%87%E4%BB%BD%20%E7%9B%AE%E5%BD%95/')
    assert.equal(normalizeShareWebDavBase('https://h/dav/a%20b/'), 'https://h/dav/a%20b/')
    assert.equal(normalizeShareWebDavBase('https://h/dav/%E4%B8%AD%E6%96%87/'), 'https://h/dav/%E4%B8%AD%E6%96%87/')
    // 大小写归一（%2f 与 %2F 指同一个字节），但不改字节本身
    assert.equal(normalizeShareWebDavBase('https://h/dav/a%2fb/'), 'https://h/dav/a%2Fb/')
  })

  it('端口与 query 原样带着走，fragment 丢掉（它本来就不上线）', () => {
    assert.equal(normalizeShareWebDavBase('http://10.0.0.5:8884/dav'), 'http://10.0.0.5:8884/dav/')
    assert.equal(normalizeShareWebDavBase('https://h/dav/?token=abc'), 'https://h/dav/?token=abc')
    assert.equal(normalizeShareWebDavBase('https://h/dav/#anchor'), 'https://h/dav/')
  })

  it('基址带账号密码直接拒绝：凭据只走凭据存储，detail 不带口令', () => {
    const err = thrown(() => normalizeShareWebDavBase('https://u:p@h/dav'))
    assert.equal(err.code, 'remoteUrlInvalid')
    assert.equal(err.detail, 'stage=list url userinfo')
  })

  it('名字拼进基址：scenes 那一层带自己的斜杠，名字里的空格与中文各编一次', () => {
    const base = normalizeShareWebDavBase('https://h/dav/')
    assert.equal(joinShareWebDavUrl(base, MOCK_SHARE_MANIFEST_FILE), 'https://h/dav/index.json')
    assert.equal(joinShareWebDavUrl(base, `${MOCK_SHARE_SCENE_DIR}/ab12cd3ef4fe.json`),
      'https://h/dav/scenes/ab12cd3ef4fe.json')
    assert.equal(joinShareWebDavUrl(base, '订单 中心.json'), 'https://h/dav/%E8%AE%A2%E5%8D%95%20%E4%B8%AD%E5%BF%83.json')
    // `?` 与 `#` 一旦被拼进路径就当 query/fragment 解析，那会静默读到别的东西
    assert.equal(joinShareWebDavUrl(base, 'a?b#c.json'), 'https://h/dav/a%3Fb%23c.json')
    assert.equal(joinShareWebDavUrl(base, 'scenes//x.json'), 'https://h/dav/scenes/x.json')
  })

  it('协议只认 http/https，且 detail 不回显地址本身：基址那一段里可能有账号', () => {
    for (const [raw, evidence] of [
      ['ftp://h/dav', 'scheme=ftp:'],
      ['h without scheme', 'url unparseable'],
    ] as const) {
      const err = thrown(() => normalizeShareWebDavBase(raw))
      assert.equal(err.code, 'remotePathMissing', raw)
      assert.equal(err.detail, `stage=list ${evidence}`, raw)
    }
    // 地址里带 userinfo 时按 ftp 那条拒掉：detail 只留 scheme，账号那一整段不外泄
    assert.ok(!thrown(() => normalizeShareWebDavBase('ftp://liu@example.com:pw@h/dav')).detail.includes('liu'))
  })
})

describe('认证：challenge 的种类是读数，不是猜密码', () => {
  it('四种 challenge 各归一格', () => {
    assert.equal(parseShareWebDavAuth('Basic realm="nutstore"'), 'basic')
    assert.equal(parseShareWebDavAuth('digest realm="x", nonce="abc"'), 'digest')
    assert.equal(parseShareWebDavAuth('Negotiate'), 'other')
    assert.equal(parseShareWebDavAuth(undefined), 'none')
    assert.equal(parseShareWebDavAuth('   '), 'none')
  })

  it('Basic 素材是 user:secret 的 UTF-8：中文用户名不能编错', () => {
    assert.equal(shareWebDavBasicHeaderOf('liu@example.com', 'abc'),
      `Basic ${Buffer.from('liu@example.com:abc', 'utf8').toString('base64')}`)
    const header = shareWebDavBasicHeaderOf('刘', 'p@ss')
    assert.equal(Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8'), '刘:p@ss')
    // 口令进了头，但头不进 detail：这一条由下面每个失败用例的 detail 断言共同守住
    assert.ok(!header.includes('p@ss '))
  })

  it('401 带 body（有些端点顺手回一段登录页 HTML）仍归认证那一格，不被形态判定劫走', async () => {
    // §11 认证行要求「无 challenge 与 401 带 body 分开报」且都不许落「不可达」：
    // 认证那格只看 `www-authenticate`，正文根本不参与判定——否则同一件事会因端点话多而换成另一句错误
    const { instance, calls } = client([{
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="nutstore"' },
      text: '<!DOCTYPE html><html><body>Sign in</body></html>',
    }])
    const err = await rejectCode(instance.request('GET', 'index.json'))
    assert.equal(err.code, 'remoteForbidden')
    assert.equal(err.detail, 'stage=read auth=basic')
    assert.equal(calls.length, 1)
  })

  it('每个请求预防式带 Basic，一次 401 换 challenge 的重发都不做', async () => {
    const { instance, calls } = client([{ text: '{}' }])
    await instance.request('GET', 'index.json')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].headers.authorization, shareWebDavBasicHeaderOf(CRED.username, CRED.secret))
  })

  it('401 按 challenge 分三格：Digest 说「不支持」而不是「密码错」，无 challenge 也不许混', async () => {
    for (const [challenge, evidence] of [
      ['Basic realm="nutstore"', 'auth=basic'],
      ['Digest realm="x" nonce="1"', 'auth=digest'],
      [undefined, 'auth=none'],
      ['Negotiate', 'auth=other'],
    ] as const) {
      const { instance, calls } = client([{ status: 401, headers: challenge == null ? {} : { 'WWW-Authenticate': challenge } }])
      const err = await rejectCode(instance.request('GET', 'index.json'))
      assert.equal(err.code, 'remoteForbidden')
      assert.equal(err.detail, `stage=read ${evidence}`)
      // 四种都只问一次：重试对认证毫无帮助，而 §10 那本请求预算账经不起 4 次白问
      assert.equal(calls.length, 1)
    }
  })
})

describe('状态码 → 现有码：技术设计 §6 一张表逐行（AC-C-21）', () => {
  const ctx = (over: Record<string, unknown> = {}) => ({
    method: 'GET', stage: 'read', headers: {}, ...over,
  }) as any

  it('401 与 403 同码不同 detail：不把所有拒绝都谎报成密码错', () => {
    const denied = judgeShareWebDavStatus(401, ctx({ headers: { 'www-authenticate': 'Basic realm="x"' } }))
    const refused = judgeShareWebDavStatus(403, ctx())
    assert.equal(denied.code, 'remoteForbidden')
    assert.equal(refused.code, 'remoteForbidden')
    assert.equal(denied.detail, 'stage=read auth=basic')
    assert.equal(refused.detail, 'stage=read status=403')
  })

  it('同一个 404 在两个位置含义相反：清单外的名是「还没备份」，清单内的名是「清单与实际不符」', () => {
    const never = judgeShareWebDavStatus(404, ctx({ name: MOCK_SHARE_MANIFEST_FILE }))
    const listed = judgeShareWebDavStatus(404, ctx({ name: 'scenes/ab12cd3ef4fe.json', listed: true }))
    assert.equal(never.code, 'remoteNotFound')
    assert.equal(never.detail, 'stage=read name=index.json')
    assert.equal(listed.code, 'remoteCorrupted')
    assert.equal(listed.detail, 'stage=read name=scenes/ab12cd3ef4fe.json')
  })

  // 真机读数（2026-11-27）：有端点对不存在的父集合里的 `PUT` 答 404 而不是 RFC 4918 的 409。
  // 那一格若照读侧报，界面上就是「这个目录里还没有备份」——把人引去重新备份，而该改的是地址。
  it('404 只在只读方法上是读数：写侧的 404 与 409 归同一格「路径不对」', () => {
    for (const method of ['PUT', 'MOVE', 'DELETE', 'MKCOL'] as const) {
      const err = judgeShareWebDavStatus(404, ctx({ method, stage: 'write', name: 'probe.cap-a' }))
      assert.equal(err.code, 'remotePathMissing', `${method} 的 404 不是「还没备份」`)
      assert.equal(err.detail, 'stage=write name=probe.cap-a')
    }
    // 反向：读侧那两格不许被这条改动带走
    assert.equal(judgeShareWebDavStatus(404, ctx({ name: 'index.json' })).code, 'remoteNotFound')
    assert.equal(judgeShareWebDavStatus(404, ctx({ name: 'scenes/a.json', listed: true })).code, 'remoteCorrupted')
  })

  it('405 与 501 说清是哪个方法不被支持（S-B3 的当场重探读的就是这两个状态）', () => {
    const moved = judgeShareWebDavStatus(405, ctx({ method: 'MOVE', stage: 'write' }))
    const propfind = judgeShareWebDavStatus(501, ctx({ method: 'PROPFIND' }))
    assert.equal(moved.code, 'remoteWriteFailed')
    assert.equal(moved.detail, 'stage=write method=MOVE status=405')
    assert.equal(propfind.detail, 'stage=read method=PROPFIND status=501')
  })

  it('409 是「这地方还没备份过」，detail 用相对名而不是绝对路径：基址那一段里可能有账号身份', () => {
    const err = judgeShareWebDavStatus(409, ctx({ method: 'PUT', stage: 'write', name: MOCK_SHARE_MANIFEST_FILE }))
    assert.equal(err.code, 'remotePathMissing')
    assert.equal(err.detail, 'stage=write name=index.json')
    assert.ok(!String(err.detail).includes('example.com'), err.detail)
    assert.ok(!String(judgeShareWebDavStatus(409, ctx()).detail).includes('dav'), 'detail 里不许出现路径')
  })

  it('412 分两格：提交点上的 412 是内容问题，条件写失败才是写问题', () => {
    const commit = judgeShareWebDavStatus(412, ctx({ method: 'MOVE', stage: 'write', headers: { overwrite: 'F' } }))
    const conditional = judgeShareWebDavStatus(412, ctx({ method: 'PUT', stage: 'write', headers: { 'if-match': '"bogus"' } }))
    assert.equal(commit.code, 'remoteCorrupted')
    assert.equal(commit.detail, 'stage=write precondition=overwrite')
    assert.equal(conditional.code, 'remoteWriteFailed')
    assert.equal(conditional.detail, 'stage=write precondition=if-match')
  })

  it('423 LOCKED 归写失败，绝不映射成「你本机已有任务在跑」', () => {
    const err = judgeShareWebDavStatus(423, ctx({ method: 'PUT', stage: 'write' }))
    assert.equal(err.detail, 'stage=write status=423')
    // `shareInProgress` 的界面文案是「等本机那个任务结束」，映射过去就是让用户等一个并不存在的任务
    assert.notEqual(err.code, 'shareInProgress')
    assert.equal(err.code, 'remoteWriteFailed')
  })

  it('429 与 503 按暂时不可达，并把 Retry-After 带进 detail', () => {
    const limited = judgeShareWebDavStatus(429, ctx({ headers: { 'retry-after': '120' } }))
    const down = judgeShareWebDavStatus(503, ctx())
    assert.equal(limited.code, 'remoteUnreachable')
    assert.equal(limited.detail, 'stage=read status=429 retry=120')
    assert.equal(down.detail, 'stage=read status=503')
  })

  it('201 / 204 / 207 都是成功：MOVE 两种、PROPFIND 那一格只判「答没答」', () => {
    // §11 的 `MOVE` 行与 `PROPFIND` 行：207 那段 XML 一概不解析（Q-B2 建议不引解析器），
    // 所以这里断言的是「状态判定放过它」，不是「我们读懂了它」
    for (const [status, method] of [[201, 'MOVE'], [204, 'MOVE'], [207, 'PROPFIND']] as const) {
      assert.equal(judgeShareWebDavStatus(status, ctx({ method, stage: 'write' })), null, `${method} ${status}`)
    }
  })

  it('带 If-Match 却答 200（条件头被忽略）不算失败：正确性不依赖条件头（§5.4）', () => {
    assert.equal(judgeShareWebDavStatus(200, ctx({ method: 'PUT', headers: { 'if-match': '"v1"' } })), null)
  })

  it('其余答错了的（400、跟不了的 3xx、别的 5xx）各归一格，都不许变成「密码错」', () => {
    assert.equal(judgeShareWebDavStatus(400, ctx()).code, 'remoteShapeUnknown')
    assert.equal(judgeShareWebDavStatus(405, ctx({ method: 'OPTIONS' })).code, 'remoteWriteFailed')
    assert.equal(judgeShareWebDavStatus(302, ctx()).code, 'remoteUnreachable')
    assert.equal(judgeShareWebDavStatus(500, ctx()).code, 'remoteUnreachable')
    assert.equal(judgeShareWebDavStatus(507, ctx()).code, 'remoteUnreachable')
    assert.equal(judgeShareWebDavStatus(204, ctx()), null)
    assert.equal(judgeShareWebDavStatus(201, ctx()), null)
  })

  it('detail 的证据段受 32 字那把尺：每行都留在界面读得出、又不会把远端正文带出去', () => {
    const cases = [
      judgeShareWebDavStatus(401, ctx({ headers: { 'www-authenticate': 'Basic realm="x"' } })),
      judgeShareWebDavStatus(404, ctx({ name: 'scenes/ab12cd3ef4fe.json', listed: true })),
      judgeShareWebDavStatus(405, ctx({ method: 'PROPFIND', stage: 'write' })),
      judgeShareWebDavStatus(429, ctx({ headers: { 'retry-after': '120' } })),
    ]
    for (const err of cases) {
      // 量的是 `stage=xxx ` 之后那一段——`shareErrorDetailOf` 只把证据段喂给 `describeValue`
      const evidence = String(err.detail).replace(/^stage=[a-z]+ /, '')
      assert.ok(evidence.length <= 32, `${err.detail} (${evidence.length})`)
    }
  })

  it('2xx 但正文是登录墙 HTML：remoteShapeUnknown 带正文开头，不看 Content-Type', () => {
    const err = thrown(() => assertShareWebDavJsonBody('<!DOCTYPE html><html><body>Sign in to Nextcloud</body></html>'))
    assert.equal(err.code, 'remoteShapeUnknown')
    // 只截到这里为止：整段 HTML 不许跟着 detail 摊到界面上
    assert.equal(err.detail, 'stage=read head=<!DOCTYPE html><html><body>…')
  })

  it('空白正文与非 JSON 各留一条证据，同为 remoteShapeUnknown 而不混成一句', () => {
    for (const text of ['', '   ']) {
      const err = thrown(() => assertShareWebDavJsonBody(text))
      assert.equal(err.code, 'remoteShapeUnknown')
      assert.equal(err.detail, 'stage=read empty body')
    }
    assert.equal(thrown(() => assertShareWebDavJsonBody('not json')).detail, 'stage=read head=not json')
    // 这一段只判「能不能解析」，不判是不是对象：`[]` 是能解析的 JSON，坏形状由清单闸门与包闸门各自负责
    assert.equal(thrown(() => assertShareWebDavJsonBody('<html/>', 'verify')).detail, 'stage=verify head=<html/>')
  })
})

describe('重试与取消：写方向一次都不重问（PRD §7.2）', () => {
  it('GET 碰上 5xx 指数退避到上限：250/500/1000，一共问 4 次', async () => {
    const { instance, calls, delays } = client([{ status: 500 }, { status: 503 }, { status: 500 }, { status: 500 }])
    const err = await rejectCode(instance.request('GET', 'index.json'))
    assert.equal(err.code, 'remoteUnreachable')
    assert.deepEqual(delays, [250, 500, 1000])
    assert.equal(calls.length, 4)
  })

  it('PUT 与 MOVE 失败不自动重试：远端写重试的代价是半包，而预算账付不起', async () => {
    for (const method of ['PUT', 'MOVE', 'DELETE'] as const) {
      const { instance, calls, delays } = client([{ status: 503 }])
      const err = await rejectCode(instance.request(method, 'index.json.part', { body: '{}' }))
      assert.equal(err.code, 'remoteUnreachable', method)
      assert.equal(calls.length, 1, method)
      assert.deepEqual(delays, [], method)
    }
  })

  it('404、403、体积超限一次都不重问：再问一遍不会让它们变好', async () => {
    for (const reply of [{ status: 404 }, { status: 403 }, { error: new MockError('sceneTooLargeForCloud', 'stage=read limit=1') }]) {
      const { instance, calls } = client([reply])
      await rejectCode(instance.request('GET', 'index.json'))
      assert.equal(calls.length, 1)
    }
  })

  it(`超限由传输层在链路上断掉，客户端把这把尺原样交下去（默认单片上限 ${MOCK_SHARE_MAX_FILE_BYTES} 字节）`, async () => {
    const { instance, calls } = client([{ error: new MockError('sceneTooLargeForCloud', 'stage=read limit=8388608') }])
    const err = await rejectCode(instance.request('GET', 'scenes/ab12cd3ef4fe.json'))
    assert.equal(err.code, 'sceneTooLargeForCloud')
    assert.equal(calls[0].maxBytes, MOCK_SHARE_MAX_FILE_BYTES)
    assert.equal(calls.length, 1)
  })

  it('客户端从不发 Content-Length 与 Range：前者是受限头（写了整条请求失败），后者会引来 416', async () => {
    const { instance, calls } = client([{ text: '{}' }, { text: '{}' }])
    await instance.request('PUT', 'index.json.part', { body: '{}', headers: { 'x-a': '1' } })
    await instance.request('MOVE', 'index.json.part', { destination: 'index.json', overwrite: 'F' })
    for (const call of calls) {
      for (const forbidden of ['content-length', 'range', 'transfer-encoding']) {
        assert.ok(!(forbidden in call.headers), `客户端不该自己报${forbidden}`)
      }
    }
    assert.equal(calls[0].body, '{}')
  })

  it('MOVE 的 Destination 由这一层拼成绝对地址，且带着基址的编码结果', async () => {
    const { instance, calls } = client([{ status: 204 }])
    const res = await instance.request('MOVE', '备份 part.json', { destination: '备份.json', overwrite: 'F' })
    assert.equal(res.status, 204)
    assert.equal(calls[0].url, 'https://dav.example.com/dav/AppApiProxy/%E5%A4%87%E4%BB%BD%20part.json')
    assert.equal(calls[0].headers.destination, 'https://dav.example.com/dav/AppApiProxy/%E5%A4%87%E4%BB%BD.json')
    assert.equal(calls[0].headers.overwrite, 'F')
  })

  it('探测那一档：allow 里的状态码是读数，原样交回而不是抛码', async () => {
    // §5.1 的 `Overwrite: F` 探测「期望 412」——412 在那里是成功的证据，不是失败
    const { instance } = client([{ status: 412 }])
    const res = await instance.request('MOVE', 'probe/.cap-a', { destination: 'probe/.cap-b', overwrite: 'F', allow: [412] })
    assert.equal(res.status, 412)
  })

  it('已中止的信号一个请求都不发：取消不是错误码', async () => {
    const controller = new AbortController()
    controller.abort()
    const { instance, calls } = client([{ text: '{}' }])
    await assert.rejects(instance.request('GET', 'index.json', { signal: controller.signal }),
      (err: Error) => err.name === 'AbortError')
    assert.equal(calls.length, 0)
  })

  it('退避里也认取消：真退避第一觉 250ms，按下取消得在觉睡完之前醒', async () => {
    // 这一条刻意不注入替身 wait：替身当场就 resolve，只能验出「退避了几次」（上面那条已经验了），
    // 验不出「提前醒」——而「提前醒」才是「取消不会被退避拖住」这句话的证据
    const { transport, calls } = stubTransport([{ status: 500 }, { text: '{}' }])
    const instance = createShareWebDavClient(CRED, { transport })
    const controller = new AbortController()
    const started = Date.now()
    const pending = instance.request('GET', 'index.json', { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    const err = await pending.then(() => null, (e: unknown) => e as Error)
    assert.equal(err?.name, 'AbortError', String(err))
    assert.ok(Date.now() - started < 200, `退避没被打断，等了 ${Date.now() - started}ms`)
    assert.equal(calls.length, 1, '取消之后不该再问第二次')
  })

  it('传输层抛的 AbortError 原样上抛，不降级成一句「远端连不上」', async () => {
    const abort = Object.assign(new Error('share aborted'), { name: 'AbortError' })
    const { instance } = client([{ error: abort }])
    await assert.rejects(instance.request('GET', 'index.json'), (err: Error) => err.name === 'AbortError')
  })
})

describe('传输层原始错：net:: 那一族一整族归「连不上」（§4.1）', () => {
  it('Chromium 的原码留在 detail 里，而不是按字面写白名单', () => {
    for (const netCode of ['ERR_UNSAFE_PORT', 'ERR_EMPTY_RESPONSE', 'ERR_CONNECTION_REFUSED', 'ERR_NAME_NOT_RESOLVED']) {
      const err = toShareWebDavError(new Error(`net::ERR_CODE_PLACEHOLDER`.replace('ERR_CODE_PLACEHOLDER', netCode)))
      assert.equal(err.code, 'remoteUnreachable', netCode)
      assert.equal(err.detail, `stage=read net::${netCode}`)
    }
  })

  it('没有 net:: 原码的 Node 侧失败仍走 errno 那一张既有表', () => {
    assert.equal(toShareWebDavError(Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })).detail,
      'stage=read errno=ECONNRESET')
    const already = new MockError('remoteCorrupted', 'name=index.json')
    assert.equal(toShareWebDavError(already), already)
  })
})
