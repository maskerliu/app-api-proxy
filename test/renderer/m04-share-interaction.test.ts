import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import vant from 'vant'
import { defineComponent, h, ref } from 'vue'
import i18n from '../../src/lang/index'
import { CommonStore } from '../../src/renderer/store'
import MockSharePanel from '../../src/renderer/pages/proxy/mock/MockSharePanel.vue'
import ShareDestinationForm from '../../src/renderer/pages/proxy/mock/ShareDestinationForm.vue'
import ShareSceneList from '../../src/renderer/pages/proxy/mock/ShareSceneList.vue'
import { useImportSession } from '../../src/renderer/pages/proxy/mock/useImportSession'
import { MOCK_PACK_CODES, MOCK_SHARE_CODES } from '../../src/shared/mock.errors'

type TestWindow = Window & { isWeb?: boolean, mainApi?: Record<string, any> }

const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named as any) as string

// 渲染层统一按桌面分支断言；jsdom 引导脚本默认给的是 Web 分支
;(window as TestWindow).isWeb = false

const ui = {
  plugins: [i18n, vant],
  directives: { tip: {} },
  stubs: { OverlayScrollbarsComponent: true },
}

function setMainApi(api: Record<string, any>) {
  ;(window as TestWindow).mainApi = api
}

function clearMainApi() {
  delete (window as TestWindow).mainApi
}

const emptyOverview = { scenes: [], unavailable: [], records: 0, bytes: 0 }

