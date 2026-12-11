import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'path'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import type { ProxyMock } from '@shared/proxy.models'
import { MockError } from '@shared/mock.errors'
import { normalizeMockShareConfig, shareErrorDetailOf } from '@shared/mock.share'
import type { MockShareConfig } from '@shared/mock.share'
import type { MockShareCredential } from '@shared/mock.share.credential'
import { makeMatch, makeRecord } from './fixtures'

// `mock.share.service` 经 `common.service` → `constants` 摸到 electron 的 `app.getPath`；
// 这里不需要真窗口，替身只要能被 import 就够。装配层经 `mock.share.channel` 摸到协议客户端，
// 所以 `net` 也必须给：本文件一次服务器都没起，`net.request` 一被调用就炸就是把「走了真传输层」当场暴露出来。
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

const { MockShareService } = await import('@main/service/mock.share.service')
const { backupMockScenesToShare, createDirectoryShareChannel } = await import('@main/service/mock.share')
const { createShareCapabilityCache, resolveShareChannel, shareEndpointDirectory,
  shareEndpointWriteCost } = await import('@main/service/mock.share.channel')
const { createShareWebDavClient } = await import('@main/service/mock.share.webdav')

/**
 * 配置这一格与主进程直调的入口（PRD C1 / C6 / S-A6，Phase B 的 S-B5 续到四档）。
 *
 * 这一批真正要保证的只有一句：**关闭之后什么都不发生**（AC-C-11）。所以用例几乎全在反向——
 * 拿着残缺配置去点每一个动作，看它是不是在碰到文件系统与库之前就被挡回来，
 * 并且用一个哨兵目录证明「挡回来」不是「试了一下没成功」。
 *
 * S-B5 把同一把尺加到第四档上，加的是两问（技术设计 §2 那行坑位、RK-B2）：
 * ① 每一档的每个动作报的是**它自己那句缺参**，`webdav` 一次都没被说成「你没开云共享」；
 * ② 没选 `webdav` 的时候，凭据提供者一次都不被调用——密钥链与 `credential.enc` 都不该被碰。
 */

/** `MockShareCredentialStore.require()` 在盘上没文件时的原话：装配层不另造一句说法 */
function credentialMissing(): never {
  throw new MockError('remoteForbidden', shareErrorDetailOf('read', 'credential=missing'))
}

const WEBDAV_CREDENTIAL: MockShareCredential = {
  channel: 'webdav',
  baseUrl: 'https://dav.example.com/dav/AppApiProxy', username: 'liu@example.com', secret: '不该出现在任何读数里',
}

const S3_CREDENTIAL = { channel: 's3', accessKeyId: 'AKIAEXAMPLE0001', secretAccessKey: 's3-secret' } as const

/**
 * 凭据来源的替身，同时是计数器。
 * 「非协议档不碰凭据」这句话没有别的观测点：读的是密钥链加一份 `.enc`，
 * 既不产生网络也不写盘，只能数 provider 被叫了几次。两档各一个入口，共用同一个计数。
 */
function credentials(credential?: MockShareCredential, s3?: typeof S3_CREDENTIAL) {
  const calls: string[] = []
  return {
    calls,
    provider: () => {
      calls.push('webdav')
      return credential == null ? credentialMissing() : Promise.resolve(credential)
    },
    s3Provider: () => {
      calls.push('s3')
      return s3 == null ? credentialMissing() : Promise.resolve(s3)
    },
  }
}

/** 工厂的运行时：每次调用给一份自己的缓存，免得用例之间串了档位读数 */
function runtimeFor(creds: ReturnType<typeof credentials>) {
  return { credential: creds.provider, s3Credential: creds.s3Provider, capabilityOf: createShareCapabilityCache() }
}

const bases: string[] = []

async function sentinelDir(): Promise<string> {
  const base = await mkdtemp(path.join(tmpdir(), 'appapi-share-config-'))
  bases.push(base)
  return base
}

after(async () => {
  for (const base of bases) await rm(base, { recursive: true, force: true })
})

