import type { ProxyMock } from '@shared/proxy.models'
import type { MockMigrationDuplicate, MockMigrationReportItem, MockMatchRule } from '@shared/mock.models'
import { normalizeMatchRule } from '@shared/mock.validation'
import { liftIgnoreKeysToRows } from '@shared/mock.match-upgrade'
import { fingerprintOf } from '../repository/mock.docs'
import { analyzeMatchStability } from './mock.derive'

// v3 -> v4 -> v5 迁移的计划步骤：纯计算、无 IO，便于在旧库副本上做回归。
// 仓库层负责把计划写回 PouchDB 并维护 meta / 报告落库顺序；指纹定义在 mock.docs，
// 因为它同时是 saveRecord 的落库唯一性键。

export interface MigrationSourceRecord {
  record: ProxyMock.MockRecord
  /** 旧库已带 match（重入或部分迁移）时保留原条件，只补指纹 */
  keepMatch: boolean
  /** 旧库展示名，缺失时回落到 record.name / url */
  name?: string
  /**
   * 库里那条没经归一化的 match。报告要数「搬了几行忽略 / 丢了几条 Header 名单」，
   * 而 `normalizeMatchRule` 读入时就地升表，归一化后的对象里那份名单已经不存在、数不出来了。
   */
  legacyMatch?: MockMatchRule | null
}

export interface MigrationPatch {
  recordId: string
  match?: MockMatchRule
  fingerprint?: string
  invalidReason?: string
  /** 只换承载的搬运：即便重新算出了条件也不解除历史禁用、不把 enabled 翻回 true */
  preserveInvalid?: boolean
}

export interface MigrationPlan {
  patches: MigrationPatch[]
  items: MockMigrationReportItem[]
  duplicates: MockMigrationDuplicate[]
  autoRelaxedRecords: number
  autoIgnoredKeyCount: number
  parameterizedPathCount: number
  invalidRecords: number
  ignoreRowsLifted: number
  headerIgnoreKeysDropped: number
}

/** 已落库记录的迁移视图：ruleId/id 经入口过滤后保证非空 */
type PersistedSourceRecord = MigrationSourceRecord & {
  record: ProxyMock.MockRecord & { id: string; ruleId: string }
}

function displayName(source: MigrationSourceRecord): string {
  return source.name ?? source.record.name ?? source.record.url ?? ''
}

/**
 * 按规则生成 v2 匹配条件与指纹：
 * - 已有 match 的记录只搬承载（顶层忽略名单升成 `op:'ignore'` 行、Header 名单丢弃）并重算指纹，
 *   条件文本、大小写归一与启用位一概不动；没搬也没换指纹的连 patch 都不发
 * - 没有 match 的记录按 URL 做稳定性分析建档
 * - URL 无法解析的记录标记 urlInvalid 并停用
 * - 同指纹保留 updatedAt 最新（相同则 id 较小者），其余标记 duplicateAfterMigration
 */
export function planMigrationV5(sources: MigrationSourceRecord[], analyzedAt: number): MigrationPlan {
  const plan: MigrationPlan = {
    patches: [],
    items: [],
    duplicates: [],
    autoRelaxedRecords: 0,
    autoIgnoredKeyCount: 0,
    parameterizedPathCount: 0,
    invalidRecords: 0,
    ignoreRowsLifted: 0,
    headerIgnoreKeysDropped: 0,
  }

  const byRule = new Map<string, PersistedSourceRecord[]>()
  for (const source of sources ?? []) {
    // 迁移只处理已落库记录，id 与 ruleId 必然存在；缺任一字段的脏数据直接跳过
    if (source?.record?.ruleId == null || source.record.id == null) continue
    const list = byRule.get(source.record.ruleId) ?? []
    list.push(source as PersistedSourceRecord)
    byRule.set(source.record.ruleId, list)
  }

  byRule.forEach((list, ruleId) => {
    // 分析吃整个场景而不是只吃待建的几条：中断重入时库里那批已带 match 的记录也是观测样本，
    // 少喂它们会让续跑算出的条件与一次跑完的不一致
    const analysis = analyzeMatchStability(
      list.map(it => it.record),
      { source: 'migration', analyzedAt },
    )
    const resultById = new Map(analysis.map(it => [it.recordId, it]))
    const patches: MigrationPatch[] = []

    for (const source of list) {
      const record = source.record
      if (source.keepMatch) {
        // 已迁移记录不再重算，否则会覆盖历史撤销/禁用结果；v5 在这条纪律之上只搬运承载
        const reshape = reshapeLegacyMatch(source)
        plan.ignoreRowsLifted += reshape.liftedKeys
        plan.headerIgnoreKeysDropped += reshape.droppedHeaderKeys
        if (reshape.patch != null) {
          patches.push(reshape.patch)
          plan.items.push({
            recordId: record.id,
            ruleId,
            name: displayName(source),
            autoIgnoredKeys: [],
            pathParameterized: false,
            ignoreRowsLifted: reshape.liftedKeys,
            headerIgnoreKeysDropped: reshape.droppedHeaderKeys,
          })
        }
        continue
      }

      const result = resultById.get(record.id)
      if (result?.match == null) {
        patches.push({ recordId: record.id, invalidReason: 'urlInvalid' })
        plan.invalidRecords++
        plan.items.push({
          recordId: record.id,
          ruleId,
          name: displayName(source),
          autoIgnoredKeys: [],
          pathParameterized: false,
          invalidReason: 'urlInvalid',
        })
        continue
      }

      const match = normalizeMatchRule(result.match)
      patches.push({ recordId: record.id, match, fingerprint: fingerprintOf(match) })

      if (result.autoIgnoredKeys.length > 0 || result.pathParameterized) {
        plan.autoRelaxedRecords++
        plan.autoIgnoredKeyCount += result.autoIgnoredKeys.length
        if (result.pathParameterized) plan.parameterizedPathCount++
      }
      plan.items.push({
        recordId: record.id,
        ruleId,
        name: displayName(source),
        autoIgnoredKeys: result.autoIgnoredKeys,
        pathParameterized: result.pathParameterized,
      })
    }

    resolveDuplicateFingerprints(list, patches, plan)
    plan.patches.push(...patches)
  })

  return plan
}

