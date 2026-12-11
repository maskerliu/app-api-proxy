import { net } from 'electron'
import { MockError } from '@shared/mock.errors'
import type { MockShareCode } from '@shared/mock.errors'
import {
  MOCK_SHARE_CONNECT_TIMEOUT, MOCK_SHARE_GET_RETRIES, MOCK_SHARE_MAX_FILE_BYTES,
  MOCK_SHARE_MAX_REDIRECTS, MOCK_SHARE_READ_TIMEOUT, shareErrorDetailOf,
} from '@shared/mock.share'
import type { MockShareStage } from '@shared/mock.share'
import type { MockShareWebDavCredential } from '@shared/mock.share.credential'
import { abortIfRequested, shareAbortError, toShareError } from './mock.share'

/**
 * WebDAV 协议客户端（PRD v1.3 Phase B / S-B2，技术设计 §4、§6）。
 *
 * 这一层只管四件事：**把名字拼成 URL、把请求发出去、把状态码翻译成错误码、把认证头对上**。
 * 「备份一个场景要发几个请求、`.part` 提交到哪个名字」不在这里——那是通道（S-B4）与降级档位（S-B3）的事；
 * 反过来，通道也不许自己 `throw new MockError`，一切状态码从 `judgeShareWebDavStatus` 出（技术设计 §6 的一处收口）。
 *
 * 传输层选 Electron 内置 `net` 而不是 axios：只有前者在 https 目标过 http 代理时真发 CONNECT 隧道，
 * 而 `net` 没有的那三样（超时、`redirect: 'manual'` 的用法、`Content-Length` 是受限头）全部在 §4.1 有实测读数，
 * 本文件的对应处都按那张表写，改动前先回去看读数而不是回去猜。
 */

/**
 * 方法集最小面（技术设计 §4 那张表的逐行落地）。
 * `COPY` / `LOCK` 仍在类型里就不存在：`LOCK` 一旦能用，「别的客户端刚写过」就会从一次可见的 412
 * 变成一把我们不会释放的锁。`MKCOL` 于 Q-B7 裁决后进入方法集，但它是一枚固定名的例外而不是通用能力：
 * 只有我们自己布局里的 `scenes/` 允许创建（`mock.share.webdav.channel.ts` 的 `ensureSceneCollection`），
 * C1-2「不自动创建」拦的是用户填的根地址，那一条没有因此变弱。
 * `PROPFIND` 只在类型里存在是因为能力探测要问它（§5.1 第四行），读路径一条都不用它（清单驱动）。
 */
export const MOCK_SHARE_WEBDAV_METHODS = ['GET', 'HEAD', 'PUT', 'MOVE', 'DELETE', 'MKCOL', 'OPTIONS',
  'PROPFIND'] as const
export type MockShareWebDavMethod = typeof MOCK_SHARE_WEBDAV_METHODS[number]

/**
 * 不改变远端状态的那四个方法，两个用途共用同一把判据：
 * ① 只有它们可以退避重试（PRD §7.2「本期没有远端自动重试写」在 Phase B 继续成立）；
 * ② 它们失败的 detail 说的是「读不出来」（`stage=read`），其余是「写不进去」（`stage=write`）。
 */
const READ_ONLY_METHODS: readonly MockShareWebDavMethod[] = ['GET', 'HEAD', 'OPTIONS', 'PROPFIND']

/** 退避基数与 URL 订阅同一套：第 n 次重试等 250ms × 2ⁿ */
const MOCK_SHARE_WEBDAV_RETRY_BASE_MS = 250

export interface MockShareWebDavRequest {
  method: MockShareWebDavMethod
  /** 已经规范化并编好码的完整 URL：传输层不参与拼路径，否则「分段各编码一次」这条会在第二处被破坏 */
  url: string
  headers: Record<string, string>
  body?: string
}

export interface MockShareWebDavResponse {
  status: number
  /** 键一律小写：头名大小写不敏感，而 `www-authenticate` 读不到就会把 Digest 报成「密码错」 */
  headers: Record<string, string>
  /** 没有正文的方法（`HEAD`、`OPTIONS`、204）给空串而不是 undefined，判定侧不用再分两种空 */
  text: string
}

