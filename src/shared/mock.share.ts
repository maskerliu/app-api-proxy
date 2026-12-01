import { MockError } from './mock.errors'
import type { MockShareCode } from './mock.errors'
import { MOCK_PACK_FORMAT, describeValue } from './mock.pack'
import type { MockPackRecord, MockPack } from './mock.pack'

/**
 * 云共享（远端目录 / 只读 URL 订阅）契约的唯一真源：manifest 形状、分片命名与合并、上限与超时、
 * 远端错误的归因字段。需求口径见 docs/PRD-v1.3-Mock数据云共享.md 第 6 节。
 *
 * 这一层保持环境中立——不算哈希、不碰 fs、不发请求：摘要由主进程算成十六进制串再传进来，
 * 字节数由持有 Buffer 的一侧算好传进来（与 `mock.pack.ts` 的 `readMockPackText` 同一个理由，
 * 在共享层自己编码一次就等于为大正文凭空多备一份副本）。渲染层、单测与主进程因此共用同一套判定，
 * PRD 9.1/9.2 两张等价类表不起 Electron 也能跑。
 */

export const MOCK_SHARE_MANIFEST_FORMAT = 'appapi-mock-share'
export const MOCK_SHARE_MANIFEST_VERSION = 1
/** manifest 的文件名：远端目录里只有这一个入口，其余正文都靠它列出来 */
export const MOCK_SHARE_MANIFEST_FILE = 'index.json'
/** 场景正文所在的子目录名 */
export const MOCK_SHARE_SCENE_DIR = 'scenes'

/**
 * 文件名只用 `sha1(ruleId)` 的前这么多位十六进制（PRD 6.1）。
 * 用场景名哈希会让「改名」换 key——旧文件留在远端，恢复时把改名前的场景当第二个场景导回来产生副本；
 * 顺带把「中文、空格、emoji、500 字符、CON/NUL 保留名、大小写不敏感」这一整列等价类从文件名上消掉。
 */
export const MOCK_SHARE_KEY_HEX = 12

/** 单个远端文件的**目标**体积：超过就分下一片。8MB 是取整留余量的目标值，硬约束是下面的片数上限 */
export const MOCK_SHARE_MAX_FILE_BYTES = 8 * 1024 * 1024
/** 单场景最多 4 片 ⇒ 云侧单场景硬上限，超过拒绝该场景、其余照常备份（C2-5） */
export const MOCK_SHARE_MAX_SHARDS = 4
/**
 * 单次目录列举按 750 项的服务商限制取一半余量，给冲突副本留位置（PRD 6.4）。
 *
 * **值没改，但 WebDAV 上这把尺的真实理由已经换了**（技术设计 §10 结论 ③，S-B6 按 §16 那行登记改口）：
 * 读路径清单驱动、一次都不列举，750 那条限制根本不在主路径上；真正管住 300 这个数字的是**请求预算**——
 * L1 首次全量 ≈ 727 个请求，已经在「600 次/30 分钟」那面墙之外。下一个人拿这句注释去找「列举限制」
 * 的代码是找不到的：那把尺在 `shareRequestBudgetOf`，而 600 这个数**刻意不进代码**——服务商数字必须带
 * 复测日期（§12 矩阵逐格空白），对照是界面那一格的话，不是主进程里的一个常量。
 */
export const MOCK_SHARE_MAX_SCENES = 300
/** 未变即跳过不可关（Q5 裁决：给了开关就等于把额度约束变成用户可关的选项） */
export const MOCK_SHARE_SKIP_UNCHANGED = true
export const MOCK_SHARE_CONNECT_TIMEOUT = 10_000
/** 60s 与 `update.runner.ts` 的 `DOWNLOAD_TIMEOUT` 同值：两处都是「整段正文在链路上」的读 */
export const MOCK_SHARE_READ_TIMEOUT = 60_000
/** 只对幂等 GET 退避重试；本期没有远端自动重试写 */
export const MOCK_SHARE_GET_RETRIES = 3
/** 跟随 301/302 的次数上限（GitHub → CDN 是典型用例，跟不到按实际状态分报） */
export const MOCK_SHARE_MAX_REDIRECTS = 3

/** 云侧单场景硬上限 = 目标体积 × 片数上限；URL 订阅读到超大响应时也拿它拒而不落盘 */
export const MOCK_SHARE_MAX_SCENE_BYTES = MOCK_SHARE_MAX_FILE_BYTES * MOCK_SHARE_MAX_SHARDS

/** 场景级摘要的材料前缀：换前缀等于换算法，老 manifest 的 sha1 会整体失效而不是悄悄改成另一种算法 */
export const MOCK_SHARE_DIGEST_TAG = 'appapi-mock-share-scene-v1'

