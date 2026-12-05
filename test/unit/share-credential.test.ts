import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'path'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { MockError } from '@shared/mock.errors'
import { MOCK_SHARE_CREDENTIAL_FILE, MOCK_SHARE_S3_CREDENTIAL_FILE } from '@shared/mock.share.credential'

// 凭据这一层只有两处碰到 Electron：`constants.ts` 的 app.getPath 与 `safeStorage`。
// 两个都替掉——替身不是为了省事，是因为**加密可用性是一个必须能按需翻转的分支**（AC-C-16），
// 真密钥链在一台机器上给不出「不可用」这一格。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>""};export const safeStorage={isAsyncEncryptionAvailable:async()=>false,encryptStringAsync:async()=>"",decryptStringAsync:async()=>({shouldReEncrypt:false,result:""})}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockShareCredentialStore } = await import('@main/service/mock.share.credential')
const { maskShareAccessKey, maskShareUsername, parseShareCredential } = await import('@shared/mock.share.credential')
// detail 的拼装尺住在读侧那一层：凭据这一族要走同一条截断规则，才不至于自造一套「界面读不出的长串」
const { shareErrorDetailOf } = await import('@shared/mock.share')

const SECRET = 's3cret-不-该-出现在任何读数里'
const BASE = 'https://dav.example.com/dav/AppApiProxy'

/**
 * 「密钥链」的假件：正向可逆所以落盘/读盘能自洽，三个开关分别造出三格等价类。
 * `boundTo` 模拟 Windows DPAPI 绑定当前用户——同一份字节换个身份就解不开。
 */
function fakeCrypto(initial: { available?: boolean; boundTo?: string } = {}) {
  const box = {
    available: initial.available ?? true,
    boundTo: initial.boundTo ?? 'this-user',
    encrypted: [] as string[],
    /** 最近一次交给「加密」的明文——用来证明落盘的确实是需要保护的那三件，而不是别的 */
    get lastPlain(): string { return box.encrypted[box.encrypted.length - 1] ?? '' },
  }
  return {
    box,
    crypto: {
      available: async () => box.available,
      encrypt: async (plain: string) => {
        box.encrypted.push(plain)
        return Buffer.from(`${box.boundTo}|${plain}`, 'utf8')
      },
      decrypt: async (blob: Buffer) => {
        const text = blob.toString('utf8')
        const split = text.indexOf('|')
        if (split < 0 || text.slice(0, split) !== box.boundTo) throw new Error('DPAPI: 该数据不能解密')
        return text.slice(split + 1)
      },
    },
  }
}

const dirs: string[] = []
async function freshDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'share-credential-'))
  dirs.push(dir)
  return dir
}

after(async () => {
  for (const dir of dirs) {
    const { rm } = await import('node:fs/promises')
    await rm(dir, { recursive: true, force: true })
  }
})

async function filesOf(dir: string): Promise<string[]> {
  return (await readdir(dir)).sort()
}

/** 只用来做「凭据不落进配置面」那条断言的假 `local.config.json` */
async function seedConfig(dir: string): Promise<string> {
  const config = path.join(dir, 'local.config.json')
  await writeFile(config, JSON.stringify({ port: 8888, mockShare: { channel: 'off', directory: '', url: '' } }), 'utf8')
  return config
}

describe('读方向的形状：类型里没有放口令的位置', () => {
  it('state 只有四个键，序列化之后找不到口令字面量', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    const state = await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    assert.deepEqual(Object.keys(state).sort(),
      ['baseUrl', 'channel', 'encryptionAvailable', 'hasCredential', 'usernameMasked'])
    assert.ok(!JSON.stringify(state).includes(SECRET), JSON.stringify(state))
    assert.equal(state.channel === 'webdav' ? state.usernameMasked : null, 'l***@example.com')
  })

  it('保存之后落盘的字节里没有口令明文，配置面那个文件也一个字没动（AC-C-15）', async () => {
    const dir = await freshDir()
    const config = await seedConfig(dir)
    const before = await readFile(config, 'utf8')
    const { crypto, box } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    // 假件只是「可逆」，所以落盘字节里能看到原文：这一条断的是**密文文件里除三件之外没别的东西**，
    // 真正的「是不是密文」由 `safeStorage` 本身保证，不在这层的断言能力内（见 §7 那条注入理由）。
    const enc = await readFile(path.join(dir, MOCK_SHARE_CREDENTIAL_FILE), 'utf8')
    assert.ok(enc.includes('baseUrl'), enc)
    assert.equal(await readFile(config, 'utf8'), before)
    assert.ok(box.encrypted.length === 1, `加密应当只被调用一次，实到 ${box.encrypted.length}`)
    assert.deepEqual(Object.keys(JSON.parse(box.lastPlain)).sort(), ['baseUrl', 'secret', 'username'],
      '交给密钥链的就是那三件，不多一件')
    assert.ok(!enc.includes('port'), '凭据文件里不该混进配置面的字段')
  })

  it('脱敏对非邮箱形态仍然只留首字符', () => {
    assert.equal(maskShareUsername('admin'), 'a***')
    assert.equal(maskShareUsername('a@b@c.example.com'), 'a***@c.example.com')
  })
})

