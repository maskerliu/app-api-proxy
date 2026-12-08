<template>
  <div class="miss-panel">
    <van-row class="miss-title" align="center" :wrap="false">
      <span class="miss-title-text truncate" v-tip="titleText">{{ titleText }}</span>
    </van-row>

    <div v-if="degraded" class="miss-degraded">{{ $t('mock.miss.degraded') }}</div>

    <div v-if="miss.failures?.length > 0" class="miss-list">
      <div v-for="(failure, idx) in miss.failures" :key="idx" class="miss-item">
        <van-row class="miss-item-head" align="center" :wrap="false">
          <span class="miss-dimension">{{ dimensionText(failure.dimension) }}</span>
          <!-- 「忽略该参数」只给 Query 那一维：Header 侧本期没有忽略语义，条件表也不给 Header 行这一档运算符，
               在这里摆一颗按钮等于把一个点了没用的动作放在最像能解决问题位置上 -->
          <van-button v-if="failure.key && failure.dimension === 'query'" size="small" plain type="primary"
            @click="onIgnore(failure)">
            {{ $t('mock.miss.ignoreKey') }}
          </van-button>
          <van-button v-else-if="failure.detail === 'extraKeys'" size="small" plain type="warning" @click="onLoosen">
            {{ $t('mock.miss.loosen') }}
          </van-button>
          <span v-else-if="failure.detail" class="miss-detail truncate" v-tip="detailText(failure.detail)">{{
            detailText(failure.detail) }}</span>
        </van-row>
        <div class="miss-line">
          <span class="miss-line-label">{{ $t('mock.miss.expected') }}</span>
          <span class="miss-line-value mono">{{ failure.expected }}</span>
        </div>
        <div class="miss-line">
          <span class="miss-line-label">{{ $t('mock.miss.actual') }}</span>
          <span class="miss-line-value mono">{{ failure.actual }}</span>
        </div>
      </div>
    </div>
    <div v-else-if="!degraded" class="miss-empty hint">{{ $t('mock.miss.noCandidate') }}</div>

    <van-row class="miss-actions" justify="end" :wrap="false">
      <van-button size="small" plain type="primary" @click="onEdit">{{ $t('mock.miss.editRecord') }}</van-button>
      <van-button size="small" plain @click="onLoosen">{{ $t('mock.miss.loosen') }}</van-button>
      <van-button class="btn-icon-only" size="small" plain v-tip="$t('mock.miss.copy')"
        :aria-label="$t('mock.miss.copy')" @click="copyDiagnosis">
        <template #icon>
          <van-icon class="iconfont icon-copy" />
        </template>
      </van-button>
    </van-row>
  </div>
</template>

<script lang="ts" setup>
import type { MockMissDiagnostic, MockMissFailure } from '@shared/mock.models'
import { showNotify } from 'vant'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { copyToClipboard } from '../../../common/clipboard'

const props = defineProps<{
  miss: MockMissDiagnostic
  degraded?: boolean
}>()
const emit = defineEmits<{
  'ignore-key': [failure: MockMissFailure]
  loosen: []
  edit: []
}>()
const { t } = useI18n()

const scorePercent = computed(() => Math.round((Number(props.miss?.score) || 0) * 100))

const titleText = computed(() => {
  if (props.miss?.recordName) {
    return t('mock.miss.title', { record: props.miss.recordName, score: scorePercent.value })
  }
  return t('mock.miss.noCandidate')
})

function dimensionText(dimension: string): string {
  return t(`mock.miss.dim.${dimension}`)
}

function detailText(detail: string): string {
  const known = ['conditionMismatch', 'extraKeys', 'bodyOversize', 'bodyUnreadable', 'bodyParseFailed']
  return known.indexOf(detail) >= 0 ? t(`mock.miss.detail.${detail}`) : detail
}

// 动作交给外层后往往会打开别的面板/弹窗，先收起浮层由外层负责，避免两层浮层叠在一起
function onIgnore(failure: MockMissFailure) {
  emit('ignore-key', failure)
}

