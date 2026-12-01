import { inject, injectable } from 'inversify'
import 'reflect-metadata'
import type { MockPackImportOptions, MockPackImportResult, MockPackPreviewOptions, MockPackPreviewResult } from '@shared/mock.pack'
import type {
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult, MockShareCheckResult,
  MockShareConfig, MockShareRemoteOverview,
} from '@shared/mock.share'
import { IOC_TYPES } from '../constants'
import { cancelShareBackup, estimateShareBackup, readShareRemoteOverview, readShareUrlPack, restoreShareScenes, runShareBackup, shareBackupProgress } from './mock.share'
import { createShareCapabilityCache, resolveShareChannel, shareEndpointDirectory,
  shareEndpointWriteCost } from './mock.share.channel'
import type { MockShareEndpoint } from './mock.share.channel'
import type { MockShareCredentialStore } from './mock.share.credential'
import { CommonService } from './common.service'
import type { MockPackWriteSource } from './mock.pack.service'
import { MockPackService } from './mock.pack.service'

/**
 * 云共享的装配层（PRD C1–C4 / S-A6，Phase B 的 S-B5）：把「配置 → 通道 → 执行器 → 结果」串起来，本身没有逻辑。
 *
 * 唯一算得上决定的地方是恢复落库走 `MockPackService`：那一层的 `withImportTask` 就是 11.1
 * 「与导入互斥」的落点，绕过去自己调 `importMockPack` 等于把云恢复放到那把锁的外面。
 *
 * 第二样是这一批加的：**这一层不再自己选通道**。Phase A 在这里散着三处 `config.channel === '...'`，
 * 第四档进来必然有一处把 WebDAV 说成「你没开」（技术设计 §2 那行、RK-B2），所以现在只剩
 * `endpoint()` 一句把配置交给 `resolveShareChannel`，本文件对通道名的字面认知只有 `'url'` 一个——
 * 而且它是判别联合上的一次收窄，不是分支表：`webdav` 想冒充 `dir` 在这一层没有语法位置。
 */
@injectable()
export class MockShareService {

  @inject(IOC_TYPES.MockRepo)
  private mockRepo: MockPackWriteSource
  @inject(IOC_TYPES.CommonService)
  private commonService: CommonService
  @inject(IOC_TYPES.MockPackService)
  private mockPackService: MockPackService
  @inject(IOC_TYPES.MockShareCredentialStore)
  private credentialStore: MockShareCredentialStore

  /**
   * 端点身份 → 能力缓存实例，随本服务一份（inversify 默认单例；`IocContainer.ts` 那句
   * 「单例是这条分支的前提」为凭据存储立，这一份的前提是同一条）。
   *
   * 为什么不能每次调用现建：缓存实例里记着「本次操作读过的档位」，两份实例各记一份时，
   * `测试连接` 探出来的新档位只清得掉自己那一份的记忆，写路径手里那份照旧按旧档位发请求
   * （技术设计 §5.2 第一条硬规则的装配侧）。S-B7 的 `测试连接` 探能力时**必须复用这一句**，
   * 不要再 `createShareWebDavCapability` 一次。
   */
  private capabilityOf = createShareCapabilityCache()

  /** 缺省即关闭：配置文件里没这一段时不新建通道，也就不产生任何对外请求（C6） */
  private config(): MockShareConfig {
    return this.commonService.serverConfig.mockShare ?? { channel: 'off' }
  }

  /**
   * 唯一一处选通道。
   *
   * 通道对象**每次调用新建一份**，这一句同时定死了 D-B4 那枚 `MKCOL` 在用户那边的读法：
   * 「一个实例只问一次」＝「每次备份问一次」，与 §10 那本账每行都 +1 个请求的写法对得上。
   * 缓存实例反而不跟着新建——它按端点身份活在整个会话里，理由见上面那条注释。
   */
  private endpoint(): Promise<MockShareEndpoint> {
    return resolveShareChannel(this.config(), {
      credential: () => this.credentialStore.require('webdav'),
      s3Credential: () => this.credentialStore.require('s3'),
      capabilityOf: this.capabilityOf,
    })
  }

