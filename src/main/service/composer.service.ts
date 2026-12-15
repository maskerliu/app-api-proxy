import { randomUUID } from 'crypto'
import http from 'http'
import https from 'https'
import { inject, injectable } from 'inversify'
import { API_URL } from '@shared/api.const'
import {
  COMPOSER_MAX_BODY, COMPOSER_TIMEOUT_MS, ComposerError,
  type ComposerFormField, type ComposerSendRequest, type ComposerSendResult,
} from '@shared/composer.models'
import {
  APPMOCK_BYPASS_MOCK_HEADER, APPMOCK_CORRELATION_ID_HEADER, APPMOCK_INTERNAL_HEADERS,
  APPMOCK_ORIGIN_HEADER, APPMOCK_REPLAY_OF_HEADER, HOP_BY_HOP_HEADERS, isHeaderName,
  MOCK_HOST_HEADER, MOCK_UID_HEADER,
} from '@shared/http-header'
import { IOC_TYPES } from '../constants'
import { CommonService, DEFAULT_PORT } from './common.service'
import { PushService } from './push.service'

/** 用户填写的内部头一律由服务端重写，避免伪造归属或直连标记 */
const SKIP_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS, 'host', 'content-length', MOCK_HOST_HEADER, MOCK_UID_HEADER,
  ...APPMOCK_INTERNAL_HEADERS,
])

const BODY_KINDS = new Set(['none', 'text', 'json', 'formUrlencoded', 'formData', 'binary'])

export interface ComposerOptions {
  /** 只用于单测压缩超时等待；运行时固定 15s */
  timeoutMs?: number
}

interface LoopbackTarget {
  origin: string
  path: string
}

interface EncodedBody {
  buffer?: Buffer
  /** 需要服务端补齐的 Content-Type（表单类型与文件 MIME） */
  contentType?: string
}

function invalid(detail: string): ComposerError {
  return new ComposerError('M10-E05', detail)
}

