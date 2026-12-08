import http from 'http'
import http2 from 'http2'
import https from 'https'
import { isIP, type Socket } from 'net'
import { PassThrough, type Readable, type Writable } from 'stream'
import tls from 'tls'

/**
 * 代理 → 上游的传输层。
 *
 * - http:// 目标固定走 HTTP/1.1，共享显式 keep-alive agent；
 * - https:// 目标按 origin 先用 TLS ALPN 探测，协商到 h2 则复用同一个 socket 建会话，
 *   否则回落到 https agent，并把 origin 记为 h1 负缓存，避免每条请求都探测；
 * - 请求头由调用方（ProxyService.buildUpstreamHeaders）产出，这里只做协议适配；
 * - 超时只约束「等到响应头」，abort 同时覆盖 h1 与 h2 的取消。
 */

const MAX_UPSTREAM_SOCKETS = 64
const PROTOCOL_CACHE_TTL = 10 * 60 * 1000
const PROTOCOL_CACHE_LIMIT = 64
const H2_IDLE_TIMEOUT = 60 * 1000
// 等对端 SETTINGS 的兜底时长：正常几毫秒内到达，收不到就按默认并发上限继续
const H2_SETTINGS_TIMEOUT = 2 * 1000
const RETRYABLE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'])
const STALE_SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED'])
// HTTP/2 禁止出现的连接级头，出现即被 Node 拒绝
const H2_FORBIDDEN_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'host',
])

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: MAX_UPSTREAM_SOCKETS })
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: MAX_UPSTREAM_SOCKETS })

// origin -> 已确认可用的 h2 会话
const h2Sessions = new Map<string, http2.ClientHttp2Session>()
// origin -> 正在进行的探测，并发请求共用一次握手
const h2Pending = new Map<string, Promise<http2.ClientHttp2Session>>()
// origin -> h1 负缓存到期时间
const h1Until = new Map<string, number>()

export interface UpstreamTarget {
  protocol: string
  hostname: string
  port: string | number
  host: string
  path: string
}

export interface UpstreamInit {
  method: string
  headers: http.OutgoingHttpHeaders
  body?: Buffer | null
  // 请求体从 exchange.writable 写入（req.pipe），此模式下不做失效连接重试
  streaming?: boolean
  retryable?: boolean
  timeoutMs: number
  // 仅供测试注入自签 CA，生产留空
  tls?: Pick<tls.ConnectionOptions, 'ca' | 'rejectUnauthorized' | 'servername'>
}

export interface UpstreamResponse {
  statusCode: number
  statusMessage?: string
  headers: http.IncomingHttpHeaders
  body: Readable
  // 实际使用的上游协议，取值与 DevTools 的 Protocol 列同形：'h2' / 'http/1.1'
  protocol: string
}

export interface UpstreamHandlers {
  onSocket?: (socket: Socket | undefined, reused: boolean) => void
  onFinish?: () => void
  onResponse: (resp: UpstreamResponse) => void
  onError: (err: Error) => void
  onRetry?: () => void
}

export interface UpstreamExchange {
  writable: Writable
  end(body?: Buffer | null): void
  abort(err?: Error): void
}

class H1FallbackError extends Error {
  constructor() {
    super('upstream negotiated http/1.1')
    this.name = 'H1FallbackError'
  }
}

/** 复用连接被上游关闭后，是否可以安全地重建连接重试一次 */
export function shouldRetryStaleSocket(input: {
  reused: boolean
  method: string
  bodyKind: 'none' | 'buffer' | 'stream'
  written: boolean
  error: unknown
}): boolean {
  if (!input.reused || input.written || input.bodyKind === 'stream') return false
  if (!RETRYABLE_METHODS.has(input.method.toUpperCase())) return false
  const code = (input.error as NodeJS.ErrnoException | null | undefined)?.code
  if (code != null && STALE_SOCKET_CODES.has(code)) return true
  const message = input.error instanceof Error ? input.error.message : String(input.error ?? '')
  return message.includes('socket hang up')
}

