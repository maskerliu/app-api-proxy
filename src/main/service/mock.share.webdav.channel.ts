import { MockError } from '@shared/mock.errors'
import { MOCK_SHARE_SCENE_DIR } from '@shared/mock.share'
import type { MockShareWebDavCredential } from '@shared/mock.share.credential'
import { abortIfRequested, shareDigestOf } from './mock.share'
import type { MockShareDirectoryChannel, MockShareReadResult } from './mock.share'
import { MOCK_SHARE_PROBE_BODY, MOCK_SHARE_PROBE_NAMES, MOCK_SHARE_WEBDAV_CLEANUP_AS_DATA,
  createShareWebDavCapability, planShareWebDavWrite } from './mock.share.capability'
import type { MockShareWebDavCapability } from './mock.share.capability'
import type { MockShareWebDavClient } from './mock.share.webdav'
import { assertShareWebDavJsonBody } from './mock.share.webdav'

/**
 * WebDAV 写通道（PRD v1.3 Phase B / S-B4，技术设计 §4、§5.3、§11）。
 *
 * 这是 `MockShareDirectoryChannel` 的第二份实现，四件事一一对应：`exists` 换 `HEAD`、`read` 换 `GET`、
 * `write` 换「`PUT` + `MOVE`」、`assertWritable` 换「探针 `PUT` + `DELETE`」。除此之外一行都不该有——
 * 备份执行器、恢复、预览、估算、进度、取消、单任务槽全部只吃这个接口（技术设计 §2 第一条），
 * 所以本文件里若出现「分片」「manifest」「场景」这类词就说明分错了层。
 *
 * 三条决定本文件形状的边界：
 * ① **不新增错误码、不自己翻译状态码**：一切状态码从 `judgeShareWebDavStatus` 出，本文件只决定发哪个方法、
 *    哪几个状态在这一格算读数（`allow`）。
 * ② **档位来自缓存，绝不为这一刻现探**（§5.2 第一条硬规则）：写路径读 `capability.current()`，
 *    探测的请求数整个记在 `测试连接` 名下；`assertWritable` 每次备份都跑，所以它只付 2 个请求。
 * ③ **失败只清自己的中转名，不删任何正式文件**（§4 的 `DELETE` 行 + D1/AC-C-13 的单向删除承诺）。
 *
 * 第四样东西是裁决给的、不是这四件契约里的：`scenes/` 那一枚 `MKCOL`（技术设计 Q-B7 = 候选 ①）。
 * 它是本文件唯一知道远端布局的地方——上面那句「出现『场景』这类词就说明分错了层」到此有一处实名例外，
 * 换来的是「首次备份指向一个空集合时，WebDAV 与目录通道一样一点就有结果」。约束写死在
 * `ensureSceneCollection` 里：一枚固定名、一个实例一次、成败一概不参与判据。
 */

/** `HEAD` 的 404 正是 `exists` 这一问的答案，所以它是读数而不是失败 */
const EXISTS_AS_DATA = [404]

/** 分片所在的那一层集合，与目录通道 `ensureSceneDir` 认的是同一个名字（`scenes/<hex>.json`） */
const SCENE_PREFIX = `${MOCK_SHARE_SCENE_DIR}/`

/**
 * 一次 `assertWritable` 付几个请求：探针 `PUT` + `DELETE`，共用一个名字、与片数无关。
 *
 * 这个数住在本文件而不是住在预算算式里，因为下面 `assertWritable` 那两句就是它的出处；
 * §10 每行末尾那个 `+2` 与云共享弹窗那句「预计 N 个请求」读的是同一个常量。它不参与任何判据，
 * 只被 `test/unit/share-webdav-channel.test.ts` 与真实请求序列对账——改 `assertWritable` 的形状
 * 而没改这里，读数就开始少报。
 */
export const MOCK_SHARE_WEBDAV_PROBE_REQUESTS = 2

/**
 * `MKCOL scenes` 的单价：D-B4 裁的是「一个实例、第一次写分片之前、一枚固定名」，所以它是 1 而不是片数。
 * 与上面那条同样只做读数，不参与判据。
 */
export const MOCK_SHARE_WEBDAV_MKCOL_REQUESTS = 1

/**
 * 读回来与写出去都用这一个形状填 `MockShareReadResult`。
 *
 * `bytes` 取「正文重新按 UTF-8 编码出的字节数」而不是任何链路长度读数（§11「体积读数」禁止信
 * `Content-Length`，而 `HEAD` 那格实测会返 0），与目录通道 `writeOnce` 的返回同式。
 * 这个数只进 manifest 与进度读数，不参与任何正确性判定；校验和一律建立在 `text` 上（§4 的 `GET` 行）。
 */
