import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import path from 'path'
import { MockError } from '@shared/mock.errors'
import { MOCK_SHARE_MANIFEST_FILE, MOCK_SHARE_WEBDAV_LEVELS, shareErrorDetailOf } from '@shared/mock.share'
import type { MockShareCapabilityReading, MockShareWebDavLevel } from '@shared/mock.share'
import { MOCK_SHARE_CREDENTIAL_DIR } from '@shared/mock.share.credential'
import type { MockShareWebDavCredential } from '@shared/mock.share.credential'
import { USER_DATA_DIR } from '../constants'
import type { MockShareWebDavClient, MockShareWebDavMethod } from './mock.share.webdav'
import { normalizeShareWebDavBase } from './mock.share.webdav'

/**
 * 能力探测、档位缓存与降级三档（PRD v1.3 Phase B / S-B3，技术设计 §5）。
 *
 * 这个文件只回答一句话：**这台端点上的「改名」能不能信**。答案是一个档位（L1/L2/L3），
 * 写路径照着它决定发几个请求。档位本身不是秘密，所以它可以明文落盘——而「明文可以」成立的前提
 * 是文件里既没有口令、也没有能反推到具体人的账号，这就是缓存键要哈希的那半个理由（§5.2）。
 *
 * 三条不许漂的边界：
 * ① 探测**只发生在 `测试连接` 与「档位与实际矛盾」两处**。普通备份一次都不为档位现探：
 *    §10 那本预算账把 7～10 个探测请求全记在 `测试连接` 名下，记到备份名下就撞 600 的墙。
 * ② 不知道档位时的默认值是 L3，不是 L1，也不是「先探一下」：宁可多付一次校验和，
 *    也不假设原子性然后留下一个半包。
 * ③ 探测只碰 `MOCK_SHARE_PROBE_NAMES` 里那两个名字，且这条判据写成了用例（AC-C-18）而不是注释——
 *    它是「一次探测毁掉一份备份」唯一有执行力的防线。
 */

/**
 * 三档的字面（`MOCK_SHARE_WEBDAV_LEVELS` / `MockShareWebDavLevel`）住在契约层
 * `@shared/mock.share`，不在这里重抄（S-B6）：估算的请求数要把「按哪一档算的」说过 IPC，
 * 而这一层的缓存文件读出来的 `level` 字面就是同一个东西。本层留下的只有**默认档**——
 * 它是主进程的策略读数（缺档时宁可多付一次校验和），不是界面要显示的一组名字。
 */

/** 缺档、过期、缓存坏了，三种「现在不知道」全部按这一档行事（§5.2 第二条） */
export const MOCK_SHARE_WEBDAV_DEFAULT_LEVEL: MockShareWebDavLevel = 'L3'

/**
 * 探测结论的有效期（§5.2）：服务商改配置是月尺度的事，七天内的读数按它行事。
 * 过期不是错误也不触发重探，只是下一次 `测试连接` 会把档位刷新。
 */
export const MOCK_SHARE_CAPABILITY_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 与凭据同住 `userData/mock_share/`：那个目录常量注释里说的「将来那份能力缓存」就是它 */
export const MOCK_SHARE_CAPABILITY_FILE = 'capability.json'

/**
 * 探针正文：内容无用，只是让 `PUT` 有一个合法的正文可写；不与缓存前缀混用，免得日后读到一串自指。
 * 导出是给 S-B4 的 `assertWritable` 用的——那一格写的是同一个名字，正文也该是同一句，
 * 免得远端出现两个长得不一样的探针文件却没人知道哪个是本产品留的。
 */
export const MOCK_SHARE_PROBE_BODY = 'appapi-proxy capability probe'

/** 缓存文件里最多留几条：键随端点身份换，不设上限就等于让这台机器试过的地址一直攒着 */
const MOCK_SHARE_CAPABILITY_KEEP = 16