function toH2Headers(method: string, path: string, authority: string,
  headers: http.OutgoingHttpHeaders): http2.OutgoingHttpHeaders {
  const result: http2.OutgoingHttpHeaders = {
    ':method': method,
    ':path': path,
    ':authority': authority,
  }
  for (const [rawName, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const name = rawName.toLowerCase()
    if (H2_FORBIDDEN_HEADERS.has(name)) continue
    result[name] = value
  }
  return result
}

function stripPseudoHeaders(headers: http2.IncomingHttpHeaders): http.IncomingHttpHeaders {
  const result: http.IncomingHttpHeaders = {}
  for (const [name, value] of Object.entries(headers)) {
    if (name.startsWith(':') || value === undefined) continue
    result[name] = value
  }
  return result
}

function isGoAwayError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code
  return code === 'ERR_HTTP2_GOAWAY_SESSION' || code === 'ERR_HTTP2_INVALID_SESSION'
}

/**
 * REFUSED_STREAM 表示服务端没有处理这条流，按 HTTP/2 语义可以安全重试；
 * 常见于客户端在收到 SETTINGS 之前超发了并发流。
 */
function isRefusedStream(err: unknown) {
  const message = (err as Error | null | undefined)?.message ?? ''
  return message.includes('REFUSED_STREAM')
}

function isH1Cached(origin: string): boolean {
  const until = h1Until.get(origin)
  if (until == null) return false
  if (until > Date.now()) return true
  h1Until.delete(origin)
  return false
}

function markH1(origin: string) {
  if (h1Until.size >= PROTOCOL_CACHE_LIMIT) {
    const oldest = h1Until.keys().next().value
    if (oldest != null) h1Until.delete(oldest)
  }
  h1Until.set(origin, Date.now() + PROTOCOL_CACHE_TTL)
}

function evictSession(origin: string, session: http2.ClientHttp2Session) {
  if (h2Sessions.get(origin) === session) h2Sessions.delete(origin)
}

function registerSession(origin: string, session: http2.ClientHttp2Session) {
  h2Sessions.set(origin, session)
  const evict = () => evictSession(origin, session)
  session.on('close', evict)
  session.on('goaway', evict)
  session.on('error', evict)
  // 空闲一段时间后优雅关闭：在途流不受影响，新请求会新建会话
  session.setTimeout(H2_IDLE_TIMEOUT, () => session.close())
}

/** 用一次 TLS 握手判断目标是否支持 h2；协商回 http/1.1 时抛 H1FallbackError */
function probeH2(target: UpstreamTarget, origin: string, init: UpstreamInit,
  onProbeSocket: (socket: Socket) => void): Promise<http2.ClientHttp2Session> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: target.hostname,
      port: Number(target.port),
      servername: isIP(target.hostname) ? undefined : target.hostname,
      ALPNProtocols: ['h2', 'http/1.1'],
      ...init.tls,
    })
    onProbeSocket(socket)

    const fail = (err: Error) => {
      socket.destroy()
      reject(err)
    }
    const failClosed = () => fail(new Error('upstream tls connection closed before handshake'))
    socket.once('error', fail)
    socket.once('close', failClosed)
    socket.once('secureConnect', () => {
      socket.removeListener('error', fail)
      socket.removeListener('close', failClosed)
      if (socket.alpnProtocol !== 'h2') {
        socket.destroy()
        reject(new H1FallbackError())
        return
      }
      const session = http2.connect(origin, {
        createConnection: () => socket,
        settings: { enablePush: false },
      })
      // 收到服务端 SETTINGS 之前客户端按默认并发上限发流，服务端上限更小时首批流会被 REFUSED_STREAM。
      // 因此等 connect + remoteSettings 都到齐再交出会话，让后续流走 Node 的排队逻辑。
      let connected = false
      let settingsReady = false
      let settled = false
      const cleanup = () => {
        session.removeListener('connect', onConnect)
        session.removeListener('remoteSettings', onSettings)
        session.removeListener('error', onError)
        session.removeListener('close', onClose)
        clearTimeout(fallback)
      }
      const settle = () => {
        if (settled || !connected || !settingsReady) return
        settled = true
        cleanup()
        resolve(session)
      }
      const onConnect = () => {
        connected = true
        settle()
      }
      const onSettings = () => {
        settingsReady = true
        settle()
      }
      const onError = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      }
      const onClose = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error('upstream h2 session closed before ready'))
      }
      // 极少见的情况下对端不发 SETTINGS，按默认上限放行，不能让探测永远挂住
      const fallback = setTimeout(() => {
        settingsReady = true
        settle()
      }, H2_SETTINGS_TIMEOUT)
      fallback.unref?.()
      session.once('connect', onConnect)
      session.once('remoteSettings', onSettings)
      session.once('error', onError)
      session.once('close', onClose)
    })
  })
}

