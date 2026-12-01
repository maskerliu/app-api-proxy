import { MOCK_SHARE_PROBE_BODY, MOCK_SHARE_PROBE_NAMES } from './mock.share.capability'
import type { MockShareDirectoryChannel, MockShareReadResult } from './mock.share'
import { shareDigestOf } from './mock.share'
import type { MockShareS3Client } from './mock.share.s3'
import { assertShareWebDavJsonBody } from './mock.share.webdav'

/**
 * S3 写通道（`MockShareDirectoryChannel` 的第三份实现）。四件事与目录、WebDAV 一一对应：
 * `exists` 换 `HEAD`、`read` 换 `GET`、`write` 换一次 `PUT`、`assertWritable` 换「探针 `PUT` + 尽力 `DELETE`」。
 *
 * 这一档刻意比 WebDAV 少三样东西，少掉的都是 S3 用不上的：
 * ① **没有 `.part` + `MOVE`**：`PUT` 本身就是整对象原子提交，写正式名即可；
 * ② **没有 `MKCOL`**：对象存储没有集合，`scenes/` 只是键前缀；
 * ③ **没有能力缓存/降级**：也就不存在「这次按哪一档算」的读数，请求预算恒为「一个文件一个请求」。
 *
 * `assertWritable` 的 `DELETE` 失败一概咽下：判断写权限的只有那一次 `PUT`，
 * 很多策略只给 `PutObject` 不给 `DeleteObject`，把清理失败升级成「不能备份」是错怪用户。
 */

/** 探针 `PUT` + `DELETE`：与 WebDAV 同数字、同名字表（AC-C-18 只认一处名字表） */
export const MOCK_SHARE_S3_PROBE_REQUESTS = 2
/** 对象存储没有集合，`MKCOL` 那一项恒为 0 */
export const MOCK_SHARE_S3_COLLECTION_REQUESTS = 0
/** 写一个对象就是一个请求 */
export const MOCK_SHARE_S3_REQUESTS_PER_FILE = 1

/** `HEAD` 的 404 正是 `exists` 的答案，是读数而不是失败 */
const EXISTS_AS_DATA = [404]
/** 探针清理时的 404 同样是读数：上一次的探针没落地或已被别的实例清掉 */
const CLEANUP_AS_DATA = [404]

function resultOf(text: string): MockShareReadResult {
  return { text, sha1: shareDigestOf(text), bytes: Buffer.byteLength(text, 'utf8') }
}

export function createShareS3Channel(client: MockShareS3Client): MockShareDirectoryChannel {
  return {
    async exists(name: string): Promise<boolean> {
      // 与 WebDAV 同一条纪律：存在性只由状态码回答，长度与正文一概不取
      const res = await client.request('HEAD', name, { allow: EXISTS_AS_DATA })
      return res.status >= 200 && res.status < 300
    },

    async read(name, options = {}) {
      const res = await client.request('GET', name, {
        // 同一个 404 在两个位置含义相反：清单上列出来的名字读不到是「清单与实际不符」
        listed: options.missing === 'remoteCorrupted',
        signal: options.signal,
      })
      // 2xx 不等于拿到正文：网关的登录页、HTML 错误页都在这一句露形
      assertShareWebDavJsonBody(res.text)
      return resultOf(res.text)
    },

    async assertWritable(): Promise<void> {
      const probe = MOCK_SHARE_PROBE_NAMES[0]
      await client.request('PUT', probe, { body: MOCK_SHARE_PROBE_BODY })
      try {
        await client.request('DELETE', probe, { allow: CLEANUP_AS_DATA })
      } catch {
        // 见文件头：写权限只由上面那一次 `PUT` 证明
      }
    },

    async write(name, text, signal) {
      await client.request('PUT', name, { body: text, signal })
      return resultOf(text)
    },
  }
}