/** 键的域分隔前缀，与场景校验和同一做法（`MOCK_SHARE_DIGEST_TAG`）：三段之间不许互相伪造边界 */
const MOCK_SHARE_CAPABILITY_TAG = 'appapi-mock-share-capability-v1'

/**
 * 探测会写进远端的全部名字。清理与 AC-C-18 都读这一个数组——加一枚探针名而忘了加进这里，
 * 就是「探测毁掉备份」的开始。
 *
 * 这里**偏离**任务拆分卡「探针路径 `probe/`」那一句，理由不是审美：本设计禁 `MKCOL`（技术设计 §4），
 * 而按 RFC 4918，往不存在的集合里 `PUT` 得到的是 409，绝大多数端点不会替用户自动建父集合。
 * 带子目录的探针名于是在「还没备份过」的目录里必然失败，而那次失败会被判成 L3——
 * 把最保守档位当成探测结论，是看不出任何坏掉的一种坏结果。扁平点名撞不上 `index.json`、
 * `index.json.bak`、`scenes/…` 里的任何一个，无交集那条判据不因此变弱。
 * 「这台端点 PUT 到不存在的子集合到底答什么」是一格真实未测，已登记进 §12 矩阵。
 */
export const MOCK_SHARE_PROBE_NAMES = ['probe.cap-a', 'probe.cap-b'] as const

/** 中转名后缀，与目录通道 `${target}.part` 同形（C1-3）：换通道不该改变「半包落在哪个名字上」 */
const MOCK_SHARE_WEBDAV_PART_SUFFIX = '.part'

/**
 * 「这个方法不支持」在探测里是**读数**而不是失败（§5.1 的档位判据就写在这两个状态码上），
 * 所以要交给 `allow` 原样带回，不许走 §6 那条翻译。
 */
const METHOD_UNSUPPORTED = [405, 501]

/**
 * 「这台端点答不答应改名」在探测里是读数，四种答法都算：405/501 是明说不支持，404/409 是
 * 2026-11-28 真机跑出来的第二支——`MOVE probe.cap-a → probe.cap-b` 答「找不到/放不下去」。
 *
 * 这一支不许走 §6 那句「写侧 404/409 = 备份目录不存在」的翻译，因为源名在**上一个请求**刚被
 * `PUT` 成功：同一个名字、同一句正文，`assertWritable` 每次备份开头都发这一句，备份能成功就是
 * 「这个名字放得下去」的读数。对着一个刚写进去的名字改名答 404，说的不是目录不在，是这台端点
 * 不答应改名——把它报成「重新选择目录」会把人引去改一个本来就对的地址。
 *
 * 「目录真被删了」这一支仍然拦在前面：那次探针 `PUT` 自己先报错，走不到这里。
 */
const RENAME_AS_DATA = [404, 409, ...METHOD_UNSUPPORTED]

/**
 * `OPTIONS` 与 `PROPFIND` 的任何状态码都不构成「不可用」：对面可能是静态目录（404/403）、
 * 可能不实现该方法（405）、可能要求先认证（401）。真正的「这台端点能不能写」由探针的 `PUT` 回答，
 * 那里 401/403/409 一概照 §6 抛出去——§5.1 第一行「拿不到 Allow 不等于不可用」落地就是这一串。
 */
const STATUS_AS_DATA = [400, 401, 403, 404, 409, ...METHOD_UNSUPPORTED]

/** 探 `Overwrite: F` 时被遵守的读数就是 412 本身，它必须留在返回值里而不是变成一个错误码 */
const OVERWRITE_AS_DATA = [412, ...METHOD_UNSUPPORTED]

/** 条件请求的答法都是读数：412 = 遵守；403（调研稿那格「超限直接拒」）与 400 = 没按我们的条件回答 */
const CONDITIONAL_AS_DATA = [400, 403, 412, ...METHOD_UNSUPPORTED]

