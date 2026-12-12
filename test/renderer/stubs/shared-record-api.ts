// 录制面板组件测试用的 @shared 替身。
// 真实 barrel 会带入 axios/vant 等浏览器依赖，这里只拼出面板链路用到的纯模块，
// 并把 HTTP API 换成由 sharedApi 控制的可编程实现。

export { ProxyMock } from '../../../src/shared/proxy.models'
export { inferBodyType, sanitizeResponseHeaders } from '../../../src/shared/mock.validation'
export { levelOf } from '../../../src/shared/mock.models'

import type { MockRecord, MockRecordSaveResult, MockRule } from '../../../src/shared/proxy.models'
import type { MatchMockRequest, MatchMockResponse } from '../../../src/shared/mock.models'

interface StubCall {
  name: string
  args: any[]
}

export const sharedApi = {
  activeRuleId: '',
  rules: [] as MockRule[],
  detail: null as MockRule | null,
  savedRules: [] as MockRule[],
  savedRecords: [] as MockRecord[],
  deletedRecordIds: [] as string[],
  calls: [] as StubCall[],
  reset() {
    this.activeRuleId = ''
    this.rules = []
    this.detail = null
    this.savedRules = []
    this.savedRecords = []
    this.deletedRecordIds = []
    this.calls = []
  },
}

let ruleSeq = 0
let recordSeq = 0

function recordCall(name: string, args: any[]) {
  sharedApi.calls.push({ name, args })
}

export async function getActiveMockRule(): Promise<string> {
  recordCall('getActiveMockRule', [])
  return sharedApi.activeRuleId
}

export async function searchMockRules(keyword: string): Promise<MockRule[]> {
  recordCall('searchMockRules', [keyword])
  if (keyword === '') return sharedApi.rules.slice()
  return sharedApi.rules.filter(it => it.name.includes(keyword))
}

export async function getMockRuleDetail(ruleId: string): Promise<MockRule> {
  recordCall('getMockRuleDetail', [ruleId])
  const detail = sharedApi.detail
  if (detail == null || detail._id !== ruleId) throw new Error('ruleMissing')
  return detail
}

export async function saveMockRule(mockRule: MockRule): Promise<string> {
  recordCall('saveMockRule', [mockRule])
  if (mockRule._id == null || mockRule._id === '') mockRule._id = `rule-new-${++ruleSeq}`
  sharedApi.savedRules.push(mockRule)
  return mockRule._id
}

export async function saveMockRecord(record: MockRecord, expectedUpdatedAt?: number,
  options?: unknown): Promise<MockRecordSaveResult> {
  recordCall('saveMockRecord', [record, expectedUpdatedAt, options])
  const id = record.id ?? `record-new-${++recordSeq}`
  const updatedAt = Date.now()
  sharedApi.savedRecords.push({ ...record, id, updatedAt })
  return { id, updatedAt }
}

export async function getMockRecord(recordId: string, options?: unknown): Promise<MockRecord> {
  recordCall('getMockRecord', [recordId, options])
  return sharedApi.savedRecords.find(it => it.id === recordId) ?? null
}

export async function getMockRecordByUrl(ruleId: string, url: string,
  options?: unknown): Promise<MockRecord> {
  recordCall('getMockRecordByUrl', [ruleId, url, options])
  return null
}

export async function matchMockRecord(request: MatchMockRequest,
  options?: unknown): Promise<MatchMockResponse> {
  recordCall('matchMockRecord', [request, options])
  return { matched: false } as MatchMockResponse
}

export async function deleteMockRecord(recordId: string): Promise<boolean> {
  recordCall('deleteMockRecord', [recordId])
  sharedApi.deletedRecordIds.push(recordId)
  return true
}
