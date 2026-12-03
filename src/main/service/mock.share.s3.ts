import { createHash, createHmac } from 'node:crypto'
import { MockError } from '@shared/mock.errors'
import type { MockShareCode } from '@shared/mock.errors'
import {
  MOCK_SHARE_GET_RETRIES, MOCK_SHARE_MAX_FILE_BYTES, shareErrorDetailOf,
} from '@shared/mock.share'
import type { MockShareStage } from '@shared/mock.share'
import type { MockShareS3Credential } from '@shared/mock.share.credential'
import { abortIfRequested, shareAbortError } from './mock.share'
import { defaultShareWebDavTransport as defaultShareNetTransport,
  toShareWebDavError as toShareNetError } from './mock.share.webdav'

/**
 * S3 兼容对象存储客户端（SigV4）。这一层的职责与 `mock.share.webdav.ts` 对齐：
 * **拼 URL、发请求、翻译状态码、把签名头对上**；「备份一个场景要发几个请求」不在这一层。
 *
 * 三条与 WebDAV 不同的前提，决定了本文件为什么这么短：
 * ① `PUT` 在 S3 上是**整对象原子提交**：没有 `.part` + `MOVE`，也没有「档位」这一说，
 *    所以不存在能力探测与降级那套缓存——一个对象一次 `PUT` 就是全部写入语义。
 * ② 没有集合：`scenes/` 只是键前缀的一部分，`PUT` 会自动让前缀「存在」，不发 `MKCOL`。
 * ③ 寻址只靠清单：`HEAD` 只用于 `exists`，调试与恢复都不列举桶（不要求 `ListBucket` 权限）。
 *
 * 传输层继续用 Electron `net`：与 WebDAV 同一条代理与超时约束，直接复用那份实现，
 * 不为了协议名不同再抄一遍 `net` 的四条实测坑（§4.1）。
 */

export const MOCK_SHARE_S3_METHODS = ['GET', 'HEAD', 'PUT', 'DELETE'] as const
export type MockShareS3Method = typeof MOCK_SHARE_S3_METHODS[number]

const READ_ONLY_METHODS: readonly MockShareS3Method[] = ['GET', 'HEAD']

/** 退避基数与另外两条链路同一套：第 n 次重试等 250ms × 2ⁿ */
const MOCK_SHARE_S3_RETRY_BASE_MS = 250

export interface MockShareS3Request {
  method: MockShareS3Method
  url: string
  headers: Record<string, string>
  body?: string
}

export interface MockShareS3Response {
  status: number
  headers: Record<string, string>
  text: string
}

/** 与 `MockShareWebDavTransport` 同形：用例替掉它就够，不必真起一台 S3 */
export type MockShareS3Transport = (request: MockShareS3Request,
  options: { signal?: AbortSignal; maxBytes: number }) => Promise<MockShareS3Response>

export interface MockShareS3Runtime {
  transport?: MockShareS3Transport
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** 当前时刻：用例把签名时间钉死，才能拿 AWS 的示例向量对账 */
  now?: () => Date
}

/** 端点坐标（配置面那几格）：秘密只在 `MockShareS3Credential` 里 */
export interface MockShareS3Config {
  endpoint: string
  region: string
  bucket: string
  prefix?: string
  forcePathStyle?: boolean
}

/**
 * 端点规范化：只认 http/https，去掉末尾斜杠、query 与 fragment。
 * 路径保留（有些自建网关把 S3 API 挂在 `/s3` 之下）；不在这里编码——那段由 `URL` 自己处理。
 */
export function normalizeShareS3Endpoint(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(String(raw ?? '').trim())
  } catch {
    // 不回显地址本身：端点可能带账号身份，而 detail 会原样摊到界面上
    throw new MockError('remotePathMissing', shareErrorDetailOf('list', 'endpoint unparseable'))
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new MockError('remotePathMissing', shareErrorDetailOf('list', `scheme=${parsed.protocol}`))
  }
  parsed.hash = ''
  parsed.search = ''
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  return parsed
}

/** RFC 3986 的路径段编码：`encodeURIComponent` 不肯编的那几个（`!'()*`）S3 的规范串要求编 */
function encodeS3Segment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeS3KeyPath(key: string): string {
  return key.split('/').filter((segment) => segment !== '').map(encodeS3Segment).join('/')
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function hmac(key: Buffer | string, text: string): Buffer {
  // `Buffer` 在这版类型里与 `BinaryLike` 的 `ArrayBufferLike` 不兼容（与凭据写入那处同一个坑），
  // 复制一次成 `Uint8Array` 即可；签名键只有 32 字节，不构成代价。
  const material = typeof key === 'string' ? key : new Uint8Array(key)
  return createHmac('sha256', material).update(text, 'utf8').digest()
}

function s3AmzDateOf(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '').slice(0, 15) + 'Z'
}