function resultOf(text: string): MockShareReadResult {
  return { text, sha1: shareDigestOf(text), bytes: Buffer.byteLength(text, 'utf8') }
}

export interface MockShareWebDavChannelRuntime {
  /**
   * 档位来源。缺省现建一份（缓存落 `userData/mock_share/capability.json`）。
   * S-B5 的装配层必须注入**与 `测试连接` 同一份实例**：两份缓存实例各自记一份「本次操作读过的档位」，
   * 自愈写到其中一份里，另一份在下一次备份里照旧按旧档位发请求。
   */
  capability?: MockShareWebDavCapability
}

/**
 * `MOVE` 报了超时之后目标名上是不是已经是我们这一版（§11 的 `MOVE` 行：「超时后必须回读目标名确认真实结果」）。
 *
 * 协议超时与服务器已提交无法区分，假定失败就会把一次已完成的提交报成失败，下一轮备份再写同一个名字——
 * 那才是半包的来源。比对用校验和而不是正文相等，是为了与清单上那把尺同源；
 * 回读本身失败（404、又一次超时）就是「没提交」，返回 false 让调用方把手里那个错误抛出去。
 */
async function shareWebDavCommitted(client: MockShareWebDavClient, target: string, text: string,
  signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await client.request('GET', target, { signal })
    return shareDigestOf(res.text) === shareDigestOf(text)
  } catch (err) {
    // 取消原样上抛：用户按的停止不是「这台端点没提交」的证据
    if (!(err instanceof MockError)) throw err
    return false
  }
}

/**
 * 清掉中转名。两条刻意的宽松：
 * ① 不带 `signal`——取消之后更要扫掉半包，这一步晚一点不影响任何结论；
 * ② 失败一概咽下——清不掉只说明远端多了一个不在清单里的名字，读侧永远看不见它；
 *    把它抛出去会把一次已经落地的提交报成失败，那比残留更坏。
 */
async function dropShareWebDavStaging(client: MockShareWebDavClient, staging: string): Promise<void> {
  try {
    await client.request('DELETE', staging, { allow: MOCK_SHARE_WEBDAV_CLEANUP_AS_DATA })
  } catch {
    // 见上：这一格的两种失败都不改变本次操作的结果
  }
}

