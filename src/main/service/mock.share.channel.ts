import { MockError } from '@shared/mock.errors'
import { shareErrorDetailOf } from '@shared/mock.share'
import type { MockShareConfig, MockShareWriteCost } from '@shared/mock.share'
import type { MockShareS3Credential, MockShareWebDavCredential } from '@shared/mock.share.credential'
import { createDirectoryShareChannel } from './mock.share'
import type { MockShareDirectoryChannel } from './mock.share'
import { createShareWebDavCapability, shareCapabilityKeyOf, shareWebDavRequestsPerFile } from './mock.share.capability'
import type { MockShareCapabilityRuntime, MockShareWebDavCapability } from './mock.share.capability'
import { createShareWebDavClient } from './mock.share.webdav'
import type { MockShareWebDavClient, MockShareWebDavTransport } from './mock.share.webdav'
import { createShareWebDavChannel, MOCK_SHARE_WEBDAV_MKCOL_REQUESTS,
  MOCK_SHARE_WEBDAV_PROBE_REQUESTS } from './mock.share.webdav.channel'
import { createShareS3Client } from './mock.share.s3'
import type { MockShareS3Transport } from './mock.share.s3'
import { createShareS3Channel, MOCK_SHARE_S3_COLLECTION_REQUESTS, MOCK_SHARE_S3_PROBE_REQUESTS,
  MOCK_SHARE_S3_REQUESTS_PER_FILE } from './mock.share.s3.channel'

/**
 * 「配置 → 通道」的装配收口（PRD v1.3 Phase B / S-B5，技术设计 §8 末条、§2 那条坑位）。
 *
 * Phase A 在这里有两个函数（`requireShareDirectoryChannel`、`requireShareUrl`），各自把「不是我这档」
 * 判成另一种说法。那种写法撑得住三档，撑不住第四档：`requireShareUrl` 的 detail 是
 * `config?.channel === 'dir' ? 'channel=dir-no-url' : 'channel=off'`——一个三元表达式，
 * `webdav` 进去之后拿到的回答是「你没开云共享」，而实情是「开的是另一档」。技术设计 §2 把这一格
 * 列为**必踩的坑**，消掉它的办法不是逐处补 `if`（补不完，而且下一档还会漏），是收成一处。
 *
 * 所以本文件只有一个决定点：`resolveShareChannel` 认配置、报缺参、造通道对象，
 * `shareEndpointDirectory` 与 `shareEndpointWriteCost` 只认上一步交回来的形状、不再回头认配置。
 * 后两个函数里各有一次「判别式联合上的分支」，那是类型自己要求的穷尽判断（编译器替下一档报错），
 * 与调用方那种 `config.channel === 'xxx'` 不是一回事——后者若出现，就等于把刚收掉的口又开了一次。
 *
 * 返回值是**判别联合**而不是「通道对象 + 一个字符串」：第四档进不了 `else`，
 * 因为 `channel: 'dir' | 'webdav'` 那一支自己带着 `directory`，`url` 那一支压根没有 `directory` 这个成员
 * （本仓库 `strictNullChecks` 是关的，所以这条保证来自类型形状本身，不是来自 null 检查）。
 * 这条形状还顺手收掉了另一格：`channel=dir-no-url` 那句 detail 没有对应代码了，因为
 * 「拿着目录通道去问订阅地址」在类型里没有地方放答案——原来靠一句错误文案守的边界，
 * 现在由联合类型守，比文案硬，也比文案少。
 */

/** 一档配置的读数：订阅档只有地址，可写档只有通道对象——没有哪一档两者都有 */
export type MockShareEndpoint =
  | { channel: 'url'; url: string }
  | { channel: 'dir'; directory: MockShareDirectoryChannel }
  /**
   * `webdav` 与 `dir` 分成两支（S-B6）：可写档里只有这一档带得出「一个文件几个请求」的读数，
   * 而那读数住在能力缓存实例上。让 `dir` 也带一个 `capability?: never` 之类的位置，
   * 就是允许有人拿目录通道去问请求数——那一问要么得编一个假数，要么得在下游补 `if`。
   */
  | { channel: 'webdav'; directory: MockShareDirectoryChannel; capability: MockShareWebDavCapability }
  /**
   * `s3` 与 `webdav` 一样是可写档，但没有能力读数：`PUT` 原子，写一个对象就是一个请求。
   * 不带 `capability` 不是遗漏，是这一档不存在「改名能不能信」这个问题。
   */
  | { channel: 's3'; directory: MockShareDirectoryChannel }

