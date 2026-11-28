import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ProxyMock } from '@shared/proxy.models'
import type { MockMatchRule } from '@shared/mock.models'
import { ignoredKeysOf } from '@shared/mock.models'
import { normalizeMockRecord } from '@shared/mock.validation'
import { applyMigrationPatch, planMigrationV5 } from '@main/service/mock.migration'
import type { MigrationPlan, MigrationSourceRecord } from '@main/service/mock.migration'
import { fingerprintOf } from '@main/repository/mock.docs'
import { matchRecords, normalizeRequest } from '@main/service/mock.matcher'

// v4 → v5 只做一件事：把顶层忽略名单搬成条件表里的 `op:'ignore'` 行，顺手重算指纹。
// 本文件守的是这条搬运的四条底线——语义等价（严格档那条键仍然被容忍）、重放零 patch、
// 脏数据不阻塞、报告那两个数与逐条 items 对得上（AC-IGN-18）。

const RULE = 'rule-1'
const ANALYZED_AT = 1700000000000
/** 库里 v4 那条的指纹是并表前 `mock-match-v1` 串算出来的；新实现算不出它，等值判断用一个不会撞上的占位串 */
const STALE_V1 = 'v1-stale-fingerprint'

function value(key: string, op = 'equals'): any {
  return { key, op, value: op === 'equals' ? 'admin' : '', ignoreCase: false }
}

/** 并表前落库的 match 形状：名单还在 `query.ignoreKeys` / `headers.ignoreKeys` 顶层 */
function legacyMatch(input: { path?: string; conditions?: any[]; ignoreKeys?: any; headerIgnoreKeys?: any } = {}): any {
  return {
    version: 1,
    level: 'standard',
    method: 'GET',
    host: '',
    pathType: 'exact',
    path: input.path ?? '/v1/users',
    pathIgnoreCase: false,
    ignoreTrailingSlash: true,
    query: {
      mode: 'match',
      ignoreKeys: input.ignoreKeys ?? [],
      conditions: input.conditions ?? [value('role')],
      allowExtra: true,
      multiValue: 'any',
    },
    headers: { ignoreKeys: input.headerIgnoreKeys ?? [], conditions: [] },
    body: { mode: 'ignore' },
    priority: null,
    enabled: true,
  }
}

function legacyDoc(id: string, match: any, extra: Record<string, any> = {}): any {
  return {
    _id: id,
    type: 'record',
    ruleId: RULE,
    name: id,
    url: '',
    response: { statusCode: 200, headers: {}, body: '{}', bodyType: 'json', delayMs: 0 },
    variants: [],
    activeVariantId: null,
    createdAt: 0,
    updatedAt: 0,
    match,
    matchFingerprint: STALE_V1,
    ...extra,
  }
}

/** 与 runner 同构的两份输入：`record` 是读库归一化之后的，`legacyMatch` 是库里那条没动的 */
function toSource(doc: any): MigrationSourceRecord {
  return {
    record: normalizeMockRecord({ ...doc, id: doc._id }),
    keepMatch: doc.match != null,
    name: doc.name,
    legacyMatch: doc.match,
  }
}

function planOf(docs: any[]): MigrationPlan {
  return planMigrationV5(docs.map(toSource), ANALYZED_AT)
}

function patchOf(plan: MigrationPlan, id: string) {
  return plan.patches.find(it => it.recordId === id)
}

function itemOf(plan: MigrationPlan, id: string) {
  return plan.items.find(it => it.recordId === id)
}

function applied(doc: any, plan: MigrationPlan): any {
  const patch = patchOf(plan, doc._id)
  const clone: any = JSON.parse(JSON.stringify(doc))
  return patch == null ? clone : applyMigrationPatch(clone, patch)
}

function matched(docs: any[], method: string, url: string): string | undefined {
  const records = docs.map(doc => normalizeMockRecord({ ...doc, id: doc._id })) as ProxyMock.MockRecord[]
  const result = matchRecords(records, normalizeRequest({ method, url }))
  return result.matched ? result.recordId : undefined
}