/**
 * 清理探针：名字可能已被上一次 `MOVE` 吃掉，404 在这里是正常读数。
 * 导出给 S-B4 的中转名清理用——「删一个我们预期可能已经不在的名字」在两处是同一判据，抄两份就会漂。
 */
export const MOCK_SHARE_WEBDAV_CLEANUP_AS_DATA = [404, ...METHOD_UNSUPPORTED]

/** 缓存里的一条探测结论。§5.2 只要这四样：键、档位、方法集、探测时间——没有位置放地址与账号 */
export interface MockShareCapabilityRecord {
  key: string
  level: MockShareWebDavLevel
  methods: string[]
  probedAt: number
}

/**
 * 调用方那句「现在按哪一档行事」的形状（`MockShareCapabilityReading`）住在契约层
 * `@shared/mock.share`，S-B7 随那两格回执上提、本层不再重抄：云共享弹窗那行读数与缓存读出来的
 * 档位是同一个东西，两份声明迟早漂成「界面显示的」与「实际行事的」两句话。
 *
 * 一次探测的完整读数比它多三项诊断，那三项**刻意不过 IPC**（§5.2 的清单没给它们位置、
 * §9 的 6 格没有一格要显示它们），所以只活在本层的 `MockShareCapabilityProbe` 里。
 */

/** 一次探测的完整读数。除档位之外那三项诊断一概不落盘：§5.2 那张清单里没有它们的位置 */
export interface MockShareCapabilityProbe extends MockShareCapabilityReading {
  source: 'probe'
  /** `OPTIONS` 的 `DAV` 头原文，读不到为 null；只用于诊断，不参与任何判据 */
  dav: string | null
  /** 条件请求是否被遵守。§5.4 定死「任何路径都不依赖它保正确性」，所以它到此为止只是个标记 */
  conditional: 'honored' | 'ignored'
  /** `PROPFIND` 的形态：不参与读写路径，因此探不出也不算降级（§5.1 第四行） */
  propfind: 'xml' | 'not-xml' | 'unsupported'
}

export interface MockShareCapabilityRuntime {
  /** 缓存目录：用例指到系统临时目录，运行期是 `userData/mock_share` */
  dir?: string
  /** TTL 判定的时钟，注入只为让「过期」这一格不必真等七天 */
  now?: () => number
}

export interface MockShareWebDavCapability {
  /** 这条缓存键；给诊断与日志用，不参与任何拼接 */
  key: string
  /** 本次操作按哪一档行事：缓存新鲜用缓存，否则按 L3，绝不为这一刻现探 */
  current(): Promise<MockShareCapabilityReading>
  /** 手工重探（`测试连接`）：探完写缓存。缓存写不进去照常抛——「存不住」正是那一格要告诉用户的 */
  probe(signal?: AbortSignal): Promise<MockShareCapabilityProbe>
  /**
   * 矛盾自愈（§5.2 第三条）：缓存说这台端点能 `MOVE`、实际回了 405/501，才重探一次并按新档位报。
   * 不矛盾返回 null，让调用方把手里那个错误原样抛出去。
   */
  reconcile(err: MockError, method: MockShareWebDavMethod, signal?: AbortSignal):
    Promise<MockShareCapabilityReading | null>
}

/** 缓存落点：运行期 `userData/mock_share/capability.json`，与凭据同一目录、同一套原子写形态 */
export function shareCapabilityPathOf(runtime: MockShareCapabilityRuntime = {}): string {
  const dir = runtime.dir ?? path.join(USER_DATA_DIR, MOCK_SHARE_CREDENTIAL_DIR)
  return path.join(dir, MOCK_SHARE_CAPABILITY_FILE)
}