export interface MockShareChannelRuntime {
  /**
   * 协议通道的凭据来源（`MockShareCredentialStore.require`），按通道取：WebDAV 与 S3 各有一份文件。
   * **必填**是为了让「取一次」这件事只有一个发生地点：`off`/`dir`/`url` 那三档连这个函数都不该被调用，
   * 密钥链与 `credential*.enc` 也就不该被碰——AC-C-11 那句「关闭之后什么都不发生」延伸到凭据面，
   * 断言的就是这个 provider 的调用次数为 0（`test/unit/share-config.test.ts`）。
   */
  credential(): Promise<MockShareWebDavCredential>
  /** S3 的凭据来源。与 `credential` 分成两句，是为了让类型直接落到对应通道上，不必在装配层强转 */
  s3Credential(): Promise<MockShareS3Credential>
  /**
   * 同一端点的能力缓存只有一份实例（技术设计 §5.2 第一条硬规则的装配侧），实现见
   * `createShareCapabilityCache`。**必填**：留一个「不传就现建一份」的缺省，等于允许装配层
   * 悄悄退回两份实例各记一份档位——那正是本条要防的形状，而且它在用例里是绿的。
   */
  capabilityOf(credential: MockShareWebDavCredential, client: MockShareWebDavClient): MockShareWebDavCapability
  /**
   * WebDAV 传输层替身（S-B7 起）。留这个口子不是为了「方便测」这句套话，是因为**没有它这一层的装配
   * 根本没法离线跑完**：`check()` 在探测之前要先读一次清单，那个 GET 走的就是工厂造的这份客户端，
   * 替身插不进去时「测试连接恰好付一次探测」这句话只能靠算式旁证。
   *
   * 缺省即真传输层。注意这与各家用例的一条既有纪律同向：**替身只允许插在 `transport` 这一刀上**，
   * `net.request` 在所有用例里仍然一被调用就炸（技术设计 §4.1 那四条约束只能用真端点量，
   * 拿替身冒充就是把未测写成已测）。
   */
  transport?: MockShareWebDavTransport
  /** S3 传输层替身：与 `transport` 同一条纪律，只允许插在这一刀上 */
  s3Transport?: MockShareS3Transport
}

function missing(kind: string): MockError {
  return new MockError('remotePathMissing', shareErrorDetailOf('list', kind))
}

/**
 * 唯一一处「这一档到底能不能用」。
 *
 * detail 的字面是界面与使用说明赖以分句的东西（`channel=off` 与 `channel=dir no-dir` 是两句话，
 * 前者是「没开」、后者是「开了但没选位置」），所以四档 × 各缺参的读数以用例固定（AC-C-23），
 * 改任何一格字面都要连着改那批断言与双语说明。
 */
export async function resolveShareChannel(config: MockShareConfig | undefined,
  runtime: MockShareChannelRuntime): Promise<MockShareEndpoint> {
  switch (config?.channel) {
    case 'dir':
      if (!config.dir) throw missing('channel=dir no-dir')
      return { channel: 'dir', directory: createDirectoryShareChannel(config.dir) }
    case 'url':
      if (!config.url) throw missing('channel=url no-url')
      return { channel: 'url', url: config.url }
    case 'webdav': {
      // 地址、账号、口令三件全在凭据里（技术设计 §7：配置面只有通道名），所以这一档的「缺参」
      // 只有一种，而它不归本文件报：`require()` 抛的是 `remoteForbidden` + `credential=missing`，
      // 那是「没配过凭据」而不是「路径不对」，界面那句「未配置凭据」靠的就是这个码。
      // 这里连补一句 detail 都不该补——补了就有第二个地方能说同一件事。
      const credential = await runtime.credential()
      const client = createShareWebDavClient(credential, { transport: runtime.transport })
      const capability = runtime.capabilityOf(credential, client)
      // 同一个实例交两份：通道拿它决定写法（原子与否、矛盾时要不要重探），`shareEndpointWriteCost`
      // 拿它数请求。造两份的话，估算按一份的档位报价、写入按另一份的档位行事。
      return { channel: 'webdav', capability,
        directory: createShareWebDavChannel(client, credential, { capability }) }
    }
    case 's3': {
      // 端点坐标在配置面，缺哪一格就报哪一格，不回落成 `off`：用户明明选了 S3，说「你没开云共享」
      // 会让他去检查一个没问题的开关。凭据缺失仍由 `require('s3')` 报 `credential=missing`。
      if (!config.endpoint) throw missing('channel=s3 no-endpoint')
      if (!config.region) throw missing('channel=s3 no-region')
      if (!config.bucket) throw missing('channel=s3 no-bucket')
      const credential = await runtime.s3Credential()
      const client = createShareS3Client({
        endpoint: config.endpoint,
        region: config.region,
        bucket: config.bucket,
        prefix: config.prefix,
        forcePathStyle: config.forcePathStyle,
      }, credential, { transport: runtime.s3Transport })
      return { channel: 's3', directory: createShareS3Channel(client) }
    }
    default:
      // `off` 与「配置文件里这一段根本没有」同格：`normalizeMockShareConfig` 已经把认不出的通道
      // 回落到 `off`，所以走到这一支的只有没开这一种实情
      throw missing('channel=off')
  }
}

