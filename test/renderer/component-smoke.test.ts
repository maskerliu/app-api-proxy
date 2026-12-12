import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mount } from '@vue/test-utils'
import vant from 'vant'
import Skeleton from '@renderer/pages/proxy/mock/MockRuleMgrSkeleton.vue'
import MatchLevelBar from '@renderer/pages/proxy/mock/MatchLevelBar.vue'
import i18n from '../../src/lang/index'

type TestWindow = Window & { isWeb?: boolean }

const ui = {
  plugins: [i18n, vant],
  directives: { tip: {} },
}

describe('渲染层组件测试环境', () => {
  it('能挂载 .vue 组件并把渲染结果落到 jsdom 文档里', () => {
    const wrapper = mount(Skeleton)
    assert.equal(wrapper.findAll('.skel-row').length, 8)
    wrapper.unmount()
  })

  it('组件读到的是 jsdom 的 window 分支', () => {
    const win = window as TestWindow
    try {
      win.isWeb = false
      const wrapper = mount(Skeleton)
      assert.match(wrapper.find('.skel-top').attributes('style') ?? '', /calc\(2px \+ var\(--app-sp-md\)\)/)
      wrapper.unmount()
    } finally {
      win.isWeb = true
    }
  })

  it('Vant 组件与 i18n 文案可直接挂载断言', () => {
    const wrapper = mount(MatchLevelBar, {
      props: {
        enabled: true,
        levels: ['loose', 'standard', 'strict'],
        currentLevel: 'standard',
        pending: null,
        diffLines: [],
        toggleEnabled: () => {},
        onLevelClick: () => {},
        applyPending: () => {},
      },
      global: ui,
    })
    assert.equal(wrapper.findAll('.van-radio').length, 3)
    assert.ok(wrapper.find('.van-switch').exists())
    assert.match(wrapper.text(), /启用记录/)
    wrapper.unmount()
  })
})