/**
 * 用户在云共享弹窗选的那一种远端（PRD 10 节第 1 项）。`off` 是默认值，也是「除版本检查外零对外请求」
 * 那条承诺的落点（C6/AC-C-11）：拦在配置这一层，而不是只把界面按钮藏起来。
 *
 * `webdav` 这一档在配置面**只有通道名本身**：地址、账号、口令三件一起进
 * `userData/mock_share/credential.enc`（技术设计 §7），用户名是邮箱形态算半秘密，不单独放配置面，
 * 连「已保存凭据」的布尔标记都不写——那个读数由主进程现算，多写一个标记就多一个可能与实际不一致的来源。
 * 于是「配置有效」与「通道可用」第一次不是同一件事：这一档可以在凭据缺失时照样存进配置文件（§8），
 * 可用性由运行时报 `credential=missing` 交代，不在归一化时静默回落成 `off`——回落会让用户以为保存成功了。
 *
 * `s3` 是同一套协议通道的第二档（S3 兼容接口 / Cloudflare R2）：endpoint、region、bucket、prefix
 * 都是**端点坐标**而不是秘密，住在配置面；accessKeyId 与 secretAccessKey 与 WebDAV 的三件同理，
 * 只进 `userData/mock_share/credential.s3.enc`。两档凭据分文件存，密钥链与损坏面都不共用。
 */
export const MOCK_SHARE_CHANNELS = ['off', 'dir', 'url', 'webdav', 's3'] as const
export type MockShareChannel = typeof MOCK_SHARE_CHANNELS[number]

/**
 * WebDAV 写通道的三档（技术设计 §5.3）：L1 临时名 + `MOVE`、L2 同左但服务端不支持 `MOVE` 时退直写、
 * L3 直接 `PUT` 目标名。
 *
 * 枚举放契约层而不是只留在探测那一层，是因为请求预算要把「按哪一档算的」这句读数说过 IPC（S-B6）——
 * 档位一旦跨进程就是一句承诺，而 `MockShareCode`、`MockShareChannel` 同族读数已经在这一层，
 * 同一份跨进程数据不该有两种真源。**分叉行为仍然只在主进程**：谁按档位走不同写法看
 * `mock.share.capability.ts` 的 `planShareWebDavWrite`，谁按档位换算请求数看下面的 `shareRequestBudgetOf`；
 * 契约层这里只给名字。
 */
export const MOCK_SHARE_WEBDAV_LEVELS = ['L1', 'L2', 'L3'] as const
export type MockShareWebDavLevel = typeof MOCK_SHARE_WEBDAV_LEVELS[number]

/** 这句档位是从哪来的：缓存、刚探出来的、还是压根没探过（按默认档行事） */
export type MockShareCapabilitySource = 'cache' | 'probe' | 'default'

/**
 * 调用方要的那句「现在按哪一档行事」，S-B7 把它说过 IPC 交给云共享弹窗那一行只读读数。
 *
 * 住在契约层而不是只留在探测那一层，与上面枚举上提是同一条理由（云共享弹窗要显示的不只是档位名，
 * 还有「这句从哪来、多旧」）；`source` 就是技术设计 §9「未探测那一格当且仅当 `source === 'default'`」
 * 的直接来源，界面不许自己按 `probedAt == null` 反推——两件事今天恰好同真值，但那是缓存实现的巧合。
 *
 * 一次探测的完整读数里那三项诊断（`OPTIONS` 的 `DAV` 头、条件请求是否被遵守、`PROPFIND` 形态）
 * **一概不过这一层**：§5.2 那份缓存清单里没有它们的位置，§9 那 6 个状态格里也没有一格要显示它们，
 * 把它们带上 IPC 等于给界面一个「可以顺手显示」的入口，而它们今天的唯一读者是主进程自己的判档代码。
 */
export interface MockShareCapabilityReading {
  level: MockShareWebDavLevel
  source: MockShareCapabilitySource
  /** 该档位在探测当时从 `Allow` 读到的方法集；`default` 时为空数组 */
  methods: string[]
  /** 探测时刻（ms epoch）；`default` 时为 null，界面不许显示一个没有来源的时间 */
  probedAt: number | null
}

/**
 * 当前位置的类型（`off` = 还没选）。与 `MockShareChannel` 分开：后者还留着退役的 `url`，
 * 而 `url` 已经不能作为备份位置出现。
 */
export const MOCK_SHARE_KINDS = ['off', 'dir', 'webdav', 's3'] as const
export type MockShareKind = typeof MOCK_SHARE_KINDS[number]