describe('v4 → v5 搬运计划', () => {
  it('AC-IGN-01 · 名单搬成行、条件不动、指纹换成重算那一串', () => {
    const doc = legacyDoc('rec_a', legacyMatch({ ignoreKeys: ['ts', 'sign', 'ts'] }))
    const plan = planOf([doc])
    const patch = patchOf(plan, 'rec_a')

    assert.ok(patch != null, '该发一条 patch')
    assert.deepEqual(patch.match.query.conditions.map(it => [it.key, it.op]),
      [['ts', 'ignore'], ['sign', 'ignore'], ['role', 'equals']], '名单顺序照搬，去重不留空位')
    assert.equal(patch.match.query.conditions[0].value, '', '忽略行的取值恒空串')
    assert.equal(patch.match.query.mode, 'match', '原本参与匹配的条件表不因搬运而整段关掉')
    assert.equal(patch.match.method, 'GET')
    assert.equal(patch.match.path, '/v1/users')
    assert.deepEqual(patch.match.headers.conditions, [])
    assert.equal(patch.fingerprint, fingerprintOf(patch.match))
    assert.notEqual(patch.fingerprint, STALE_V1)
    // 除 match 与指纹以外一个字都不碰：响应、变体、时间戳、名称由 applyMigrationPatch 之外的人负责
    assert.deepEqual(Object.keys(patch).sort(), ['fingerprint', 'match', 'preserveInvalid', 'recordId'])
  })

  it('严格档那条被忽略的键迁移前后一样容忍（等价性的可执行形式）', () => {
    const strict = legacyMatch({ ignoreKeys: ['ts'], conditions: [value('role')], })
    strict.query.allowExtra = false
    const doc = legacyDoc('rec_strict', strict)
    const migrated = applied(doc, planOf([doc]))

    // 名单时代：allowExtra=false 时 ignoreKeys 里的键仍算 declared，带上它照样命中
    assert.equal(matched([migrated], 'GET', '/v1/users?role=admin&ts=1700000000'), 'rec_strict')
    // 反面对照：把那一行删掉就命中不了，否则上面这条断言可以靠「压根没判 Query」蒙过去
    const dropped = JSON.parse(JSON.stringify(migrated))
    dropped.match.query.conditions = dropped.match.query.conditions.filter(it => it.op !== 'ignore')
    assert.equal(matched([dropped], 'GET', '/v1/users?role=admin&ts=1700000000'), undefined)
  })

  it('Headers 顶层名单丢弃并计入报告，Header 条件原样带走', () => {
    const doc = legacyDoc('rec_h', legacyMatch({
      headerIgnoreKeys: ['x-trace', '', 'x-trace'],
    }))
    doc.match.headers.conditions = [{ name: 'x-tenant', op: 'equals', value: 't1', ignoreCase: false }]
    const plan = planOf([doc])
    const migrated = applied(doc, plan)

    assert.equal(plan.headerIgnoreKeysDropped, 1, '去重后只有一个键，但它是被丢弃的那一个')
    assert.equal((migrated.match.headers as any).ignoreKeys, undefined, '丢弃即落库不再带出')
    assert.deepEqual(migrated.match.headers.conditions.map(it => [it.name, it.op, it.value]),
      [['x-tenant', 'equals', 't1']], 'Header 条件一个字不动')
  })

  it('重放幂等：第二次跑同一条计划零 patch', () => {
    const docs = [
      legacyDoc('rec_a', legacyMatch({ ignoreKeys: ['ts'] })),
      legacyDoc('rec_b', legacyMatch({ ignoreKeys: [], headerIgnoreKeys: ['x-trace'] })),
      legacyDoc('rec_c', legacyMatch({ ignoreKeys: ['sign'], headerIgnoreKeys: ['x-a'] })),
    ]
    const first = planOf(docs)
    assert.equal(first.patches.length, docs.length)

    const migrated = docs.map(doc => applied(doc, first))
    const second = planMigrationV5(migrated.map(it => ({
      record: normalizeMockRecord({ ...it, id: it._id }),
      keepMatch: it.match != null,
      name: it.name,
      legacyMatch: it.match,
    })), ANALYZED_AT + 1)

    assert.deepEqual(second.patches, [], '搬运过的记录不该再发一次写回')
    assert.equal(second.ignoreRowsLifted, 0)
    assert.equal(second.headerIgnoreKeysDropped, 0)
    assert.deepEqual(second.items, [])
  })

  it('脏数据逐条进报告而不阻塞整库：名单非数组、空串键、同键既有名单又有取值行', () => {
    const bad = [
      legacyDoc('rec_notarray', legacyMatch({ ignoreKeys: 'ts' })),
      legacyDoc('rec_blank', legacyMatch({ ignoreKeys: ['', '  ', 'ts'] })),
      legacyDoc('rec_mixed', legacyMatch({ ignoreKeys: ['page'], conditions: [value('page', 'equals')] })),
    ]
    bad[0].match.query.ignoreKeys = { nope: 1 }
    bad[2].match.query.conditions = [{ key: 'page', op: 'equals', value: 'admin', ignoreCase: false }]

    const plan = planOf(bad)
    assert.equal(plan.patches.length, bad.length, '三条都该有写回计划')

    const byId = new Map(plan.items.map(it => [it.recordId, it]))
    assert.equal(patchOf(plan, 'rec_notarray').match.query.conditions.length, 1, '非数组名单不搬行，取值行照留')
    assert.deepEqual(ignoredKeysOf(patchOf(plan, 'rec_notarray').match.query.conditions), [])
    assert.equal(byId.get('rec_notarray').ignoreRowsLifted, 0, '这条只补指纹，不虚报搬运')
    assert.deepEqual(ignoredKeysOf(patchOf(plan, 'rec_blank').match.query.conditions), ['ts'], '空串与纯空格键被丢掉')
    assert.deepEqual(
      patchOf(plan, 'rec_mixed').match.query.conditions.map(it => [it.key, it.op]),
      [['page', 'ignore'], ['page', 'equals']], '同键并存两行都留（D2 以忽略行为准）')
    assert.equal(plan.ignoreRowsLifted, 2)
    assert.ok(plan.items.every(it => it.recordId != null && Array.isArray(it.autoIgnoredKeys)))
  })

  it('搬运后撞车的两条走既有消解：留 updatedAt 最新，另一条停用且不动启用位之外', () => {
    const newer = legacyDoc('rec_new', legacyMatch({ ignoreKeys: ['ts'] }), { updatedAt: 20 })
    const older = legacyDoc('rec_old', legacyMatch({ ignoreKeys: ['ts', 'ts'] }), { updatedAt: 10 })
    const plan = planOf([older, newer])

    assert.equal(plan.duplicates.length, 1, '两份名单去重后是同一条规则')
    assert.deepEqual(plan.duplicates[0].disabledRecordIds, ['rec_old'])
    assert.equal(patchOf(plan, 'rec_old').invalidReason, 'duplicateAfterMigration')
    const disabled = applied(older, plan)
    assert.equal(disabled.match.enabled, false)
    assert.equal(disabled.matchInvalid, 'duplicateAfterMigration')
  })

  it('只换承载不解除历史禁用：上次判成重复而这次不再撞车的记录仍停在停用态', () => {
    const doc = legacyDoc('rec_dup', legacyMatch({ ignoreKeys: ['ts'] }),
      { matchInvalid: 'duplicateAfterMigration' })
    doc.match.enabled = false
    const plan = planOf([doc])
    const migrated = applied(doc, plan)

    assert.equal(migrated.matchInvalid, 'duplicateAfterMigration', '搬运不该顺手解锁')
    assert.equal(migrated.match.enabled, false)
    assert.ok(patchOf(plan, 'rec_dup').preserveInvalid)
  })

  it('AC-IGN-18 · 两个报告计数与逐条 items 对得上', () => {
    const docs = [
      legacyDoc('rec_a', legacyMatch({ ignoreKeys: ['ts', 'sign'], headerIgnoreKeys: ['x-a'] })),
      legacyDoc('rec_b', legacyMatch({ headerIgnoreKeys: ['x-b', 'x-c'] })),
      legacyDoc('rec_c', legacyMatch()),
    ]
    const plan = planOf(docs)

    assert.equal(plan.ignoreRowsLifted, 2)
    assert.equal(plan.headerIgnoreKeysDropped, 3)
    assert.equal(plan.items.reduce((sum, it) => sum + (it.ignoreRowsLifted ?? 0), 0), plan.ignoreRowsLifted)
    assert.equal(plan.items.reduce((sum, it) => sum + (it.headerIgnoreKeysDropped ?? 0), 0),
      plan.headerIgnoreKeysDropped)
    // 一条名单都没搬的记录也要重写指纹（库里那条还是 v1 串），但它进报告时搬运量是 0
    assert.equal(patchOf(plan, 'rec_c') != null, true, '指纹照要换')
    assert.equal(itemOf(plan, 'rec_c').ignoreRowsLifted, 0)
  })

  it('库里那条已是 v2 形状但指纹没落过：仍补齐指纹，但不虚报搬运量', () => {
    const doc = legacyDoc('rec_no_fp', legacyMatch({ ignoreKeys: ['ts'] }))
    doc.matchFingerprint = null
    const lifted: any = normalizeMockRecord({ ...doc, id: doc._id }).match
    doc.match = lifted
    const plan = planOf([doc])
    const patch = patchOf(plan, 'rec_no_fp')

    assert.equal(plan.ignoreRowsLifted, 0, 'normalize 读入时已经升过表，这里不能再数一遍')
    assert.equal(plan.headerIgnoreKeysDropped, 0)
    assert.equal(patch.fingerprint, fingerprintOf(patch.match))
  })

  it('没有 match 的记录仍走稳定性分析建档，与搬运各算各的', () => {
    const doc: any = { ...legacyDoc('rec_v3', null), source: { url: '/v1/users?role=admin&ts=1', method: 'GET' } }
    delete doc.matchFingerprint
    const plan = planOf([doc])
    const patch = patchOf(plan, 'rec_v3')

    assert.ok(patch.match != null, '没 match 的记录要建档')
    assert.equal(patch.preserveInvalid, undefined, '分析建档那条沿用 v4 的解锁语义')
    assert.deepEqual(patch.match.query.conditions.map(it => [it.key, it.op]),
      [['ts', 'ignore'], ['role', 'equals']], 'E2 噪声键由分析落成忽略行')
    // 那颗 0 是这条断言的重点：分析落的行不算「搬运」，否则报告把一次建档报成一次名单迁移
    assert.equal(plan.ignoreRowsLifted, 0)
    assert.equal(plan.autoIgnoredKeyCount, 1)
  })
})

