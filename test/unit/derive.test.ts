import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { matchRecords, normalizeRequest } from '@main/service/mock.matcher'
import { analyzeMatchStability, createMatchFromUrl, deriveMatch, restoreStrict } from '@main/service/mock.derive'
import { levelOf } from '@shared/mock.models'
import { normalizeMatchRule } from '@shared/mock.validation'
import {
  addHeaderCondition, addIgnoreRow, addQueryCondition, applyAutoIgnoredKeys, applyQuerySuggestion, conditionName,
  conditionRowsOf, operatorKeysFor, previewLevel, querySuggestionsOf, relocateCondition, removeCondition,
  removeIgnoreRow, setConditionName, stabilitySuggestionsOf, summaryOf, QUERY_OPERATORS,
} from '@renderer/pages/proxy/mock/match'
import { condition, headerCondition, legacyRecord, makeMatch, makeRecord } from './fixtures'

// 并表后条件表里同时躺着取值行与忽略行：断言「有哪些条件」数的是取值行，「哪些键被忽略」数的是忽略行
function keysOf(match): string[] {
  return (match?.query?.conditions ?? []).filter(it => it.op !== 'ignore').map(it => it.key)
}

function ignoredOf(match): string[] {
  return (match?.query?.conditions ?? []).filter(it => it.op === 'ignore').map(it => it.key)
}

function hits(match, method: string, url: string): boolean {
  const record = makeRecord({ match })
  return matchRecords([record], normalizeRequest({ method, url })).matched
}

describe('createMatchFromUrl', () => {
  it('AC-R1-12 · 录制 URL 带 Query 时生成标准档条件', () => {
    const match = createMatchFromUrl('/v1/users?role=admin&page=1', { method: 'post' })

    assert.equal(match.method, 'POST')
    assert.equal(match.path, '/v1/users')
    assert.equal(match.pathType, 'exact')
    assert.equal(match.level, 'standard')
    assert.equal(match.query.mode, 'match')
    assert.equal(match.query.allowExtra, true)
    assert.deepEqual(keysOf(match), ['role', 'page'])
    assert.deepEqual(match.query.conditions[0], {
      key: 'role', op: 'equals', value: 'admin', ignoreCase: false, source: 'recording',
    })
  })

  it('AC-R1-01 · 无 Query 的录制生成宽松档', () => {
    const match = createMatchFromUrl('/v1/users')
    assert.equal(match.level, 'loose')
    assert.equal(match.query.mode, 'ignore')
    assert.deepEqual(match.query.conditions, [])
  })

  it('AC-R1-03 · Host 可显式指定并归一化', () => {
    const match = createMatchFromUrl('/v1/users', { host: 'HTTPS://API.Example.com/x' })
    assert.equal(match.host, 'api.example.com')
  })

  it('AC-R1-09 · 空 URL 或无法解析的 URL 返回 null', () => {
    assert.equal(createMatchFromUrl(''), null)
    assert.equal(createMatchFromUrl('   '), null)
    assert.equal(createMatchFromUrl('http://[::1'), null)
  })

  it('AC-R1-14 · 重复键取首值并保持 any 语义', () => {
    const match = createMatchFromUrl('/v1/users?id=1&id=2')
    assert.equal(match.query.multiValue, 'any')
    assert.equal(match.query.conditions.length, 1)
    assert.equal(match.query.conditions[0].value, '1')
  })
})