export interface MockShareConfig {
  /**
   * 旧字段，只做两件事：认出升级前的配置；每次落盘按 `enabled` + `kind` 镜像一份，
   * 让旧版本仍读得懂「开没开、哪一档」。新代码不读它——`resolveShareChannel` 只认 `kind`。
   * `url` 是退役值：读到它按 `off` 处理，地址保留给 URL 导入预填。
   */
  channel: MockShareChannel
  /**
   * 备份开关。只拦备份（估算与写入）；测试连接、清单概览、恢复与 URL 导入都不看它——
   * 换一台机器恢复数据，不该先为了恢复去打开「备份」。
   */
  enabled: boolean
  /** 当前位置类型。与 `enabled` 分开，关掉备份不影响恢复用哪个位置 */
  kind: MockShareKind
  /** `kind='dir'` 时的远端目录；不自动创建（C1-2） */
  dir?: string
  /** 退役的订阅地址，只作 URL 导入的预填 */
  url?: string
  /** `kind='s3'` 的服务端点，例如 `https://<account>.r2.cloudflarestorage.com` 或 `https://s3.us-east-1.amazonaws.com` */
  endpoint?: string
  /** `kind='s3'` 的签名区域；R2 固定 `auto`，AWS 用桶所在区域 */
  region?: string
  /** `kind='s3'` 的桶名 */
  bucket?: string
  /** `kind='s3'` 的键前缀（可空）：所有远端名字都落在这个前缀之下，便于在一个桶里放多份备份 */
  prefix?: string
  /**
   * `kind='s3'` 是否强制 path-style（`endpoint/bucket/key`）。
   * AWS 与 R2 默认用 virtual-hosted（`bucket.endpoint/key`），而 MinIO 这类自建端点常只认 path-style。
   */
  forcePathStyle?: boolean
}

/**
 * 配置文件里的这一段是用户能手工编辑的，所以归一化不信任读到的值：认不出的通道一律回 `off`。
 * 宁可让用户多点一次「选择目录」，也不要拿着一个残缺配置去发请求或写盘——
 * 缺目录时的 `remotePathMissing` 与「没开」是两种交代，这里就先分开。
 *
 * 但「这一档的素材齐不齐」不在这里判（§8）：`webdav` 只看通道名，地址与口令根本不在配置面，
 * 归一化既查不到也**不该**查——一查就要碰密钥链，而那之后的 `credential=missing` 与 `channel=off`
 * 是两句完全不同的话。缺凭据的 `webdav` 原样存下来，交给 `resolveShareChannel` 在运行时说。
 * `s3` 同一条：端点坐标在配置面，但缺哪一个由装配层报「这一档自己的缺参」，不回落成 `off`。
 *
 * `url` 已退役为「从 URL 导入」的只读导入源，不再是备份位置：旧配置里的 `channel='url'` 在这里降为
 * `off`，但 `url` 地址原样保留，供导入入口预填。这样旧配置文件既不会在读取时被改写，也不会在
 * 「开始备份」时对订阅地址发请求。
 *
 * 升级前的配置只有 `channel`，它同时表达「开没开」与「哪一档」；新形状把这两件事拆成 `enabled` 与
 * `kind`，`channel` 退成镜像字段：每次归一化都按 `enabled && kind !== 'off' ? kind : 'off'` 重算，
 * 于是落盘后旧版本读到的仍是它熟悉的语义，回滚不需要另一套迁移。反过来，读到没有 `enabled`/`kind`
 * 的旧配置时按 `channel` 还原这两格——`channel='off'` 还原成「关闭且没选位置」，即便配置里还残留着
 * 上一档的字段：那正是「关掉备份」当时的样子，不能猜成「仍选着某个位置」。
 */
export function normalizeMockShareConfig(raw: unknown): MockShareConfig {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const recognized = MOCK_SHARE_CHANNELS.includes(value.channel as MockShareChannel)
    ? value.channel as MockShareChannel : 'off'
  const legacyKind: MockShareKind = recognized === 'url' ? 'off' : recognized
  const kind: MockShareKind = MOCK_SHARE_KINDS.includes(value.kind as MockShareKind)
    ? value.kind as MockShareKind : legacyKind
  // `enabled` 缺省按旧语义还原：旧配置只要通道不是 `off`，那一刻就是开着的
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : legacyKind !== 'off'
  // 镜像给旧版本：关掉备份或还没选位置时一律写 `off`，旧版本永远不会在「用户关了备份」时还去写远端
  const channel: MockShareChannel = enabled && kind !== 'off' ? kind : 'off'
  const config: MockShareConfig = { channel, enabled, kind }
  if (typeof value.dir === 'string' && value.dir.trim() !== '') config.dir = value.dir.trim()
  if (typeof value.url === 'string' && value.url.trim() !== '') config.url = value.url.trim()
  if (typeof value.endpoint === 'string' && value.endpoint.trim() !== '') config.endpoint = value.endpoint.trim()
  if (typeof value.region === 'string' && value.region.trim() !== '') config.region = value.region.trim()
  if (typeof value.bucket === 'string' && value.bucket.trim() !== '') config.bucket = value.bucket.trim()
  if (typeof value.prefix === 'string' && value.prefix.trim() !== '') {
    config.prefix = value.prefix.trim().replace(/^\/+|\/+$/g, '')
  }
  if (typeof value.forcePathStyle === 'boolean') config.forcePathStyle = value.forcePathStyle
  return config
}

