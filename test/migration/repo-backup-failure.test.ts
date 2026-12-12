import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

// 迁移前整库备份走 PouchDB 复制，失败只写日志；这里注入复制失败，确认不会推进 backupVersion。

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-repo-backup-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.MOCK_MIGRATION_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.MOCK_MIGRATION_USER_DATA}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockRepo } = await import('@main/repository/mock.repo')

const repo = new MockRepo() as any
await repo.init()

describe('迁移前备份失败 @真实PouchDB', () => {
  it('复制失败只告警，不推进 backupVersion', async () => {
    await repo.save({ name: '备份失败场景', desc: '' })

    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: any[]) => { warnings.push(args.map(String).join(' ')) }
    // PouchDB 的 replicate 是原型上的 getter，用自有属性遮蔽它来注入复制失败
    Object.defineProperty(repo.pouchdb, 'replicate', {
      configurable: true,
      value: { to: () => Promise.reject(new Error('disk full')) },
    })
    try {
      await repo.backupOnce()
    } finally {
      console.warn = originalWarn
      delete repo.pouchdb.replicate
    }

    assert.ok(warnings.some(line => line.includes('mock schema backup failed')))
    assert.equal((await repo.getMeta())?.backupVersion ?? 0, 0)
  })
})
