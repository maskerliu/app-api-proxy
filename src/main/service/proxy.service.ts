import { Request, Response } from 'express'
import http from 'http'
import https from 'https'
import { inject, injectable } from 'inversify'
import type { Writable } from 'stream'
import JSONBig from 'json-bigint'
import zlib from 'zlib'
import type { MockHitMeta, MockMissDiagnostic } from '@shared/mock.models'
import {
  APPMOCK_INTERNAL_HEADERS, composerMetaOf, HOP_BY_HOP_HEADERS, isHeaderName, MOCK_HOST_HEADER,
  MOCK_UID_HEADER, pickHeader, splitConnectionTokens, VERIFY_CONN_ID_HEADER, type ComposerMeta,
} from '@shared/http-header'
import { normalizePathname, statIngestUrl, statRequestPath, stripTrailingSlash, toAbsoluteTarget } from '@shared/url'
import { ProxyMock } from '@shared/proxy.models'
import { IOC_TYPES } from '../constants'
import { BizNetwork } from '../misc/utils'
import { openUpstream, type UpstreamExchange, type UpstreamResponse } from '../misc/upstream.transport'
import { DiagnosticService } from './diagnostic.service'
import { MockService } from './mock.service'
import { PushService } from './push.service'
import { requestEnd, requestStart, statRecord } from './proxy.record'

let MockKey = null

// 阶段耗时统一用单调时钟，避免系统时间调整导致负值；记录里的时间戳仍用 Date.now()
function nowMono(): number {
  return performance.now()
}

// 逐跳头判定在每条请求与响应上都会走到，集合只建一次，转发与回写两侧共用
const HOP_BY_HOP_SET = new Set(HOP_BY_HOP_HEADERS)
// 发往上游时固定丢弃的头：逐跳头 + 主机、长度、Mock 控制头与 Composer 来源头
const UPSTREAM_SKIP_BASE = new Set([
  ...HOP_BY_HOP_HEADERS, 'host', 'content-length', MOCK_HOST_HEADER, MOCK_UID_HEADER,
  ...APPMOCK_INTERNAL_HEADERS,
])

// 字符集声明解析在每条响应上都会走到，正则只编译一次
const CHARSET_REG = /charset\s*=\s*"?([^;"\s]+)/i

/** 大多数请求/响应只有一块数据：单块直接沿用，省掉一次整段拷贝 */
function concatChunks(chunks: Buffer[]): Buffer {
  if (chunks.length === 0) return Buffer.alloc(0)
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks as unknown as Uint8Array[])
}

interface ResolvedBase {
  protocol: string
  hostname: string
  port: string | number
  host: string
  basePath: string
}

const TARGET_CACHE_LIMIT = 64
// 目标基址在同一个数据源上会被每条请求反复使用：按基址串缓存解析结果，省掉每次 `new URL`
const TARGET_CACHE = new Map<string, ResolvedBase>()

function resolveBase(base: string): ResolvedBase {
  const cached = TARGET_CACHE.get(base)
  if (cached != null) return cached

  const url = toAbsoluteTarget(base, ['http:', 'https:'])
  const resolved: ResolvedBase = {
    protocol: url.protocol,
    hostname: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: url.port || (url.protocol === 'https:' ? 443 : 80),
    host: url.host,
    basePath: stripTrailingSlash(url.pathname),
  }
  if (TARGET_CACHE.size >= TARGET_CACHE_LIMIT) {
    const oldest = TARGET_CACHE.keys().next().value
    if (oldest != null) TARGET_CACHE.delete(oldest)
  }
  TARGET_CACHE.set(base, resolved)
  return resolved
}

interface TimingState {
  reused: boolean
  tUp: number // 发起上游请求的时刻
  lookup: number | null
  connect: number | null
  secure: number | null
  finish: number | null
  response: number | null
  protocol: string | null // 上游协议：h2 / http/1.1；未拿到响应头时为 null
}


@injectable()
export class ProxyService {
  private static PROXY_DEF_TIMEOUT: number = 1000 * 15 // 15s
  private static MAX_REQUEST_BODY: number = 50 * 1024 * 1024
  private _sessionId: number
  private proxyConfigs: Map<string, ProxyMock.ProxyConfig>
  // 埋点规则服务地址由 CommonService 在配置加载/保存时同步过来，避免两服务互相构造注入
  private statRuleServer: string | undefined
  // 埋点请求的归类路径，同样来自设置；为空表示不识别任何埋点请求
  private statRequestPath: string | null = null
  // 打开埋点转发的窗口（按 viewer uid 记）：列表顶部「埋点」勾选是每个窗口各自的状态
  private statForwardUids: Set<string> = new Set()

  @inject(IOC_TYPES.MocksService)
  private mockService: MockService

  @inject(IOC_TYPES.PushService)
  private pushService: PushService

  @inject(IOC_TYPES.DiagnosticService)
  private diagnosticService: DiagnosticService

  constructor() {
    this._sessionId = 0

    this.proxyConfigs = new Map()
  }

  public getDataProxyServer(uid: string): ProxyMock.ProxyConfig | undefined {
    return this.proxyConfigs.get(uid)
  }

  public setDataProxyServer(uid: string, proxyPref: ProxyMock.ProxyConfig) {
    this.proxyConfigs.set(uid, proxyPref)
  }

