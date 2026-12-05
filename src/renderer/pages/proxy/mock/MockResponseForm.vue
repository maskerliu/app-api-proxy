<template>
  <div class="response-form" :class="{ 'fill-body': fillBody, 'no-meta': !showMeta }">
    <van-row v-if="showMeta" class="form-row" :wrap="false">
      <van-field ref="statusField" class="control-field status-field" type="digit" :label="$t('mock.editor.statusCode')"
        :placeholder="$t('mock.editor.statusCode')" v-model="statusText" />
      <van-field ref="delayField" class="control-field delay-field" type="digit" :label="$t('mock.editor.delay')"
        :placeholder="$t('mock.editor.delay')" v-model="delayText">
        <template #extra>
          <span class="field-unit">ms</span>
        </template>
      </van-field>
    </van-row>

    <van-collapse v-model="expandedSections" :border="false" class="header-collapse" @transitionend="syncBodyFill">
      <van-collapse-item name="headers" :title="$t('mock.editor.headers')">
        <template #right-icon>
          <van-icon class="iconfont icon-plus icon-action action-glyph action-glyph--primary"
            @click.stop="addHeader" />
        </template>
        <div ref="headerList" class="field-list">
          <van-row v-for="(row, idx) in headerRows" :key="idx" class="field-row" align="center" :wrap="false">
            <van-field class="field-key" v-model="row.key" :placeholder="$t('mock.editor.headerKey')"
              @update:model-value="applyHeaders" />
            <van-field class="field-value" v-model="row.value" :placeholder="$t('mock.editor.headerValue')"
              @update:model-value="applyHeaders" />
            <van-icon class="iconfont icon-cancel icon-action row-delete" @click="removeHeader(idx)" />
          </van-row>
          <div v-if="headerRows.length === 0" class="empty-tip hint">{{ $t('mock.editor.noHeaders') }}</div>
        </div>
      </van-collapse-item>
    </van-collapse>

    <div ref="bodySection" class="section-card form-section body-section"
      :style="fillBody ? { paddingBottom: `${sectionPadBottom}px` } : null">
      <!-- 一行到底：标题、类型单选、体积与两个动作按钮同排，断点触发后也不把工具挤到第二行。
           单选组内部同样不许折行（见下方 .body-type），这一行里唯一会主动让位的是体积数字；
           排得开排不开由 MockRuleMgr 的 @container mgr 分栏阈值保证，那一档就是按这一行反推的。 -->
      <van-row class="section-head" align="center" :wrap="false">
        <span class="section-title">{{ $t('mock.editor.body') }}</span>
        <van-radio-group v-model="bodyTypeValue" direction="horizontal" class="body-type">
          <van-radio v-for="type in bodyTypes" :key="type" :name="type">{{ type.toUpperCase() }}</van-radio>
        </van-radio-group>
        <van-row class="body-tools" align="center" :wrap="false">
          <span class="body-size hint" v-tip="bodySizeText">{{ bodySizeText }}</span>
          <van-row class="body-actions" :class="{ 'is-inactive': bodyTypeValue !== 'json' }" :wrap="false">
            <van-icon class="iconfont icon-format icon-action action-glyph tool-btn" @click="formatBody" />
            <van-icon class="iconfont icon-compress icon-action action-glyph tool-btn" @click="compactBody" />
          </van-row>
        </van-row>
      </van-row>

      <van-row v-if="jsonError || bodyTooLarge" class="body-warning" justify="end" :wrap="false">
        <span v-if="jsonError" class="json-warning">{{ $t('mock.editor.invalidJson') }}</span>
        <span v-else class="json-warning">{{ $t('mock.editor.bodyTooLarge') }}</span>
      </van-row>

      <div v-if="isBinary" class="binary-tip">
        {{ $t('mock.editor.binaryTip', { size: bodySizeText }) }}
      </div>
      <div v-else ref="editorWrap" class="body-editor">
        <vue-ace-editor ref="bodyEditor" v-model:data="bodyValue" :lang="aceLang" :read-only="false" :fold="false"
          searchable :fill="fillBody" :fill-max-inset="fillInset" :max-lines="fillBody ? null : 16" />
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { MOCK_MAX_BODY_BYTES, ProxyMock, base64ToText, textToBase64, utf8ByteLength } from '@shared'
import type { FieldInstance } from 'vant'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { compactJson, formatBytes, prettifyJson } from '../../../common/format'
import VueAceEditor from '../../components/VueAceEditor.vue'