describe('analyzeMatchStability · E1 ~ E5', () => {
  it('AC-R1-01 · E1 多次值不同的动态键自动忽略', () => {
    const results = analyzeMatchStability([
      legacyRecord('/v1/users?offset=1&role=admin'),
      legacyRecord('/v1/users?offset=2&role=admin'),
    ])

    assert.deepEqual(results[0].autoIgnoredKeys, ['offset'])
    // 并表后自动忽略不再只是「剔出条件」：那一键落成一条忽略行留在表里，取值条件里没它
    assert.deepEqual(ignoredOf(results[0].match), ['offset'])
    assert.deepEqual(keysOf(results[0].match), ['role'])
    assert.deepEqual(results[1].autoIgnoredKeys, ['offset'])
  })

  it('AC-R1-01 · E2 高风险键即使只出现一次也自动忽略', () => {
    const [result] = analyzeMatchStability([legacyRecord('/v1/users?sign=abc&token=xyz&role=admin')])
    assert.deepEqual(result.autoIgnoredKeys, ['sign', 'token'])
    assert.deepEqual(ignoredOf(result.match), ['sign', 'token'])
    assert.deepEqual(keysOf(result.match), ['role'])
  })

  it('AC-R1-01 · 同键并存（忽略行 + 取值行）不被当成两个观测值', () => {
    // 编辑态重新分析读的是 match 里的行（url 为空）：忽略行没有值，把它的空串掺进观测值会让
    // values.size 多算一个，一条从没变过的键就此被判成动态键自动忽略——名单时代不会
    const both = makeRecord({ match: makeMatch({ conditions: [condition('offset', '1')], ignoreKeys: ['offset'] }) })
    const plain = makeRecord({ match: makeMatch({ conditions: [condition('offset', '1')] }) })
    const results = analyzeMatchStability([both, plain])

    assert.deepEqual(results.map(it => it.autoIgnoredKeys), [[], []])
    // 用户自己表的态那一行随分析保留，同键取值行被它压住、重建后不再出现
    assert.deepEqual(results[0].match.query.conditions.map(it => [it.key, it.op]), [['offset', 'ignore']])
    assert.deepEqual(results[1].match.query.conditions.map(it => [it.key, it.op]), [['offset', 'equals']])
  })

  it('AC-R1-11 · E5 语义键只进建议，默认仍是条件', () => {
    const results = analyzeMatchStability([
      legacyRecord('/v1/users?version=1'),
      legacyRecord('/v1/users?version=2'),
    ])

    assert.deepEqual(results[0].autoIgnoredKeys, [])
    assert.deepEqual(keysOf(results[0].match), ['version'])
    assert.ok(results[0].suggestions.some(it =>
      it.key === 'version' && it.evidence === 'E5' && it.reason === 'semanticKey'))
    assert.equal(results[0].match.query.mode, 'match')
  })

  it('AC-R1-01 · E3 动态值形态只进建议', () => {
    const [result] = analyzeMatchStability([legacyRecord('/v1/users?reqNo=1699999999999')])
    assert.deepEqual(result.autoIgnoredKeys, [])
    assert.deepEqual(keysOf(result.match), ['reqNo'])
    assert.ok(result.suggestions.some(it =>
      it.key === 'reqNo' && it.evidence === 'E3' && it.reason === 'dynamicValueShape'))
  })

  it('AC-R1-01 · E4 可选键（部分录制缺失）只进建议', () => {
    const results = analyzeMatchStability([
      legacyRecord('/v1/users?a=1'),
      legacyRecord('/v1/users'),
    ])
    assert.deepEqual(results[0].autoIgnoredKeys, [])
    assert.ok(results[1].suggestions.some(it =>
      it.key === 'a' && it.evidence === 'E4' && it.reason === 'optionalKey'))
  })

  it('AC-R1-02 · 同 Path 不同 Method 不互相影响', () => {
    const results = analyzeMatchStability([
      legacyRecord('/v1/users?offset=1', { method: 'GET' }),
      legacyRecord('/v1/users?offset=2', { method: 'POST' }),
    ])
    assert.deepEqual(results[0].autoIgnoredKeys, [])
    assert.deepEqual(keysOf(results[0].match), ['offset'])
    assert.deepEqual(results[1].autoIgnoredKeys, [])
    assert.deepEqual(keysOf(results[1].match), ['offset'])
  })

  it('AC-R1-12 · 同组 ID 段参数化为 glob，两条录制都命中', () => {
    const results = analyzeMatchStability([
      legacyRecord('/v1/users/10086?x=1'),
      legacyRecord('/v1/users/10087?x=1'),
    ])

    const analysis = results[0]
    assert.equal(analysis.pathParameterized, true)
    assert.equal(analysis.match.path, '/v1/users/*')
    assert.equal(analysis.match.pathType, 'glob')
    assert.equal(analysis.pathOriginal, '/v1/users/10086')
    assert.equal(analysis.pathSuggested, '/v1/users/*')
    assert.equal(analysis.match.parameterizedSegmentIndex, 2)
    assert.equal(results[1].match.path, '/v1/users/*')

    assert.equal(hits(analysis.match, 'GET', '/v1/users/10086?x=1'), true)
    assert.equal(hits(analysis.match, 'GET', '/v1/users/10087?x=1'), true)
    assert.equal(hits(analysis.match, 'GET', '/v1/users/10088?x=1'), true)
  })

  it('AC-R1-12 · 单条录制的 ID 段只给建议 Path', () => {
    const [result] = analyzeMatchStability([legacyRecord('/v1/users/10086')])
    assert.equal(result.pathParameterized, false)
    assert.equal(result.pathSuggested, '/v1/users/*')
    assert.ok(result.suggestions.some(it => it.reason === 'pathParameterizable'))
  })

  it('AC-R1-12 · 版本段与文件扩展名不参与参数化', () => {
    const [versioned] = analyzeMatchStability([legacyRecord('/v1/12345')])
    assert.equal(versioned.pathSuggested, '/v1/*')

    const [file] = analyzeMatchStability([legacyRecord('/files/report.json')])
    assert.equal(file.pathSuggested, undefined)
    assert.equal(file.pathParameterized, false)
  })

  it('AC-R1-12 · 分析结果可复现', () => {
    const input = () => [
      legacyRecord('/v1/users/10086?ts=1&role=admin'),
      legacyRecord('/v1/users/10087?ts=2&role=admin'),
    ]
    const first = analyzeMatchStability(input(), { source: 'migration', analyzedAt: 1000 })
    const second = analyzeMatchStability(input(), { source: 'migration', analyzedAt: 1000 })
    assert.deepEqual(first.map(it => it.match), second.map(it => it.match))
    assert.equal(first[0].match.derivation.source, 'migration')
    assert.equal(first[0].match.derivation.analyzedAt, 1000)
  })
})