  public getProxyConfig(uid: string): ProxyMock.ProxyConfig {
    return this.proxyConfigs.get(uid) ?? { status: false, delay: 0 }
  }

  public saveProxyConfig(uid: string, config: ProxyMock.ProxyConfig) {
    if (uid == null || config == null) return 'success'
    const uConfig = this.getProxyConfig(uid)
    if (config.delay != null) uConfig.delay = config.delay
    if (config.status != null) uConfig.status = config.status
    this.proxyConfigs.set(uid, uConfig)
    return 'success'
  }

  public clearClientState(uid: string) {
    this.proxyConfigs.delete(uid)
    this.statForwardUids.delete(uid)
  }

  public setStatRuleServer(server?: string) {
    const value = String(server ?? '').trim()
    this.statRuleServer = value.length > 0 ? value : undefined
  }

  /** 勾选来自某个窗口：设备请求按归属的 viewer 查同一份状态 */
  public setStatForward(uid: string | null, enabled: boolean) {
    if (uid == null || uid === '') return
    const owner = this.pushService.resolveOwnerUid(uid)
    if (owner == null) return
    if (enabled === true) {
      this.statForwardUids.add(owner)
    } else {
      this.statForwardUids.delete(owner)
    }
  }

  private isStatForwardEnabled(uid: string | null): boolean {
    if (uid == null || uid === '') return false
    const owner = this.pushService.resolveOwnerUid(uid)
    return owner != null && this.statForwardUids.has(owner)
  }

  public setStatRequestUrl(url?: string) {
    const path = statRequestPath(url ?? '')
    // 根路径会把管理接口与静态页一并当成埋点，按未配置处理
    this.statRequestPath = path === '/' ? null : path
  }

  /** 请求路径等于配置的埋点地址，或落在它的子路径下，即视为埋点上报 */
  public isStatRequest(req: Request): boolean {
    const prefix = this.statRequestPath
    if (prefix == null) return false
    // req.path 是原始编码串，配置侧已 decodeURI，两边要按同一口径归一后再比较
    const path = normalizePathname(req.path ?? '')
    return path === prefix || path.startsWith(`${prefix}/`)
  }

  /**
   * 埋点上报与普通代理请求走同一条转发链路：原样转发给服务端，同时把原始上报体
   * 以 JSON 形式 POST 到设置里的埋点抓包服务 /et/api/verify/ingest，并用 X-Verify-Conn-Id
   * 关联当前连接；列表与详情都按通用请求记录呈现。
   */
  public async handleStatRequest(req: Request, resp: Response) {
    const uid = pickHeader(req.headers, MOCK_UID_HEADER)
    // 记录主键不能取毫秒时间戳：同毫秒到达的两条上报会互相覆盖，改用与普通请求同源的递增会话号
    const recordId = ++this._sessionId
    const at = new Date().getTime()
    const startMono = nowMono()

    let rawBody: Buffer | undefined
    try {
      rawBody = await this.readRequestBody(req)
    } catch (err: any) {
      this.diagnosticService.recordError({
        uid: uid ?? '',
        url: req.url,
        host: pickHeader(req.headers, MOCK_HOST_HEADER) ?? '',
        error: err?.message ?? 'request body error',
      })
      if (!resp.headersSent) {
        resp.status(413).json({ code: 9000, msg: err.message || 'request body error' })
      }
      return
    }

    const preview = this.statPreview(req, rawBody)
    const requestInfo: Partial<ProxyMock.ProxyRequestRecord> = {
      id: recordId,
      url: req.url,
      method: req.method,
      headers: req.headers,
      requestData: req.method.toLowerCase() === 'get' && Object.keys(req.query).length > 0 ? req.query : null,
      requestBodySize: rawBody?.length ?? 0,
      data: preview.data,
    }
    this.pushService.sendProxyMessage(uid ?? '', statRecord(at, preview.statistics, requestInfo))

    this.forwardStatRuleRequest(uid, preview.body)
    await this.forwardStatRequest(req, resp, uid, at, startMono, rawBody, preview.statistics, requestInfo)
  }

