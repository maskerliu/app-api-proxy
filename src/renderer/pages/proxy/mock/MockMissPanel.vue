<template>
  <section class="section-card is-warning miss-card">
    <van-row tag="header" class="miss-head" align="center" :wrap="false">
      <van-icon class="iconfont icon-warning miss-icon" />
      <span class="miss-summary truncate" v-tip="titleText">{{ titleText }}</span>
      <van-popover v-model:show="showDetail" :placement="detailPlacement" teleport="body" :offset="[0, 6]">
        <mock-miss-detail :miss="miss" :degraded="degraded" @ignore-key="onIgnore" @loosen="onLoosen" @edit="onEdit" />
        <template #reference>
          <van-button size="mini" plain type="warning" class="miss-detail-btn" @click="pickPlacement">{{
            $t('mock.miss.viewDetail') }}</van-button>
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
// 诊断浮层比触发按钮高得多：测试面板常常落在窗口下半区，固定 bottom-end 会把浮层顶出窗口底边。
// 打开前按按钮上下两侧的可用空间挑方向，哪边宽松往哪边弹
const detailPlacement = ref<'top-end' | 'bottom-end'>('bottom-end')

function pickPlacement(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  detailPlacement.value = window.innerHeight - rect.bottom >= rect.top ? 'bottom-end' : 'top-end'
}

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
/* 与上方测试行拉开与命中卡片（.test-hit）相同的距离，结果不要贴住输入行 */
.miss-card {
  margin-top: var(--app-sp-lg);
}

/* 图标与总结文字同一色调：之前只有总结显式取 warning，图标落回正文色，前后看起来是两种提示 */
.miss-head {
  gap: var(--app-sp-lg);
  color: var(--van-warning-color);
}

/* popover 的 reference 是普通 flex 子项，默认可收缩：总结一行变长时会把按钮压窄成竖排文字 */
.miss-head :deep(.van-popover__wrapper) {
  flex: none;
}

.miss-detail-btn {
  height: var(--app-control-height);
  font-size: var(--van-font-size-sm);
  white-space: nowrap;
}

.miss-summary {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--van-font-size-md);
}

.miss-icon {
  flex: none;
}
</style>
