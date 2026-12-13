import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-service-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_SERVICE_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_SERVICE_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRepo } = await import('@main/repository/session.repo')
const { SessionRecordService } = await import('@main/service/session-record.service')
const { SessionService } = await import('@main/service/session.service')
const docs = await import('@main/repository/session.docs')

const OWNER = 'owner-service'

let index = 0
function bundleOf(sessionId: string, ownerUid: string, capturedAt: number, uid = 'u1') {
  const seq = docs.captureSeq(capturedAt, index++)
  const record = docs.buildRecordDoc({
    id: index,
    type: 1,
    method: 'GET',
    url: `https://api.test/items/${index}`,
    headers: {},
    statusCode: 200,
  } as any, { sessionId, ownerUid, uid, origin: 'proxy', capturedAt })
  const summary = docs.buildSummaryDoc(record, {
    sessionId, ownerUid, uid, origin: 'proxy', seq, bytes: 100 + index,
  })
  return { record, summary, bytes: 100 + index }
}

async function createSession(repo: InstanceType<typeof SessionRepo>, sessionId: string, ownerUid: string) {
  const session = docs.newSessionDoc({ ownerUid, uid: 'u1', label: sessionId, startedAt: 1_700_000_000_000 })
  session._id = sessionId
  const first = bundleOf(sessionId, ownerUid, 1_700_000_100_000)
  const second = bundleOf(sessionId, ownerUid, 1_700_000_200_000)
  session.recordCount = 2
  session.bytes = first.bytes + second.bytes
  await repo.saveSession(session)
  await repo.putDocs([first.record, first.summary, second.record, second.summary])
  return { session, first, second }
}

describe('会话历史服务', () => {
  let repo: InstanceType<typeof SessionRepo>
  let service: InstanceType<typeof SessionService>

  before(async () => {
    repo = new SessionRepo()
    await repo.init()
    const recorder = new SessionRecordService({ autoCleanup: false })
    ;(recorder as any).repo = repo
    service = new SessionService()
    ;(service as any).repo = repo
    ;(service as any).recorder = recorder
  })

  after(async () => {
    await repo.close()
    try {
      rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // Windows 下 PouchDB 视图库句柄可能延迟释放，临时目录交给系统清理
    }
  })

  it('收藏写入摘要，详情按 owner 校验', async () => {
    const { session, first } = await createSession(repo, 'ses_favorite', OWNER)

    const favorite = await service.setFavorite(OWNER, first.summary._id, true)
    assert.equal(favorite.favorite, true)
    const page = await service.listRecords({ ownerUid: OWNER, sessionId: session._id, favorite: true })
    assert.deepEqual(page.items.map(it => it._id), [first.summary._id])

    const record = await service.getRecord(OWNER, first.record._id)
    assert.equal(record.sessionId, session._id)
    await assert.rejects(() => service.getRecord('owner-other', first.record._id))
  })

  it('批量删除同时删摘要与完整记录，并扣减会话计数', async () => {
    const { session, first } = await createSession(repo, 'ses_delete', OWNER)

    const removed = await service.deleteRecords(OWNER, [first.summary._id])
    assert.equal(removed, 1)
    assert.equal(await service.deleteRecords('owner-other', [first.summary._id]), 0)

    const stored = await repo.getSession(session._id)
    assert.equal(stored?.recordCount, 1)
    const left = await service.listRecords({ ownerUid: OWNER, sessionId: session._id })
    assert.equal(left.items.length, 1)
    assert.equal(await repo.getRecord(first.record._id), null)
    assert.equal(await repo.getSummary(first.summary._id), null)
  })

  it('按会话清空只影响该会话，计数归零', async () => {
    const { session } = await createSession(repo, 'ses_clear_one', OWNER)
    const other = await createSession(repo, 'ses_clear_keep', OWNER)

    const removed = await service.clearRecords(OWNER, session._id)
    assert.equal(removed, 2)
    assert.equal((await service.listRecords({ ownerUid: OWNER, sessionId: session._id })).items.length, 0)
    assert.equal((await service.listRecords({ ownerUid: OWNER, sessionId: other.session._id })).items.length, 2)
    assert.equal((await repo.getSession(session._id))?.recordCount, 0)
  })

  it('清空全部只删当前 owner 的历史', async () => {
    await createSession(repo, 'ses_clear_all_a', OWNER)
    await createSession(repo, 'ses_clear_all_b', OWNER)
    await createSession(repo, 'ses_clear_other', 'owner-keep')

    const removed = await service.clearRecords(OWNER)
    assert.ok(removed >= 4)
    assert.equal((await service.listRecords({ ownerUid: OWNER })).items.length, 0)
    assert.equal((await service.listRecords({ ownerUid: 'owner-keep' })).items.length, 2)
  })

  it('存储状态返回保留配置与增量计数', async () => {
    const stats = await repo.stats()
    const info = await service.getStorageInfo()
    assert.equal(info.retentionDays, 7)
    assert.equal(info.sizeLimitBytes, 2 * 1024 * 1024 * 1024)
    assert.equal(info.storageState, 'ready')
    assert.equal(info.droppedRecords, 0)
    assert.equal(info.lastCleanupAt, undefined)
    assert.equal(info.sessionCount, stats.sessionCount)
    assert.equal(info.recordCount, stats.recordCount)
    assert.equal(info.usedBytes, stats.usedBytes)
    assert.ok(info.sessionCount > 0)
  })
})