  public async handleRequest(req: Request, resp: Response) {
    if (this.isStatRequest(req)) {
      await this.handleStatRequest(req, resp)
      return
    }

    const uid = pickHeader(req.headers, MOCK_UID_HEADER)
    // 清理无效配置（viewer 与通过注册地址接入的设备都算有效客户端）
    if (uid != null && !this.pushService.hasClient(uid)) this.proxyConfigs.delete(uid)

    const startTime = new Date().getTime()
    const startMono = nowMono()
    const sessionId = ++this._sessionId
    const composerMeta = composerMetaOf(req.headers)
    const delay = (uid == null ? undefined : this.proxyConfigs.get(uid))?.delay ?? 0
    const host = pickHeader(req.headers, MOCK_HOST_HEADER) ?? ''
    // 接入向导依赖这里判断请求是否来自已注册的设备
    this.diagnosticService.recordRequest({
      sessionId,
      at: startTime,
      uid: uid ?? '',
      method: req.method,
      url: req.url,
      host,
      uidKnown: uid != null && this.pushService.hasClient(uid),
    })

    // 没有生效中的 Mock 规则时不必为匹配缓冲请求体，边转发边保留 1MB 预览
    const mockActive = this.mockService.hasActiveRule(uid)

    // 声明长度就超限的请求在转发前拒绝，避免非幂等请求打到一半才中断
    if (!mockActive && this.declaredBodySize(req) > ProxyService.MAX_REQUEST_BODY) {
      this.diagnosticService.recordError({ uid: uid ?? '', url: req.url, host, error: 'request body too large' })
      resp.status(413).json({ code: 9000, msg: 'request body too large' })
      return
    }

    let rawBody: Buffer | undefined
    if (mockActive) {
      try {
        rawBody = await this.readRequestBody(req)
      } catch (err: any) {
        this.diagnosticService.recordError({ uid: uid ?? '', url: req.url, host, error: err?.message ?? 'request body error' })
        if (!resp.headersSent) {
          resp.status(413).json({ code: 9000, msg: err.message || 'request body error' })
        }
        return
      }
    }

    let requestData: any = null
    if (req.method.toLowerCase() === 'get' && Object.keys(req.query).length > 0) {
      requestData = req.query
    }

    const data = requestStart({
      sessionId,
      at: startTime,
      url: req.url,
      method: req.method,
      headers: req.headers,
      requestData: requestData,
      requestBodySize: mockActive ? (rawBody?.length ?? 0) : this.declaredBodySize(req),
      // 流式转发时请求体还没读完，预览由第二次 REQUEST_START 补齐
      data: mockActive ? this.parseBody(req, rawBody) : null,
      origin: composerMeta.origin,
      replayOf: composerMeta.replayOf,
      correlationId: composerMeta.correlationId,
    })

    this.pushService.sendProxyMessage(uid, data)

    if (!mockActive) {
      await this.proxy(sessionId, req, resp, startTime, startMono, delay, undefined, undefined, true, composerMeta)
      return
    }

    // 「直连上游」只跳过 Mock 匹配，转发、耗时与记录都保持原样
    if (composerMeta.bypassMock) {
      await this.proxy(sessionId, req, resp, startTime, startMono, delay, rawBody, undefined, false, composerMeta)
      return
    }

    let miss: MockMissDiagnostic | null = null
    try {
      const attempt = await this.mockService.mock(sessionId, uid,
        { method: req.method, url: req.url, headers: req.headers, body: rawBody }, startTime, delay, composerMeta)
      if (attempt.matched) {
        this.sendMockResponse(resp, attempt.response, delay)
        return
      }
      // 未命中不抛异常：诊断信息随 REQUEST_END 一起推给 UI
      miss = attempt.meta?.miss ?? null
    } catch (err: any) {
      // 匹配引擎异常不能让请求失败，继续转发
      console.warn('mock failed, fallback to proxy:', err?.message ?? err)
    }
    await this.proxy(sessionId, req, resp, startTime, startMono, delay, rawBody, miss ?? undefined, false, composerMeta)
  }

  private sendMockResponse(resp: Response, mockResp: ProxyMock.MockResponse, delay: number) {
    // 变体延迟 > 0 时覆盖设备级延迟（不叠加）
    const effectiveDelay = mockResp.delay != null ? mockResp.delay : delay
    setTimeout(() => {
      if (resp.headersSent || resp.writableEnded || resp.destroyed) return

      resp.status(mockResp.statusCode ?? 200)
      const headers = mockResp.headers ?? {}
      for (const name of Object.keys(headers)) {
        const key = name.toLowerCase()
        if (!isHeaderName(key)) continue
        if (HOP_BY_HOP_SET.has(key)) continue
        // mock 数据已解码，不能再透传压缩/长度相关头
        if (key === 'content-length' || key === 'content-encoding') continue
        const value = headers[name]
        if (value != null) resp.setHeader(name, value as any)
      }

      if (mockResp.data == null) resp.end()
      else resp.send(mockResp.data)
    }, effectiveDelay)
  }

