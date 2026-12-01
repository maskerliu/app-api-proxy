import { MockError } from './mock.errors'
import { shareErrorDetailOf } from './mock.share'

/**
 * 云共享凭据的契约层（PRD v1.3 Phase B / S-B1，技术设计 §7；S3 档沿用同一套形状）。
 *
 * 单独成文件而不是并进 `mock.share.ts`，是因为这里的东西**永不进 `MockShareConfig`**：
 * 配置面是整对象明文重写（`CommonService.saveServerConfig`），而云共享弹窗保存把整份 `serverConfig`
 * 序列化过 IPC 再搬回来。口令只要和 `channel`、`directory` 落在同一个类型里，
 * 「不上传、不进配置文件」这句承诺就没有任何东西守住。类型分家之后，读方向的返回形状里
 * 根本没有能放口令的字段——这条比任何一句「记得别打印」都硬。
 *
 * 两档凭据各自成支、各自落一个文件：WebDAV 是「地址 + 账号 + 口令」，S3 是「Access Key ID +
 * Secret Access Key」。合成一个带可选字段的宽接口，等于允许存出「有地址没有桶、有 AK 没有私钥」
 * 这种每一条路都失败于不同位置的残件；分文件还让换档不必清掉另一档（用户换回来还得能用）。
 */

/** `userData/mock_share/`：凭据与将来那份能力缓存同住，都不在 `local.config.json` 里 */
export const MOCK_SHARE_CREDENTIAL_DIR = 'mock_share'

/** WebDAV 密文文件名。扩展名写成 `.enc` 而不是 `.json`：这文件不是给人读的，别诱导人拿编辑器打开 */
export const MOCK_SHARE_CREDENTIAL_FILE = 'credential.enc'

/** S3 密文文件名。与 WebDAV 那份分开：两档的损坏面、换机面都不该互相牵连 */
export const MOCK_SHARE_S3_CREDENTIAL_FILE = 'credential.s3.enc'

/** 凭据文件按通道取：装配层与存储层都只经这一处，免得两个地方各拼一个文件名 */
export function shareCredentialFileOf(channel: 'webdav' | 's3'): string {
  return channel === 's3' ? MOCK_SHARE_S3_CREDENTIAL_FILE : MOCK_SHARE_CREDENTIAL_FILE
}

/**
 * WebDAV 写方向入参。`secret` 可缺省 = 保持原值：界面那格是「已保存 · 更换」，
 * 逼用户为了改个地址重输一次口令，只会换来「那干脆别改」，而地址填错才是这类端点最常见的失败源。
 */
export interface MockShareWebDavCredentialInput {
  channel: 'webdav'
  baseUrl: string
  username: string
  secret?: string
}

/**
 * S3 写方向入参。`secretAccessKey` 与 WebDAV 的 `secret` 同义：留空 = 保持原值。
 * Access Key ID 是半公开的定位量（控制台里一眼能看见），所以它进读方向时要脱敏回显；
 * Secret Access Key 永不回显。
 */
export interface MockShareS3CredentialInput {
  channel: 's3'
  accessKeyId: string
  secretAccessKey?: string
}

export type MockShareCredentialInput = MockShareWebDavCredentialInput | MockShareS3CredentialInput

/** WebDAV 解密后的完整凭据。只活在主进程内存里，不过 IPC。 */
export interface MockShareWebDavCredential {
  channel: 'webdav'
  baseUrl: string
  username: string
  secret: string
}

/** S3 解密后的完整凭据。只活在主进程内存里，不过 IPC。 */
export interface MockShareS3Credential {
  channel: 's3'
  accessKeyId: string
  secretAccessKey: string
}

export type MockShareCredential = MockShareWebDavCredential | MockShareS3Credential

interface MockShareCredentialStateBase {
  hasCredential: boolean
  /** 「本机密钥链不可用」是界面要常驻说明的一句话，不是等用户点备份失败以后才从错误码里反推出来的东西 */
  encryptionAvailable: boolean
}

/**
 * 读方向唯一形状（技术设计 §7 那张表的第三行）：没有口令/私钥的位置，连可选都没有。
 * Access Key ID 可回显，但只回脱敏形态——它是「认出是哪个账号」的最小补偿，不是原文。
 */
export interface MockShareWebDavCredentialState extends MockShareCredentialStateBase {
  channel: 'webdav'
  usernameMasked: string | null
  baseUrl: string | null
}

export interface MockShareS3CredentialState extends MockShareCredentialStateBase {
  channel: 's3'
  accessKeyIdMasked: string | null
}