describe('AC-IGN-17 · v5 库被升级前的程序读到（自动可测的那一半）', () => {
  /**
   * 旧程序 `normalizeQueryCondition`（e0e6bb7）只认四档运算符，认不出的落回 equals、
   * 值取行上那个空串。抄这一小段就够：降级行为完全由这格决定，跑整个旧模块既不可能（旧模型已删字段）也没必要。
   */
  const LEGACY_OPERATORS = ['equals', 'regex', 'exists', 'notExists']

  function asLegacyProgram(match: MockMatchRule): any {
    return {
      ...match,
      query: {
        ...match.query,
        conditions: match.query.conditions.map(it => ({
          ...it, op: LEGACY_OPERATORS.includes(it.op) ? it.op : 'equals',
        })),
      },
    }
  }

  it('match.version 仍停在 1：旧程序拿它判「已迁移」，改成 2 会让它重跑分析覆盖用户手写的条件', () => {
    const doc = legacyDoc('rec_a', legacyMatch({ ignoreKeys: ['ts'] }))
    const migrated = applied(doc, planOf([doc]))

    assert.equal(migrated.match.version, 1)
    assert.equal(ignoredKeysOf(migrated.match.query.conditions).length, 1)
  })

  it('不回滚库只回滚程序：那条忽略行在旧程序里变成「该键必须等于空串」，带键的请求从此不命中', () => {
    const doc = legacyDoc('rec_a', legacyMatch({ ignoreKeys: ['ts'] }))
    const migrated = applied(doc, planOf([doc]))
    const legacyRecord = normalizeMockRecord({
      ...migrated, id: migrated._id, match: asLegacyProgram(migrated.match),
    }) as ProxyMock.MockRecord
    const records = [legacyRecord]

    // 对照组：同一条请求在新程序下命中，否则上面那句可以靠「请求本来就对不上」蒙过去
    assert.equal(matched([migrated], 'GET', '/v1/users?role=admin&ts=1'), 'rec_a')
    assert.equal(matched(docsOf(records), 'GET', '/v1/users?role=admin&ts=1'), undefined,
      '旧程序读到 v5 文档不抛错，但这条规则不再答题——所以降级必须连库一起换回 .v5.bak（手工矩阵 M12）')
    // 不是「带上那个键才不命中」：旧 `evaluateCondition` 对 `entry == null` 直接 return false，
    // 那条被降成 equals('') 的行让**不带 ts 的正常请求也不命中**，整条规则从此不答题（只有 `?ts=` 空值才碰得上）。
    // 这句决定发布说明怎么写，所以它必须是测出来的，不是从旧代码读出来的
    assert.equal(matched(docsOf(records), 'GET', '/v1/users?role=admin'), undefined,
      '旧程序里这条规则对省掉该键的请求同样不命中')
  })

  it('降级只压标准/严格档：宽松档整段 Query 不参与判定，旧程序照样命中', () => {
    const doc = legacyDoc('rec_loose', legacyMatch({ ignoreKeys: ['ts'], conditions: [] }))
    doc.match.query.mode = 'ignore'
    const migrated = applied(doc, planOf([doc]))
    const legacyRecord = normalizeMockRecord({
      ...migrated, id: migrated._id, match: asLegacyProgram(migrated.match),
    }) as ProxyMock.MockRecord

    // 旧 testQuery 第一句就是 `mode === 'ignore'` 直接 return true，那行 equals('') 根本没机会参与比较。
    // 这条不是凑数：它把「旧程序读 v5 库会掉多少」从「所有带忽略键的规则」收窄成「标准/严格档那部分」，
    // 使用说明与发布说明里那句降级范围要按这个写（C-25）
    assert.equal(matched(docsOf([legacyRecord]), 'GET', '/v1/users?role=admin&ts=1'), 'rec_loose',
      '宽松档不该被算进降级面，否则回滚范围会被写得比实际宽')
  })
})

function docsOf(records: ProxyMock.MockRecord[]) {
  return records.map(it => ({ ...it, _id: it.id }))
}
