import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'path'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { MockError } from '@shared/mock.errors'
import {
  MOCK_SHARE_MANIFEST_FILE, MOCK_SHARE_SCENE_DIR, MOCK_SHARE_WEBDAV_LEVELS, buildShareManifest, shareShardFileOf,
} from '@shared/mock.share'
import type { MockShareCredential } from '@shared/mock.share.credential'

// 能力探测（S-B3，技术设计 §5）全部离线：`transport` 替身定值状态码，缓存指到系统临时目录。
// 与上一批同一纪律——替身能给出 412 不代表坚果云会给，§12 那张带日期的矩阵才是那一格的证据。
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

const {
  MOCK_SHARE_CAPABILITY_FILE, MOCK_SHARE_CAPABILITY_TTL_MS, MOCK_SHARE_PROBE_NAMES,
  MOCK_SHARE_WEBDAV_DEFAULT_LEVEL,
  createShareWebDavCapability, isShareWebDavLevelContradiction, planShareWebDavWrite,
  shareCapabilityKeyOf, shareCapabilityPathOf,
} = await import('@main/service/mock.share.capability')
const { createShareWebDavClient } = await import('@main/service/mock.share.webdav')
// 末尾那组「§8 装配侧」的用例要跑完一整次测试连接：清单读的是工厂造出来的那个客户端，
// 所以替身只能从 `resolveShareChannel` 的 `transport` 口子插进去（`net` 仍然一碰就炸）。
const { createShareCapabilityCache, resolveShareChannel, shareEndpointDirectory,
  shareEndpointWriteCost } = await import('@main/service/mock.share.channel')
const { readShareRemoteOverview } = await import('@main/service/mock.share')

const BASE = 'https://dav.example.com/dav/AppApiProxy'
const USER = 'liu@example.com'
const CRED: MockShareCredential = { baseUrl: BASE, username: USER, secret: 'passwd-不该出现在任何读数里' }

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

/**
 * 一台假端点的探测剧本，按 §5.1 的请求顺序排出来（只给回复清单，不建替身：
 * 装配侧那一组用例要在它前面再插一次清单 `GET`，见文件末尾的 §8 那组）。
 * 请求数按档位定：L1 = 10、L2 = 9、L3 = 7——差的那几步全部来自协议本身
 * （源名会被第一次 `MOVE` 吃掉、清理只删确实存在的名字），不是实现啰嗦。
 */
function scenarioReplies(level: 'L1' | 'L2' | 'L3'): Reply[] {
  return [
    // ① `OPTIONS`：`DAV` 与 `Allow`
    { status: 200, headers: { dav: '1, 3', allow: level === 'L3' ? 'OPTIONS, GET, HEAD, PUT' : 'MOVE' } },
    // ② 探针 `PUT`
    { status: 201 },
    // ③ 第一次 `MOVE`：把目标名建起来；405/501 = 非原子
    level === 'L3' ? { status: 405 } : { status: 201 },
    ...(level === 'L3' ? [] : [
      // ④ 源名已被移走，重放一个才能问互斥性
      { status: 201 },
      // ⑤ 带 `Overwrite: F` 的第二次 `MOVE`：412 = 遵守，2xx = 被忽略
      level === 'L1' ? { status: 412 } : { status: 204 },
    ]),
    // ⑥⑦ 条件请求
    level === 'L1' ? { status: 412 } : { status: 200, text: '{}' },
    level === 'L1' ? { status: 412 } : { status: 200 },
    // ⑧ `PROPFIND`
    level === 'L1' ? { status: 207, text: '<?xml version="1.0"?><D:multistatus>' }
      : level === 'L2' ? { status: 405 } : { status: 403 },
    // ⑨… 清理
    ...(level === 'L1' ? [{ status: 204 }, { status: 204 }] : [{ status: 204 }]),
  ]
}

function scenario(level: 'L1' | 'L2' | 'L3') {
  return stub(scenarioReplies(level))
}

const dirs: string[] = []
async function freshDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'share-capability-'))
  dirs.push(dir)
  return dir
}

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

function capabilityFor(dir: string, scene: { transport: any }, credential = CRED, now?: () => number) {
  const client = createShareWebDavClient(credential, { transport: scene.transport, wait: async () => {} })
  return createShareWebDavCapability(credential, client, { dir, now })
}

async function rejectOf(promise: Promise<unknown>): Promise<MockError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof MockError) return err
    throw err
  }
  assert.fail('应抛出 MockError')
}

function tail(url: string): string {
  return decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '')
}

/** 备份会写到的全部名字：正式名、`.bak`、分片，外加各档位的 `.part` 中转名 */
function backupNames(): string[] {
  const formal = [MOCK_SHARE_MANIFEST_FILE, `${MOCK_SHARE_MANIFEST_FILE}.bak`]
    .concat([0, 1, 2, 3].map((index) => `${MOCK_SHARE_SCENE_DIR}/${shareShardFileOf('0123456789ab', index)}`))
  return formal.flatMap((name) => [name, planShareWebDavWrite('L1', name).staging,
    planShareWebDavWrite('L2', name).staging])
}

