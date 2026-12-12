<template>
  <div class="record-editor">
    <van-row class="editor-head" align="center" :wrap="false">
      <div class="head-fields">
        <van-field class="control-field name-field" label-width="3.1em" v-model="record.name"
          :label="$t('mock.editor.name')" :placeholder="$t('mock.editor.namePlaceholder')" />
        <van-field ref="pathField" class="control-field path-field" label-width="3.1em" v-model="record.url"
          :label="$t('mock.editor.path')" :placeholder="$t('mock.editor.pathPlaceholder')" />
      </div>
      <van-row class="head-actions" align="center" :wrap="false">
        <van-tag v-if="dirty" type="warning" plain>{{ $t('mock.editor.unsaved') }}</van-tag>
        <!-- 裸图标没有按钮的 loading 属性，保存中换成同档的转圈：字形与 spinner 都取 --app-glyph-size，
             替换时这一格不跳。不可用态靠置灰 + 点击守卫成对表达（同 MockRuleMgr 头部那排）。 -->
        <van-loading v-if="saving" type="spinner" size="var(--app-glyph-size)" color="var(--van-primary-color)" />
        <van-icon v-else class="iconfont icon-check icon-action action-glyph"
          :class="canSave ? 'action-glyph--primary' : 'action-glyph--disabled'" @click="canSave && emit('save')" />
      </van-row>
    </van-row>

    <van-tabs v-model:active="activeTab" class="editor-tabs" shrink>
      <!-- 变体选择条与页签标题同排：导航行右侧的空白正好容下胶囊条，
           不再单独占一行，把高度让给下方响应体。只在响应页出现，匹配页没有变体概念 -->
      <template #nav-right>
        <van-row v-if="activeTab === 'response'" class="variant-bar" align="center" :wrap="false">
          <div ref="variantStrip" class="variant-strip" @wheel="onStripWheel">
            <van-button size="mini" class="variant-chip" :type="selectedVariant == null ? 'primary' : 'default'"
              :plain="selectedVariant != null" v-tip="$t('mock.editor.baseResponseHint')" @click="selectBase">
              <span class="variant-chip-name truncate">{{ $t('mock.editor.baseResponse') }}</span>
              <span class="variant-chip-status num" :class="statusTone(record.response.statusCode)">{{
                record.response.statusCode }}</span>
            </van-button>
            <van-button v-for="variant in record.variants" :key="variant.id" size="mini" class="variant-chip"
              :type="variant.id === selectedVariantId ? 'primary' : 'default'" :plain="variant.id !== selectedVariantId"
              v-tip="variant.name" @click="selectVariant(variant)">
              <span class="variant-chip-name truncate">{{ variant.name || $t('mock.editor.variantName') }}</span>
              <span class="variant-chip-status num" :class="statusTone(variant.statusCode)">{{ variant.statusCode
                }}</span>
              <van-icon v-if="record.activeVariantId === variant.id" class="iconfont icon-check variant-chip-check"
                v-tip="$t('mock.editor.servesVariantHint', { name: variant.name || $t('mock.editor.variantName') })" />
            </van-button>
          </div>
          <van-tag type="primary" plain>
            {{ record.variants.length }}/{{ MOCK_MAX_VARIANTS }}
          </van-tag>
          <!-- 放在滚动区外，变体再多也始终可见 -->
          <van-icon class="iconfont icon-plus icon-action action-glyph"
            :class="atVariantLimit ? 'action-glyph--disabled' : 'action-glyph--primary'" @click="addVariant" />
        </van-row>
      </template>

      <!-- 响应与变体合并成一页：顶部条里「基础响应」固定第一枚（未设置应答变体时的返回值，不可删改），
           其余是变体；下方只有一个响应表单，选中谁就编辑谁。改前是两个 Tab 共用同一个表单的两个实例，
           用户在「响应」页改完看不到效果，还得自己意识到应答变体在另一页 -->
      <van-tab :title="$t('mock.editor.tab.response')" name="response">
        <div class="tab-body response-tab">
          <!-- 名称、状态码、延迟与变体级操作收在同一行，基础响应也走这同一个行容器：
               基础响应没有自己的名字与操作，名称格显示固定的「基础响应」并禁用输入，
               右侧三枚变体专用控件只切换禁用态，子项数量与宽度两种模式完全一致 -->
          <van-row class="variant-editor-bar" align="center" :wrap="false">
            <van-field class="control-field variant-name-field" v-model="nameText" :disabled="selectedVariant == null"
              :placeholder="$t('mock.editor.variantName')" />
            <van-field ref="statusField" class="control-field variant-meta-field" type="digit"
              :label="$t('mock.editor.statusCode')" :placeholder="$t('mock.editor.statusCode')" v-model="statusText" />
            <van-field ref="delayField" class="control-field variant-meta-field" type="digit"
              :label="$t('mock.editor.delay')" :placeholder="$t('mock.editor.delay')" v-model="delayText">
              <template #extra>
                <span class="meta-unit">ms</span>
              </template>
            </van-field>
            <van-row class="variant-active" align="center" :wrap="false">
              <!-- 应答开关写的是记录级 activeVariantId：同一时刻只指向一个变体，为 null 表示由基础响应应答。
                   基础响应也挂这枚开关，否则从某个变体切回基础只能先找到正在应答的那一枚再关掉 -->
              <van-switch
                :model-value="selectedVariant == null ? record.activeVariantId == null : record.activeVariantId === selectedVariant.id"
                size="var(--app-switch-size)"
                v-tip="selectedVariant == null
                  ? (record.activeVariantId == null ? $t('mock.editor.servesBase') : $t('mock.editor.setBaseServing'))
                  : (record.activeVariantId === selectedVariant.id ? $t('mock.editor.servesVariant') : $t('mock.editor.setServing'))"
                @update:model-value="toggleServing" />
            </van-row>
            <van-icon class="iconfont icon-copy icon-action action-glyph"
              :class="selectedVariant == null || atVariantLimit ? 'action-glyph--disabled' : 'action-glyph--success'"
              v-tip="selectedVariant == null ? $t('mock.editor.baseLockedHint') : $t('mock.editor.duplicateVariant')"
              @click="selectedVariant != null && duplicateVariant()" />
            <van-icon class="iconfont icon-delete icon-action action-glyph"
              :class="selectedVariant == null ? 'action-glyph--disabled' : 'action-glyph--danger'"
              v-tip="selectedVariant == null ? $t('mock.editor.baseLockedHint') : $t('mock.editor.deleteVariant')"
              @click="selectedVariant != null && removeVariant(selectedVariant)" />
          </van-row>

          <div class="variant-editor">
            <mock-response-form ref="responseForm" v-model="selectedResponse" fill-body />
          </div>
        </div>
      </van-tab>

      <van-tab :title="$t('mock.editor.tab.match')" name="match" class="match-panel">
        <OverlayScrollbarsComponent class="tab-scroll" :options="scrollOptions" defer>
          <div class="tab-body match-tab">
            <mock-match-tab ref="matchForm" :record="record" />
          </div>
        </OverlayScrollbarsComponent>
      </van-tab>
    </van-tabs>
  </div>