/** 只填了通道，其余全交给归一化，免得用例自己造出配置文件里根本不存在的形状 */
function configOf(channel: MockShareConfig['channel'], extra: Partial<MockShareConfig> = {}): MockShareConfig {
  return normalizeMockShareConfig({ channel, ...extra })
}

/** 只为 URL 导入起一次本机服务：`readShareUrlPack` 默认走 axios，替身注入点在服务里没有出口 */
async function urlServer(body: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(body)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/pack.json`,
    close: () => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())),
  }
}

async function rejectCode(run: () => Promise<unknown>): Promise<{ code: string; detail: string }> {
  try {
    await run()
  } catch (err) {
    assert.ok(err instanceof MockError, `预期 MockError，实际 ${String(err)}`)
    return { code: err.code, detail: err.detail ?? '' }
  }
  assert.fail('预期抛错，实际正常返回')
}

class FakeSource {
  rules: ProxyMock.MockRule[] = []
  records: Map<string, ProxyMock.MockRecord[]> = new Map()

  async listRules() {
    return this.rules
  }

  async getRule(ruleId: string) {
    return this.rules.find(it => it._id === ruleId) ?? null
  }

  async countRecords(ruleId?: string) {
    if (ruleId != null) return (this.records.get(ruleId) ?? []).length
    return [...this.records.values()].reduce((sum, list) => sum + list.length, 0)
  }

  async iterateRecords(ruleId: string, visitor: (record: ProxyMock.MockRecord) => Promise<void>) {
    for (const record of this.records.get(ruleId) ?? []) await visitor(record)
  }

  async listRecordSummaries(ruleId: string) {
    return (this.records.get(ruleId) ?? []).map(it => ({
      _id: it.id, ruleId: it.ruleId, url: it.url, name: it.name, match: it.match,
      matchFingerprint: it.matchFingerprint, createdAt: it.createdAt, updatedAt: it.updatedAt,
    }))
  }
}

function fakeSource(defs: { id: string; name?: string; bodies?: number[] }[]): FakeSource {
  const source = new FakeSource()
  source.rules = defs.map(def => ({
    _id: def.id, name: def.name ?? def.id, desc: '', createdAt: 1, updatedAt: 1,
  }) as ProxyMock.MockRule)
  source.records = new Map(defs.map(def => [def.id, (def.bodies ?? []).map((size, index) => {
    const record = makeRecord({ ruleId: def.id, name: `${def.id}-${index}`, match: makeMatch({ url: `http://a/${def.id}/${index}` }) })
    return { ...record, response: { ...record.response, body: 'x'.repeat(size), bodyType: 'text' } }
  })]))
  return source
}

/** 装配层要的两个替身：记下被问过几次，「闸门在库之前」这句话才有地方可断言 */
function fakePackService() {
  const seen: { text?: string; read?: { pack: any }; options: unknown }[] = []
  const service = {
    isImporting: () => false,
    preview: async (text: string, options: unknown) => {
      seen.push({ text, options })
      return { marker: 'preview' }
    },
    import: async (text: string, options: unknown) => {
      seen.push({ text, options })
      return { marker: 'import' }
    },
    previewRead: async (read: { pack: any }, options: unknown) => {
      seen.push({ read, options })
      return { marker: 'preview' }
    },
    importRead: async (read: { pack: any }, options: unknown) => {
      seen.push({ read, options })
      return { marker: 'import' }
    },
  }
  return { seen, service }
}

/** 装配层只读 `serverConfig.mockShare` 与凭据，替身给到这两格就够，不必拖着 electron 与配置文件 */
function serviceFor(config: MockShareConfig | undefined, pack = fakePackService(),
  creds = credentials(WEBDAV_CREDENTIAL)) {
  const service = new MockShareService()
  Object.assign(service as any, {
    mockRepo: fakeSource([{ id: 'r1', name: '场景一', bodies: [10, 10] }]),
    commonService: { serverConfig: { mockShare: config } },
    mockPackService: pack.service,
    credentialStore: {
      require: (channel: string) => (channel === 's3' ? creds.s3Provider() : creds.provider()),
    },
  })
  return service
}

