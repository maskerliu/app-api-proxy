import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'path'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { MockError } from '@shared/mock.errors'
import { MOCK_SHARE_MANIFEST_FILE, MOCK_SHARE_SCENE_DIR, shareErrorDetailOf,
  shareRequestBudgetOf } from '@shared/mock.share'
import type { MockShareCredential } from '@shared/mock.share.credential'

// WebDAV 写通道（S-B4，技术设计 §4、§5.3、§11）全部离线：`transport` 替身定值状态码与头。
// 与前两批同一纪律——替身能给出 409 不代表坚果云会给，§12 那张带日期的矩阵才是那一格的证据；
// 本文件断言的是「这个客户端在这几个状态码下发了什么、报什么」，一句都没说各家端点答什么。
// `net.request` 一被调用就炸，用来把「这条用例走了真传输层」当场暴露出来。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,' + [
          'export const app={getPath:()=>""}',
          'export const net={request:()=>{throw new Error("用例不许碰真传输层")}}',
        ].join(';'),
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MOCK_SHARE_CAPABILITY_FILE, MOCK_SHARE_PROBE_NAMES, createShareWebDavCapability,
  shareCapabilityKeyOf, shareWebDavRequestsPerFile } = await import('@main/service/mock.share.capability')
const { createShareWebDavClient } = await import('@main/service/mock.share.webdav')
const { createShareWebDavChannel, MOCK_SHARE_WEBDAV_MKCOL_REQUESTS,
  MOCK_SHARE_WEBDAV_PROBE_REQUESTS } = await import('@main/service/mock.share.webdav.channel')

const BASE = 'https://dav.example.com/dav/AppApiProxy'
const USER = 'liu@example.com'
const CRED: MockShareCredential = { baseUrl: BASE, username: USER, secret: 'passwd-不该出现在任何读数里' }
const SCENE = 'scenes/0123456789ab.json'
const BODY = '{"records":[{"url":"/api/用户"}]}'
/**
 * Q-B7 裁 ① 之后，本实例第一次写分片之前固定有一枚 `MKCOL scenes`（技术设计 §4 的 `MKCOL` 行）。
 * 下面每个写用例都把它显式排在队列第一位而不是替 `stub` 加默认值：§10 那本请求账要能被这段代码读出来。
 */
const MKCOL = { status: 201 }
const MKCOL_SHAPE = 'MKCOL scenes'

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
}

function stub(replies: Reply[]) {
  const calls: Call[] = []
  const transport = async (request: Call) => {
    calls.push({ ...request })
    const next = replies.shift()
    if (next == null) throw new Error('用例没安排这一次请求：多问了一次')
    if (next.error != null) throw next.error
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(next.headers ?? {})) headers[key.toLowerCase()] = String(value)
    return { status: next.status ?? 200, headers, text: next.text ?? '' }
  }
  return { calls, transport }
}

/** 只看方法与相对名，断言读起来才不像在一串绝对地址里找后缀 */
function shape(calls: Call[]): string[] {
  return calls.map((call) => `${call.method} ${call.url.slice(BASE.length + 1)}`)
}

function sha1(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex')
}

async function rejectOf(promise: Promise<unknown>): Promise<MockError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof MockError) return err
    throw err
  }
  throw new Error('这一句本该失败')
}

function clientFor(scene: { transport: any }) {
  return createShareWebDavClient(CRED, { transport: scene.transport, wait: async () => {} })
}

/**
 * 档位替身。`heal` 是 `reconcile` 的返回值（null = 不矛盾、不重探）。
 *
 * `probe` 直接炸：本卡三条硬规则之一是「普通备份一次都不为档位现探」（§5.2），通道若把
 * `assertWritable` 写成整套探测，这条替身就会把 7～10 个请求的账当场暴露成一次失败，而不是留在注释里。
 */
function fakeCapability(level: 'L1' | 'L2' | 'L3', heal?: { level: 'L1' | 'L2' | 'L3' }) {
  const reconciled: string[] = []
  return {
    reconciled,
    capability: {
      key: 'fake-key',
      async current() {
        return { level, source: 'cache' as const, methods: ['MOVE'], probedAt: 1 }
      },
      async probe() {
        throw new Error('通道不许为写路径或 `assertWritable` 现探档位（§5.2 第一条硬规则）')
      },
      async reconcile(err: MockError) {
        reconciled.push(err.detail ?? '')
        return heal == null ? null : { level: heal.level, source: 'probe' as const, methods: [], probedAt: 2 }
      },
    },
  }
}

