<template>
  <section class="section-card stability-panel">
    <van-row tag="header" class="panel-head" align="center" justify="space-between" :wrap="false">
      <van-row class="panel-head-main" align="center" :wrap="false">
        <span class="section-title">{{ $t('mock.stability.title') }}</span>
        <!-- 建议的汇总与批量动作并进标题行：这一组不再单独占一行组标题 -->
        <van-row v-if="listSuggestions.length > 0" class="panel-suggest-head"
          :class="hasActionableSuggestion ? 'panel-suggest-head--warning' : 'panel-suggest-head--info'"
          align="center" :wrap="false">
          <!-- 与逐条建议同一套等级语义：有要处理的 E1~E4 用警告色，只剩 E5 告知项时退回信息色。
               整段文字随行色走，图标不再单独上色，两者始终一致 -->
          <van-icon class="iconfont sev" :class="hasActionableSuggestion ? 'icon-warning' : 'icon-info'" />
          <span>{{ $t('mock.stability.suggestions') }}</span>
          <van-tag round :type="hasActionableSuggestion ? 'warning' : 'primary'">{{ listSuggestions.length }}</van-tag>
          <span v-if="applicableSuggestions.length > 1" class="link-action link-action-end" @click="applyAllSuggestions">
            {{ $t('mock.stability.applyAll') }}
          </span>
        </van-row>
        <span v-if="listSuggestions.length === 0 && ignoredKeys.length === 0 && !pathActionable && !pathParameterized"
          class="hint truncate" v-tip="$t('mock.stability.empty')">
          {{ $t('mock.stability.empty') }}
        </span>
      </van-row>
      <van-row class="head-side" align="center" :wrap="false">
        <span v-if="lastAnalyzed !== ''" class="panel-stamp hint">
          {{ $t('mock.stability.lastAnalyzed', { time: lastAnalyzed }) }}
        </span>
        <van-loading v-if="analyzing" type="spinner" size="var(--app-glyph-size)"
          color="var(--van-primary-color)" />
        <van-icon v-else class="iconfont icon-diagnostic icon-action action-glyph"
          :class="canAnalyze ? 'action-glyph--primary' : 'action-glyph--disabled'"
          v-tip="$t('mock.match.autoAnalyze')"
          @click="canAnalyze && !analyzing && analyze()" />
      </van-row>
    </van-row>

    <van-cell-group v-if="listSuggestions.length > 0" class="suggest-group">
      <!-- 分级只画在最左侧的图标上：E1~E4 是要处理的「!」，E5 只是告知的「i」；档位码退到 title 备查，不再占一列 -->
      <van-cell v-for="item in listSuggestions" :key="`${item.evidence}-${item.key}`" class="key-cell" center
        :value="item.evidence === 'E5' ? $t('mock.stability.semanticKeep') : reasonText(item)">
        <template #icon>
          <van-icon class="iconfont sev" :class="item.evidence === 'E5' ? 'icon-info' : 'icon-warning'"
            :color="item.evidence === 'E5' ? 'var(--van-primary-color)' : 'var(--van-warning-color)'"
            v-tip="`${item.evidence} · ${reasonText(item)}`" />
        </template>
        <template #title>
          <span class="key-name mono truncate" v-tip="item.key">{{ item.key }}</span>
        </template>
        <template #right-icon>
          <van-icon v-if="item.evidence !== 'E5'" class="iconfont icon-ignore icon-action action-glyph action-glyph--primary"
            v-tip="$t('mock.stability.apply')" @click="applySuggestion(item)" />
        </template>
      </van-cell>
    </van-cell-group>
    <p v-if="hasSemanticSuggestion" class="hint panel-hint">{{ $t('mock.stability.suggestionHint') }}</p>

    <!-- 这一组只剩组标题（标签已并进标题行），cell-group 默认的上下发丝线会画在空内容上，
         看起来像一条孤立的分割线；没有单元格就不需要它 -->
    <van-cell-group :border="false">
      <!-- 标签与标题同一行：标签列吃满余下宽度并在列内换行，折下来的下一行左缘仍从标题右侧起 -->
      <template #title>
        <van-row class="block-head ignored-head" align="center" :wrap="false">
          <van-icon class="iconfont icon-check sev" color="var(--van-success-color)" />
          <span>{{ $t('mock.stability.autoIgnored') }}</span>
          <van-tag plain type="primary">{{ ignoredKeys.length }}</van-tag>
          <span v-if="ignoredKeys.length === 0" class="hint">{{ $t('mock.stability.noAutoIgnored') }}</span>
          <!-- ✕ 即撤销，只挂在撤销得动的来源上（自动 / 建议）；手动键的删除入口唯一在条件表，去处写在它的 tooltip 上。
               与条件表那枚 ✕ 现在做的是同一件事：摘忽略行之外还抹掉 derivation.autoIgnoredKeys（两颗都走 `match.ts` 的
               `dropAutoIgnoredKey`），不抹下次切到 standard 档重建条件时会把这枚键原样捞回来。 -->
          <van-row v-else class="tag-list ignored-tags" align="center">
            <van-tag v-for="key in ignoredKeys" :key="key" plain
              :closeable="ignoreSource(key) !== 'manual'"
              :type="ignoreSource(key) === 'suggestion' ? 'warning' : 'primary'" v-tip="ignoreTitle(key)"
              @close="undoIgnore(key)">
              {{ key }}
            </van-tag>
          </van-row>
        </van-row>
      </template>
    </van-cell-group>

    <!-- 「已参数化」那句与它的还原动作，Path 输入框下面那一行已经说了同一句话（那里才是 Path 的编辑面），
         这一格只留宿主给不了的入口：把还能参数化这件事落成可点的动作 -->
    <van-cell-group v-if="pathActionable">
      <template #title>
        <van-row class="block-head" align="center" :wrap="false">
          <van-icon class="iconfont icon-info sev" color="var(--van-primary-color)" />
          <span>{{ $t('mock.stability.path') }}</span>
        </van-row>
      </template>
      <van-cell class="path-cell" center>
        <template #title>
          <span class="path-value mono">{{ match.path }}</span>
        </template>
        <template #right-icon>
          <span class="link-action" :class="{ 'link-action-off': !canAnalyze }" @click="analyze">
            {{ $t('mock.stability.pathApply') }}
          </span>
        </template>
      </van-cell>
    </van-cell-group>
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
// 汇总行的图标沿用逐条建议的等级配色：还有 E1~E4 就报警告，只剩 E5 告知项时用信息色
const hasActionableSuggestion = computed(() => applicableSuggestions.value.length > 0)
const hasSemanticSuggestion = computed(() => listSuggestions.value.some(it => it.evidence === 'E5'))
const ignoredKeys = computed(() => ignoredKeysOf(match.value?.query?.conditions ?? []))
const pathParameterized = computed(() => derivation.value?.pathParameterized === true)
const isPathDynamic = computed(() => /\*/.test(match.value?.path ?? ''))
// 已参数化那一态由 Path 输入框下面那行说（那是 Path 的编辑面），这一格只在「还能参数化」时出现
const pathActionable = computed(
  () => pathSuggestion.value != null || (isPathDynamic.value && !pathParameterized.value))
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
  /* 分区与行改由 cell-group / cell 承担后，四条内衬在这个面板上收口：
     组标题的默认内衬是恒定 16px（左右那份会把标题从卡片的内容左缘推出去，且不跟字号），
     所以块间距与「标题—首行」的下距都写进这把 padding 的三个支（上 sp-md、下 sp-xs），
     站点不再另给 .block-head 补 margin；行高取相对档；cell 的横向内衬归零——卡片已给过 sp-lg，
     而分割线自 2026-12-04 起全站顶齐单元格两端，不再读这个变量。
     纵向收到 sp-xs 是让单行格落在原先 --app-control-height 那一档高度上。 */
  --van-cell-group-title-padding: var(--app-sp-md) 0 var(--app-sp-xs);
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

