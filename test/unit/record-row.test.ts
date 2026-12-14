import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ProxyMock } from '@shared/proxy.models'
import {
  levelTagType, recordRowOf, warningTagType,
} from '@renderer/pages/proxy/mock/recordRow'
import { recordSnapshot, sameSnapshot } from '@renderer/pages/proxy/mock/record'
import { condition, makeMatch, makeRecord } from './fixtures'

function matched(input = {}, recordInput = {}) {
  const record = makeRecord(recordInput)
  record.match = makeMatch(input)
  return record
}

function variant(id: string, statusCode: number): ProxyMock.MockVariant {
  return { ...ProxyMock.defaultResponse(), id, name: `变体 ${id}`, statusCode, updatedAt: 0 }
}

describe('recordRowOf · 记录行视图模型', () => {
  it('录制自动名换成 path 作标题，完整 URL 交给 title 悬浮', () => {
    const row = recordRowOf(matched(
      { host: 'api.example.com', conditions: [condition('ts', '1')] },
      { url: '/v1/users?ts=1', name: 'GET /v1/users?ts=1' },
    ))

    assert.equal(row.title, '/v1/users')
    assert.equal(row.titleHint, '/v1/users?ts=1')
    assert.equal(row.summary.level, 'standard')
  })

  it('手工命名保留为标题，行上不重复展示路径', () => {
    const row = recordRowOf(matched(
      { host: 'api.example.com' },
      { url: '/v1/users', name: '用户列表' },
    ))

    assert.equal(row.title, '用户列表')
    assert.equal(row.titleHint, '/v1/users')
  })

  it('无匹配条件时标题回落到 url', () => {
    const named = recordRowOf(makeRecord({ url: '/v1/legacy', name: '旧记录' }))
    assert.equal(named.summary, null)
    assert.equal(named.title, '旧记录')
    assert.equal(named.titleHint, '/v1/legacy')

    const anonymous = recordRowOf(makeRecord({ url: '/v1/legacy', name: '' }))
    assert.equal(anonymous.title, '/v1/legacy')
    assert.equal(anonymous.titleHint, '/v1/legacy')
  })

  it('状态码取有效响应，指定了应答变体时优先于主响应', () => {
    const record = matched({}, { url: '/v1/users' })
    record.response.statusCode = 200
    assert.equal(recordRowOf(record).statusOk, true)

    record.variants = [variant('v1', 201), variant('v2', 500)]
    record.activeVariantId = 'v2'
    const row = recordRowOf(record)
    assert.equal(row.statusCode, 500)
    assert.equal(row.statusOk, false)
    assert.equal(row.variantCount, 2)
    assert.equal(row.servesVariant, true)
    assert.equal(row.servingVariantName, '变体 v2')
    assert.equal(row.servingLabelKey, 'mock.editor.servesVariantName')
  })

  it('应答变体指向不存在的变体时只说「有」，名称留空交给文案兜底', () => {
    const record = matched({}, { url: '/v1/users' })
    record.variants = [variant('v1', 201)]
    record.activeVariantId = 'gone'
    const row = recordRowOf(record)

    assert.equal(row.servesVariant, true)
    assert.equal(row.servingVariantName, '')
    assert.equal(row.servingLabelKey, 'mock.editor.servesVariant')
  })

  it('记录级启用位落到行模型：关闭与无 match 的旧记录都按停用展示', () => {
    assert.equal(recordRowOf(matched({}, { url: '/v1/users' })).matchEnabled, true)
    assert.equal(recordRowOf(matched({ enabled: false }, { url: '/v1/users' })).matchEnabled, false)
    const legacy = recordRowOf(makeRecord({ url: '/v1/legacy', name: '旧记录' }))
    assert.equal(legacy.summary, null)
    assert.equal(legacy.matchEnabled, false)
  })

  it('告警只展示首条，其余折算成 +N，忽略键只由摘要派生', () => {
    const record = matched({ ignoreKeys: ['ts', 'sign'] }, { url: '/v1/users' })
    record.matchWarnings = [
      { recordId: record.id, type: 'duplicate' },
      { recordId: record.id, type: 'shadowed' },
      { recordId: record.id, type: 'unreachable' },
    ]
    const row = recordRowOf(record)

    assert.equal(row.warning.type, 'duplicate')
    assert.equal(row.warningExtra, 2)
    // 行模型上不再复制一份忽略键：摘要里那格就是它，两个名字指同一件事迟早漂（搜索与摘要同址）
    assert.deepEqual(row.summary.ignoredKeys, ['ts', 'sign'])
    assert.equal(row.servesVariant, false)
    assert.equal(row.servingVariantName, '')
  })
})

describe('标签配色', () => {
  it('档位：严格红 / 标准蓝 / 宽松绿 / 自定义橙', () => {
    assert.equal(levelTagType('strict'), 'danger')
    assert.equal(levelTagType('standard'), 'primary')
    assert.equal(levelTagType('loose'), 'success')
    assert.equal(levelTagType('custom'), 'warning')
  })

  it('告警：重复红，遮挡与不可达橙，其余默认', () => {
    assert.equal(warningTagType('duplicate'), 'danger')
    assert.equal(warningTagType('shadowed'), 'warning')
    assert.equal(warningTagType('unreachable'), 'warning')
    assert.equal(warningTagType('other'), 'default')
  })
})

describe('recordSnapshot · 脏检查快照', () => {
  it('档位被标成 custom 但结构未变时，快照仍等于原快照', () => {
    const record = matched({ conditions: [condition('role', 'admin')] }, { url: '/v1/users' })
    const before = recordSnapshot(record)
    record.match.level = 'custom'
    assert.equal(sameSnapshot(recordSnapshot(record), before), true)
  })

  it('条件真的变了才会改变快照', () => {
    const record = matched({ conditions: [condition('role', 'admin')] }, { url: '/v1/users' })
    const before = recordSnapshot(record)
    record.match.query.conditions.push(condition('page', '1'))
    assert.equal(sameSnapshot(recordSnapshot(record), before), false)
  })

  it('只改响应正文也算变更：正文不进结构串，靠原文等值比较兜住', () => {
    const record = matched({ conditions: [] }, { url: '/v1/users' })
    const before = recordSnapshot(record)
    record.response.body = '{"ok":true}'
    assert.equal(sameSnapshot(recordSnapshot(record), before), false)
  })
})