const dirs: string[] = []
async function freshDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'share-webdav-channel-'))
  dirs.push(dir)
  return dir
}

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

/** 真缓存 → 真写计划：证明「档位读数如何变成请求」这一段没有替身夹在中间 */
async function cachedCapability(client: any, level: 'L1' | 'L2' | 'L3') {
  const dir = await freshDir()
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), JSON.stringify({
    capabilities: [{ key: shareCapabilityKeyOf(CRED, client.base), level, methods: ['MOVE'], probedAt: Date.now() }],
  }), 'utf8')
  return createShareWebDavCapability(CRED, client, { dir })
}

function channelFor(scene: { transport: any }, capability?: any) {
  const client = clientFor(scene)
  return createShareWebDavChannel(client, CRED, capability == null ? {} : { capability })
}

describe('read：GET 是唯一能同时拿到正文与校验和的方法', () => {
  it('正文、校验和、字节数三件一起交回，长度一律按正文重算', async () => {
    const scene = stub([{ status: 200, text: BODY, headers: { 'content-length': '0' } }])
    const result = await channelFor(scene).read(MOCK_SHARE_MANIFEST_FILE)
    assert.deepEqual(result, { text: BODY, sha1: sha1(BODY), bytes: Buffer.byteLength(BODY, 'utf8') })
    assert.deepEqual(shape(scene.calls), ['GET index.json'])
  })

  it('读不到 index.json = 「这地方还没有备份」，detail 带相对名', async () => {
    const scene = stub([{ status: 404 }])
    const err = await rejectOf(channelFor(scene).read(MOCK_SHARE_MANIFEST_FILE))
    assert.equal(err.code, 'remoteNotFound')
    assert.ok(err.detail?.includes('name=index.json'))
  })

  it('清单列出的分片读不到 = 清单与实际不符（同一个 404，另一个码）', async () => {
    const scene = stub([{ status: 404 }])
    const err = await rejectOf(channelFor(scene).read(SCENE, { missing: 'remoteCorrupted' }))
    assert.equal(err.code, 'remoteCorrupted')
    assert.ok(err.detail?.includes('name=scenes/'))
  })

  it('2xx 给一段 HTML 不是「读到了」：登录墙在这一句露形', async () => {
    const scene = stub([{ status: 200, text: '<!DOCTYPE html><html><body>登录</body></html>' }])
    const err = await rejectOf(channelFor(scene).read(SCENE))
    assert.equal(err.code, 'remoteShapeUnknown')
    assert.ok(err.detail?.startsWith('stage=read head='))
  })

  it('401 报的是 challenge 的种类而不是「密码错」', async () => {
    const scene = stub([{ status: 401, headers: { 'www-authenticate': 'Digest realm="dav"' } }])
    const err = await rejectOf(channelFor(scene).read(SCENE, { missing: 'remoteCorrupted' }))
    assert.equal(err.code, 'remoteForbidden')
    assert.ok(err.detail?.includes('auth=digest'))
  })

  it('连不上才退避：重试预算住在客户端那一层，通道不替读路径另发明请求', async () => {
    const scene = stub([{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }])
    const err = await rejectOf(channelFor(scene).read(SCENE))
    assert.equal(err.code, 'remoteUnreachable')
    // `GET` 是幂等读，首问 + 3 次退避 = 4（`MOCK_SHARE_GET_RETRIES`）；再多一次就是通道自己加的
    assert.equal(scene.calls.length, 4)
  })
})

describe('exists：只看状态码，绝不信 HEAD 的 Content-Length', () => {
  it('200 即「在」，即使长度报 0（结论 4 那格第三方报告的形状，本机未复测）', async () => {
    const scene = stub([{ status: 200, headers: { 'content-length': '0' } }])
    assert.equal(await channelFor(scene).exists(SCENE), true)
    assert.deepEqual(shape(scene.calls), ['HEAD scenes/0123456789ab.json'])
    assert.equal(scene.calls[0].body, undefined, '探测存在性不该发正文')
  })

  it('404 是这一问的答案而不是失败', async () => {
    const scene = stub([{ status: 404 }])
    assert.equal(await channelFor(scene).exists(SCENE), false)
  })

  it('端点不答 HEAD 时报「问不出答案」，不谎报「名字不在」', async () => {
    const scene = stub([{ status: 405 }])
    const err = await rejectOf(channelFor(scene).exists(SCENE))
    assert.equal(err.code, 'remoteWriteFailed')
    assert.ok(err.detail?.includes('method=HEAD'))
    assert.equal(scene.calls.length, 1, '问不出答案不该靠重试问出个答案来')
  })
})

