import type { MockShareConfig } from './mock.share'

export enum BizCode {
  SUCCESS = 8000,
  FAIL = 9000,
  ERROR = 4000,
}

export interface BizResponse<T> {
  code: number
  msg?: string
  data?: T
  // 结构化业务错误附加字段（Mock 匹配引擎使用；errorCode 与 msg 内容一致）
  errorCode?: string
  detail?: string
  existingRecordId?: string
  issues?: Array<{ code: string; field?: string; detail?: string }>
}

/**
 * @public
 */
export class BizFail {
  code: BizCode
  msg: string

  constructor(code: number, msg: string) {
    if (code < 10000 || code >= BizCode.FAIL) throw 'biz code must between 9000~10000'
    this.code = code
    this.msg = msg
  }
}

/**
 * @public
 */
export interface UserDevice {
  os: string, // 操作系统
  version: string, // 系统版本
  brand: string, // 品牌
  model: string, // 型号
}

/**
 * @public
 */
export enum UserNetwork {
  UNKNOWN,
  Ethernet, // 有线
  WIFI, // 无线
  G2, // 2G
  G3, // 3G
  G4, // 4G
  G5, // 5G
}
/**
 * @public
 */
export interface BizContext {
  token?: string,
  uid?: string, // 用户ID
  did: string | null, // 设备ID
  scheme: string, // UserAgent example: mapi/1.0
  network: UserNetwork,
  deviceInfo: UserDevice,
  appId: string,
  version: string, // app version
  channel: string // app channel
}

export interface Paged<T> {
  data: Array<T>
  page: any
  totalPage: number
  isEnd: boolean
}


export interface AppInfo {
  env: string
  version: string
  bundleId: string
}

export interface LocalIP {
  address: string
  netmask: string
  family: string
  mac: string
  internal: boolean
  cidr: string | null
  name: string
}

// 应用更新服务默认地址：GitHub Release 的 latest/download 通道，客户端在其下读取
// version-<platform>-<arch>.json；仓库迁移或改名时只改这一处。
export const DEFAULT_UPDATE_SERVER = 'https://github.com/maskerliu/app-api-proxy/releases/latest/download'

// 埋点规则服务默认地址：设置里可直接填完整 ingest 入口，转发与「查看埋点抓包」都从它派生
export const DEFAULT_STAT_RULE_SERVER = 'http://47.100.132.84:41126/et/api/verify/ingest'

// 埋点请求地址默认值：命中这个路径（含其子路径）的请求按埋点上报处理
export const DEFAULT_STAT_REQUEST_URL = '/burying-point'

export interface LocalServerConfig {

  platform: string
  arch: string
  updateServer?: string
  protocol: string
  ip?: string
  port?: number
  portValid: boolean
  domain?: string
  ips?: Array<LocalIP>
  apiDefineServer?: string // API定义服务地址
  statRequestUrl?: string // 埋点请求地址：按路径判定哪些请求算埋点上报
  statRuleServer?: string // 埋点规则服务地址
  dataServer?: string // 流量代理服务地址
  status?: boolean // 流量代理服务是否开启
  mqttBroker?: string // MQTT Broker地址

  appVersion: string
  theme: string
  locales: string
  onboarded?: boolean // 是否已完成接入向导
  mockShare?: MockShareConfig // Mock 数据云共享：默认关闭，配置残缺时按关处理
}

export interface Version {
  forceUpdate: boolean
  fullUpdate: boolean
  restart: boolean
  updateUrl: string
  message: string
  version: string
  sha512: string
  releaseDate: string
}