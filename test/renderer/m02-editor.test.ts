import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mount } from '@vue/test-utils'
import vant from 'vant'
import { nextTick, reactive } from 'vue'
import i18n from '../../src/lang/index'
import type { ProxyMock } from '../../src/shared/proxy.models'
import { MOCK_MAX_BODY_BYTES, MOCK_MAX_VARIANTS, textToBase64, utf8ByteLength } from '../../src/shared/mock.validation'
import { formatBytes } from '../../src/renderer/common/format'
import MockRecordEditor from '../../src/renderer/pages/proxy/mock/MockRecordEditor.vue'
import MockResponseForm from '../../src/renderer/pages/proxy/mock/MockResponseForm.vue'
import { createVariant, emptyRecord } from '../../src/renderer/pages/proxy/mock/record'

const t = i18n.global.t

// jsdom 未实现 scrollIntoView：变体切换后组件会在 nextTick 里调用它，
// 缺了会在异步回调中抛错，被测试运行器记成未处理拒绝，这里补一个空实现
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function () {}
}

// Ace 编辑器在 jsdom 里跑不起来，给一个带 syncFillHeight 的空壳：
// 表单挂载与切类型时会回调这个方法，空壳没有它就会以 undefined 被调用
const AceEditorStub = {
  name: 'VueAceEditor',
  methods: { syncFillHeight() {} },
  template: '<div class="stub-ace" />',
}

// 编辑器挂载时把重型子组件（Ace、匹配面板、OS 滚动容器）全部换掉，只保留页签、变体条与顶部操作行
const editorStubs = {
  MockMatchTab: { template: '<div class="stub-match-tab" />' },
  MockResponseForm: { template: '<div class="stub-response-form" />' },
  OverlayScrollbarsComponent: { template: '<div class="stub-scroll"><slot /></div>' },
}

function makeRecord(): ProxyMock.MockRecord {
  return reactive(emptyRecord('rule-1'))
}

async function mountEditor(record: ProxyMock.MockRecord,
  props: Partial<{ dirty: boolean, saving: boolean, newRecord: boolean }> = {}) {
  const wrapper = mount(MockRecordEditor, {
    props: { record, dirty: false, saving: false, newRecord: false, ...props },
    global: {
      plugins: [i18n, vant],
      directives: { tip: {} },
      stubs: editorStubs,
    },
  })
  // Vant Tabs 的标题与当前页内容都在子组件注册后补齐，挂载后等两拍再查询
  await nextTick()
  await nextTick()
  return wrapper
}

function makeDef(overrides: Partial<ProxyMock.MockResponseDef> = {}): ProxyMock.MockResponseDef {
  return reactive({ statusCode: 200, headers: {}, body: '', bodyType: 'json', delayMs: 0, ...overrides })
}

function mountResponseForm(def: ProxyMock.MockResponseDef) {
  return mount(MockResponseForm, {
    props: { modelValue: def },
    global: {
      plugins: [i18n, vant],
      directives: { tip: {} },
      stubs: { VueAceEditor: AceEditorStub },
    },
  })
}

describe('MockRecordEditor 页签', () => {
  it('响应与匹配两个页签都渲染，默认停在响应页，变体条只在响应页出现', async () => {
    const wrapper = await mountEditor(makeRecord())
    const tabs = wrapper.findAll('.van-tab')
    assert.equal(tabs.length, 2)
    assert.deepEqual(tabs.map(tab => tab.text()), [t('mock.editor.tab.response'), t('mock.editor.tab.match')])
    assert.ok(tabs[0].classes().includes('van-tab--active'))
    assert.ok(wrapper.find('.variant-bar').exists())
    assert.ok(wrapper.find('.stub-response-form').exists())

    await tabs[1].trigger('click')
    await nextTick()
    await nextTick()
    assert.ok(tabs[1].classes().includes('van-tab--active'))
    assert.ok(!wrapper.find('.variant-bar').exists())
    wrapper.unmount()
  })
})