describe('assertWritable：每次备份都跑，所以只付两个请求', () => {
  it('探针 PUT + DELETE，不发 OPTIONS、不现探档位', async () => {
    const scene = stub([{ status: 201 }, { status: 204 }])
    const cap = fakeCapability('L1')
    await channelFor(scene, cap.capability).assertWritable()
    assert.deepEqual(shape(scene.calls), [`PUT ${MOCK_SHARE_PROBE_NAMES[0]}`, `DELETE ${MOCK_SHARE_PROBE_NAMES[0]}`])
    assert.equal(scene.calls[0].body, 'appapi-proxy capability probe')
    assert.deepEqual(cap.reconciled, [])
    assert.ok(scene.calls.every((call) => call.method !== 'OPTIONS'),
      '§4 的 OPTIONS 行写死「不参与读写路径」')
  })

  it('探针名与档位探测同一张表（AC-C-18 只认一处名字表）', async () => {
    const scene = stub([{ status: 201 }, { status: 204 }])
    await channelFor(scene).assertWritable()
    const written = scene.calls.map((call) => call.url.slice(BASE.length + 1))
    assert.ok(written.every((name) => (MOCK_SHARE_PROBE_NAMES as readonly string[]).includes(name)))
    assert.ok(!written.includes(MOCK_SHARE_MANIFEST_FILE), '探测不许碰正式名')
  })

  it('DELETE 得 404 仍算可写：名字可能已经不在，这一问的答案是「肯写」', async () => {
    const scene = stub([{ status: 201 }, { status: 404 }])
    await channelFor(scene).assertWritable()
    assert.equal(scene.calls.length, 2)
  })

  it('403 直接挡住，不再发清理那一步', async () => {
    const scene = stub([{ status: 403 }])
    const err = await rejectOf(channelFor(scene).assertWritable('write'))
    assert.equal(err.code, 'remoteForbidden')
    assert.ok(err.detail?.includes('status=403'))
    assert.equal(scene.calls.length, 1)
  })

  it('409 报的是「路径不对」而不是「这里还没备份过」', async () => {
    const scene = stub([{ status: 409 }])
    const err = await rejectOf(channelFor(scene).assertWritable())
    assert.equal(err.code, 'remotePathMissing')
  })

  it('探针 PUT 得 404 同样报「路径不对」：那一句「还没有备份」会把人引去重新备份', async () => {
    const scene = stub([{ status: 404 }])
    const err = await rejectOf(channelFor(scene).assertWritable('write'))
    assert.equal(err.code, 'remotePathMissing')
    assert.ok(err.detail?.includes(`name=${MOCK_SHARE_PROBE_NAMES[0]}`),
      'detail 说的必须是探针名——文案里再钉一个 index.json 就是自相矛盾')
    assert.equal(scene.calls.length, 1, '探针写不下去不再发清理那一步')
  })
})

