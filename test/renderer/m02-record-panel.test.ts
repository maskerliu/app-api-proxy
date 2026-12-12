import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { beforeEach, describe, it } from 'node:test'
import { mount } from '@vue/test-utils'
import vant from 'vant'
import { nextTick, reactive } from 'vue'
import i18n from '../../src/lang/index'

// 面板通过 @shared 拉 HTTP API，真实 barrel 会把 axios 一并带进来；
// 这里在 import 组件前把 @shared 重定向到可编程替身，组件与 recording.ts 共用同一份
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@shared') {
      return { url: new URL('./stubs/shared-record-api.ts', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { default: MockRecordPanel } = await import('../../src/renderer/pages/proxy/mock/MockRecordPanel.vue')
const { sharedApi } = await import('./stubs/shared-record-api')
const { listRecordHistory, pushRecordHistory, removeRecordHistory } =
  await import('../../src/renderer/pages/proxy/mock/recording')

const t = i18n.global.t

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// 面板里有 Promise.all 与去重请求两段异步，挂载/打开后连等几拍再断言
async function flush() {
  for (let i = 0; i < 3; i++) {
    await nextTick()
    await sleep(0)
  }
}

function requestRecord(overrides: Record<string, any> = {}) {
  return reactive({
    id: 1,
    type: 0,
    method: 'GET',
    url: 'http://api.example.com/a',
    statusCode: 200,
    responseHeaders: { 'content-type': 'application/json' },
    responseData: { ok: true },
    ...overrides,
  })
}

function rule(id: string, name: string, desc = '') {
  return { _id: id, _rev: '', name, desc } as any
}

function historyEntry(name: string) {
  return {
    ruleId: 'rule-1',
    recordId: `rec-${name}`,
    ruleName: '规则一',
    recordName: name,
    url: `http://api.example.com/${name}`,
    created: true,
    enabled: false,
    previous: null,
  }
}

function textOf(selector: string) {
  return document.querySelector(selector)?.textContent?.trim() ?? ''
}

function all(selector: string) {
  return Array.from(document.querySelectorAll(selector))
}

async function mountPanel(record: any = requestRecord()) {
  const wrapper = mount(MockRecordPanel, {
    props: { record },
    global: {
      plugins: [i18n, vant],
      directives: { tip: {} },
      stubs: {
        OverlayScrollbarsComponent: { template: '<div class="stub-scroll"><slot /></div>' },
      },
      provide: { openMockRuleMgr: () => {} },
    },
  })
  await nextTick()
  return wrapper
}

async function openPanel(wrapper: any) {
  await wrapper.find('.btn-icon-only').trigger('click')
  await flush()
}

beforeEach(() => {
  sharedApi.reset()
  for (const entry of listRecordHistory()) removeRecordHistory(entry.id)
  // 气泡层 teleport 到 body，jsdom 不触发 transitionend，离场节点会留在 DOM 里；
  // 这些浮层不参与下个用例的断言，逐个用例前清干净
  document.querySelectorAll('.van-toast, .van-notify, .van-dialog, .van-overlay, .van-popover, .record-panel')
    .forEach(node => node.remove())
})

describe('MockRecordPanel 打开前置条件', () => {
  it('没有选中请求记录时点开入口：面板不展开并提示先选记录', async () => {
    const wrapper = await mountPanel(null)
    await openPanel(wrapper)

    assert.equal(textOf('.van-toast__text'), t('mock.recordPanel.selectRecordFirst'))
    wrapper.unmount()
  })
})

describe('MockRecordPanel 规则列表与目标', () => {
  it('打开后加载规则列表，默认选中当前启用规则并展示请求行', async () => {
    sharedApi.activeRuleId = 'rule-2'
    sharedApi.rules = [rule('rule-1', '规则一'), rule('rule-2', '规则二'), rule('rule-3', '规则三')]

    const wrapper = await mountPanel()
    await openPanel(wrapper)

    assert.ok(document.querySelector('.record-panel') != null)
    assert.equal(textOf('.record-panel-url'), 'GET http://api.example.com/a')
    assert.equal(all('.record-rule-list .list-row').length, 3)

    const selected = document.querySelector('.record-rule-list .list-row.is-selected')
    assert.match(selected?.textContent ?? '', /规则二/)
    assert.equal(textOf('.record-panel-active'), t('mock.recordPanel.activeRule', { rule: '规则二' }))
    assert.equal(textOf('.record-target'), t('mock.recordPanel.target', { target: '规则二' }))

    const actions = all('.record-panel-actions .van-button')
    assert.equal(actions.length, 2)
    assert.ok(!actions[0].classList.contains('van-button--disabled'))
    assert.ok(!actions[1].classList.contains('van-button--disabled'))
    wrapper.unmount()
  })

  it('启用规则不在搜索结果里时单独拉详情补进列表头', async () => {
    sharedApi.activeRuleId = 'rule-hidden'
    sharedApi.rules = [rule('rule-1', '规则一')]
    sharedApi.detail = rule('rule-hidden', '隐藏规则')

    const wrapper = await mountPanel()
    await openPanel(wrapper)

    const rows = all('.record-rule-list .list-row')
    assert.equal(rows.length, 2)
    assert.match(rows[0].textContent ?? '', /隐藏规则/)
    assert.equal(textOf('.record-panel-active'), t('mock.recordPanel.activeRule', { rule: '隐藏规则' }))
    assert.ok(sharedApi.calls.some(it => it.name === 'getMockRuleDetail' && it.args[0] === 'rule-hidden'))
    wrapper.unmount()
  })

  it('规则列表为空时目标为未选择，两个录制按钮都禁用且不发保存', async () => {
    const wrapper = await mountPanel()
    await openPanel(wrapper)

    assert.equal(textOf('.record-rule-empty'), t('mock.recordPanel.noRules'))
    assert.equal(textOf('.record-target'),
      t('mock.recordPanel.target', { target: t('mock.recordPanel.noTarget') }))

    const actions = all('.record-panel-actions .van-button')
    assert.equal(actions.length, 2)
    for (const action of actions) {
      assert.ok(action.classList.contains('van-button--disabled'))
      await (action as HTMLElement).click()
    }
    await flush()
    assert.ok(!sharedApi.calls.some(it => it.name === 'saveMockRecord'))
    wrapper.unmount()
  })
})

describe('MockRecordPanel 新建规则与录制', () => {
  it('输入新名称后出现新建行，录制时先建规则再保存记录并关闭面板', async () => {
    sharedApi.rules = [rule('rule-1', '规则一')]

    const wrapper = await mountPanel()
    await openPanel(wrapper)

    const input = document.querySelector('.record-rule-search input') as HTMLInputElement
    assert.ok(input != null)
    input.value = '新规则'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    // 搜索有 250ms 防抖
    await sleep(320)
    await flush()

    assert.equal(textOf('.record-rule-create'),
      t('mock.recordPanel.createRule', { name: '新规则' }))
    ;(document.querySelector('.record-rule-create') as HTMLElement).click()
    await flush()
    assert.equal(textOf('.record-target'),
      t('mock.recordPanel.target', { target: t('mock.recordPanel.createRule', { name: '新规则' }) }))

    ;(all('.record-panel-actions .van-button')[0] as HTMLElement).click()
    await flush()

    assert.equal(sharedApi.savedRules.length, 1)
    assert.equal(sharedApi.savedRules[0].name, '新规则')
    assert.equal(sharedApi.savedRecords.length, 1)
    assert.equal(sharedApi.savedRecords[0].url, 'http://api.example.com/a')
    assert.equal(window.localStorage.getItem('mock.lastRuleId'), sharedApi.savedRules[0]._id)
    assert.ok(textOf('.van-notify').includes('新规则'))
    wrapper.unmount()
  })
})

describe('MockRecordPanel 录制历史', () => {
  it('只展示最近三条，撤销按钮仅出现在最新一条', async () => {
    sharedApi.activeRuleId = 'rule-1'
    sharedApi.rules = [rule('rule-1', '规则一')]
    for (const name of ['H1', 'H2', 'H3', 'H4']) pushRecordHistory(historyEntry(name))

    const wrapper = await mountPanel()
    await openPanel(wrapper)

    assert.equal(textOf('.record-history-head'), t('mock.recordPanel.historyTitle'))
    const rows = all('.record-history-row')
    assert.equal(rows.length, 3)
    // pushRecordHistory 从头部插入，最新一条排最前
    assert.match(rows[0].textContent ?? '', /H4/)
    assert.equal(document.querySelectorAll('.record-history-row .van-button').length, 1)
    assert.ok(rows[0].querySelector('.van-button') != null)
    wrapper.unmount()
  })
})