describe('归一化：配置文件里那一格不信任读到的值', () => {
  it('没有这一段、空对象、非对象，一律按关闭处理', () => {
    for (const raw of [undefined, null, {}, 'off', 42]) {
      assert.equal(normalizeMockShareConfig(raw).channel, 'off')
    }
  })

  it('认不出的通道回 off，而不是留着让下一次点击去撞', () => {
    // 反面样例原本用的是 `webdav`——S-B5 之后它是真档位，配不上「认不出」这三个字了，换 `sftp`
    assert.deepEqual(normalizeMockShareConfig({ channel: 'sftp', dir: '/x' }),
      { channel: 'off', enabled: false, kind: 'off', dir: '/x' })
  })

  it('选了 WebDAV 而凭据缺失：配置照样成立，回落成 off 才是撒谎', () => {
    // 技术设计 §8「配置有效 ≠ 通道可用」。归一化看不见密钥链，也不许去看见——查一次就要碰凭据文件，
    // 而把「没配过凭据」报成 `credential=missing` 是运行时的话，报成 `channel=off` 就变成另一件事了
    assert.deepEqual(normalizeMockShareConfig({ channel: 'webdav' }),
      { channel: 'webdav', enabled: true, kind: 'webdav' })
    // 配置面只有通道名（§7）：手工塞进 `baseUrl` 不留，免得两份地址各说一句话
    assert.deepEqual(normalizeMockShareConfig({ channel: 'webdav', baseUrl: 'https://a/dav', username: 'me' }),
      { channel: 'webdav', enabled: true, kind: 'webdav' })
    // 换档时另一档的旧值**留着**（`dir`→`url`→`dir` 不该逼用户重选目录），但它不参与那一档的判断：
    // 判据在工厂那一处，配置里有几格不相干的字面都不影响「这一档用哪一格」
    assert.deepEqual(normalizeMockShareConfig({ channel: 'webdav', dir: 'D:\\Share' }),
      { channel: 'webdav', enabled: true, kind: 'webdav', dir: 'D:\\Share' })
  })

  it('目录与地址去掉首尾空白；只剩空白的当作没填', () => {
    assert.deepEqual(normalizeMockShareConfig({ channel: 'dir', dir: '  D:\\Share  ' }),
      { channel: 'dir', enabled: true, kind: 'dir', dir: 'D:\\Share' })
    assert.deepEqual(normalizeMockShareConfig({ channel: 'dir', dir: '   ' }),
      { channel: 'dir', enabled: true, kind: 'dir' })
    assert.deepEqual(normalizeMockShareConfig({ channel: 'url', url: '  https://a/b.json ' }),
      { channel: 'off', enabled: false, kind: 'off', url: 'https://a/b.json' })
  })

  it('旧订阅档降为关闭：地址保留作导入预填，不再被当成备份通道', () => {
    const normalized = normalizeMockShareConfig({ channel: 'url', url: 'https://a/b.json' })
    assert.equal(normalized.channel, 'off')
    assert.equal(normalized.kind, 'off')
    assert.equal(normalized.enabled, false)
    assert.equal(normalized.url, 'https://a/b.json', '地址丢了，URL 导入就没有预填')
  })

  it('关掉备份不动位置：`kind` 留着，`channel` 镜像回 off 供旧版本读', () => {
    const normalized = normalizeMockShareConfig({ channel: 'dir', enabled: false, kind: 'dir', dir: 'D:\\Share' })
    assert.equal(normalized.enabled, false)
    assert.equal(normalized.kind, 'dir', '关掉备份不等于没选位置，恢复还要按这一档读清单')
    assert.equal(normalized.channel, 'off', '旧版本看到开着的 channel 会直接写远端')
  })

  it('归一化是幂等的：已经归一化过的值再读一遍说法不变', () => {
    const once = normalizeMockShareConfig({ channel: 'url', url: 'https://a/b.json' })
    assert.equal(once.channel, 'off')
    assert.deepEqual(normalizeMockShareConfig(once), once)
    const disabled = normalizeMockShareConfig({ channel: 'dir', enabled: false, kind: 'dir', dir: 'D:\\Share' })
    assert.deepEqual(normalizeMockShareConfig(disabled), disabled)
  })

  it('S3 的端点坐标留在配置面：去空白、前缀去掉首尾斜杠、path-style 原样保留', () => {
    assert.deepEqual(normalizeMockShareConfig({
      channel: 's3',
      endpoint: '  https://acc.r2.cloudflarestorage.com  ',
      region: ' auto ',
      bucket: ' mock-bucket ',
      prefix: '/backups/mock/',
      forcePathStyle: false,
    }), {
      channel: 's3',
      enabled: true,
      kind: 's3',
      endpoint: 'https://acc.r2.cloudflarestorage.com',
      region: 'auto',
      bucket: 'mock-bucket',
      prefix: 'backups/mock',
      forcePathStyle: false,
    })
    // 密钥不在配置面：手工塞进来也不留（与 WebDAV 的 `baseUrl`/`username` 同一条）
    assert.deepEqual(normalizeMockShareConfig({ channel: 's3', accessKeyId: 'AKIA', secretAccessKey: 's' }),
      { channel: 's3', enabled: true, kind: 's3' })
  })
})