describe('write：L1/L2 与 L3 是两条写计划（§5.3）', () => {
  it('缓存说 L1 → 首片是 `MKCOL` + `PUT .part` + `MOVE`，成功路径一个 DELETE 都不发', async () => {
    const scene = stub([MKCOL, { status: 201 }, { status: 201 }])
    const client = clientFor(scene)
    const channel = createShareWebDavChannel(client, CRED, { capability: await cachedCapability(client, 'L1') })
    const result = await channel.write(SCENE, BODY)
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'MOVE scenes/0123456789ab.json.part'])
    assert.deepEqual(result, { text: BODY, sha1: sha1(BODY), bytes: Buffer.byteLength(BODY, 'utf8') })
  })

  it('MOVE 显式带 Overwrite: T，Destination 由通道拼成绝对地址', async () => {
    const scene = stub([MKCOL, { status: 204 }, { status: 204 }])
    await channelFor(scene, fakeCapability('L2').capability).write(SCENE, BODY)
    const move = scene.calls[2]
    assert.equal(move.method, 'MOVE')
    assert.equal(move.headers.overwrite, 'T')
    assert.equal(move.headers.destination, `${BASE}/scenes/0123456789ab.json`)
  })

  it('缓存说 L3 → 建完集合就一个 PUT 直写正式名，失败路径也不删任何东西', async () => {
    const scene = stub([MKCOL, { status: 201 }])
    const client = clientFor(scene)
    const channel = createShareWebDavChannel(client, CRED, { capability: await cachedCapability(client, 'L3') })
    await channel.write(SCENE, BODY)
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, `PUT ${SCENE}`])
  })

  it('L3 写失败不补 DELETE：那一档没有中转名，多发的那次删除问的可能是别人的名字', async () => {
    const scene = stub([MKCOL, { status: 500 }])
    const err = await rejectOf(channelFor(scene, fakeCapability('L3').capability).write(SCENE, BODY))
    assert.equal(err.code, 'remoteUnreachable')
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, `PUT ${SCENE}`])
  })

  it('L1 的 MOVE 得 423：报写失败并扫掉中转名，正式名一次都没被碰过', async () => {
    const scene = stub([MKCOL, { status: 201 }, { status: 423 }, { status: 204 }])
    const err = await rejectOf(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY))
    assert.equal(err.code, 'remoteWriteFailed')
    assert.ok(err.detail?.includes('status=423'))
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'MOVE scenes/0123456789ab.json.part', 'DELETE scenes/0123456789ab.json.part'])
  })

  it('父集合建不出来（连 `MKCOL` 都得 409）：照样报 §6 那个 `remotePathMissing`，例外不放成第二次例外', async () => {
    // 用户填的根地址本身不存在时，`MKCOL scenes` 按 RFC 4918 也得 409。这一支不许改成「静默重试」或「自己建根目录」：
    // 破例只覆盖我们自己布局里的那一枚名字，C1-2「不自动创建」拦的正是这个地址。
    const scene = stub([{ status: 409 }, { status: 409 }, { status: 204 }])
    const err = await rejectOf(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY))
    assert.equal(err.code, 'remotePathMissing')
    assert.ok(err.detail?.includes('name=scenes/'))
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'DELETE scenes/0123456789ab.json.part'])
  })
})

describe('write：`MKCOL scenes` 那一枚例外管得住的三条边', () => {
  it('一个实例只问一次：第二片不再建集合（§10 那本账按实例算，不按片数算）', async () => {
    const scene = stub([MKCOL, { status: 201 }, { status: 201 }])
    const cap = fakeCapability('L3')
    const channel = channelFor(scene, cap.capability)
    await channel.write(SCENE, BODY)
    await channel.write('scenes/fedcba987654.json', BODY)
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, `PUT ${SCENE}`, 'PUT scenes/fedcba987654.json'])
    assert.equal(scene.calls.filter((call) => call.method === 'MKCOL').length, 1)
  })

  it('写 `index.json` 不建集合：布局里只有分片那一层是集合，根集合归用户', async () => {
    const scene = stub([{ status: 201 }, { status: 201 }])
    await channelFor(scene, fakeCapability('L1').capability).write(MOCK_SHARE_MANIFEST_FILE, BODY)
    assert.deepEqual(shape(scene.calls), ['PUT index.json.part', 'MOVE index.json.part'])
  })

  it('`MKCOL` 答 405（这台端点不实现创建）不改变结论：写照样成功', async () => {
    const scene = stub([{ status: 405 }, { status: 201 }, { status: 201 }])
    const result = await channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY)
    assert.equal(result.sha1, sha1(BODY))
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'MOVE scenes/0123456789ab.json.part'])
  })

  it('`MKCOL` 连不上也不定性：随后那次写带它自己的状态码走 §6', async () => {
    const down = new MockError('remoteUnreachable', shareErrorDetailOf('write', 'net::ERR_CONNECTION_REFUSED'))
    const scene = stub([{ error: down }, { status: 403 }, { status: 204 }])
    const err = await rejectOf(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY))
    assert.equal(err.code, 'remoteForbidden', '报的必须是写的 403，不是建集合那一步的不可达')
    assert.ok(err.detail?.includes('status=403'))
  })

  it('`MKCOL` 被用户取消不是读数：原样抛 AbortError，一个 `PUT` 都不发', async () => {
    const scene = stub([{ error: Object.assign(new Error('aborted'), { name: 'AbortError' }) }])
    await assert.rejects(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY),
      { name: 'AbortError' })
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE])
  })

  it('探针与 `exists` 都不建集合：远端出现的目录只有布局里的那一枚', async () => {
    const scene = stub([{ status: 201 }, { status: 204 }, { status: 200 }])
    const channel = channelFor(scene, fakeCapability('L1').capability)
    await channel.assertWritable()
    await channel.exists(SCENE)
    assert.ok(scene.calls.every((call) => call.method !== 'MKCOL'),
      'AC-C-18 那条「探针名与布局无交集」判据依赖探针不落进任何集合')
  })
})

