import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import path from 'path'
import { safeStorage } from 'electron'
import { injectable } from 'inversify'
import 'reflect-metadata'
import { MockError } from '@shared/mock.errors'
import type {
  MockShareCredential, MockShareCredentialInput, MockShareCredentialState,
  MockShareS3Credential, MockShareWebDavCredential,
} from '@shared/mock.share.credential'
import {
  MOCK_SHARE_CREDENTIAL_DIR,
  parseShareCredential, shareCredentialFileOf, shareCredentialJsonOf, shareCredentialStateOf,
} from '@shared/mock.share.credential'
import { shareErrorDetailOf } from '@shared/mock.share'
import { USER_DATA_DIR } from '../constants'

/**
 * 凭据存储（PRD v1.3 Phase B / S-B1，技术设计 §7；S3 档同构）。
 *
 * 与配置文件分开的全部理由写在 `@shared/mock.share.credential` 顶部；这个类管的是另一半：
 * **口令在什么条件下可以离开内存**。答案是「只有系统密钥链说它能把这份字节绑回本机当前用户时」。
 * 没有「我知道风险，就是要明文存」这条开关——`local.config.json` 会被当配置备份拷走这条理由
 * 对 `credential.enc` 同样成立，加一个开关等于把裁决拆掉。加密不可用时凭据只活在本次会话的内存里，
 * 界面那句常驻说明读的是这里给出的 `encryptionAvailable`。
 *
 * 两档凭据各占一个文件（`credential.enc` / `credential.s3.enc`），内存里也各占一格：
 * 换档不自动删另一档，用户换回来还得能用；一份文件坏了也不该把另一档拖下水。
 */

/** 可注入的加密面：单测换假件就能在不碰 Electron 的前提下走完「解不开」那一族分支 */
export interface MockShareSecretCrypto {
  available(): Promise<boolean>
  encrypt(plain: string): Promise<Buffer>
  decrypt(blob: Buffer): Promise<string>
}

const systemCrypto: MockShareSecretCrypto = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptStringAsync(plain),
  decrypt: async (blob) => (await safeStorage.decryptStringAsync(blob)).result,
}

export interface MockShareCredentialRuntime {
  crypto?: MockShareSecretCrypto
  dir?: string
}

/** 凭据文件落点：运行期 `userData/mock_share/<按通道>`，用例传 `dir` 指到系统临时目录。 */
export function shareCredentialPathOf(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime = {}): string {
  const dir = runtime.dir ?? path.join(USER_DATA_DIR, MOCK_SHARE_CREDENTIAL_DIR)
  return path.join(dir, shareCredentialFileOf(channel))
}

/**
 * 云共享弹窗读成「未配置凭据」的那两格：换了机器/用户（`undecryptable`）与密钥链此刻不可用（`unavailable`）。
 * 共同点是「这份字节现在用不了，出路是重输」，所以不设单独的错误态；`require` 那侧照旧分开报，
 * 免得排查时只剩一句「没配过」。
 */
const DEGRADE_TO_UNCONFIGURED = ['credential=undecryptable', 'credential=unavailable']

@injectable()
export class MockShareCredentialStore {

  /**
   * 只在加密不可用时写。可用时一律读盘——进程里长期留一份明文，
   * 「口令只以密钥链加密形态存在」这句承诺就只剩半句了。
   * 按通道分格：WebDAV 与 S3 可以是两个完全不同的账号，共用一格会互相覆盖。
   */
  private memory = new Map<'webdav' | 's3', MockShareCredential>()

  private cryptoOf(runtime: MockShareCredentialRuntime): MockShareSecretCrypto {
    return runtime.crypto ?? systemCrypto
  }