describe('工厂：四档的缺参各说一句，没有一档借别人的说法（AC-C-23）', () => {
  it('关闭与「配置里没这一段」同格：一句 channel=off', async () => {
    for (const config of [undefined, configOf('off')]) {
      const creds = credentials(WEBDAV_CREDENTIAL)
      assert.deepEqual(await rejectCode(() => resolveShareChannel(config, runtimeFor(creds))),
        { code: 'remotePathMissing', detail: 'stage=list channel=off' })
      assert.deepEqual(creds.calls, [], '没开的时候连凭据都不该问')
    }
  })

  it('选了目录没填路径，与「没开」是两种交代', async () => {
    assert.deepEqual(await rejectCode(() => resolveShareChannel(configOf('dir'), runtimeFor(credentials()))),
      { code: 'remotePathMissing', detail: 'stage=list channel=dir no-dir' })
  })

  it('选了 WebDAV 而凭据缺失：报的是没配凭据，不是没开云共享（§8）', async () => {
    const creds = credentials()
    assert.deepEqual(await rejectCode(() => resolveShareChannel(configOf('webdav'), runtimeFor(creds))),
      { code: 'remoteForbidden', detail: 'stage=read credential=missing' })
    assert.deepEqual(creds.calls, ['webdav'], '只有 webdav 这一档问凭据，且只问一次')
  })

  it('选了 WebDAV 且凭据齐：这一档有自己的名字，四方法齐、一个请求都没发', async () => {
    // 整批的正题就落在这一格：技术设计 §2 那行说的坑是「第四档落进 `channel=off` 那句 detail」，
    // 今天它落进的是自己那一档。`channel` 这个字面随后原样进 `MockShareCheckResult`，
    // 界面那句「远端是什么」到这里才有唯一的来源，而不是装配层替它猜一个 `dir`
    const endpoint = await resolveShareChannel(configOf('webdav'), runtimeFor(credentials(WEBDAV_CREDENTIAL)))
    assert.equal(endpoint.channel, 'webdav')
    const directory = shareEndpointDirectory(endpoint) as any
    for (const method of ['exists', 'read', 'assertWritable', 'write']) {
      assert.equal(typeof directory[method], 'function')
    }
  })

  it('选了 S3 缺端点坐标：逐格报自己的缺参，凭据一次都不问', async () => {
    const cases = [
      [{}, 'stage=list channel=s3 no-endpoint'],
      [{ endpoint: 'https://a' }, 'stage=list channel=s3 no-region'],
      [{ endpoint: 'https://a', region: 'auto' }, 'stage=list channel=s3 no-bucket'],
    ] as const
    for (const [extra, detail] of cases) {
      const creds = credentials()
      assert.deepEqual(await rejectCode(() => resolveShareChannel(configOf('s3', extra), runtimeFor(creds))),
        { code: 'remotePathMissing', detail })
      assert.deepEqual(creds.calls, [], '缺坐标时不该去碰密钥链')
    }
  })

  it('选了 S3 而凭据缺失：报没配凭据，且只问 S3 那一格', async () => {
    const creds = credentials(WEBDAV_CREDENTIAL)
    assert.deepEqual(await rejectCode(() => resolveShareChannel(
      configOf('s3', { endpoint: 'https://a', region: 'auto', bucket: 'b' }), runtimeFor(creds))),
      { code: 'remoteForbidden', detail: 'stage=read credential=missing' })
    assert.deepEqual(creds.calls, ['s3'], 'WebDAV 那一格不该被顺手读一次')
  })

  it('S3 通道四方法齐，但不带能力缓存：PUT 原子，没有档位这回事', async () => {
    const endpoint = await resolveShareChannel(
      configOf('s3', { endpoint: 'https://a', region: 'auto', bucket: 'b' }),
      runtimeFor(credentials(WEBDAV_CREDENTIAL, S3_CREDENTIAL)))
    assert.equal(endpoint.channel, 's3')
    const directory = shareEndpointDirectory(endpoint) as any
    for (const method of ['exists', 'read', 'assertWritable', 'write']) {
      assert.equal(typeof directory[method], 'function')
    }
    assert.equal('capability' in endpoint, false)
  })

  it('关闭备份不碰位置：`channel` 镜像成 off 时仍按 `kind` 解析得出通道', async () => {
    // 关掉备份后 `channel` 镜像写的是 off，但恢复要按 `kind` 走；读 `channel` 的实现会在这里炸成 channel=off
    const disabled: MockShareConfig = normalizeMockShareConfig({
      channel: 'dir', enabled: false, kind: 'dir', dir: 'D:\\Share',
    })
    const endpoint = await resolveShareChannel(disabled, runtimeFor(credentials()))
    assert.equal(endpoint.channel, 'dir')
  })

  it('拿到通道不等于碰了目录：通道是惰性的', async () => {
    const base = await sentinelDir()
    const endpoint = await resolveShareChannel(configOf('dir', { dir: base }), runtimeFor(credentials()))
    assert.equal(typeof shareEndpointDirectory(endpoint).write, 'function')
    assert.deepEqual(await readdir(base), [])
  })

  it('非协议那三档一次都不问凭据：密钥链与 `credential*.enc` 都没被碰', async () => {
    const creds = credentials(WEBDAV_CREDENTIAL)
    const base = await sentinelDir()
    const seen: string[] = []
    for (const config of [undefined, configOf('off'), configOf('dir', { dir: base })]) {
      // 前两档本该抛，抛的是哪句由上面几格各自管；这一格只盯两件事：哪一档被认成哪一档、凭据问没问
      seen.push(await resolveShareChannel(config, runtimeFor(creds)).then(e => e.channel, () => 'rejected'))
    }
    assert.deepEqual(seen, ['rejected', 'rejected', 'dir'])
    assert.deepEqual(creds.calls, [], 'AC-C-11 那句「什么都不发生」在 Phase B 延伸到凭据面')
  })
})