const response = defineModel<ProxyMock.MockResponseDef>({ required: true })
// showMeta 用显式默认值：布尔 prop 缺省会被 Vue 转成 false
const props = withDefaults(defineProps<{ fillBody?: boolean, showMeta?: boolean }>(), { showMeta: true })

const bodyTypes: ProxyMock.MockBodyType[] = ['json', 'xml', 'text', 'binary']
const headerRows = ref<Array<{ key: string, value: string }>>([])
const expandedSections = ref<string[]>([])
const bodyEditor = ref<InstanceType<typeof VueAceEditor>>()
const editorWrap = ref<HTMLElement>()
const bodySection = ref<HTMLElement>()
const headerList = ref<HTMLElement>()
const statusField = ref<FieldInstance>()
const delayField = ref<FieldInstance>()
const fillInset = ref(0)
// Ace 按整行决定高度，不足一行的余量补进卡片下内边距，底边才能贴合面板底部
const sectionPadBottom = ref(4)
let editingHeaders = false

const statusText = computed({
  get: () => String(response.value?.statusCode ?? ''),
  set: (value: string) => {
    const num = Number.parseInt(value)
    response.value.statusCode = Number.isFinite(num) ? num : 0
  }
})

const delayText = computed({
  get: () => String(response.value?.delayMs ?? 0),
  set: (value: string) => {
    const num = Number.parseInt(value)
    response.value.delayMs = Number.isFinite(num) ? num : 0
  }
})

const bodyTypeValue = computed({
  get: () => response.value?.bodyType ?? 'json',
  set: (value: ProxyMock.MockBodyType) => {
    const previous = response.value.bodyType
    if (value === previous) return
    // binary 的内容按 base64 存储与发送，切换时转换，避免把可见文本直接当 base64 解出乱码
    if (value === 'binary') {
      response.value.body = textToBase64(response.value.body)
      response.value.bodyEncoding = 'base64'
    } else if (previous === 'binary') {
      const text = base64ToText(response.value.body)
      if (text != null) response.value.body = text
      response.value.bodyEncoding = undefined
    }
    response.value.bodyType = value
  }
})

const bodyValue = computed({
  get: () => response.value?.body ?? '',
  set: (value: string) => { response.value.body = value }
})

const isBinary = computed(() => bodyTypeValue.value === 'binary')
const aceLang = computed(() => {
  if (bodyTypeValue.value === 'json') return 'json'
  if (bodyTypeValue.value === 'xml') return 'xml'
  return 'text'
})

// 体积按字节算一次，两处展示共用；正文最大 1MB，逐键重算两遍没有必要
const bodyBytes = computed(() => utf8ByteLength(bodyValue.value))
const bodySizeText = computed(() => formatBytes(bodyBytes.value, 2))
const bodyTooLarge = computed(() => bodyBytes.value > MOCK_MAX_BODY_BYTES)

// JSON 校验要整段 JSON.parse，大正文逐键做会卡住输入：延后一拍再校验，提示仍在同一次交互里出现
const validatedBody = ref<{ type: string, text: string }>({ type: '', text: '' })
let validateTimer: ReturnType<typeof setTimeout> = null
watch([bodyTypeValue, bodyValue], () => {
  if (validateTimer != null) clearTimeout(validateTimer)
  validateTimer = setTimeout(() => {
    validateTimer = null
    validatedBody.value = { type: bodyTypeValue.value, text: bodyValue.value ?? '' }
  }, 150)
}, { immediate: true })
onBeforeUnmount(() => {
  if (validateTimer != null) clearTimeout(validateTimer)
  validateTimer = null
})
const jsonError = computed(() => {
  if (validatedBody.value.type !== 'json') return false
  const text = validatedBody.value.text.trim()
  if (text === '') return false
  try {
    JSON.parse(text)
    return false
  } catch (err) {
    return true
  }
})

watch(() => response.value?.headers, () => {
  if (!editingHeaders) syncHeaders()
}, { deep: true, immediate: true })

watch(() => response.value?.bodyType, (type) => {
  if (type === 'binary' && response.value.bodyEncoding !== 'base64') {
    response.value.bodyEncoding = 'base64'
  }
}, { immediate: true })

// 二进制与编辑器切换会重建 Ace，重新贴合剩余高度
watch(isBinary, () => nextTick(syncBodyFill))