/**
 * 传输层的最小面，形态照 `MockShareUrlGet`：用例替掉它就能把状态码、头、正文喂成确定值而不必真起一台服务器。
 * `maxBytes` 一并交出去是刻意的——超限要在链路上断掉，不是整个正文先进内存再判（§4.1 实测在 327,673 字节处断流）。
 */
export type MockShareWebDavTransport = (request: MockShareWebDavRequest,
  options: { signal?: AbortSignal; maxBytes: number }) => Promise<MockShareWebDavResponse>

export interface MockShareWebDavRuntime {
  transport?: MockShareWebDavTransport
  /** 退避等待：默认 `setTimeout`，用例注入替身，免得为了数重试次数真等几秒 */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * 集合基址规范化（技术设计 §4 末段）。
 *
 * 这里**推翻**了 PRD §9.2「原样使用用户输入的 URL，不做二次编码」那条裁决的适用范围，理由要说清：
 * 那条是为订阅地址定的——整串 query 与百分号编码由服务商给出，二次编码是这类功能最常见的 404 原因。
 * 而 WebDAV 这里用户填的是**集合基址**：少一个尾斜杠就是把集合当资源取（`Depth: 1` 与 `GET` 的语义都会变），
 * 多一个斜杠拼出来的名字就带空段。两种输入两种语义，不是两套互相矛盾的规矩。
 *
 * query 原样带着走（不解释、不重编码），fragment 丢掉——它在 HTTP 请求里本来就不上线，留着只会让人以为远端有个锚点。
 */
export function normalizeShareWebDavBase(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(String(raw ?? '').trim())
  } catch {
    // 不回显地址本身：基址里可能带账号身份，而 detail 会原样摊到界面上
    throw new MockError('remotePathMissing', shareErrorDetailOf('list', 'url unparseable'))
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new MockError('remotePathMissing', shareErrorDetailOf('list', `scheme=${parsed.protocol}`))
  }
  // 带 user:pass@ 的地址一律拒绝：凭据只走凭据存储，不进 URL、日志与错误 detail
  if (parsed.username !== '' || parsed.password !== '') {
    throw new MockError('remoteUrlInvalid', shareErrorDetailOf('list', 'url userinfo'))
  }
  const path = parsed.pathname.split('/')
    // 折叠连续斜杠与丢掉空段：`//dav//AppApiProxy//` 与 `//dav/AppApiProxy/` 指的是同一个集合
    .filter((segment, index) => index === 0 || segment !== '')
    .map(encodeShareWebDavSegment)
    .join('/')
  parsed.pathname = path === '' ? '/' : path
  // 尾斜杠补在 pathname 上而不是整串末尾：`?token=` 那种带 query 的基址补到末尾就成了坏 URL
  if (!parsed.pathname.endsWith('/')) parsed.pathname = `${parsed.pathname}/`
  parsed.hash = ''
  return parsed.toString()
}

/**
 * 拼一个远端名字。`name` 用的是我们自己的相对形态（`index.json`、`scenes/<hex>.json`、`.part`），
 * 里面本来就有 `/`，所以先按 `/` 拆开再逐段编码——整串 `encodeURIComponent` 会把分隔符也编掉。
 */
export function joinShareWebDavUrl(base: string, name: string): string {
  const url = new URL(normalizeShareWebDavBase(base))
  const segments = String(name ?? '').split('/').filter((segment) => segment !== '')
  // `URL` 的 pathname setter 认已编好码的串，不再二次编码；`?` 与 `#` 在上面已被逐段编码掉，
  // 所以名字里带这两个字符的场景（网盘允许）不会把 query 或 fragment 拼进路径
  url.pathname = `${url.pathname}${segments.map(encodeShareWebDavSegment).join('/')}`
  return url.toString()
}

