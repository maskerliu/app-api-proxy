import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MockBodyMatch, MockMatchRule } from '@shared/mock.models'
import { MOCK_MAX_BODY_MATCH_BYTES } from '@shared/mock.models'
import { normalizeBodyMatch } from '@shared/mock.validation'
import {
  checkRecord, compileRecord, diagnoseMiss, explainMatch, matchRecords, normalizeRequest,
} from '@main/service/mock.matcher'
import type { CompiledMatchRecord, NormalizedRequest } from '@main/service/mock.matcher'
import { makeMatch, makeRecord } from './fixtures'

function withBody(body: Partial<MockBodyMatch>): MockMatchRule {
  const match = makeMatch()
  match.body = normalizeBodyMatch({ enabled: true, multiValue: 'any', ...body } as never)
  return match
}

function compiledOf(match: MockMatchRule): CompiledMatchRecord {
  return compileRecord(makeRecord({ match }))
}

function request(body?: Buffer | string, headers?: Record<string, string | string[]>): NormalizedRequest {
  return normalizeRequest({ method: 'GET', url: 'http://api.test/v1/users', body, headers })
}

function textBody(value: string, op: 'equals' | 'contains' | 'regex', ignoreCase = false): MockMatchRule {
  return withBody({ mode: 'text', conditions: [{ op, value, ignoreCase }] })
}

describe('Body 第六维：开关与空条件', () => {
  it('关闭时不评估，命中与升级前一致', () => {
    const check = checkRecord(compiledOf(makeMatch()), request('anything'))
    assert.equal(check.passed, true)
    assert.equal(check.body, true)
    assert.equal(check.bodyEvaluated, false)
  })

  it('开启但条件为空同样不评估', () => {
    const match = withBody({ mode: 'text', conditions: [] })
    const check = checkRecord(compiledOf(match), request('anything'))
    assert.equal(check.passed, true)
    assert.equal(check.bodyEvaluated, false)
  })
})

describe('Body 文本方式', () => {
  it('equals / contains / 搜索式 regex 与大小写开关', () => {
    assert.equal(checkRecord(compiledOf(textBody('hello world', 'equals')), request('hello world')).passed, true)
    assert.equal(checkRecord(compiledOf(textBody('hello world', 'equals')), request('hello')).passed, false)
    assert.equal(checkRecord(compiledOf(textBody('world', 'contains')), request('hello world')).passed, true)
    // 搜索式：不加锚点，pattern 命中子串即可
    assert.equal(checkRecord(compiledOf(textBody('ell', 'regex')), request('hello')).passed, true)
    assert.equal(checkRecord(compiledOf(textBody('ELL', 'regex')), request('hello')).passed, false)
    assert.equal(checkRecord(compiledOf(textBody('ELL', 'regex', true)), request('hello')).passed, true)
  })

  it('不 trim、不美化：换行与首尾空格都按原文比较', () => {
    assert.equal(checkRecord(compiledOf(textBody('a\nb', 'equals')), request('a\nb')).passed, true)
    assert.equal(checkRecord(compiledOf(textBody('  x', 'equals')), request('x')).passed, false)
  })

  it('equals 空串可以命中空正文', () => {
    assert.equal(checkRecord(compiledOf(textBody('', 'equals')), request('')).passed, true)
  })
})

