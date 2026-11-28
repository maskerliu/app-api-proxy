import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { MOCK_SHARE_WEBDAV_LEVELS, shareRequestBudgetOf } from '@shared/mock.share'
import type { MockShareWebDavLevel, MockShareWriteCost } from '@shared/mock.share'

// 请求预算（PRD v1.3 Phase B / S-B6，技术设计 §10）。这一层只有两样东西：把档位换成单价，把单价换成请求数。
// 全部离线、零 fs、零网络——一次服务器都没起，本文件断言的是「这个算式给什么数」，
// 一句都没说各家端点实际会答什么（那是 §12 矩阵，仍逐格空白）。
//
// 这一格值得单独建文件的原因不是算式复杂，是它有两个消费方且都不许自己算：
// §10 那张表（人读的判据）与云共享弹窗那行「预计 N 个请求」（用户点「开始备份」之前唯一的线索）。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,' + [
          'export const app={getPath:()=>""}',
          'export const net={request:()=>{throw new Error("用例不许碰真传输层")}}',
        ].join(';'),
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { planShareWebDavWrite, shareWebDavRequestsPerFile } = await import('@main/service/mock.share.capability')

/**
 * 单价按字面写死，不从 `shareWebDavRequestsPerFile` 取：入参若由被测函数造，
 * 那一格报错时下面这些 727 / 31 会跟着变成另一个错数，读起来像是算式坏了。
 */
const ATOMIC: MockShareWriteCost = { perFile: 2, probe: 2, collection: 1, level: 'L1', probedAt: null }
const DIRECT: MockShareWriteCost = { perFile: 1, probe: 2, collection: 1, level: 'L3', probedAt: null }

describe('算式：§10 那张表的逐行落地', () => {
  it('首次全量 360 片 + 清单两次：L1 = 727，L3 = 365', () => {
    const files = { shards: 360, manifest: 2 }
    assert.equal(shareRequestBudgetOf(ATOMIC, files).requests, 727)
    assert.equal(shareRequestBudgetOf(DIRECT, files).requests, 365)
    // 表里那个「362 个文件」是乘数项，探针与 `MKCOL` 不在里面：界面那行「N 个文件」读的就是它
    assert.equal(shareRequestBudgetOf(ATOMIC, files).files, 362)
  })

  it('重跑仅 10 个场景变（≈12 片）：L1 = 31，L3 = 17', () => {
    const files = { shards: 12, manifest: 2 }
    assert.equal(shareRequestBudgetOf(ATOMIC, files).requests, 31)
    assert.equal(shareRequestBudgetOf(DIRECT, files).requests, 17)
  })

  it('对着空端点做首次全量少一次清单写：725 / 364，表是上界而不是这次的确切花费', () => {
    // 备份只在读得到上一版清单时才落 `index.json.bak`（留一枚指向不存在文件的保险丝没有意义），
    // 所以真·首次比 §10 那行少一个文件。这条不是算式的例外，是那张表少写的一格，已就地登记。
    const files = { shards: 360, manifest: 1 }
    assert.equal(shareRequestBudgetOf(ATOMIC, files).requests, 725)
    assert.equal(shareRequestBudgetOf(DIRECT, files).requests, 364)
  })

  it('一片分片都不写时不付 `MKCOL`：`scenes/` 之下没东西可建', () => {
    // 判据是「这次有没有写过分片」而不是「有没有跑过一次备份」——重跑全跳过那一格就落在这里，
    // 它也是 D-B4 那枚 +1 在 §10 重跑行占比最大的原因（那行的 +1 前提是有 12 片要写）
    const files = { shards: 0, manifest: 2 }
    assert.equal(shareRequestBudgetOf(ATOMIC, files).requests, 6)
    assert.equal(shareRequestBudgetOf(DIRECT, files).requests, 4)
    assert.equal(shareRequestBudgetOf(ATOMIC, files).files, 2)
  })

  it('探针与 `MKCOL` 各只动自己那一格，不参与乘积', () => {
    const files = { shards: 10, manifest: 2 }
    const baseline = shareRequestBudgetOf(ATOMIC, files).requests
    assert.equal(baseline, 27)
    assert.equal(shareRequestBudgetOf({ ...ATOMIC, probe: 1 }, files).requests, baseline - 1)
    assert.equal(shareRequestBudgetOf({ ...ATOMIC, collection: 2 }, files).requests, baseline + 1)
    // 文件数不受探针影响：界面那行「N 个文件」与「预计 N 个请求」是两个读数，不该互相污染
    assert.equal(shareRequestBudgetOf({ ...ATOMIC, probe: 9 }, files).files, 12)
  })

  it('档位与探测时刻原样带进读数：S-B7 那句措辞要按档分句，还得说这条读数多旧', () => {
    const cost: MockShareWriteCost = { ...ATOMIC, level: 'L2', probedAt: 1_700_000_000_000 }
    const budget = shareRequestBudgetOf(cost, { shards: 1, manifest: 1 })
    assert.equal(budget.level, 'L2')
    assert.equal(budget.probedAt, 1_700_000_000_000)
    assert.equal(budget.perFile, 2)
    // `null` 那一格不许被算式替换成一个时间：§9 写明「不许显示一个没有来源的时间」
    assert.equal(shareRequestBudgetOf({ ...cost, probedAt: null }, { shards: 1, manifest: 1 }).probedAt, null)
  })
})

describe('档位到单价：与写计划同一处判档（§5.3 / §10）', () => {
  it('原子档 2 个请求、L3 直写 1 个，逐档都有数', () => {
    assert.deepEqual(MOCK_SHARE_WEBDAV_LEVELS.map(shareWebDavRequestsPerFile), [2, 2, 1])
  })

  it('单价跟着 `planShareWebDavWrite` 的 `atomic` 走，而不是各判一次档位', () => {
    // 这条是结构判据：将来加一档若把写法判成原子而单价仍报 1，这里当场红；
    // 反过来只改算式不改写计划也一样红——两处各写一遍「L3 走直写」正是本文件要避免的那种漂
    for (const level of MOCK_SHARE_WEBDAV_LEVELS as readonly MockShareWebDavLevel[]) {
      assert.equal(shareWebDavRequestsPerFile(level), planShareWebDavWrite(level, 'index.json').atomic ? 2 : 1)
    }
  })
})
