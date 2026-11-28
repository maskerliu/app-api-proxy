<template>
  <section class="section-card stability-panel">
    <van-row tag="header" class="panel-head" align="center" justify="space-between" :wrap="false">
      <span class="section-title">{{ $t('mock.stability.title') }}</span>
      <van-row class="head-side" align="center" :wrap="false">
        <span v-if="lastAnalyzed !== ''" class="panel-stamp hint">
          {{ $t('mock.stability.lastAnalyzed', { time: lastAnalyzed }) }}
        </span>
        <van-button size="mini" plain type="primary" :loading="analyzing" :disabled="!canAnalyze" @click="analyze">
          {{ $t('mock.match.autoAnalyze') }}
        </van-button>
      </van-row>
    </van-row>

    <van-cell-group v-if="listSuggestions.length > 0">
      <!-- 标题行的字色与字号读 Vant 组标题那一档（--van-cell-group-title-color/-font-size），
           这里只排图标、计数与右侧的批量动作 -->
      <template #title>
        <van-row class="block-head" align="center" :wrap="false">
          <van-icon class="sev" name="warning" color="var(--van-warning-color)" />
          <span>{{ $t('mock.stability.suggestions') }}</span>
          <van-tag round>{{ listSuggestions.length }}</van-tag>
          <span class="head-spacer" />
          <span v-if="applicableSuggestions.length > 1" class="link-action" @click="applyAllSuggestions">
            {{ $t('mock.stability.applyAll') }}
          </span>
        </van-row>
      </template>
      <!-- 分级只画在最左侧的图标上：E1~E4 是要处理的「!」，E5 只是告知的「i」；档位码退到 title 备查，不再占一列 -->
      <van-cell v-for="item in listSuggestions" :key="`${item.evidence}-${item.key}`" class="key-cell" center
        :value="item.evidence === 'E5' ? $t('mock.stability.semanticKeep') : reasonText(item)">
        <template #icon>
          <van-icon class="sev" :name="item.evidence === 'E5' ? 'info' : 'warning'"
            :color="item.evidence === 'E5' ? 'var(--van-primary-color)' : 'var(--van-warning-color)'"
            v-tip="`${item.evidence} · ${reasonText(item)}`" />
        </template>
        <template #title>
          <span class="key-name mono truncate" v-tip="item.key">{{ item.key }}</span>
        </template>
        <template #right-icon>
          <span v-if="item.evidence !== 'E5'" class="link-action" @click="applySuggestion(item)">
            {{ $t('mock.stability.apply') }}
          </span>
        </template>
      </van-cell>
    </van-cell-group>
    <p v-if="hasSemanticSuggestion" class="panel-hint">{{ $t('mock.stability.suggestionHint') }}</p>

    <van-cell-group>
      <template #title>
        <van-row class="block-head" align="center" :wrap="false">
          <van-icon class="sev" name="success" color="var(--van-success-color)" />
          <span>{{ $t('mock.stability.autoIgnored') }}</span>
          <van-tag plain type="primary">{{ ignoredKeys.length }}</van-tag>
        </van-row>
      </template>
      <!-- ✕ 即撤销，只挂在撤销得动的来源上（自动 / 建议）；手动键的删除入口唯一在条件表，去处写在它的 tooltip 上。
           与条件表那枚 ✕ 现在做的是同一件事：摘忽略行之外还抹掉 derivation.autoIgnoredKeys（两颗都走 `match.ts` 的
           `dropAutoIgnoredKey`），不抹下次切到 standard 档重建条件时会把这枚键原样捞回来。 -->
      <van-cell v-if="ignoredKeys.length === 0" title-class="hint" :title="$t('mock.stability.noAutoIgnored')" />
      <van-cell v-else center>
        <template #title>
          <van-row class="tag-list" align="center">
            <van-tag v-for="key in ignoredKeys" :key="key" plain
              :closeable="ignoreSource(key) !== 'manual'"
              :type="ignoreSource(key) === 'suggestion' ? 'warning' : 'primary'" v-tip="ignoreTitle(key)"
              @close="undoIgnore(key)">
              {{ key }}
            </van-tag>
          </van-row>
        </template>
      </van-cell>
    </van-cell-group>

    <van-cell-group v-if="pathParameterized || isPathDynamic || pathSuggestion != null">
      <template #title>
        <van-row class="block-head" align="center" :wrap="false">
          <van-icon class="sev" :name="pathParameterized ? 'success' : 'info'"
            :color="pathParameterized ? 'var(--van-success-color)' : 'var(--van-primary-color)'" />
          <span>{{ $t('mock.stability.path') }}</span>
        </van-row>
      </template>
      <van-cell class="path-cell" center>
        <template #title>
          <span class="path-value mono">{{ match.path }}</span>
          <span v-if="match.pathOriginal && match.pathOriginal !== match.path" class="path-original hint">
            {{ $t('mock.match.pathParameterized', { original: match.pathOriginal, path: match.path }) }}
          </span>
        </template>
        <template #right-icon>
          <span v-if="pathParameterized" class="link-action" @click="undoPath">
            {{ $t('mock.stability.pathUndo') }}
          </span>
          <span v-else class="link-action" :class="{ 'link-action-off': !canAnalyze }" @click="analyze">
            {{ $t('mock.stability.pathApply') }}
          </span>
        </template>
      </van-cell>
    </van-cell-group>

    <p v-if="listSuggestions.length === 0 && ignoredKeys.length === 0 && !pathParameterized && pathSuggestion == null"
      class="panel-empty hint">
      {{ $t('mock.stability.empty') }}
    </p>
  </section>