describe('档位切换', () => {
  const base = () => makeMatch({
    path: '/v1/users',
    conditions: [condition('role', 'admin'), condition('page', '1')],
    ignoreKeys: ['ts'],
  })
  const source = { url: '/v1/users?role=admin&page=1&ts=1', method: 'GET' }

  // previewLevel 以记录为入参：重建条件依赖录制来源，来源缺失时走 sourceMissing
  const recordOf = (withSource: boolean) => {
    const record = makeRecord({ match: base() })
    if (withSource) record.source = source
    return record
  }

  it('AC-R1-13 · loose 把取值条件与忽略行一起清空', () => {
    const record = recordOf(false)
    const preview = previewLevel('loose', record)

    assert.equal(preview.changed, true)
    assert.equal(preview.match.level, 'loose')
    assert.equal(preview.match.query.mode, 'ignore')
    // 整段不参与时忽略行没有存在的意义，跟着条件一起没；Header 侧从不忽略，没有名单可留
    assert.deepEqual(preview.match.query.conditions, [])
    assert.deepEqual(preview.match.headers.conditions, [])
    assert.equal(hits(preview.match, 'GET', '/v1/users?anything=1'), true)
  })

  it('AC-R1-13 · standard 从录制来源重建条件并保留忽略键', () => {
    const preview = previewLevel('standard', recordOf(true))
    assert.equal(preview.match.query.allowExtra, true)
    assert.deepEqual(keysOf(preview.match), ['role', 'page'])
    assert.deepEqual(ignoredOf(preview.match), ['ts'])
    assert.equal(preview.match.level, 'standard')
  })

  it('AC-R1-13 · strict 需要录制来源，额外参数被拒绝', () => {
    const preview = previewLevel('strict', recordOf(true))
    assert.equal(preview.changed, true)
    assert.equal(preview.match.level, 'strict')
    assert.equal(preview.match.query.allowExtra, false)
    // 严格档按录制逐键相等，留一行忽略等于自己放过一个额外参数
    assert.deepEqual(ignoredOf(preview.match), [])
    assert.deepEqual(keysOf(preview.match), ['role', 'page', 'ts'])
    assert.deepEqual(preview.match.derivation.autoIgnoredKeys, [])
    assert.equal(hits(preview.match, 'GET', '/v1/users?role=admin&page=1&ts=1'), true)
    assert.equal(hits(preview.match, 'GET', '/v1/users?role=admin&page=1&ts=1&x=1'), false)
  })

  it('AC-R1-13 · strict 缺少来源时返回 sourceMissing 且不改条件', () => {
    const record = recordOf(false)
    const preview = previewLevel('strict', record)
    assert.equal(preview.changed, false)
    assert.equal(preview.reason, 'sourceMissing')
    assert.deepEqual(preview.match.query.conditions, record.match.query.conditions)
  })

  it('AC-R1-13 · custom 只标记档位', () => {
    const preview = previewLevel('custom', recordOf(false))
    assert.equal(preview.match.level, 'custom')
    assert.equal(preview.changed, true)
  })

  it('AC-R1-13 · 来源里没有 Query 时 standard 不保留旧取值条件但仍落在标准档', () => {
    const preview = previewLevel('standard', makeRecord({ match: base(), url: '/v1/users' }))
    // 忽略行不属于「旧条件」：它记的是用户已经表过态的一件事，重建取值行时不该顺手抹掉
    assert.deepEqual(ignoredOf(preview.match), ['ts'])
    assert.deepEqual(keysOf(preview.match), [])
    // 条件为空也要保持 Query 参与：退成 ignore 会把档位回填成宽松，用户点「应用」看不到变化
    assert.equal(preview.match.query.mode, 'match')
    assert.equal(preview.match.level, 'standard')
  })
})