/**
 * 取 origin 对应的 h2 会话。返回 fresh 表示这次请求是否亲手完成了握手（用于耗时归因）。
 */
function ensureSession(target: UpstreamTarget, origin: string, init: UpstreamInit,
  onProbeSocket: (socket: Socket) => void): Promise<{ session: http2.ClientHttp2Session, fresh: boolean }> {
  const live = h2Sessions.get(origin)
  if (live != null && !live.closed && !live.destroyed) {
    return Promise.resolve({ session: live, fresh: false })
  }
  if (live != null) h2Sessions.delete(origin)

  const pending = h2Pending.get(origin)
  if (pending != null) return pending.then(session => ({ session, fresh: false }))

  const promise = probeH2(target, origin, init, onProbeSocket)
  h2Pending.set(origin, promise)
  return promise
    .then((session) => {
      registerSession(origin, session)
      return { session, fresh: true }
    })
    .finally(() => {
      if (h2Pending.get(origin) === promise) h2Pending.delete(origin)
    })
}

/** 关闭会话池与连接池，单测收尾与进程退出前调用 */
export function closeUpstreamTransport() {
  for (const session of h2Sessions.values()) session.destroy()
  h2Sessions.clear()
  h2Pending.clear()
  h1Until.clear()
  httpAgent.destroy()
  httpsAgent.destroy()
}

