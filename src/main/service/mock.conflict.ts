import type { ProxyMock } from '@shared/proxy.models'
import type { MockBodyMatch, MockMatchRule, MockMatchWarning, MockQueryMatch } from '@shared/mock.models'
import { hasBodyConditions, isBodyConditionComplete } from '@shared/mock.models'
import { canonicalMatch, normalizeMatchRule } from '@shared/mock.validation'

// 冲突扫描只在列表/保存时执行，绝不进入请求热路径。

function hostCovers(cover: string, target: string): boolean {
  if (cover === '') return true
  if (cover.startsWith('*.')) return target.endsWith(cover.slice(1))
  return cover === target
}

function pathCovers(cover: MockMatchRule, target: MockMatchRule): boolean {
  if (target.pathType !== 'exact' && target.pathType !== 'prefix') return false
  if (cover.pathType === 'exact') {
    return cover.path === target.path
  }
  if (cover.pathType === 'prefix') {
    return target.path.startsWith(cover.path)
  }
  return false
}

function conditionSignature(match: MockQueryMatch): Set<string> {
  const result = new Set<string>()
  if (match.mode !== 'match') return result
  for (const condition of match.conditions ?? []) {
    // 忽略行不是「要求」：把它算进签名，带忽略行的宽规则就不再覆盖窄规则，遮蔽告警漏报
    if (condition.op === 'ignore') continue
    result.add(`${condition.key}\u0000${condition.op}\u0000${condition.value}\u0000${condition.ignoreCase ? 1 : 0}`)
  }
  return result
}

function headerSignature(match: MockMatchRule): Set<string> {
  const result = new Set<string>()
  for (const condition of match.headers?.conditions ?? []) {
    const name = condition.name.toLowerCase()
    result.add(`${name}\u0000${condition.op}\u0000${condition.value}\u0000${condition.ignoreCase ? 1 : 0}`)
  }
  return result
}

function isSubset(source: Set<string>, target: Set<string>): boolean {
  for (const value of source) {
    if (!target.has(value)) return false
  }
  return true
}

function bodySignature(body: MockBodyMatch): Set<string> {
  const result = new Set<string>()
  for (const condition of body.conditions ?? []) {
    if (!isBodyConditionComplete(condition, body.mode)) continue
    if (body.mode === 'json') {
      const item = condition as { path: string; op: string; value: string; ignoreCase?: boolean }
      result.add(`json\u0000${item.path}\u0000${item.op}\u0000${item.op === 'exists' || item.op === 'notExists' ? '' : item.value}\u0000${item.ignoreCase ? 1 : 0}`)
    } else if (body.mode === 'form') {
      const item = condition as { key: string; op: string; value: string; ignoreCase?: boolean }
      result.add(`form\u0000${item.key}\u0000${item.op}\u0000${item.op === 'exists' || item.op === 'notExists' ? '' : item.value}\u0000${item.ignoreCase ? 1 : 0}`)
    } else {
      const item = condition as { op: string; value: string; ignoreCase?: boolean }
      result.add(`text\u0000${item.op}\u0000${item.value}\u0000${item.ignoreCase ? 1 : 0}`)
    }
  }
  return result
}

/**
 * Body 覆盖判定：A 关闭时 Body 不构成约束；A 参与而 B 关闭则 A 更严；
 * 同方式且 A 条件是 B 的子集才继续比较，`all` 对 `any` 视为更严。
 */
function bodyCovers(a: Entry, b: Entry): boolean {
  if (!a.hasBody) return true
  if (!b.hasBody) return false
  if (a.match.body.mode !== b.match.body.mode) return false
  if (!isSubset(a.bodySignature, b.bodySignature)) return false
  if (a.match.body.multiValue === 'all' && b.match.body.multiValue === 'any') return false
  return true
}

function priorityWins(a: MockMatchRule, b: MockMatchRule): boolean {
  if (b.priority != null && (a.priority == null || b.priority > a.priority)) return false
  return true
}

function covers(a: Entry, b: Entry): boolean {
  if (!priorityWins(a.match, b.match)) return false
  if (a.match.method !== 'ANY' && a.match.method !== b.match.method) return false
  if (!hostCovers(a.match.host, b.match.host)) return false
  if (!pathCovers(a.match, b.match)) return false
  if (a.match.query.allowExtra === false) return false
  if (!isSubset(a.querySignature, b.querySignature)) return false
  if (!isSubset(a.headerSignature, b.headerSignature)) return false
  if (!bodyCovers(a, b)) return false
  return true
}