  /** 磁盘上的凭据。文件不存在给 null；解不开抛 `remoteForbidden`（换机语义），形状不对由 parse 抛 `remoteCorrupted`。 */
  private async load(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime): Promise<MockShareCredential | null> {
    const target = shareCredentialPathOf(channel, runtime)
    const crypto = this.cryptoOf(runtime)
    let blob: Buffer
    try {
      blob = await readFile(target)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new MockError('remoteForbidden', shareErrorDetailOf('read', `credential errno=${(err as Error).message}`))
    }
    // 密钥链此刻不可用而文件在：不能假装解得开，也不能顺手删——钥匙环只是暂时没解锁时，
    // 删掉就是把用户唯一的凭据删了。报「读不出来」，把处置权留给人。
    if (!(await crypto.available())) {
      throw new MockError('remoteForbidden', shareErrorDetailOf('read', 'credential=unavailable'))
    }
    let plain: string
    try {
      plain = await crypto.decrypt(blob)
    } catch {
      // 不带原始消息：证据串只留前 32 字（`describeValue` 的尺），DPAPI 那句长消息注定被截，
      // 而「解不开 = 这份字节不是给当前用户加密的」这个结论本身就在 token 里。
      throw new MockError('remoteForbidden', shareErrorDetailOf('read', 'credential=undecryptable'))
    }
    return parseShareCredential(plain, channel)
  }

  /** 读方向唯一出口（§7 那张表的第三行）：形状里没有位置放口令，脱敏也只在这一个函数里做。 */
  async state(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime = {}): Promise<MockShareCredentialState> {
    const encryptionAvailable = await this.cryptoOf(runtime).available()
    const remembered = this.memory.get(channel)
    if (remembered != null) return shareCredentialStateOf(channel, { ...remembered } as MockShareCredential, encryptionAvailable)
    let credential: MockShareCredential | null
    try {
      credential = await this.load(channel, runtime)
    } catch (err) {
      // 「解不开」与「密钥链此刻不可用」在云共享弹窗上的正确读数都是「未配置凭据 + 引导重输」，这是出路而不是故障；
      // 真正的故障（读盘失败、形状不对）继续抛，界面按错误码显示双语说明。
      // 盘上有文件这件事不在界面上单独说：`encryptionAvailable` 那一档已经把「本机存不住」讲清楚了，
      // 而 `require` 那侧仍会报出 `credential=undecryptable` / `credential=unavailable`，诊断信息没丢。
      if (err instanceof MockError && DEGRADE_TO_UNCONFIGURED.some((token) => err.detail?.includes(token))) {
        return shareCredentialStateOf(channel, null, encryptionAvailable)
      }
      throw err
    }
    return shareCredentialStateOf(channel, credential, encryptionAvailable)
  }

  /** 通道装配用的完整凭据：缺失与「只在内存里但没有」都用 `remoteForbidden`，detail 区分（§8 那条）。 */
  async require(channel: 'webdav', runtime?: MockShareCredentialRuntime): Promise<MockShareWebDavCredential>
  async require(channel: 's3', runtime?: MockShareCredentialRuntime): Promise<MockShareS3Credential>
  async require(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime = {}): Promise<MockShareCredential> {
    const remembered = this.memory.get(channel)
    if (remembered != null) return { ...remembered } as MockShareCredential
    const credential = await this.load(channel, runtime)
    if (credential != null) return credential
    throw new MockError('remoteForbidden', shareErrorDetailOf('read', 'credential=missing'))
  }

  async set(input: MockShareCredentialInput, runtime: MockShareCredentialRuntime = {}): Promise<MockShareCredentialState> {
    const credential = await this.credentialFromInput(input, runtime)
    return this.saveCredential(credential, runtime)
  }

  /**
   * 两档的「必填 + 空值 = 保持原值」逻辑只有字段名不同，收在一处：
   * WebDAV 的地址/账号与 S3 的坐标是定位量，缺了就报 `remotePathMissing` 并点出哪一格；
   * S3 的 Access Key ID 与秘密同理——已存过时留空表示保持原值，只改坐标不必重打；
   * 秘密（口令/私钥）留空也保持原值，而原值读不出来时必须报错而不是覆盖——
   * 静默覆盖会产出一个「定位对、秘密空」的凭据，那是比失败更难排查的一种，每次都以 401/403 的形态发生在远端。
   */
  private async credentialFromInput(input: MockShareCredentialInput,
    runtime: MockShareCredentialRuntime): Promise<MockShareCredential> {
    if (input.channel === 's3') {
      const typedAccessKeyId = String(input.accessKeyId ?? '').trim()
      const typedSecret = String(input.secretAccessKey ?? '')
      let previous: MockShareS3Credential | null = null
      if (typedAccessKeyId === '' || typedSecret === '') {
        try {
          previous = await this.keepPreviousSecret('s3', runtime)
        } catch (err) {
          if (typedAccessKeyId === '') {
            throw new MockError('remotePathMissing', shareErrorDetailOf('write', 'credential field=accessKeyId'))
          }
          throw err
        }
      }
      return {
        channel: 's3',
        accessKeyId: typedAccessKeyId === '' ? previous!.accessKeyId : typedAccessKeyId,
        secretAccessKey: typedSecret === '' ? previous!.secretAccessKey : typedSecret,
      }
    }
    const baseUrl = String(input.baseUrl ?? '').trim()
    const username = String(input.username ?? '').trim()
    if (baseUrl === '' || username === '') {
      throw new MockError('remotePathMissing',
        shareErrorDetailOf('write', `credential field=${baseUrl === '' ? 'baseUrl' : 'username'}`))
    }
    const secret = String(input.secret ?? '') === '' ? (await this.keepPreviousSecret('webdav', runtime)).secret : String(input.secret)
    return { channel: 'webdav', baseUrl, username, secret }
  }

