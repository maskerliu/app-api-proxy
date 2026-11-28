import { MockError } from './mock.errors'
import { shareErrorDetailOf } from './mock.share'

/**
 * WebDAV 凭据的契约层（PRD v1.3 Phase B / S-B1，技术设计 §7）。
 *
 * 单独成文件而不是并进 `mock.share.ts`，是因为这里的东西**永不进 `MockShareConfig`**：
 * 配置面是整对象明文重写（`CommonService.saveServerConfig`），而云共享弹窗保存把整份 `serverConfig`
 * 序列化过 IPC 再搬回来。口令只要和 `channel`、`directory` 落在同一个类型里，
 * 「不上传、不进配置文件」这句承诺就没有任何东西守住。类型分家之后，读方向的返回形状里
 * 根本没有能放口令的字段——这条比任何一句「记得别打印」都硬。
 */

/** `userData/mock_share/`：凭据与将来那份能力缓存同住，都不在 `local.config.json` 里 */
export const MOCK_SHARE_CREDENTIAL_DIR = 'mock_share'

/** 密文文件名。扩展名写成 `.enc` 而不是 `.json`：这文件不是给人读的，别诱导人拿编辑器打开 */
export const MOCK_SHARE_CREDENTIAL_FILE = 'credential.enc'

/**
 * 写方向入参。`secret` 可缺省 = 保持原值：界面那格是「已保存 · 更换」，
 * 逼用户为了改个地址重输一次口令，只会换来「那干脆别改」，而地址填错才是这类端点最常见的失败源。
 */
export interface MockShareCredentialInput {
  baseUrl: string
  username: string
  secret?: string
}

/** 解密后的完整凭据。只活在主进程内存里，不过 IPC。 */
export interface MockShareCredential {
  baseUrl: string
  username: string
  secret: string
}

/**
 * 读方向唯一形状（技术设计 §7 那张表的第三行）：没有 secret 的位置，连可选都没有。
 * `encryptionAvailable` 单独带出来，是因为「本机密钥链不可用」是界面要常驻说明的一句话，
 * 不是等用户点备份失败以后才从错误码里反推出来的东西。
 */
export interface MockShareCredentialState {
  hasCredential: boolean
  usernameMasked: string | null
  baseUrl: string | null
  encryptionAvailable: boolean
}

/** 脱敏口径：首字符 + 域名。用户名是邮箱形态，算半秘密，界面只需要让人认出「是哪个账号」 */
export function maskShareUsername(username: string): string {
  const at = username.lastIndexOf('@')
  if (at <= 0) return `${username.slice(0, 1)}***`
  return `${username.slice(0, 1)}***${username.slice(at)}`
}

export function shareCredentialStateOf(
  credential: MockShareCredential | null,
  encryptionAvailable: boolean,
): MockShareCredentialState {
  if (credential == null) {
    return { hasCredential: false, usernameMasked: null, baseUrl: null, encryptionAvailable }
  }
  return {
    hasCredential: true,
    usernameMasked: maskShareUsername(credential.username),
    baseUrl: credential.baseUrl,
    encryptionAvailable,
  }
}

/** 明文 JSON 只在主进程手里存在这一次：加密前的一步，同时也是内存态的规范形状。 */
export function shareCredentialJsonOf(credential: MockShareCredential): string {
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
 */
export function parseShareCredential(text: string): MockShareCredential {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    throw new MockError('remoteCorrupted', shareErrorDetailOf('verify', `credential=json ${(err as Error).message}`))
  }
  const record = (raw ?? {}) as Record<string, unknown>
  const missing = (['baseUrl', 'username', 'secret'] as const)
    .filter((key) => typeof record[key] !== 'string' || (record[key] as string) === '')
  if (missing.length > 0) {
    throw new MockError('remoteCorrupted', shareErrorDetailOf('verify', 'credential=fields'))
  }
  return {
    baseUrl: record.baseUrl as string,
    username: record.username as string,
    secret: record.secret as string,
  }
}