describe('写方向：空口令 = 保持原值', () => {
  it('改地址不重输口令，旧口令照样能用', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    const state = await store.set({ channel: 'webdav', baseUrl: `${BASE}/v2`, username: 'liu@example.com', secret: '' }, { crypto, dir })
    assert.equal(state.channel === 'webdav' ? state.baseUrl : null, `${BASE}/v2`)
    assert.equal((await store.require('webdav', { crypto, dir })).secret, SECRET)
  })

  it('没有原值时空口令是失败，而不是产出一个空口令凭据', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    const err = await store.set({ baseUrl: BASE, username: 'liu@example.com', secret: '' }, { crypto, dir })
      .then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError)
    assert.equal(err.code, 'remoteForbidden')
    assert.ok(String(err.detail).includes('credential=empty-secret'), err.detail)
    assert.deepEqual(await filesOf(dir), [], '失败路径不许留下任何文件')
  })

  it('地址与账号是必填：缺哪个就在 detail 里点出哪个', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    for (const [field, input] of [
      ['baseUrl', { channel: 'webdav', username: 'liu@example.com', secret: SECRET }],
      ['username', { channel: 'webdav', baseUrl: BASE, secret: SECRET }],
    ] as const) {
      const err = await store.set(input, { crypto, dir }).then(() => null, (e: unknown) => e)
      assert.ok(err instanceof MockError, field)
      assert.equal(err.code, 'remotePathMissing')
      assert.ok(String(err.detail).includes(`field=${field}`), err.detail)
    }
  })

  it('.part 不残留（与 writeOnce 同一承诺）', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    assert.deepEqual(await filesOf(dir), [MOCK_SHARE_CREDENTIAL_FILE])
  })
})