describe('Body JSON 方式', () => {
  const body = '{"user":{"name":"Ada","age":36,"active":true,"meta":null,"tags":["a","b"]}}'

  it('多层路径与数组下标', () => {
    const match = withBody({
      mode: 'json',
      conditions: [
        { path: 'user.name', op: 'equals', value: 'Ada' },
        { path: 'user.tags[1]', op: 'equals', value: 'b' },
      ],
    } as never)
    assert.equal(checkRecord(compiledOf(match), request(body)).passed, true)
  })

  it('标量按原文/字面量比较，容器只支持存在性', () => {
    const number = withBody({ mode: 'json', conditions: [{ path: 'user.age', op: 'equals', value: '36' }] } as never)
    const bool = withBody({ mode: 'json', conditions: [{ path: 'user.active', op: 'equals', value: 'true' }] } as never)
    const nil = withBody({ mode: 'json', conditions: [{ path: 'user.meta', op: 'equals', value: 'null' }] } as never)
    const container = withBody({ mode: 'json', conditions: [{ path: 'user', op: 'equals', value: 'x' }] } as never)
    assert.equal(checkRecord(compiledOf(number), request(body)).passed, true)
    assert.equal(checkRecord(compiledOf(bool), request(body)).passed, true)
    assert.equal(checkRecord(compiledOf(nil), request(body)).passed, true)
    assert.equal(checkRecord(compiledOf(container), request(body)).passed, false)
  })

  it('exists / notExists 与缺失路径', () => {
    const exists = withBody({ mode: 'json', conditions: [{ path: 'user.name', op: 'exists', value: '' }] } as never)
    const missing = withBody({ mode: 'json', conditions: [{ path: 'user.nick', op: 'notExists', value: '' }] } as never)
    const missingEquals = withBody({ mode: 'json', conditions: [{ path: 'user.nick', op: 'equals', value: '' }] } as never)
    assert.equal(checkRecord(compiledOf(exists), request(body)).passed, true)
    assert.equal(checkRecord(compiledOf(missing), request(body)).passed, true)
    assert.equal(checkRecord(compiledOf(missingEquals), request(body)).passed, false)
  })

  it('非法 JSON 记 parseFailed，只让 Body 维度失败', () => {
    const match = withBody({ mode: 'json', conditions: [{ path: 'a', op: 'exists', value: '' }] } as never)
    const check = checkRecord(compiledOf(match), request('{bad'))
    assert.equal(check.query, true)
    assert.equal(check.body, false)
    assert.equal(check.bodyEvaluated, true)
    const explain = explainMatch(compiledOf(match), request('{bad'), 'record-id', 0)
    const dimension = explain.dimensions.find(it => it.dimension === 'body')
    assert.equal(dimension?.reason, 'parseFailed')
  })
})

describe('Body 表单方式', () => {
  const form = 'a=1&a=2&b=hello+world&empty=&flag'

  function formMatch(key: string, op: 'equals' | 'exists' | 'notExists' | 'regex', value: string,
    multiValue: 'any' | 'all' = 'any'): MockMatchRule {
    return withBody({ mode: 'form', multiValue, conditions: [{ key, op, value }] } as never)
  }

  it('重复键 any / all', () => {
    assert.equal(checkRecord(compiledOf(formMatch('a', 'equals', '2', 'any')), request(form)).passed, true)
    assert.equal(checkRecord(compiledOf(formMatch('a', 'equals', '2', 'all')), request(form)).passed, false)
  })

  it('`+` 与 `%20` 等价，额外字段不拦', () => {
    assert.equal(checkRecord(compiledOf(formMatch('b', 'equals', 'hello world')), request(form)).passed, true)
    assert.equal(checkRecord(compiledOf(formMatch('b', 'equals', 'hello world')), request('b=hello%20world')).passed, true)
  })

  it('`key` 与 `key=` 可区分', () => {
    assert.equal(checkRecord(compiledOf(formMatch('empty', 'equals', '')), request(form)).passed, true)
    assert.equal(checkRecord(compiledOf(formMatch('flag', 'equals', '')), request(form)).passed, false)
    assert.equal(checkRecord(compiledOf(formMatch('flag', 'exists', '')), request(form)).passed, true)
    assert.equal(checkRecord(compiledOf(formMatch('absent', 'notExists', '')), request(form)).passed, true)
  })
})

