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
      <!-- 响应与变体合并成一页：顶部条里「基础响应」固定第一枚（未设置应答变体时的返回值，不可删改），
           其余是变体；下方只有一个响应表单，选中谁就编辑谁。改前是两个 Tab 共用同一个表单的两个实例，
           用户在「响应」页改完看不到效果，还得自己意识到应答变体在另一页 -->
      <van-tab :title="$t('mock.editor.tab.response')" name="response">
        <div class="tab-body response-tab">
          <van-row class="variant-bar" align="center" :wrap="false">
            <div ref="variantStrip" class="variant-strip" @wheel="onStripWheel">
              <van-button size="mini" class="variant-chip"
                :type="selectedVariant == null ? 'primary' : 'default'" :plain="selectedVariant != null"
                v-tip="$t('mock.editor.baseResponseHint')" @click="selectBase">
                <span class="variant-chip-name truncate">{{ $t('mock.editor.baseResponse') }}</span>
                <span class="variant-chip-status num" :class="statusTone(record.response.statusCode)">{{
                  record.response.statusCode }}</span>
              </van-button>
              <van-button v-for="variant in record.variants" :key="variant.id" size="mini" class="variant-chip"
                :type="variant.id === selectedVariantId ? 'primary' : 'default'"
                :plain="variant.id !== selectedVariantId" v-tip="variant.name" @click="selectVariant(variant)">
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

          <!-- 变体级操作只在选中变体时出现；状态码与延迟已并回表单首行，与基础响应同一处编辑 -->
          <van-row v-if="selectedVariant != null" class="variant-editor-bar" align="center" :wrap="false">
            <van-field class="control-field variant-name-field" v-model="selectedVariant.name"
              :placeholder="$t('mock.editor.variantName')" />
            <van-row class="variant-active" align="center" :wrap="false">
              <!-- 与同排复制/删除的字形同高，档位读 global.css 的 --app-switch-size（同 MockRuleMgr 头部开关） -->
              <van-switch :model-value="record.activeVariantId === selectedVariant.id"
                size="var(--app-switch-size)"
                v-tip="record.activeVariantId === selectedVariant.id ? $t('mock.editor.servesVariant') : $t('mock.editor.setServing')"
                @update:model-value="toggleActive(selectedVariant)" />
            </van-row>
            <van-icon class="iconfont icon-copy icon-action action-glyph"
              :class="atVariantLimit ? 'action-glyph--disabled' : 'action-glyph--success'"
              v-tip="$t('mock.editor.duplicateVariant')" @click="duplicateVariant" />
            <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
              v-tip="$t('mock.editor.deleteVariant')" @click="removeVariant(selectedVariant)" />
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
const responseForm = ref<InstanceType<typeof MockResponseForm>>()
const matchForm = ref<InstanceType<typeof MockMatchTab>>()

const selectedVariant = computed(() =>
  record.value?.variants?.find(it => it.id === selectedVariantId.value) ?? null
)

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

function removeVariant(variant: ProxyMock.MockVariant) {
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
    selectedVariantId.value = (Number.isInteger(index) ? record.value.variants[index] : null)?.id ?? null
  } else {
    selectedVariantId.value = null
  }
  activeTab.value = 'response'
  nextTick(() => nextTick(() => responseForm.value?.focusField(issue.code)))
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

.head-fields {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  gap: var(--app-sp-sm);
  min-width: 0;
}

/* 名称与路径各占一行，长路径可以完整看到。
   控件外观（高 / 左右内边距 / 下边那条线）、Vant 发丝线的隐藏与 Field 内部三层的适配全部读 global.css 的 .control-field，
   与匹配 tab 的输入框、右侧的纯图标按钮同一档；标签颜色见 global.css 的 .van-field__label，
   垂直居中走 .control-field 里的 align-items:center（原先是这两格各带一个 Vant center 属性，效果同一条声明）。
   这里只剩本地的一条：定高控件不许被容器压扁。 */
.name-field,
.path-field {
  flex: none;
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

/* 响应页把变体条、变体操作行和响应表单收进同一列：响应体已贴合面板底部，额外的下边距会撑出滚动条 */
.response-tab {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-lg);
  height: 100%;
  min-height: 0;
  padding-bottom: 0;
}

/* 变体条固定在顶部，高度不随变体数量增长，把剩余高度全留给响应体 */
.variant-bar {
  gap: var(--app-sp-lg);
  flex: none;
  min-width: 0;
  /* 固定高度：出现横向滚动条时不改变编辑区位置；按胶囊 2md + 滚动条 sp-xs 留 1.2md 余量 */
  height: calc(var(--van-font-size-md) * 2.2);
  /* 与匹配页同一档上间距，两页切换时首行位置不跳 */
  margin-top: var(--app-sp-md);
}

.variant-strip {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
  flex: 1 1 auto;
  min-width: 0;
  padding-bottom: var(--app-sp-xs);
  overflow-x: auto;
  overflow-y: hidden;
}

.variant-strip::-webkit-scrollbar {
  height: var(--app-sp-xs);
}

.variant-strip::-webkit-scrollbar-thumb {
  border-radius: var(--app-sp-xs);
  background: var(--van-border-color);
}

.variant-bar :deep(.van-tag) {
  font-size: var(--van-font-size-sm);
}

/* 变体胶囊直接用 van-button（mini + round），选中态由 primary 实心样式提供；
   高度比全站控件档（--app-control-height = 2.2md）矮一档取 2md：条里只有名称与状态码、
   没有输入框，跟输入控件同高会显得松，也给条下的变体操作行让出高度。同行右侧那枚「+」已是裸图标
   （盒高 = --app-action-square 的热区，比胶囊矮），靠 align=center 居中，不再与它对齐 */
.variant-chip {
  flex: none;
  max-width: calc(var(--van-font-size-md) * 13.8);
  height: calc(var(--van-font-size-md) * 2);
  padding: 0 var(--app-sp-xl);
  font-size: var(--van-font-size-md);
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
  font-size: var(--van-font-size-sm);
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

/* 名称编辑与变体级操作合并到一行，替代原来单独的”编辑变体：xxx”标题。
   状态码与延迟已并回响应表单首行，这一行只剩名称、应答开关与复制/删除。
   它的宽度不再是编辑列里最宽的一行，MockRuleMgr 的 @container mgr 阈值按响应表单的响应体头部行反推（60em）；
   动这里的 min-width / gap / 按钮个数，仍要回 MockRuleMgr 那段注释核对阈值要不要再抬，
   否则窄窗口又会回到「断点还没到、行已经放不下」的那段。 */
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

/* 生效开关组只剩开关本身，不收缩；同排的复制/删除是裸图标，flex: none 已在 global.css 的 .icon-action 里 */
.variant-active {
  flex: none;
}
</style>