/**
 * 分段各编码一次，且**认出已经编码过的三元组**：网盘默认目录名常是中文（要补编码），
 * 而用户从地址栏粘回来的 `%20` 再编一次就变成 `%2520`（那就真 404 了）。
 * 代理对按整段交给 `encodeURIComponent`，逐码点循环会把 emoji 劈成两个孤立代理项而抛 URIError。
 */
function encodeShareWebDavSegment(segment: string): string {
  return segment
    .split(/(%[0-9a-fA-F]{2})/)
    .map((part) => /^%[0-9a-fA-F]{2}$/.test(part) ? part.toUpperCase() : encodeURIComponent(part))
    .join('')
}

/** 401 的出处只有三种，加上「答了 401 却没给 challenge」这第四种；混成一格就少了「该换哪种口令」这条线索 */
export type MockShareWebDavAuth = 'basic' | 'digest' | 'other' | 'none'

export function parseShareWebDavAuth(challenge: string | undefined): MockShareWebDavAuth {
  const text = String(challenge ?? '').trim()
  if (text === '') return 'none'
  const scheme = text.split(/\s/, 1)[0].toLowerCase()
  if (scheme === 'basic') return 'basic'
  if (scheme === 'digest') return 'digest'
  return 'other'
}

/** Basic 的素材按 UTF-8：坚果云这类端点的账号常是邮箱，个别网盘还允许中文用户名 */
export function shareWebDavBasicHeaderOf(username: string, secret: string): string {
  return `Basic ${Buffer.from(`${username}:${secret}`, 'utf8').toString('base64')}`
}

export interface MockShareWebDavJudgeContext {
  method: MockShareWebDavMethod
  stage: MockShareStage
  headers: Record<string, string>
  /**
   * 这个名字是清单里列出来的吗？同一个 404 在两个位置含义相反：
   * `index.json` 读不到是「这里还没有备份」（`remoteNotFound`），清单列出的分片读不到是「清单与实际不符」（`remoteCorrupted`）。
   * 与目录通道 `MockShareReadOptions.missing` 是同一条设计，只是那边由调用方给码、这边由判据给。
   */
  listed?: boolean
  name?: string
}

/**
 * 状态码 → 错误码的唯一一处翻译（技术设计 §6）。
 *
 * 三条最容易踩的：423 不许映射 `shareInProgress`（那个码的语义是「你本机已有任务在跑」，
 * 映射过去会让界面提示用户去等一个并不存在的任务）；401 与 403 同码不同 detail（不谎报「密码错」）；
 * 412 是「远端已有别人写的版本」，正是我们要的拒绝行为，不能报成网络问题。
 *
 * detail 只受 32 字那把尺（`describeValue`），所以每格只留最有用的那一项：
 * 404 与 409 都留 `name=`（§6 的 404 行原表就这么写，409 那行原表写的是 `parent=<绝对路径>`，
 * 换成相对名既说清「哪个集合找不到」又不回显基址）；`bytes=` 让位给 `head=`——
 * 理由与 URL 通道那条记录相同，绝对路径那一段里可能有账号身份，而体积在链路上本就不可信（§11「体积读数」）。
 */