describe('restoreStrict 与档位判定', () => {
  it('AC-R1-13 · 撤销恢复全 Query、禁止额外参数并保留 Header 条件', () => {
    const record = makeRecord({
      url: '/v1/users?role=admin&ts=1',
      match: makeMatch({
        conditions: [condition('role', 'admin')],
        ignoreKeys: ['ts'],
        headerConditions: [],
        priority: 5,
      }),
    })
    record.source = { url: '/v1/users?role=admin&ts=1', method: 'GET' }
    record.match.headers.conditions = [{ name: 'x-client', op: 'equals', value: 'mobile' }]

    const result = restoreStrict(record)
    assert.equal(result.changed, true)
    assert.equal(result.match.level, 'strict')
    assert.equal(result.match.query.allowExtra, false)
    assert.deepEqual(ignoredOf(result.match), [])
    assert.deepEqual(keysOf(result.match), ['role', 'ts'])
    assert.deepEqual(result.match.headers.conditions.map(it => it.name), ['x-client'])
    assert.equal(result.match.priority, 5)
    assert.equal(result.match.derivation.autoIgnoredKeys.length, 0)
  })

  it('AC-R1-13 · 缺少录制来源时无法恢复严格档', () => {
    const result = restoreStrict(makeRecord({ match: makeMatch() }))
    assert.equal(result.changed, false)
    assert.equal(result.reason, 'sourceMissing')
  })

  it('AC-R1-11 · levelOf 按实际条件判定档位', () => {
    assert.equal(levelOf(makeMatch({ pathType: 'exact' })), 'loose')
    assert.equal(levelOf(makeMatch({ conditions: [condition('role', 'admin')] })), 'standard')
    assert.equal(levelOf(makeMatch({
      pathType: 'glob', path: '/v1/*', conditions: [condition('role', 'admin')],
    })), 'standard')
    assert.equal(levelOf(makeMatch({
      conditions: [condition('role', 'admin')], allowExtra: false,
    })), 'strict')
    assert.equal(levelOf(makeMatch({
      conditions: [condition('role', 'admin')],
      headerConditions: [{ name: 'x-client', op: 'equals', value: 'mobile' }],
    })), 'custom')
  })

  it('AC-R1-16 · 摘要包含 Method 哨兵与忽略键', () => {
    const record = makeRecord({ match: makeMatch({ method: 'ANY', ignoreKeys: ['ts'] }) })
    const summary = summaryOf(record)
    assert.equal(summary.method, 'ANY')
    assert.equal(summary.host, '')
    assert.equal(summary.path, '/v1/users')
    assert.equal(summary.level, 'loose')
    assert.deepEqual(summary.ignoredKeys, ['ts'])
  })
})