  private proxy(sessionId: number, req: Request, resp: Response, startTime: number, startMono: number,
    delay: number, rawBody?: Buffer, miss?: MockMissDiagnostic, stream = false,
    composerMeta?: ComposerMeta) {
    const uid = pickHeader(req.headers, MOCK_UID_HEADER)
    const state = { responded: false, finished: false, clientGone: false, endPushed: false }
    const timing: TimingState = {
      reused: false, tUp: 0, lookup: null, connect: null, secure: null, finish: null, response: null,
      protocol: null,
    }
    let secure = false

    return new Promise<void>((resolve) => {
      const complete = () => {
        if (state.finished) return
        state.finished = true
        resolve()
      }

      const fail = (err: Error) => {
        if (state.responded) {
          complete()
          return
        }
        console.error('proxy request failed:', err.message)
        this.diagnosticService.recordError({
          uid: uid ?? '',
          url: req.url,
          host: pickHeader(req.headers, MOCK_HOST_HEADER) ?? '',
          error: err.message,
        })
        const responseData = JSON.stringify({ error: err.message })
        const record = requestEnd({
          sessionId,
          url: req.url,
          elapsed: new Date().getTime() - startTime,
          statusCode: -100,
          responseHeaders: null,
          responseData,
          responseBodySize: Buffer.byteLength(responseData),
          isMock: false,
          mock: this.missMeta(miss),
          origin: composerMeta?.origin ?? 'proxy',
          replayOf: composerMeta?.replayOf,
          correlationId: composerMeta?.correlationId,
          // 目标解析失败时还没开始转发，不挂耗时分解，避免详情里出现一整块缺失阶段
          timings: timing.tUp > 0 ? this.buildTimings(timing, startMono, nowMono(), false) : undefined,
        })
        setTimeout(() => {
          state.endPushed = true
          this.pushService.sendProxyMessage(uid, record)
          if (!resp.headersSent) {
            resp.status(502).json({ code: 9000, msg: `proxy error: ${err.message}` })
          }
          complete()
        }, delay)
      }

      // 无请求体时直接 end，避免走流式，保留复用连接失效后的重试机会
      const streaming = stream && this.hasRequestBody(req)
      let exchange: UpstreamExchange
      try {
        const target = this.resolveTarget(req)
        const headers = this.buildUpstreamHeaders(req, rawBody, target.host)
        secure = target.protocol === 'https:'
        timing.tUp = nowMono()
        exchange = openUpstream(target, {
          method: req.method,
          headers,
          body: streaming ? null : (rawBody ?? null),
          streaming,
          retryable: !streaming,
          timeoutMs: ProxyService.PROXY_DEF_TIMEOUT,
        }, {
          onSocket: (socket, reused) => {
            timing.reused = reused
            if (reused || socket == null) return
            socket.once('lookup', () => { timing.lookup = nowMono() })
            socket.once('connect', () => { timing.connect = nowMono() })
            if (secure) socket.once('secureConnect', () => { timing.secure = nowMono() })
          },
          onFinish: () => { timing.finish = nowMono() },
          onResponse: (upstreamResp) => {
            state.responded = true
            timing.response = nowMono()
            timing.protocol = upstreamResp.protocol
            this.relayResponse(uid, sessionId, req, resp, startTime, startMono, delay, upstreamResp,
              timing, state, complete, miss, composerMeta)
          },
          onError: (err) => fail(err),
          onRetry: () => {
            timing.tUp = nowMono()
            timing.reused = false
            timing.lookup = null
            timing.connect = null
            timing.secure = null
            timing.finish = null
            timing.response = null
          },
        })
      } catch (err: any) {
        fail(err)
        return
      }

      resp.on('close', () => {
        if (resp.writableEnded) return
        state.clientGone = true
        exchange.abort()
      })

      if (streaming) this.streamRequestBody(uid, req, exchange.writable, resp, sessionId, startTime, state, composerMeta)
      else exchange.end(rawBody ?? null)
    })
  }

  /** h1 请求没有 body 时直接 end；h2 入站的请求体状态无法提前得知，仍按流式处理 */
  private hasRequestBody(req: Request): boolean {
    if (req.httpVersionMajor >= 2) return true
    if (req.headers['transfer-encoding'] != null) return true
    return Number(req.headers['content-length'] ?? 0) > 0
  }

  /**
   * 无 Mock 规则时的请求体旁路：边转发边保留 RECORD_BODY_LIMIT 以内的预览。
   * 预览通过第二次 REQUEST_START 补齐（同 id 覆盖），响应已结束时不再推送，避免把记录打回进行中。
   */
  private streamRequestBody(uid: string | null, req: Request, upstreamBody: Writable, resp: Response,
    sessionId: number, startTime: number, state: { endPushed: boolean }, composerMeta?: ComposerMeta) {
    const chunks: Buffer[] = []
    let collected = 0
    let size = 0
    let aborted = false

    req.on('data', (chunk: Buffer) => {
      if (aborted) return
      size += chunk.length
      if (size > ProxyService.MAX_REQUEST_BODY) {
        aborted = true
        req.unpipe(upstreamBody)
        upstreamBody.destroy(new Error('request body too large'))
        if (!resp.headersSent) {
          resp.status(413).json({ code: 9000, msg: 'request body too large' })
        }
        // 丢弃剩余上传数据，避免客户端连接一直挂起
        req.resume()
        return
      }
      const keep = ProxyMock.RECORD_BODY_LIMIT - collected
      if (keep <= 0) return
      const slice = chunk.length > keep ? chunk.subarray(0, keep) : chunk
      chunks.push(slice)
      collected += slice.length
    })

    req.on('end', () => {
      if (aborted || state.endPushed || size === 0) return
      this.pushService.sendProxyMessage(uid, requestStart({
        sessionId,
        at: startTime,
        url: req.url,
        method: req.method,
        headers: req.headers,
        requestData: req.method.toLowerCase() === 'get' && Object.keys(req.query).length > 0
          ? req.query : null,
        requestBodySize: size,
        data: collected > 0
          ? this.recordBodyPreview(req, concatChunks(chunks), size)
          : null,
        origin: composerMeta?.origin ?? 'proxy',
        replayOf: composerMeta?.replayOf,
        correlationId: composerMeta?.correlationId,
      }))
    })

    // 客户端中断时 pipe 不会转移错误，必须自己收尾，否则 'error' 无人监听会抛到进程
    req.on('error', (err) => upstreamBody.destroy(err))

    req.pipe(upstreamBody)
  }

