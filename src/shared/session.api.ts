import { API_URL } from './api.const'
import { get, patch, post } from './base.api'
import type { ComposerSendRequest, ComposerSendResult } from './composer.models'
import {
  type PageResult,
  type SessionDoc,
  type SessionRecordDoc,
  type SessionRecordQuery,
  type SessionRecordSummaryDoc,
  type SessionStorageInfo,
} from './session.models'

export interface SessionListQuery {
  ownerUid: string
  uid?: string
  cursor?: string
  limit?: number
}

export function getSessions(query: SessionListQuery) {
  return get<PageResult<SessionDoc>>(API_URL.SESSIONS, undefined, query)
}

export function renameSession(ownerUid: string, sessionId: string, label: string) {
  return patch<SessionDoc>(API_URL.SESSION, undefined, undefined, { ownerUid, sessionId, label })
}

export function getSessionRecords(query: SessionRecordQuery) {
  return get<PageResult<SessionRecordSummaryDoc>>(API_URL.SESSION_RECORDS, undefined, query)
}

export function getSessionRecord(ownerUid: string, id: string) {
  return get<SessionRecordDoc>(API_URL.SESSION_RECORD, undefined, { ownerUid, id })
}

export function setSessionRecordFavorite(ownerUid: string, id: string, favorite: boolean) {
  return post<SessionRecordSummaryDoc>(API_URL.SESSION_RECORD_FAVORITE, undefined, undefined,
    { ownerUid, id, favorite })
}

export function deleteSessionRecords(ownerUid: string, ids: string[]) {
  return post<number>(API_URL.SESSION_RECORDS_DELETE, undefined, undefined, { ownerUid, ids })
}

export function clearSessionRecords(ownerUid: string, sessionId?: string) {
  return post<number>(API_URL.SESSION_RECORDS_CLEAR, undefined, undefined, { ownerUid, sessionId })
}

export function getSessionStorage() {
  return get<SessionStorageInfo>(API_URL.SESSION_STORAGE)
}

/** 回环发送只回传关联 id、状态码与耗时，完整响应由历史/实时记录展示 */
export function sendComposerRequest(request: ComposerSendRequest) {
  // 错误就地显示在表单里，不让全局 notify 再弹一次
  return post<ComposerSendResult>(API_URL.COMPOSER_SEND, undefined, undefined, request, { silentError: true })
}