</template>

<script lang="ts" setup>
import { MOCK_MAX_VARIANTS, ProxyMock } from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import type { FieldInstance } from 'vant'
import { showConfirmDialog } from 'vant'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { scrollOptions } from '../../../common/scroll'
import MockMatchTab from './MockMatchTab.vue'
import MockResponseForm from './MockResponseForm.vue'
import { createVariant } from './record'

const record = defineModel<ProxyMock.MockRecord>('record', { required: true })
const props = defineProps<{
  dirty: boolean
  saving: boolean
  newRecord: boolean
}>()
const emit = defineEmits<{ save: [], change: [] }>()
const { t } = useI18n()

const activeTab = ref<'response' | 'match'>('response')
const selectedVariantId = ref<string>(null)
const variantStrip = ref<HTMLElement>()
const pathField = ref<FieldInstance>()
const statusField = ref<FieldInstance>()
const delayField = ref<FieldInstance>()
const responseForm = ref<InstanceType<typeof MockResponseForm>>()
const matchForm = ref<InstanceType<typeof MockMatchTab>>()

const selectedVariant = computed(() =>
  record.value?.variants?.find(it => it.id === selectedVariantId.value) ?? null
)

// 编辑行里的状态码与延迟跟随当前选中项：选中变体写变体，否则写基础响应。
// 两种模式共用这条行，绑定的目标切换时行本身不重建，行高不变
const metaTarget = computed<ProxyMock.MockResponseDef | null>(() => selectedVariant.value ?? record.value.response)
// 名称格与状态码/延迟同一条路：选中变体写变体名，否则显示固定的「基础响应」并禁用输入。
// 基础响应没有自己的名字，用这一格占住同样的位置，两种模式的行宽与子项数量才完全一致
const nameText = computed({
  get: () => selectedVariant.value?.name ?? t('mock.editor.baseResponse'),
  set: (value: string) => {
    if (selectedVariant.value != null) selectedVariant.value.name = value
  }
})