/** 备份 / 预估 / 清单：订阅通道做不了这三件，报的是「那一档只读」而不是「你没开」（C4-1） */
export function shareEndpointDirectory(endpoint: MockShareEndpoint): MockShareDirectoryChannel {
  if (endpoint.channel === 'url') throw missing('channel=url-readonly')
  return endpoint.directory
}

/**
 * 这一次动作在 WebDAV 配额上的单价（技术设计 §10），估算是它唯一的消费方。
 *
 * 目录通道与 URL 档返回 **null 而不是 1**：那两边的开销是本地 IO 与体积，「一次写入 = 一个请求」
 * 会把「服务商请求配额」这把只属于协议层的尺说成一个所有通道都有的数（§10 结论 ①）。
 * 于是 `MockShareBackupEstimate.budget` 的 null 有了明确含义——「这里没有请求墙」，界面那一格跟着不显示。
 *
 * 档位取 `capability.current()`，**估算期间一个探测请求都不付**（§5.2 第一条硬规则）：一次「先看看要花多少」
 * 的点按若自己先付掉 7～10 个请求，它报出来的预算当场就不准了。没探过按默认档 L3 估，`probedAt` 留 null，
 * 「这是按默认档估的」这句话就写在读数里，S-B7 的措辞与 AC-C-24 的断言都从这一格分句。
 */
export async function shareEndpointWriteCost(endpoint: MockShareEndpoint):
  Promise<MockShareWriteCost | null> {
  if (endpoint.channel === 's3') {
    return {
      channel: 's3',
      perFile: MOCK_SHARE_S3_REQUESTS_PER_FILE,
      probe: MOCK_SHARE_S3_PROBE_REQUESTS,
      collection: MOCK_SHARE_S3_COLLECTION_REQUESTS,
    }
  }
  if (endpoint.channel !== 'webdav') return null
  const { level, probedAt } = await endpoint.capability.current()
  return {
    channel: 'webdav',
    level, probedAt,
    perFile: shareWebDavRequestsPerFile(level),
    probe: MOCK_SHARE_WEBDAV_PROBE_REQUESTS,
    collection: MOCK_SHARE_WEBDAV_MKCOL_REQUESTS,
  }
}

/**
 * 能力缓存的复用点，放在本文件而不是装配层，因为「键怎么算」与「档位活多久」是同一件事的两半：
 * 键住在 `mock.share.capability.ts`，生命周期住在这一层，两边各写一半就没人能对账。
 *
 * 按 `shareCapabilityKeyOf` 的读数做键，与缓存文件里那条记录同一个键——于是「换了端点」在这里
 * 表现为换一份实例，「同一个端点换个写法」（少个尾斜杠、多组连续斜杠）表现为复用同一份。
 *
 * 那个 `runtime` 参数是 S-B7 加的两样之一，用途只有一个：让装配层的用例把缓存文件指到系统临时目录。
 * 不传 = 运行期落点，与主进程一模一样；传 = 同一份逻辑换个目录跑，**不是**另一套探测实现。
 * 之所以非开这个口子不可：探测一成功就 `store()` 写盘，落点默认挂在 `userData/mock_share`，
 * 而在用例里那个位置是仓库相对路径——把缓存写进工作树不是「测到了」，是测坏了。
 */
export function createShareCapabilityCache(runtime: MockShareCapabilityRuntime = {}): (credential: MockShareWebDavCredential,
  client: MockShareWebDavClient) => MockShareWebDavCapability {
  const cached = new Map<string, MockShareWebDavCapability>()
  return (credential, client) => {
    const key = shareCapabilityKeyOf(credential, client.base)
    let capability = cached.get(key)
    if (capability == null) {
      capability = createShareWebDavCapability(credential, client, runtime)
      cached.set(key, capability)
    }
    return capability
  }
}