export type MockShareCredentialState = MockShareWebDavCredentialState | MockShareS3CredentialState

/** 脱敏口径：首字符 + 域名。用户名是邮箱形态，算半秘密，界面只需要让人认出「是哪个账号」 */
export function maskShareUsername(username: string): string {
  const at = username.lastIndexOf('@')
  if (at <= 0) return `${username.slice(0, 1)}***`
  return `${username.slice(0, 1)}***${username.slice(at)}`
}

/**
 * Access Key ID 的脱敏口径：前四位 + 末两位。AWS 的 AK 以 `AKIA` 开头、R2 的是一串十六进制，
 * 两边的共同可辨部分都在头几位；末两位用来区分「同一个账号下轮换过的两把」。
 * 太短的串整个抹掉——露出半截比完全不露更容易被拼回原值。
 */
export function maskShareAccessKey(accessKeyId: string): string {
  const value = String(accessKeyId ?? '')
  if (value.length <= 8) return '***'
  return `${value.slice(0, 4)}***${value.slice(-2)}`
}

export function shareCredentialStateOf(
  channel: 'webdav' | 's3',
  credential: MockShareCredential | null,
  encryptionAvailable: boolean,
): MockShareCredentialState {
  if (channel === 's3') {
    if (credential?.channel !== 's3') return { channel, hasCredential: false, accessKeyIdMasked: null, encryptionAvailable }
    return {
      channel,
      hasCredential: true,
      accessKeyIdMasked: maskShareAccessKey(credential.accessKeyId),
      encryptionAvailable,
    }
  }
  if (credential?.channel !== 'webdav') {
    return { channel, hasCredential: false, usernameMasked: null, baseUrl: null, encryptionAvailable }
  }
  return {
    channel,
    hasCredential: true,
    usernameMasked: maskShareUsername(credential.username),
    baseUrl: credential.baseUrl,
    encryptionAvailable,
  }
}

/**
 * 明文 JSON 只在主进程手里存在这一次：加密前的一步，同时也是内存态的规范形状。
 * 形状按通道分开、且不带 `channel` 字段——文件本身已经说明了是哪一档，
 * 而这样写出来的 WebDAV 正文与旧版逐字节相同，已经存过凭据的用户升级后不必重输。
 */
export function shareCredentialJsonOf(credential: MockShareCredential): string {
  if (credential.channel === 's3') {
    return JSON.stringify({ accessKeyId: credential.accessKeyId, secretAccessKey: credential.secretAccessKey })
  }
  return JSON.stringify({ baseUrl: credential.baseUrl, username: credential.username, secret: credential.secret })
}

/**
 * 解得开但形状不对，和解不开，是两件事：前者多半是文件被手工编辑过或版本走偏，
 * 报 `remoteCorrupted`（读侧那一族，拒读、不动本地）；后者由调用方按 `remoteForbidden` 报。
 * 这里刻意不回显任何字段值——detail 会原样摊到界面上，把解出来的半截内容当诊断信息带出去是新的泄露面。
 *
 * 证据串有 32 字上限（`describeValue` 在 `shareErrorDetailOf` 里截），所以 token 必须放在最前面：
 * `credential=encryption-unavailable` 这种 33 字的写法会被截成 `credential=encryption-unavailabl…`，
 * 界面按 detail 分支的断言当天就查不出来。新增分支时先数字数，别把原因拼在 token 之后。
 *
 * `channel` 决定要哪几格：拿 WebDAV 的三件去解 S3 那份文件（反之亦然）属于形状不对，
 * 报 `credential=fields` 而不是凭空补一个空串。
 */
export function parseShareCredential(text: string, channel: 'webdav' | 's3' = 'webdav'): MockShareCredential {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    throw new MockError('remoteCorrupted', shareErrorDetailOf('verify', `credential=json ${(err as Error).message}`))
  }
  const record = (raw ?? {}) as Record<string, unknown>
  const fields = channel === 's3'
    ? ['accessKeyId', 'secretAccessKey'] as const
    : ['baseUrl', 'username', 'secret'] as const
  const missing = fields.filter((key) => typeof record[key] !== 'string' || (record[key] as string) === '')
  if (missing.length > 0) {
    throw new MockError('remoteCorrupted', shareErrorDetailOf('verify', 'credential=fields'))
  }
  if (channel === 's3') {
    return {
      channel: 's3',
      accessKeyId: record.accessKeyId as string,
      secretAccessKey: record.secretAccessKey as string,
    }
  }
  return {
    channel: 'webdav',
    baseUrl: record.baseUrl as string,
    username: record.username as string,
    secret: record.secret as string,
  }
}