/**
 * 下面几块是主进程交给渲染层的读数（IPC 的载荷，因此与 `MockPackPreviewResult` 同层）。
 * 放在共享层不是为了复用逻辑，而是因为 `IMainAPI` 的返回类型要能指到它们——
 * 在 `ipc.api.ts` 里另抄一份同形状的接口，就等于允许两边说法不一致。
 */

export interface MockShareBackupProgress {
  scenesDone: number
  sceneTotal: number
  records: number
  /** 本次真正写出去的字节：跳过的场景不计，那才是「月度上传流量 1GB」那一问要看的数 */
  writtenBytes: number
  skipped: number
  failed: number
}

/** 本次没备份成的场景，供结果页那一行「N 个场景未备份」（C2-5 / C2-8） */
export interface MockShareBackupFailure {
  key: string
  name: string
  records: number
  code: MockShareCode
  detail: string
}

/**
 * 这次备份的结果。`capability` 那一格是 S-B7 为技术设计 §9「档位与实际矛盾（触发自愈）」那一格给的落点：
 * 界面那行读数要在本次操作之后自己更新，而不是等用户再点一次「测试连接」（那要多付 7～10 个请求，
 * 而 §5.2 第一条硬规则不许为读数现探）。所以装配层在备份跑完之后取 `current()`——**一个请求都不发**，
 * 读的是缓存本身；自愈刚把新档位写进缓存，这一格因此天然带出改过之后的值。
 *
 * 目录与 URL 两档不带这一格，理由与 `MockShareCheckResult.capability` 同一条。
 */
export interface MockShareBackupResult {
  /** 远端此刻真正存得住内容的场景数：超限失败且上次也没备份成的不计 */
  scenes: number
  records: number
  bytes: number
  writtenBytes: number
  /** 内容未变而跳过的场景数（C2-4） */
  skipped: number
  failed: MockShareBackupFailure[]
  createdAt: number
  device: string
  capability?: MockShareCapabilityReading
}

/**
 * 写侧「一个文件要发几个请求」这把尺（技术设计 §10）。装配层按通道算好交给你，执行器只转交、
 * **不在估算里判通道**：备份与估算只认 `MockShareDirectoryChannel` 那四个方法，为拿这个读数给通道
 * 加一个「你一次发几个请求」的方法，等于把 §2 第一条「新通道实现四方法即可接入」破掉。
 *
 * 按通道分成判别联合而不是一个带可选字段的宽接口：`level`/`probedAt` 只属于 WebDAV 的改名能力缓存，
 * 放在 S3 那一支上就是一个永远读不到的位置，界面迟早会去读它并显示一句「未探测」——
 * 而 S3 的 PUT 天然原子，根本没有档位这回事。
 */
interface MockShareWriteCostBase {
  /** 写一个文件发几个请求：WebDAV 原子档是 `PUT .part` + `MOVE` = 2，直写 = 1；S3 的 `PUT` 就是 1 */
  perFile: number
  /** 每次动作开头那对探针（`assertWritable`，与片数无关） */
  probe: number
  /** 建集合的单价。WebDAV 是 `MKCOL scenes`，S3 没有集合概念，恒为 0 */
  collection: number
}

export interface MockShareWebDavWriteCost extends MockShareWriteCostBase {
  channel: 'webdav'
  level: MockShareWebDavLevel
  /** 档位是什么时候探出来的（null = 这台设备还没探过，按默认档估） */
  probedAt: number | null
}

export interface MockShareS3WriteCost extends MockShareWriteCostBase {
  channel: 's3'
}

export type MockShareWriteCost = MockShareWebDavWriteCost | MockShareS3WriteCost

/**
 * 这次备份在服务商请求配额上花掉几个请求。§10 那张表的逐行落地，算式只有这一处：
 * `perFile × 文件数 + 探针 + 有没有分片的 MKCOL`，其中文件数 = 真正要写的分片 + 清单写次数。
 *
 * 两个不自明的项，改动时先看这两句：
 * - **清单写次数是 1 还是 2 看远端有没有上一版**：`index.json.bak` 只在读得到旧清单时才写（留一枚
 *   保险丝而不是留一枚指向不存在文件的保险丝），所以 §10 行末那个 `+4` 里含「上一版清单存在」这一格；
 *   对着一个空端点做首次全量少一次清单写，L1 上是 725 而不是 727。估算按当前实际远端状态给数，
 *   因此可能比 §10 那张表少一档——表是预算上界，不是这次的确切花费。
 * - **这是读数不是闸门**：Q-B5（超预算拒跑还是提示后照跑）尚未裁决，本卡只把数报出来，
 *   不做「超过 N 就拒绝」。阈值一旦进代码就变成了裁决，而 600 这个服务商数字还需要复测。
 */
export type MockShareRequestBudget =
  | (MockShareWebDavWriteCost & { files: number; requests: number })
  | (MockShareS3WriteCost & { files: number; requests: number })

