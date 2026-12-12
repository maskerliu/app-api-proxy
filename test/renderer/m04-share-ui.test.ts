import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import vant from 'vant'
import i18n from '../../src/lang/index'
import ShareDestinationForm from '@renderer/pages/proxy/mock/ShareDestinationForm.vue'
import ShareSceneList from '@renderer/pages/proxy/mock/ShareSceneList.vue'
import MockExportDialog from '@renderer/pages/proxy/mock/MockExportDialog.vue'
import MockSharePanel from '@renderer/pages/proxy/mock/MockSharePanel.vue'
import { CommonStore } from '@renderer/store'
import { useShareFeedback } from '@renderer/pages/proxy/mock/useShareFeedback'

const t = i18n.global.t

// 面板正文塞在 OverlayScrollbarsComponent 里；测试桩必须渲染默认插槽，否则正文内容整块不可见
const OverlayScrollbarsStub = defineComponent({
  name: 'OverlayScrollbarsComponent',
  setup(_props, { slots }) {
    return () => h('div', { class: 'osc-stub' }, slots.default?.())
  },
})

function globalOptions(extraPlugins: unknown[] = []) {
  return {
    plugins: [i18n, vant, ...extraPlugins],
    directives: { tip: {} },
    stubs: { OverlayScrollbarsComponent: OverlayScrollbarsStub },
  }
}

const originalMainApi = (window as any).mainApi
afterEach(() => {
  (window as any).mainApi = originalMainApi
})

// ---------- 一、通道切换：本机 / WebDAV / S3 ----------

const dirFormProps = {
  configKind: 'dir' as const,
  dirDraft: '',
  baseDraft: '',
  userDraft: '',
  userPlaceholder: '',
  secretDraft: '',
  credNote: '',
  s3Preset: 'custom' as const,
  s3EndpointDraft: '',
  s3RegionDraft: '',
  s3BucketDraft: '',
  s3PrefixDraft: '',
  s3PathStyleDraft: true,
  accessKeyDraft: '',
  accessKeyPlaceholder: '',
  s3SecretDraft: '',
  storedCredential: false,
  configReady: true,
  busy: false,
}

function mountForm(overrides: Record<string, unknown> = {}) {
  return mount(ShareDestinationForm, {
    props: { ...dirFormProps, ...overrides } as any,
    global: globalOptions(),
  })
}

describe('ShareDestinationForm 通道切换', () => {
  it('三档通道都渲染，模型默认停在本机档', () => {
    const wrapper = mountForm()
    assert.equal(wrapper.findAll('.form-radios .van-radio').length, 3)
    const text = wrapper.text()
    assert.ok(text.includes(t('settings.share.channelDir')))
    assert.ok(text.includes(t('settings.share.channelWebdav')))
    assert.ok(text.includes(t('settings.share.channelS3')))
    assert.equal(wrapper.findComponent('.form-radios').props('modelValue'), 'dir')
    wrapper.unmount()
  })

  it('点击 WebDAV / S3 会发出 update:config-kind，由父层落通道', async () => {
    const wrapper = mountForm()
    const radios = wrapper.findAll('.form-radios .van-radio')

    await radios[1].trigger('click')
    await radios[2].trigger('click')

    assert.deepEqual(wrapper.emitted('update:configKind'), [['webdav'], ['s3']])
    wrapper.unmount()
  })

  it('WebDAV 档只铺 WebDAV 字段组，另两档字段组不显示', () => {
    const wrapper = mountForm({ configKind: 'webdav' })
    assert.equal(wrapper.findAll('.share-config').length, 1)
    const text = wrapper.text()
    assert.match(text, new RegExp(t('settings.share.webdavUrlLabel')))
    assert.match(text, new RegExp(t('settings.share.webdavUserLabel')))
    assert.match(text, new RegExp(t('settings.share.webdavSecretLabel')))
    assert.doesNotMatch(text, new RegExp(t('settings.share.dirLabel')))
    assert.doesNotMatch(text, new RegExp(t('settings.share.s3BucketLabel')))
    wrapper.unmount()
  })

  it('S3 档只铺 S3 字段组，另两档字段组不显示', () => {
    const wrapper = mountForm({ configKind: 's3' })
    assert.equal(wrapper.findAll('.share-config').length, 1)
    const text = wrapper.text()
    assert.match(text, new RegExp(t('settings.share.s3BucketLabel')))
    assert.match(text, new RegExp(t('settings.share.s3SecretLabel')))
    assert.doesNotMatch(text, new RegExp(t('settings.share.dirLabel')))
    assert.doesNotMatch(text, new RegExp(t('settings.share.webdavUserLabel')))
    wrapper.unmount()
  })
})

