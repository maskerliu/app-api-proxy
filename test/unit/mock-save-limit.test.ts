import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

// MockService 经 constants 引用 electron；单测用最小替身，仓库读写全部由假实现接管
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>"",getVersion:()=>"0.0.0-test"}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { MockService } = await import('@main/service/mock.service')
const { MOCK_RECORD_REJECT_LIMIT } = await import('@shared/mock.models')
const { MockError } = await import('@shared/mock.errors')
const { makeMatch, makeRecord } = await import('./fixtures')

function serviceWith(count: number) {
  const calls = { count: 0, save: 0, lastActive: 0 }
  let saved: any = null
  const service = new MockService() as any
  service.mockRepo = {
    countRecords: async () => { calls.count++; return count },
    save: async (rule: any) => { calls.save++; saved = { ...rule, _id: rule._id ?? 'rule-1' }; return saved },
    setLastActiveRuleId: async () => { calls.lastActive++ },
    saveRecord: async (record: any) => record,
  }
  service.pushService = { broadcastMockStatus: () => { } }
  return { service, calls, saved: () => saved }
}

function rule(isMock: boolean, id: string | null = 'rule-1') {
  return { _id: id, name: '场景', isMock, desc: '' } as any
}

describe('场景启用规模护栏', () => {
  it('超过 10000 条拒绝启用，且不落库、不改启用态', async () => {
    const { service, calls } = serviceWith(MOCK_RECORD_REJECT_LIMIT + 1)
    await assert.rejects(() => service.saveMockRule('uid-1', rule(true)), (err: any) =>
      err instanceof MockError && err.code === 'recordTooMany')
    assert.deepEqual([calls.save, calls.lastActive], [0, 0], '拒绝必须发生在写库与广播之前')
  })

  it('正好 10000 条可以启用，isMock 不落库', async () => {
    const { service, calls, saved } = serviceWith(MOCK_RECORD_REJECT_LIMIT)
    await service.saveMockRule('uid-1', rule(true))
    assert.deepEqual([calls.save, calls.lastActive], [1, 1])
    assert.equal(Object.prototype.hasOwnProperty.call(saved(), 'isMock'), false, 'isMock 只是入参开关，不写进规则文档')
  })

  it('停用场景不做规模检查，10 万条也能保存', async () => {
    const { service, calls } = serviceWith(100_000)
    await service.saveMockRule('uid-1', rule(false))
    assert.deepEqual([calls.count, calls.save], [0, 1])
  })

  it('单条保存不消费场景条数闸门', async () => {
    const { service, calls } = serviceWith(100_000)
    const record = makeRecord({ id: 'rec_1', url: 'http://api.test/v1/users', match: makeMatch() })
    await service.saveMockRecord(record as any)
    assert.equal(calls.count, 0, '单条保存只校验自身，不统计整场规模')
  })
})