  async check(): Promise<MockShareCheckResult> {
    const endpoint = await this.endpoint()
    if (endpoint.channel === 'url') {
      // 订阅那边没有清单可探，能说的只有「这个地址答了，认得出是包正文，这么大」。
      // 代价是把整个包取回来一次——与「读取并预览」同量，本期不为此另造一套只探不回的形状（已登记）。
      const payload = await readShareUrlPack(endpoint.url)
      return { channel: 'url', bytes: payload.bytes }
    }
    // `unbackedAsEmpty` 对协议通道（WebDAV / S3）开：这两档的测试连接要探能力或空桶，
    // 而「这个位置还没备份过」恰恰是唯一会去点它的时刻——拦在那里就等于界面那句「点「测试连接」可探一次」兑现不了。
    // 目录档没有档位要探，同一个 404 维持原读数（那句「备份目录不存在…重新选择」在那一档有对应动作）
    const overview = await readShareRemoteOverview(endpoint.directory, undefined,
      { unbackedAsEmpty: endpoint.channel === 'webdav' || endpoint.channel === 's3' })
    // `channel` 报的是配置里那一档而不是这里写死的 `dir`：`webdav` 那档的测试连接若回一句 `dir`，
    // 界面那句「远端是什么」就是假的，而这条回执是唯一来源
    const result: MockShareCheckResult = {
      channel: endpoint.channel,
      bytes: overview.bytes,
      scenes: overview.scenes.length,
      records: overview.records,
    }
    if (overview.createdAt != null) result.createdAt = overview.createdAt
    if (overview.device != null) result.device = overview.device
    // `测试连接` 是本期唯一一处「为这一刻现探」（技术设计 §5.2 第一条硬规则的另一半、§9、§10 那一行
    // 「1 GET + 7～10 探测」）：普通备份路径一次都不许走到这里，所以 `probe()` 只出现在这一句。
    // 顺序放在清单读完之后：401 那种「根本没谈成」的情形下没有档位可报，硬探只会多七个请求。
    // 用的必须是 `endpoint.capability`——装配层那一份按端点身份复用的实例；自己 `createShareWebDavCapability`
    // 一次等于把探测结论存进一份没人读的缓存，写路径下回照旧按默认档发请求（§8 给 S-B7 留的那条硬要求）。
    if (endpoint.channel === 'webdav') result.capability = await endpoint.capability.probe()
    return result
  }

  async estimate(): Promise<MockShareBackupEstimate> {
    const endpoint = await this.endpoint()
    // 通道与成本尺出自同一次装配、同一份能力缓存：各读一次的话，「预计几个请求」与真写出去的发数
    // 可能按两个档位报价，而这一格的用途正是让用户在点「开始备份」之前相信那个数
    const cost = await shareEndpointWriteCost(endpoint)
    return estimateShareBackup(this.mockRepo, shareEndpointDirectory(endpoint), cost)
  }

  /**
   * 备份。跑完顺手带一次 `current()`，为的是技术设计 §9 那一格「档位与实际矛盾（触发自愈）」：
   * 重探成功后界面那行读数要**自己**更新，而不是等用户再点一次测试连接。
   *
   * 这里刻意用 `current()` 而不是 `probe()`——它是缓存里现成的答案，一个请求都不发（§5.2 第一条硬规则
   * 管的就是这条路径：把 7～10 个探测请求记到备份名下，§10 那本账当场作废）。写路径的自愈已经把新档位
   * 落进同一份缓存（同一次装配、同一个 `capabilityOf`），所以这一句读到的就是改过之后的值。
   */
  async backup(onProgress?: (progress: MockShareBackupProgress) => void): Promise<MockShareBackupResult> {
    const endpoint = await this.endpoint()
    const result = await runShareBackup(this.mockRepo, shareEndpointDirectory(endpoint), onProgress)
    if (endpoint.channel === 'webdav') result.capability = await endpoint.capability.current()
    return result
  }

  cancel(): boolean {
    return cancelShareBackup()
  }

  /** 进度读数：渲染层重新挂载时用它接回一个正在跑的任务，不必等下一次推送 */
  progress(): MockShareBackupProgress | null {
    return shareBackupProgress()
  }

  async overview(): Promise<MockShareRemoteOverview> {
    return readShareRemoteOverview(shareEndpointDirectory(await this.endpoint()))
  }

  /**
   * 恢复的正文：订阅通道没有场景可勾，一次取回一个包；目录与 WebDAV 通道按勾选的 key 在读侧合并成一个包（C3-6）。
   * 文本在这里只在主进程手里过一遍，交给渲染层的是预览结果或导入结果——和导出反方向的同一条理由。
   */
  private async packText(keys: string[]): Promise<string> {
    const endpoint = await this.endpoint()
    if (endpoint.channel === 'url') return (await readShareUrlPack(endpoint.url)).text
    return (await restoreShareScenes(endpoint.directory, keys)).text
  }

  /** 预览不落库（C3-1 / C4-5）：闸门与计数口径全沿用 R4，这里不解释包内容 */
  async preview(keys: string[], options: MockPackPreviewOptions): Promise<MockPackPreviewResult> {
    return this.mockPackService.preview(await this.packText(keys), options)
  }

  async import(keys: string[], options: MockPackImportOptions): Promise<MockPackImportResult> {
    return this.mockPackService.import(await this.packText(keys), options)
  }
}