/** 请求预算的算式单源。§10 那 4 格读数由它产出，界面那行「预计 N 个请求」也由它产出 */
export function shareRequestBudgetOf(
  cost: MockShareWriteCost,
  files: { shards: number; manifest: number },
): MockShareRequestBudget {
  const total = files.shards + files.manifest
  const requests = cost.perFile * total + cost.probe + (files.shards > 0 ? cost.collection : 0)
  return { ...cost, files: total, requests }
}

export interface MockShareBackupEstimate {
  /** 本地场景总数（受 300 上限约束的就是这个数） */
  scenes: number
  records: number
  /** 全部能备份的场景的正文合计，与远端在管体积同一把尺 */
  bytes: number
  /** 其中真正会写出去的那部分：未变的场景已经跳过 */
  writtenBytes: number
  skipped: number
  /** 超上限、这次不会备份出去的场景名 */
  oversize: string[]
  /**
   * 请求预算（S-B6 / AC-C-24）。目录通道与 URL 档为 null：那两边的开销是本地 IO 与体积，
   * 报一个「请求数」是凭空造一把尺。WebDAV 档必须有值，界面与 600 次/30 分钟并列显示的就是它。
   */
  budget: MockShareRequestBudget | null
}

/** C3-1 清单上的一格：不下载正文就能报出来的那几个字段 */
export interface MockShareSceneSummary {
  key: string
  name: string
  records: number
  bytes: number
  /** 恢复这一个场景要按序读几个文件 */
  shards: number
}

/** 恢复前的远端概览（C3-1）：只列读得到的，读不到的另说一格 */
export interface MockShareRemoteOverview {
  scenes: MockShareSceneSummary[]
  /**
   * 清单上列了名字却没有正文的场景（上次备份被拒的那几个）。
   * 下面的 `records`/`bytes` 只统计可恢复的场景：被拒那一项记的条数是「本来想备份多少条」，
   * 把它算进「远端有 N 条可恢复」是虚报。
   */
  unavailable: { key: string; name: string; reason: string }[]
  records: number
  bytes: number
  /** 上次备份时间与来源设备代号（6.2：这两个值只在清单里，正文里没有第二个口径） */
  createdAt?: number
  device?: string
}

/**
 * 「测试连接」的回执。两种通道的信息量不同：目录那边有清单，能报场景数与上次备份信息；
 * URL 那边只有一个正文，没有清单可数，所以那几项是 `undefined` 而不是 0——
 * 「没数过」与「远端是空的」在这一格上必须区分得开。
 *
 * `capability` 是 S-B7 给 WebDAV 那一档多加的一句话（技术设计 §9：`测试连接` 在这条通道上多做一件事，
 * 探能力）：界面那行「这台端点写一个文件用几步」从此只有一个来源，就是这一格，
 * 不许渲染层自己去问缓存、也不许按 `channel` 猜。目录与 URL 两档没有这一格——
 * 那不是「还没实现」，是同一条 `budget` 为 `null` 的理由（§10 结论 ①：只有协议层有请求墙这回事）。
 */
export interface MockShareCheckResult {
  channel: MockShareChannel
  bytes: number
  scenes?: number
  records?: number
  createdAt?: number
  device?: string
  capability?: MockShareCapabilityReading
}

export interface MockShareShard {
  /** `scenes/` 下的文件名（不带目录前缀），由 `shareShardFileOf` 生成 */
  file: string
  /** 该片正文的 sha1（40 位小写十六进制） */
  sha1: string
  /** 该片正文的 UTF-8 字节数 */
  bytes: number
}

/** 本次没备份成的场景与原因，供结果页交代（6.2）；正文若上一次备份成功过，它的分片仍留在远端可读 */
export interface MockShareSkipped {
  reason: MockShareCode | string
  detail?: string
}

export interface MockShareSceneEntry {
  key: string
  /** 只供人读；改名不换 key */
  name: string
  records: number
  /** 各片字节数合计——不另存「正文大小」这种第二个口径 */
  bytes: number
  /** 各片 sha1 按序合并后的摘要：内容未变的判定就只比这一个值（C2-4） */
  sha1: string
  shards: MockShareShard[]
  skipped?: MockShareSkipped
}

export interface MockShareManifest {
  format: string
  version: number
  /** 上次备份时间；缺失只影响显示，不影响读（6.2） */
  createdAt?: number
  /** 机器名哈希，不存真实机器名 */
  device?: string
  scenes: MockShareSceneEntry[]
}

/** 写侧交给 manifest 的场景：`shards` 的 sha1/bytes 必须是主进程实测值，这里不重算也不信任估算 */
export interface MockShareSceneInput {
  key: string
  name: string
  records: number
  shards: MockShareShard[]
  skipped?: MockShareSkipped
}

export interface MockShareManifestMeta {
  /** 备份时刻（epoch ms） */
  now: number
  /** 机器名哈希 */
  device: string
  /** 主进程传 `(text) => createHash('sha1').update(text).digest('hex')`；共享层不引 crypto */
  digestOf: (source: string) => string
}