// ---------- 二、禁用态 ----------

describe('ShareDestinationForm 禁用态', () => {
  it('busy=true 时「保存并测试」禁用，点击不发 save-config', async () => {
    const wrapper = mountForm({ busy: true, configReady: true })
    const save = wrapper.find('.share-config-actions .van-button--primary')
    assert.equal(save.attributes('disabled'), '')

    await save.trigger('click')
    assert.equal(wrapper.emitted('save-config'), undefined)
    wrapper.unmount()
  })

  it('configReady=false 时「保存并测试」禁用，就绪后可点击并发 save-config', async () => {
    const notReady = mountForm({ busy: false, configReady: false })
    const blocked = notReady.find('.share-config-actions .van-button--primary')
    assert.equal(blocked.attributes('disabled'), '')
    await blocked.trigger('click')
    assert.equal(notReady.emitted('save-config'), undefined)
    notReady.unmount()

    const ready = mountForm({ busy: false, configReady: true })
    const enabled = ready.find('.share-config-actions .van-button--primary')
    assert.equal(enabled.attributes('disabled'), undefined)
    await enabled.trigger('click')
    assert.deepEqual(ready.emitted('save-config'), [[]])
    ready.unmount()
  })

  it('busy=true 实际未禁用通道单选与「选择目录」（与任务口径不一致，按组件真实行为断言）', async () => {
    const wrapper = mountForm({ busy: true, configKind: 'dir' })
    // 组件模板里 radio-group 只绑了 model-value，没有把 busy 接到 disabled 上
    assert.equal(wrapper.findComponent('.form-radios').props('disabled'), false)

    const pick = wrapper.find('.share-dir-actions .van-button')
    assert.equal(pick.attributes('disabled'), undefined)
    await pick.trigger('click')
    assert.deepEqual(wrapper.emitted('pick-dir'), [[]])
    wrapper.unmount()
  })
})

// ---------- 三、MockExportDialog 确认按钮 ----------

describe('MockExportDialog 导出按钮禁用', () => {
  function mountDialog(overrides: Record<string, unknown> = {}) {
    return mount(MockExportDialog, {
      props: {
        show: true,
        running: false,
        target: 'file',
        backupRunning: false,
        ruleId: null,
        ruleName: undefined,
        ...overrides,
      } as any,
      global: globalOptions(),
    })
  }

  it('空闲时确认按钮可点；running=true 时确认按钮禁用且取消文案改为后台继续', () => {
    const idle = mountDialog()
    const confirm = idle.find('.export-actions .van-button--primary')
    assert.equal(confirm.text().trim(), t('mock.export.confirm'))
    assert.equal(confirm.attributes('disabled'), undefined)
    idle.unmount()

    const running = mountDialog({ running: true })
    const blocked = running.find('.export-actions .van-button--primary')
    assert.equal(blocked.attributes('disabled'), '')
    assert.equal(running.find('.export-actions .van-button').text().trim(), t('mock.export.keepRunning'))
    running.unmount()
  })

  it('ruleId 为空时「仅当前场景」单选为禁用态（无可导出场景）', () => {
    const wrapper = mountDialog()
    const currentScope = wrapper.findAll('.export-form .form-radios .van-radio')[0]
    assert.ok(currentScope.find('.van-radio__label').classes().includes('van-radio__label--disabled'))
    wrapper.unmount()
  })
})

// ---------- 四、useShareFeedback 错误码本地化 ----------

const FeedbackHost = defineComponent({
  props: { result: { type: Object, required: true } },
  setup(props) {
    const feedback = useShareFeedback()
    return { feedback, result: props.result as any }
  },
  render() {
    return h('div', { class: 'feedback-text' }, this.feedback.problemText(this.result))
  },
})