// 增删响应头会改变响应体上方高度
watch(() => headerRows.value.length, () => nextTick(syncBodyFill))

// 校验提示出现/消失会让编辑器位置变化
watch(() => jsonError.value || bodyTooLarge.value, () => nextTick(syncBodyFill))

// 把编辑器上方内容的高度作为尺寸上限：长正文在 Ace 内部滚动，
// 否则编辑器会把外层面板撑高，滚动时格式化那一行会被一起滚出可视区
function syncBodyFill() {
  const wrap = editorWrap.value
  const panel = scrollPanelOf(wrap)
  // 面板隐藏时尺寸为 0，保留上一次的 inset，等真正显示时再重算
  if (wrap != null && panel != null && panel.clientHeight > 0) {
    fillInset.value = Math.max(0, Math.round(
      wrap.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop
    ))
  }
  nextTick(() => {
    bodyEditor.value?.syncFillHeight()
    alignSectionBottom()
  })
}

// 行数取整后卡片底部会剩不足一行的空隙，补进下内边距让底边贴住列底部。
// 以编辑器底边为基准计算，结果只取决于布局，重复调用不会累加
function alignSectionBottom() {
  if (!props.fillBody || editorWrap.value == null) return
  const panel = scrollPanelOf(editorWrap.value)
  if (panel == null || panel.clientHeight === 0) return
  const panelRect = panel.getBoundingClientRect()
  const limit = panelRect.height + panel.scrollTop
  const editorBottom = editorWrap.value.getBoundingClientRect().bottom - panelRect.top + panel.scrollTop
  // 向下取整，避免四舍五入把面板撑出 1px 滚动条；再减去卡片 1px 下边框
  const next = Math.max(4, Math.floor(limit - editorBottom - 1))
  if (next !== sectionPadBottom.value) sectionPadBottom.value = next
}

function scrollPanelOf(el: HTMLElement): HTMLElement {
  return (el?.closest('.van-tab__panel') as HTMLElement) ?? null
}

let panelObserver: ResizeObserver
let editorObserver: ResizeObserver

// Ace 换行数后高度要等渲染器更新，尺寸稳定后再补底部空隙，避免切换类型时错位
watch(editorWrap, (el) => {
  editorObserver?.disconnect()
  editorObserver = null
  if (el == null) return
  editorObserver = new ResizeObserver(() => alignSectionBottom())
  editorObserver.observe(el)
  alignSectionBottom()
})

onMounted(() => {
  syncBodyFill()
  const panel = scrollPanelOf(editorWrap.value)
  if (panel != null) {
    panelObserver = new ResizeObserver(() => syncBodyFill())
    panelObserver.observe(panel)
  }
})

onBeforeUnmount(() => {
  panelObserver?.disconnect()
  panelObserver = null
  editorObserver?.disconnect()
  editorObserver = null
})

function syncHeaders() {
  const rows: Array<{ key: string, value: string }> = []
  const headers = response.value?.headers ?? {}
  for (const key of Object.keys(headers)) {
    const raw = headers[key]
    const values = Array.isArray(raw) ? raw : [raw]
    for (const value of values) rows.push({ key, value: String(value ?? '') })
  }
  headerRows.value = rows
}

function buildHeaders(): ProxyMock.MockResponseHeaders {
  const headers: ProxyMock.MockResponseHeaders = {}
  for (const row of headerRows.value) {
    const key = row.key.trim()
    if (key === '') continue
    const value = row.value
    const previous = headers[key]
    if (previous == null) headers[key] = value
    else if (Array.isArray(previous)) previous.push(value)
    else headers[key] = [previous, value]
  }
  return headers
}

function applyHeaders() {
  editingHeaders = true
  response.value.headers = buildHeaders()
  nextTick(() => { editingHeaders = false })
}

function addHeader() {
  // 折叠状态下新增行不可见，先展开再插入
  if (!expandedSections.value.includes('headers')) {
    expandedSections.value = [...expandedSections.value, 'headers']
  }
  headerRows.value.unshift({ key: '', value: '' })
}

function removeHeader(index: number) {
  headerRows.value.splice(index, 1)
  applyHeaders()
}

function formatBody() {
  // 非法 JSON 保持原样，状态栏已提示
  response.value.body = prettifyJson(response.value.body)
}

function compactBody() {
  response.value.body = compactJson(response.value.body)
}