describe('能力缓存：同一端点只有一份实例（§5.2 第一条硬规则的装配侧）', () => {
  const clientFor = (baseUrl: string) => createShareWebDavClient(
    { ...WEBDAV_CREDENTIAL, baseUrl }, { transport: async () => { throw new Error('缓存层不该发请求') } })

  it('少一个尾斜杠、多一组连续斜杠：同一个集合，复用同一份实例', () => {
    const cache = createShareCapabilityCache()
    const one = cache(WEBDAV_CREDENTIAL, clientFor('https://dav.example.com/dav/AppApiProxy'))
    const two = cache(WEBDAV_CREDENTIAL, clientFor('https://dav.example.com//dav/AppApiProxy/'))
    assert.equal(one, two, '两份实例各记一份「本次读过的档位」，自愈就只写得进其中一份')
  })

  it('换账号与换端点各一份：同一台 Nextcloud 的管理员与访客能力可以完全不同', () => {
    const cache = createShareCapabilityCache()
    const client = clientFor(WEBDAV_CREDENTIAL.baseUrl)
    assert.notEqual(cache({ ...WEBDAV_CREDENTIAL, username: 'other@example.com' }, client),
      cache(WEBDAV_CREDENTIAL, client))
    assert.notEqual(cache(WEBDAV_CREDENTIAL, clientFor('https://other.example.com/dav')),
      cache(WEBDAV_CREDENTIAL, client))
  })
})

