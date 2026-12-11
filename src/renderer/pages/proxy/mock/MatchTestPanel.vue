<template>
  <div class="section-card test-section">
    <van-row class="section-title" align="center" justify="space-between" :wrap="false">
      <span>{{ $t('mock.match.test') }}</span>
    </van-row>
    <van-row class="test-row" align="center">
      <mini-select v-model="testMethod" class="match-select method-select" :options="methodOptions" font-size="md"
        v-tip="$t('mock.match.method')" />
      <van-field v-model="testUrl" class="control-field test-url"
        :placeholder="$t('mock.match.testUrlPlaceholder')" />
      <van-button size="mini" type="primary" class="match-mini-button" :loading="testing" @click="runTest">
        {{ $t('mock.match.testRun') }}
      </van-button>
      <van-icon class="iconfont icon-refresh icon-action action-glyph" v-tip="$t('mock.match.testSeed')" @click="seedTest" />
    </van-row>
    <div class="test-saved-hint">{{ $t('mock.match.testSavedOnly') }}</div>
    <!-- 只有 POST 才展示请求体：其余方法按空正文测试，隐藏的输入不会偷偷参与判定 -->
    <van-field v-if="testMethod === 'POST'" v-model="testBody" type="textarea" rows="2" autosize
      class="control-field test-body" :placeholder="$t('mock.match.testBody')" />
    <div v-if="testError" class="test-error">{{ testError }}</div>
    <div v-if="testHit != null" class="section-card is-success test-hit">
      <div class="test-hit-title">
        <span class="test-hit-url truncate" v-tip="testHitUrlText">{{ testHitUrlText }}</span>
        <span class="test-hit-level">{{ testHitLevelText }}</span>
      </div>
      <div v-if="testHit.meta?.ignoredKeys?.length" class="test-hit-meta">
        {{ $t('mock.match.testIgnored', { keys: testHit.meta.ignoredKeys.join(',') }) }}
      </div>
      <div class="test-hit-meta">
        {{ $t('mock.match.testOrdering', {
          value: $t(orderingLabelKey(testHit.meta?.ordering ?? 'updated-at'))
        }) }}
      </div>
      <div v-if="testHit.explain?.conditions?.length" class="explain-list">
        <van-row v-for="(condition, idx) in testHit.explain.conditions" :key="idx" class="explain-row"
          :class="{ 'is-failed': !condition.passed, 'is-ignored': condition.ignored }" align="center" :wrap="false">
          <van-tag plain :type="condition.passed ? 'success' : 'danger'" class="explain-tag">
            {{ testHit.explain ? $t(`mock.miss.dim.${condition.dimension}`) : '' }}
          </van-tag>
          <span class="explain-key mono">{{ condition.key }}</span>
          <span class="explain-value truncate">{{ condition.expected }}</span>
          <span v-if="condition.ignored" class="explain-ignored">{{ $t('mock.match.ignored') }}</span>
        </van-row>
      </div>
    </div>
    <mock-miss-panel v-if="testMiss != null" :miss="testMiss" @ignore-key="onIgnoreMissKey" @loosen="onLoosen"
      @edit="emit('edit')" />
  </div>
</template>

<script lang="ts" setup>
import type {
  MatchMockResponse, MockMatchOrdering, MockMissDiagnostic, MockMissFailure,
} from '@shared/mock.models'
import MockMissPanel from './MockMissPanel.vue'
import MiniSelect from '../../components/MiniSelect.vue'

interface Option {
  value: string
  label: string
}

defineProps<{
  methodOptions: Option[]
  testing: boolean
  testError: string
  testHit: MatchMockResponse | null
  testMiss: MockMissDiagnostic | null
  testHitUrlText: string
  testHitLevelText: string
  orderingLabelKey: (ordering: MockMatchOrdering) => string
  seedTest: () => void
  runTest: () => void
  onIgnoreMissKey: (failure: MockMissFailure) => void
  onLoosen: () => void
}>()

const testMethod = defineModel<string>('testMethod', { required: true })
const testUrl = defineModel<string>('testUrl', { required: true })
const testBody = defineModel<string>('testBody', { required: true })
const emit = defineEmits<{ edit: [] }>()
</script>

<style scoped>
.section-title {
  /* 颜色/字号/字重见 global.css 的 .section-title，这里只留这一行自己的排布 */
  gap: var(--app-sp-lg);
  margin-bottom: var(--app-sp-md);
}

.test-row {
  gap: var(--app-sp-md);
}

.test-body {
  margin-top: var(--app-sp-md);
}

.test-saved-hint {
  margin-top: var(--app-sp-sm);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
}

.test-url {
  flex: 1 1 calc(var(--van-font-size-md) * 15.4);
  min-width: 0;
}

.test-error {
  margin-top: var(--app-sp-md);
  color: var(--van-danger-color);
  font-size: var(--van-font-size-sm);
}

.test-hit {
  /* 描边、底色、内边距读 global.css 的 .section-card + is-success，这里只留它与上方表单的间距 */
  margin-top: var(--app-sp-lg);
}

.test-hit-title {
  display: flex;
  align-items: baseline;
  gap: var(--app-sp-xs);
  color: var(--van-success-color);
  font-size: var(--van-font-size-md);
  font-weight: 500;
}

/* URL 段吃掉剩余宽度并省略，等级固定不缩，窄窗口下也始终可见 */
.test-hit-url {
  flex: 1 1 auto;
  min-width: 0;
}

.test-hit-level {
  flex: none;
}

.test-hit-meta {
  margin-top: var(--app-sp-xs);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  overflow-wrap: anywhere;
}

.explain-list {
  margin-top: var(--app-sp-md);
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-xs);
}

.explain-row {
  gap: var(--app-sp-md);
  font-size: var(--van-font-size-sm);
}

.explain-tag {
  flex: none;
}

.explain-key {
  flex: none;
}

.explain-value {
  min-width: 0;
  color: var(--van-text-color-2);
}

.explain-ignored {
  flex: none;
  color: var(--van-text-color-3);
}

.is-failed .explain-value {
  color: var(--van-danger-color);
}

.is-ignored {
  opacity: 0.65;
}

.match-select {
  flex: none;
}

/* Method / Path 两枚下拉同宽（两行标签已经都是 4.8 档对齐左缘，只差右缘）：按 Method 那一档，
   它要装最长的 OPTIONS，往下收到 Path 原先的 6.3 档会让两个使用点（这里 + 试匹配行）一起变窄。 */
.method-select {
  width: var(--match-select-width);
}
</style>