describe('deriveMatch · 只存 url 的记录写入前派生', () => {
  it('派生结果已是规范形：仓库层再规范化不改变落库内容', () => {
    for (const url of ['/v1/users', '/v1/users?role=admin&page=1', '/v1/orders/1234567a?ts=1']) {
      const match = deriveMatch(legacyRecord(url), url)
      assert.ok(match != null, url)
      assert.deepEqual(normalizeMatchRule(match), match, url)
    }
  })

  it('AC-R1-12 · 带 Query 的录制派生标准档，无 Query 派生宽松档', () => {
    assert.equal(deriveMatch(legacyRecord('/v1/users?role=admin'), '/v1/users?role=admin').level, 'standard')
    assert.equal(deriveMatch(legacyRecord('/v1/users'), '/v1/users').level, 'loose')
  })

  it('AC-R1-09 · 空 url 不派生，由仓库层按 matchMissing 拒绝', () => {
    assert.equal(deriveMatch(makeRecord({ url: '' }), ''), null)
  })
})

describe('Body 与录制/稳定性回归：既有链路不碰 Body 条件（F17.9）', () => {
  it('deriveMatch 派生出的匹配默认关闭 Body，不因 URL 内容凭空生成条件', () => {
    const match = deriveMatch(legacyRecord('/v1/orders?orderNo=1'), '/v1/orders?orderNo=1')
    assert.equal(match?.body.enabled, false)
    assert.deepEqual(match?.body.conditions, [])
    assert.equal(match?.body.mode, 'text')
  })

  it('analyzeMatchStability 只动 Path/Query，Body 条件逐字段保留', () => {
    const match = makeMatch({ conditions: [condition('role', 'admin')] })
    match.body = {
      enabled: true, mode: 'json', multiValue: 'any',
      conditions: [{ path: 'data.amount', op: 'equals', value: '199', ignoreCase: false }],
    }
    const [result] = analyzeMatchStability([makeRecord({ url: '/v1/users/10086?role=admin', match })])
    assert.deepEqual(result.match?.body, match.body)
  })
})

describe('addQueryCondition / applyQuerySuggestion', () => {
  it('「+」的新行插在条件列表顶部，但不改动 Query 档位', () => {
    const match = makeMatch({ conditions: [condition('page', '1')] })
    match.query.mode = 'ignore'
    const added = addQueryCondition(match)
    assert.deepEqual(match.query.conditions.map(it => it.key), ['', 'page'])
    assert.equal(match.query.conditions[0], added)
    // 面板头只剩这一枚「+」，用它加 Header 行时不该被顺带改掉 Query 档位
    assert.equal(match.query.mode, 'ignore')
  })

  it('点录制里的键值对补条件：填上键值并把档位切到匹配', () => {
    const match = makeMatch({ conditions: [condition('page', '1')] })
    match.query.mode = 'ignore'
    const added = applyQuerySuggestion(match, { key: 'role', value: 'admin' })

    assert.deepEqual(match.query.conditions.map(it => it.key), ['role', 'page'])
    assert.deepEqual([added.key, added.value, added.source], ['role', 'admin', 'manual'])
    assert.equal(match.query.mode, 'match')
  })
})