describe('装配层：关闭时每个动作都停在闸门前面', () => {
  const actions = (service: InstanceType<typeof MockShareService>) => [
    ['check', () => service.check()],
    ['estimate', () => service.estimate()],
    ['backup', () => service.backup()],
    ['overview', () => service.overview()],
    ['preview', () => service.preview(['k'], { mode: 'new' })],
    ['import', () => service.import(['k'], { mode: 'new', conflict: 'skip' })],
  ]

  it('六个动作一起验：全部回 channel=off，替身一次都没被问过', async () => {
    const base = await sentinelDir()
    const pack = fakePackService()
    const service = serviceFor(configOf('off'), pack)
    for (const [, run] of actions(service)) {
      assert.deepEqual(await rejectCode(run), { code: 'remotePathMissing', detail: 'stage=list channel=off' })
    }
    assert.deepEqual(pack.seen, [])
    assert.deepEqual(await readdir(base), [])
  })

  it('选了目录没填路径：同样六个动作，报的是没填', async () => {
    const service = serviceFor(configOf('dir'))
    for (const [, run] of actions(service)) {
      assert.equal((await rejectCode(run)).detail, 'stage=list channel=dir no-dir')
    }
  })

  it('位置选定即生效：六个动作都走通，`enabled` 不再拦任何一件', async () => {
    // 备份开关撤掉后 `enabled` 只剩回滚时的 `channel` 镜像一个身份（见 shared/mock.share 的字段注释）。
    // 这一格钉的是它的反面：即便配置里留着关着的旧值（老版本或手工改的），主进程也不许再拿它拦写。
    const base = await sentinelDir()
    const source = fakeSource([{ id: 'r1', name: '场景一', bodies: [10] }])
    await backupMockScenesToShare(source as any, createDirectoryShareChannel(base), { now: 1_700_000_000_000 })
    const staleOff = normalizeMockShareConfig({ channel: 'off', enabled: false, kind: 'dir', dir: base })
    const pack = fakePackService()
    const service = serviceFor(staleOff, pack, credentials())
    assert.equal((await service.check()).channel, 'dir')
    const overview = await service.overview()
    assert.equal(overview.scenes.length, 1)
    const key = overview.scenes[0].key
    await service.preview([key], { mode: 'new' })
    await service.import([key], { mode: 'merge', targetRuleId: 'r1' })
    assert.equal(pack.seen.length, 2)
    assert.ok((await service.estimate()).scenes >= 1)
    assert.ok((await service.backup()).scenes >= 1)
  })

  it('选了 WebDAV 而没配凭据：六个动作没有一个被说成「没开云共享」', async () => {
    // 这一格是 RK-B2 的自动化证明：装配层收口之前，`webdav` 会在某一处落进 `channel=off` 的 detail，
    // 用户听到「你没开」而实情是「开了但没配凭据」，排查方向整个被带偏
    const base = await sentinelDir()
    const creds = credentials()
    const pack = fakePackService()
    const service = serviceFor(configOf('webdav'), pack, creds)
    for (const [name, run] of actions(service)) {
      const { code, detail } = await rejectCode(run)
      assert.equal(code, 'remoteForbidden', name)
      assert.ok(detail.includes('credential=missing'), `${name}：报的是凭据，不是通道`)
    }
    // 六个动作各问一次：口令不在装配层里缓存，那是凭据存储那一层的裁决（可用时一律读盘，不在内存留明文）
    assert.equal(creds.calls.length, 6)
    assert.deepEqual(pack.seen, [])
    assert.deepEqual(await readdir(base), [])
  })
})

