import type { MockHitMeta } from '@shared/mock.models'
import { ProxyMock } from '@shared/proxy.models'

export interface RequestStartInfo {
  sessionId: number
  // 请求发起的毫秒时间戳，与诊断记录、mock 判定共用同一个 at
  at: number
  url: string
  method: string
  headers: any
  requestData: any
  data: any
  requestBodySize?: number
  origin?: 'proxy' | 'composer'
  replayOf?: string
  correlationId?: string
}

export interface RequestEndInfo {
  sessionId: number
  url: string
  // 从请求发起到打这条记录经过的毫秒数
  elapsed: number
  statusCode: number
  responseHeaders: any
  responseData: any
  responseBodySize?: number
  isMock: boolean
  mock?: MockHitMeta
  timings?: ProxyMock.RequestTiming
  origin?: 'proxy' | 'composer'
  replayOf?: string
  correlationId?: string
}

export function requestStart(info: RequestStartInfo): ProxyMock.ProxyRequestRecord {
  return {
    id: info.sessionId,
    type: ProxyMock.ProxyType.REQUEST_START,
    url: info.url,
    method: info.method,
    headers: info.headers,
    requestData: info.requestData,
    requestBodySize: info.requestBodySize ?? 0,
    data: info.data,
    timestamp: info.at,
    origin: info.origin ?? 'proxy',
    replayOf: info.replayOf,
    correlationId: info.correlationId,
  }
}

export function requestEnd(info: RequestEndInfo): ProxyMock.ProxyRequestRecord {
  return {
    id: info.sessionId,
    url: info.url,
    type: ProxyMock.ProxyType.REQUEST_END,
    statusCode: info.statusCode,
    responseHeaders: info.responseHeaders,
    responseData: info.responseData,
    responseBodySize: info.responseBodySize ?? 0,
    time: info.elapsed,
    isMock: info.isMock,
    mock: info.mock,
    timings: info.timings,
    origin: info.origin ?? 'proxy',
    replayOf: info.replayOf,
    correlationId: info.correlationId,
  }
}

/**
 * 统计上报记录的主键取调用方给的递增会话号；未给时退回上报毫秒。
 * 请求/响应字段与普通请求同口径：详情页共用通用预览，开始与结束两条记录按同一个 id 覆盖。
 */
export function statRecord(at: number, statistics: ProxyMock.ProxyStatRecord['statistics'],
  info?: Partial<ProxyMock.ProxyRequestRecord>): ProxyMock.ProxyStatRecord {
  return {
    ...info,
    id: info?.id ?? at,
    type: ProxyMock.ProxyType.STATISTICS,
    timestamp: at,
    statistics,
  }
}