describe('querySuggestionsOf', () => {
  it('给出录制里尚未进条件的键值，已忽略的键不推荐', () => {
    const record = makeRecord({ match: makeMatch({ conditions: [condition('role', 'admin')], ignoreKeys: ['ts'] }) })
    record.source = { url: '/v1/users?role=admin&sign=abc&page=1&page=2&ts=9', method: 'GET' }

    assert.deepEqual(querySuggestionsOf(record, record.match), [
      { key: 'sign', value: 'abc' },
      { key: 'page', value: '1' },
    ])
  })

  it('缺少录制来源与来源里没有待补的键都返回空', () => {
    const record = makeRecord({ match: makeMatch() })
    assert.deepEqual(querySuggestionsOf(record, record.match), [])
    record.source = { url: '/v1/users', method: 'GET' }
    assert.deepEqual(querySuggestionsOf(record, record.match), [])
  })

  it('建议条数封顶，长 Query 不会把一行撑爆', () => {
    const record = makeRecord({ match: makeMatch() })
    const query = Array.from({ length: 12 }, (_, i) => `k${i}=v${i}`).join('&')
    record.source = { url: `/v1/users?${query}`, method: 'GET' }
    assert.equal(querySuggestionsOf(record, record.match).length, 8)
  })
})

describe('条件合表 · conditionRowsOf / relocateCondition', () => {
  it('Query 行排在 Header 行之前，忽略档只把 Query 行标为不参与匹配', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], headerConditions: [headerCondition('x-tenant', 't1')] })
    assert.deepEqual(conditionRowsOf(match).map(it => [it.location, it.inert]), [['query', false], ['header', false]])

    match.query.mode = 'ignore'
    assert.deepEqual(conditionRowsOf(match).map(it => [it.location, it.inert]), [['query', true], ['header', false]])
  })

  it('忽略行与被它压住的同键取值行一起置灰，档位本身仍是匹配', () => {
    const match = makeMatch({ conditions: [condition('page', '1'), condition('trace', '1')], ignoreKeys: ['trace'] })
    assert.equal(match.query.mode, 'match')
    // 忽略优先：那一行取值条件表面上还在、界面上灰着，摘掉忽略行就原地复原
    assert.deepEqual(conditionRowsOf(match).map(it => [conditionName(it), it.condition.op, it.inert]),
      [['trace', 'ignore', true], ['page', 'equals', false], ['trace', 'equals', true]])
  })

  it('切位置把整行搬进另一个数组：值跟着走、键名换载体、不动档位', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], headerConditions: [headerCondition('x-tenant', 't1')] })
    match.query.mode = 'ignore'
    relocateCondition(match, conditionRowsOf(match)[0], 'header')

    assert.deepEqual(match.query.conditions, [])
    assert.deepEqual(match.headers.conditions.map(it => [it.name, it.value]), [['page', '1'], ['x-tenant', 't1']])
    assert.equal(match.query.mode, 'ignore')
  })

  it('反向搬回 Query 组开头，name 落回 key', () => {
    const match = makeMatch({
      conditions: [condition('page', '1')],
      headerConditions: [headerCondition('x-tenant', 't1'), headerCondition('x-role', 'admin')],
    })
    relocateCondition(match, conditionRowsOf(match)[1], 'query')

    assert.deepEqual(match.query.conditions.map(it => [it.key, it.value]), [['x-tenant', 't1'], ['page', '1']])
    assert.deepEqual(match.headers.conditions.map(it => it.name), ['x-role'])
  })

  it('参数名只写进 key、Header 名称只写进 name', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], headerConditions: [headerCondition('x-tenant', 't1')] })
    const rows = conditionRowsOf(match)
    setConditionName(rows[0], 'size')
    setConditionName(rows[1], 'x-role')

    assert.equal(match.query.conditions[0].key, 'size')
    assert.equal(match.headers.conditions[0].name, 'x-role')
    assert.deepEqual(rows.map(it => conditionName(it)), ['size', 'x-role'])
  })

  it('删除只吃掉所在数组的那一行', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], headerConditions: [headerCondition('x-tenant', 't1')] })
    removeCondition(match, conditionRowsOf(match)[0])

    assert.deepEqual(match.query.conditions, [])
    assert.equal(match.headers.conditions.length, 1)
  })

  it('Header 新行也落在顶部，与「+」和切位置的归宿一致', () => {
    const match = makeMatch({ headerConditions: [headerCondition('x-tenant', 't1')] })
    const added = addHeaderCondition(match, 'x-role')

    assert.equal(match.headers.conditions[0], added)
    assert.deepEqual(match.headers.conditions.map(it => it.name), ['x-role', 'x-tenant'])
  })
})