/**
 * `Authorization` 头（AWS Signature Version 4）。签名只覆盖 `host`、`x-amz-content-sha256`、
 * `x-amz-date` 三个头——把 `content-type` 之类也签进来会让调用方每加一个头都得回来改这里。
 *
 * `host` 只进规范串、不写成请求头：Chromium 的受限头列表里有它，手工设置会让请求根本发不出去（§4.1 ③）。
 */
export function signShareS3Request(input: {
  method: MockShareS3Method
  url: URL
  region: string
  credential: MockShareS3Credential
  amzDate: string
  payload: string
}): { headers: Record<string, string>; canonicalRequest: string; signature: string } {
  const canonicalUri = input.url.pathname === '' ? '/' : input.url.pathname
  const payloadHash = sha256Hex(input.payload)
  const canonicalHeaders = `host:${input.url.host}\n`
    + `x-amz-content-sha256:${payloadHash}\n`
    + `x-amz-date:${input.amzDate}\n`
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date'
  const canonicalRequest = [
    input.method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash,
  ].join('\n')
  const dateStamp = input.amzDate.slice(0, 8)
  const scope = `${dateStamp}/${input.region}/s3/aws4_request`
  const stringToSign = `AWS4-HMAC-SHA256\n${input.amzDate}\n${scope}\n${sha256Hex(canonicalRequest)}`
  const kDate = hmac(`AWS4${input.credential.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, input.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = hmac(kSigning, stringToSign).toString('hex')
  return {
    canonicalRequest,
    signature,
    headers: {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': input.amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${input.credential.accessKeyId}/${scope}, `
        + `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  }
}

/** 错误响应里的 `<Code>`：404 的两种含义、400 的区域写错，都靠它分开 */
export function parseShareS3ErrorCode(text: string): string | null {
  const matched = /<Code>\s*([^<\s]+)\s*<\/Code>/.exec(String(text ?? ''))
  return matched == null ? null : matched[1]
}

export interface MockShareS3JudgeContext {
  method: MockShareS3Method
  stage: MockShareStage
  headers: Record<string, string>
  body?: string
  listed?: boolean
  name?: string
}

/**
 * 状态码 → 错误码的唯一一处翻译。与 `judgeShareWebDavStatus` 同一套码，差别只在 S3 的答法：
 * 403 一律是签名/权限（`auth=sigv4`），404 要分「桶不存在」与「键不存在」，
 * 301/400 多半是 region 填错，503 要带出 `Retry-After`。
 */
export function judgeShareS3Status(status: number, ctx: MockShareS3JudgeContext): MockError | null {
  if (status >= 200 && status < 300) return null
  let code: MockShareCode
  let evidence: string
  if (status === 403) {
    code = 'remoteForbidden'
    evidence = 'auth=sigv4'
  } else if (status === 404) {
    // 只有 404 需要区分「桶不存在」与「键不存在」：403 的正文常是网关登录页，不必整篇扫一遍
    if (parseShareS3ErrorCode(ctx.body ?? '') === 'NoSuchBucket') {
      code = 'remotePathMissing'
      evidence = 'status=404 bucket'
    } else {
      // 清单列出来的名字读不到 = 清单与实际不符；没列出来的 = 这里确实还没有备份
      code = ctx.listed ? 'remoteCorrupted' : 'remoteNotFound'
      evidence = ctx.name == null ? 'status=404' : `name=${ctx.name}`
    }
  } else if (status === 301 || status === 400) {
    // 301 是「桶在另一个 region」；400 的几种（AuthorizationHeaderMalformed / PermanentRedirect）
    // 同样指向端点或区域填错，归「路径不对」比归「连不上」更能把用户引去改配置
    code = 'remotePathMissing'
    evidence = `status=${status} region`
  } else if (status === 405 || status === 501) {
    code = 'remoteWriteFailed'
    evidence = `method=${ctx.method} status=${status}`
  } else if (status === 429 || status === 503) {
    code = 'remoteUnreachable'
    const retry = Number.parseInt(ctx.headers['retry-after'] ?? '', 10)
    evidence = Number.isFinite(retry) ? `status=${status} retry=${retry}` : `status=${status}`
  } else if (status >= 500) {
    code = 'remoteUnreachable'
    evidence = `status=${status}`
  } else {
    code = 'remoteShapeUnknown'
    evidence = `status=${status}`
  }
  return new MockError(code, shareErrorDetailOf(ctx.stage, evidence))
}

export interface MockShareS3RequestOptions {
  body?: string
  headers?: Record<string, string>
  listed?: boolean
  stage?: MockShareStage
  allow?: number[]
  maxBytes?: number
  signal?: AbortSignal
}

export interface MockShareS3Client {
  /** 只用于 detail 与日志的端点读数，不参与再拼接 */
  base: string
  urlOf(name: string): string
  request(method: MockShareS3Method, name: string, options?: MockShareS3RequestOptions):
    Promise<MockShareS3Response>
}

/**
 * 一台端点 + 一个桶 + 一段前缀一个客户端。签名素材从凭据现算，`secretAccessKey` 不进任何缓存对象。
 *
 * 默认 **path-style**（`endpoint/bucket/key`）：R2 与 MinIO 都只认这种写法，而 AWS 两条都通。
 * `forcePathStyle: false` 时才切 virtual-hosted（`bucket.endpoint/key`），留给明确知道自己在做什么的 AWS 用户。
 */
export function createShareS3Client(config: MockShareS3Config, credential: MockShareS3Credential,
  runtime: MockShareS3Runtime = {}): MockShareS3Client {
  const endpoint = normalizeShareS3Endpoint(config.endpoint)
  const basePath = endpoint.pathname === '/' ? '' : endpoint.pathname
  const bucket = String(config.bucket ?? '').trim()
  const prefix = String(config.prefix ?? '').trim().replace(/^\/+|\/+$/g, '')
  const pathStyle = config.forcePathStyle !== false
  const transport = runtime.transport ?? defaultShareNetTransport
  const wait = runtime.wait ?? waitShareS3Retry
  const now = runtime.now ?? (() => new Date())
  const base = `${endpoint.origin}${basePath}`

  const bucketPath = `${basePath}/${encodeS3Segment(bucket)}`

  const urlOf = (name: string): string => {
    const key = prefix === '' ? String(name ?? '') : `${prefix}/${String(name ?? '')}`
    const encodedKey = encodeS3KeyPath(key)
    if (pathStyle) {
      return encodedKey === '' ? `${endpoint.origin}${bucketPath}/` : `${endpoint.origin}${bucketPath}/${encodedKey}`
    }
    const host = `${bucket}.${endpoint.host}`
    return encodedKey === '' ? `${endpoint.protocol}//${host}${basePath}/` : `${endpoint.protocol}//${host}${basePath}/${encodedKey}`
  }

  return {
    base,
    urlOf,
    async request(method, name, options: MockShareS3RequestOptions = {}): Promise<MockShareS3Response> {
      const stage = options.stage ?? (READ_ONLY_METHODS.includes(method) ? 'read' : 'write')
      const signal = options.signal
      const maxBytes = options.maxBytes ?? MOCK_SHARE_MAX_FILE_BYTES
      const body = options.body
      const url = new URL(urlOf(name))
      // URL 在重试之间不变，序列化一次即可，不必每轮回调都重算
      const urlText = url.toString()
      const signed = signShareS3Request({
        method, url, region: config.region, credential, amzDate: s3AmzDateOf(now()), payload: body ?? '',
      })
      const headers = { ...signed.headers, ...options.headers }
      let attempt = 0
      for (;;) {
        abortIfRequested(signal)
        let res: MockShareS3Response | null = null
        let failure: MockError | null = null
        try {
          res = await transport({ method, url: urlText, headers, body }, { signal, maxBytes })
          if (options.allow?.includes(res.status)) return res
          failure = judgeShareS3Status(res.status,
            { method, stage, headers: res.headers, body: res.text, listed: options.listed, name })
        } catch (err) {
          failure = toShareNetError(err, signal)
        }
        if (failure == null) {
          if (res == null) continue
          return res
        }
        // 写侧一次都不自动重试（与 WebDAV 同一条纪律）；只有幂等的 GET/HEAD 退避
        if (failure.code !== 'remoteUnreachable' || !READ_ONLY_METHODS.includes(method)
          || attempt >= MOCK_SHARE_GET_RETRIES) throw failure
        await wait(MOCK_SHARE_S3_RETRY_BASE_MS * 2 ** attempt, signal)
        attempt += 1
      }
    },
  }
}

/** 与 `waitShareWebDavRetry` 同形：取消要在退避里立刻醒 */
function waitShareS3Retry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(shareAbortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(shareAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