describe('装配层给出的成本尺：只有 WebDAV 那一档有请求墙（S-B6 / 技术设计 §10）', () => {
  /**
   * 能力缓存的替身。只答 `current()`，`probe()` 一被调用就把用例弄红：§5.2 第一条硬规则说不为这一刻现探，
   * 而估算正是「这一刻」——一次点按若自己先付掉 7～10 个探测请求，它报出来的预算当场就不准了。
   */
  function capabilityStub(reading: { level: string; probedAt: number | null }) {
    const calls: string[] = []
    const capability = {
      key: 'stub',
      current: async () => ({ source: reading.probedAt == null ? 'default' : 'cache', methods: [], ...reading }),
      probe: async () => {
        calls.push('probe')
        throw new Error('预算读数不许现探')
      },
      reconcile: async () => null,
    }
    return { calls, capability }
  }

  function runtimeWith(capability: unknown) {
    return {
      credential: () => Promise.resolve(WEBDAV_CREDENTIAL),
      s3Credential: () => Promise.resolve(S3_CREDENTIAL),
      capabilityOf: () => capability,
    }
  }

  it('目录档给 null，而不是 1：请求配额这把尺只属于协议层', async () => {
    // 返回 1 的话，界面那句「预计 N 个请求」会在本机目录上显示一个凭空造的数，
    // 而 `budget` 的 null 才是「这里没有那面墙」的说法（§10 结论 ①）
    const base = await sentinelDir()
    const dir = await resolveShareChannel(configOf('dir', { dir: base }), runtimeFor(credentials()))
    assert.equal(await shareEndpointWriteCost(dir), null)
  })

  it('选了 WebDAV 而没探过：按默认档 L3 报单价，时刻留 null，一个探测请求都不付', async () => {
    const stub = capabilityStub({ level: 'L3', probedAt: null })
    const endpoint = await resolveShareChannel(configOf('webdav'), runtimeWith(stub.capability))
    assert.deepEqual(await shareEndpointWriteCost(endpoint),
      { channel: 'webdav', perFile: 1, probe: 2, collection: 1, level: 'L3', probedAt: null })
    assert.deepEqual(stub.calls, [])
  })

  it('缓存说 L1：乘数换成 2，探测时刻原样带出（S-B7 那行要显示这条读数多旧）', async () => {
    const stub = capabilityStub({ level: 'L1', probedAt: 1_700_000_000_000 })
    const endpoint = await resolveShareChannel(configOf('webdav'), runtimeWith(stub.capability))
    assert.deepEqual(await shareEndpointWriteCost(endpoint),
      { channel: 'webdav', perFile: 2, probe: 2, collection: 1, level: 'L1', probedAt: 1_700_000_000_000 })
    assert.deepEqual(stub.calls, [])
  })

  it('S3 的请求单价恒为 1、探针 2、集合 0：没有档位可探，读数一次都不问缓存', async () => {
    const endpoint = await resolveShareChannel(
      configOf('s3', { endpoint: 'https://a', region: 'auto', bucket: 'b' }),
      runtimeFor(credentials(WEBDAV_CREDENTIAL, S3_CREDENTIAL)))
    assert.deepEqual(await shareEndpointWriteCost(endpoint),
      { channel: 's3', perFile: 1, probe: 2, collection: 0 })
  })

  it('成本尺与通道共用同一份缓存实例：两份实例会各按各的档位说话', async () => {
    const stub = capabilityStub({ level: 'L2', probedAt: 1_700_000_000_000 })
    const endpoint = await resolveShareChannel(configOf('webdav'), runtimeWith(stub.capability))
    assert.equal((endpoint as any).capability, stub.capability,
      '装配层造第二份的话，写入按一份的档位行事、预算按另一份报价')
  })
})