describe('§5.1 探测四项与档位判据', () => {
  it('`Overwrite: F` 得到 412 = L1 原子：十个请求、两个探针名都清理', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L1')
    assert.equal(scene.calls.length, 10, '§5.1 那一格写的 4 少算了：源名会被第一次 MOVE 吃掉，清理要问两个名字')
    assert.equal(probed.dav, '1, 3')
    assert.deepEqual(probed.methods, ['MOVE'])
    assert.equal(probed.conditional, 'honored')
    assert.equal(probed.propfind, 'xml')
    assert.equal(probed.source, 'probe')
    assert.equal(typeof probed.probedAt, 'number')
  })

  it('`F` 被忽略而把目标覆盖了 = L2：这个危险读数必须让档位从 L1 降下来', async () => {
    const dir = await freshDir()
    const scene = scenario('L2')
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L2')
    // 第二次 MOVE 搬成功了，源名没了：清理只问目标名，多问那一次是白花的预算
    assert.deepEqual(scene.calls.filter((c) => c.method === 'DELETE').map((c) => tail(c.url)),
      [MOCK_SHARE_PROBE_NAMES[1]])
    assert.equal(scene.calls.length, 9)
    assert.equal(probed.conditional, 'ignored')
    assert.equal(probed.propfind, 'unsupported')
  })

  it('`MOVE` 得 405 = L3 非原子：不做第二次 MOVE，七个请求', async () => {
    const dir = await freshDir()
    const scene = scenario('L3')
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L3')
    assert.equal(scene.calls.filter((c) => c.method === 'MOVE').length, 1, '已经说不支持还问第二次，就是白花的预算')
    assert.equal(scene.calls.length, 7)
    // 条件请求问在确实存在的那个名字上：对着不存在的名字拿到 412 是一个正确但毫无意义的读数
    const conditionalGet = scene.calls.find((c) => c.method === 'GET')
    assert.equal(tail(conditionalGet.url), MOCK_SHARE_PROBE_NAMES[0])
    assert.equal(conditionalGet.headers['if-match'], '"bogus"')
  })

  it('第一次 MOVE 成功、第二次说不支持：落 L2，且两个探针名都清掉', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 201 }, { status: 201 }, { status: 405 },
      { status: 200, text: '{}' }, { status: 200 }, { status: 405 }, { status: 204 }, { status: 204 },
    ])
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L2', '互斥性没问出来，就只能说「不保证互斥」，不许留在 L1')
    // 这一次 MOVE 没搬走任何东西：两个名字都还在远端，只删一个就是把「天然免疫」当成「可以不管」
    assert.deepEqual(scene.calls.filter((c) => c.method === 'DELETE').map((c) => tail(c.url)),
      [...MOCK_SHARE_PROBE_NAMES])
    assert.equal(scene.calls.length, 10, '这一支比 `F` 被忽略那一支多一次清理，L2 的请求数因此不是单值')
  })

  it('501 与 405 同判 L3：方法不支持是端点属性，在这里不许变成一次失败', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 501 }, { status: 201 }, { status: 501 },
      { status: 200, text: '{}' }, { status: 200 }, { status: 501 }, { status: 204 },
    ])
    assert.equal((await capabilityFor(dir, scene).probe()).level, 'L3')
  })

  it('第一次 `MOVE` 吃 404 = 与 405 同判 L3：源名刚被 `PUT` 成功，那一句说的不是目录', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 404 },
      { status: 200, text: '{}' }, { status: 200 }, { status: 403 }, { status: 204 },
    ])
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L3', '2026-11-28 真机：这台端点对改名答 404，而备份开头同一枚名字的 `PUT` 通得过')
    assert.equal(scene.calls.length, 7, '与 405 那一支共用同一条出口，不该多问一次第二次 MOVE')
    assert.equal(scene.calls.filter((c) => c.method === 'MOVE').length, 1)
    assert.deepEqual(scene.calls.filter((c) => c.method === 'DELETE').map((c) => tail(c.url)),
      [MOCK_SHARE_PROBE_NAMES[0]], '改名没搬走任何东西，要清的只有源名')
  })

  it('第一次 `MOVE` 吃 409 同样落 L3：404 与 409 在这一格是同一句读数', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 409 },
      { status: 200, text: '{}' }, { status: 200 }, { status: 403 }, { status: 204 },
    ])
    assert.equal((await capabilityFor(dir, scene).probe()).level, 'L3')
  })

  it('放宽只覆盖第一次 `MOVE`：带 `Overwrite: F` 的那一次吃 409 仍是 §6 的 `remotePathMissing`', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 200 }, { status: 201 }, { status: 201 }, { status: 201 }, { status: 409 }])
    const err = await rejectOf(capabilityFor(dir, scene).probe())
    assert.equal(err.code, 'remotePathMissing')
    assert.equal(scene.calls.length, 5,
      '「F 那一格的 409 是不答应改名还是遵守」是一格没有读数的未测，裁决前不许在这里静默降档')
  })

  it('第一次 `MOVE` 吃 401 不许被读成 L3：认证失败仍然当场中止', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 200 }, { status: 201 },
      { status: 401, headers: { 'www-authenticate': 'Basic realm="dav"' } }])
    const err = await rejectOf(capabilityFor(dir, scene).probe())
    assert.equal(err.code, 'remoteForbidden')
  })

  it('拿不到 `Allow` 不等于不可用：`OPTIONS` 答 404 也照样按探针判档', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 404, text: '<html>not found</html>' },
      { status: 201 }, { status: 201 }, { status: 201 }, { status: 412 },
      { status: 412 }, { status: 412 }, { status: 207, text: '<d:' }, { status: 204 }, { status: 204 },
    ])
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.level, 'L1')
    assert.equal(probed.dav, null, '非 2xx 的 `DAV` 头不是读数：那一次回答根本没实现这个方法')
    assert.deepEqual(probed.methods, [])
    // `OPTIONS` 打在集合基址本身，不是某个文件名：相对名给空串
    assert.equal(scene.calls[0].method, 'OPTIONS')
    assert.equal(decodeURIComponent(scene.calls[0].url), `${BASE}/`)
  })

  it('`PROPFIND` 答了但不是 XML 只改诊断读数，不改档位（§5.1 第四行）', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 201 }, { status: 201 }, { status: 412 },
      { status: 412 }, { status: 412 }, { status: 200, text: '<!DOCTYPE html><html>' },
      { status: 204 }, { status: 204 },
    ])
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.propfind, 'not-xml')
    assert.equal(probed.level, 'L1')
  })

  it('条件请求得 403（调研稿那格「超限直接拒」）算未遵守，档位照旧（§5.4）', async () => {
    const dir = await freshDir()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 201 }, { status: 201 }, { status: 412 },
      { status: 403 }, { status: 403 }, { status: 207, text: '<d:' }, { status: 204 }, { status: 204 },
    ])
    const probed = await capabilityFor(dir, scene).probe()
    assert.equal(probed.conditional, 'ignored')
    assert.equal(probed.level, 'L1')
  })

  it('探针 `PUT` 吃 401 就抛 `remoteForbidden`：口令错不许被读成 L3', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 200 }, { status: 401, headers: { 'www-authenticate': 'Basic realm="dav"' } }])
    const err = await rejectOf(capabilityFor(dir, scene).probe())
    assert.equal(err.code, 'remoteForbidden')
    assert.match(String(err.detail), /auth=basic/)
    assert.equal(scene.calls.length, 2, '认证都没过去，后面那些请求没有意义')
  })

  it('探针 `PUT` 吃 409 = 父集合不存在，报 `remotePathMissing` 而不是「探不出所以 L3」', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 200 }, { status: 409 }])
    const err = await rejectOf(capabilityFor(dir, scene).probe())
    assert.equal(err.code, 'remotePathMissing')
    assert.match(String(err.detail), new RegExp(MOCK_SHARE_PROBE_NAMES[0].replace('.', '\\.')))
  })

  it('探测途中取消：AbortError 原样出，不变成一个远端错误码', async () => {
    const dir = await freshDir()
    const controller = new AbortController()
    const scene = stub([
      { status: 200 }, { status: 201 }, { status: 201 },
      { error: Object.assign(new Error('share aborted'), { name: 'AbortError' }) },
    ])
    await assert.rejects(capabilityFor(dir, scene).probe(controller.signal), (err: Error) => err.name === 'AbortError')
    assert.equal(scene.calls.length, 4)
  })
})