const statusText = computed({
  get: () => String(metaTarget.value?.statusCode ?? ''),
  set: (value: string) => {
    const target = metaTarget.value
    if (target == null) return
    const num = Number.parseInt(value)
    target.statusCode = Number.isFinite(num) ? num : 0
  }
})

const delayText = computed({
  get: () => String(metaTarget.value?.delayMs ?? 0),
  set: (value: string) => {
    const target = metaTarget.value
    if (target == null) return
    const num = Number.parseInt(value)
    target.delayMs = Number.isFinite(num) ? num : 0
  }
})

// 唯一响应表单的绑定对象：选中变体就编辑变体，否则编辑基础响应。
// 整份替换时保留变体自己的 id / name（表单只管 MockResponseDef 那部分字段）
const selectedResponse = computed<ProxyMock.MockResponseDef>({
  get: () => selectedVariant.value ?? record.value.response,
  set: (value) => {
    if (selectedVariant.value == null) {
      record.value.response = value
      return
    }
    const index = record.value.variants.findIndex(it => it.id === selectedVariantId.value)
    if (index >= 0) record.value.variants[index] = { ...record.value.variants[index], ...value }
  }
})

const atVariantLimit = computed(() => record.value.variants.length >= MOCK_MAX_VARIANTS)
const canSave = computed(() => !props.saving && (props.dirty || props.newRecord))

