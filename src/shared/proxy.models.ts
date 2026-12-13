import type { Connection } from 'sockjs'
import type { MockHitMeta, MockLimitState, MockMatchRule, MockMatchWarning } from './mock.models'

/**
 * 纯模型层：只包含类型、枚举、无副作用的类与常量，
 * 可被主进程安全引入，不得依赖 axios / vant 等渲染层库。
 */
export namespace ProxyMock {

  /**
   * 单条代理响应记录保留的正文上限：超过后转发链路只保留前 1MB。
   * 列表的响应体大小也读这条线标黄，超过即提示体积过大。
   */
  export const RECORD_BODY_LIMIT = 1024 * 1024

  export type ProxyConfig = {
    status: boolean,
    delay: number
  }

  export interface StatisticRecord {
    app_id: string
    app_version: string
    os: string
    rule: string
    pageId: string
    elementId: string
    event_id: number
    arg1: string
    arg2: string
    arg3: string
    args: string
    desc: string
  }

  /**
   * 真实转发请求的阶段耗时。除 reused 外全部可选：失败请求只保留已完成阶段，
   * Mock 命中、413、WebSocket、统计上报与旧记录都没有这个字段。
   */
  export interface RequestTiming {
    dnsMs?: number // 复用连接时为 0
    tcpMs?: number // 复用连接时为 0
    tlsMs?: number // 仅 https；复用连接时为 0
    sendMs?: number // 连接就绪 → 请求体写完
    waitMs?: number // 请求体写完 → 响应头首字节
    downloadMs?: number // 响应头首字节 → 响应体收完
    overheadMs?: number // 总耗时扣除上述阶段；仅完整响应时计算
    reused: boolean // 是否复用已有连接
    upstreamProtocol?: string // 拿到响应头时的上游协议：h2 / http/1.1；失败与无上游记录没有该字段
  }

  export interface ProxyRequestRecord {
    id: number
    type: number
    // 发起这次请求的客户端 uid（桌面端或扫码注册的设备）；渲染层据此按所选客户端分流列表
    uid?: string
    // _idx?: string // 列表索引
    timestamp?: number // 请求发起时间
    method?: string
    url?: string
    statusCode?: number // 请求状态
    time?: number // 请求耗时
    isMock?: boolean // 是否为Mock数据
    headers?: any // 请求头
    requestData?: any // 请求参数
    requestBodySize?: number // 请求体原始字节数
    data?: any
    responseHeaders?: any // 响应头
    responseData?: any // 响应数据
    responseBodySize?: number // 响应体原始字节数（截断前）
    // R1 命中/未命中元数据，仅 REQUEST_END 携带
    mock?: MockHitMeta
    // 真实转发的阶段耗时，仅 REQUEST_END 携带；Mock 命中与失败请求按可用阶段给出
    timings?: RequestTiming
    // 记录来源：Composer/重放回环注入的内部头解析结果，真实客户端缺省为 proxy
    origin?: 'proxy' | 'composer'
    // 重放时指向原记录 id，供详情跳回
    replayOf?: string
    // 一次 Composer 发送的关联 id，渲染层用它选中新记录
    correlationId?: string
  }

  export interface MockResponse {
    statusCode: number
    headers?: Record<string, any>
    data?: any
    // 有效延迟（变体覆盖设备级延迟）；未设置时使用设备级延迟
    delay?: number
  }

  export type MockBodyType = 'json' | 'xml' | 'text' | 'binary'
  export type MockBodyEncoding = 'utf8' | 'base64'

  // 同名头可能多值（如 set-cookie），存储层用数组表达
  export interface MockResponseHeaders {
    [name: string]: string | string[]
  }

  export interface MockResponseDef {
    statusCode: number
    headers: MockResponseHeaders
    body: string
    bodyType: MockBodyType
    bodyEncoding?: MockBodyEncoding
    delayMs: number
  }

  export interface MockVariant extends MockResponseDef {
    id: string
    name: string
    updatedAt?: number
  }

  export interface MockRecordSource {
    method?: string
    url?: string
    statusCode?: number
    headers?: any
    capturedAt?: number
  }

  export interface MockRecord {
    // 新建记录尚未落库时为 null，保存路径与缓存以 `== null` 判定；落库后恒为 id
    id: string | null
    ruleId: string | null
    name: string
    // 展示与旧版本兼容字段；唯一性由 matchFingerprint 决定，仅有 match 时可为空
    url?: string
    // R1 匹配条件；历史记录在 v3→v4 迁移时生成
    match?: MockMatchRule
    matchInvalid?: string
    matchFingerprint?: string
    // 列表接口返回的冲突标记，不持久化
    matchWarnings?: MockMatchWarning[]
    response: MockResponseDef
    variants: MockVariant[]
    activeVariantId: string | null
    source?: MockRecordSource
    createdAt: number
    updatedAt: number
  }

  export interface MockRecordSaveResult {
    id: string
    updatedAt: number
  }

  /**
   * 批量翻转启用位的结果。三种去向各占一个数：「本来就开着」与「打不开」混成一个数的话，
   * 结果页那句「已启用 N 条」就说不清这次点击到底动了多少条。
   */
  export interface MockRecordEnableResult {
    /** 这一次从停用改成启用的记录 id */
    enabled: string[]
    /** 库里本来就处于启用态、一个字节都没写的条数 */
    alreadyEnabled: number
    /** 打不开的条数：读不到、不是记录文档、没有匹配条件（压根没有启用位），或落库被顶回 */
    unavailable: number
  }

  export interface ProxyStatRecord extends ProxyRequestRecord {
    statistics: {
      bps: StatisticRecord[]
    }
  }