describe('write：超时、矛盾与取消', () => {
  const timeout = new MockError('remoteUnreachable', shareErrorDetailOf('write', 'phase=read ms=60000'))

  it('MOVE 超时但目标名上已是这一版 → 算成功，且不补那次清理', async () => {
    const scene = stub([MKCOL, { status: 201 }, { error: timeout }, { status: 200, text: BODY }])
    const cap = fakeCapability('L1')
    const result = await channelFor(scene, cap.capability).write(SCENE, BODY)
    assert.equal(result.sha1, sha1(BODY))
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'MOVE scenes/0123456789ab.json.part', 'GET scenes/0123456789ab.json'])
    assert.ok(!scene.calls.some((call) => call.method === 'DELETE'), '已提交的写不许被报成失败')
    assert.deepEqual(cap.reconciled, [], '超时不是档位矛盾，不该重探')
  })

  it('MOVE 超时且目标名上没有 → 抛的还是超时那个错误，回读的 404 不许顶替它', async () => {
    const scene = stub([MKCOL, { status: 201 }, { error: timeout }, { status: 404 }, { status: 204 }])
    const err = await rejectOf(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY))
    assert.equal(err.code, 'remoteUnreachable')
    assert.ok(err.detail?.includes('phase=read'))
    assert.deepEqual(shape(scene.calls)[3], 'GET scenes/0123456789ab.json')
    assert.deepEqual(shape(scene.calls)[4], 'DELETE scenes/0123456789ab.json.part')
  })

  it('缓存说能 MOVE 而实际得 405 → 自愈按 L3 直写正式名，中转名照样扫掉', async () => {
    const scene = stub([MKCOL, { status: 201 }, { status: 405 }, { status: 201 }, { status: 204 }])
    const cap = fakeCapability('L1', { level: 'L3' })
    const result = await channelFor(scene, cap.capability).write(SCENE, BODY)
    assert.equal(result.sha1, sha1(BODY))
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'MOVE scenes/0123456789ab.json.part', `PUT ${SCENE}`, 'DELETE scenes/0123456789ab.json.part'])
    assert.ok(scene.calls.every((call) => call.method !== 'OPTIONS' && call.method !== 'PROPFIND'),
      '重探那 7～10 个请求住在缓存层里，通道一次都不替它发')
  })

  it('自愈只在 MOVE 上问一次：判据带着 detail 交回缓存层', async () => {
    const scene = stub([MKCOL, { status: 201 }, { status: 405 }, { status: 204 }])
    const cap = fakeCapability('L1')
    await rejectOf(channelFor(scene, cap.capability).write(SCENE, BODY))
    assert.equal(cap.reconciled.length, 1)
    assert.ok(cap.reconciled[0].includes('method=MOVE status=405'))
  })

  it('取消在 `MKCOL` 之前：一个请求都不发', async () => {
    const controller = new AbortController()
    controller.abort()
    const scene = stub([])
    await assert.rejects(channelFor(scene, fakeCapability('L1').capability).write(SCENE, BODY, controller.signal),
      { name: 'AbortError' })
    assert.deepEqual(shape(scene.calls), [])
  })

  it('取消落在提交之前那一刻：不提交，但半包照样扫掉', async () => {
    const controller = new AbortController()
    const scene = stub([MKCOL, { status: 201 }])
    const original = scene.transport
    scene.calls.length = 0
    const transport = async (request: Call) => {
      if (request.method === 'PUT') controller.abort()
      return original(request)
    }
    const channel = createShareWebDavChannel(createShareWebDavClient(CRED, { transport, wait: async () => {} }),
      CRED, { capability: fakeCapability('L1').capability })
    await assert.rejects(channel.write(SCENE, BODY, controller.signal), { name: 'AbortError' })
    assert.deepEqual(shape(scene.calls), [MKCOL_SHAPE, 'PUT scenes/0123456789ab.json.part',
      'DELETE scenes/0123456789ab.json.part'], 'MOVE 一次都没发出，正式名保持旧版')
  })
})