function onLoosen() {
  emit('loosen')
}

function onEdit() {
  emit('edit')
}

async function copyDiagnosis() {
  const text = buildMarkdown()
  try {
    await copyToClipboard(text)
    showNotify({ message: t('mock.miss.copied'), type: 'success', duration: 800 })
  } catch (err) {
    showNotify({ message: t('mock.miss.copyFailed'), type: 'warning', duration: 1200 })
  }
}

// 复制为可读 Markdown；服务端诊断已脱敏，这里不再还原任何值
function buildMarkdown(): string {
  const lines: string[] = []
  lines.push(`### ${titleText.value}`)
  if (props.degraded) lines.push(`> ${t('mock.miss.degraded')}`)
  if (props.miss?.failures?.length > 0) {
    lines.push('')
    lines.push(`| ${t('mock.miss.dimension')} | ${t('mock.miss.expected')} | ${t('mock.miss.actual')} |`)
    lines.push('| --- | --- | --- |')
    for (const failure of props.miss.failures) {
      lines.push(`| ${dimensionText(failure.dimension)} | ${failure.expected} | ${failure.actual} |`)
    }
  }
  return lines.join('\n')
}
</script>

<style scoped>
/* 弹层被 teleport 到 body，不在 #app 子树里，拿不到 #app 那条 font-size: var(--van-font-size-md)。
   不显式声明，没写字号的后代（图标等）就会退回 body 的 16px，既不跟字号设置缩放，也比正文档大一档。 */
.miss-panel {
  box-sizing: border-box;
  font-size: var(--van-font-size-md);
  width: min(360px, calc(100vw - 32px));
  padding: var(--app-sp-xl) var(--app-sp-2xl);
}

.miss-title {
  gap: var(--app-sp-md);
}

.miss-title-text {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-warning-color);
  font-size: var(--van-font-size-md);
}

.miss-degraded {
  margin-top: var(--app-sp-lg);
  padding: var(--app-sp-sm) var(--app-sp-lg);
  border-radius: var(--van-radius-md);
  background: color-mix(in srgb, var(--van-warning-color) 16%, transparent);
  color: var(--van-warning-color);
  font-size: var(--van-font-size-sm);
}

.miss-list {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-md);
  max-height: min(50vh, 360px);
  margin-top: var(--app-sp-lg);
  overflow-y: auto;
}

.miss-item {
  padding: var(--app-sp-md) var(--app-sp-lg);
  border-radius: var(--van-radius-md);
  background: var(--van-background-2);
  font-size: var(--van-font-size-sm);
}

.miss-item-head {
  gap: var(--app-sp-md);
}

.miss-dimension {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color-2);
}

.miss-line {
  display: flex;
  gap: var(--app-sp-md);
  margin-top: var(--app-sp-xs);
}

.miss-line-label {
  flex: none;
  color: var(--van-text-color-3);
}

.miss-line-value {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-all;
}

.miss-detail {
  min-width: 0;
  color: var(--van-text-color-3);
}

.miss-empty {
  margin-top: var(--app-sp-lg);
  font-size: var(--van-font-size-sm);
}

.miss-actions {
  gap: var(--app-sp-md);
  margin-top: var(--app-sp-lg);
}

/* 浮层里的按钮与应用内弹窗同一口径：Vant small 自带 2.5md 的高度与偏心的小内边距，
   放在面板里比输入框和同排的纯图标按钮（.btn-icon-only，2.2md）都高半档，一排看起来参差。
   行内动作只收高度；页脚这三枚按弹窗 footer 那组写：控件基准高 + 正文字号 + 同一档左右内边距 */
.miss-panel :deep(.van-button) {
  height: var(--app-control-height);
}

.miss-actions :deep(.van-button:not(.btn-icon-only)) {
  padding: 0 var(--app-sp-3xl);
  font-size: var(--van-font-size-md);
}
</style>