  private relayResponse(
    uid: string | null,
    sessionId: number,
    req: Request,
    resp: Response,
    startTime: number,
    startMono: number,
    delay: number,
    upstreamResp: UpstreamResponse,
    timing: TimingState,
    state: { responded: boolean, finished: boolean, clientGone: boolean, endPushed: boolean },
    complete: () => void,
    miss?: MockMissDiagnostic,
    composerMeta?: ComposerMeta,
  ) {
    const status = upstreamResp.statusCode ?? 502
    const headers = upstreamResp.headers
    const skip = this.skipResponseHeaders(headers)
    const chunks: Buffer[] = []
    let collected = 0
    let received = 0
    let truncated = false
    let timer: NodeJS.Timeout

    upstreamResp.body.pause()
    upstreamResp.body.on('data', (chunk: Buffer) => {
      received += chunk.length
      const keep = ProxyMock.RECORD_BODY_LIMIT - collected
      if (keep <= 0) {
        truncated = true
        return
      }
      if (chunk.length > keep) {
        chunks.push(chunk.subarray(0, keep))
        collected += keep
        truncated = true
      } else {
        chunks.push(chunk)
        collected += chunk.length
      }
    })

    upstreamResp.body.on('end', () => {
      state.endPushed = true
      // 总耗时改用与阶段相同的单调时钟，各段之和加代理开销才能和 time 对齐
      const endMono = nowMono()
      const record = requestEnd({
        sessionId,
        url: req.url,
        elapsed: Math.round(endMono - startMono),
        statusCode: status,
        responseHeaders: headers ?? null,
        responseData: this.formatRecordData(concatChunks(chunks), headers, truncated, received),
        responseBodySize: received,
        isMock: false,
        mock: this.missMeta(miss),
        origin: composerMeta?.origin ?? 'proxy',
        replayOf: composerMeta?.replayOf,
        correlationId: composerMeta?.correlationId,
        timings: this.buildTimings(timing, startMono, endMono, true),
      })
      this.pushService.sendProxyMessage(uid, record)
      complete()
    })

    const failBody = (err: Error) => {
      clearTimeout(timer)
      state.endPushed = true
      this.diagnosticService.recordError({
        uid: uid ?? undefined,
        url: req.url,
        host: pickHeader(req.headers, MOCK_HOST_HEADER) ?? '',
        error: state.clientGone ? 'client closed' : err.message,
      })
      const responseData = JSON.stringify({ error: state.clientGone ? 'client closed' : err.message })
      const record = requestEnd({
        sessionId,
        url: req.url,
        elapsed: new Date().getTime() - startTime,
        statusCode: -100,
        responseHeaders: headers ?? null,
        responseData,
        responseBodySize: Buffer.byteLength(responseData),
        isMock: false,
        mock: this.missMeta(miss),
        origin: composerMeta?.origin ?? 'proxy',
        replayOf: composerMeta?.replayOf,
        correlationId: composerMeta?.correlationId,
        // 下载阶段没有走完，只保留已完成的阶段，缺失字段不补 0
        timings: this.buildTimings(timing, startMono, nowMono(), false),
      })
      this.pushService.sendProxyMessage(uid, record)
      if (state.clientGone) {
        complete()
        return
      }
      if (resp.headersSent) {
        resp.destroy(err)
      } else {
        resp.status(502).json({ code: 9000, msg: `proxy error: ${err.message}` })
      }
      complete()
    }

    upstreamResp.body.on('error', failBody)
    // 上游发 GOAWAY 后会连会话一并销毁，已缓冲但未读的响应体随之丢弃，此时只发 close 不发 end；
    // 不在这里收尾，这次请求会一直挂到客户端超时
    upstreamResp.body.on('close', () => {
      if (state.endPushed || state.finished) return
      failBody(new Error('upstream response closed before end'))
    })

    timer = setTimeout(() => {
      if (resp.headersSent || state.clientGone) return

      if (req.httpVersionMajor < 2 && upstreamResp.statusMessage) resp.statusMessage = upstreamResp.statusMessage
      resp.statusCode = status
      for (const name in headers) {
        // Node 已把上游响应头名统一转成小写，skip 里的名字同样是小写，无需再转换一次
        if (skip.has(name)) continue
        const value = headers[name]
        if (value != null) resp.setHeader(name, value as any)
      }
      upstreamResp.body.pipe(resp)
      upstreamResp.body.resume()
    }, delay)
  }

  /**
   * 把采集到的事件时点换算成毫秒阶段。首尾相接：DNS → TCP → TLS → 请求发送 → 上游等待 → 响应下载，
   * 完整响应时用总耗时扣掉这些阶段得到「代理自身开销」；失败请求只保留已发生的阶段，不补 0。
   */
  private buildTimings(timing: TimingState, startMono: number, endMono: number,
    complete: boolean): ProxyMock.RequestTiming {
    const timings: ProxyMock.RequestTiming = { reused: timing.reused }
    // 上游协议随响应头一起确定；连接失败等未拿到响应头的请求不写，列表里也就不显示协议标签
    if (timing.protocol != null) timings.upstreamProtocol = timing.protocol
    const span = (from: number | null, to: number | null) => from != null && to != null
      ? Math.max(0, Math.round(to - from)) : undefined

    if (timing.reused) {
      // 复用连接本来就没有这三段，记 0 而不是缺失，归因时再整体跳过连接
      timings.dnsMs = 0
      timings.tcpMs = 0
      timings.tlsMs = 0
    } else {
      const tcpStart = timing.lookup ?? timing.tUp
      // 完整响应下没有 lookup 说明目标是 IP 字面量，DNS 记 0；失败请求没有 lookup 则视为未完成，不编造
      if (complete || timing.lookup != null) timings.dnsMs = Math.max(0, Math.round(tcpStart - timing.tUp))
      timings.tcpMs = span(tcpStart, timing.connect)
      timings.tlsMs = span(timing.connect, timing.secure)
    }

    // 新建连接从握手结束时起算发送；复用连接没有握手，从调用 transport.request 时起算
    const sendStart = timing.reused
      ? timing.tUp
      : (timing.secure ?? timing.connect ?? timing.lookup ?? timing.tUp)
    timings.sendMs = span(sendStart, timing.finish)
    timings.waitMs = span(timing.finish, timing.response)
    if (complete) {
      timings.downloadMs = span(timing.response, endMono)
      const total = Math.round(endMono - startMono)
      const phases = (timings.dnsMs ?? 0) + (timings.tcpMs ?? 0) + (timings.tlsMs ?? 0)
        + (timings.sendMs ?? 0) + (timings.waitMs ?? 0) + (timings.downloadMs ?? 0)
      let overhead = total - phases
      if (overhead < 0) {
        // 逐段四舍五入可能比总耗时多出 1–2ms，从长段里扣回来，保证明细之和与 time 一致
        let deficit = -overhead
        for (const key of ['downloadMs', 'waitMs', 'sendMs', 'tlsMs', 'tcpMs', 'dnsMs'] as const) {
          if (deficit <= 0) break
          const value = timings[key] ?? 0
          const cut = Math.min(value, deficit)
          if (cut <= 0) continue
          timings[key] = value - cut
          deficit -= cut
        }
        overhead = 0
      }
      timings.overheadMs = overhead
    }
    return timings
  }