describe('请求预算与真实请求序列对账（S-B6 / 技术设计 §10）', () => {
  // 预算那把尺由两层给出：单价常量在本文件被测的这个通道里，算式在 `mock.share.ts` 的共享层。
  // 两边各自有用例，但只有这一格把它们与**真发出去的几个请求**放在一起比——
  // 常数若与行为漂开，界面那句「预计 N 个请求」就是在骗人，而 §10 那张表是它的判据来源。
  function costOf(level: 'L1' | 'L2' | 'L3') {
    return {
      perFile: shareWebDavRequestsPerFile(level),
      probe: MOCK_SHARE_WEBDAV_PROBE_REQUESTS,
      collection: MOCK_SHARE_WEBDAV_MKCOL_REQUESTS,
      level,
      probedAt: 1,
    }
  }

  /** 照 `backupMockScenesToShare` 的顺序跑一遍：探针 → N 片分片 → `.bak` → `index.json` */
  async function runBackupShape(channel: any, shardCount: number) {
    await channel.assertWritable('write')
    for (let index = 0; index < shardCount; index++) {
      await channel.write(`${MOCK_SHARE_SCENE_DIR}/${MOCK_SHARE_PROBE_NAMES[0]}-${index}`, '{}', undefined)
    }
    await channel.write('index.json.bak', '{}', undefined)
    await channel.write(MOCK_SHARE_MANIFEST_FILE, '{}', undefined)
  }

  async function cachedChannel(level: 'L1' | 'L2' | 'L3', replies: Reply[]) {
    const scene = stub(replies)
    const client = clientFor(scene)
    // 用真缓存而不是 `fakeCapability`：这一段要证的正是「档位如何变成请求」，中间不许夹替身
    const capability = await cachedCapability(client, level)
    return { scene, channel: createShareWebDavChannel(client, CRED, { capability }) }
  }

  it('L1 三片分片 + 两枚清单：实际请求数 = 预算读数', async () => {
    const files = { shards: 3, manifest: 2 }
    const budget = shareRequestBudgetOf(costOf('L1'), files)
    const { scene, channel } = await cachedChannel('L1', [
      { status: 201 }, { status: 204 }, MKCOL,
      ...Array.from({ length: budget.files }, () => [{ status: 201 }, { status: 204 }]).flat(),
    ])
    await runBackupShape(channel, files.shards)
    assert.equal(budget.requests, 13)
    assert.equal(scene.calls.length, budget.requests)
    // 顺带钉住「原子档每片两个请求、成功路径不补 `DELETE`」：中转名被 `PUT` 几次，就被 `MOVE` 提交几次
    assert.equal(shape(scene.calls).filter(s => s.startsWith('PUT ') && s.endsWith('.part')).length, budget.files)
    assert.equal(shape(scene.calls).filter(s => s.startsWith('MOVE ')).length, budget.files)
    assert.equal(shape(scene.calls).filter(s => s.startsWith('DELETE ')).length, 1, '只有探针那一次删除')
  })

  it('L3 同样的文件数：一个文件一个请求，预算与实际同样相等', async () => {
    const files = { shards: 3, manifest: 2 }
    const budget = shareRequestBudgetOf(costOf('L3'), files)
    const { scene, channel } = await cachedChannel('L3', [
      { status: 201 }, { status: 204 }, MKCOL,
      ...Array.from({ length: budget.files }, () => ({ status: 201 })),
    ])
    await runBackupShape(channel, files.shards)
    assert.equal(budget.requests, 8)
    assert.equal(scene.calls.length, budget.requests)
    assert.deepEqual(shape(scene.calls).filter(s => s.includes('.part')), [], 'L3 没有中转名')
  })

  it('一片分片都不写：那枚 `MKCOL` 确实没发出去，预算也没算它', async () => {
    const files = { shards: 0, manifest: 2 }
    const budget = shareRequestBudgetOf(costOf('L1'), files)
    const { scene, channel } = await cachedChannel('L1', [
      { status: 201 }, { status: 204 },
      { status: 201 }, { status: 204 }, { status: 201 }, { status: 204 },
    ])
    await runBackupShape(channel, files.shards)
    assert.equal(budget.requests, 6, '探针 2 + 两枚清单 4，`scenes/` 之下这次一个写都没有')
    assert.equal(scene.calls.length, budget.requests)
    assert.deepEqual(shape(scene.calls).filter(s => s.startsWith('MKCOL')), [])
  })
})