// 校验失败时把用户带到对应控件：能聚焦的字段直接聚焦，其余滚动到可视区
function focusField(code: string) {
  if (code === 'statusRange') {
    statusField.value?.focus()
    return
  }
  if (code === 'delayRange') {
    delayField.value?.focus()
    return
  }
  if (code === 'headerName' || code === 'headerValue') {
    if (!expandedSections.value.includes('headers')) {
      expandedSections.value = [...expandedSections.value, 'headers']
    }
    nextTick(() => {
      const selector = code === 'headerName' ? '.field-key input' : '.field-value input'
      const input = headerList.value?.querySelector(selector) as HTMLInputElement
      input?.focus()
      input?.scrollIntoView({ block: 'nearest' })
    })
    return
  }
  bodySection.value?.scrollIntoView({ block: 'nearest' })
}

defineExpose({ focusField })
</script>

<style scoped>
.response-form {
  padding: 0 var(--app-sp-sm) var(--app-sp-lg);
}

/* 响应体贴合弹层底部时去掉外围留白，避免多出可滚动的空白 */
.response-form.fill-body {
  padding-bottom: 0;
}

.form-row {
  gap: var(--app-sp-xl);
}

/* 控件外观（下划线、定高、左右内边距、压掉 Vant 发丝线）全在 global.css 的 .control-field，
   与匹配 tab 的 host、记录列表搜索框、变体编辑行同一口径；这里只留两格在行里的宽度分配。 */
.status-field,
.delay-field {
  flex: 1 1 0;
}

.status-field :deep(.van-field__label),
.delay-field :deep(.van-field__label) {
  flex: none;
  width: auto;
  font-size: var(--van-font-size-md);
}

.field-unit {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.form-section {
  /* 卡片外框（描边 / 圆角 / 底色 / lg 内边距）读 global.css 的 .section-card，
     这里只留它在响应表单列里占满宽度并与上一块拉开 */
  margin-top: var(--app-sp-xl);
  width: 100%;
}

/* 状态行并入上方工具栏时，折叠卡片直接贴住上一行 */
.response-form.no-meta .header-collapse {
  margin-top: 0;
}

/* 卡片外观（描边/圆角/底色/裁切）统一由 global.css 的 .header-collapse 提供，
   这里只留本面板的间距与撑满需求。
   水平不留边：global 那份 --van-padding-md 是给代理/Socket 两个详情面板的（那里通栏的卡片自己带同样的边距），
   本列的响应体卡片 .form-section 通栏，响应头要跟着通栏才与它左右缘齐平。
   留着它更麻烦的是与下面 width:100% 相加：margin box = 100% + 32px，面板（overflow:auto）必出横向滚动。 */
.header-collapse {
  margin-top: var(--app-sp-xl);
  margin-left: 0;
  margin-right: 0;
  width: 100%;
}

/* 只调整折叠标题行，内容区的字段不要一起改 */
.header-collapse :deep(.van-collapse-item > .van-cell) {
  padding: var(--app-sp-lg);
}

.header-collapse :deep(.van-collapse-item__content) {
  /* 横向沟道已上提到 global.css 的 .header-collapse .van-collapse-item__content，与两个详情面板同源；
     这里只剩本面板的纵向：编辑行自带内边距，不需要内容区再垫一层 */
  padding-top: 0;
  padding-bottom: var(--app-sp-lg);
}

.section-head {
  gap: var(--app-sp-md);
  margin-bottom: var(--app-sp-md);
}

.section-title {
  /* 颜色/字号/字重见 global.css 的 .section-title */
  flex: none;
}

.field-list {
  display: flex;
  flex-direction: column;
  /* 与只读键值网格（global.css 的 .header-list）同一密排档 */
  gap: var(--app-sp-xs);
}

.field-row {
  gap: var(--app-sp-sm);
}

.field-key {
  /* 与只读键值网格同一条 key 列宽口径，见 global.css 的 --app-header-key-width */
  flex: 0 0 var(--app-header-key-width);
  min-width: 0;
  /* 纵向收到 xs：编辑行没有显式高度，行高全靠这对内边距撑，md 档比只读网格松得多。
     只改纵向，横向留 lg——它要和面板标题、折叠内容区的 lg 沟道对齐。 */
  padding: var(--app-sp-xs) var(--app-sp-lg);
  border-radius: var(--van-radius-md);
}

.field-value {
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--app-sp-xs) var(--app-sp-lg);
  border-radius: var(--van-radius-md);
}

