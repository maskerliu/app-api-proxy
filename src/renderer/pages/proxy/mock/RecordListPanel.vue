<template>
  <OverlayScrollbarsComponent class="border-bg record-list" :options="scrollOptions" defer>
    <van-empty v-if="ruleId != null && recordTotal === 0 && !isNew && !recordLoading" image="search"
      image-size="64" :description="$t('mock.recordsEmpty')" />
    <van-empty v-else-if="recordTotal > 0 && recordRows.length === 0" image="search" image-size="64"
      :description="$t('mock.list.noMatch')">
      <van-button size="mini" plain type="primary" @click="emit('clear-filter')">
        {{ $t('mock.list.clearFilter') }}
      </van-button>
    </van-empty>
    <van-list>
      <van-cell v-if="isNew && draft != null" center clickable class="record-row record-draft-row"
        @click="emit('focus-draft')">
        <template #title>
          <div class="record-line">
            <span class="record-title truncate">{{ draft.name || $t('mock.editor.newRecord') }}</span>
            <van-tag plain type="warning" class="record-draft-tag">{{ $t('mock.editor.unsaved') }}</van-tag>
          </div>
        </template>
        <!-- v-if 必须挂在插槽本身：挂在里面的 div 上时 Vant 仍会渲染空的 label 节点，
             那 5.6px 上边距会把 title 列撑高，居中后文字与右侧 × 就错开了 -->
        <template v-if="draft.url" #label>
          <div class="record-line record-line--meta">
            <span class="record-path mono truncate">{{ draft.url }}</span>
          </div>
        </template>
        <template #right-icon>
          <van-icon class="iconfont icon-cancel icon-action record-action record-action--muted"
            @click.stop="emit('clear-draft')" />
        </template>
      </van-cell>
      <van-cell center clickable v-for="row in recordRows" :key="row.record.id"
        @click="emit('select', row.record)" :data-record-id="row.record.id" class="list-row record-row"
        :class="{ 'is-selected': row.record.id === curRecordId, 'record-flash': row.record.id === flashRecordId }">
        <template #title>
          <div class="record-line">
            <van-tag v-if="row.summary" :type="methodTagType(row.summary.method)" class="method-square"
              v-tip="row.summary.method">
              {{ row.summary.method.charAt(0) }}
            </van-tag>
            <span class="record-title truncate" v-tip="row.titleHint">
              <span class="record-title-text truncate">{{ row.title }}</span>
            </span>
          </div>
        </template>
        <template #label>
          <div class="record-line record-line--meta">
            <span v-if="row.servesVariant" class="record-meta truncate"
              v-tip="$t('mock.editor.servesVariantHint', { name: row.servingVariantName || $t('mock.editor.variantName') })">
              {{ $t(row.servingLabelKey, { name: row.servingVariantName }) }}
            </span>
            <van-tag v-if="row.warning" plain :type="warningTagType(row.warning.type)" class="record-warn"
              v-tip="warningTitle(row.record)">
              <van-icon class="iconfont icon-warning" />
              {{ $t(warningLabelKey(row.warning.type)) }}
              <template v-if="row.warningExtra > 0">+{{ row.warningExtra }}</template>
            </van-tag>
            <span class="record-status-group">
              <van-tag v-if="row.summary" plain :type="levelTagType(row.summary.level)" class="record-level"
                v-tip="$t(`mock.match.levelHint.${row.summary.level}`)">
                {{ $t(`mock.match.level.${row.summary.level}`) }}
              </van-tag>
              <van-tag plain :type="row.statusOk ? 'success' : 'danger'" class="record-status mono"
                v-tip="`HTTP ${row.statusCode}`">
                {{ row.statusCode }}
              </van-tag>
            </span>
          </div>
        </template>
        <template #right-icon>
          <van-icon class="iconfont icon-delete icon-action record-action record-action--danger"
            @click.stop="emit('delete', row.record.id)" />
        </template>
      </van-cell>
      <van-cell v-if="recordHasMore" clickable center class="record-load-more-cell" @click="emit('load-more')">
        <template #title>
          <span class="record-load-more">
            {{ recordLoading ? $t('common.loading') : $t('mock.loadMore') }}
          </span>
        </template>
      </van-cell>
    </van-list>
  </OverlayScrollbarsComponent>
</template>

<script lang="ts" setup>
import type { ProxyMock } from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { methodTagType } from '../../../common/tag'
import { scrollOptions } from '../../../common/scroll'
import type { RecordRow } from './recordRow'
import { levelTagType, warningLabelKey, warningTagType } from './recordRow'