describe('MockRecordEditor 变体', () => {
  it('基础响应胶囊固定第一枚，新建记录显示 0/20，删除动作对基础响应不可用', async () => {
    const record = makeRecord()
    const wrapper = await mountEditor(record)
    const chips = wrapper.findAll('.variant-strip .variant-chip')
    assert.equal(chips.length, 1)
    assert.match(chips[0].text(), new RegExp(t('mock.editor.baseResponse')))
    assert.ok(chips[0].classes().includes('van-button--primary'))
    assert.equal(wrapper.find('.variant-bar .van-tag').text(), `0/${MOCK_MAX_VARIANTS}`)

    const remove = wrapper.find('.variant-editor-bar .icon-delete')
    assert.ok(remove.classes().includes('action-glyph--disabled'))
    await remove.trigger('click')
    assert.equal(record.variants.length, 0)
    wrapper.unmount()
  })

  it('点加号新增变体并自动选中，计数变为 1/20', async () => {
    const record = makeRecord()
    const wrapper = await mountEditor(record)
    await wrapper.find('.variant-bar .icon-plus').trigger('click')
    await nextTick()

    assert.equal(record.variants.length, 1)
    assert.equal(record.variants[0].name, '变体 1')
    const chips = wrapper.findAll('.variant-strip .variant-chip')
    assert.equal(chips.length, 2)
    assert.ok(chips[0].text().includes(t('mock.editor.baseResponse')))
    assert.ok(!chips[0].classes().includes('van-button--primary'))
    assert.ok(chips[1].classes().includes('van-button--primary'))
    assert.equal(wrapper.find('.variant-bar .van-tag').text(), `1/${MOCK_MAX_VARIANTS}`)

    // 选中变体后编辑行切到变体，名称格可编辑并显示变体名
    const nameInput = wrapper.find('.variant-name-field input')
    assert.equal((nameInput.element as HTMLInputElement).value, '变体 1')
    assert.ok(!nameInput.attributes('disabled'))
    wrapper.unmount()
  })

  it('补到 20 个变体后加号呈禁用态，再点不增加', async () => {
    const record = makeRecord()
    const wrapper = await mountEditor(record)
    for (let i = 0; i < MOCK_MAX_VARIANTS; i++) {
      await wrapper.find('.variant-bar .icon-plus').trigger('click')
      await nextTick()
    }
    assert.equal(record.variants.length, MOCK_MAX_VARIANTS)
    assert.equal(wrapper.find('.variant-bar .van-tag').text(), `${MOCK_MAX_VARIANTS}/${MOCK_MAX_VARIANTS}`)

    const plus = wrapper.find('.variant-bar .icon-plus')
    assert.ok(plus.classes().includes('action-glyph--disabled'))
    await plus.trigger('click')
    await nextTick()
    assert.equal(record.variants.length, MOCK_MAX_VARIANTS)
    wrapper.unmount()
  })

  it('删除非活动变体后列表减少，选中落到相邻变体', async () => {
    const record = makeRecord()
    const first = createVariant(record.response, 1)
    const second = createVariant(record.response, 2)
    const third = createVariant(record.response, 3)
    record.variants.push(first, second, third)
    const wrapper = await mountEditor(record)

    // 基础响应仍是第一枚，变体按顺序跟随
    const chips = wrapper.findAll('.variant-strip .variant-chip')
    assert.equal(chips.length, 4)
    assert.ok(chips[0].text().includes(t('mock.editor.baseResponse')))
    assert.ok(chips[2].text().includes(second.name))

    // 选中第二枚变体（非活动变体）后删除
    await chips[2].trigger('click')
    await nextTick()
    assert.ok(chips[2].classes().includes('van-button--primary'))
    await wrapper.find('.variant-editor-bar .icon-delete').trigger('click')
    await nextTick()
    await nextTick()

    assert.deepEqual(record.variants.map(variant => variant.id), [first.id, third.id])
    const after = wrapper.findAll('.variant-strip .variant-chip')
    assert.equal(after.length, 3)
    assert.ok(!after[0].classes().includes('van-button--primary'))
    // 被删的是中间那枚，选中落到它后面的第三枚
    assert.ok(after[2].classes().includes('van-button--primary'))
    assert.equal((wrapper.find('.variant-name-field input').element as HTMLInputElement).value, third.name)
    wrapper.unmount()
  })
})