export function openUpstream(target: UpstreamTarget, init: UpstreamInit,
  handlers: UpstreamHandlers): UpstreamExchange {
  const isHttps = target.protocol === 'https:'
  const origin = `${target.protocol}//${target.host}`
  const streaming = init.streaming === true
  const bodyKind: 'none' | 'buffer' | 'stream' = streaming
    ? 'stream'
    : init.body == null ? 'none' : 'buffer'

  // 流式请求体先落在 PassThrough，探测/建连完成后再接上目标，保证背压不丢
  const passthrough = new PassThrough()
  let destination: http.ClientRequest | http2.ClientHttp2Stream | null = null
  let probeSocket: Socket | null = null
  let bodyBuffer: Buffer | null = null
  let ended = false
  let aborted = false
  let responded = false
  let errored = false
  let retried = false
  let goawayRetried = false
  let refusedRetried = false
  let activeSession: http2.ClientHttp2Session | null = null
  let reusedNow = false
  let timer: NodeJS.Timeout | null = null

  const clearTimer = () => {
    if (timer != null) clearTimeout(timer)
    timer = null
  }
  const armTimer = () => {
    clearTimer()
    timer = setTimeout(() => {
      if (responded || errored || aborted) return
      errored = true
      clearTimer()
      // 还在握手阶段的探测连接可以丢掉；已经交出会话后 socket 归会话所有，不能在这里销毁，
      // 否则会连带打断同会话的其他并发流
      if (probeSocket != null && !probeSocket.destroyed) probeSocket.destroy()
      destination?.destroy(new Error('proxy timeout'))
      // 复用会话上等到响应头超时，多半是这条连接已被上游半关闭：从池里摘掉并优雅关闭，
      // 让后续请求重新探测，而不是一直挂在这个不会再响应的会话上
      if (activeSession != null) {
        evictSession(origin, activeSession)
        if (!activeSession.closed && !activeSession.destroyed) activeSession.close()
      }
      handlers.onError(new Error('proxy timeout'))
    }, init.timeoutMs)
  }

  const finishError = (err: Error) => {
    if (errored || responded || aborted) return
    errored = true
    clearTimer()
    passthrough.destroy()
    handlers.onError(err)
  }

  const writeBufferedBody = (dest: Writable) => {
    if (bodyBuffer != null) dest.end(bodyBuffer)
    else dest.end()
  }

  const applyBody = (dest: Writable) => {
    if (streaming) {
      passthrough.pipe(dest)
      return
    }
    if (ended) writeBufferedBody(dest)
  }

  const openH1 = () => {
    if (aborted || errored) return
    let request: http.ClientRequest
    try {
      const options: https.RequestOptions = {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: init.method,
        path: target.path,
        headers: init.headers,
        agent: isHttps ? httpsAgent : httpAgent,
      }
      if (isHttps && init.tls != null) {
        options.ca = init.tls.ca
        options.rejectUnauthorized = init.tls.rejectUnauthorized
        options.servername = init.tls.servername
      }
      const transport = isHttps ? https : http
      request = transport.request(options, (upstreamResp) => {
        clearTimer()
        responded = true
        handlers.onResponse({
          statusCode: upstreamResp.statusCode ?? 502,
          statusMessage: upstreamResp.statusMessage,
          headers: upstreamResp.headers,
          body: upstreamResp,
          protocol: `http/${upstreamResp.httpVersion ?? '1.1'}`,
        })
      })
    } catch (err: any) {
      finishError(err)
      return
    }

    destination = request
    request.on('socket', (socket: Socket) => {
      reusedNow = !socket.connecting
      handlers.onSocket?.(socket, reusedNow)
    })
    request.on('finish', () => handlers.onFinish?.())
    request.on('error', (err) => {
      if (responded || errored || aborted) return
      const canRetry = init.retryable === true && !retried
        && shouldRetryStaleSocket({
          reused: reusedNow, method: init.method, bodyKind, written: false, error: err,
        })
      if (canRetry) {
        retried = true
        reusedNow = false
        handlers.onRetry?.()
        armTimer()
        openH1()
        return
      }
      finishError(err)
    })
    applyBody(request)
  }

  const openH2 = (session: http2.ClientHttp2Session, markReused: boolean) => {
    if (aborted || errored) return
    activeSession = session
    if (markReused) handlers.onSocket?.(session.socket as Socket | undefined, true)

    let stream: http2.ClientHttp2Stream
    try {
      stream = session.request(toH2Headers(init.method, target.path, target.host, init.headers),
        { endStream: false })
    } catch (err: any) {
      if (!goawayRetried && isGoAwayError(err)) {
        goawayRetried = true
        evictSession(origin, session)
        handlers.onRetry?.()
        void ensureSession(target, origin, init, (socket) => {
          probeSocket = socket
          handlers.onSocket?.(socket, false)
        })
          .then(({ session: next, fresh }) => {
            probeSocket = null
            openH2(next, !fresh)
          })
          .catch(finishError)
        return
      }
      finishError(err)
      return
    }

    destination = stream
    stream.on('response', (headers) => {
      clearTimer()
      responded = true
      handlers.onResponse({
        statusCode: Number(headers[':status'] ?? 502),
        headers: stripPseudoHeaders(headers),
        body: stream as unknown as Readable,
        protocol: 'h2',
      })
    })
    stream.on('error', (err) => {
      if (responded || errored || aborted) return
      // 服务端明确拒绝的流没有被处理，重开一条是安全的；此时 SETTINGS 已生效，Node 会按上限排队
      if (!refusedRetried && isRefusedStream(err)) {
        refusedRetried = true
        armTimer()
        openH2(session, false)
        return
      }
      finishError(err)
    })
    stream.on('finish', () => handlers.onFinish?.())
    applyBody(stream)
  }

  const start = () => {
    if (aborted || errored) return
    if (!isHttps || isH1Cached(origin)) {
      openH1()
      return
    }
    const live = h2Sessions.get(origin)
    if (live != null && !live.closed && !live.destroyed) {
      openH2(live, true)
      return
    }
    void ensureSession(target, origin, init, (socket) => {
      probeSocket = socket
      handlers.onSocket?.(socket, false)
    }).then(({ session, fresh }) => {
      if (aborted || errored) return
      // 握手结束，socket 已归会话所有，后续超时不能再把它当作可丢弃的探测连接
      probeSocket = null
      openH2(session, !fresh)
    }).catch((err: Error) => {
      if (err instanceof H1FallbackError) {
        markH1(origin)
        // 探测用的握手已经作废，重置耗时口径后改走 h1 新建连接
        handlers.onRetry?.()
        openH1()
        return
      }
      finishError(err)
    })
  }

  armTimer()
  process.nextTick(start)

  const exchange: UpstreamExchange = {
    writable: passthrough,
    end(body) {
      if (ended) return
      ended = true
      bodyBuffer = body ?? null
      if (destination != null) writeBufferedBody(destination)
      else if (streaming) passthrough.end(body ?? undefined)
    },
    abort(err) {
      if (aborted) return
      aborted = true
      clearTimer()
      if (probeSocket != null && !probeSocket.destroyed) probeSocket.destroy()
      destination?.destroy(err)
      passthrough.destroy()
      if (!responded) {
        errored = true
        if (err != null) handlers.onError(err)
      }
    },
  }
  return exchange
}
