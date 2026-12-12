import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { makeMatch } from '../unit/fixtures'

// 乐观锁只在真 PouchDB 上验：`saveRecord` 读当前文档再比较 `updatedAt` 的分支
// 与内存假仓库无关，假仓库会把这个缺口掩盖成“永远不冲突”。

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-repo-lock-'))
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
const { MockError } = await import('@shared/mock.errors')

const repo = new MockRepo() as any
await repo.init()
const ruleId = await repo.save({ name: '乐观锁场景', desc: '' })
const otherRuleId = await repo.save({ name: '另一个场景', desc: '' })

function responseOf(version: number) {
  return { statusCode: 200, headers: {}, body: `{"v":${version}}`, bodyType: 'json', delayMs: 0 }
}

function recordOf(id: string | null, version: number, targetRule: string = ruleId,
  rulePath: string = '/v1/lock') {
  return {
    id,
    name: '乐观锁记录',
    ruleId: targetRule,
    match: makeMatch({ path: rulePath }),
    response: responseOf(version),
    variants: [],
    activeVariantId: null,
  }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 5))

describe('乐观锁 expectedUpdatedAt @真实PouchDB', () => {
  it('过期版本号抛 saveConflict 且不落库，null 跳过校验', async () => {
    const created = await repo.saveRecord(recordOf(null, 1))
    assert.ok(created.id)

    await tick()
    const first = await repo.saveRecord(recordOf(created.id, 2), created.updatedAt)

    await tick()
    const current = await repo.saveRecord(recordOf(created.id, 3), first.updatedAt)

    // 用第一次创建时的版本号再写：此时库里已经是 v3，必须拒绝
    await assert.rejects(
      () => repo.saveRecord(recordOf(created.id, 4), created.updatedAt),
      (err: any) => err instanceof MockError && err.code === 'saveConflict',
    )
    assert.equal((await repo.getRecordById(created.id)).response.body, '{"v":3}')

    // null 仍是“不校验”的老口径，调用方按整条覆盖
    await tick()
    const skipped = await repo.saveRecord(recordOf(created.id, 5), null)
    assert.ok(skipped.updatedAt >= current.updatedAt)
    assert.equal((await repo.getRecordById(created.id)).response.body, '{"v":5}')
  })

  it('记录不存在抛 recordMissing，记录归属别的场景抛 ruleMissing', async () => {
    await assert.rejects(
      () => repo.saveRecord(recordOf('rec_not_exists', 1, ruleId, '/v1/lock-missing'), 1),
      (err: any) => err instanceof MockError && err.code === 'recordMissing',
    )

    const created = await repo.saveRecord(recordOf(null, 1, ruleId, '/v1/lock-owned'))
    await assert.rejects(
      () => repo.saveRecord(recordOf(created.id, 2, otherRuleId, '/v1/lock-owned'), created.updatedAt),
      (err: any) => err instanceof MockError && err.code === 'ruleMissing',
    )
  })
})