describe('MockRecordEditor 保存可用性', () => {
  it('dirty=false 且 newRecord=false 时点保存图标不发 save', async () => {
    const wrapper = await mountEditor(makeRecord())
    const save = wrapper.find('.icon-check')
    assert.ok(save.classes().includes('action-glyph--disabled'))
    await save.trigger('click')
    assert.equal(wrapper.emitted('save'), undefined)
    wrapper.unmount()
  })

  it('dirty=true 时点保存图标发 save', async () => {
    const wrapper = await mountEditor(makeRecord(), { dirty: true })
    assert.ok(!wrapper.find('.icon-check').classes().includes('action-glyph--disabled'))
    await wrapper.find('.icon-check').trigger('click')
    assert.equal(wrapper.emitted('save')?.length, 1)
    wrapper.unmount()
  })

  it('newRecord=true 时点保存图标发 save', async () => {
    const wrapper = await mountEditor(makeRecord(), { newRecord: true })
    await wrapper.find('.icon-check').trigger('click')
    assert.equal(wrapper.emitted('save')?.length, 1)
    wrapper.unmount()
  })

  it('Ctrl+S 只在可保存时发 save', async () => {
    const savable = await mountEditor(makeRecord(), { dirty: true })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
    await nextTick()
    assert.equal(savable.emitted('save')?.length, 1)
    savable.unmount()

    const locked = await mountEditor(makeRecord())
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
    await nextTick()
    assert.equal(locked.emitted('save'), undefined)
    locked.unmount()
  })
})

describe('MockResponseForm 校验与响应头', () => {
  it('非法 JSON 正文经过防抖后出现 invalidJson 提示', async () => {
    const def = makeDef({ body: '{"a": }' })
    const wrapper = mountResponseForm(def)
    // 150ms 防抖未到前不提示
    assert.ok(!wrapper.find('.json-warning').exists())
    await new Promise(resolve => setTimeout(resolve, 200))
    await nextTick()
    const warning = wrapper.find('.json-warning')
    assert.ok(warning.exists())
    assert.equal(warning.text(), t('mock.editor.invalidJson'))
    wrapper.unmount()
  })

  it('正文超过 MOCK_MAX_BODY_BYTES 时出现 bodyTooLarge 提示', async () => {
    const def = makeDef({ body: 'x'.repeat(MOCK_MAX_BODY_BYTES + 1), bodyType: 'text' })
    const wrapper = mountResponseForm(def)
    await nextTick()
    const warning = wrapper.find('.json-warning')
    assert.ok(warning.exists())
    assert.equal(warning.text(), t('mock.editor.bodyTooLarge'))
    wrapper.unmount()
  })

  it('响应头折叠区新增与删除行会同步到 response.headers', async () => {
    const def = makeDef()
    const wrapper = mountResponseForm(def)
    await wrapper.find('.header-collapse .icon-plus').trigger('click')
    await nextTick()
    await nextTick()

    const keyInput = wrapper.find('.field-key input')
    assert.ok(keyInput.exists())
    await keyInput.setValue('X-Trace')
    await nextTick()
    await wrapper.find('.field-value input').setValue('on')
    await nextTick()
    assert.deepEqual({ ...def.headers }, { 'X-Trace': 'on' })

    await wrapper.find('.row-delete').trigger('click')
    await nextTick()
    assert.deepEqual({ ...def.headers }, {})
    wrapper.unmount()
  })

  it('切到 binary 后正文转 base64 并出现二进制提示', async () => {
    const def = makeDef({ body: 'hello' })
    const wrapper = mountResponseForm(def)
    const binaryRadio = wrapper.findAll('.van-radio').find(radio => radio.text() === 'BINARY')
    assert.ok(binaryRadio != null)
    await binaryRadio.trigger('click')
    await nextTick()

    assert.equal(def.bodyType, 'binary')
    assert.equal(def.bodyEncoding, 'base64')
    assert.equal(def.body, textToBase64('hello'))
    const tip = wrapper.find('.binary-tip')
    assert.ok(tip.exists())
    assert.equal(tip.text(), t('mock.editor.binaryTip', { size: formatBytes(utf8ByteLength(def.body), 2) }))
    wrapper.unmount()
  })
})