/** C5 要求的「本地阶段」：远端证据只能说明对面发生了什么，这四个值说明我们当时在做哪一步 */
export const MOCK_SHARE_STAGES = ['list', 'read', 'write', 'verify', 'import'] as const
export type MockShareStage = typeof MOCK_SHARE_STAGES[number]

/** 判定失败时带出去的正文开头，只截这么多字符：登录墙 HTML 的头几十字足够定位，不需要整页 */
const MOCK_SHARE_HEAD_CHARS = 32

const KEY_RE = new RegExp(`^[0-9a-f]{${MOCK_SHARE_KEY_HEX}}$`)
const SHA1_RE = /^[0-9a-f]{40}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function corrupted(detail: string): MockError {
  return new MockError('remoteCorrupted', detail)
}

/** `digestHex` 是主进程对场景 `_id` 取的 sha1；只截不校验，非十六进制进不来这一层（写侧的输入是 crypto 的输出） */
export function shareSceneKeyOf(digestHex: string): string {
  return digestHex.slice(0, MOCK_SHARE_KEY_HEX).toLowerCase()
}

/** 第 1 片就是 `<key>.json`，往后 `<key>.part-2.json`（PRD 6.1 的布局） */
export function shareShardFileOf(key: string, index: number): string {
  return index === 0 ? `${key}.json` : `${key}.part-${index + 1}.json`
}

/** 一个场景在 `scenes/` 下占用的全部文件名，顺序即读取与拼接顺序 */
export function shareShardFilesOf(entry: MockShareSceneEntry): string[] {
  return entry.shards.map(shard => shard.file)
}

/** 分片计划：`bytes` 是正文合计（预估值），给「预计写入体积」和上限判定用同一把尺 */
export interface MockShareShardPlan {
  /** 计划写入的片数，至少 1 */
  shards: number
  /** 超过片数上限 ⇒ 该场景拒绝备份，提示改用本地文件导出（C2-5） */
  rejected: boolean
}

export function planShareShards(bytes: number): MockShareShardPlan {
  const shards = Math.max(1, Math.ceil(Math.max(0, bytes) / MOCK_SHARE_MAX_FILE_BYTES))
  return { shards, rejected: shards > MOCK_SHARE_MAX_SHARDS }
}

/**
 * 一片正文的字节数：`envelopeBytes` 用「records 为空」的同构包实测，逐条记录单独实测。
 * 那个 `+ count - 1` 是记录之间的逗号——漏了它，几千条记录就能低估出上百 KB，
 * 分片边界随之整体偏移，而偏移只体现在「某一片比目标大一点」这种没人复核的地方。
 */
export function shareShardBytesOf(envelopeBytes: number, recordBytes: number[]): number {
  if (recordBytes.length === 0) return envelopeBytes
  const total = recordBytes.reduce((sum, bytes) => sum + bytes, 0)
  return envelopeBytes + total + recordBytes.length - 1
}

/** 场景级摘要的材料：片序参与哈希，所以「同样的两片换个顺序」也会被视为变了 */
export function shareDigestSourceOf(shardSha1s: string[]): string {
  return [MOCK_SHARE_DIGEST_TAG, ...shardSha1s].join('\n')
}

export function shareSceneDigestOf(shards: MockShareShard[], digestOf: (source: string) => string): string {
  return digestOf(shareDigestSourceOf(shards.map(shard => shard.sha1)))
}

/**
 * 未变即跳过的判定单源在此：只比场景级 sha1，因为它已经把每片的字节数与顺序都吃进去了。
 * 比较的对象是上一版 manifest 里同 key 那一项。
 * 改名会重传那一个场景：规则名在单场景包的正文里（`rules[0].name`），换了名字字节就换了；
 * 换 key 的仍然只有 `_id`，所以「网盘里旧场景文件变成孤儿副本」那一格依旧由构造消掉。换机不换 sha1。
 */
export function shareSkipsUnchanged(prev: MockShareSceneEntry | undefined, sha1: string): boolean {
  return MOCK_SHARE_SKIP_UNCHANGED && prev != null && prev.sha1 === sha1
}

/**
 * 组装 manifest（提交点的内容）。场景按 key 排序：manifest 既是提交点也是排查时人要对的文件清单，
 * 顺序稳定才能让两次备份的清单逐行可比，重复 key 也才能在这里当场拦住而不是留到读侧猜。
 */
