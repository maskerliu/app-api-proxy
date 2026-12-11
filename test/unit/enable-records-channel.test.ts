import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import express from 'express'

// 与 pack-cancel-channel.test.ts 同一套替身：路由链上的 electron 只用到 app.getPath，
// base.api 顶层 import vant 只为失败提示
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.TMPDIR||"/tmp"};export const BrowserWindow={getFocusedWindow:()=>undefined}',
        shortCircuit: true,
      }
    }
    if (specifier === 'vant') {
      return {
        url: 'data:text/javascript,export const showNotify=()=>{};export const showToast=()=>{}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { AppMockRouter } = await import('@main/router/appmock.router')
const { enableMockRecords } = await import('@shared/proxy.api')
const { updateBaseDomain } = await import('@shared/base.api')
const { MockError } = await import('@shared/mock.errors')

class FakeMockService {
  calls: string[][] = []
  result = { enabled: [] as string[], alreadyEnabled: 0, unavailable: 0 }
  error: Error = null

  async enableMockRecords(recordIds: string[]) {
    this.calls.push(recordIds)
    if (this.error != null) throw this.error
    return this.result
  }
}

const fake = new FakeMockService()
// 真路由 + 真客户端，只把 MockService 换成替身：钉的是「渲染层调用 → HTTP 通道 → 服务层方法」这条链
const router = new AppMockRouter()
;(router as any).mockService = fake

const app = express()
// 与 MainServer 一致：JSON 先按原始文本收下，BaseRouter 的 parseJsonBody 再自己解析
app.use(express.text({ type: 'application/json' }))
app.use(router.router)
const server = app.listen(0)
await new Promise<void>(resolve => server.once('listening', () => resolve()))
updateBaseDomain(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)

after(() => new Promise<void>(resolve => server.close(() => resolve())))

describe('批量启用通道', () => {
  it('id 列表原样过通道，三种去向的计数原样回给调用方', async () => {
    fake.calls = []
    fake.result = { enabled: ['rec_a', 'rec_c'], alreadyEnabled: 1, unavailable: 2 }
    const result = await enableMockRecords(['rec_a', 'rec_b', 'rec_c'])
    assert.deepEqual(fake.calls, [['rec_a', 'rec_b', 'rec_c']], '数组不能在这一层被拆开或改写')
    assert.deepEqual(result, fake.result)
  })

  it('5,000 条上限由仓库层判定，通道不截断也不预筛', async () => {
    const ids = Array.from({ length: 5001 }, (_, index) => `rec_${index}`)
    fake.calls = []
    fake.result = { enabled: [], alreadyEnabled: 0, unavailable: 0 }
    await enableMockRecords(ids)
    assert.equal(fake.calls[0].length, 5001, '是否超限由 enableRecords 判，通道只负责搬运')

    fake.calls = []
    fake.error = new MockError('recordTooMany', 'records=5001')
    await assert.rejects(() => enableMockRecords(ids), /records=5001|recordTooMany|记录|上限/)
    assert.equal(fake.calls.length, 1)
  })

  it('迁移闸门拒绝会回到调用方，不会被通道吞成成功', async () => {
    fake.error = new MockError('migrationFailed')
    await assert.rejects(() => enableMockRecords(['rec_a']), /migrationFailed|迁移/)
  })
})