export function judgeShareWebDavStatus(status: number, ctx: MockShareWebDavJudgeContext): MockError | null {
  if (status >= 200 && status < 300) return null
  let code: MockShareCode
  let evidence: string
  if (status === 401) {
    // 认证这一格只说 challenge 的种类，不说口令对不对：对面给的是 Basic 而用户填了登录密码，
    // 与「服务端只认第三方应用授权密码」是同一句读数，猜哪一种是界面的事不是这里的事
    code = 'remoteForbidden'
    evidence = `auth=${parseShareWebDavAuth(ctx.headers['www-authenticate'])}`
  } else if (status === 403) {
    // 与 401 同码不同 detail：不谎报「密码错」
    code = 'remoteForbidden'
    evidence = 'status=403'
  } else if (status === 404) {
    // 404 只有在只读方法上才是读数。写侧答 404 说的是「这个名字放不下去」：按 RFC 4918 往不存在的
    // 父集合 `PUT` 得 409，但 2026-11-27 真机有一台端点答的是 404。照读侧报就成了一句「这个目录里还
    // 没有备份」，把用户引去重新备份，而他该改的是地址——所以写侧与 409 归同一格。
    code = !READ_ONLY_METHODS.includes(ctx.method) ? 'remotePathMissing'
      : ctx.listed ? 'remoteCorrupted' : 'remoteNotFound'
    evidence = ctx.name == null ? 'status=404' : `name=${ctx.name}`
  } else if (status === 405 || status === 501) {
    // 方法不支持是端点属性，不是用户错误；S-B3 的当场重探读的就是这两个状态
    code = 'remoteWriteFailed'
    evidence = `method=${ctx.method} status=${status}`
  } else if (status === 409) {
    // 父集合不存在 = 「这地方还没备份过」。设计表那格写的是 `parent=<绝对路径>`，这里换成相对名：
    // 「哪个集合找不到」用 `scenes/<hex>.json` 就说清了，绝对路径那一段里可能有用户填进 userinfo 的账号（§7 那条脱敏理由）
    code = 'remotePathMissing'
    evidence = ctx.name == null ? 'status=409' : `name=${ctx.name}`
  } else if (status === 412) {
    // 提交点上的 412（`Overwrite: F` 被遵守）说的是「远端已有一份、我们没覆盖」，那是内容问题；
    // 带条件头的写失败说的是「这次写没发生」，那是写问题。两格分开，与 §6 那行一致。
    const conditional = ctx.method !== 'MOVE' && ctx.headers['if-match'] != null
    code = conditional ? 'remoteWriteFailed' : 'remoteCorrupted'
    evidence = conditional ? 'precondition=if-match' : 'precondition=overwrite'
  } else if (status === 423) {
    // 刻意不映射 `shareInProgress`：那个码的语义是「你本机已有任务在跑」，映射过去会让界面
    // 提示用户去等一个并不存在的任务（§6 那行专门为此留了一格）
    code = 'remoteWriteFailed'
    evidence = 'status=423'
  } else if (status === 429 || status === 503) {
    code = 'remoteUnreachable'
    const retry = Number.parseInt(ctx.headers['retry-after'] ?? '', 10)
    evidence = Number.isFinite(retry) ? `status=${status} retry=${retry}` : `status=${status}`
  } else if (status >= 300 && status < 400) {
    // 客户端已按 §4.1 把重定向数掐在 3 跳，走到这里说明端点答了个我们跟不了的 3xx
    code = 'remoteUnreachable'
    evidence = `status=${status}`
  } else if (status >= 500) {
    code = 'remoteUnreachable'
    evidence = `status=${status}`
  } else {
    // 其余 4xx：对面答了，但答的不是这个客户端要的东西——和「返回的是一段 HTML」是同一格
    code = 'remoteShapeUnknown'
    evidence = `status=${status}`
  }
  return new MockError(code, shareErrorDetailOf(ctx.stage, evidence))
}

/**
 * 2xx 的正文形态闸门（§6 最后一行：登录墙、反代页、被改成一个 HTML 错误页的网盘）。
 *
 * 只看内容不看 `Content-Type`（PRD §9.2 已裁决：网盘与静态目录经常给错类型）。
 * 这里只判「是不是一段能解析的 JSON」，不判清单与包的形状——那两处各有自己的断言（`assertShareManifest`、
 * 包闸门），把三段并成一段会让「清单坏了」和「对面给我看了张登录页」共用一句错误文案。
 * 正文开头不自己截长度：整段交给 `describeValue`，让 32 字那把尺只有一处定义。
 */
export function assertShareWebDavJsonBody(text: string, stage: MockShareStage = 'read'): void {
  if (String(text ?? '').trim() === '') {
    throw new MockError('remoteShapeUnknown', shareErrorDetailOf(stage, 'empty body'))
  }
  try {
    JSON.parse(text)
  } catch {
    throw new MockError('remoteShapeUnknown', shareErrorDetailOf(stage, `head=${text}`))
  }
}