  private resolveTarget(req: Request) {
    const base = pickHeader(req.headers, MOCK_HOST_HEADER)
    // 不能用代理自身的 host 兜底，否则会转发给自己，客户端只能拿到代理页面 404
    if (base == null || base.length === 0) throw new Error('missing x-mock-host header')
    // 裸 host（无协议）按原始逻辑走 http，不能沿用代理侧的 https
    const target = resolveBase(base)
    return {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: target.basePath + (req.url.startsWith('/') ? req.url : `/${req.url}`),
      host: target.host,
    }
  }

  private buildUpstreamHeaders(req: Request, rawBody: Buffer | undefined, host: string): http.OutgoingHttpHeaders {
    // Connection 里显式声明的逐跳头通常不超过一个，用列表判等即可，不必为此重建一份 Set
    const connectionTokens = splitConnectionTokens(req.headers['connection'])

    const headers: http.OutgoingHttpHeaders = {}
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]
      const key = name.toLowerCase()
      // http2 伪头（:method/:path/:scheme/:authority）不是合法 HTTP/1.1 头，必须丢弃
      if (key.startsWith(':') || !isHeaderName(key)) continue
      if (UPSTREAM_SKIP_BASE.has(key) || connectionTokens.includes(key)) continue
      const value = req.rawHeaders[i + 1]
      const existing = headers[key]
      if (existing == null) headers[key] = value
      else if (Array.isArray(existing)) existing.push(value)
      else headers[key] = [existing as string, value]
    }

    headers['host'] = host
    const chunked = req.headers['transfer-encoding'] != null
    if (rawBody != null) {
      // 原始请求为 chunked 时继续以 chunked 发送，保持分帧一致（Node 对 end(buffer) 会自行补 Content-Length）
      if (chunked) headers['transfer-encoding'] = 'chunked'
      else headers['content-length'] = String(rawBody.length)
    } else if (req.headers['content-length'] != null) {
      headers['content-length'] = String(req.headers['content-length'])
    }
    if (MockKey != null) headers['Mock-Key'] = MockKey
    return headers
  }

  private skipResponseHeaders(headers: http.IncomingHttpHeaders): Set<string> {
    const connectionTokens = splitConnectionTokens(headers['connection'])
    // 没有额外逐跳头时直接用共享集合，避免每条响应都新建一份
    if (connectionTokens.length === 0) return HOP_BY_HOP_SET
    const skip = new Set(HOP_BY_HOP_SET)
    for (const token of connectionTokens) skip.add(token)
    return skip
  }

  private formatRecordData(data: any, headers: any, truncated = false, totalBytes?: number): string | null {
    if (data == null) return null

    const body = Buffer.isBuffer(data) ? data : Buffer.from(data)
    if (body.length === 0 && !truncated) return null

    const total = totalBytes ?? body.length
    const contentType = String(headers?.['content-type'] ?? '').toLowerCase()
    const encoding = String(headers?.['content-encoding'] ?? '').trim().toLowerCase()

    // 转发的是原始字节，记录展示前需自行解码，否则压缩响应会显示为乱码
    if (encoding && encoding !== 'identity') {
      if (truncated) return JSON.stringify(`[${encoding} ${total} bytes, truncated]`)
      try {
        return this.formatDecodedRecord(this.decodeContent(body, encoding), contentType, false, total)
      } catch (err) {
        return JSON.stringify(`[binary ${total} bytes, ${encoding}]`)
      }
    }

    return this.formatDecodedRecord(body, contentType, truncated, total)
  }

  private formatDecodedRecord(body: Buffer, contentType: string, truncated: boolean, total: number): string {
    const text = this.decodeText(body, contentType)
    if (contentType.includes('json')) {
      if (truncated) return JSON.stringify(`${text}\n...[truncated ${total} bytes]`)
      try {
        return JSONBig.stringify(JSONBig.parse(text))
      } catch (err) {
        return JSON.stringify(text)
      }
    }
    if (contentType.startsWith('text/') || contentType.includes('xml')
      || contentType.includes('javascript') || contentType.includes('urlencoded')
      || contentType.startsWith('multipart/')) {
      return JSON.stringify(truncated ? `${text}\n...[truncated ${total} bytes]` : text)
    }
    return JSON.stringify(`[binary ${total} bytes${truncated ? ', truncated' : ''}]`)
  }

  private decodeContent(body: Buffer, encoding: string): Buffer {
    const z = zlib as any
    const options = { maxOutputLength: ProxyMock.RECORD_BODY_LIMIT * 4 }
    return encoding.split(',').map(it => it.trim()).filter(Boolean).reverse()
      .reduce((payload, it) => {
        switch (it) {
          case 'gzip':
          case 'x-gzip':
            return z.gunzipSync(payload, options)
          case 'deflate':
            try {
              return z.inflateSync(payload, options)
            } catch (err) {
              return z.inflateRawSync(payload, options)
            }
          case 'br':
            return z.brotliDecompressSync(payload, options)
          case 'zstd':
            if (typeof z.zstdDecompressSync !== 'function') throw new Error('zstd unsupported')
            return z.zstdDecompressSync(payload, options)
          case 'identity':
            return payload
          default:
            throw new Error(`unsupported content-encoding: ${it}`)
        }
      }, body)
  }

  private decodeText(body: Buffer, contentType: string): string {
    const charset = CHARSET_REG.exec(contentType)?.[1]?.trim().toLowerCase()
    if (charset && charset !== 'utf-8' && charset !== 'utf8') {
      try {
        return new TextDecoder(charset).decode(body)
      } catch (err) {
        // 未知字符集时退回 utf-8
      }
    }
    return body.toString('utf-8')
  }

  private parseBody(req: Request, rawBody?: Buffer) {
    const body = rawBody ?? req.body
    if (body == null) return null
    if (!Buffer.isBuffer(body)) return body
    return this.recordBodyPreview(req, body)
  }

  /** 请求体与响应记录同口径：只展示前 1MB，超出部分标注真实大小；匹配仍使用完整 Buffer */
  private recordBodyPreview(req: Request, body: Buffer, totalBytes = body.length) {
    const truncated = body.length > ProxyMock.RECORD_BODY_LIMIT || totalBytes > body.length
    const preview = body.length > ProxyMock.RECORD_BODY_LIMIT
      ? body.subarray(0, ProxyMock.RECORD_BODY_LIMIT)
      : body
    return this.formatRecordData(preview, req.headers, truncated, totalBytes)
  }

  /** 流式转发时先按 Content-Length 展示请求体大小，chunked 等收到结束再回填实际值 */
  private declaredBodySize(req: Request): number {
    const value = Number.parseInt(String(req.headers['content-length'] ?? ''), 10)
    return Number.isFinite(value) && value > 0 ? value : 0
  }

  private readRequestBody(req: Request): Promise<Buffer | undefined> {
    if (Buffer.isBuffer(req.body)) {
      return Promise.resolve(req.body.length > 0 ? req.body : undefined)
    }

    // HTTP/2 没有 Content-Length/Transfer-Encoding 分帧，请求体以 END_STREAM 结束
    const hasBody = req.httpVersionMajor >= 2
      || req.headers['transfer-encoding'] != null
      || req.headers['content-length'] != null
    if (!hasBody || req.readableEnded) return Promise.resolve(undefined)

    return new Promise<Buffer | undefined>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      let tooLarge = false

      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return
        size += chunk.length
        if (size > ProxyService.MAX_REQUEST_BODY) {
          tooLarge = true
          chunks.length = 0
          reject(new Error('request body too large'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (tooLarge) return
        resolve(size > 0 ? concatChunks(chunks) : undefined)
      })
      req.on('error', reject)
    })
  }

  /** 埋点正文按上报约定是压缩后的 JSON；解不开时保留请求，只把预览降级为二进制标记，且不再抄送 */
  private statPreview(req: Request, rawBody?: Buffer): {
    statistics: ProxyMock.ProxyStatRecord['statistics']
    data: any
    body?: Buffer
  } {
    const empty: ProxyMock.ProxyStatRecord['statistics'] = { bps: [] }
    if (rawBody == null || rawBody.length === 0) return { statistics: empty, data: null }

    const contentType = String(req.headers['content-type'] ?? '')
    const encoding = String(req.headers['content-encoding'] ?? '').trim().toLowerCase()
    let body = rawBody
    if (encoding && encoding !== 'identity') {
      try {
        body = this.decodeContent(rawBody, encoding)
      } catch (err) {
        // 原始字节仍是压缩态，按 JSON 抄送过去只会让抓包服务收到坏正文
        return {
          statistics: empty,
          data: JSON.stringify(`[binary ${rawBody.length} bytes, ${encoding}]`),
        }
      }
    }

    const truncated = body.length > ProxyMock.RECORD_BODY_LIMIT
    const text = this.decodeText(body.subarray(0, ProxyMock.RECORD_BODY_LIMIT), contentType)
    const preview = truncated ? `${text}\n...[truncated ${rawBody.length} bytes]` : text
    try {
      const parsed = JSON.parse(text)
      if (parsed != null && Array.isArray(parsed.bps)) {
        return { statistics: parsed, data: preview, body }
      }
      if (Array.isArray(parsed)) {
        return { statistics: { bps: parsed }, data: preview, body }
      }
    } catch (err) {
      // 不是 JSON 也照常转发，列表只少了事件摘要
    }
    return { statistics: empty, data: preview, body }
  }

  /** 把原始上报体转发到设置里的埋点抓包服务；规则服务只认 JSON 正文与连接 id，不透传原请求头 */
  private forwardStatRuleRequest(uid: string | null, reportBody?: Buffer) {
    const base = this.statRuleServer
    if (base == null || reportBody == null || !this.isStatForwardEnabled(uid)) return

    const target = statIngestUrl(base)
    if (target == null) {
      console.warn('stat rule server invalid:', base)
      return
    }

    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': String(reportBody.length),
      [VERIFY_CONN_ID_HEADER]: uid ?? '',
    }
    const transport = target.protocol === 'https:' ? https : http
    const statReq = transport.request({
      protocol: target.protocol,
      hostname: target.hostname.replace(/^\[(.*)\]$/, '$1'),
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: 'POST',
      path: `${target.pathname}${target.search}`,
      headers,
    }, (statResp) => statResp.resume())
    statReq.setTimeout(ProxyService.PROXY_DEF_TIMEOUT, () => statReq.destroy(new Error('stat rule timeout')))
    statReq.on('error', (err) => console.warn('stat rule forward failed:', err.message))
    statReq.end(reportBody)
  }

  /** 原服务端转发沿用真实代理的响应回写方式，记录改为通用请求字段，详情页直接复用请求详情组件 */
  private forwardStatRequest(req: Request, resp: Response, uid: string | null, at: number,
    startMono: number, rawBody: Buffer | undefined, statistics: ProxyMock.ProxyStatRecord['statistics'],
    requestInfo: Partial<ProxyMock.ProxyRequestRecord>): Promise<void> {
    return new Promise<void>((resolve) => {
      let responded = false
      let finished = false
      let endPushed = false

      const complete = () => {
        if (finished) return
        finished = true
        resolve()
      }

      const pushEnd = (statusCode: number, responseHeaders: any, responseData: any,
        responseBodySize: number) => {
        if (endPushed) return
        endPushed = true
        this.pushService.sendProxyMessage(uid ?? '', statRecord(at, statistics, {
          ...requestInfo,
          statusCode,
          responseHeaders,
          responseData,
          responseBodySize,
          time: Math.round(nowMono() - startMono),
          isMock: false,
        }))
      }

      const fail = (err: Error) => {
        if (responded) {
          complete()
          return
        }
        this.diagnosticService.recordError({
          uid: uid ?? '',
          url: req.url,
          host: pickHeader(req.headers, MOCK_HOST_HEADER) ?? '',
          error: err.message,
        })
        const responseData = JSON.stringify({ error: err.message })
        pushEnd(-100, null, responseData, Buffer.byteLength(responseData))
        if (!resp.headersSent) {
          resp.status(502).json({ code: 9000, msg: `proxy error: ${err.message}` })
        }
        complete()
      }

      let exchange: UpstreamExchange
      try {
        const target = this.resolveTarget(req)
        const headers = this.buildUpstreamHeaders(req, rawBody, target.host)
        exchange = openUpstream(target, {
          method: req.method,
          headers,
          body: rawBody ?? null,
          retryable: false,
          timeoutMs: ProxyService.PROXY_DEF_TIMEOUT,
        }, {
          onResponse: (upstreamResp) => {
            responded = true
            const status = upstreamResp.statusCode ?? 502
            const responseHeaders = upstreamResp.headers
            const skip = this.skipResponseHeaders(responseHeaders)
            if (req.httpVersionMajor < 2 && upstreamResp.statusMessage) resp.statusMessage = upstreamResp.statusMessage
            resp.statusCode = status
            for (const name in responseHeaders) {
              if (skip.has(name)) continue
              const value = responseHeaders[name]
              if (value != null) resp.setHeader(name, value as any)
            }

            const chunks: Buffer[] = []
            let collected = 0
            let received = 0
            let truncated = false
            upstreamResp.body.on('data', (chunk: Buffer) => {
              received += chunk.length
              const keep = ProxyMock.RECORD_BODY_LIMIT - collected
              if (keep <= 0) {
                truncated = true
                return
              }
              if (chunk.length > keep) {
                chunks.push(chunk.subarray(0, keep))
                collected += keep
                truncated = true
              } else {
                chunks.push(chunk)
                collected += chunk.length
              }
            })
            upstreamResp.body.on('end', () => {
              pushEnd(status, responseHeaders,
                this.formatRecordData(concatChunks(chunks), responseHeaders, truncated, received), received)
              complete()
            })
            upstreamResp.body.on('error', (err) => {
              pushEnd(-100, responseHeaders, JSON.stringify({ error: err.message }), received)
              if (resp.headersSent) resp.destroy(err)
              else resp.status(502).json({ code: 9000, msg: `proxy error: ${err.message}` })
              complete()
            })
            upstreamResp.body.pipe(resp)
          },
          onError: (err) => fail(err),
        })
      } catch (err: any) {
        fail(err)
        return
      }

      resp.on('close', () => {
        if (resp.writableEnded) return
        exchange.abort()
      })

      exchange.end(rawBody ?? null)
    })
  }

  /** 未命中时只带诊断，避免 UI 把普通转发误判为命中 */
  private missMeta(miss?: MockMissDiagnostic | null): MockHitMeta | undefined {
    return miss != null ? { hit: false, miss } : undefined
  }
}