</template>

<script lang="ts" setup>
import { analyzeMockMatch, ProxyMock } from '@shared'
import type { MockMatchSuggestion } from '@shared/mock.models'
import { ignoredKeysOf } from '@shared/mock.models'
import { showConfirmDialog, showNotify } from 'vant'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  addIgnoreRow, applyAutoIgnoredKeys, ignoreSourceOf, removeIgnoreRow,
  RISK_KEYS, SEMANTIC_KEYS, stabilitySuggestionsOf,
} from './match'

const props = defineProps<{ record: ProxyMock.MockRecord }>()
const { t } = useI18n()
const analyzing = ref(false)

const match = computed(() => props.record?.match)
const derivation = computed(() => match.value?.derivation)
const suggestions = computed(() => derivation.value?.suggestions ?? [])
// Path 参数化是独立动作，不能当作忽略键批量应用
const pathSuggestion = computed(() => suggestions.value.find(it => it.reason === 'pathParameterizable'))
const listSuggestions = computed(() => stabilitySuggestionsOf(match.value))
const applicableSuggestions = computed(() => listSuggestions.value.filter(it => it.evidence !== 'E5'))
const hasSemanticSuggestion = computed(() => listSuggestions.value.some(it => it.evidence === 'E5'))
const ignoredKeys = computed(() => ignoredKeysOf(match.value?.query?.conditions ?? []))
const pathParameterized = computed(() => derivation.value?.pathParameterized === true)
const isPathDynamic = computed(() => /\*/.test(match.value?.path ?? ''))
const canAnalyze = computed(() => {
  const url = props.record?.source?.url ?? props.record?.url ?? ''
  return url !== '' && props.record?.ruleId != null
})
// 建议是某一次分析的快照，不写时间就分不清下面是新结论还是上次留下的
const lastAnalyzed = computed(() => {
  const at = Number(derivation.value?.analyzedAt) || 0
  if (at <= 0) return ''
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
})
const ignoreSource = (key: string) => ignoreSourceOf(match.value, key)

function ignoreTitle(key: string): string {
  const source = ignoreSource(key)
  // 手动键在这块没有动作，去处直接带在 tooltip 上，不为它单起一行说明；
  // 自动忽略的键把依据带在标签上，建议来源仍用 `mock.match.ignoreSource.*` 那组措辞（「忽略参数」列表已成历史，词还同源）
  if (source === 'manual') return t('mock.stability.manualKeyTip')
  return source === 'auto' ? evidenceText(key) : t(`mock.match.ignoreSource.${source}`)
}

function reasonText(item: MockMatchSuggestion): string {
  return t(`mock.stability.reason.${item.reason ?? 'dynamicValueShape'}`)
}

function evidenceText(key: string): string {
  if (RISK_KEYS.has(key)) return t('mock.stability.reason.highRisk')
  if (SEMANTIC_KEYS.has(key)) return t('mock.stability.reason.semanticKey')
  return t('mock.stability.reason.dynamicValueShape')
}

function applySuggestion(item: MockMatchSuggestion) {
  if (match.value == null) return
  // 只插忽略行，建议行留在分析快照里不删：视图按忽略行过滤这一条，来源配色才认得出它是「来自建议」
  addIgnoreRow(match.value, item.key)
}

async function applyAllSuggestions() {
  if (applicableSuggestions.value.length === 0) return
  try {
    await showConfirm(t('mock.stability.applyAllConfirm', { count: applicableSuggestions.value.length }))
  } catch (err) {
    return
  }
  for (const item of [...applicableSuggestions.value]) applySuggestion(item)
}

function undoIgnore(key: string) {
  if (match.value == null) return
  // 名单那一半在 removeIgnoreRow 里一起办，条件表的 ✕ 走的是同一颗
  removeIgnoreRow(match.value, key)
}

function undoPath() {
  if (match.value == null) return
  if (match.value.pathOriginal != null && match.value.pathOriginal !== '') {
    match.value.path = match.value.pathOriginal
  }
  match.value.pathOriginal = undefined
  match.value.parameterizedSegmentIndex = null
  if (derivation.value != null) derivation.value.pathParameterized = false
}

