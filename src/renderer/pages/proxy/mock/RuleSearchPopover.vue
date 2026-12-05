<template>
  <OverlayScrollbarsComponent class="search-result" :style="width > 0 ? { width: width + 'px' } : null"
    :options="scrollOptions" defer>
    <van-list :error="rules?.length == 0" :error-text="$t('common.searchNoMatch')">
      <van-cell center class="rule-snap-item" is-link v-for="rule in rules" :key="rule._id"
        @click="emit('select', rule)">
        <template #title>
          <van-row class="result-title-row" align="center" :wrap="false">
            <span class="result-name truncate" v-tip="rule.name">{{ rule.name }}</span>
            <span class="result-desc truncate" v-tip="rule.desc">{{ rule.desc }}</span>
          </van-row>
        </template>
        <template #value>
          <div>
            <van-icon class="iconfont icon-edit icon-action action-glyph action-glyph--primary"
              @click.stop="emit('edit', rule)" />
            <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
              @click.stop="emit('delete', rule)" />
          </div>
        </template>
        <template #right-icon>
          <van-icon class="iconfont icon-arrow van-cell__right-icon" />
        </template>
      </van-cell>
    </van-list>
  </OverlayScrollbarsComponent>
</template>

<script lang="ts" setup>
import type { ProxyMock } from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { scrollOptions } from '../../../common/scroll'

defineProps<{
  rules: ProxyMock.MockRule[] | null
  width: number
}>()

const emit = defineEmits<{
  (e: 'select', rule: ProxyMock.MockRule): void
  (e: 'edit', rule: ProxyMock.MockRule): void
  (e: 'delete', rule: ProxyMock.MockRule): void
}>()
</script>

<style scoped>
.search-result {
  max-height: 50vh;
}

.rule-snap-item {
  width: 100%;
}

/* Vant 把 __title 与 __value 都设成 flex:1（均分），__title 的 min-width 默认 auto 又按内容撑开，
   名称+描述一长就把放编辑/删除图标的 __value 顶出可见区。这里让标题可缩、值只占自身宽：
   截断交还给标题里的 .result-desc，按钮恒在右侧。 */
.rule-snap-item :deep(.van-cell__title) {
  flex: 1 1 0;
  min-width: 0;
}

.rule-snap-item :deep(.van-cell__value) {
  flex: none;
}

/* 名称与描述单行并排：名称封顶一档、描述吃剩余并截断。
   收缩必须偏给描述：默认两边 shrink 都是 1，溢出量按 basis（全文宽）比例摊，
   更长的描述会把名称挤回原样——只抬 max-width 才看不出变化。 */
.result-title-row {
  gap: var(--app-sp-md);
  min-width: 0;
}

.result-name {
  flex: 0 1 auto;
  max-width: calc(var(--van-font-size-md) * 20);
  min-width: 0;
}

.result-desc {
  flex: 1 999 auto;
  min-width: 0;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}
</style>