export function createShareWebDavChannel(client: MockShareWebDavClient, credential: MockShareWebDavCredential,
  runtime: MockShareWebDavChannelRuntime = {}): MockShareDirectoryChannel {
  const capability = runtime.capability ?? createShareWebDavCapability(credential, client)

  // Q-B7 裁 ①：`scenes/` 是本通道唯一允许创建的集合，也是唯一允许对它发 `MKCOL` 的名字。
  // 「一次」按实例算而不是按文件算：目录通道那句 `mkdir` 在本机免费，在协议层每个请求都要花钱，
  // 照它每次写都问一遍等于把 §10 那本账按片数放大。实例生命周期归 S-B5 装配，装配成「每次备份一份通道」
  // 时这一句就正好读作「每次备份一次」。
  let sceneCollectionAsked = false

  /**
   * 写第一个分片之前把父集合建出来——按 RFC 4918，往不存在的集合里 `PUT` 得到的是 409。
   *
   * `MKCOL` 的成败一概不参与判据，所以这里不是枚举 `allow` 而是把 `MockError` 整个咽下：枚举总有漏的一支，
   * 而漏掉的那一支会把「建不出来」升格成本次操作的结论；502、403、不带尾斜杠时的 301 这些本表没写过的答法
   * 恰恰最容易漏。真有问题时随后那次 `PUT` 会带着同一个状态码走 §6，用户听到的话一句都不少。
   * 取消例外——用户按的停止不是读数（`client.request` 的取消抛的是 `AbortError`，不是 `MockError`）。
   */
  const ensureSceneCollection = async (name: string, signal?: AbortSignal): Promise<void> => {
    if (sceneCollectionAsked || !name.startsWith(SCENE_PREFIX)) return
    sceneCollectionAsked = true
    try {
      await client.request('MKCOL', MOCK_SHARE_SCENE_DIR, { signal })
    } catch (err) {
      if (!(err instanceof MockError)) throw err
    }
  }

  return {
    async exists(name: string): Promise<boolean> {
      // 只看状态码，正文与长度一概不取：结论 4 那句「坚果云 `HEAD` 的 `Content-Length` 返 0」是第三方报告、
      // 本机未复测，所以长度在这里连当线索都不配，存在性只由状态码回答。
      // 405/501 不咽成 `false`：那台端点压根不答 `HEAD`，读成「清单上这个名字不在」会让恢复链路
      // 报「分片缺失」，而实情是「这个客户端问不出答案」。今天 `exists` 在四条链上一个调用方都没有
      // （寻址全靠 manifest），所以这条选择落在界面上的概率是零，但接口是四种通道共用的，写死在这里便宜。
      const res = await client.request('HEAD', name, { allow: EXISTS_AS_DATA })
      return res.status >= 200 && res.status < 300
    },

    async read(name, options = {}) {
      const res = await client.request('GET', name, {
        // `missing` 在这条链上只有两种读数，而传 `'remoteCorrupted'` 的那一处（`readShareVerified`）
        // 恰好就是「这个名字是清单列出来的」——同一个 404 在两个位置含义相反，§6 的 404 行为什么要带 `listed`
        listed: options.missing === 'remoteCorrupted',
        signal: options.signal,
      })
      // 2xx 不等于拿到正文：登录墙、反代错误页、被换成 HTML 的分享页都在这一句露形（§6 最后一行）
      assertShareWebDavJsonBody(res.text)
      return resultOf(res.text)
    },

    /**
     * 契约里 `assertWritable` 的 `stage` 入参在这一档不参与 detail：目录侧的证据是 errno（`EROFS`/`ENOSPC`），
     * WebDAV 侧的是状态码，两处不同源（§6 那张表里没有「阶段」这一列）。签名照接口留着，不传也不影响读数。
     */
    async assertWritable(): Promise<void> {
      // 「这台端点此刻肯不肯写」与「这台端点能不能改名」不是同一问。这一句每次备份都跑
      // （`backupMockScenesToShare` 第一句就是它），而 §5.2 第一条硬规则写死普通备份一次都不为档位现探：
      // 复用 `capability.probe()` 等于每次备份付 7～10 个请求，§10 那本账当场作废。
      // 所以这里只发探针的一对 `PUT` + `DELETE`（2 个请求），名字仍取同一张表（AC-C-18 只认一处名字表），
      // 且不发 `OPTIONS`——§4 那行说得很清楚，它「不参与读写路径」。
      const probe = MOCK_SHARE_PROBE_NAMES[0]
      await client.request('PUT', probe, { body: MOCK_SHARE_PROBE_BODY })
      await client.request('DELETE', probe, { allow: MOCK_SHARE_WEBDAV_CLEANUP_AS_DATA })
    },

    async write(name, text, signal) {
      const { level } = await capability.current()
      const plan = planShareWebDavWrite(level, name)
      abortIfRequested(signal)
      // 放在两个分支之前而不是各写一次：L3 那条直写正式名的路同样落在 `scenes/` 里，缺集合时它撞的是同一个 409
      await ensureSceneCollection(name, signal)
      if (plan.staging == null) {
        // L3：直写正式名，一个请求。失败路径上一句 `DELETE` 都不发——那一档没有 `.part` 概念，
        // 多发的那次删除问的可能是别人的名字；那一档的防线在读侧（sha1 拒读），不在这里。
        await client.request('PUT', name, { body: text, signal })
        return resultOf(text)
      }
      const staging = plan.staging
      let committed = false
      try {
        await client.request('PUT', staging, { body: text, signal })
        // 取消点放在提交之前：过了 `MOVE` 这一步远端就正式换版，「取消」不该有第三种结果（与 `writeOnce` 同一位置）
        abortIfRequested(signal)
        try {
          // `Overwrite: T` 是显式的：默认值也是 T，但探测那一档专门测过「这台端点答不答 `F`」，
          // 这里要的是「覆盖而不是拒绝」，不该留给默认值去表达
          await client.request('MOVE', staging, { destination: name, overwrite: 'T', signal })
          committed = true
        } catch (err) {
          if (!(err instanceof MockError)) throw err
          if (err.code === 'remoteUnreachable'
            && await shareWebDavCommitted(client, name, text, signal)) {
            committed = true
          } else {
            // 矛盾自愈（AC-C-19）：缓存说这台能 `MOVE`、实际回了 405/501，才重探并按新档位行事。
            // 重探之后确实是 L3 就改用直写——那次 `PUT` 用的是同一个 `text`，写失败照常抛出，
            // 而中转名仍在 `finally` 里扫掉。
            const healed = await capability.reconcile(err, 'MOVE', signal)
            if (healed != null && planShareWebDavWrite(healed.level, name).staging == null) {
              await client.request('PUT', name, { body: text, signal })
              return resultOf(text)
            }
            throw err
          }
        }
        return resultOf(text)
      } finally {
        // 只在「这次没落地」时扫中转名：成功路径上 `MOVE` 已经把它吃掉了，多发一次 `DELETE` 是白花的请求，
        // 而 §10 那本账按 L1 = 2 请求/文件算。回读判定为已成功的那一支同样不扫——那一刻 `MOVE` 其实做完了，
        // 万一它没做完，留下的也只是个不在清单里的名字。
        if (!committed) await dropShareWebDavStaging(client, staging)
      }
    },
  }
}