/** 一次请求的可选项：`allow` 与 `listed` 是探测与读路径唯一需要从状态码里读信息的地方 */
export interface MockShareWebDavRequestOptions {
  headers?: Record<string, string>
  body?: string
  /** `MOVE` 的目标名（同样是相对 base 的名字）：Destination 由这一层拼，拼 URL 是这一层的职责 */
  destination?: string
  /** `Overwrite: F` 用来探「改名是否互斥」，缺省不发这个头（多数端点默认按 T 处理） */
  overwrite?: 'T' | 'F'
  /** 原样返回而不抛码的状态码集合：能力探测要的就是 412/405 这个读数本身 */
  allow?: number[]
  listed?: boolean
  stage?: MockShareStage
  maxBytes?: number
  signal?: AbortSignal
}

/**
 * 一台端点一个客户端：`base` 规范化只做一次，认证头从凭据现算（口令不进任何缓存对象）。
 *
 * `request` 的失败一律是 `MockError`（传输层的原始错经 `toShareWebDavError` 翻译），
 * 取消例外——它是用户按的，原样抛 AbortError，界面那侧变成「已取消」而不是「远端连不上」。
 */
export interface MockShareWebDavClient {
  /** 规范化之后的集合基址，只用来做 detail 与日志，不参与再拼接 */
  base: string
  urlOf(name: string): string
  request(method: MockShareWebDavMethod, name: string, options?: MockShareWebDavRequestOptions):
    Promise<MockShareWebDavResponse>
}

export function createShareWebDavClient(credential: MockShareWebDavCredential, runtime: MockShareWebDavRuntime = {}): MockShareWebDavClient {
  const base = normalizeShareWebDavBase(credential.baseUrl)
  // Basic 是预防式带的（不需要先吃一次 401 再重发）：`curl -u` 就是这个行为，坚果云的 challenge 也是 Basic。
  // 代价是端点若要 Digest，我们会多发一次注定失败的请求；收益是正常路径每个请求少一个来回，
  // 而 §10 那本请求预算账正是本期最紧的东西。
  const authorization = shareWebDavBasicHeaderOf(credential.username, credential.secret)
  const transport = runtime.transport ?? defaultShareWebDavTransport
  const wait = runtime.wait ?? waitShareWebDavRetry

  // 名字 → URL 的换算只做一次：基址上面已经归一化过，而 `joinShareWebDavUrl` 每次都会把
  // 「拆段 → 逐段编码 → 拼回 → `new URL` → `toString`」重跑一遍。备份/恢复里同一个名字通常要请求
  // 两次以上（写后回读、GET 重试），客户端本身也只活在一次操作里，一张小表就够。
  const urls = new Map<string, string>()
  const urlOf = (name: string): string => {
    const key = String(name ?? '')
    const cached = urls.get(key)
    if (cached != null) return cached
    const url = joinShareWebDavUrl(base, key)
    urls.set(key, url)
    return url
  }

  return {
    base,
    urlOf,
    async request(method, name, options: MockShareWebDavRequestOptions = {}): Promise<MockShareWebDavResponse> {
      const headers: Record<string, string> = { ...options.headers, authorization }
      if (options.destination != null) headers.destination = urlOf(options.destination)
      if (options.overwrite != null) headers.overwrite = options.overwrite
      const stage = options.stage ?? (READ_ONLY_METHODS.includes(method) ? 'read' : 'write')
      const signal = options.signal
      const maxBytes = options.maxBytes ?? MOCK_SHARE_MAX_FILE_BYTES
      // 重试只换发一次请求，地址是同一个：放到循环外，别让退避后的每次重发再换算一遍
      const url = urlOf(name)
      let attempt = 0
      for (;;) {
        abortIfRequested(signal)
        let res: MockShareWebDavResponse | null = null
        let failure: MockError | null = null
        try {
          res = await transport({ method, url, headers, body: options.body }, { signal, maxBytes })
          // 探测那一档：状态码是读数而不是失败，`allow` 里的一概原样交回调用方
          if (options.allow?.includes(res.status)) return res
          failure = judgeShareWebDavStatus(res.status,
            { method, stage, headers: res.headers, listed: options.listed, name })
        } catch (err) {
          failure = toShareWebDavError(err, signal)
        }
        if (failure == null) {
          if (res == null) continue
          return res
        }
        if (failure.code !== 'remoteUnreachable' || !READ_ONLY_METHODS.includes(method)
          || attempt >= MOCK_SHARE_GET_RETRIES) throw failure
        await wait(MOCK_SHARE_WEBDAV_RETRY_BASE_MS * 2 ** attempt, signal)
        attempt += 1
      }
    },
  }
}