/* 标题与上方各卡（请求标识 / 匹配条件 / Body）同档：那几处把 .section-title 读成次级文字色，
   这里若沿用 global 的正文色会比上头的标题重一档。
   标题定宽不换行：英文标题在窄列里折成两行会把标题行撑高，空间不够时先让右侧说明省略 */
.section-title {
  color: var(--van-text-color-2);
  flex: none;
  white-space: nowrap;
}

.panel-head-main {
  flex: 1 1 auto;
  min-width: 0;
  gap: var(--app-sp-md);
}

/* 建议汇总在标题行内占满剩余宽度，批量动作靠 auto 外边距钉在这段的右缘；
   字号比面板标题低一档，读作标题旁的附注而不是第二个标题 */
.panel-suggest-head {
  flex: 1 1 auto;
  min-width: 0;
  gap: var(--app-sp-sm);
  font-size: var(--van-font-size-sm);
}

/* 图标无自己的颜色，继承行色：汇总文案与等级图标用同一种颜色 */
.panel-suggest-head--warning {
  color: var(--van-warning-color);
}

.panel-suggest-head--info {
  color: var(--van-primary-color);
}

/* 组标题已并入面板头，这一组改用上距与头行分开 */
.suggest-group {
  margin-top: var(--app-sp-sm);
}

.head-side {
  gap: var(--app-sp-md);
  flex: none;
}

.block-head {
  gap: var(--app-sp-md);
}

/* 标签列在标题行内吃满余下宽度并在列内换行：下一行左缘落在标题右侧，而不是回到整行最左 */
.ignored-tags {
  flex: 1 1 0;
  min-width: 0;
  margin-top: 0;
}

/* 批量动作钉在行尾：长标题下比 justify=space-between 更保得住右缘，也不必为空占位再摆一枚 span */
.link-action-end {
  margin-left: auto;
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
  white-space: nowrap;
  cursor: pointer;
}

/* 下划线只给能点的那一枚：不可用态不必再反向覆盖一条 :hover */
.link-action:not(.link-action-off):hover {
  text-decoration: underline;
}

/* 不可用态读文字档位，不读 -3：暗色 Vant 把 -3 钉成 #4d4d4d、压在卡片 #1c1c1e 上几乎读不出，
   与 global.css 的 .action-glyph--disabled 同源（那条是同一裁决改的） */
.link-action-off {
  color: var(--van-text-color-2);
  cursor: default;
}

/* 长路径要断得开；块化随「已参数化」那行一起撤——只剩一行，不需要 block 才换得了行 */
.path-value {
  word-break: break-all;
}

/* 字号与字色档走 global .hint（模板已挂），这句只多一个警告色与它的上距 */
.panel-hint {
  margin: var(--app-sp-md) 0 0;
  color: var(--van-warning-color);
}
</style>