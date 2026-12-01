<template>
  <section class="section-card is-warning">
    <van-row tag="header" class="miss-head" align="center" :wrap="false">
      <van-row class="miss-title" align="center" :wrap="false">
        <van-icon name="warning-o" class="miss-icon" />
        <span v-if="miss.recordName" class="truncate" v-tip="$t('mock.miss.title', { record: miss.recordName, score: scorePercent })">{{ $t('mock.miss.title', {
          record: miss.recordName, score: scorePercent
        }) }}</span>
        <span v-else>{{ $t('mock.miss.noCandidate') }}</span>
      </van-row>
      <van-icon name="description" class="icon-action action-glyph" v-tip="$t('mock.miss.copy')"
        @click="copyDiagnosis" />
    </van-row>

    <div v-if="degraded" class="miss-degraded">{{ $t('mock.miss.degraded') }}</div>

    <div v-if="miss.failures?.length > 0" class="miss-table">
      <div class="miss-row miss-row-head">
        <span>{{ $t('mock.miss.dimension') }}</span>
        <span>{{ $t('mock.miss.expected') }}</span>
        <span>{{ $t('mock.miss.actual') }}</span>
        <span>{{ $t('mock.miss.action') }}</span>
      </div>
      <div v-for="(failure, idx) in miss.failures" :key="idx" class="miss-row">
        <span class="miss-dimension">{{ dimensionText(failure.dimension) }}</span>
        <span class="miss-value mono truncate" v-tip="failure.expected">{{ failure.expected }}</span>
        <span class="miss-value mono truncate" v-tip="failure.actual">{{ failure.actual }}</span>
        <van-row class="miss-action" align="center" :wrap="false">
          <!-- 「忽略该参数」只给 Query 那一维：Header 侧本期没有忽略语义，条件表也不给 Header 行这一档运算符，
               在这里摆一颗按钮等于把一个点了没用的动作放在最像能解决问题位置上 -->
          <van-button v-if="failure.key && failure.dimension === 'query'" size="mini" plain type="primary"
            @click="emit('ignore-key', failure)">
            {{ $t('mock.miss.ignoreKey') }}
          </van-button>
          <van-button v-else-if="failure.detail === 'extraKeys'" size="mini" plain type="warning"
            @click="emit('loosen')">
            {{ $t('mock.miss.loosen') }}
          </van-button>
          <span v-else class="miss-detail truncate">{{ failure.detail ? detailText(failure.detail) : '' }}</span>
        </van-row>
      </div>
    </div>

    <van-row tag="footer" class="miss-actions" justify="end">
      <van-button size="mini" plain type="primary" @click="emit('edit')">{{ $t('mock.miss.editRecord') }}</van-button>
      <van-button size="mini" plain @click="emit('loosen')">{{ $t('mock.miss.loosen') }}</van-button>
      <van-button size="mini" plain @click="copyDiagnosis">{{ $t('mock.miss.copy') }}</van-button>
    </van-row>
  </section>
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

const miss = computed(() => props.miss)
const scorePercent = computed(() => Math.round((Number(props.miss?.score) || 0) * 100))

function dimensionText(dimension: string): string {
  return t(`mock.miss.dim.${dimension}`)
}

function detailText(detail: string): string {
  const known = ['conditionMismatch', 'extraKeys', 'bodyOversize', 'bodyUnreadable', 'bodyParseFailed']
  return known.indexOf(detail) >= 0 ? t(`mock.miss.detail.${detail}`) : detail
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
  lines.push(`### ${t('mock.miss.title', {
    record: miss.value?.recordName ?? '', score: scorePercent.value
  })}`)
  if (props.degraded) lines.push(`> ${t('mock.miss.degraded')}`)
  if (miss.value?.failures?.length > 0) {
    lines.push('')
    lines.push(`| ${t('mock.miss.dimension')} | ${t('mock.miss.expected')} | ${t('mock.miss.actual')} |`)
    lines.push('| --- | --- | --- |')
    for (const failure of miss.value.failures) {
      lines.push(`| ${dimensionText(failure.dimension)} | ${failure.expected} | ${failure.actual} |`)
    }
  }
  return lines.join('\n')
}
</script>

<style scoped>
.miss-head {
  gap: var(--app-sp-lg);
}

.miss-title {
  gap: var(--app-sp-md);
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-warning-color);
  font-size: var(--van-font-size-md);
}

.miss-icon {
  flex: none;
}

.miss-degraded {
  margin-top: var(--app-sp-md);
  padding: var(--app-sp-sm) var(--app-sp-lg);
  border-radius: var(--van-radius-md);
  background: color-mix(in srgb, var(--van-warning-color) 16%, transparent);
  color: var(--van-warning-color);
  font-size: var(--van-font-size-sm);
}

.miss-table {
  margin-top: var(--app-sp-lg);
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-xs);
}

.miss-row {
  display: grid;
  grid-template-columns: calc(var(--van-font-size-md) * 4.9) minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 0.9fr);
  align-items: center;
  gap: var(--app-sp-md);
  padding: var(--app-sp-sm) var(--app-sp-md);
  border-radius: var(--van-radius-md);
  background: var(--van-background-2);
  font-size: var(--van-font-size-sm);
}

.miss-row-head {
  background: transparent;
  color: var(--van-text-color-3);
}

.miss-dimension {
  color: var(--van-text-color-2);
}

.miss-value {
  min-width: 0;
  word-break: break-all;
}

.miss-action {
  min-width: 0;
}

.miss-detail {
  min-width: 0;
  color: var(--van-text-color-3);
}

.miss-actions {
  gap: var(--app-sp-md);
  margin-top: var(--app-sp-lg);
}
</style>