describe('§5.1 第三条硬规则：探测毁不掉一份备份（AC-C-18）', () => {
  it('探针名与 manifest、`.bak`、场景分片、`.part` 中转名无交集', () => {
    const written = backupNames()
    for (const probe of MOCK_SHARE_PROBE_NAMES) {
      for (const name of written) {
        assert.notEqual(probe, name, `探针名撞上了备份名：${probe}`)
      }
      // 分片名的形状是 `<12 hex>[.part-N].json`：探针名以任何方式匹配都会被读侧当成一个场景文件
      assert.ok(!/^[0-9a-f]{12}(\.part-[2-4])?\.json$/.test(probe), probe)
      assert.ok(!probe.startsWith(`${MOCK_SHARE_SCENE_DIR}/`), probe)
      assert.ok(!probe.endsWith('.bak'), probe)
    }
  })

  it('探测发出的每一个写方法都只落在探针名上，一个正式名都没被碰过', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    await capabilityFor(dir, scene).probe()
    const touched = scene.calls
      .filter((c) => ['PUT', 'MOVE', 'DELETE'].includes(c.method))
      .flatMap((c) => [tail(c.url), c.headers.destination ? tail(c.headers.destination) : null])
      .filter((name): name is string => name != null)
    for (const name of touched) {
      assert.ok((MOCK_SHARE_PROBE_NAMES as readonly string[]).includes(name), `探测写到了正式名上：${name}`)
    }
    // 探后不留东西：清理问的就是写过的全部名字
    assert.deepEqual(new Set(scene.calls.filter((c) => c.method === 'DELETE').map((c) => tail(c.url))),
      new Set(MOCK_SHARE_PROBE_NAMES))
  })

  it('`MOVE` 的目标由 `Destination` 头给出，且同样是探针名；只有第二次带 `Overwrite: F`', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    await capabilityFor(dir, scene).probe()
    const moves = scene.calls.filter((c) => c.method === 'MOVE')
    assert.equal(moves.length, 2)
    for (const move of moves) assert.equal(tail(move.headers.destination), MOCK_SHARE_PROBE_NAMES[1])
    // 第一次的作用是把目标名建起来，第二次才是问互斥性
    assert.equal(moves[0].headers.overwrite, undefined)
    assert.equal(moves[1].headers.overwrite, 'F')
  })

  it('探测不发 `MKCOL`：探针名是扁平的，因此不依赖「服务端会自动建父集合」这个未测假设', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    await capabilityFor(dir, scene).probe()
    for (const forbidden of ['MKCOL', 'COPY', 'LOCK', 'PROPPATCH', 'UNCHECKOUT']) {
      assert.ok(!scene.calls.some((c) => c.method === forbidden),
        `冒出一个改变远端状态的方法就是拆掉 §4 那条自律：${forbidden}`)
    }
    assert.ok(MOCK_SHARE_PROBE_NAMES.every((name) => !name.includes('/')),
      '带子目录的探针名需要先有那个集合，而本设计不许建它')
  })
})

