<template>
  <OverlayScrollbarsComponent v-if="groups.length > 0" class="import-detail" :options="scrollOptions" defer>
    <div v-for="group in groups" :key="group.key" class="import-group">
      <div class="import-group-head">
        <span class="import-group-title">{{ group.title }}</span>
        <van-tag plain>{{ group.total }}</van-tag>
      </div>
      <div v-for="(row, index) in group.rows" :key="index" class="import-item">
        <span v-if="row.where" class="import-where mono">{{ row.where }}</span>
        <span class="import-item-text truncate" v-tip="row.tip">{{ row.text }}</span>
      </div>
      <div v-if="group.more > 0" class="hint import-more">
        {{ $t('mock.import.more', { count: group.more }) }}
      </div>
    </div>
  </OverlayScrollbarsComponent>
  <div v-else-if="preview != null || result != null" class="hint import-detail-empty">
    {{ $t('mock.import.noIssue') }}
  </div>
</template>

<script lang="ts" setup>
import type { MockPackImportResult, MockPackPreviewResult } from '@shared/mock.pack'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { scrollOptions } from '../../../common/scroll'

interface DetailRow { where: string, text: string, tip: string }
interface DetailGroup { key: string, title: string, total: number, rows: DetailRow[], more: number }

defineProps<{
  /** 预览/结果页的明细分组；空数组时由下方空态顶上 */
  groups: DetailGroup[]
  preview: MockPackPreviewResult | null
  result: MockPackImportResult | null
}>()
</script>

<style scoped>
/* 明细区是数据面：全局 body 的 user-select: none 挡的是整页拖蓝，但包内 URL、字段名、错误 detail 要能
   划出去贴给别人。放行只写在这块自己的类上，不上提成 .van-dialog__content 那条（全站共享面，见 R4 14.2 Q8）。
   被省略号截断的那行也划得到全文——DOM 里存的是完整值，截断只是视觉。 */
.import-detail {
  flex: 1;
  min-height: 0;
  user-select: text;
}

.import-detail-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 明细行原先一行贴一行（组内 0 沟道），缩一档字号后补上同行沟道：行距取行内密排档里偏松的一档，
   组与组之间再走区块级留白，否则「哪几行属于这一组」只能靠标题颜色认。 */
.import-group {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-lg);
}

.import-group+.import-group {
  margin-top: var(--app-sp-2xl);
}

.import-group-head {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
}

.import-group-title {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 明细是逐行核对的数据，不是正文：字号降到次级一档（设置值 +2，与上面三行配置那档 +4 同一来源缩放，
   不写死 px），整页只降这一档就够拉开——明细行原本与配置行同字号，读起来像同一组控件 */
.import-item {
  display: flex;
  align-items: center;
  font-size: var(--van-font-size-sm);
  gap: var(--app-sp-md);
  min-width: 0;
}

.import-where {
  flex: none;
  color: var(--van-text-color-2);
}

.import-item-text {
  /* 明细的状态句是这一区的主文本：Vant 的 cell 自己不带 color 规则，而这些行不是 cell，
     不显式上色就一路继承 UA 黑色（暗色实测 rgb(0,0,0) 压在弹窗底色 rgb(28,28,30) 上读不出）。
     定位那一格是次级信息，走 text-2，两档的分工与全站键值行同一口径。 */
  color: var(--van-text-color);
  flex: 1;
  min-width: 0;
}
</style>