async function analyze() {
  if (!canAnalyze.value || analyzing.value) return
  analyzing.value = true
  try {
    const request = props.record.id != null
      ? { ruleId: props.record.ruleId, recordId: props.record.id }
      : {
        ruleId: props.record.ruleId,
        method: props.record.source?.method,
        url: props.record.source?.url ?? props.record.url,
      }
    const result = await analyzeMockMatch(request, { silentError: true })
    if (result?.derivation == null || match.value == null) return
    match.value.derivation = result.derivation
    // 自动忽略只有落成忽略行才被引擎承认；此前只回填 derivation，「重新分析」点下去界面里什么都不变
    applyAutoIgnoredKeys(match.value, result.autoIgnoredKeys)
    if (result.pathSuggested != null) {
      match.value.pathOriginal = result.pathOriginal ?? match.value.pathOriginal ?? match.value.path
      match.value.path = result.pathSuggested
      match.value.pathType = 'glob'
      match.value.derivation.pathParameterized = true
      // 已应用参数化，移除对应建议避免重复提示
      match.value.derivation.suggestions = match.value.derivation.suggestions
        .filter(it => it.reason !== 'pathParameterizable')
    }
  } catch (err) {
    showNotify({ message: t('mock.match.analyzeFailed'), type: 'warning', duration: 1200 })
  } finally {
    analyzing.value = false
  }
}

async function showConfirm(message: string) {
  await showConfirmDialog({
    title: t('mock.stability.applyAll'),
    message,
    confirmButtonText: t('mock.stability.apply'),
    cancelButtonText: t('common.cancel'),
  })
}
</script>

<style scoped>
.stability-panel {
  /* 外框读 global.css 的 .section-card，这里只补面板自身的正文色（主题切换下必须显式取色） */
  color: var(--van-text-color);
  /* 分区与行改由 cell-group / cell 承担后，四条内衬在这个面板上收口：
     组标题的默认内衬是恒定 16px（左右那份会把标题从卡片的内容左缘推出去，且不跟字号），
     所以只留上距当块间距、行高取相对档；cell 的横向内衬归零——卡片已给过 sp-lg，
     而 global.css 的 .van-cell:after 读的正是这个变量，缩进为 0 时分割线才仍是整行宽。
     纵向收到 sp-xs 是让单行格落在原先 --app-control-height 那一档高度上。 */
  --van-cell-group-title-padding: var(--app-sp-md) 0 0;
  --van-cell-group-title-line-height: 1.5;
  --van-cell-horizontal-padding: 0;
  --van-cell-vertical-padding: var(--app-sp-xs);
}

/* 档位靠字形与语义色本身，不写文字：三枚都用 Vant 的实心图标，字形与颜色成对写在模板的属性上，
   这里只剩两件事——别被相邻列挤扁，以及字形档读全站裸图标的单源 --app-glyph-size。 */
.sev {
  flex: none;
  font-size: var(--app-glyph-size);
}

.panel-head {
  gap: var(--app-sp-lg);
}

.head-side {
  gap: var(--app-sp-md);
  flex: none;
}

.panel-stamp {
  white-space: nowrap;
}

.block-head {
  gap: var(--app-sp-md);
  margin-bottom: var(--app-sp-xs);
}

/* 标题与计数靠左、批量动作靠右，比 justify=space-between 更能在长标题下保住右缘 */
.head-spacer {
  flex: 1 1 auto;
}

/* 图标与动作走的是插槽，插槽内容不带 Vant 的槽类（那些类只在 icon / is-link 属性分支上生成），
   列间距因此沿用原先每行的 sp-md。 */
.key-cell,
.path-cell {
  gap: var(--app-sp-md);
}

/* Vant 把 title/value 各分 flex:1 且 value 右对齐：键名列会吃掉半行，说明被推到右半里靠右排。
   键名列收成原先那 8md 定宽（说明列才不会被上一条的键长推来推去），说明列翻成左对齐。 */
.key-cell :deep(.van-cell__title) {
  flex: none;
  width: calc(var(--van-font-size-md) * 8);
}

/* 说明是唯一要说服人的字段，宁可折行也不打点——Vant 的 value 天生不打点，字色也已在 text-2 档
   （原先自排的 hint 取 text-3，暗色下压不住卡片底） */
.key-cell :deep(.van-cell__value) {
  min-width: 0;
  text-align: left;
}

.key-name {
  display: block;
}

/* 动作收成文字链接：DevTools 的 issue 动作（Learn more / Ignore issue）不是描边按钮。
   带 loading 的面板工具（重新分析）仍用按钮，链接给不出进行中状态。 */
.link-action {
  flex: none;
  color: var(--van-primary-color);
  font-size: var(--van-font-size-md);
  white-space: nowrap;
  cursor: pointer;
}

.link-action:hover {
  text-decoration: underline;
}

.link-action-off {
  color: var(--van-text-color-3);
  cursor: default;
}

.link-action-off:hover {
  text-decoration: none;
}

.path-value {
  display: block;
  word-break: break-all;
}

.path-original {
  display: block;
  margin-top: var(--app-sp-xs);
  word-break: break-all;
}

.panel-empty {
  margin: var(--app-sp-sm) 0 0;
}

.panel-hint {
  margin: var(--app-sp-md) 0 0;
  color: var(--van-warning-color);
  font-size: var(--van-font-size-sm);
}
</style>