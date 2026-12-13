import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

// 清理会扫全库，单独用一个临时目录，避免与其他用例的种子数据互相干扰。
// 两个用例按顺序执行：容量用例跑完会把自己的会话全部删掉，时间用例从空库开始。
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-cleanup-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_CLEANUP_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_CLEANUP_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRepo } = await import('@main/repository/session.repo')
const docs = await import('@main/repository/session.docs')

const OWNER = 'owner-1'

describe('会话清理', () => {
  let repo: InstanceType<typeof SessionRepo>

  before(async () => {
    repo = new SessionRepo()
    await repo.init()
  })

  after(async () => {
    await repo.close()
    try {
      rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      // Windows 下 PouchDB 视图库句柄可能延迟释放，临时目录交给系统清理
    }
  })

  async function seedSession(
    sessionId: string,
    startedAt: number,
    endedAt: number | undefined,
    records: Array<{ capturedAt: number; favorite?: boolean; bytes: number }>
  ) {
    const session = docs.newSessionDoc({ ownerUid: OWNER, uid: 'u1', label: sessionId, startedAt })
    session._id = sessionId
    session.endedAt = endedAt
    const written: any[] = []
    for (const [i, item] of records.entries()) {
      const record = docs.buildRecordDoc({
        id: i,
        type: 1,
        method: 'GET',
        url: `https://api.test/${sessionId}/${i}`,
        headers: { 'x-mock-host': 'api.test' },
        statusCode: 200,
      } as any, { sessionId, ownerUid: OWNER, uid: 'u1', origin: 'proxy', capturedAt: item.capturedAt })
      const summary = docs.buildSummaryDoc(record, {
        sessionId, ownerUid: OWNER, uid: 'u1', origin: 'proxy',
        seq: docs.captureSeq(item.capturedAt, i), favorite: item.favorite, bytes: item.bytes,
      })
      session.recordCount += 1
      session.bytes += item.bytes
      written.push(record, summary)
    }
    await repo.saveSession(session)
    await repo.putDocs(written)
    return { session, summaries: written.filter(it => it.type === 'summary') }
  }

  it('容量超限从最旧已结束会话删起，同会话先删非收藏', async () => {
    const now = 1_800_000_100_000
    const old = await seedSession('ses_cap_old', now - 3_000, now - 2_000, [
      { capturedAt: now - 100, favorite: true, bytes: 100 },
      { capturedAt: now - 90, bytes: 100 },
    ])
    const newer = await seedSession('ses_cap_new', now - 1_000, now - 500, [
      { capturedAt: now - 80, bytes: 100 },
    ])

    const first = await repo.cleanup({ now, retentionDays: 7, sizeLimitBytes: 250 })
    assert.equal(first.removedRecords, 1)
    assert.ok(await repo.getSummary(old.summaries[0]._id) != null)
    assert.equal(await repo.getSummary(old.summaries[1]._id), null)
    assert.ok(await repo.getSummary(newer.summaries[0]._id) != null)

    const second = await repo.cleanup({ now, retentionDays: 7, sizeLimitBytes: 50 })
    assert.equal(second.removedRecords, 2)
    assert.equal(second.removedSessions, 2)
    assert.equal(await repo.getSession(old.session._id), null)
    assert.equal(await repo.getSession(newer.session._id), null)
  })

  it('清理超期非收藏，保留收藏与正在写入的会话', async () => {
    const now = 1_800_000_000_000
    const day = 24 * 60 * 60 * 1000
    const kept = await seedSession('ses_clean_keep', now - 3_000, now - 1_000, [
      { capturedAt: now - 10 * day, bytes: 100 },
      { capturedAt: now - 10 * day, favorite: true, bytes: 100 },
      { capturedAt: now - day, bytes: 100 },
    ])
    const active = await seedSession('ses_clean_active', now - 2_000, undefined, [
      { capturedAt: now - 10 * day, bytes: 100 },
    ])
    const emptied = await seedSession('ses_clean_empty', now - 1_000, now - 900, [
      { capturedAt: now - 10 * day, bytes: 100 },
    ])

    const result = await repo.cleanup({
      now,
      retentionDays: 7,
      sizeLimitBytes: 2 * 1024 * 1024 * 1024,
      protectSessionIds: new Set([active.session._id]),
    })

    assert.equal(result.removedRecords, 2)
    assert.equal(result.removedSessions, 1)
    assert.equal(result.lastCleanupAt, now)
    assert.equal((await repo.getSession(kept.session._id))?.recordCount, 2)
    assert.equal((await repo.getSession(active.session._id))?.recordCount, 1)
    assert.equal(await repo.getSession(emptied.session._id), null)
    assert.ok(await repo.getSummary(kept.summaries[1]._id) != null)
    assert.equal(await repo.getSummary(emptied.summaries[0]._id), null)
    assert.equal((await repo.getMeta())?.lastCleanupAt, now)
  })
})