export function buildShareManifest(scenes: MockShareSceneInput[], meta: MockShareManifestMeta): MockShareManifest {
  if (scenes.length > MOCK_SHARE_MAX_SCENES) {
    throw new MockError('shareSceneLimit', `scenes=${scenes.length} limit=${MOCK_SHARE_MAX_SCENES}`)
  }
  const sorted = [...scenes].sort((a, b) => (a.key === b.key ? 0 : a.key < b.key ? -1 : 1))
  const entries: MockShareSceneEntry[] = sorted.map(scene => {
    const entry: MockShareSceneEntry = {
      key: scene.key,
      name: scene.name,
      records: scene.records,
      bytes: scene.shards.reduce((sum, shard) => sum + shard.bytes, 0),
      sha1: shareSceneDigestOf(scene.shards, meta.digestOf),
      shards: scene.shards,
    }
    if (scene.skipped != null) entry.skipped = scene.skipped
    return entry
  })
  return {
    format: MOCK_SHARE_MANIFEST_FORMAT,
    version: MOCK_SHARE_MANIFEST_VERSION,
    createdAt: meta.now,
    device: meta.device,
    scenes: entries,
  }
}

function assertShareShard(raw: unknown, key: string, index: number): MockShareShard {
  if (!isRecord(raw)) throw corrupted(`scenes[${key}].shards[${index}] is ${describeValue(raw)}`)
  // 文件名按 key 与下标反推：这一条同时挡住三件事——网盘冲突副本名 `xxx(1).json`、
  // 手工挪进来的别的目录里的文件，以及 `../../` 那种把读取点搬出远端根目录的写法。
  const file = shareShardFileOf(key, index)
  if (raw.file !== file) throw corrupted(`shards[${index}].file=${describeValue(raw.file)} want=${file}`)
  if (typeof raw.sha1 !== 'string' || !SHA1_RE.test(raw.sha1)) {
    throw corrupted(`shards[${index}].sha1=${describeValue(raw.sha1)}`)
  }
  if (!Number.isInteger(raw.bytes) || (raw.bytes as number) < 0) {
    throw corrupted(`shards[${index}].bytes=${describeValue(raw.bytes)}`)
  }
  return { file, sha1: raw.sha1, bytes: raw.bytes as number }
}

function assertShareScene(raw: unknown, index: number): MockShareSceneEntry {
  if (!isRecord(raw)) throw corrupted(`scenes[${index}] is ${describeValue(raw)}`)
  if (typeof raw.key !== 'string' || !KEY_RE.test(raw.key)) {
    throw corrupted(`scenes[${index}].key=${describeValue(raw.key)}`)
  }
  if (typeof raw.name !== 'string') throw corrupted(`${raw.key}.name=${describeValue(raw.name)}`)
  if (!Number.isInteger(raw.records) || (raw.records as number) < 0) {
    throw corrupted(`${raw.key}.records=${describeValue(raw.records)}`)
  }
  const skipped = isRecord(raw.skipped) ? {
    reason: typeof raw.skipped.reason === 'string' ? raw.skipped.reason : describeValue(raw.skipped.reason),
    ...(typeof raw.skipped.detail === 'string' ? { detail: raw.skipped.detail } : {}),
  } : undefined
  if (!Array.isArray(raw.shards)) throw corrupted(`${raw.key}.shards is ${describeValue(raw.shards)}`)
  // 未备份成的场景可以没有分片（首次就失败），其余情况至少一片；片数上限在读侧也判一次：
  // 远端文件是别人手得着的，写侧那道闸拦住的是自己，这一道拦住的是「清单已经不像我们写的」。
  if (raw.shards.length === 0 && skipped == null) throw corrupted(`${raw.key}.shards=0`)
  if (raw.shards.length > MOCK_SHARE_MAX_SHARDS) {
    throw corrupted(`${raw.key}.shards=${raw.shards.length} limit=${MOCK_SHARE_MAX_SHARDS}`)
  }
  const shards = raw.shards.map((shard, i) => assertShareShard(shard, raw.key as string, i))
  const entry: MockShareSceneEntry = {
    key: raw.key,
    name: raw.name,
    records: raw.records as number,
    bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
    sha1: typeof raw.sha1 === 'string' ? raw.sha1 : '',
    shards,
  }
  if (skipped != null) entry.skipped = skipped
  // 场景级 sha1 是从分片摘要合成的，重算要 crypto（归 verify 阶段）；这里只挡形状——
  // 「列了分片却没有 40 位十六进制」的清单一定是被人动过的。
  if (shards.length > 0 && !SHA1_RE.test(entry.sha1)) throw corrupted(`${entry.key}.sha1=${describeValue(entry.sha1)}`)
  if (entry.shards.length > 0 && entry.bytes !== raw.bytes) {
    throw corrupted(`${entry.key}.bytes=${describeValue(raw.bytes)} want=${entry.bytes}`)
  }
  return entry
}

/**
 * 读侧的 manifest 闸门：只信清单列出的名字，不遍历目录（PRD 9.1「符号链接/目录被替换 ⇒ 天然免疫」）。
 * 抛 `remoteCorrupted` 即拒读，恢复链路在这一步之后才可能碰本地库。
 */