  /** 落盘或留内存。加密可用时一律落盘；不可用时只留本次会话的内存（界面据 `encryptionAvailable` 说明）。 */
  private async saveCredential(credential: MockShareCredential, runtime: MockShareCredentialRuntime): Promise<MockShareCredentialState> {
    const crypto = this.cryptoOf(runtime)
    if (!(await crypto.available())) {
      this.memory.set(credential.channel, credential)
      return shareCredentialStateOf(credential.channel, credential, false)
    }
    await this.writeEncrypted(credential, runtime, crypto)
    // 加密可用时不把明文留在内存里；上一份若来自不可用分支，这次落盘成功就该把它清掉。
    this.memory.delete(credential.channel)
    return shareCredentialStateOf(credential.channel, credential, true)
  }

  private async keepPreviousSecret(channel: 'webdav', runtime: MockShareCredentialRuntime): Promise<MockShareWebDavCredential>
  private async keepPreviousSecret(channel: 's3', runtime: MockShareCredentialRuntime): Promise<MockShareS3Credential>
  private async keepPreviousSecret(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime): Promise<MockShareCredential> {
    const remembered = this.memory.get(channel)
    if (remembered != null) return remembered
    const previous = await this.load(channel, runtime)
    if (previous == null) throw new MockError('remoteForbidden', shareErrorDetailOf('write', 'credential=empty-secret'))
    return previous
  }

  /**
   * 与 `writeOnce` 同构的原子写：`.part` → `sync` → `rename`，失败路径必删半包。
   * 权限位取 0o600（目录通道那份是 0o644）：这里装的是密文，但多一道「只有本用户可读」没有坏处，
   * 而 Windows 忽略这个位，所以它不构成任何跨平台承诺。
   */
  private async writeEncrypted(credential: MockShareCredential, runtime: MockShareCredentialRuntime, crypto: MockShareSecretCrypto): Promise<void> {
    const target = shareCredentialPathOf(credential.channel, runtime)
    const staging = `${target}.part`
    let blob: Buffer
    try {
      blob = await crypto.encrypt(shareCredentialJsonOf(credential))
    } catch (err) {
      throw new MockError('remoteWriteFailed', shareErrorDetailOf('write', `credential crypto=${(err as Error).message}`))
    }
    try {
      await mkdir(path.dirname(target), { recursive: true })
      const handle = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600)
      try {
        // 包一层 Uint8Array：这版类型里 `Buffer` 的 `slice().buffer` 与 `FileHandle.writeFile`
        // 接受的形参不兼容（`ArrayBufferLike` vs `ArrayBuffer`），密文只有几百字节，复制一次不构成代价。
        await handle.writeFile(new Uint8Array(blob))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(staging, target)
    } catch (err) {
      throw new MockError('remoteWriteFailed', shareErrorDetailOf('write', `credential errno=${(err as Error).message} target=${target}`))
    } finally {
      await rm(staging, { force: true })
    }
  }

  async clear(channel: 'webdav' | 's3', runtime: MockShareCredentialRuntime = {}): Promise<MockShareCredentialState> {
    this.memory.delete(channel)
    try {
      await rm(shareCredentialPathOf(channel, runtime), { force: true })
    } catch (err) {
      throw new MockError('remoteWriteFailed', shareErrorDetailOf('write', `credential errno=${(err as Error).message}`))
    }
    return shareCredentialStateOf(channel, null, await this.cryptoOf(runtime).available())
  }
}