describe('稳定性面板三个动作 · applyAutoIgnoredKeys / stabilitySuggestionsOf', () => {
  it('重新分析的自动忽略键落成忽略行，已有行不重复也不挪位', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], ignoreKeys: ['trace'] })
    applyAutoIgnoredKeys(match, ['blob', 'trace', 'sign'])

    // 手动加的 trace 留在原位，新行接在末尾：一批键插到顶部会把手动行的次序打乱，单行入口才走顶部
    assert.deepEqual(ignoredOf(match), ['trace', 'blob', 'sign'])
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]),
      [['trace', 'ignore'], ['page', 'equals'], ['blob', 'ignore'], ['sign', 'ignore']])
  })

  it('老规则整段缺 query 时先补空壳再落忽略行', () => {
    const match = makeMatch()
    match.query = undefined
    applyAutoIgnoredKeys(match, ['trace'])

    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]), [['trace', 'ignore']])
    assert.equal(match.query.mode, 'match')
  })

  it('已忽略的 E3/E4 不再摆进建议，E5 与 Path 建议各有去处', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], ignoreKeys: ['blob', 'version'] })
    match.derivation.suggestions = [
      { key: 'blob', evidence: 'E3', reason: 'dynamicValueShape' },
      { key: 'flag', evidence: 'E4', reason: 'optionalKey' },
      { key: 'version', evidence: 'E5', reason: 'semanticKey' },
      { key: 'path[1]', evidence: 'E3', reason: 'pathParameterizable' },
    ]

    // Path 参数化在面板里是独立区块；E5 只告知、不带动作，所以已忽略也留着说明
    assert.deepEqual(stabilitySuggestionsOf(match).map(it => it.key), ['flag', 'version'])
  })
})

/**
 * 子块删除后条件表是忽略的唯一编辑面，这几条钉的是「界面上点得到」这件事的底层：
 * 单行入口写的是同一份数据，运算符下拉按位置分流。
 */