describe('§5.2 缓存：键、TTL、缺省档位', () => {
  it('键是 16 位 hex：写法差异不换键，换账号与换 query 换键', () => {
    const a = shareCapabilityKeyOf({ baseUrl: BASE, username: USER })
    assert.match(a, /^[0-9a-f]{16}$/)
    assert.equal(shareCapabilityKeyOf({ baseUrl: `${BASE}/`, username: USER }), a)
    assert.equal(shareCapabilityKeyOf({ baseUrl: `${BASE}//`, username: USER }), a, '连续斜杠折叠成同一个集合')
    assert.equal(shareCapabilityKeyOf({ baseUrl: `${BASE} `, username: USER }), a, '前后空白是输入残留')
    // userinfo 不进哈希素材：地址里粘了 `user:pass@` 就不该再给口令造第二份副本，而集合本来就是同一个
    assert.equal(shareCapabilityKeyOf({ baseUrl: 'https://liu:passwd@dav.example.com/dav/AppApiProxy', username: USER }), a)
    assert.notEqual(shareCapabilityKeyOf({ baseUrl: BASE, username: 'other@example.com' }), a)
    assert.notEqual(shareCapabilityKeyOf({ baseUrl: 'https://dav.example.com/dav/Other', username: USER }), a)
    assert.notEqual(shareCapabilityKeyOf({ baseUrl: `${BASE}?token=1`, username: USER }), a,
      '带 query 的基址可能指向不同视图，那一种宁可各探一遍')
  })

  it('落盘的文件里没有明文地址、账号或口令——「明文可以」那句话全靠这一格', async () => {
    const dir = await freshDir()
    await capabilityFor(dir, scenario('L1')).probe()
    const text = await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8')
    for (const leak of [BASE, 'example.com', 'AppApiProxy', USER, CRED.secret]) {
      assert.ok(!text.includes(leak), `缓存里出现了不该有的字面：${leak}`)
    }
    const record = JSON.parse(text).capabilities[0]
    assert.ok(MOCK_SHARE_WEBDAV_LEVELS.includes(record.level))
    assert.deepEqual(Object.keys(record).sort(), ['key', 'level', 'methods', 'probedAt'])
  })

  it('从没探过时按 L3 行事，并明说这是缺省而不是结论，且一个请求都不发（AC-C-19 前半）', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    const reading = await capabilityFor(dir, scene).current()
    assert.equal(reading.level, MOCK_SHARE_WEBDAV_DEFAULT_LEVEL)
    assert.equal(reading.level, 'L3')
    assert.equal(reading.source, 'default')
    assert.equal(reading.probedAt, null)
    assert.deepEqual(reading.methods, [])
    assert.equal(scene.calls.length, 0, '缺档不许顺手现探：那十个请求全记在 `测试连接` 名下（§10）')
  })

  it('探过之后同一键读到 cache 档，`probedAt` 有来源', async () => {
    const dir = await freshDir()
    const at = 1_700_000_000_000
    const scene = scenario('L2')
    const capability = capabilityFor(dir, scene, CRED, () => at)
    const probed = await capability.probe()
    const reading = await capability.current()
    assert.equal(reading.level, 'L2')
    assert.equal(reading.source, 'cache')
    assert.equal(reading.probedAt, probed.probedAt)
    assert.deepEqual(reading.methods, ['MOVE'])
  })

  it('过期即回落 L3，且不自动重探（TTL 只由 `测试连接` 刷新）', async () => {
    const dir = await freshDir()
    const clock = { at: 1_700_000_000_000 }
    const scene = scenario('L1')
    await capabilityFor(dir, scene, CRED, () => clock.at).probe()
    const read = async () => (await capabilityFor(dir, scenario('L1'), CRED, () => clock.at).current())
    assert.equal((await read()).level, 'L1')
    clock.at += MOCK_SHARE_CAPABILITY_TTL_MS
    assert.equal((await read()).level, 'L1', '正好到期还不算过期：判据是 `<=`')
    clock.at += 1
    const stale = await read()
    assert.equal(stale.level, 'L3')
    assert.equal(stale.source, 'default')
    assert.equal(scene.calls.length, 10, '过期不是错误，更不该在备份路径上悄悄多花十个请求')
  })

  it('缓存坏了 / 形状不对 / 键不匹配 / 档位不认识，四种都当「没探过」而不是让备份失败', async () => {
    const dir = await freshDir()
    const target = path.join(dir, MOCK_SHARE_CAPABILITY_FILE)
    const bad = [
      'not json at all', '{}', '{"capabilities":"x"}',
      `{"capabilities":[{"key":"${shareCapabilityKeyOf(CRED)}","level":"L9","methods":[],"probedAt":1}]}`,
      `{"capabilities":[{"key":"${shareCapabilityKeyOf(CRED)}","level":"L1","methods":"MOVE"}]}`,
    ]
    for (const text of bad) {
      await writeFile(target, text, 'utf8')
      const scene = scenario('L1')
      const reading = await capabilityFor(dir, scene).current()
      assert.equal(reading.level, 'L3', text)
      assert.equal(reading.source, 'default', text)
      assert.equal(scene.calls.length, 0)
    }
  })

  it('写盘是原子写：落成功的文件旁边不留 `.part`', async () => {
    const dir = await freshDir()
    await capabilityFor(dir, scenario('L1')).probe()
    assert.deepEqual(await readdir(dir), [MOCK_SHARE_CAPABILITY_FILE])
  })

  it('存不进盘时 `测试连接` 照常报错：「这次探测留不下来」正是那一格要说的', async () => {
    const dir = await freshDir()
    // 把缓存路径本身做成一个目录：读侧算「没探过」，`rename` 却盖不上去
    await mkdir(path.join(dir, MOCK_SHARE_CAPABILITY_FILE))
    const err = await rejectOf(capabilityFor(dir, scenario('L1')).probe())
    assert.equal(err.code, 'remoteWriteFailed')
    assert.match(String(err.detail), /capability errno=/)
  })

  it('多个端点身份并存；过期与超额的键在下次写盘时一并收掉', async () => {
    const dir = await freshDir()
    const now = () => 2_000_000_000_000
    const other: MockShareCredential = { ...CRED, username: 'second@example.com' }
    await capabilityFor(dir, scenario('L1'), CRED, now).probe()
    await capabilityFor(dir, scenario('L3'), other, now).probe()
    const text = JSON.parse(await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8'))
    assert.equal(text.capabilities.length, 2, '换账号换档不互相覆盖（§5.1 第三条硬规则）')
    assert.deepEqual(text.capabilities.map((r: any) => r.level), ['L1', 'L3'])
    // 灌二十条过期读数进去：下一次写只该留下新的那一条
    text.capabilities = text.capabilities.map((r: any) => ({ ...r, probedAt: 1 }))
      .concat(Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`.padEnd(16, '0'), level: 'L1', methods: [], probedAt: 1 })))
    await writeFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), JSON.stringify(text), 'utf8')
    await capabilityFor(dir, scenario('L2'), CRED, now).probe()
    const kept = JSON.parse(await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8')).capabilities
    assert.equal(kept.length, 1, '过期键清零，这个文件不该随用户试过的地址一直长胖')
    assert.equal(kept[0].level, 'L2')
  })
})

describe('§5.2 第三条与 AC-C-19：矛盾状态码当场重探', () => {
  it('矛盾判据的六种组合', () => {
    assert.ok(isShareWebDavLevelContradiction('L1', 'MOVE', 'stage=write method=MOVE status=405'))
    assert.ok(isShareWebDavLevelContradiction('L2', 'MOVE', 'stage=write method=PUT status=501'),
      '判据读的是档位与方法，不读 detail 里的 method=')
    // 已经是最保守那一档：再探一次不会更安全，只会多花预算
    assert.ok(!isShareWebDavLevelContradiction('L3', 'MOVE', 'method=MOVE status=405'))
    // 别的方法不支持（比如 `DELETE`）说明不了原子性
    assert.ok(!isShareWebDavLevelContradiction('L1', 'DELETE', 'method=DELETE status=405'))
    // 同一个方法上的别的错（锁、认证）不是「档位与实际矛盾」
    assert.ok(!isShareWebDavLevelContradiction('L1', 'MOVE', 'status=423'))
    assert.ok(!isShareWebDavLevelContradiction('L1', 'MOVE', undefined))
  })

  it('缓存 L1 + 实际 405 → 重探一轮、更新缓存、本次按实际结果报', async () => {
    const dir = await freshDir()
    const now = () => 3_000_000_000_000
    await capabilityFor(dir, scenario('L1'), CRED, now).probe()
    const healed = scenario('L3')
    const capability = capabilityFor(dir, healed, CRED, now)
    assert.equal((await capability.current()).level, 'L1', '前置条件：缓存里确实是 L1')
    const before = healed.calls.length
    const reading = await capability.reconcile(new MockError('remoteWriteFailed', 'stage=write method=MOVE status=405'), 'MOVE')
    assert.equal(reading.level, 'L3')
    assert.equal(reading.source, 'probe')
    assert.equal(healed.calls.length, before + 7, '重探一次 = 又一整轮探测，别的组合一概不该走到这里')
    assert.equal((await capability.current()).level, 'L3', '读数自己更新，不弹额外窗（§9 那一格）')
  })

  it('不矛盾时返回 null 且零请求', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    const capability = capabilityFor(dir, scene, CRED)
    await capability.probe()
    const before = scene.calls.length
    assert.equal(await capability.reconcile(new MockError('remoteForbidden', 'stage=write auth=basic'), 'PUT'), null)
    assert.equal(scene.calls.length, before)
  })

  it('缺省那一档（没探过 = L3）不参与自愈：它本来就没承诺过任何原子性', async () => {
    const dir = await freshDir()
    const scene = scenario('L1')
    const capability = capabilityFor(dir, scene, CRED)
    const reading = await capability.reconcile(new MockError('remoteWriteFailed', 'method=MOVE status=405'), 'MOVE')
    assert.equal(reading, null)
    assert.equal(scene.calls.length, 0)
  })

  it('重探后的缓存写不进去，也不许顶掉本次结论（「按实际结果报」）', async () => {
    const dir = await freshDir()
    await capabilityFor(dir, scenario('L1'), CRED).probe()
    // 把原子写的中转名做成一个目录：读侧照旧读到 L1（前置条件成立），写盘那一步必然失败
    await mkdir(path.join(dir, `${MOCK_SHARE_CAPABILITY_FILE}.part`))
    const healed = scenario('L3')
    const capability = capabilityFor(dir, healed, CRED)
    assert.equal((await capability.current()).level, 'L1')
    const reading = await capability.reconcile(new MockError('remoteWriteFailed', 'method=MOVE status=405'), 'MOVE')
    assert.equal(reading.level, 'L3', '存不住只是下次再探一遍，不该把已定位的 405 换成一个陌生的错误码')
    assert.equal(healed.calls.length, 7)
  })
})

describe('§5.3 降级三档的写步计划', () => {
  it('L1 与 L2 是同一条计划：两档的分别是崩溃窗口与措辞，不是步数', () => {
    assert.deepEqual(planShareWebDavWrite('L2', 'index.json'), planShareWebDavWrite('L1', 'index.json'))
    const plan = planShareWebDavWrite('L1', 'scenes/0123456789ab.json')
    assert.equal(plan.atomic, true)
    assert.equal(plan.staging, 'scenes/0123456789ab.json.part')
    assert.equal(plan.target, 'scenes/0123456789ab.json')
  })

  it('L3 直写正式名，`staging` 是 null——失败路径那句清理要照着它跳过', () => {
    const plan = planShareWebDavWrite('L3', 'index.json')
    assert.equal(plan.atomic, false)
    assert.equal(plan.staging, null, '那一档没有 `.part` 概念，无条件 `DELETE` 删的是别人的名字')
    assert.equal(plan.target, 'index.json')
  })

  it('缺省档位与「从没探过」走同一条 L3 路径', async () => {
    const dir = await freshDir()
    const reading = await capabilityFor(dir, scenario('L1')).current()
    assert.equal(planShareWebDavWrite(reading.level, 'index.json').atomic, false)
  })

  it('中转名永远不等于正式名，且正式名一律不以 `.part` 结尾：半包不可能落在读侧认出来的名字上', () => {
    const formal = backupNames().filter((name) => !name.endsWith('.part'))
    assert.ok(formal.length >= 6, `覆盖到的正式名太少：${formal.length}`)
    for (const level of MOCK_SHARE_WEBDAV_LEVELS) {
      for (const name of formal) {
        const plan = planShareWebDavWrite(level, name)
        assert.equal(plan.target, name)
        if (plan.staging == null) continue
        assert.notEqual(plan.staging, plan.target)
        assert.ok(plan.staging.endsWith('.part'), plan.staging)
      }
    }
  })
})

describe('落点', () => {
  it('缓存与凭据同住 `mock_share/`，文件名是 capability.json', () => {
    const target = shareCapabilityPathOf({ dir: `${path.sep}tmp${path.sep}x` })
    assert.ok(target.endsWith(`${MOCK_SHARE_CAPABILITY_FILE}`))
    assert.ok(target.includes('x'))
    assert.equal(shareCapabilityPathOf().endsWith(path.join('mock_share', MOCK_SHARE_CAPABILITY_FILE)), true)
  })
})

describe('§8 装配侧：一次测试连接付多少、探出来的档位谁读得到（S-B7）', () => {
  const PROBED_AT = 1_700_000_000_000
  const digestOf = (source: string) => createHash('sha1').update(source, 'utf8').digest('hex')
  // 清单正文由契约层的构造函数产出，不手写：这组用例要数的是请求次数与档位流向，
  // 手写一份 `index.json` 万一形状漂了，红的是解析而不是装配
  const KEY = '0123456789ab'
  const manifestText = JSON.stringify(buildShareManifest(
    [{
      key: KEY, name: '场景一', records: 2,
      shards: [{ file: shareShardFileOf(KEY, 0), sha1: digestOf(`${KEY}#0`), bytes: 20 }],
    }],
    { now: PROBED_AT, device: 'devhash', digestOf },
  ))

  /**
   * 与主进程 `MockShareService.endpoint()` 同一次装配：凭据、能力缓存、传输层三样在这一处交出去。
   * 缓存实例从外面传进来（而不是每次现建）正是这一组用例的对象——`测试连接` 与写路径必须共用一份。
   */
  function assemble(cache: ReturnType<typeof createShareCapabilityCache>, transport: any): Promise<any> {
    return resolveShareChannel({ channel: 'webdav', enabled: true, kind: 'webdav' }, {
      credential: () => Promise.resolve(CRED), capabilityOf: cache, transport,
    })
  }

  const probeCounts = { L1: 10, L2: 9, L3: 7 } as const

  for (const level of ['L1', 'L2', 'L3'] as const) {
    it(`${level}：测试连接 = 1 次清单 GET + ${probeCounts[level]} 个探测请求（§10 那行「探测记在测试连接名下」的实测构成）`, async () => {
      const dir = await freshDir()
      const scene = stub([{ status: 200, text: manifestText }, ...scenarioReplies(level)])
      const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), scene.transport)
      const overview = await readShareRemoteOverview(shareEndpointDirectory(endpoint))
      assert.equal(tail(scene.calls[0].url), MOCK_SHARE_MANIFEST_FILE)
      assert.equal(scene.calls.length, 1, '探测之前只读一次清单：多出来的每一次 GET 都算在测试连接这一格头上')
      assert.equal(overview.scenes.length, 1)
      const probed = await endpoint.capability.probe()
      assert.equal(probed.level, level)
      assert.equal(probed.source, 'probe')
      assert.equal(probed.probedAt, PROBED_AT, '界面那句「探测于」的读数从这里来，不许是一个没有来源的时间')
      assert.equal(scene.calls.length, probeCounts[level] + 1)
      // 备份收尾那一句读的是 `current()`：它把档位交回界面的同时，一个请求都不许多付
      const before = scene.calls.length
      assert.equal((await endpoint.capability.current()).level, level)
      assert.equal(scene.calls.length, before)
    })
  }

  it('L1 剧本的请求顺序逐格对得上 §5.1，清单那次 GET 排在最前', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 200, text: manifestText }, ...scenarioReplies('L1')])
    const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), scene.transport)
    await readShareRemoteOverview(shareEndpointDirectory(endpoint))
    await endpoint.capability.probe()
    assert.deepEqual(scene.calls.map((call) => call.method),
      ['GET', 'OPTIONS', 'PUT', 'MOVE', 'PUT', 'MOVE', 'GET', 'PUT', 'PROPFIND', 'DELETE', 'DELETE'])
  })

  it('下一次装配复用同一份实例：估算读到 L1、单价 2，且一个请求都不多付', async () => {
    const dir = await freshDir()
    const cache = createShareCapabilityCache({ dir, now: () => PROBED_AT })
    const scene = stub([{ status: 200, text: manifestText }, ...scenarioReplies('L1')])
    const first = await assemble(cache, scene.transport)
    await readShareRemoteOverview(shareEndpointDirectory(first))
    await first.capability.probe()
    // 第二次装配配一个空剧本的传输层：多问一次当场炸（`stub` 那句「用例没安排这一次请求」）。
    // 复用实例意味着 capability 里绑的仍是第一次那份客户端，所以这一格只问预算、不发请求——
    // 这正是 §8 那句话的形状：结论存在一份地方，谁要来读都得从这一份走。
    const idle = stub([])
    const second = await assemble(cache, idle.transport)
    assert.equal(second.capability, first.capability,
      '§8 给 S-B7 留的硬要求：`测试连接` 不许自己 `createShareWebDavCapability` 一次，'
      + '否则探出来的新档位只写得进没人读的那份，写路径照旧按旧档位发请求')
    assert.deepEqual(await shareEndpointWriteCost(second),
      { channel: 'webdav', perFile: 2, probe: 2, collection: 1, level: 'L1', probedAt: PROBED_AT })
    assert.deepEqual(idle.calls, [], '估算期间不许为档位现探（§5.2 第一条硬规则）')
    // 结论同时落在缓存文件里：这一条证的是「存得住」，不是「内存里恰好还记得」
    const stored = JSON.parse(await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8'))
    assert.deepEqual(stored.capabilities.map((item: any) => item.key), [shareCapabilityKeyOf(CRED)])
    assert.equal(stored.capabilities[0].level, 'L1')
  })

  it('这台机器从没探过时：真实缓存按默认档 L3 报单价、时刻留 null，零请求', async () => {
    const dir = await freshDir()
    const idle = stub([])
    const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), idle.transport)
    // 与上面那格成对：同一处代码，一份缓存文件在、一份不在，报出来的档位与时刻就换了档
    assert.deepEqual(await shareEndpointWriteCost(endpoint),
      { channel: 'webdav', perFile: 1, probe: 2, collection: 1, level: 'L3', probedAt: null })
    assert.deepEqual(idle.calls, [], '「先看看要花多少」不该自己先付掉 7～10 个请求')
  })

  // 2026-11-28 返工：一个从没备份过的位置恰恰是用户唯一会去点「测试连接」的时刻，而清单先读、读不到就抛
  // 会让探测那一句根本执行不到（界面那行因此永远停在「未探测」）。放宽只放「这里还没有备份」那一族读数。
  for (const [status, label] of [[404, '清单这个名字不在'], [409, '装它的集合不存在']] as const) {
    it(`远端还没备份过（清单 GET 答 ${status} = ${label}）：读成空清单，测试连接照样探出档位`, async () => {
      const dir = await freshDir()
      const scene = stub([{ status, text: '' }, ...scenarioReplies('L1')])
      const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), scene.transport)
      const overview = await readShareRemoteOverview(shareEndpointDirectory(endpoint), undefined,
        { unbackedAsEmpty: true })
      assert.deepEqual(overview, { scenes: [], unavailable: [], records: 0, bytes: 0 },
        '空清单的读数形状与「备份过但一个场景都没有」同一格，界面那句「这里还没有备份」由它产出')
      const probed = await endpoint.capability.probe()
      assert.equal(probed.level, 'L1')
      assert.equal(scene.calls.length, probeCounts.L1 + 1, '放宽不改请求账：仍是一次清单 GET 加探测')
      assert.deepEqual(scene.calls.slice(0, 3).map((call) => call.method), ['GET', 'OPTIONS', 'PUT'])
      assert.equal((await endpoint.capability.current()).source, 'cache',
        '探完读得到缓存，而不是「这台机器没探过」——能力等级那格接的就是这一句')
      const stored = JSON.parse(await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8'))
      assert.equal(stored.capabilities[0].level, 'L1', '结论存得住：下次装配不必为同一台端点重探')
    })
  }

  it('401 不许读成「还没有备份」：那种情形下探测只会吃同一个回答，白付那 7～10 个请求', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 401, headers: { 'www-authenticate': 'Basic realm="dav"' }, text: '' }])
    const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), scene.transport)
    const err = await rejectOf(readShareRemoteOverview(shareEndpointDirectory(endpoint), undefined,
      { unbackedAsEmpty: true }))
    assert.equal(err.code, 'remoteForbidden')
    assert.equal(scene.calls.length, 1, '拦下来的这一次不把探测发出去')
  })

  it('不带 `unbackedAsEmpty` 时读数一字不变：恢复侧与「读取并预览」的那个 remoteNotFound 仍是错误', async () => {
    const dir = await freshDir()
    const scene = stub([{ status: 404, text: '' }])
    const endpoint = await assemble(createShareCapabilityCache({ dir, now: () => PROBED_AT }), scene.transport)
    const err = await rejectOf(readShareRemoteOverview(shareEndpointDirectory(endpoint)))
    assert.equal(err.code, 'remoteNotFound')
    assert.match(String(err.detail), /index\.json/, '「这个目录里还没有备份」那句还带着是哪个名字读不到')
  })
})