/**
 * 键 = `sha1(规范化 baseUrl + username)` 的前 16 hex（§5.2 那三段落地成两段，理由如下）。
 *
 * 地址那一段取**规范化之后**的 `origin + 路径 + query` 而不是输入字面：`…/AppApiProxy`、
 * `…/AppApiProxy/`、`…//AppApiProxy` 指的是同一个集合，各存一份结论就是白花的 7～10 个请求；
 * 而 query 留在键里——带 `?token=` 的基址有可能指向不同的视图，那一种宁可各探一遍。
 * `username` 让「同地址换账号」换档：同一台 Nextcloud 的管理员与访客能力可以完全不同。
 *
 * 两段都不含 userinfo：地址里粘了 `user:pass@` 的话，口令的第二份副本会进哈希素材，
 * 而素材里已经有 `username` 足够定位账号了。这条保护是哪一半要说清——拿到这个文件的人若**已经知道**
 * 一组候选地址与账号，可以算出键来核对；它防的是「从文件出发反推这是谁」，不是「对着名单验票」。
 * 所以 §5.2 那句「没有能被反推到具体人的账号身份」只能读作「不含明文」，界面与使用说明不许写成「不可逆」。
 */
export function shareCapabilityKeyOf(credential: Pick<MockShareWebDavCredential, 'baseUrl' | 'username'>,
  base?: string): string {
  // userinfo 不进哈希素材：粘在地址里的口令不能再造一份副本，而集合本来就是同一个
  const stripped = (base ?? credential.baseUrl).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')
  const normalized = new URL(normalizeShareWebDavBase(stripped))
  const source = [MOCK_SHARE_CAPABILITY_TAG, `${normalized.origin}${normalized.pathname}${normalized.search}`,
    String(credential.username ?? '').trim()].join('\n')
  return createHash('sha1').update(source, 'utf8').digest('hex').slice(0, 16)
}

/**
 * 一个文件在某档位怎么写（§5.3 表格的逐行落地），S-B4 的通道照这个计划发请求。
 *
 * **L1 与 L2 在这一步上是同一条计划，这不是漏写**：§5.3 给 L2 加的那次「提交 manifest 前先把旧
 * `index.json` 落成 `.bak`」住在备份执行器里（`mock.share.ts` 的 `MOCK_SHARE_MANIFEST_BAK` 那一行），
 * 它对四种通道无条件执行，不是通道能决定的事。两档的分别是崩溃窗口与界面措辞；
 * 写路径的唯一分界是「这台端点有没有可信的 `MOVE`」。
 *
 * L3 的 `staging: null` 同时就是清理判据：那一档没有 `.part` 概念，失败路径上多发的 `DELETE`
 * 没有可删的东西，而它删的可能是别人的名字（卡表「不许写成无条件 DELETE」）。
 */
export interface MockShareWebDavWritePlan {
  target: string
  /** 是否走 `.part` + `MOVE` 这个提交点 */
  atomic: boolean
  /** 中转名；`atomic` 为 false 时是 null */
  staging: string | null
}

export function planShareWebDavWrite(level: MockShareWebDavLevel, name: string): MockShareWebDavWritePlan {
  if (level === 'L3') return { target: name, atomic: false, staging: null }
  return { target: name, atomic: true, staging: `${name}${MOCK_SHARE_WEBDAV_PART_SUFFIX}` }
}

/**
 * 这一档写一个文件发几个请求：原子档 `PUT .part` + `MOVE` = 2，L3 直写 = 1（§10 每行开头那个乘数）。
 *
 * 判档不重抄一遍「L3 走直写」，而是拿 `planShareWebDavWrite` 的 `atomic` 读数——决定写法的函数与数请求的
 * 函数各判一次档位时，改了分叉而没改算式，§10 那张表就开始说谎，而那张表是预算判据的唯一出处。
 * 入参那个文件名在这一格不参与判断（它只影响 `staging` 长什么样），给一个合法名字就够了。
 */
export function shareWebDavRequestsPerFile(level: MockShareWebDavLevel): number {
  return planShareWebDavWrite(level, MOCK_SHARE_MANIFEST_FILE).atomic ? 2 : 1
}