  export type SocketPhase = 'open' | 'frames' | 'close'
  export type SocketDirection = 'c2s' | 's2c'
  // 帧级 opcode；`close` 为预留值，当前关闭信息统一走 SocketRecord 的 closeCode/closeReason/closeBy
  export type SocketOpcode = 'text' | 'binary' | 'ping' | 'pong' | 'close'
  export type SocketCloseBy = 'client' | 'upstream' | 'proxy'

  // 一条 WS 会话最多保留的消息帧数，主进程截断与渲染层兜底共用同一个值
  export const SOCKET_MAX_FRAMES = 1000

  export interface SocketFrame {
    seq: number
    dir: SocketDirection
    opcode: SocketOpcode
    at: number // 相对连接开始的毫秒数
    size: number // 原始字节数
    data: string // 文本原样；二进制 base64；超限截断
    encoding: 'utf8' | 'base64'
    truncated?: boolean
    // 预留：WS Mock（握手/脚本/消息回复）尚未实现，当前没有写入方
    mock?: boolean
  }

  export interface SocketRecord extends ProxyRequestRecord {
    type: ProxyType.SOCKET
    wsPhase: SocketPhase
    wsId: number
    // 握手阶段
    subprotocol?: string
    requestHeaders?: Record<string, string | string[]>
    responseHeaders?: Record<string, string | string[]>
    // 消息阶段
    frames?: SocketFrame[]
    // 结束阶段
    closeCode?: number
    closeReason?: string
    closeBy?: SocketCloseBy
    bytesSent?: number
    bytesReceived?: number
    frameCount?: number
    droppedFrames?: number
    // 失败诊断（WS-E01 ~ WS-E12）
    errorCode?: string
    errorMessage?: string
  }

  export enum SocketErrorCode {
    MISSING_TARGET = 'WS-E01',
    // 预留：UID 未注册的连接仍会被代理并广播，当前不会抛出该错误码
    UNKNOWN_UID = 'WS-E02',
    UNSUPPORTED_PROTOCOL = 'WS-E03',
    CONNECT_FAILED = 'WS-E04',
    TLS_FAILED = 'WS-E05',
    UPSTREAM_REJECTED = 'WS-E06',
    HANDSHAKE_TIMEOUT = 'WS-E07',
    SUBPROTOCOL_MISMATCH = 'WS-E08',
    UNSUPPORTED_VERSION = 'WS-E09',
    TOO_MANY_CONNECTIONS = 'WS-E10',
    MESSAGE_TOO_LARGE = 'WS-E11',
    INTERNAL_ERROR = 'WS-E12',
  }

  export class MockRule {
    _id: string
    _rev: string
    name: string
    desc: string
    isMock?: boolean = false
    // 规则文档落库时由仓库层写入（见 MockRuleDoc），未保存的新场景没有这两个值，导出时留空
    createdAt?: number
    updatedAt?: number
    // 仅渲染层使用的列表缓存，不参与持久化；key 为记录 ID
    requests: Map<string, MockRecord> = new Map()
    // 规则详情接口返回的记录规模提示，不持久化
    limitState?: MockLimitState
  }

  export interface MockRecordPage {
    items: MockRecord[]
    hasMore: boolean
  }

  export function defaultResponse(): MockResponseDef {
    return {
      statusCode: 200,
      headers: {},
      body: '',
      bodyType: 'json',
      delayMs: 0
    }
  }

  // 有效响应：activeVariantId 命中变体时使用变体，否则回退基础响应
  export function effectiveResponse(record: MockRecord): MockResponseDef {
    if (record?.activeVariantId) {
      const variant = record.variants?.find(it => it.id === record.activeVariantId)
      if (variant != null) return variant
    }
    return record?.response ?? defaultResponse()
  }

  export interface MsgPushClient extends ClientInfo {
    username: string
    conn?: Connection
  }

  export type ClientKind = 'viewer' | 'device'

  export interface ClientInfo {
    connId: string
    uid: string
    ip: string
    port: number
    username?: string
    // viewer: 通过 SockJS 注册的 UI；device: 通过注册地址接入的被调试设备
    kind?: ClientKind
    ownerUid?: string // device 归属的 viewer uid
  }

  export interface RegisterResult {
    uid: string
    ownerUid?: string
    // 下一次注册地址里要用的 uid，只在 DEVICE_REGISTERED 里下发
    registerUid?: string
    message?: string
  }

  export enum PushMsgType {
    TXT = 0,
    CMD = 1,
  }

  export enum CMDType {
    REGISTER = 0, // client -> server: 请求注册，由服务端分配 uid
    KICKDOWN = 1,
    RECONNECT = 2,
    BROADCAST = 3,
    REGISTERED = 4, // server -> client: 注册成功，content 为新的 uid
    DEVICE_REGISTERED = 5 // server -> viewer: 有设备通过注册地址接入，content 为设备 uid
  }

  export enum BizType {
    IM = 0,
    Proxy = 1,
    ClientInfos = 2,
    MockStatus = 3,
    // 渲染层切换「埋点」勾选时下发，决定是否把上报体转发到埋点规则服务
    StatForward = 4,
  }

  export interface PushMsg<T> {
    type: PushMsgType
    from?: string
    to?: string
    payload?: PushMsgPayload<T>
  }

  export interface PushMsgPayload<T> {
    type: BizType | CMDType
    content: T
  }

  export enum ProxyType {
    REQUEST = 5010,
    REQUEST_START = 5011,
    REQUEST_END = 5012,
    STATISTICS = 5020,
    SOCKET = 5030,
  }
}
