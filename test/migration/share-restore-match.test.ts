import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'path'
import { describe, it } from 'node:test'
import { normalizeMockShareConfig } from '@shared/mock.share'

// AC-C-02「恢复之后下一个真实请求必须命中且不回读库」在 PRD 12.1 里一直挂着未覆盖，
// 原因是前七批都跑在假仓库上：字节账、清单、合并这些能自证，落库之后的缓存重建与命中不能。
// 这里两侧都换成真的（真 PouchDB + 真 MockCache），读法照 test/migration/pack-import-cache.test.ts，
// 差别只在输入不是用户选中的那个文件，而是备份目录里的那套分片。

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-share-restore-match-'))
const SHARE_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-share-restore-match-share-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.MOCK_MIGRATION_USER_DATA = DATA_DIR

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.MOCK_MIGRATION_USER_DATA};export const net={};export const nativeTheme={}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockRepo } = await import('@main/repository/mock.repo')
const { MockCache } = await import('@main/service/mock.cache')
const { MockPackService } = await import('@main/service/mock.pack.service')
const { MockShareService } = await import('@main/service/mock.share.service')
const { makeMatch, makeRecord } = await import('../unit/fixtures')

const repo = new MockRepo() as any
await repo.init()

const packService = new MockPackService() as any
packService.mockRepo = repo

const share = new MockShareService() as any
Object.assign(share, {
  mockRepo: repo,
  commonService: { serverConfig: { mockShare: normalizeMockShareConfig({ channel: 'dir', dir: SHARE_DIR }) } },
  mockPackService: packService,
})

/**
 * 命中路径「不回读库」断的是这两把读原语：快照读 = 重扫场景，响应读 = 取响应体。
 * 包成计数器之后，「这一批来自网盘」这件事在命中那一步必须一个字节都没惊动库。
 */
const reads = { summaries: 0, byId: 0 }
const listSummaries = repo.listRecordSummaries.bind(repo)
const getRecordById = repo.getRecordById.bind(repo)
repo.listRecordSummaries = async (...args: any[]) => {
  reads.summaries++
  return listSummaries(...args)
}
repo.getRecordById = async (...args: any[]) => {
  reads.byId++
  return getRecordById(...args)
}

function resetReads() {
  reads.summaries = 0
  reads.byId = 0
}

/** 独立缓存实例：快照与编译统计不跨用例，读数只反映本次流程 */
function newCache() {
  const cache = new MockCache() as any
  cache.mockRepo = repo
  cache.init()
  resetReads()
  return cache
}

function request(pathname: string) {
  return { method: 'GET', url: `http://api.demo.com${pathname}`, headers: [] }
}

async function readAll(ruleId: string): Promise<any[]> {
  const items: any[] = []
  await repo.iterateRecords(ruleId, (record: any) => { items.push(record) })
  return items
}

let seq = 0

/** 建一个场景；响应体里那个 `via:"pack"` 要一路活着走到恢复出来的那条上，正文才是从分片读回来的 */
async function seedScene(count: number) {
  const name = `云端场景-${++seq}`
  const ruleId = await repo.save({ name, desc: '' })
  for (let i = 0; i < count; i++) {
    const record = makeRecord({ ruleId, name: `记录 ${i}`, match: makeMatch({ path: `/v1/orders/${i}`, enabled: true }) })
    record.id = null as any
    record.response = { ...record.response, body: `{"via":"pack","i":${i}}`, bodyType: 'json' }
    await repo.saveRecord(record)
  }
  return { name, ruleId }
}

/** 备份全部场景（这是本通道唯一的档），然后从清单里挑出刚建那一个的 key */
async function backupKeyOf(name: string): Promise<string> {
  await share.backup()
  const overview = await share.overview()
  const scene = overview.scenes.find((it: any) => it.name === name)
  assert.ok(scene != null, `清单里没有刚备份的那个场景，实际列到 ${overview.scenes.length} 个`)
  return scene.key
}

describe('从备份目录恢复之后，下一个真实请求命中且不回读库（AC-C-02）', () => {
  it('备份 → 按清单勾选 → 落成新的场景 → 启用 → 命中，命中判定全部来自快照', async () => {
    const source = await seedScene(2)
    const key = await backupKeyOf(source.name)

    const result = await share.import([key], { mode: 'new' })
    const restoredRuleId = result.ruleIds[0]
    assert.ok(restoredRuleId !== source.ruleId, '新建模式落成一个新场景，源场景留着')

    const cache = newCache()
    const restored = (await readAll(restoredRuleId)).find(it => it.name === '记录 0')
    assert.equal(restored.match.enabled, false, '云端取回的记录落库仍是停用，「导入不自动启用」对这条通道同样成立')
    assert.equal((await cache.match(restoredRuleId, request('/v1/orders/0'))).matched, false,
      '未启用先不命中：否则下面那句命中就是白给的')
    // 计数器得真的被这条链用过，否则「命中时库读为零」可能是包错了原语、白给的那个零
    assert.ok(reads.summaries > 0, '建快照要扫场景：这个数没长说明 `listRecordSummaries` 不是缓存读的那把')

    resetReads()
    await repo.saveRecord({ ...restored, match: { ...restored.match, enabled: true } })
    const hit = await cache.match(restoredRuleId, request('/v1/orders/0'))
    assert.equal(hit.matched, true, '恢复之后第一个真实请求就该命中')
    assert.equal(hit.recordId, restored.id)
    assert.deepEqual(reads, { summaries: 0, byId: 0 },
      '命中判定一次库读都不该有：云恢复走的是同一条缓存，不因来源是目录就开后门')

    // 响应体是快照唯一不带的东西：命中之后才回源一次，拿到的必须是备份目录里那份
    const forResponse = await cache.getRecordForResponse(restoredRuleId, hit.recordId!)
    assert.equal(JSON.parse(forResponse.response.body).via, 'pack',
      '正文与备份时一致，它是从分片里逐字节读回来的')
    assert.deepEqual(reads, { summaries: 0, byId: 1 }, '只有取响应体那一次回读库')

    resetReads()
    assert.equal((await cache.match(restoredRuleId, request('/v1/orders/0'))).matched, true)
    await cache.getRecordForResponse(restoredRuleId, hit.recordId!)
    assert.deepEqual(reads, { summaries: 0, byId: 0 }, '再请求一次：memo 与响应缓存都在，库读为零')
  })

  it('恢复只碰勾选的那个场景：备份之后本机新增的场景一条记录都没少', async () => {
    const remote = await seedScene(1)
    const key = await backupKeyOf(remote.name)
    // 排在备份之后建：这个场景在远端清单上根本不存在，正是 11.3 那句承诺要保护的东西
    const localOnly = await seedScene(3)

    const result = await share.import([key], { mode: 'new' })

    assert.ok((await repo.listRules()).some((it: any) => it._id === localOnly.ruleId),
      '使用说明那句「只新增与覆盖，不会删除本地场景」是承诺：远端没有的场景不能被收走')
    assert.equal((await readAll(localOnly.ruleId)).length, 3, '本地那个场景一条记录都没少')
    assert.equal((await readAll(remote.ruleId)).length, 1, '源场景也不动：新建模式落的是另一个场景')

    assert.equal(result.created.length, 1, '界面那句「已导入 N 条记录均未启用」的 N 就是这个数')
    assert.ok((await readAll(result.ruleIds[0])).every((it: any) => it.match.enabled === false),
      '那 N 条确实全停用，那句文案不是照抄说明')
  })
})