/**
 * 档位与实际读数的矛盾判据（AC-C-19）。
 *
 * 只有「缓存说支持 `MOVE`、实际得 405/501」这一种成立，别的组合一概不重探：一次探测要 7～10 个请求，
 * 把它挂在每次写失败之后就等于拿预算赌运气。405/501 从 `detail` 里认（`method=MOVE status=405`），
 * 这与凭据那一层用 `credential=undecryptable` 分支是同一做法——错误码里没有状态，而证据串单源在 §6 那一处。
 */
export function isShareWebDavLevelContradiction(level: MockShareWebDavLevel, method: MockShareWebDavMethod,
  detail?: string): boolean {
  if (level === 'L3' || method !== 'MOVE') return false
  return METHOD_UNSUPPORTED.some((status) => String(detail ?? '').includes(`status=${status}`))
}

/**
 * 四项探测（§5.1），不碰盘所以可以单独测。请求数按档位定：
 * L1 = 10（`OPTIONS` + 探针 `PUT/MOVE/PUT/MOVE` + 条件 2 + `PROPFIND` + 清理 2），
 * L2 = 9（`F` 被忽略那一支，清理只剩目标一个名）或 10（第二次 `MOVE` 说不支持那一支，两个名都还在），
 * L3 = 7（第二次 `MOVE` 那两步不必做）。
 * §5.1 那一格写的 4 与 §10 写的 ≈8 都少算了：第一次 `MOVE` 成功就把源名吃掉了，
 * 验 `Overwrite: F` 得先把源文件再 `PUT` 回来——多的那一个请求是协议要求的，不是实现啰嗦。
 */