describe('Body 解码边界', () => {
  it('解压后超过 1MB 记 tooLarge，不抛异常', () => {
    const match = textBody('a', 'contains')
    const oversize = Buffer.alloc(MOCK_MAX_BODY_MATCH_BYTES + 1, 0x61)
    const check = checkRecord(compiledOf(match), request(oversize))
    assert.equal(check.body, false)
    assert.equal(check.bodyEvaluated, true)
    assert.equal(check.query, true)
    const explain = explainMatch(compiledOf(match), request(oversize), 'record-id', 0)
    assert.equal(explain.dimensions.find(it => it.dimension === 'body')?.reason, 'tooLarge')
  })

  it('非法 UTF-8 记 unreadable', () => {
    const match = textBody('a', 'contains')
    const bad = Buffer.from([0xc3, 0x28, 0xff])
    const check = checkRecord(compiledOf(match), request(bad))
    assert.equal(check.body, false)
    const explain = explainMatch(compiledOf(match), request(bad), 'record-id', 0)
    assert.equal(explain.dimensions.find(it => it.dimension === 'body')?.reason, 'unreadable')
  })
})

describe('Body 解释与诊断', () => {
  it('解释展开 Body 条件行，文本不回显正文、敏感路径脱敏', () => {
    const text = explainMatch(compiledOf(textBody('hello', 'contains')), request('hello world'), 'record-id', 0)
    const textRow = text.conditions.find(it => it.dimension === 'body')
    assert.equal(textRow?.passed, true)
    assert.equal(textRow?.actual, undefined)

    const json = withBody({
      mode: 'json', conditions: [{ path: 'user.token', op: 'equals', value: 'secret' }],
    } as never)
    const jsonExplain = explainMatch(compiledOf(json), request('{"user":{"token":"secret"}}'), 'record-id', 0)
    const jsonRow = jsonExplain.conditions.find(it => it.dimension === 'body')
    assert.equal(jsonRow?.actual, '***')
  })

  it('超限诊断带 bodyOversize，条件不匹配带 edit-record', () => {
    const oversize = diagnoseMiss([compiledOf(textBody('a', 'contains'))],
      request(Buffer.alloc(MOCK_MAX_BODY_MATCH_BYTES + 1, 0x61)))
    assert.equal(oversize?.failures[0]?.detail, 'bodyOversize')
    assert.equal(oversize?.failures[0]?.suggestion, 'edit-record')

    const mismatch = diagnoseMiss([compiledOf(textBody('nope', 'equals'))], request('hello'))
    assert.equal(mismatch?.failures[0]?.dimension, 'body')
    assert.equal(mismatch?.failures[0]?.detail, 'conditionMismatch')
  })
})

describe('Body 参与排序', () => {
  it('有效 Body 条件计入条件数，关闭或空条件不计', () => {
    const plain = makeRecord({ id: 'rec_plain', match: makeMatch({ path: '/v1/users' }) })
    const withBodyRecord = makeRecord({
      id: 'rec_body',
      match: (() => {
        const match = makeMatch({ path: '/v1/users' })
        match.body = normalizeBodyMatch({
          enabled: true, mode: 'text', multiValue: 'any',
          conditions: [{ op: 'equals', value: 'x' }],
        } as never)
        return match
      })(),
    })
    const result = matchRecords([plain, withBodyRecord], request('x'))
    assert.equal(result.recordId, 'rec_body')
    assert.equal(result.ordering, 'condition-count')

    const closed = makeRecord({
      id: 'rec_closed',
      match: (() => {
        const match = makeMatch({ path: '/v1/users' })
        match.body = normalizeBodyMatch({
          enabled: false, mode: 'text', multiValue: 'any',
          conditions: [{ op: 'equals', value: 'x' }],
        } as never)
        return match
      })(),
    })
    // 关闭的 Body 条件不计数，排序退回更新时间/记录 ID 一级
    const tied = matchRecords([withBodyRecord, closed], request('x'))
    assert.equal(tied.recordId, 'rec_body')
  })
})
