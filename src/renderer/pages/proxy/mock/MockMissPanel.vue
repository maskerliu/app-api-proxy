<template>
  <section class="section-card is-warning">
    <van-row tag="header" class="miss-head" align="center" :wrap="false">
      <van-icon class="iconfont icon-warning miss-icon" />
      <span class="miss-summary truncate" v-tip="titleText">{{ titleText }}</span>
      <van-popover v-model:show="showDetail" placement="bottom-end" teleport="body" :offset="[0, 6]">
        <mock-miss-detail :miss="miss" :degraded="degraded" @ignore-key="onIgnore" @loosen="onLoosen" @edit="onEdit" />
        <template #reference>
          <van-button size="mini" plain type="warning">{{ $t('mock.miss.viewDetail') }}</van-button>
        </template>
      </van-popover>
    </van-row>
  </section>
</template>

<script lang="ts" setup>
import type { MockMissDiagnostic, MockMissFailure } from '@shared/mock.models'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import MockMissDetail from './MockMissDetail.vue'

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

const showDetail = ref(false)
const scorePercent = computed(() => Math.round((Number(props.miss?.score) || 0) * 100))

const titleText = computed(() => {
  if (props.miss?.recordName) {
    return t('mock.miss.title', { record: props.miss.recordName, score: scorePercent.value })
  }
  return t('mock.miss.noCandidate')
})

// 动作交给外层后往往会打开别的面板/弹窗，先收起诊断浮层，避免两层浮层叠在一起
function onIgnore(failure: MockMissFailure) {
  showDetail.value = false
  emit('ignore-key', failure)
}

function onLoosen() {
  showDetail.value = false
  emit('loosen')
}

function onEdit() {
  showDetail.value = false
  emit('edit')
}
</script>

<style scoped>
.miss-head {
  gap: var(--app-sp-lg);
}

.miss-summary {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-warning-color);
  font-size: var(--van-font-size-md);
}

.miss-icon {
  flex: none;
}
</style>