function warningRank(type: MockMatchWarning['type']): number {
  switch (type) {
    case 'invalid': return 4
    case 'unreachable': return 3
    case 'duplicate': return 2
    case 'shadowed': return 1
    default: return 0
  }
}

interface Entry {
  // 冲突扫描只针对已落库记录，入口已过滤 id 为空的草稿
  record: ProxyMock.MockRecord & { id: string }
  match: MockMatchRule
  order: number
  // 冲突扫描是 O(n²)，规范串与条件签名必须在进循环前算好，不能每对重算
  canonical: string
  querySignature: Set<string>
  headerSignature: Set<string>
  bodySignature: Set<string>
  hasBody: boolean
}

/**
 * 扫描规则内记录，返回每个记录的冲突提示（重复 / 遮蔽 / 不可达 / 无效）。
 * 只提示不自动禁用，是否处理由用户决定。
 */
export function detectMatchWarnings(records: ProxyMock.MockRecord[]): MockMatchWarning[] {
  const entries: Entry[] = []
  const warnings = new Map<string, MockMatchWarning>()

  ;(records ?? []).forEach((record, index) => {
    if (record == null || record.id == null) return
    if (record.match == null || record.matchInvalid != null) {
      warnings.set(record.id, {
        recordId: record.id,
        type: 'invalid',
        message: record.matchInvalid ?? 'matchMissing',
      })
      return
    }
    const match = normalizeMatchRule(record.match)
    if (match.enabled === false) return
    const hasBody = hasBodyConditions(match)
    entries.push({
      // 入口已排除 id 为空的草稿，这里收窄成已落库记录
      record: record as Entry['record'],
      match,
      order: index,
      canonical: canonicalMatch(match),
      querySignature: conditionSignature(match.query),
      headerSignature: headerSignature(match),
      bodySignature: hasBody ? bodySignature(match.body) : new Set(),
      hasBody,
    })
  })

  const groups = new Map<string, Entry[]>()
  for (const entry of entries) {
    const key = entry.canonical
    const group = groups.get(key)
    if (group == null) groups.set(key, [entry])
    else group.push(entry)
  }

  const shadowExcluded = new Set<string>()
  groups.forEach(group => {
    if (group.length < 2) return
    const sorted = [...group].sort((a, b) => {
      if (a.match.priority != null || b.match.priority != null) {
        if (a.match.priority == null) return 1
        if (b.match.priority == null) return -1
        if (a.match.priority !== b.match.priority) return b.match.priority - a.match.priority
      }
      if (a.record.updatedAt !== b.record.updatedAt) return b.record.updatedAt - a.record.updatedAt
      return a.record.id < b.record.id ? -1 : 1
    })
    const keeper = sorted[0]
    for (const loser of sorted.slice(1)) {
      shadowExcluded.add(loser.record.id)
      const higherPriority = keeper.match.priority != null
        && (loser.match.priority == null || keeper.match.priority > loser.match.priority)
      warnings.set(loser.record.id, {
        recordId: loser.record.id,
        type: higherPriority ? 'unreachable' : 'duplicate',
        coveredBy: keeper.record.id,
      })
    }
  })

  const shadowCandidates = entries.filter(it => !shadowExcluded.has(it.record.id))
  for (const target of shadowCandidates) {
    let cover: Entry | null = null
    for (const candidate of shadowCandidates) {
      if (candidate === target) continue
      if (candidate.canonical === target.canonical) continue
      if (!covers(candidate, target)) continue
      const candidatePriority = candidate.match.priority ?? -Infinity
      const coverPriority = cover?.match.priority ?? -Infinity
      if (cover == null
        || candidatePriority > coverPriority
        || (candidatePriority === coverPriority && candidate.order < cover.order)) {
        cover = candidate
      }
    }
    if (cover == null) continue

    const existing = warnings.get(target.record.id)
    if (existing != null && warningRank(existing.type) >= warningRank('shadowed')) continue
    warnings.set(target.record.id, {
      recordId: target.record.id,
      type: 'shadowed',
      coveredBy: cover.record.id,
    })
  }

  return [...warnings.values()]
}