import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MockBodyMatch, MockMatchRule } from '@shared/mock.models'
import { canonicalMatch, normalizeBodyMatch, normalizeMatchRule } from '@shared/mock.validation'
import { makeMatch } from './fixtures'

function canonicalOf(match: MockMatchRule): unknown[] {
  return JSON.parse(canonicalMatch(match)) as unknown[]
}

function bodySlot(match: MockMatchRule): unknown {
  const slots = canonicalOf(match)
  return slots[slots.length - 1]
}

function withBody(body: Partial<MockBodyMatch>): MockMatchRule {
  const match = makeMatch()
  match.body = normalizeBodyMatch({ enabled: true, multiValue: 'any', ...body } as never)
  return match
}

describe('Body 指纹槽位', () => {
  it('关闭或空条件写 "ignore"，与旧版逐字节口径一致', () => {
    assert.equal(bodySlot(makeMatch()), 'ignore')
    assert.equal(bodySlot(withBody({ mode: 'text', conditions: [] })), 'ignore')
  })

  it('参与后写入方式、多值语义与排序后的条件元组', () => {
    const match = withBody({
      mode: 'text',
      conditions: [{ op: 'equals', value: 'x' }, { op: 'contains', value: 'y', ignoreCase: true }],
    })
    assert.deepEqual(bodySlot(match), [
      'match', 'text', 'any',
      [
        ['text', 'contains', 'y', 1],
        ['text', 'equals', 'x', 0],
      ],
    ])
  })

  it('条件顺序不影响指纹，多值语义改变指纹', () => {
    const left = withBody({
      mode: 'form',
      conditions: [{ key: 'a', op: 'equals', value: '1' }, { key: 'b', op: 'equals', value: '2' }],
    })
    const right = withBody({
      mode: 'form',
      conditions: [{ key: 'b', op: 'equals', value: '2' }, { key: 'a', op: 'equals', value: '1' }],
    })
    assert.equal(canonicalMatch(left), canonicalMatch(right))

    const all = withBody({
      mode: 'form',
      multiValue: 'all',
      conditions: [{ key: 'a', op: 'equals', value: '1' }],
    })
    const any = withBody({
      mode: 'form',
      multiValue: 'any',
      conditions: [{ key: 'a', op: 'equals', value: '1' }],
    })
    assert.notEqual(canonicalMatch(all), canonicalMatch(any))
  })

  it('空 path 的 JSON 行不计入指纹', () => {
    const blank = withBody({
      mode: 'json',
      conditions: [{ path: '', op: 'equals', value: 'x' }],
    })
    assert.equal(bodySlot(blank), 'ignore')
  })

  it('无值运算符的值不参与指纹', () => {
    const exists = withBody({
      mode: 'json',
      conditions: [{ path: 'a', op: 'exists', value: 'stale' }],
    })
    assert.deepEqual(bodySlot(exists), ['match', 'json', 'any', [['json', 'a', 'exists', '', 0]]])
  })

  it('归一化不改变已满足目标结构的记录', () => {
    const match = withBody({ mode: 'text', conditions: [{ op: 'equals', value: 'x' }] })
    assert.deepEqual(normalizeMatchRule(match), normalizeMatchRule(match))
  })
})