describe('密钥链不可用那一档（AC-C-16）', () => {
  it('不写文件、内存可用、读数带出不可用', async () => {
    const dir = await freshDir()
    const { crypto, box } = fakeCrypto({ available: false })
    const store = new MockShareCredentialStore()
    const state = await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    assert.equal(state.hasCredential, true)
    assert.equal(state.encryptionAvailable, false)
    assert.deepEqual(await filesOf(dir), [], '明文一个字节都不许落盘')
    assert.equal((await store.require('webdav', { crypto, dir })).secret, SECRET, '同一会话内应当可用')
    assert.equal(box.available, false)
  })

  it('换一个新实例（进程重启）就没了：内存态不是持久化', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto({ available: false })
    const first = new MockShareCredentialStore()
    await first.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    const second = new MockShareCredentialStore()
    const state = await second.state('webdav', { crypto, dir })
    assert.equal(state.hasCredential, false)
    const err = await second.require('webdav', { crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remoteForbidden')
  })

  it('不提供明文开关：没有「我知道风险」这条路', async () => {
    const store = new MockShareCredentialStore() as unknown as Record<string, unknown>
    for (const forbidden of ['allowPlaintext', 'insecure', 'forceSave', 'noEncrypt']) {
      assert.ok(!(forbidden in store), `出现了「${forbidden}」这种开关就是拆裁决`)
    }
  })
})

describe('盘上有文件却拿不出凭据：几种失败各有 detail', () => {
  it('压根没有文件 → credential=missing', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    assert.equal((await store.state('webdav', { crypto, dir })).hasCredential, false)
    const err = await store.require('webdav', { crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remoteForbidden')
    assert.ok(String(err.detail).includes('credential=missing'), err.detail)
  })

  it('换机/换用户解不开 → 读数退成未配置，用时才报 undecryptable', async () => {
    const dir = await freshDir()
    const writer = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto: writer.crypto, dir })
    // 同一份字节，换个身份来解：这就是 DPAPI 把 `.enc` 拷到别的机器上的真实形状
    const reader = fakeCrypto({ boundTo: 'other-user' })
    const state = await store.state('webdav', { crypto: reader.crypto, dir })
    assert.equal(state.hasCredential, false, '解不开在云共享弹窗上就该读成「未配置凭据」，出路是重输而不是去找文件')
    const err = await store.require('webdav', { crypto: reader.crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remoteForbidden')
    assert.ok(String(err.detail).includes('undecryptable'), err.detail)
  })

  it('密钥链没解锁而文件在：云共享弹窗读成「未配置」，但 require 仍说清是哪一格', async () => {
    // 这两格在界面上的出路是同一个（重输），所以 state 不抛；分开报的责任全在 require 那侧，
    // 少了这一条断言，将来谁把 unavailable 也从 require 里抹掉就查不出来。
    const dir = await freshDir()
    const writer = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto: writer.crypto, dir })
    const locked = fakeCrypto()
    locked.box.available = false
    const state = await store.state('webdav', { crypto: locked.crypto, dir })
    assert.equal(state.hasCredential, false)
    assert.equal(state.encryptionAvailable, false)
    const err = await store.require('webdav', { crypto: locked.crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remoteForbidden')
    assert.ok(String(err.detail).includes('credential=unavailable'), err.detail)
    assert.deepEqual(await filesOf(dir), [MOCK_SHARE_CREDENTIAL_FILE], '钥匙环只是暂时没解锁，删掉就是删了用户唯一的凭据')
  })

  it('解得开但不是那三件 → remoteCorrupted，不伪装成「没配过」', async () => {
    const dir = await freshDir()
    await writeFile(path.join(dir, MOCK_SHARE_CREDENTIAL_FILE), Buffer.from('this-user|{"baseUrl":"https://x"}', 'utf8'))
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    const err = await store.state('webdav', { crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError, String(err))
    assert.equal(err.code, 'remoteCorrupted')
    assert.ok(String(err.detail).includes('credential=fields'), err.detail)
  })

  it('证据串要经得起 32 字那把尺：token 写全、不追加长消息', () => {
    // `shareErrorDetailOf` 把证据交给 `describeValue`，超过 32 字就截尾。
    // 「credential=encryption-unavailable」那种 33 字的写法会被截成 `…unavailabl…`，
    // 界面与用例按 detail 分支的断言当场失效，所以这里把整套 token 钉死。
    for (const token of ['credential=missing', 'credential=unavailable', 'credential=undecryptable', 'credential=fields', 'credential=empty-secret']) {
      assert.equal(shareErrorDetailOf('read', token), `stage=read ${token}`, token)
    }
    assert.ok(shareErrorDetailOf('read', 'credential=encryption-unavailable').endsWith('…'), '超长写法确实被截，别再这么写')
  })

  it('解出来根本不是 JSON → remoteCorrupted（parseShareCredential 那一层）', () => {
    const err = (() => {
      try {
        parseShareCredential('不是 JSON')
        return null
      } catch (e) {
        return e as MockError
      }
    })()
    assert.ok(err instanceof MockError)
    assert.equal(err.code, 'remoteCorrupted')
    assert.ok(!String(err.detail).includes('不是 JSON'), `detail 不许回显文件内容：${err.detail}`)
  })
})

describe('S3 凭据：与 WebDAV 各占一格', () => {
  const ACCESS_KEY = 'AKIAEXAMPLE0001'
  const SECRET_KEY = 's3-secret-不-该-回显'

  it('落盘到 credential.s3.enc，读方向只回脱敏的 Access Key', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    const state = await store.set({ channel: 's3', accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY }, { crypto, dir })
    assert.equal(state.channel, 's3')
    assert.equal(state.channel === 's3' ? state.accessKeyIdMasked : null, 'AKIA***01')
    assert.ok(!JSON.stringify(state).includes(SECRET_KEY), JSON.stringify(state))
    assert.deepEqual(await filesOf(dir), [MOCK_SHARE_S3_CREDENTIAL_FILE])
    const credential = await store.require('s3', { crypto, dir })
    assert.equal(credential.channel, 's3')
    assert.equal(credential.secretAccessKey, SECRET_KEY)
  })

  it('Secret 留空 = 保持原值；Access Key 换掉时秘密跟着留用', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 's3', accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY }, { crypto, dir })
    await store.set({ channel: 's3', accessKeyId: 'AKIANEW00000002', secretAccessKey: '' }, { crypto, dir })
    const credential = await store.require('s3', { crypto, dir })
    assert.equal(credential.accessKeyId, 'AKIANEW00000002')
    assert.equal(credential.secretAccessKey, SECRET_KEY)
  })

  it('Access Key 留空 = 保持原值；只改坐标不必重填', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 's3', accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY }, { crypto, dir })
    await store.set({ channel: 's3', accessKeyId: '', secretAccessKey: '' }, { crypto, dir })
    const credential = await store.require('s3', { crypto, dir })
    assert.equal(credential.accessKeyId, ACCESS_KEY)
    assert.equal(credential.secretAccessKey, SECRET_KEY)
  })

  it('两档文件互不牵连：清掉 S3 之后 WebDAV 仍可用', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    await store.set({ channel: 's3', accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY }, { crypto, dir })
    assert.deepEqual(await filesOf(dir), [MOCK_SHARE_CREDENTIAL_FILE, MOCK_SHARE_S3_CREDENTIAL_FILE].sort())
    await store.clear('s3', { crypto, dir })
    assert.deepEqual(await filesOf(dir), [MOCK_SHARE_CREDENTIAL_FILE])
    assert.equal((await store.require('webdav', { crypto, dir })).secret, SECRET)
    const err = await store.require('s3', { crypto, dir }).then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remoteForbidden')
  })

  it('Access Key 是必填；拿 WebDAV 正文去解 S3 报 fields', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    const err = await store.set({ channel: 's3', accessKeyId: '', secretAccessKey: SECRET_KEY }, { crypto, dir })
      .then(() => null, (e: unknown) => e)
    assert.ok(err instanceof MockError && err.code === 'remotePathMissing')
    assert.ok(String(err.detail).includes('field=accessKeyId'), err.detail)
    assert.throws(() => parseShareCredential('{"baseUrl":"https://x","username":"u","secret":"s"}', 's3'),
      (e: unknown) => e instanceof MockError && String(e.detail).includes('credential=fields'))
  })

  it('脱敏口径：短串整个抹掉，长串留头四位与末两位', () => {
    assert.equal(maskShareAccessKey('AKIAEXAMPLE0001'), 'AKIA***01')
    assert.equal(maskShareAccessKey('short'), '***')
  })
})