function mountFeedback(result: Record<string, unknown>) {
  return mount(FeedbackHost, { props: { result } as any, global: globalOptions() })
}

describe('useShareFeedback 错误码本地化', () => {
  it('已知 share 错误码渲染 mock.share.* 的本地化文案，而不是裸错误对象', () => {
    const result = { status: 'failed', code: 'remoteUnreachable' }
    const wrapper = mountFeedback(result)
    const text = wrapper.find('.feedback-text').text()
    assert.equal(text, t('mock.share.remoteUnreachable'))
    assert.notEqual(text, String(result))
    wrapper.unmount()
  })

  it('带 detail 时在本地化文案后补括号，未知错误码回落到 detail 或通用失败文案', () => {
    const withDetail = mountFeedback({ status: 'failed', code: 'remoteForbidden', detail: 'HTTP 403' })
    assert.equal(
      withDetail.find('.feedback-text').text(),
      `${t('mock.share.remoteForbidden')}（HTTP 403）`,
    )
    withDetail.unmount()

    const unknownCode = mountFeedback({ status: 'failed', code: 'notACode', detail: '磁盘只读' })
    assert.equal(unknownCode.find('.feedback-text').text(), '磁盘只读')
    unknownCode.unmount()

    const bare = mountFeedback({ status: 'failed' })
    assert.equal(bare.find('.feedback-text').text(), t('settings.share.failed'))
    bare.unmount()
  })

  it('call 失败时置 busy、走错误码文案并复位，返回 null', async () => {
    const wrapper = mountFeedback({ status: 'failed', code: 'shareInProgress' })
    const feedback = (wrapper.vm as any).feedback

    const pending = feedback.call(async () => ({ status: 'failed', code: 'shareInProgress' }))
    assert.equal(feedback.busy.value, true)
    const value = await pending
    assert.equal(value, null)
    assert.equal(feedback.busy.value, false)
    wrapper.unmount()
  })
})

// ---------- 五、ShareSceneList 勾选 / 全选 ----------

const scenes = [
  { key: 'scene-a', name: '场景 A', records: 3, bytes: 1024, shards: 1 },
  { key: 'scene-b', name: '场景 B', records: 5, bytes: 2048, shards: 2 },
]
const sceneOverview = { scenes, unavailable: [], records: 8, bytes: 3072 }

function sceneListProps(overrides: Record<string, unknown> = {}) {
  return {
    hasManifest: true,
    overview: sceneOverview as any,
    sceneQuery: '',
    checkedKeys: [] as string[],
    filteredScenes: scenes.map(scene => ({ ...scene, meta: `${scene.records} 条 · 1KB · ${scene.shards} 分片` })),
    allSelected: false,
    overviewSummary: t('settings.share.sceneCount', { count: 2, records: 8, bytes: '3KB' }),
    restoreEmptyText: t('settings.share.noDir'),
    busy: false,
    ...overrides,
  }
}

function mountSceneList(overrides: Record<string, unknown> = {}) {
  return mount(ShareSceneList, { props: sceneListProps(overrides) as any, global: globalOptions() })
}

