import type { MockConditionSource, MockMatchRule, MockQueryCondition, MockQueryMatch } from './mock.models'
import { ignoreRowsOf, uniqueStrings } from './mock.models'

// 并表前的 match 形状：忽略名单还在顶层。库里 v4 文档与规则包 v1 条目都是这个形状，
// 迁移 runner 与包读入共用下面这一颗函数，不在两处各写一遍搬运规则。

/** 名单字段已从模型删除，只在这里按未知读，读回来的键一律经 uniqueStrings 归一 */
function legacyIgnoreKeys(host: unknown): string[] {
  const raw = (host as { ignoreKeys?: unknown } | undefined)?.ignoreKeys
  return uniqueStrings(Array.isArray(raw) ? raw as Array<string | null | undefined> : [])
}

export interface IgnoreKeysLiftResult {
  match: MockMatchRule
  /** 搬运成忽略行的键数（同键已有忽略行的不计，因为没新增行） */
  liftedKeys: number
  /** 丢弃的 Header 名单键数：引擎从来没读过它，非空即丢弃并计入报告 */
  droppedHeaderKeys: number
}

/**
 * v1 形状 → v2 形状。`normalizeMatchRule` 内部就会调它一次，所以读库、包读入、渲染层保存
 * 三条路径都不会把名单丢掉；调用方**要数搬运量**时（迁移报告）自己先调一次拿计数——
 * 幂等，搬过的行进来不会重复插，normalize 里再搬一遍是零新增。
 */
export function liftIgnoreKeysToRows(match: MockMatchRule,
  source: MockConditionSource = 'migration'): IgnoreKeysLiftResult {
  const query = match?.query
  const queryKeys = legacyIgnoreKeys(query)
  const headerKeys = legacyIgnoreKeys(match?.headers)
  const existing: MockQueryCondition[] = Array.isArray(query?.conditions) ? query.conditions : []
  const rows = ignoreRowsOf(queryKeys, existing, source)

  const lifted: MockQueryMatch = {
    mode: query?.mode === 'match' ? 'match' : 'ignore',
    // 忽略行插在列表顶部，与渲染层加行同一口径；条件之间是 AND，顺序无语义
    conditions: [...rows, ...existing],
    allowExtra: query?.allowExtra !== false,
    multiValue: query?.multiValue === 'all' ? 'all' : 'any',
  }

  return {
    match: { ...match, query: lifted, headers: { conditions: match?.headers?.conditions ?? [] } },
    liftedKeys: rows.length,
    droppedHeaderKeys: headerKeys.length,
  }
}