/**
 * v4 那条记录里的忽略名单搬成行、Header 名单丢掉，再按新形状算指纹。
 * 三件事都没发生（没搬行、没丢名单、指纹与库里那条相同）时返回空 patch——重放同一个库第二次
 * 就该零 patch，否则幂等只是「写出同样的内容」这种假幂等。
 */
function reshapeLegacyMatch(source: PersistedSourceRecord):
  { patch?: MigrationPatch; liftedKeys: number; droppedHeaderKeys: number } {
  const record = source.record
  const raw = source.legacyMatch ?? record.match
  if (raw == null) {
    // keepMatch 说的是「库里已有 match」，走到这里说明调用方给漏了；沿用只补指纹、不凭空造条件
    if (record.matchFingerprint != null) return { liftedKeys: 0, droppedHeaderKeys: 0 }
    return {
      patch: { recordId: record.id, fingerprint: fingerprintOf(normalizeMatchRule({} as MockMatchRule)) },
      liftedKeys: 0,
      droppedHeaderKeys: 0,
    }
  }

  const lift = liftIgnoreKeysToRows(raw, 'migration')
  const match = normalizeMatchRule(lift.match)
  const fingerprint = fingerprintOf(match)
  if (lift.liftedKeys === 0 && lift.droppedHeaderKeys === 0 && record.matchFingerprint === fingerprint) {
    return { liftedKeys: 0, droppedHeaderKeys: 0 }
  }
  return {
    patch: { recordId: record.id, match, fingerprint, preserveInvalid: true },
    liftedKeys: lift.liftedKeys,
    droppedHeaderKeys: lift.droppedHeaderKeys,
  }
}

function resolveDuplicateFingerprints(list: PersistedSourceRecord[], patches: MigrationPatch[],
  plan: MigrationPlan) {
  const byFingerprint = new Map<string, PersistedSourceRecord[]>()
  const patchById = new Map(patches.map(it => [it.recordId, it]))
  for (const source of list) {
    const patch = patchById.get(source.record.id)
    if (patch == null || patch.invalidReason != null || patch.fingerprint == null) continue
    const group = byFingerprint.get(patch.fingerprint) ?? []
    group.push(source)
    byFingerprint.set(patch.fingerprint, group)
  }

  byFingerprint.forEach((group, fingerprint) => {
    if (group.length < 2) return
    const sorted = [...group].sort((a, b) => {
      const delta = (b.record.updatedAt ?? 0) - (a.record.updatedAt ?? 0)
      return delta !== 0 ? delta : a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0
    })
    const kept = sorted[0]
    const disabled = sorted.slice(1)
    plan.duplicates.push({
      fingerprint,
      keptRecordId: kept.record.id,
      disabledRecordIds: disabled.map(it => it.record.id),
    })
    for (const duplicate of disabled) {
      const patch = patchById.get(duplicate.record.id)
      if (patch == null) continue
      patch.invalidReason = 'duplicateAfterMigration'
      plan.invalidRecords++
      plan.items.push({
        recordId: duplicate.record.id,
        ruleId: duplicate.record.ruleId,
        name: displayName(duplicate),
        autoIgnoredKeys: [],
        pathParameterized: false,
        invalidReason: 'duplicateAfterMigration',
      })
    }
  })
}

/** 迁移写回的结果：只改匹配相关字段，响应、变体、名称与时间戳保持原样 */
export interface MigrationPatchTarget {
  match?: MockMatchRule | null
  matchFingerprint?: string | null
  matchInvalid?: string
}

export function applyMigrationPatch<T extends MigrationPatchTarget>(target: T, patch: MigrationPatch): T {
  if (patch.match != null) target.match = patch.match
  if (patch.fingerprint != null) target.matchFingerprint = patch.fingerprint
  if (patch.invalidReason != null) {
    target.matchInvalid = patch.invalidReason
    if (target.match != null) target.match.enabled = false
  } else if (patch.match != null && target.matchInvalid != null && patch.preserveInvalid !== true) {
    // 只有重新算出有效条件时才解除历史禁用，补指纹不能解锁；
    // v5 的搬运是第三个例外：它只换承载，把上次判成的重复停用悄悄翻回启用等于换出一条规则来答题
    delete target.matchInvalid
    // 上面已把 patch.match 挂到 target，这里的判空只为收窄类型
    if (target.match != null) target.match.enabled = true
  }
  return target
}