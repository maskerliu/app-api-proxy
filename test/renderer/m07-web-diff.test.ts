import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import vant from 'vant'
import i18n from '../../src/lang/index'
import SysInfo from '@renderer/pages/settings/SysInfo.vue'
import { CommonStore } from '@renderer/store'

type TestWindow = Window & { isWeb?: boolean }

const serverConfig = {
  platform: 'win32',
  arch: 'x64',
  protocol: 'https',
  ip: '192.168.1.2',
  port: 8884,
  portValid: true,
  domain: 'demo.local',
  ips: [{ name: 'eth0', address: '192.168.1.2' }],
  updateServer: 'https://update.local',
  apiDefineServer: 'https://api.local',
  appVersion: '1.0.8',
}

const preferenceKeys = [
  'settings.sys.serverDomain',
  'settings.sys.port',
  'settings.sys.updateServer',
  'settings.sys.apiDefineServer',
]

function mountSysInfo() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = CommonStore()
  store.serverConfig = { ...serverConfig }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  return mount(SysInfo, {
    global: {
      plugins: [pinia, router, i18n, vant],
      directives: { tip: {} },
      // 下拉框的弹层与滚动依赖不在本用例关注范围，保留字段本身即可
      stubs: { MiniSelect: true },
    },
  })
}

function fieldInput(wrapper: ReturnType<typeof mountSysInfo>, labelKey: string) {
  const label = i18n.global.t(labelKey)
  const field = wrapper.findAll('.van-field').find(it => it.text().includes(label))
  assert.ok(field != null, `未找到字段：${label}`)
  const input = field.find('input')
  assert.ok(input.exists(), `字段 ${label} 未渲染输入框`)
  return input
}

describe('M07 Web 差异', () => {
  it('Web 版不渲染保存按钮，四个可落盘字段全部只读', () => {
    const win = window as TestWindow
    win.isWeb = true
    try {
      const wrapper = mountSysInfo()
      assert.equal(wrapper.findAll('.van-button').length, 0)
      for (const key of preferenceKeys) {
        assert.notEqual(fieldInput(wrapper, key).attributes('readonly'), undefined, `${key} 应为只读`)
      }
      wrapper.unmount()
    } finally {
      win.isWeb = false
    }
  })

  it('桌面版渲染保存按钮，四个字段可编辑', () => {
    const win = window as TestWindow
    win.isWeb = false
    try {
      const wrapper = mountSysInfo()
      assert.ok(wrapper.find('.van-button').exists())
      for (const key of preferenceKeys) {
        assert.equal(fieldInput(wrapper, key).attributes('readonly'), undefined, `${key} 不应只读`)
      }
      wrapper.unmount()
    } finally {
      win.isWeb = true
    }
  })
})