async function probeShareWebDavCapability(client: MockShareWebDavClient, now: () => number, signal?: AbortSignal):
  Promise<MockShareCapabilityProbe> {
  // ① DAV 等级与 Allow。集合基址本身就是 `OPTIONS` 的目标，相对名给空串
  const options = await client.request('OPTIONS', '', { allow: STATUS_AS_DATA, signal })
  const dav = options.status >= 200 && options.status < 300 ? options.headers.dav ?? null : null
  const methods = (options.headers.allow ?? '')
    .split(',').map((method) => method.trim().toUpperCase()).filter((method) => method !== '')

  // ② `MOVE` + `Overwrite: F`：原子性就写在这几步的顺序里
  await client.request('PUT', MOCK_SHARE_PROBE_NAMES[0], { body: MOCK_SHARE_PROBE_BODY, signal })
  const moved = await client.request('MOVE', MOCK_SHARE_PROBE_NAMES[0], {
    destination: MOCK_SHARE_PROBE_NAMES[1], allow: RENAME_AS_DATA, signal,
  })
  // `level` / `stale` / `target` 是这一段唯一的三个出口：档位、最后要清理哪几个名字、条件请求问哪个名字。
  // `target` 一律取「此刻确实存在的最后一个名字」，因为 §5.1 第三行问的是远端答不答 412，
  // 而对着一个不存在的名字问 412 会得到一个正确但毫无意义的回答。
  let level: MockShareWebDavLevel
  let stale: readonly string[]
  let target: string
  if (RENAME_AS_DATA.includes(moved.status)) {
    level = 'L3'
    stale = [MOCK_SHARE_PROBE_NAMES[0]]
    target = MOCK_SHARE_PROBE_NAMES[0]
  } else {
    // 第一次 `MOVE` 已把源名吃掉，验 `Overwrite: F` 得先把源文件 `PUT` 回来——多的那一个请求是协议要求的
    await client.request('PUT', MOCK_SHARE_PROBE_NAMES[0], { body: MOCK_SHARE_PROBE_BODY, signal })
    const guarded = await client.request('MOVE', MOCK_SHARE_PROBE_NAMES[0], {
      destination: MOCK_SHARE_PROBE_NAMES[1], overwrite: 'F', allow: OVERWRITE_AS_DATA, signal,
    })
    target = MOCK_SHARE_PROBE_NAMES[1]
    if (guarded.status === 412) {
      // 目标已存在而 `F` 把它拒绝到底：这一档可以信原子提交
      level = 'L1'
      stale = MOCK_SHARE_PROBE_NAMES
    } else if (METHOD_UNSUPPORTED.includes(guarded.status)) {
      // 第一次 `MOVE` 成功、第二次说不支持：这端点没有稳定答案，而 L2 那句「互斥性不保证」正是它的实情。
      // 这一次没搬走任何东西，所以两个名字都还在，清理必须都问一遍——留一个探针文件在备份目录里没人管，
      // 才是把「天然免疫」当成「可以不管」的借口。
      level = 'L2'
      stale = MOCK_SHARE_PROBE_NAMES
    } else {
      // `Overwrite: F` 被忽略并把目标覆盖了：这是本表最危险的一格读数，档位必须因此从 L1 降下来
      level = 'L2'
      stale = [MOCK_SHARE_PROBE_NAMES[1]]
    }
  }

  // ③ 条件请求：2 个请求（§5.1 第三行）
  const guardedGet = await client.request('GET', target, {
    headers: { 'if-match': '"bogus"' }, allow: CONDITIONAL_AS_DATA, signal,
  })
  const guardedPut = await client.request('PUT', target, {
    headers: { 'if-match': '"bogus"' }, body: MOCK_SHARE_PROBE_BODY, allow: CONDITIONAL_AS_DATA, signal,
  })
  const conditional: MockShareCapabilityProbe['conditional']
    = guardedGet.status === 412 || guardedPut.status === 412 ? 'honored' : 'ignored'

  // ④ `PROPFIND`：1 个请求，只判形态不取值——这里刻意不引 XML 解析器（Q-B2 裁的是「问得出有没有」）。
  //    「像不像 XML」用最便宜的三条形状特征：XML 声明、带命名空间前缀的根标签、`xmlns` 属性。
  //    `<html>` 与 `<!DOCTYPE html>` 三条都不沾，因此登录墙不会被读成「这台端点会答 PROPFIND」。
  const propfind = await client.request('PROPFIND', '', { headers: { depth: '1' }, allow: STATUS_AS_DATA, signal })
  const head = propfind.text.trimStart().slice(0, 64).toLowerCase()
  const propfindShape: MockShareCapabilityProbe['propfind'] = METHOD_UNSUPPORTED.includes(propfind.status)
    ? 'unsupported'
    : head.startsWith('<?xml') || /<\w+:/.test(head) || head.includes('xmlns') ? 'xml' : 'not-xml'

  // 清理：只删确实存在的名字。探测到此失败过的那条路径不经过这里，所以残留最多是探针文件，
  // 而「不在 manifest 里的名字天然免疫」这条（§5.1 第二条硬规则）正是给它准备的。
  for (const name of stale) {
    await client.request('DELETE', name, { allow: MOCK_SHARE_WEBDAV_CLEANUP_AS_DATA, signal })
  }

  return { level, source: 'probe', methods, probedAt: now(), dav, conditional, propfind: propfindShape }
}

/** 只认自己写得出来的形状：认不出来就当「没探过」——缓存坏了不该让一次备份失败 */
function isRecord(value: unknown): value is MockShareCapabilityRecord {
  const record = value as MockShareCapabilityRecord
  return typeof record?.key === 'string' && typeof record.level === 'string'
    && (MOCK_SHARE_WEBDAV_LEVELS as readonly string[]).includes(record.level)
    && Array.isArray(record.methods) && typeof record.probedAt === 'number'
}

function parseCapability(text: string): MockShareCapabilityRecord[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return []
  }
  const list = (value as { capabilities?: unknown })?.capabilities
  return Array.isArray(list) ? list.filter(isRecord) : []
}