describe('装配层：通道接上之后只做转交', () => {
  it('check 报的是清单上的读数', async () => {
    const base = await sentinelDir()
    const source = fakeSource([{ id: 'r1', name: '场景一', bodies: [10, 20] }])
    await backupMockScenesToShare(source as any, createDirectoryShareChannel(base), { now: 1_700_000_000_000 })
    const service = serviceFor(configOf('dir', { dir: base }))
    const result = await service.check()
    assert.equal(result.channel, 'dir')
    assert.equal(result.scenes, 1)
    assert.equal(result.records, 2)
    assert.equal(result.createdAt, 1_700_000_000_000)
    assert.equal(typeof result.device, 'string')
  })

  it('estimate 把成本尺一并交给估算：目录档这一格是 null，界面那句「预计请求数」因此不显示', async () => {
    const base = await sentinelDir()
    const estimate = await serviceFor(configOf('dir', { dir: base })).estimate()
    assert.equal(estimate.scenes, 1)
    assert.equal(estimate.budget, null)
  })

  it('预览与导入把合并出来的包对象交给 R4，渲染层一次都不经手', async () => {
    const base = await sentinelDir()
    const source = fakeSource([{ id: 'r1', name: '场景一', bodies: [10] }, { id: 'r2', name: '场景二', bodies: [20] }])
    await backupMockScenesToShare(source as any, createDirectoryShareChannel(base), { now: 1_700_000_000_000 })
    const overview = await serviceFor(configOf('dir', { dir: base })).overview()
    const keys = overview.scenes.map(scene => scene.key)
    const pack = fakePackService()
    const service = serviceFor(configOf('dir', { dir: base }), pack)
    assert.deepEqual(await service.preview(keys, { mode: 'new' }), { marker: 'preview' })
    assert.deepEqual(await service.import(keys, { mode: 'merge', targetRuleId: 'r1' }), { marker: 'import' })
    assert.equal(pack.seen.length, 2)
    assert.deepEqual(pack.seen[0].options, { mode: 'new' })
    assert.deepEqual(pack.seen[1].options, { mode: 'merge', targetRuleId: 'r1' })
    // 两个场景合起来是一个包：`rules` 两条，正文只在主进程手里过一遍（以对象交接，不再序列化）
    const merged = pack.seen[0].read?.pack
    assert.equal(merged.rules.length, 2)
    assert.equal(merged.rules.reduce((sum: number, rule: any) => sum + rule.records.length, 0), 2)
  })

  it('取消与进度只是转交，不在这一层造第二个状态', () => {
    const service = serviceFor(configOf('off'))
    assert.equal(service.cancel(), false)
    assert.equal(service.progress(), null)
  })
})

describe('从 URL 导入：只认地址，不认通道', () => {
  it('总开关关着也能预览与导入，且一次都不读凭据', async () => {
    const packText = JSON.stringify({ format: 'appapi-mock-pack', version: 1, rules: [] })
    const server = await urlServer(JSON.stringify({ code: 0, data: { content: packText } }))
    try {
      const pack = fakePackService()
      const creds = credentials()
      // 配置是 `off`：如果实现偷偷走 `resolveShareChannel`，这里会先撞 `channel=off` 或去读凭据
      const service = serviceFor(configOf('off'), pack, creds)
      assert.deepEqual(await service.previewUrl(server.url, { mode: 'new' }), { marker: 'preview' })
      assert.deepEqual(await service.importUrl(server.url, { mode: 'merge', targetRuleId: 'r1' }),
        { marker: 'import' })
      assert.deepEqual(creds.calls, [])
      assert.equal(pack.seen.length, 2)
      // 包装体解开后的正文原样交给 M03 的预览/导入，不在这一层再解析一次
      assert.equal(pack.seen[0].text, packText)
      assert.deepEqual(pack.seen[0].options, { mode: 'new' })
      assert.deepEqual(pack.seen[1].options, { mode: 'merge', targetRuleId: 'r1' })
    } finally {
      await server.close()
    }
  })
})
