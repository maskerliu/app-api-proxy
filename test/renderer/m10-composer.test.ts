import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mount } from '@vue/test-utils'
import vant from 'vant'
import { nextTick, reactive } from 'vue'
import i18n from '../../src/lang/index'
import type { ProxyMock } from '../../src/shared/proxy.models'
import ComposerPanel from '../../src/renderer/pages/proxy/ComposerPanel.vue'

const t = i18n.global.t

// jsdom 里跑不了 Ace，只保留 data/lang 透传用于断言
const AceEditorStub = {
  name: 'VueAceEditor',
  props: ['data', 'lang'],
  template: '<div class="stub-ace" :data-lang="lang" :data-body="data" />',
}

function makePrefill(): ProxyMock.ProxyRequestRecord {
  return reactive({
    id: 7,
    type: 5010,
    uid: 'u1',
    url: 'https://api.test/items?page=2',
    method: 'post',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-mock-host': 'https://evil.test',
      'x-appmock-origin': 'proxy',
    },
    requestData: { id: 7 },
    data: '{"id":7}',
    isMock: true,
    timestamp: 1,
  } as any)
}

async function mountPanel(props: Record<string, unknown> = {}) {
  const wrapper = mount(ComposerPanel, {
    props: { show: true, uid: 'u1', prefill: null, ...props },
    global: {
      plugins: [i18n, vant],
      stubs: { VueAceEditor: AceEditorStub },
      // v-tip 是应用启动时注册的全局指令，单测里给个空实现，避免未解析警告
      directives: { tip: {} },
    },
  })
  await nextTick()
  await nextTick()
  return wrapper
}

describe('Composer 面板', () => {
  it('空白新建默认 GET、直连上游，三个页签齐全', async () => {
    const wrapper = await mountPanel()
    assert.ok(wrapper.find('.composer-popup').exists())
    // 方法改成下拉后取值不再落在 input 上，读触发条的选中文案
    assert.equal(wrapper.find('.composer-method-select .van-dropdown-menu__title').text(), 'GET')
    assert.equal((wrapper.find('.composer-target input').element as HTMLInputElement).value, '')
    assert.deepEqual(wrapper.findAll('.van-tab').map(tab => tab.text()),
      [t('composer.tabParams'), t('composer.tabHeaders'), t('composer.tabBody')])
    assert.equal(wrapper.find('.mode-hint').text(), t('composer.modeUpstreamHint'))
    wrapper.unmount()
  })

  it('记录预填带出方法、URL、可编辑 Header 与 JSON Body，并跳过内部头', async () => {
    const wrapper = await mountPanel({ prefill: makePrefill() })
    assert.equal(wrapper.find('.composer-method-select .van-dropdown-menu__title').text(), 'POST')
    assert.equal((wrapper.find('.composer-target input').element as HTMLInputElement).value,
      'https://api.test/items?page=2')
    assert.equal(wrapper.find('.mode-hint').text(), t('composer.modeProxyHint'))

    // 参数页从 URL 查询串铺开
    const paramInputs = wrapper.findAll('.kv-row input')
    assert.equal((paramInputs[0].element as HTMLInputElement).value, 'page')
    assert.equal((paramInputs[1].element as HTMLInputElement).value, '2')

    await wrapper.findAll('.van-tab')[1].trigger('click')
    await nextTick()
    await nextTick()
    const headerPane = wrapper.findAll('.van-tab__panel')[1]
    const headerKeys = headerPane.findAll('.kv-key input').map(input => (input.element as HTMLInputElement).value)
    assert.deepEqual(headerKeys, ['content-type', 'accept'])
    const headerValues = headerPane.findAll('.kv-value input').map(input => (input.element as HTMLInputElement).value)
    assert.deepEqual(headerValues, ['application/json', 'application/json'])
    // 预填内容仍可编辑
    await headerPane.findAll('.kv-value input')[1].setValue('text/plain')
    assert.equal((headerPane.findAll('.kv-value input')[1].element as HTMLInputElement).value, 'text/plain')

    await wrapper.findAll('.van-tab')[2].trigger('click')
    await nextTick()
    await nextTick()
    const ace = wrapper.find('.stub-ace')
    assert.ok(ace.exists())
    assert.equal(ace.attributes('data-lang'), 'json')
    wrapper.unmount()
  })

  it('form-urlencoded 预填铺成字段行而不进编辑器', async () => {
    const prefill = makePrefill()
    prefill.headers = { 'content-type': 'application/x-www-form-urlencoded' }
    prefill.data = 'a=1'
    prefill.requestData = { a: '1', b: '2' }
    const wrapper = await mountPanel({ prefill })
    await wrapper.findAll('.van-tab')[2].trigger('click')
    await nextTick()
    await nextTick()
    assert.ok(!wrapper.find('.stub-ace').exists())
    const panels = wrapper.findAll('.van-tab__panel')
    const rows = panels[panels.length - 1].findAll('.kv-row')
    assert.equal(rows.length, 2)
    assert.equal((rows[0].find('.kv-key input').element as HTMLInputElement).value, 'a')
    wrapper.unmount()
  })

  it('记录只有 path 时用目标 host 补成绝对地址', async () => {
    const prefill = makePrefill()
    prefill.url = '/items?page=2'
    // 真实目标在 x-mock-host；Host 头是代理自身地址，不能被拼进 URL
    prefill.headers = { 'x-mock-host': 'api.test:8080', host: '127.0.0.1:9000', accept: 'application/json' }
    const wrapper = await mountPanel({ prefill })
    assert.equal((wrapper.find('.composer-target input').element as HTMLInputElement).value,
      'http://api.test:8080/items?page=2')
    // 查询串照常铺进 Param 页；内部头与 Host 都不出现在可编辑头里
    const paramInputs = wrapper.findAll('.kv-row input')
    assert.equal((paramInputs[0].element as HTMLInputElement).value, 'page')
    assert.equal((paramInputs[1].element as HTMLInputElement).value, '2')
    wrapper.unmount()
  })
})