watch(record, () => emit('change'), { deep: true })
watch(selectedVariantId, () => {
  nextTick(() => {
    variantStrip.value?.querySelector('.variant-chip.van-button--primary')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
})

// 变体与基础响应共用同一行，子项数量与宽度不变，切换时不再需要宽度过渡，
// 只靠禁用态区分基础响应不可用的那几枚控件

// 条内 overflow-y 是 hidden，滚轮默认既滚不动横向也传不上去；把纵向增量转给 scrollLeft。
// 到端点或不溢出时不拦事件，纵向翻页仍归外层面板，否则鼠标停在条上就滚不动响应体了。
function onStripWheel(event: WheelEvent) {
  const strip = variantStrip.value
  if (strip == null) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  const max = strip.scrollWidth - strip.clientWidth
  if (delta === 0 || max <= 0) return
  if (delta < 0 ? strip.scrollLeft <= 0 : strip.scrollLeft >= max) return
  strip.scrollLeft += delta
  event.preventDefault()
}
// 只在整份变体数组被替换时校正选中项（切换记录、整体回填）；增删变体的动作里已就地处理，
// 不必对每个变体字段做深监听——正文输入时那层遍历纯属白跑
watch(() => record.value?.variants, () => {
  if (selectedVariantId.value != null && !record.value.variants.some(it => it.id === selectedVariantId.value)) {
    selectedVariantId.value = null
  }
})

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function onKeydown(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (canSave.value) emit('save')
  }
}

function selectBase() {
  selectedVariantId.value = null
}

function selectVariant(variant: ProxyMock.MockVariant) {
  selectedVariantId.value = variant.id
}

function statusTone(code: number): string {
  if (code >= 200 && code < 300) return 'is-success'
  if (code >= 300 && code < 400) return 'is-warning'
  if (code >= 400) return 'is-danger'
  return 'is-muted'
}

function addVariant() {
  if (atVariantLimit.value) return
  const variant = createVariant(record.value.response, record.value.variants.length + 1)
  record.value.variants.push(variant)
  selectedVariantId.value = variant.id
}

function duplicateVariant() {
  if (atVariantLimit.value) return
  const source = selectedVariant.value ?? record.value.response
  const variant = createVariant(source, record.value.variants.length + 1)
  variant.name = `${selectedVariant.value?.name ?? t('mock.editor.variantName')} - ${t('mock.editor.copySuffix')}`
  record.value.variants.push(variant)
  selectedVariantId.value = variant.id
}

async function removeVariant(variant: ProxyMock.MockVariant) {
  // 删除活动变体会让命中响应悄悄退回基础响应，先让用户确认这次回退
  if (record.value.activeVariantId === variant.id) {
    try {
      await showConfirmDialog({ message: t('mock.editor.deleteActiveVariantPrompt') })
    } catch (err) {
      return
    }
  }
  const variants = record.value.variants
  const index = variants.findIndex(it => it.id === variant.id)
  if (index < 0) return
  variants.splice(index, 1)
  if (record.value.activeVariantId === variant.id) record.value.activeVariantId = null
  // 删除当前编辑项后落到相邻变体，避免编辑区突然空掉
  if (selectedVariantId.value === variant.id) {
    selectedVariantId.value = variants[Math.min(index, variants.length - 1)]?.id ?? null
  }
}

// 基础响应没有自己的应答态：开关打开就是把 activeVariantId 清空，让它重新成为应答响应
function toggleServing() {
  if (selectedVariant.value == null) {
    record.value.activeVariantId = null
    return
  }
  toggleActive(selectedVariant.value)
}

function toggleActive(variant: ProxyMock.MockVariant) {
  record.value.activeVariantId = record.value.activeVariantId === variant.id ? null : variant.id
}

// 校验失败后定位：路径直接聚焦；匹配字段切到匹配页；响应与变体同页，先选中报错的那一份再聚焦唯一的表单
// 入参刻意不绑 MockValidationIssue，新建记录也用它聚焦路径，那个码不属服务端校验
function focusField(issue: { code: string; field?: string }) {
  const field = issue.field ?? ''
  if (field === 'url') {
    pathField.value?.focus()
    return
  }
  if (field.startsWith('match')) {
    activeTab.value = 'match'
    nextTick(() => nextTick(() => matchForm.value?.focusField(issue.code, issue.field)))
    return
  }
  if (field.startsWith('variants')) {
    const index = Number.parseInt(field.match(/^variants\[(\d+)\]/)?.[1] ?? '')
    const variant = Number.isInteger(index) ? record.value.variants[index] : null
    selectedVariantId.value = variant?.id ?? null
    activeTab.value = 'response'
    // 状态码与延迟在编辑行里，表单里没有这两格，聚焦要落到行上
    nextTick(() => nextTick(() => {
      if (variant == null) return
      if (issue.code === 'statusRange') statusField.value?.focus()
      else if (issue.code === 'delayRange') delayField.value?.focus()
      else responseForm.value?.focusField(issue.code)
    }))
    return
  }
  selectedVariantId.value = null
  activeTab.value = 'response'
  // 基础响应的状态码与延迟也在同一条编辑行里，其余字段仍交给表单
  nextTick(() => nextTick(() => {
    if (issue.code === 'statusRange') statusField.value?.focus()
    else if (issue.code === 'delayRange') delayField.value?.focus()
    else responseForm.value?.focusField(issue.code)
  }))
}

defineExpose({ focusField })
</script>

<style scoped>
.record-editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.editor-head {
  gap: var(--app-sp-lg);
  padding: 0 var(--app-sp-sm);
  flex: none;
}

/* 名称与路径并成一行：名称只占够短文本的一档、可收缩，路径吃剩余宽度。
   记录头因此从两行收成一行，省下的高度让给下方响应体 */
.head-fields {
  display: flex;
  flex-direction: row;
  flex: 1 1 auto;
  gap: var(--app-sp-sm);
  padding-top: var(--app-sp-sm);
  min-width: 0;
}

/* 控件外观（高 / 左右内边距 / 下边那条线）、Vant 发丝线的隐藏与 Field 内部三层的适配全部读 global.css 的 .control-field，
   与匹配 tab 的输入框、右侧的纯图标按钮同一档；标签颜色见 global.css 的 .van-field__label，
   垂直居中走 .control-field 里的 align-items:center（原先是这两格各带一个 Vant center 属性，效果同一条声明）。
   名称给一个可收缩的基准宽，路径吃掉其余宽度 */
.name-field {
  flex: 0 1 calc(var(--van-font-size-md) * 14);
  min-width: calc(var(--van-font-size-md) * 9);
}

.path-field {
  flex: 1 1 0;
  min-width: 0;
}

.editor-tabs {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  margin-top: var(--app-sp-md);
}

.editor-tabs :deep(.van-tabs__content) {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

/* 面板内容溢出时，flex 收缩会把导航条压矮（28.8px -> 21.6px），导致 tab 区整体上移 */
.editor-tabs :deep(.van-tabs__wrap) {
  flex: none;
}

.editor-tabs :deep(.van-tab__panel) {
  height: 100%;
  overflow: auto;
  padding: 0 var(--app-sp-sm);
  /* 预留滚动条宽度：展开响应头等操作触发溢出时，内容不会左右跳动 */
  scrollbar-gutter: stable;
}

/* 匹配面板的滚动交给 OverlayScrollbars（浮层手柄，不占内容宽度）。
   原生 overflow 和为它预留的 gutter 一起撤掉：这一页不再给不存在的滚动条让位，
   与 Settings / 右侧详情等 OS 页面同一口径。代价是切到其余两页时右缘要退回一条滚动条宽。 */
.editor-tabs :deep(.match-panel) {
  overflow: hidden;
  scrollbar-gutter: auto;
}

.tab-scroll {
  height: 100%;
}

.tab-body {
  padding-bottom: var(--app-sp-lg);
}

/* 页签内容与上方标签条留一档呼吸空间；两页取同一档，切换时不跳 */
.match-tab {
  padding-top: var(--app-sp-md);
}

/* 响应页把变体操作行和响应表单收进同一列：响应体已贴合面板底部，额外的下边距会撑出滚动条。
   顶部与匹配页取同一档内边距（变体条已经上移到导航行），两页切换时首行位置不跳。
   定高必须显式 border-box：默认 content-box 下 height:100% 再加顶部内边距会高出面板 6.5px，
   右侧那条外框滚动条就是这么来的 */
.response-tab {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  gap: var(--app-sp-lg);
  height: 100%;
  min-height: 0;
  padding-top: var(--app-sp-md);
  padding-bottom: 0;
}

/* 变体条挂在页签导航行右侧（nav-right 插槽），不再单独占一行：
   导航行原本只有「响应 / 匹配」两枚收缩后的标题，右侧整段空白正好容下胶囊条，
   条高直接吃导航行高度，横向滚动条已隐藏，不改变编辑区位置。
   左缘与页签标题之间空出 3xl，两组同排内容靠这段留白拉开区隔；
   胶囊在条内右对齐（strip 的 margin-left:auto 吸收剩余空间），计数与「+」固定在最右端 */
.variant-bar {
  gap: var(--app-sp-lg);
  flex: 1 1 auto;
  min-width: 0;
  height: var(--app-control-height);
  margin-left: var(--app-sp-3xl);
  padding-right: var(--app-sp-sm);
}

.variant-strip {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
  /* auto 外边距吃掉页签标题与胶囊之间的剩余空间，把整条推到右侧；
     胶囊多到放不下时 flex-shrink 把它压到可用宽度，条内横向滚动 */
  flex: 0 1 auto;
  min-width: 0;
  margin-left: auto;
  /* 隐藏横向滚动条：导航行只有 2.2md 高，滚动条会占掉一档，把胶囊整体顶得比页签标题高半档；
     滚动仍走 @wheel 与触控板的横向手势，变体总数由右侧计数标签提示 */
  scrollbar-width: none;
  overflow-x: auto;
  overflow-y: hidden;
}

.variant-strip::-webkit-scrollbar {
  display: none;
}

.variant-bar :deep(.van-tag) {
  font-size: var(--van-font-size-sm);
}

/* 变体胶囊直接用 van-button（mini + round），选中态由 primary 实心样式提供。
   胶囊与页签标题同排，字号比标题小一档（sm，标题读的是 tabFontSize），高度取 mini 档 1.8md、
   左右内边距收一档：条里只有名称与状态码、没有输入框，不需要控件基准那档的松量。
   同行右侧那枚「+」已是裸图标（盒高 = --app-action-square 的热区，比胶囊矮），靠 align=center 居中 */
.variant-chip {
  flex: none;
  max-width: calc(var(--van-font-size-md) * 13.8);
  height: calc(var(--van-font-size-md) * 1.8);
  padding: 0 var(--app-sp-lg);
  font-size: var(--van-font-size-sm);
}

/* mini 按钮自带相邻外边距，条内统一交给 gap 控制 */
.variant-strip .variant-chip {
  margin-left: 0;
}

.variant-chip :deep(.van-button__content)::before {
  display: none;
}

.variant-chip :deep(.van-button__text) {
  display: inline-flex;
  align-items: center;
  gap: var(--app-sp-md);
  min-width: 0;
  max-width: 100%;
}

.variant-chip-name {
  min-width: 0;
}

.variant-chip-status {
  flex: none;
  font-size: var(--van-font-size-xs);
}

.variant-chip-status.is-success {
  color: var(--van-success-color);
}

.variant-chip-status.is-warning {
  color: var(--van-warning-color);
}

.variant-chip-status.is-danger {
  color: var(--van-danger-color);
}

.variant-chip-status.is-muted {
  color: var(--van-text-color-3);
}

.variant-chip.van-button--primary .variant-chip-status {
  color: rgba(255, 255, 255, 0.82);
}

.variant-chip-check {
  flex: none;
  font-size: 1em;
  color: var(--van-success-color);
}

.variant-chip.van-button--primary .variant-chip-check {
  color: var(--van-white);
}

.variant-editor {
  flex: 1 1 auto;
  min-height: 0;
}

/* 基础响应与变体共用这一个行容器：名称格、两列元信息与三枚变体控件始终在位，
   基础响应下只把名称输入与开关/复制/删除切成禁用态，行宽与子项数量不变，切换时没有位移可过渡 */
.variant-editor-bar {
  gap: var(--app-sp-md);
  min-width: 0;
}

/* 外观（下划线、定高、左右内边距）走 global.css 的 .control-field，与匹配 tab 的 host、记录列表搜索框同一口径。
   基准宽度取 0，收缩判定只按最小宽计算，让名称占满剩余空间而不是先挤掉右侧操作。 */
.variant-name-field {
  flex: 1 1 0;
  min-width: calc(var(--van-font-size-md) * 5.5);
}

.variant-name-field :deep(.van-field__control) {
  font-weight: 500;
}

/* 状态码与延迟作为名称行的紧凑元信息，标签内联不占整行。
   可收缩是这一行不撑破面板的关键：原先六个子项全是 flex:none + 写死宽，最小宽之和在字号 10 约 561px，
   已超过默认窗口下编辑列的实测宽（约 557px），多出来的部分只能把右侧按钮顶出面板并撑出横向滚动。
   现在窄的时候先压这两列，开关与按钮始终留在行内。
   两列合并成同一档（基准 10em / 地板 7em）：与原先分开的 10.5+9.5、7.5+6.5 之和相等。
   基准按英文全称 “Status Code” + 数值预留，地板只保证标签与两三位数字，压到地板时由输入框自身裁切。
   外观同样走 .control-field，这里只剩这一行的宽度分配与字号。 */
.variant-meta-field {
  flex: 0 1 auto;
  width: calc(var(--van-font-size-md) * 10);
  min-width: calc(var(--van-font-size-md) * 7);
  font-size: var(--van-font-size-md);
}

.variant-meta-field :deep(.van-field__label) {
  flex: none;
  margin-right: var(--app-sp-sm);
  width: auto;
  font-size: var(--van-font-size-md);
}

.variant-meta-field :deep(.van-field__control) {
  font-size: var(--van-font-size-md);
  font-variant-numeric: tabular-nums;
}

.meta-unit {
  flex: none;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 生效开关组只剩开关本身，不收缩；同排的复制/删除是裸图标，flex: none 已在 global.css 的 .icon-action 里 */
.variant-active {
  flex: none;
}
</style>