defineProps<{
  ruleId?: string | null
  recordRows: RecordRow[]
  recordTotal: number
  recordLoading: boolean
  recordHasMore: boolean
  isNew: boolean
  draft: ProxyMock.MockRecord | null
  curRecordId: string | null
  flashRecordId: string | null
  warningTitle: (record: ProxyMock.MockRecord) => string
}>()

const emit = defineEmits<{
  (e: 'clear-filter'): void
  (e: 'select', record: ProxyMock.MockRecord): void
  (e: 'delete', id: string): void
  (e: 'load-more'): void
  (e: 'focus-draft'): void
  (e: 'clear-draft'): void
}>()
</script>

<style scoped>
/* 记录行：两行固定结构（标识行 + 元信息行），行高收住，长文本统一尾部省略 */
.record-row {
  /* 行内尺寸随全局字号缩放：正文 md 为基准，配色块按 md 的 0.77 倍跟随 */
  --record-line-font: var(--van-font-size-md);
  --record-chip-font: calc(var(--record-line-font) * 0.8);
  --record-row-pad-x: calc(var(--record-line-font) * 0.8);
  font-size: var(--record-line-font);
  padding: calc(var(--record-line-font) * 0.5) var(--record-row-pad-x);
  min-height: calc(var(--record-line-font) * 3.7);
}

.record-row :deep(.van-cell__title) {
  min-width: 0;
}

.record-row :deep(.van-cell__label) {
  margin-top: calc(var(--record-line-font) * 0.4);
  min-width: 0;
}

/* 记录 item 的分割线与行内元素同一起点：左右各留本行自己的横向内边距，
   而不是 Vant 默认的 --van-padding-md——这行的 padding 已被收窄到 0.8em，
   照 16px 缩进会让线比方法色块晚起笔。 */
.record-row:after {
  left: var(--record-row-pad-x);
  right: var(--record-row-pad-x);
}

.record-line {
  display: flex;
  align-items: center;
  gap: calc(var(--record-line-font) * 0.4);
  min-width: 0;
  overflow: hidden;
}

.record-line--meta {
  gap: calc(var(--record-line-font) * 0.5);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
  line-height: 1.78;
  min-width: 0;
}

.record-status-group {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--record-line-font) * 0.3);
  margin-left: auto;
  flex-shrink: 0;
}

.record-level {
  flex: none;
  cursor: default;
}

.record-status {
  flex: none;
  font-weight: 600;
}

.record-title {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color);
  font-size: var(--van-font-size-md);
  font-weight: 600;
  line-height: 1.54;
}

.record-title-text {
  display: inline-block;
  max-width: 100%;
  vertical-align: bottom;
}

.record-path {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color-3);
}

/* 徽标带变体名，允许收缩截断（nowrap/ellipsis 走全局 .truncate），上限用 em 跟着本行字号缩放。
   变体应答是「返回哪份响应」的属性而不是开关状态，所以不跟规则的启用一样用绿色，
   否则同一行里绿字既表示启用又表示选过变体，读不出区别。 */
.record-meta {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 10em;
  color: var(--van-text-color-2);
}

/* 告警只显示第一条，其余折叠成 +N，完整说明放在 title 里 */
.record-warn {
  flex: none;
}

.record-warn :deep(.van-icon) {
  /* 文本行内图标跟随所在行的字号 */
  font-size: 1em;
}

/* 行内操作：内边距、圆角、hover 底色读 global.css 的 .icon-action，这里只留字号与颜色语义 */
.record-action {
  margin-left: .4em;
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-lg);
}

.record-action--danger:hover {
  color: var(--van-danger-color);
}

.record-action--muted:hover {
  color: var(--van-text-color);
}

.record-load-more-cell {
  padding: .46em .77em;
}

.record-list {
  flex: 1 1 auto;
  min-height: 0;
}

.record-load-more {
  color: var(--van-primary-color);
  font-size: var(--van-font-size-sm);
}

/* 草稿行：与正式记录区分，避免用户以为已落盘 */
.record-draft-row {
  background: color-mix(in srgb, var(--van-warning-color) 12%, transparent);
}

.record-flash {
  animation: record-flash 1.2s ease-out;
}

@keyframes record-flash {
  0% {
    background: color-mix(in srgb, var(--van-primary-color) 24%, transparent);
  }

  100% {
    background: transparent;
  }
}
</style>