async function readAll(dir: string): Promise<MockShareCapabilityRecord[]> {
  try {
    return parseCapability(await readFile(path.join(dir, MOCK_SHARE_CAPABILITY_FILE), 'utf8'))
  } catch {
    // 文件不存在、读不出、不是 JSON——三种都归「这台机器没探过」，不抛：
    // 一份存探测结论的缓存坏了就把用户的备份拦在门外，是本模块最不该出现的失败
    return []
  }
}

/** 原子写（与凭据、目录通道同一形态）：`.part` → `sync` → `rename`，失败路径必删半包 */
async function writeAll(dir: string, records: MockShareCapabilityRecord[]): Promise<void> {
  const target = path.join(dir, MOCK_SHARE_CAPABILITY_FILE)
  const staging = `${target}${MOCK_SHARE_WEBDAV_PART_SUFFIX}`
  try {
    await mkdir(dir, { recursive: true })
    const handle = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o644)
    try {
      await handle.writeFile(JSON.stringify({ capabilities: records }), { encoding: 'utf8' })
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(staging, target)
  } catch (err) {
    throw new MockError('remoteWriteFailed',
      shareErrorDetailOf('write', `capability errno=${(err as Error).message}`))
  } finally {
    await rm(staging, { force: true })
  }
}

function freshWithin(record: MockShareCapabilityRecord, now: number): boolean {
  return now - record.probedAt <= MOCK_SHARE_CAPABILITY_TTL_MS
}

export function createShareWebDavCapability(credential: MockShareWebDavCredential, client: MockShareWebDavClient,
  runtime: MockShareCapabilityRuntime = {}): MockShareWebDavCapability {
  const dir = runtime.dir ?? path.dirname(shareCapabilityPathOf())
  const now = runtime.now ?? Date.now
  const key = shareCapabilityKeyOf(credential, client.base)
  // 一份缓存只读一次盘：一次备份要写几百个文件，每个文件都 `readFile` 一遍就把「省下来的请求数」
  // 换成了本机的 IO。探测与自愈之后必须清掉这份记忆，否则新档位读不到。
  let reading: Promise<MockShareCapabilityReading> | null = null

  const current = (): Promise<MockShareCapabilityReading> => {
    if (reading == null) {
      reading = (async () => {
        const record = (await readAll(dir)).find((item) => item.key === key)
        if (record == null || !freshWithin(record, now())) {
          return { level: MOCK_SHARE_WEBDAV_DEFAULT_LEVEL, source: 'default' as const, methods: [], probedAt: null }
        }
        return { level: record.level, source: 'cache' as const, methods: record.methods, probedAt: record.probedAt }
      })()
    }
    return reading
  }

  const store = async (probed: MockShareCapabilityReading): Promise<void> => {
    const record: MockShareCapabilityRecord = {
      key, level: probed.level, methods: probed.methods, probedAt: probed.probedAt ?? now(),
    }
    // 写盘顺带把过期与其它键一起收掉：这是这个文件唯一会随用户换端点长胖的地方
    const kept = (await readAll(dir))
      .filter((item) => item.key !== key && freshWithin(item, now()))
      .concat(record)
      .sort((a, b) => b.probedAt - a.probedAt)
      .slice(0, MOCK_SHARE_CAPABILITY_KEEP)
    await writeAll(dir, kept)
    reading = null
  }

  return {
    key,
    current,

    async probe(signal?: AbortSignal) {
      const probed = await probeShareWebDavCapability(client, now, signal)
      await store(probed)
      return probed
    },

    async reconcile(err: MockError, method: MockShareWebDavMethod, signal?: AbortSignal) {
      const cached = await current()
      if (!isShareWebDavLevelContradiction(cached.level, method, err.detail)) return null
      const probed = await probeShareWebDavCapability(client, now, signal)
      try {
        await store(probed)
      } catch {
        // 这里不能把缓存失败抛出去：调用方手里那个 405 才是本次操作的结论（AC-C-19「按实际结果报」），
        // 而缓存没写进去的代价只是下次再探一遍。真要知道「存不住」的路径是 `测试连接`，那里照常抛。
      }
      return probed
    },
  }
}
