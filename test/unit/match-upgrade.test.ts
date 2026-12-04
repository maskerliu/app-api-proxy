import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MockMatchRule } from '@shared/mock.models'
import { ignoredKeysOf } from '@shared/mock.models'
import { liftIgnoreKeysToRows } from '@shared/mock.match-upgrade'
import { condition, headerCondition, makeMatch } from './fixtures'

// 名单形态（并表前的库内形状）：顶层字段已从模型删除，用例按未知形状挂上去

function legacyMatch(input: {
  queryKeys?: unknown
  headerKeys?: unknown
  conditions?: ReturnType<typeof condition>[]
  headerConditions?: ReturnType<typeof headerCondition>[]
} = {}): MockMatchRule {
  const match = makeMatch({
    conditions: input.conditions ?? [],
    headerConditions: input.headerConditions ?? [],
  }) as unknown as Record<string, any>
  if (input.queryKeys !== undefined) match.query.ignoreKeys = input.queryKeys
  if (input.headerKeys !== undefined) match.headers.ignoreKeys = input.headerKeys
  return match as MockMatchRule
}

function ignoredKeys(match: MockMatchRule): string[] {
  return ignoredKeysOf(match.query.conditions)
}

describe('liftIgnoreKeysToRows', () => {
  it('名单键搬成忽略行插在列表顶部，取值行原样留下', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({
      queryKeys: ['ts', 'sign'],
      conditions: [condition('role', 'admin')],
    }))
    assert.deepEqual(ignoredKeys(lifted.match), ['ts', 'sign'])
    assert.deepEqual(lifted.match.query.conditions.slice(2).map(it => [it.key, it.op, it.value]),
      [['role', 'equals', 'admin']])
    assert.equal(lifted.liftedKeys, 2)
    assert.equal(lifted.droppedHeaderKeys, 0)
  })

  it('同键的忽略行与取值行并存，两行都不删', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({
      queryKeys: ['role'],
      conditions: [condition('role', 'admin')],
    }))
    assert.equal(lifted.match.query.conditions.length, 2)
    assert.deepEqual(ignoredKeys(lifted.match), ['role'])
  })

  it('重复执行零搬运：幂等', () => {
    const once = liftIgnoreKeysToRows(legacyMatch({ queryKeys: ['ts', 'ts', 'nonce'] }))
    const twice = liftIgnoreKeysToRows(once.match)
    assert.equal(once.liftedKeys, 2)
    assert.equal(twice.liftedKeys, 0)
    assert.deepEqual(twice.match.query.conditions, once.match.query.conditions)
  })

  it('同键已有忽略行则不重复插', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({
      queryKeys: ['ts'],
      conditions: [condition('ts', '', 'ignore')],
    }))
    assert.equal(lifted.liftedKeys, 0)
    assert.equal(lifted.match.query.conditions.length, 1)
  })

  it('Header 名单丢弃并计数，条件行保留', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({
      headerKeys: ['accept-encoding'],
      headerConditions: [headerCondition('x-client', 'mobile')],
    }))
    assert.equal(lifted.droppedHeaderKeys, 1)
    assert.deepEqual(lifted.match.headers.conditions.map(it => it.name), ['x-client'])
    assert.equal((lifted.match.headers as unknown as Record<string, any>).ignoreKeys, undefined)
  })

  it('名单不是数组、含空串与非字符串项都不阻塞', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({ queryKeys: 'ts' }))
    assert.equal(lifted.liftedKeys, 0)
    const dirty = liftIgnoreKeysToRows(legacyMatch({ queryKeys: ['', ' ts ', null, 42, 'ts'] }))
    assert.deepEqual(ignoredKeys(dirty.match), ['ts', '42'])
  })

  it('v2 形状进来也照样剥掉顶层名单，不留死数据', () => {
    const lifted = liftIgnoreKeysToRows(legacyMatch({ queryKeys: [], headerKeys: ['x-a'] }))
    assert.equal(lifted.liftedKeys, 0)
    assert.equal(lifted.droppedHeaderKeys, 1)
    assert.equal((lifted.match.query as unknown as Record<string, any>).ignoreKeys, undefined)
    assert.equal(lifted.match.query.mode, 'ignore')
  })

  it('档位与开关字段带过去：allowExtra 与 multiValue 不被搬运改掉', () => {
    const strict = makeMatch({ conditions: [condition('role', 'admin')], allowExtra: false, multiValue: 'all' })
    const lifted = liftIgnoreKeysToRows({ ...strict, query: { ...strict.query, ignoreKeys: ['ts'] } } as MockMatchRule)
    assert.equal(lifted.match.query.allowExtra, false)
    assert.equal(lifted.match.query.multiValue, 'all')
    assert.equal(lifted.match.query.mode, 'match')
  })
})

describe('ignoredKeysOf · 忽略集的唯一派生', () => {
  it('只取忽略档的键，顺序按行、重复与空键去掉', () => {
    const match = makeMatch({ conditions: [condition('role', 'admin')], ignoreKeys: ['ts', 'ts', '  '] })
    match.query.conditions.push(condition('ts', '', 'ignore'))
    assert.deepEqual(ignoredKeysOf(match.query.conditions), ['ts'])
  })

  it('取值行、存在性行都不算忽略', () => {
    const match = makeMatch({
      conditions: [condition('a', '1'), condition('b', '', 'exists'), condition('c', '', 'notExists')],
    })
    assert.deepEqual(ignoredKeysOf(match.query.conditions), [])
  })

  it('条件表缺省与脏行不抛错', () => {
    assert.deepEqual(ignoredKeysOf(undefined), [])
    assert.deepEqual(ignoredKeysOf([null, { key: 'ts', op: 'ignore' } as never]), ['ts'])
  })

  it('就地增删忽略行后立即反映，不按数组身份缓存', () => {
    const match = makeMatch({ conditions: [condition('role', 'admin')] })
    assert.deepEqual(ignoredKeysOf(match.query.conditions), [])
    match.query.conditions.unshift(condition('ts', '', 'ignore'))
    assert.deepEqual(ignoredKeysOf(match.query.conditions), ['ts'])
    match.query.conditions.splice(0, 1)
    assert.deepEqual(ignoredKeysOf(match.query.conditions), [])
  })
})