/**
 * 与 `waitShareRetry` 同形：取消要在退避里立刻醒，而不是把这一觉睡完。
 * 只由 `createShareWebDavClient` 内部注入，所以不进导出面。
 */
function waitShareWebDavRetry(ms: number, signal?: AbortSignal): Promise<void> {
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

/**
 * 传输层失败的翻译（技术设计 §4.1 那张表的后两行）。
 *
 * Chromium 报的是 `net::ERR_*` 而不是 Node 的 errno 名，而它有一整族都该归「连不上」：
 * `ERR_UNSAFE_PORT`（端口在 Chromium 黑名单里，node/axios 没有这一层）、`ERR_EMPTY_RESPONSE`、
 * `ERR_CONNECTION_REFUSED`、`ERR_NAME_NOT_RESOLVED`……按字面写死白名单的话，
 * 用户填错端口看到的是「未知错误」。所以这里抠出 `net::` 原码留在 detail，一律归 `remoteUnreachable`。
 * 超时与断流不走这条路：它们由传输层自己造（下面 `defaultShareWebDavTransport`），抛出来已经是 `MockError`。
 */
export function toShareWebDavError(err: unknown, signal?: AbortSignal): MockError {
  if (err instanceof MockError) return err
  abortIfRequested(signal)
  if (err instanceof Error && err.name === 'AbortError') throw err
  const message = err instanceof Error ? err.message : String(err)
  const netCode = /net::ERR_[A-Z0-9_]+/.exec(message)?.[0]
  if (netCode != null) {
    return new MockError('remoteUnreachable', shareErrorDetailOf('read', netCode))
  }
  // 没有 `net::` 原码的那些交给 errno 那一张既有表（ECONNRESET / ETIMEDOUT 这类仍可能从 Node 侧来）
  return toShareError(err, { stage: 'read' })
}

/**
 * 真传输层：Electron 内置 `net`，代理由 session/系统配置决定（本产品不读环境变量、也不设代理入口，PRD §7.2）。
 *
 * 四条来自实测的硬约束，逐条对应 §4.1：
 * ① 构造项里没有 timeout ⇒ 连接与读两把尺自己造（`setTimeout` + `abort()`）；
 * ② `redirect: 'manual'` 下必须在 `redirect` 事件里**同步**调 `followRedirect()`，不调就是「Redirect was cancelled」；
 * ③ `Content-Length` 是受限头，手工设会得到 `net::ERR_INVALID_ARGUMENT` 而且请求根本没发出去 ⇒ 一概不写，
 *    `net` 自己在 `write()` 收尾时补长度（实测 196,608 字节分三次写，服务端收到的长度与 `transfer-encoding` 都对）；
 * ④ 超 `maxBytes` 在链路上断流，正文不必整个进内存。
 */
export const defaultShareWebDavTransport: MockShareWebDavTransport = (request, { signal, maxBytes }) =>
  new Promise<MockShareWebDavResponse>((resolve, reject) => {
    // `Buffer[]` 与收尾那处 `as unknown as Uint8Array[]` 沿用 `proxy.service.ts` 记同一笔账的写法：
    // 这版 @types/node 里 `Buffer` 与 `Uint8Array` 在 `ArrayBufferLike` 那一层互不兼容，
    // 直接标 `Uint8Array[]` 反而会在 `push(chunk: Buffer)` 处报错
    const body: Buffer[] = []
    let received = 0
    let settled = false
    let hops = 0
    // 连接那一档在收到响应头（或又一次重定向）时就交还；读那一档管到正文到手
    let connectTimer: NodeJS.Timeout | null = null
    let readTimer: NodeJS.Timeout | null = null
    const onAbort = () => fail(shareAbortError())

    const req = net.request({
      url: request.url,
      method: request.method,
      headers: request.headers,
      redirect: 'manual',
    })

    function cleanup(): void {
      if (connectTimer != null) clearTimeout(connectTimer)
      if (readTimer != null) clearTimeout(readTimer)
      connectTimer = readTimer = null
      // 一次备份会复用同一个 signal 传几百个文件，结束必须摘掉监听，否则闭包会一路累积
      if (signal != null) signal.removeEventListener('abort', onAbort)
    }

    function fail(err: MockError | Error): void {
      if (settled) return
      settled = true
      cleanup()
      req.abort()
      reject(err)
    }

    function done(res: MockShareWebDavResponse): void {
      if (settled) return
      settled = true
      cleanup()
      resolve(res)
    }

    if (signal) {
      if (signal.aborted) {
        fail(shareAbortError())
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    connectTimer = setTimeout(() => fail(new MockError('remoteUnreachable',
      shareErrorDetailOf('read', `phase=connect ms=${MOCK_SHARE_CONNECT_TIMEOUT}`))), MOCK_SHARE_CONNECT_TIMEOUT)
    readTimer = setTimeout(() => fail(new MockError('remoteUnreachable',
      shareErrorDetailOf('read', `phase=read ms=${MOCK_SHARE_READ_TIMEOUT}`))), MOCK_SHARE_READ_TIMEOUT)

    req.on('redirect', () => {
      hops += 1
      if (hops > MOCK_SHARE_MAX_REDIRECTS) {
        fail(new MockError('remoteUnreachable', shareErrorDetailOf('read', `redirects=${MOCK_SHARE_MAX_REDIRECTS}`)))
        return
      }
      // 必须同步调用：这一句挪到任何异步回调里，请求就变成「Redirect was cancelled」（§4.1）
      req.followRedirect()
    })

    // 回调参数不写类型标注：`net` 交回的是 Electron 自己那份 `IncomingMessage` 声明，
    // 手工标成 `node:http` 的那份会因「少 46 个成员」过不了 tsc（两边不是同一个类型）
    req.on('response', (resp) => {
      if (connectTimer != null) {
        clearTimeout(connectTimer)
        connectTimer = null
      }
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(resp.headers ?? {})) {
        headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value)
      }
      resp.on('data', (chunk: Buffer) => {
        received += chunk.length
        body.push(chunk)
        // 断流而不是读完再判：`HEAD` 的 `Content-Length` 在这条链上一概不参与（§11「体积读数」）
        if (received > maxBytes) {
          fail(new MockError('sceneTooLargeForCloud', shareErrorDetailOf('read', `limit=${maxBytes}`)))
        }
      })
      resp.on('end', () => done({
        status: resp.statusCode,
        headers,
        text: Buffer.concat(body as unknown as Uint8Array[]).toString('utf8'),
      }))
      resp.on('aborted', () => fail(new MockError('remoteUnreachable', shareErrorDetailOf('read', 'aborted'))))
      resp.on('error', (err: Error) => fail(toShareWebDavError(err, signal)))
    })

    req.on('error', (err: Error) => fail(toShareWebDavError(err, signal)))
    // `net` 在超时/断流路径上只报 abort，不带原因；上面几处都已经先置 settled，走到这里的 abort 只剩一种可能：
    // 对面在连接阶段就把会话撤了。归「连不上」，detail 说清是 abort 而不是某个 `net::` 码。
    req.on('abort', () => fail(new MockError('remoteUnreachable', shareErrorDetailOf('read', 'aborted'))))

    if (request.body != null) req.write(Buffer.from(request.body, 'utf8'))
    req.end()
  })