export function assertShareManifest(value: unknown): MockShareManifest {
  if (!isRecord(value)) throw corrupted(`top level is ${describeValue(value)}`)
  // manifest 只由本产品写进备份目录，认不出 format 就是「这个目录里躺着别人的 index.json」
  if (value.format !== MOCK_SHARE_MANIFEST_FORMAT) throw corrupted(`format=${describeValue(value.format)}`)
  const version = value.version
  if (!Number.isInteger(version) || (version as number) < 1) throw corrupted(`version=${describeValue(version)}`)
  // 兼容性只认 version，且过高即拒读、不静默降级（6.2）
  if ((version as number) > MOCK_SHARE_MANIFEST_VERSION) {
    throw new MockError('remoteVersionTooNew', `version=${version} supported=${MOCK_SHARE_MANIFEST_VERSION}`)
  }
  if (!Array.isArray(value.scenes)) throw corrupted(`scenes is ${describeValue(value.scenes)}`)
  const scenes = value.scenes.map((scene, i) => assertShareScene(scene, i))
  const seen = new Set<string>()
  for (const scene of scenes) {
    if (seen.has(scene.key)) throw corrupted(`key=${scene.key} duplicated`)
    seen.add(scene.key)
  }
  const manifest: MockShareManifest = {
    format: MOCK_SHARE_MANIFEST_FORMAT,
    version: MOCK_SHARE_MANIFEST_VERSION,
    scenes,
  }
  if (Number.isFinite(value.createdAt)) manifest.createdAt = value.createdAt as number
  if (typeof value.device === 'string') manifest.device = value.device
  return manifest
}

/** 预览阶段给 UI 的远端概况：不下载正文就能报场景数、记录数与体积（6.2 的 `scenes[]` 用途） */
export function shareManifestStatsOf(manifest: MockShareManifest): {
  scenes: number
  records: number
  bytes: number
  skipped: number
} {
  let records = 0
  let bytes = 0
  let skipped = 0
  for (const scene of manifest.scenes) {
    records += scene.records
    bytes += scene.bytes
    if (scene.skipped != null) skipped += 1
  }
  return { scenes: manifest.scenes.length, records, bytes, skipped }
}

/**
 * 订阅 URL 的响应形态判定（C4-2，顺序固定）：先按裸包，形如 `{code, data}` 时取 `data.content`。
 * 判的是**形状**而不是「能不能导入」——裸包本身 version 过高、条数超上限这些要在下一道闸门
 * （`readMockPackText`）里报成 `packVersionUnsupported` / `packRecordLimit`，
 * 在这里就判失败会把「请升级」那句降级成含义完全不同的 `remoteShapeUnknown`。
 * Content-Type 不参与判定：网盘与静态目录经常给错类型（PRD 9.2）。
 */
export function unwrapShareRemoteText(text: string | undefined): string {
  if (text == null || text.trim() === '') throw new MockError('remoteShapeUnknown', 'empty body')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new MockError('remoteShapeUnknown', `head=${describeValue(text.slice(0, MOCK_SHARE_HEAD_CHARS))}`)
  }
  if (isRecord(value) && value.format === MOCK_PACK_FORMAT) return text
  if (isRecord(value) && isRecord(value.data) && typeof value.data.content === 'string') {
    return value.data.content
  }
  throw new MockError('remoteShapeUnknown', `top level is ${describeValue(value)}`)
}

/**
 * 分片场景在读侧合并成一个包，再走一次导入（C3-6）：不逐片导入，否则一个场景被拆成 N 次落库与 N 次结果。
 * 入参顺序就是 manifest 里的顺序；除 records 之外任何字段不一致都是清单与实际不符。
 */
export function mergeShareScenePacks(parts: MockPack[]): MockPack {
  const first = parts?.[0]
  if (first == null) throw corrupted('parts=0')
  if (first.rules.length !== 1) throw corrupted(`rules=${describeValue(first.rules.length)}`)
  const shape = sharePackShapeOf(first)
  const records: MockPackRecord[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (sharePackShapeOf(part) !== shape) throw corrupted(`part=${i} shape`)
    records.push(...(part.rules[0]?.records ?? []))
  }
  return { ...first, rules: [{ ...first.rules[0], records }] }
}

/** 一个分片包除正文之外的全部字段——分片之间必须逐字节相同，否则拼起来的那个包不知道以哪片为准 */
function sharePackShapeOf(pack: MockPack): string {
  return JSON.stringify({ ...pack, rules: [{ ...pack.rules[0], records: [] }] })
}

/**
 * C5 的两个可诊断字段拼成一条 detail：`stage=read errno=ENOENT`、`stage=read status=404`。
 * 证据串走 `describeValue` 截断——detail 会进响应体也会被界面原样摊出来，不能把对面返回的一段 HTML
 * 当成诊断信息带出去（R4 用的是同一把尺 `MOCK_PACK_DETAIL_MAX_CHARS`）。
 */
export function shareErrorDetailOf(stage: MockShareStage, evidence?: unknown): string {
  if (evidence == null || evidence === '') return `stage=${stage}`
  return `stage=${stage} ${describeValue(String(evidence))}`
}