describe('M04 共享面板交互', () => {
  // 位置表单由备份与恢复两侧共用：三档入口常驻，切换只换当前档的字段组
  it('本机、WebDAV、S3 三个位置入口始终在 DOM 中，切换通道只展开当前档字段', async () => {
    const props = {
      configKind: 'dir' as 'dir' | 'webdav' | 's3',
      dirDraft: '/data/mock-share',
      baseDraft: '',
      userDraft: '',
      userPlaceholder: t('settings.share.webdavUserPlaceholder'),
      secretDraft: '',
      credNote: '',
      s3Preset: 'custom' as 'r2' | 'aws' | 'minio' | 'custom',
      s3EndpointDraft: '',
      s3RegionDraft: '',
      s3BucketDraft: '',
      s3PrefixDraft: '',
      s3PathStyleDraft: true,
      accessKeyDraft: '',
      accessKeyPlaceholder: t('settings.share.s3AccessKeyPlaceholder'),
      s3SecretDraft: '',
      storedCredential: false,
      configReady: true,
      busy: false,
    }
    const wrapper = mount(ShareDestinationForm, { props, global: ui })
    const channelTexts = () => wrapper.findAll('.share-config-kind .van-radio').map(radio => radio.text())
    const channelCount = () => wrapper.findAll('.share-config-kind .van-radio').length
    const expectedChannels = [
      t('settings.share.channelDir'),
      t('settings.share.channelWebdav'),
      t('settings.share.channelS3'),
    ]

    assert.deepEqual(channelTexts(), expectedChannels)
    assert.equal(channelCount(), 3)
    const originalGroup = wrapper.find('.share-config-kind .van-radio-group').element
    assert.ok(wrapper.find('.share-dir-field').exists(), '本机档应展开目录字段')

    await wrapper.setProps({ configKind: 'webdav' })
    assert.deepEqual(channelTexts(), expectedChannels, '切到 WebDAV 后三档入口仍在')
    // 入口容器没有被销毁：仍是在同一组单选里换当前档，不是把另外两档摘掉再挂一组
    assert.equal(wrapper.find('.share-config-kind .van-radio-group').element, originalGroup)
    assert.equal(channelCount(), 3)
    assert.match(wrapper.text(), new RegExp(t('settings.share.webdavUserLabel')))
    assert.equal(wrapper.text().includes(t('settings.share.s3PresetLabel')), false, 'S3 字段组应保持收起')
    assert.equal(wrapper.find('.share-dir-field').exists(), false, '本机档字段组应随当前档收起')
    assert.equal(wrapper.findAll('.share-config').length, 1, '同一时刻只展开当前档的一组字段')

    await wrapper.setProps({ configKind: 's3' })
    assert.deepEqual(channelTexts(), expectedChannels, '切到 S3 后三档入口仍在')
    assert.equal(wrapper.find('.share-config-kind .van-radio-group').element, originalGroup)
    assert.equal(channelCount(), 3)
    assert.match(wrapper.text(), new RegExp(t('settings.share.s3PresetLabel')))
    assert.match(wrapper.text(), new RegExp(t('settings.share.s3BucketLabel')))
    assert.match(wrapper.text(), new RegExp(t('settings.share.s3AccessKeyLabel')))
    assert.equal(wrapper.text().includes(t('settings.share.webdavUserLabel')), false, 'WebDAV 字段组应随当前档收起')
    assert.equal(wrapper.findAll('.share-config').length, 1)
    wrapper.unmount()
  })

  // 估算成功才开确认弹窗；弹窗里的「关闭」只收弹窗，不产生任何写远端动作
  it('确认弹窗点关闭后收起，且不调用备份', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = CommonStore()
    ;(store as any).serverConfig = {
      mockShare: { channel: 'dir', enabled: true, kind: 'dir', dir: 'D:/mock-share' },
    }

    const calls = { estimate: 0, backup: 0, overview: 0 }
    setMainApi({
      mockShareEstimate: async () => {
        calls.estimate += 1
        return {
          status: 'ok',
          data: { scenes: 2, records: 5, bytes: 2048, writtenBytes: 1024, skipped: 0, oversize: [], budget: null },
        }
      },
      mockShareBackup: async () => {
        calls.backup += 1
        return {
          status: 'ok',
          data: { scenes: 2, records: 5, bytes: 2048, writtenBytes: 1024, skipped: 0, failed: [], createdAt: 0, device: 'test' },
        }
      },
      mockShareOverview: async () => {
        calls.overview += 1
        return { status: 'ok', data: emptyOverview }
      },
      mockShareCheck: async () => ({ status: 'ok', data: { channel: 'dir', bytes: 0 } }),
      mockShareCancel: async () => true,
      onMockShareProgress: () => {},
      offMockShareProgress: () => {},
      updateBizConfig: async () => ({}),
    })

    try {
      const wrapper = mount(MockSharePanel, {
        props: { show: true, mode: 'backup' },
        global: { ...ui, plugins: [i18n, vant, pinia] },
      })
      await flushPromises()

      const start = wrapper.findAll('.share-foot-buttons button')
        .find(button => button.text() === t('settings.share.backupAction'))
      assert.ok(start, '底部应有「开始备份」按钮')
      await start!.trigger('click')
      await flushPromises()
      assert.equal(calls.estimate, 1, '开始备份前应先做一次估算')

      const dialog = wrapper.find('.van-dialog')
      assert.ok(dialog.exists(), '估算成功后应出现确认弹窗')
      assert.ok(dialog.text().includes(t('settings.share.confirmTitle')), '确认弹窗应带确认标题')

      const close = dialog.findAll('.share-confirm-actions button')
        .find(button => button.text() === t('settings.share.closeAction'))
      assert.ok(close, '确认弹窗里应有「关闭」')
      await close!.trigger('click')
      await flushPromises()

      assert.match(dialog.attributes('style') ?? '', /display:\s*none/, '点关闭后确认弹窗应收起')
      assert.equal(calls.backup, 0, '取消确认后不应调用备份')

      wrapper.unmount()
    } finally {
      clearMainApi()
    }
  })

  // 恢复清单标题行里的三枚工具：全选/清空是同一个入口，按 allSelected 决定语义
  it('全选、取消全选与重新读取各自触发对应事件', async () => {
    const filteredScenes = [
      { key: 'scene-a', name: '场景 A', records: 1, bytes: 128, shards: 1, meta: '1 条 · 128 B · 1 片' },
      { key: 'scene-b', name: '场景 B', records: 2, bytes: 256, shards: 1, meta: '2 条 · 256 B · 1 片' },
    ]
    const props = {
      hasManifest: true,
      overview: { scenes: filteredScenes, unavailable: [], records: 3, bytes: 384 },
      sceneQuery: '',
      checkedKeys: [] as string[],
      filteredScenes,
      allSelected: false,
      overviewSummary: t('settings.share.sceneCount', { count: 2, records: 3, bytes: '384 B' }),
      restoreEmptyText: '',
      busy: false,
    }
    const wrapper = mount(ShareSceneList, { props, global: ui })

    await wrapper.find('.share-select-all').trigger('click')
    assert.equal(wrapper.emitted('toggle-select-all')?.length, 1, '全选入口应发出 toggle-select-all')

    await wrapper.find('.share-reread').trigger('click')
    assert.equal(wrapper.emitted('reload-overview')?.length, 1, '重新读取应发出 reload-overview')

    await wrapper.setProps({ allSelected: true })
    assert.ok(wrapper.find('.share-select-all').classes().includes('is-all'), '全选后入口应显示为已全选')
    await wrapper.find('.share-select-all').trigger('click')
    assert.equal(wrapper.emitted('toggle-select-all')?.length, 2, '已全选时再次点击仍应由父层清空（同一事件）')

    wrapper.unmount()
  })

  it('没有远端清单时显示 restoreEmptyText', () => {
    const restoreEmptyText = t('settings.share.noDir')
    const wrapper = mount(ShareSceneList, {
      props: {
        hasManifest: false,
        overview: null,
        sceneQuery: '',
        checkedKeys: [],
        filteredScenes: [],
        allSelected: false,
        overviewSummary: '',
        restoreEmptyText,
        busy: false,
      },
      global: ui,
    })
    assert.equal(wrapper.find('.share-restore-empty').text(), restoreEmptyText)
    assert.equal(wrapper.find('.share-scenes').exists(), false)
    wrapper.unmount()
  })

  it('busy 时全选与重新读取置灰且点击无效，搜索框禁用', async () => {
    const filteredScenes = [
      { key: 'scene-a', name: '场景 A', records: 1, bytes: 128, shards: 1, meta: '1 条 · 128 B · 1 片' },
    ]
    const wrapper = mount(ShareSceneList, {
      props: {
        hasManifest: true,
        overview: { scenes: filteredScenes, unavailable: [], records: 1, bytes: 128 },
        sceneQuery: '',
        checkedKeys: [],
        filteredScenes,
        allSelected: false,
        overviewSummary: '',
        restoreEmptyText: '',
        busy: true,
      },
      global: ui,
    })

    const selectAll = wrapper.find('.share-select-all')
    assert.ok(selectAll.classes().includes('is-disabled'), 'busy 时全选入口应置灰')
    await selectAll.trigger('click')
    assert.equal(wrapper.emitted('toggle-select-all'), undefined, 'busy 时全选入口不应发出事件')

    const reread = wrapper.find('.share-reread')
    assert.ok(reread.classes().includes('action-glyph--disabled'), 'busy 时重新读取应置灰')
    assert.ok(reread.classes().includes('is-spinning'), 'busy 时重新读取图标应转圈')
    await reread.trigger('click')
    assert.equal(wrapper.emitted('reload-overview'), undefined, 'busy 时重新读取不应发出事件')

    assert.notEqual(wrapper.find('.share-scene-search input').attributes('disabled'), undefined, 'busy 时搜索框应禁用')
    wrapper.unmount()
  })

  // URL 导入失败要把错误码翻译成 mock.share / mock.pack 文案，而不是把地址或异常原文摆出来
  it('URL 预览失败展示 MOCK_SHARE_CODES 对应的本地化文案', async () => {
    assert.ok((MOCK_SHARE_CODES as readonly string[]).includes('remoteUrlInvalid'))
    const url = 'https://user:pass@example.com/packs/demo.json'
    let receivedUrl = ''
    setMainApi({
      mockSharePreviewUrl: async (value: string) => {
        receivedUrl = value
        return { status: 'failed', code: 'remoteUrlInvalid' }
      },
    })

    const pinia = createPinia()
    let session: ReturnType<typeof useImportSession> | null = null
    const Host = defineComponent({
      setup() {
        session = useImportSession({
          show: ref(true),
          ruleId: () => null,
          ruleName: () => '',
          onImported: () => {},
          onGoto: () => {},
        })
        return () => h('div', [h('span', { class: 'pack-error' }, session!.packError.value)])
      },
    })

    try {
      const wrapper = mount(Host, { global: { ...ui, plugins: [i18n, vant, pinia] } })
      assert.ok(session)
      session.sourceKind.value = 'url'
      session.urlDraft.value = url
      await session.onReadUrl()
      await flushPromises()

      const expected = t('mock.share.remoteUrlInvalid')
      assert.equal(receivedUrl, url)
      assert.equal(session.packError.value, expected)
      assert.equal(wrapper.find('.pack-error').text(), expected)
      assert.notEqual(session.packError.value, url, '不应显示裸 URL')
      assert.equal(session.packError.value.includes('user:pass'), false, '不应回显地址里的账号密码')
      assert.notEqual(session.packError.value, 'remoteUrlInvalid', '不应显示裸错误码')
      wrapper.unmount()
    } finally {
      clearMainApi()
    }
  })

  it('URL 导入失败展示 MOCK_PACK_CODES 对应的本地化文案', async () => {
    assert.ok((MOCK_PACK_CODES as readonly string[]).includes('packTooLarge'))
    const url = 'https://example.com/packs/huge.json'
    const preview = {
      kind: 'single',
      packVersion: 1,
      ruleCount: 1,
      recordCount: 1,
      variantCount: 0,
      invalidCount: 0,
      conflictCount: 0,
      enabledConflictCount: 0,
      issues: [],
      issueTotal: 0,
      conflicts: [],
      notes: [],
      noteTotal: 0,
    }
    setMainApi({
      mockSharePreviewUrl: async () => ({ status: 'ok', data: preview }),
      mockShareImportUrl: async () => ({ status: 'failed', code: 'packTooLarge' }),
    })

    const pinia = createPinia()
    let session: ReturnType<typeof useImportSession> | null = null
    const Host = defineComponent({
      setup() {
        session = useImportSession({
          show: ref(true),
          ruleId: () => null,
          ruleName: () => '',
          onImported: () => {},
          onGoto: () => {},
        })
        return () => h('div', [h('span', { class: 'pack-error' }, session!.packError.value)])
      },
    })

    try {
      const wrapper = mount(Host, { global: { ...ui, plugins: [i18n, vant, pinia] } })
      assert.ok(session)
      session.sourceKind.value = 'url'
      session.urlDraft.value = url
      await session.onReadUrl()
      await flushPromises()
      assert.equal(session.preview.value?.ruleCount, 1)

      await session.onImport()
      await flushPromises()

      const expected = t('mock.pack.packTooLarge')
      assert.equal(session.packError.value, expected)
      assert.equal(wrapper.find('.pack-error').text(), expected)
      assert.notEqual(session.packError.value, url, '不应显示裸 URL')
      assert.notEqual(session.packError.value, 'packTooLarge', '不应显示裸错误码')
      wrapper.unmount()
    } finally {
      clearMainApi()
    }
  })
})
