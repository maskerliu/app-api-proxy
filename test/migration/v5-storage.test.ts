import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import PouchDB from 'pouchdb-node'
import { Container } from 'inversify'
import { normalizeMatchRule } from '@shared/mock.validation'

// v4 库真跑一遍 v5 迁移：这一组不看纯函数算得对不对（`v5-ignore-lift.test.ts` 管那个），
// 只看真库里的字节——名单是否真的从文档上消失、指纹是否真的换串、每批写库是否真的发了失效通知。
// 断言「库里那条」而不是「内存里那条」是有意的：并表后读入路径会就地升表，内存对象永远是对的呢。

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-v5-storage-'))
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

const { IOC_TYPES } = await import('@main/constants')
const { MockRepo } = await import('@main/repository/mock.repo')
const { MockMigrationRunner } = await import('@main/service/mock.migration.runner')
const { MATCH_SCHEMA_VERSION, RECORD_TYPE, SCHEMA_VERSION } = await import('@main/repository/mock.docs')
const { fingerprintOf } = await import('@main/repository/mock.docs')

const RULE_DB = path.join(DATA_DIR, 'biz_storage', 'Mock.Rules')
const BACKUP_DB = `${RULE_DB}.v${SCHEMA_VERSION}.bak`
/** 跨一次 `MIGRATION_BATCH = 50` 的条数：分批路径与「每批都发失效」只有在这种规模下才看得见 */
const BULK = 60

function v4Doc(id: string, ruleId: string, keys: string[], extra: Record<string, any> = {}): any {
  return {
    _id: id,
    type: RECORD_TYPE,
    ruleId,
    name: id,
    url: '',
    response: { statusCode: 201, headers: { 'content-type': 'application/json' }, body: '{"ok":1}', bodyType: 'json', delayMs: 5 },
    variants: [],
    activeVariantId: null,
    source: { url: `/v1/users?role=admin&ts=1`, method: 'GET' },
    createdAt: 1,
    updatedAt: 2,
    match: {
      version: 1,
      level: 'standard',
      method: 'GET',
      host: '',
      pathType: 'exact',
      path: '/v1/users',
      pathIgnoreCase: false,
      ignoreTrailingSlash: true,
      query: {
        mode: 'match',
        ignoreKeys: keys,
        conditions: [{ key: 'role', op: 'equals', value: 'admin', ignoreCase: false }],
        allowExtra: false,
        multiValue: 'any',
      },
      headers: { ignoreKeys: ['x-trace'], conditions: [] },
      body: { mode: 'ignore' },
      priority: null,
      enabled: true,
      derivation: { source: 'migration', autoIgnoredKeys: keys, suggestions: [], pathParameterized: false, analyzedAt: 0 },
    },
    matchFingerprint: `v1-stale-${id}`,
    ...extra,
  }
}

const SEEDED = [
  v4Doc('rec_keep', 'rule-a', ['ts'], { matchInvalid: 'duplicateAfterMigration' }),
  v4Doc('rec_off', 'rule-a', ['sign', 'ts']),
  ...Array.from({ length: BULK }, (unused, idx) => v4Doc(`rec_bulk_${idx}`, 'rule-b', ['ts'])),
].map(doc => {
  // 停用位在 v4 库里是「文档一格里写着原因、match.enabled 落一笔 false」两处同存的形状
  if (doc._id === 'rec_off' || doc._id === 'rec_keep') doc.match.enabled = false
  return doc
})

/** 一次应用启动：装配 → 挂失效探针 → 建索引 → 跑迁移，探针要早于 run 才数得到批次 */
async function startApp(): Promise<{ repo: any; runner: any; events: any[] }> {
  const container = new Container({ defaultScope: 'Singleton' })
  container.bind(IOC_TYPES.MockRepo).to(MockRepo)
  container.bind(IOC_TYPES.MockMigration).to(MockMigrationRunner)
  const repo = container.get(IOC_TYPES.MockRepo) as any
  const runner = container.get(IOC_TYPES.MockMigration) as any
  const events: any[] = []
  repo.onRecordChanged((event: any) => events.push(event))
  await repo.init()
  await runner.run()
  return { repo, runner, events }
}

async function docsOf(fetch: (options: any) => Promise<any>): Promise<Map<string, any>> {
  const page = await fetch({ include_docs: true })
  const rows = page.rows.map((row: any) => row.doc).filter((doc: any) => doc?.type === RECORD_TYPE)
  return new Map(rows.map((doc: any) => [doc._id, doc]))
}

// 先落一库 v4 形状的文档，等价于「升级前的库被新版本程序打开」
const raw = new PouchDB(RULE_DB)
await raw.bulkDocs(SEEDED.map(({ _rev, ...doc }) => doc))
await raw.close()

const first = await startApp()