describe('忽略行的单行入口与运算符分流 · addIgnoreRow / operatorKeysFor', () => {
  it('未命中面板点一次就落一行忽略，插到顶部且不动取值行', () => {
    const match = makeMatch({ conditions: [condition('page', '1')] })

    assert.equal(addIgnoreRow(match, 'sign'), true)
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op, it.value]),
      [['sign', 'ignore', ''], ['page', 'equals', '1']])
    // 忽略行的取值恒空串：留着用户先前填过的值，同一语义就有了两种长得一样、指纹却可能不同的行
    assert.deepEqual(ignoredOf(match), ['sign'])
  })

  it('同键已有忽略行时不再插第二行，返回 false 让调用方知道没变化', () => {
    const match = makeMatch({ ignoreKeys: ['sign'] })
    const before = match.query.conditions.length

    assert.equal(addIgnoreRow(match, 'sign'), false)
    assert.equal(match.query.conditions.length, before)
    assert.deepEqual(ignoredOf(match), ['sign'])
  })

  it('取值行与忽略行同键并存时点「忽略该参数」算已忽略：不插行也不删那一条取值行', () => {
    const match = makeMatch({ conditions: [condition('sign', 'abc')] })

    assert.equal(addIgnoreRow(match, 'sign'), true)
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]), [['sign', 'ignore'], ['sign', 'equals']])

    const again = match.query.conditions.length
    assert.equal(addIgnoreRow(match, 'sign'), false)
    assert.equal(match.query.conditions.length, again, '重复点击不该越堆越多行')
  })

  it('老规则整段缺 query 时补空壳再插行', () => {
    const match = makeMatch()
    match.query = undefined

    assert.equal(addIgnoreRow(match, 'trace'), true)
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]), [['trace', 'ignore']])
  })

  it('取消忽略只摘忽略行，同键那条取值行原地留着', () => {
    const match = makeMatch({ conditions: [condition('sign', 'abc')], ignoreKeys: ['sign', 'ts'] })

    assert.equal(removeIgnoreRow(match, 'sign'), true)
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]), [['ts', 'ignore'], ['sign', 'equals']])
    assert.deepEqual(ignoredOf(match), ['ts'])
  })

  it('两枚 ✕ 抹的是同一份自动忽略名单：条件表删行与面板取消忽略等价', () => {
    const fromTable = makeMatch({ ignoreKeys: ['ts', 'sign'] })
    const ignoreRow = conditionRowsOf(fromTable).find(it => it.condition.op === 'ignore')
    removeCondition(fromTable, ignoreRow)
    assert.deepEqual(ignoredOf(fromTable), ['sign'])
    assert.deepEqual(fromTable.derivation.autoIgnoredKeys, ['sign'], '名单里只该留下没被删的那枚')

    const fromPanel = makeMatch({ ignoreKeys: ['ts', 'sign'] })
    removeIgnoreRow(fromPanel, 'ts')
    assert.deepEqual(fromPanel.derivation.autoIgnoredKeys, ['sign'])
  })

  it('删取值行不碰自动忽略名单，同键那条忽略行也不算被删', () => {
    const match = makeMatch({ conditions: [condition('page', '1')], ignoreKeys: ['page'] })

    removeCondition(match, conditionRowsOf(match).find(it => it.condition.op === 'equals'))

    assert.deepEqual(match.derivation.autoIgnoredKeys, ['page'])
    assert.deepEqual(ignoredOf(match), ['page'])
  })

  it('重复的忽略行一次取消就全摘掉，同键取值行与别的键都不受影响', () => {
    const match = makeMatch({ conditions: [condition('page', '1')] })
    match.query.conditions.push({ key: 'ts', op: 'ignore', value: '', source: 'manual' })
    match.query.conditions.push({ key: 'ts', op: 'ignore', value: '', source: 'manual' })

    assert.equal(removeIgnoreRow(match, 'ts'), true)
    assert.deepEqual(match.query.conditions.map(it => [it.key, it.op]), [['page', 'equals']])
    assert.equal(removeIgnoreRow(match, 'ts'), false, '没得删要说 false，调用方据此不报「已取消」')
  })

  it('忽略档只出现在 Query 行的下拉里', () => {
    assert.ok(operatorKeysFor('query').includes('ignore'))
    assert.deepEqual(operatorKeysFor('header'), ['equals', 'regex', 'exists', 'notExists'])
  })

  it('行上已经带着忽略时下拉仍列回这一档，否则搬到 Header 的那一行显示成空白', () => {
    // 界面不提供这个选项，非法状态是「切位置」搬出来的；看得见才改得掉，保存仍由校验拒绝
    assert.deepEqual(operatorKeysFor('header', 'ignore'), ['equals', 'regex', 'exists', 'notExists', 'ignore'])
    assert.deepEqual(operatorKeysFor('query', 'equals'), [...QUERY_OPERATORS])
  })
})