/* 热区、圆角、hover 底色都在 global.css 的 .icon-action 里，这里只留颜色语义 */
.row-delete {
  color: var(--van-danger-color);
}

.empty-tip {
  padding: var(--app-sp-sm) var(--app-sp-xs);
}

/* Vant 的 .van-radio-group--horizontal 默认 flex-wrap: wrap，窄一点就把 JSON / XML 摊成两行，
   这一行的观感就散了。组收成 nowrap、每枚单选不许收缩，整组的固有宽就是它的全部家当，让位次序交给下面的体积数字。
   min-width: 0 + overflow: hidden 只服务一种情形：窗口压到弹窗地板（375px）时单选组才可能被裁掉最右一枚，
   有它比没有它好——没有它整行会顶穿卡片描边，按钮跟着点不着。 */
.body-type {
  flex: 1 1 auto;
  flex-wrap: nowrap;
  min-width: 0;
  overflow: hidden;
}

.body-type :deep(.van-radio) {
  flex: none;
  margin-right: var(--app-sp-md);
}

.body-type :deep(.van-radio__label) {
  font-size: var(--van-font-size-sm);
}

.body-tools {
  gap: var(--app-sp-md);
  margin-left: auto;
}

.body-actions {
  gap: var(--app-sp-md);
}

/* 仅隐藏可见性，仍占位，保证顶部行高恒定 */
.body-actions.is-inactive {
  visibility: hidden;
}

/* 体积紧贴格式化按钮左侧，是这一行里唯一主动让位的一段。让位的先后看「收缩分配 ≈ shrink × 基准宽」，
   所以 shrink 得跟着基准宽一起改：这一段现在只剩一个数（'1.2 KB' 实测 = 3.0sm），单选组连标签带边距约 18.6md（实测 241.2px / md 13），
   原先那个 5 是配着「体积：」前缀（约 5.5sm）定的，前缀去掉后 5×3.0sm 压不过 1×18.6md，缺口会先摊到单选组头上
   把它裁掉。抬到 20 后各档字号约是 3:1——数字先省略号，单选组最多吃掉自己那 0.5md 的尾边距（看不出来），按钮始终在框内。
   宁可少看一个数字，也不把行拆开或把按钮顶出去。 */
.body-size {
  flex: 0 20 auto;
  min-width: 0;
  margin-right: var(--app-sp-xs);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 字形档与热区分别走 global.css 的 .action-glyph（--app-glyph-size）与 .icon-action，这里只把热区方格
   从 .icon-action 默认的 md*2.0 降到这一行自己的文字行高：Vant 里单选与单元格都按 --van-cell-line-height
   （md*1.9）排行，图标留在 md*2.0 就把定高让给了自己（字号 13 时行高多 1.3px）。
   压掉公共内边距靠站点 scoped 选择器的 (0,3,0)（类 + data-v）盖过 global.css 的 .icon-action (0,1,0)，
   机制同 MockMatchTab 的 .row-delete；盒型仍不会被挤扁——flex: none 也在 .icon-action 里。 */
.tool-btn {
  /* 裸图标没有自带字色，不显式给就一路继承到 body 的 UA 黑：浅色下看着正常，暗色压在 #1c1c1e 上等于消失。
     这里按主文本档上色，与同排 .hint 的体积读数保持「动作比说明重」的层次。 */
  color: var(--van-text-color);
  padding: 0;
  width: var(--van-cell-line-height);
  height: var(--van-cell-line-height);
  line-height: var(--van-cell-line-height);
  text-align: center;
}

.body-editor {
  min-height: calc(var(--van-font-size-md) * 9.2);
}

/* 填充模式下高度由 Ace 行数决定，最小高度会妨碍收缩 */
.fill-body .body-editor {
  min-height: 0;
}

.fill-body .body-section {
  padding-bottom: var(--app-sp-sm);
}

.binary-tip {
  position: relative;
  padding: var(--app-sp-xl);
  border-radius: var(--van-radius-md);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 占位框描边与 Vant 单元格分割线同款：1px 经 scale(.5) 落在视觉 0.5px */
.binary-tip::after {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--van-border-color);
  border-radius: calc(var(--van-radius-md) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

/* 状态行移到编辑器上方，让编辑器成为区块末尾元素，便于贴合底部 */
.body-warning {
  margin: 0 0 var(--app-sp-sm);
  font-size: var(--van-font-size-sm);
}

.json-warning {
  color: var(--van-warning-color);
}
</style>
