import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, it } from 'node:test'
import PouchDB from 'pouchdb-node'

// 版本闸门单独一个文件：读到更高 schemaVersion 时必须拒绝启动，且不覆写 meta。
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'session-repo-version-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.SESSION_REPO_VERSION_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.SESSION_REPO_VERSION_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SessionRepo } = await import('@main/repository/session.repo')

const DB_PATH = path.join(DATA_DIR, 'biz_storage', 'Session.Store')

after(() => {
  try {
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  } catch {
    // Windows 下 PouchDB 视图库句柄可能延迟释放，临时目录交给系统清理
  }
})

it('读到更高 schemaVersion 时 init 抛可读错误且不覆写', async () => {
  const seed = new PouchDB(DB_PATH)
  await seed.put({
    _id: 'session_schema_meta',
    type: 'meta',
    version: 99,
    retentionDays: 7,
    sizeLimitBytes: 1024,
    droppedRecords: 0,
    updatedAt: 1,
  })
  await seed.close()

  const repo = new SessionRepo()
  try {
    await assert.rejects(() => repo.init(), /高于当前支持的/)
  } finally {
    await repo.close()
  }

  const check = new PouchDB(DB_PATH)
  const meta = await check.get('session_schema_meta') as any
  assert.equal(meta.version, 99)
  await check.close()
})