describe('v4 库真跑 v5 迁移（真实 PouchDB）', () => {
  it(`meta 一次升到 version ${SCHEMA_VERSION} / mockSchemaVersion ${MATCH_SCHEMA_VERSION}`, async () => {
    const meta = await first.repo.getMeta()
    assert.equal(meta.version, SCHEMA_VERSION)
    assert.equal(meta.mockSchemaVersion, MATCH_SCHEMA_VERSION)
    assert.equal(meta.migrationStatus, 'completed')
    assert.equal(first.repo.isMigrationPending(), false)
  })

  it('库里的文档不再带顶层名单：读回来再归一化也看不出来，只能查字节', async () => {
    const docs = await docsOf(options => first.repo.readDocs(options))
    assert.equal(docs.size, SEEDED.length)

    for (const [id, doc] of docs) {
      assert.equal(doc.match.query.ignoreKeys, undefined, `${id} 仍带 query.ignoreKeys`)
      assert.equal(doc.match.headers.ignoreKeys, undefined, `${id} 仍带 headers.ignoreKeys`)
      assert.deepEqual(doc.match.query.conditions.filter(it => it.op === 'ignore').map(it => it.key),
        SEEDED.find(it => it._id === id).match.query.ignoreKeys, `${id} 忽略行没搬齐`)
      assert.equal(doc.match.query.conditions.filter(it => it.op !== 'ignore').length, 1,
        `${id} 取值行被搬运改动`)
      assert.equal(doc.matchFingerprint, fingerprintOf(normalizeMatchRule(doc.match)), `${id} 指纹不是新形状那串`)
      assert.notEqual(doc.matchFingerprint, `v1-stale-${id}`, `${id} 指纹没重算`)
    }
  })

  it('搬运只动 match 与指纹：响应、变体、时间戳、启用位与历史禁用全部照旧', async () => {
    const docs = await docsOf(options => first.repo.readDocs(options))

    const kept = docs.get('rec_keep')
    assert.equal(kept.matchInvalid, 'duplicateAfterMigration', '只换承载不该解锁')
    assert.equal(kept.match.enabled, false, '上次判重的停用位被搬运翻回了启用')

    const off = docs.get('rec_off')
    assert.equal(off.match.enabled, false, '用户自己关着的规则不该被迁移打开')
    assert.deepEqual(off.response, SEEDED.find(it => it._id === 'rec_off').response, '响应体被改写')
    assert.deepEqual(off.variants, [], '变体被改写')
    assert.equal(off.createdAt, 1)
    assert.equal(off.updatedAt, 2, 'updatedAt 被搬运顶高，等于把整批记录顶到列表最前')
    assert.deepEqual(off.match.derivation.autoIgnoredKeys, ['sign', 'ts'], '证据链那格要原样留着')
  })

  it('每批写库都发一次按场景的失效通知（分批 50 那条路径）', async () => {
    const invalidated = first.events.filter(it => it.type === 'invalidate').map(it => it.ruleId)
    assert.deepEqual([...invalidated].sort(), ['rule-a', 'rule-b', 'rule-b'],
      'rule-b 有 61 条、按 50 一批要发两声；漏一声就是「迁移成功、一条不生效」')
    assert.equal(first.events.some(it => it.type === 'reset'), true, '整库完成仍要广播一次重建')
  })

  it('报告落库：两个搬运计数与逐条 items 对得上', async () => {
    const report = await first.runner.getMigrationReport()
    assert.equal(report.status, 'completed')
    assert.equal(report.ignoreRowsLifted, 1 + 2 + BULK)
    assert.equal(report.headerIgnoreKeysDropped, SEEDED.length)
    assert.equal(report.items.reduce((sum: number, it: any) => sum + (it.ignoreRowsLifted ?? 0), 0),
      report.ignoreRowsLifted)
    assert.equal(report.items.reduce((sum: number, it: any) => sum + (it.headerIgnoreKeysDropped ?? 0), 0),
      report.headerIgnoreKeysDropped)
    assert.deepEqual(report.errors, [])
  })

  it(`备份落到 .v${SCHEMA_VERSION}.bak，里面仍是带顶层名单的 v4 原样`, async () => {
    assert.ok(existsSync(BACKUP_DB), `缺少备份目录 ${BACKUP_DB}`)
    const backup = new PouchDB(BACKUP_DB)
    const docs = await docsOf(options => backup.allDocs(options))
    await backup.close()

    assert.equal(docs.size, SEEDED.length)
    assert.deepEqual(docs.get('rec_off').match.query.ignoreKeys, ['sign', 'ts'],
      '备份里就该是没搬过的原样，否则回滚等于回滚到迁移后')
    assert.equal(docs.get('rec_off').match.query.conditions.filter(it => it.op === 'ignore').length, 0)
  })

  it('再次启动零改写：搬运不是一次「每次都写一遍」的迁移', async () => {
    const before = [...(await docsOf(options => first.repo.readDocs(options)))]
      .map(([id, doc]) => `${id}#${doc._rev}`).sort()

    const second = await startApp()
    const after = [...(await docsOf(options => second.repo.readDocs(options)))]
      .map(([id, doc]) => `${id}#${doc._rev}`).sort()
    await second.repo.pouchdb.close()

    assert.deepEqual(after, before)
    assert.deepEqual(second.events.filter(it => it.type === 'invalidate'), [], '闸门已放行，不该再作废缓存')
    assert.equal(second.events.filter(it => it.type === 'reset').length, 0, '闸门已放行，不该再广播重建')
  })

  after(async () => {
    try {
      await first.repo.pouchdb.close()
    } catch (err) { }
    try {
      rmSync(DATA_DIR, { recursive: true, force: true })
    } catch (err) { }
  })
})
