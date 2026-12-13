// Composer 请求与回环契约：渲染层只负责编辑与提交，完整记录由代理链路统一产生。

export const COMPOSER_MAX_BODY = 10 * 1024 * 1024
export const COMPOSER_TIMEOUT_MS = 15000

export type ComposerBodyKind = 'none' | 'text' | 'json' | 'formUrlencoded' | 'base64'

export interface ComposerHeader {
  key: string
  value: string
  enabled?: boolean
}

export interface ComposerSendRequest {
  uid: string
  method: string
  url: string
  headers: ComposerHeader[]
  body?: {
    kind: ComposerBodyKind
    text?: string
    fields?: Array<[string, string]>
    base64?: string
  }
  /** upstream = 跳过 Mock；proxy = 按当前客户端规则 */
  mode: 'upstream' | 'proxy'
  replayOf?: string
}

export interface ComposerSendResult {
  correlationId: string
  statusCode?: number
  timeMs: number
}

export type ComposerErrorCode = 'M10-E04' | 'M10-E05' | 'M10-E06'

/** 业务错误：由 BaseRouter 转成 { code, errorCode, detail }，UI 按 errorCode 取文案 */
export class ComposerError extends Error {
  readonly code: ComposerErrorCode
  readonly detail?: string

  constructor(code: ComposerErrorCode, detail?: string) {
    super(code)
    this.name = 'ComposerError'
    this.code = code
    this.detail = detail
  }
}