describe('清除是显式动作', () => {
  it('清掉文件与内存，读数变未配置；再清一次不报错', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    const state = await store.clear('webdav', { crypto, dir })
    assert.equal(state.hasCredential, false)
    assert.equal(state.channel === 'webdav' ? state.baseUrl : undefined, null)
    assert.deepEqual(await filesOf(dir), [])
    assert.equal((await store.clear('webdav', { crypto, dir })).hasCredential, false)
  })

  it('切走通道不自动删：只有 clear 会删（这一条守的是「用户换回来还得能用」）', async () => {
    const dir = await freshDir()
    const { crypto } = fakeCrypto()
    const store = new MockShareCredentialStore()
    await store.set({ channel: 'webdav', baseUrl: BASE, username: 'liu@example.com', secret: SECRET }, { crypto, dir })
    // 装配层（S-B5）改的是 `serverConfig.mockShare.channel`，凭据这条通路完全不经它：
    // 这里能断的是「除了 clear，没有任何入口会删这个文件」。
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store)).sort()
    assert.deepEqual(methods, ['clear', 'constructor', 'credentialFromInput', 'cryptoOf', 'keepPreviousSecret',
      'load', 'require', 'saveCredential', 'set', 'state', 'writeEncrypted'])
    assert.ok(!methods.some((m) => /disable|close|channel|reset/i.test(m)), `冒出来一个隐式删除口：${methods}`)
  })
})