/** 引号与换行会破坏 multipart 头，按 RFC 7578 做最小转义 */
function formName(value: string): string {
  return value.replace(/"/g, '%22').replace(/[\r\n]+/g, ' ')
}

function encodeFormData(form: ComposerFormField[] | undefined): EncodedBody {
  const boundary = `----AppMockBoundary${randomUUID().replace(/-/g, '')}`
  const chunks: Buffer[] = []
  for (const field of form ?? []) {
    if (field?.enabled === false) continue
    const key = String(field?.key ?? '').trim()
    if (key === '') continue
    if (field.type === 'file') {
      if (field.base64 == null) throw invalid('form file')
      const fileName = formName(String(field.fileName ?? 'file'))
      chunks.push(Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${formName(key)}"; filename="${fileName}"\r\n`
        + `Content-Type: ${String(field.mime || 'application/octet-stream')}\r\n\r\n`
      ))
      chunks.push(Buffer.from(field.base64, 'base64'))
      chunks.push(Buffer.from('\r\n'))
      continue
    }
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${formName(key)}"\r\n\r\n`
      + `${String(field.value ?? '')}\r\n`
    ))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return {
    buffer: Buffer.concat(chunks as unknown as Uint8Array[]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

function bodyOf(body: ComposerSendRequest['body']): EncodedBody {
  if (body == null || body.kind == null || body.kind === 'none') return {}
  if (!BODY_KINDS.has(body.kind)) throw invalid(`body.kind: ${body.kind}`)
  if (body.kind === 'binary') {
    return { buffer: Buffer.from(body.base64 ?? '', 'base64'), contentType: body.mime || undefined }
  }
  if (body.kind === 'formData') return encodeFormData(body.form)
  if (body.kind === 'formUrlencoded') {
    const params = new URLSearchParams()
    for (const [key, value] of body.fields ?? []) params.append(key, value ?? '')
    return {
      buffer: Buffer.from(params.toString()),
      contentType: 'application/x-www-form-urlencoded',
    }
  }
  return { buffer: Buffer.from(body.text ?? '') }
}

function addHeader(headers: Record<string, string | string[]>, key: string, value: string): void {
  const current = headers[key]
  if (current == null) headers[key] = value
  else if (Array.isArray(current)) current.push(value)
  else headers[key] = [current, value]
}

@injectable()
export class ComposerService {
  @inject(IOC_TYPES.CommonService)
  private commonService: CommonService

  @inject(IOC_TYPES.PushService)
  private pushService: PushService

  private readonly timeoutMs: number

  constructor(options: ComposerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? COMPOSER_TIMEOUT_MS
  }

  /** 回环请求走本机代理，记录、Mock 判定与来源标记都复用现有链路 */
  public async send(request: ComposerSendRequest): Promise<ComposerSendResult> {
    const uid = String(request?.uid ?? '').trim()
    if (uid === '' || !this.pushService.hasClient(uid)) throw invalid('uid')
    const method = String(request?.method ?? '').trim().toUpperCase()
    if (!isHeaderName(method)) throw invalid('method')
    if (request?.mode !== 'upstream' && request?.mode !== 'proxy') throw invalid('mode')

    const target = this.targetOf(request?.url)
    const encoded = bodyOf(request?.body)
    const body = encoded.buffer
    // 先判大小再发环，避免把一个已经超限的请求压进内存队列
    if (body != null && body.length > COMPOSER_MAX_BODY) {
      throw new ComposerError('M10-E04', `${body.length}`)
    }

    const correlationId = randomUUID()
    const headers = this.headersOf(request)
    // form-data 的 boundary 必须与正文一致，强制覆盖用户填的 Content-Type；其余类型只在缺失时补齐
    if (encoded.contentType != null
      && (encoded.contentType.startsWith('multipart/form-data') || headers['content-type'] == null)) {
      headers['content-type'] = encoded.contentType
    }
    headers[MOCK_HOST_HEADER] = target.origin
    headers[MOCK_UID_HEADER] = uid
    headers[APPMOCK_ORIGIN_HEADER] = 'composer'
    headers[APPMOCK_CORRELATION_ID_HEADER] = correlationId
    if (request.mode === 'upstream') headers[APPMOCK_BYPASS_MOCK_HEADER] = '1'
    const replayOf = String(request.replayOf ?? '').trim()
    if (replayOf !== '') headers[APPMOCK_REPLAY_OF_HEADER] = replayOf
    if (body != null) headers['content-length'] = String(body.length)

    const protocol = this.commonService.serverConfig.protocol === 'https' ? 'https:' : 'http:'
    const port = Number(this.commonService.serverConfig.port ?? DEFAULT_PORT)
    // 代理入口挂在 /_proxy 下：不带前缀会落到静态资源/404，不进代理链路也就不会产生记录
    const loopbackPath = `${API_URL.Proxy}${target.path}`
    return this.loopback(protocol, port, method, loopbackPath, headers, body, correlationId)
  }

  /** 目标只允许 http/https，且进环路径与查询串都来自用户填写的 URL */
  private targetOf(raw: string | undefined): LoopbackTarget {
    let url: URL
    try {
      url = new URL(String(raw ?? '').trim())
    } catch {
      throw invalid('url')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('url protocol')
    if (url.username !== '' || url.password !== '') throw invalid('url credentials')
    return {
      origin: `${url.protocol}//${url.host}`,
      path: `${url.pathname}${url.search}`,
    }
  }

  private headersOf(request: ComposerSendRequest): Record<string, string | string[]> {
    const headers: Record<string, string | string[]> = {}
    for (const item of request.headers ?? []) {
      if (item?.enabled === false) continue
      const key = String(item?.key ?? '').trim().toLowerCase()
      if (!isHeaderName(key) || SKIP_HEADERS.has(key)) continue
      addHeader(headers, key, String(item?.value ?? ''))
    }
    return headers
  }

  private loopback(protocol: string, port: number, method: string, path: string,
    headers: Record<string, string | string[]>, body: Buffer | undefined,
    correlationId: string): Promise<ComposerSendResult> {
    const started = performance.now()
    return new Promise<ComposerSendResult>((resolve, reject) => {
      const transport = protocol === 'https:' ? https : http
      const req = transport.request({
        protocol,
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers,
        // 本机自签证书不该阻断回环；不设 agent 让每个请求独立建连，避免复用失效连接
        ...(protocol === 'https:' ? { rejectUnauthorized: false } : {}),
      }, (resp) => {
        // 记录已由代理链路完整产生，这里只排空 socket，不把 Body 回传给前端
        resp.resume()
        resolve({
          correlationId,
          statusCode: resp.statusCode,
          timeMs: Math.round(performance.now() - started),
        })
      })
      req.setTimeout(this.timeoutMs, () => req.destroy(new Error('composer timeout')))
      req.on('error', err => reject(new ComposerError('M10-E06', err.message)))
      req.end(body ?? undefined)
    })
  }
}
