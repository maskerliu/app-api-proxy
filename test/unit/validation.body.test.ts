import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MockBodyMatch, MockMatchRule } from '@shared/mock.models'
import {
  MOCK_MAX_BODY_PATH_LENGTH, bodyConditionCountOf, createDefaultBodyMatch, hasBodyConditions,
} from '@shared/mock.models'
import { normalizeBodyMatch, normalizeMatchRule, validateMatchRule } from '@shared/mock.validation'
import { makeMatch } from './fixtures'

function withBody(body: Partial<MockBodyMatch> & Record<string, unknown>): MockMatchRule {
  const match = makeMatch()
  match.body = body as MockBodyMatch
  return match
}

function codes(match: MockMatchRule): string[] {
  return validateMatchRule(match).map(it => it.code)
}

function textCondition(value: string, op: 'equals' | 'contains' | 'regex', ignoreCase = false) {
  return { op, value, ignoreCase }
}

describe('Body 归一化', () => {
  it('缺失与旧 ignore 形态都归为关闭的文本方式', () => {
    assert.deepEqual(normalizeBodyMatch(undefined), createDefaultBodyMatch())
    assert.deepEqual(normalizeBodyMatch({ mode: 'ignore' } as never), createDefaultBodyMatch())
    assert.equal(normalizeBodyMatch(undefined).enabled, false)
    assert.equal(normalizeBodyMatch(undefined).mode, 'text')
  })

  it('关闭状态保留条件行，非法运算符回落到 equals', () => {
    const body = normalizeBodyMatch({
      enabled: false,
      mode: 'json',
      conditions: [{ path: 'user.name', op: 'weird', value: 'Ada' }],
      multiValue: 'all',
    } as never)
    assert.equal(body.enabled, false)
    assert.equal(body.conditions.length, 1)
    assert.equal((body.conditions[0] as { op: string }).op, 'equals')
    assert.equal(body.multiValue, 'all')
  })

  it('无值运算符清空残留值', () => {
    const body = normalizeBodyMatch({
      enabled: true, mode: 'form', multiValue: 'any',
      conditions: [{ key: 'flag', op: 'exists', value: 'stale' }],
    } as never)
    assert.equal((body.conditions[0] as { value: string }).value, '')
  })
})

describe('Body 条件计数', () => {
  it('关闭与空条件都记 0', () => {
    assert.equal(bodyConditionCountOf(createDefaultBodyMatch()), 0)
    const enabledButEmpty = { ...createDefaultBodyMatch(), enabled: true }
    assert.equal(bodyConditionCountOf(enabledButEmpty), 0)
    assert.equal(hasBodyConditions({ body: enabledButEmpty }), false)
  })

  it('空 path / 空 key / 空 contains 不算有效条件', () => {
    const json = normalizeBodyMatch({
      enabled: true, mode: 'json', multiValue: 'any',
      conditions: [{ path: '', op: 'equals', value: 'x' }],
    } as never)
    assert.equal(bodyConditionCountOf(json), 0)

    const form = normalizeBodyMatch({
      enabled: true, mode: 'form', multiValue: 'any',
      conditions: [{ key: '  ', op: 'equals', value: 'x' }],
    } as never)
    assert.equal(bodyConditionCountOf(form), 0)

    const text = normalizeBodyMatch({
      enabled: true, mode: 'text', multiValue: 'any',
      conditions: [textCondition('', 'contains')],
    } as never)
    assert.equal(bodyConditionCountOf(text), 0)
    // equals 允许空串，是有效条件
    const emptyEquals = normalizeBodyMatch({
      enabled: true, mode: 'text', multiValue: 'any',
      conditions: [textCondition('', 'equals')],
    } as never)
    assert.equal(bodyConditionCountOf(emptyEquals), 1)
  })
})

describe('Body 校验', () => {
  it('方式非法', () => {
    assert.ok(codes(withBody({ mode: 'match' })).includes('bodyModeInvalid'))
  })

  it('文本运算符合法集与空值规则', () => {
    assert.equal(codes(withBody({
      enabled: true, mode: 'text', multiValue: 'any',
      conditions: [textCondition('', 'equals')],
    })).length, 0)
    assert.ok(codes(withBody({
      enabled: true, mode: 'text', multiValue: 'any',
      conditions: [textCondition('', 'contains')],
    })).includes('queryValueMissing'))
    assert.ok(codes(withBody({
      enabled: true, mode: 'text', multiValue: 'any',
      conditions: [textCondition('a'.repeat(2049), 'contains')],
    })).includes('queryValueMissing'))
  })

  it('JSON 路径：空、过长、层级过深、文法错误', () => {
    const base = { enabled: true, mode: 'json', multiValue: 'any' }
    assert.ok(codes(withBody({
      ...base, conditions: [{ path: '', op: 'exists', value: '' }],
    })).includes('queryValueMissing'))
    assert.ok(codes(withBody({
      ...base, conditions: [{ path: 'a'.repeat(MOCK_MAX_BODY_PATH_LENGTH + 1), op: 'exists', value: '' }],
    })).includes('bodyPathTooLong'))
    assert.ok(codes(withBody({
      ...base, conditions: [{ path: Array.from({ length: 17 }, () => 'a').join('.'), op: 'exists', value: '' }],
    })).includes('bodyPathTooLong'))
    assert.ok(codes(withBody({
      ...base, conditions: [{ path: 'a[b]', op: 'exists', value: '' }],
    })).includes('bodyPathInvalid'))
    assert.equal(codes(withBody({
      ...base, conditions: [{ path: 'items[0].user-name', op: 'equals', value: '' }],
    })).length, 0)
  })

  it('表单空 key 与非法的多值语义', () => {
    assert.ok(codes(withBody({
      enabled: true, mode: 'form', multiValue: 'any',
      conditions: [{ key: '', op: 'equals', value: 'x' }],
    })).includes('queryValueMissing'))
    assert.ok(codes(withBody({
      enabled: true, mode: 'form', multiValue: 'weird',
      conditions: [{ key: 'a', op: 'equals', value: 'x' }],
    })).includes('queryOperatorInvalid'))
  })

  it('Body 正则：空、超长、非法与高风险', () => {
    const base = { enabled: true, mode: 'text', multiValue: 'any' }
    assert.ok(codes(withBody({ ...base, conditions: [textCondition('', 'regex')] }))
      .includes('queryValueMissing'))
    assert.ok(codes(withBody({ ...base, conditions: [textCondition('a'.repeat(201), 'regex')] }))
      .includes('bodyRegexTooLong'))
    assert.ok(codes(withBody({ ...base, conditions: [textCondition('(', 'regex')] }))
      .includes('bodyRegexInvalid'))
    assert.ok(codes(withBody({ ...base, conditions: [textCondition('(a+)+b', 'regex')] }))
      .includes('bodyRegexUnsafe'))
  })
})

describe('Body 归一化后装载指纹槽位', () => {
  it('关闭状态保持旧指纹口径', () => {
    const normalized = normalizeMatchRule(makeMatch())
    assert.equal(hasBodyConditions(normalized), false)
    assert.equal(bodyConditionCountOf(normalized.body), 0)
  })
})