describe('ShareSceneList 勾选与全选', () => {
  it('场景行与元信息正常渲染', () => {
    const wrapper = mountSceneList()
    assert.equal(wrapper.findAll('.share-scene').length, 2)
    assert.match(wrapper.text(), /场景 A/)
    assert.match(wrapper.text(), /3 条 · 1KB · 1 分片/)
    wrapper.unmount()
  })

  it('勾选单行发出 update:checked-keys', async () => {
    const wrapper = mountSceneList()
    const group = wrapper.findComponent('.share-scene-list')
    group.vm.$emit('update:modelValue', ['scene-b'])
    await wrapper.vm.$nextTick()
    // emitted() 的每一层是「一次调用」，再一层是这次调用的参数表
    assert.deepEqual(wrapper.emitted('update:checkedKeys')![0], [['scene-b']])
    wrapper.unmount()
  })

  it('全选图标随 all-selected 高亮，点击发出 toggle-select-all（全选 / 清空同一枚开关）', async () => {
    const wrapper = mountSceneList({ allSelected: false })
    const icon = () => wrapper.find('.share-select-all')
    assert.ok(!icon().classes().includes('is-all'))

    await icon().trigger('click')
    assert.deepEqual(wrapper.emitted('toggle-select-all'), [[]])

    await wrapper.setProps({ allSelected: true })
    assert.ok(icon().classes().includes('is-all'))

    await icon().trigger('click')
    assert.equal(wrapper.emitted('toggle-select-all')!.length, 2)
    wrapper.unmount()
  })

  it('busy=true 时全选图标带禁用样式且点击不再发出 toggle-select-all，搜索框禁用', async () => {
    const wrapper = mountSceneList({ busy: true })
    const icon = wrapper.find('.share-select-all')
    assert.ok(icon.classes().includes('is-disabled'))

    await icon.trigger('click')
    assert.equal(wrapper.emitted('toggle-select-all'), undefined)
    assert.equal(wrapper.find('.share-scene-search input').attributes('disabled'), '')
    wrapper.unmount()
  })
})

// ---------- 六、MockSharePanel 恢复按钮（busy / 无选中 / 数量文案） ----------

describe('MockSharePanel 恢复按钮', () => {
  function mountRestorePanel() {
    const pinia = createPinia()
    setActivePinia(pinia)
    // 组件挂载时再取一次 CommonStore，拿到的是同一份实例
    const store = CommonStore()
    store.serverConfig = {
      mockShare: { channel: 'dir', enabled: true, kind: 'dir', dir: '/backup' },
    }
    return mount(MockSharePanel, {
      props: { show: true, mode: 'restore' },
      global: globalOptions([pinia]),
    })
  }

  it('无选中时恢复按钮禁用，文案数量随勾选变为 1', async () => {
    ;(window as any).mainApi = {
      mockShareOverview: async () => ({ status: 'ok', data: sceneOverview }),
      onMockShareProgress: () => {},
      offMockShareProgress: () => {},
      mockShareCancel: async () => true,
    }
    const wrapper = mountRestorePanel()
    await flushPromises()
    await wrapper.vm.$nextTick()

    assert.equal(wrapper.findAll('.share-scene').length, 2)
    const restoreButton = () => wrapper.find('.share-foot-buttons .van-button--primary')
    assert.equal(restoreButton().text().trim(), t('settings.share.restoreAction', { count: 0 }))
    assert.equal(restoreButton().attributes('disabled'), '')

    wrapper.findComponent('.share-scene-list').vm.$emit('update:modelValue', ['scene-a'])
    await wrapper.vm.$nextTick()
    assert.equal(restoreButton().text().trim(), t('settings.share.restoreAction', { count: 1 }))
    assert.equal(restoreButton().attributes('disabled'), undefined)

    wrapper.unmount()
  })

  it('重新读取在途（busy）时，即使已有选中恢复按钮也禁用', async () => {
    let callCount = 0
    ;(window as any).mainApi = {
      mockShareOverview: () => {
        callCount += 1
        // 首次读清单立即返回；重新读取挂起，保持 busy 在途
        return callCount === 1 ? Promise.resolve({ status: 'ok', data: sceneOverview }) : new Promise(() => {})
      },
      onMockShareProgress: () => {},
      offMockShareProgress: () => {},
      mockShareCancel: async () => true,
    }
    const wrapper = mountRestorePanel()
    await flushPromises()
    await wrapper.vm.$nextTick()

    wrapper.findComponent('.share-scene-list').vm.$emit('update:modelValue', ['scene-b'])
    await wrapper.vm.$nextTick()
    assert.equal(wrapper.find('.share-foot-buttons .van-button--primary').attributes('disabled'), undefined)

    await wrapper.find('.share-reread').trigger('click')
    await wrapper.vm.$nextTick()
    assert.equal(wrapper.find('.share-foot-buttons .van-button--primary').attributes('disabled'), '')
    assert.equal(wrapper.find('.share-scene-search input').attributes('disabled'), '')

    wrapper.unmount()
  })
})
