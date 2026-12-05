<template>
  <div v-if="hasManifest" class="share-scenes">
    <div class="share-scenes-head">
      <span class="share-head-label">{{ $t('settings.share.scenesLabel') }}</span>
      <!-- 全选与清空合成一枚裸图标开关：字形与下方场景复选框同尺寸，左缘与复选框同一条竖线 -->
      <van-icon class="iconfont icon-select-all icon-action share-select-all"
        :class="{ 'is-all': allSelected, 'is-disabled': busy || overview == null }"
        v-tip="allSelected ? $t('settings.share.clearSelection') : $t('settings.share.selectAll')"
        @click="!busy && overview != null && emit('toggle-select-all')" />
      <span class="hint share-scenes-summary truncate" v-tip="overviewSummary">{{ overviewSummary }}</span>
      <!-- 搜索与工具动作并进标题行：下面只留场景清单，工具不再单独占两行 -->
      <div class="share-scene-tools">
        <van-field :model-value="sceneQuery" :disabled="busy || overview == null"
          @update:model-value="emit('update:sceneQuery', $event)"
          class="share-scene-search" :border="false"
          :placeholder="$t('settings.share.searchPlaceholder')" clearable />
        <!-- 读取中清单还没有值，但搜索、全选与「重新读取」都常驻；动作置灰，按钮改成读取中 -->
        <van-button class="btn-icon-only" size="mini" plain :disabled="busy"
          v-tip="busy ? $t('settings.share.rereadBusy') : $t('settings.share.rereadAction')"
          @click="emit('reload-overview')">
          <van-icon class="iconfont icon-refresh share-reread-icon" :class="{ 'is-spinning': busy }" />
        </van-button>
      </div>
    </div>
    <div class="share-scenes-body">
      <template v-if="overview != null">
        <van-checkbox-group :model-value="checkedKeys" @update:model-value="emit('update:checkedKeys', $event)" class="share-scene-list">
          <van-checkbox v-for="scene in filteredScenes" :key="scene.key" :name="scene.key" shape="square" class="share-scene">
            <span class="share-scene-name truncate" v-tip="scene.name">{{ scene.name }}</span>
            <span class="hint share-scene-meta num">{{ scene.meta }}</span>
          </van-checkbox>
        </van-checkbox-group>
        <div v-if="filteredScenes.length === 0" class="hint share-unavailable">{{ $t('settings.share.noMatch') }}</div>
        <div v-if="overview.unavailable.length > 0" class="hint share-unavailable">
          {{ $t('settings.share.unavailableNote', { count: overview.unavailable.length }) }}
        </div>
      </template>
    </div>
  </div>
  <div v-else class="hint share-restore-empty">{{ restoreEmptyText }}</div>
</template>

<script setup lang="ts">
import type { MockShareRemoteOverview, MockShareSceneSummary } from '@shared/mock.share'

defineProps<{
  hasManifest: boolean
  overview: MockShareRemoteOverview | null
  sceneQuery: string
  checkedKeys: string[]
  filteredScenes: Array<MockShareSceneSummary & { meta: string }>
  allSelected: boolean
  overviewSummary: string
  restoreEmptyText: string
  busy: boolean
}>()

const emit = defineEmits<{
  'update:sceneQuery': [value: string]
  'update:checkedKeys': [value: string[]]
  'toggle-select-all': []
  'reload-overview': []
}>()
</script>

<style scoped>
.share-head-label,
.share-scene-meta,
.share-unavailable {
  color: var(--van-text-color-2);
}

.share-scene:not(:last-child):after {
  position: absolute;
  box-sizing: border-box;
  content: ' ';
  pointer-events: none;
  right: 0;
  bottom: 0;
  left: 0;
  border-bottom: 1px solid var(--van-cell-border-color);
  transform: scaleY(0.5);
}

/* 远端场景整块收进一枚圆角框：配置区不再用一条通栏横线收尾，区块边界由这枚框划出；
   线型与 Vant 单元格分割线一致——1px 经 scale(.5) 落在视觉 0.5px，不再单用虚线 */
.share-scenes {
  position: relative;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: var(--van-field-label-width) minmax(0, 1fr);
  column-gap: var(--van-padding-sm);
  font-size: var(--van-font-size-md);
  padding: var(--app-sp-xs) var(--van-padding-sm) var(--app-sp-sm);
  border: 0;
  border-radius: var(--van-radius-md);
}

.share-scenes::after {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--van-border-color);
  border-radius: calc(var(--van-radius-md) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

/* 标题行横跨两列：标签占表单那条标签沟道，摘要紧跟着它排在值列。
   早先这一行整块住在第 1 列（标签列），30 来字的摘要被 6.2em 宽挤成三行，还把下方的场景列表压到只剩一行。 */
.share-scenes-head {
  grid-column: 1 / -1;
  align-items: center;
  display: flex;
  gap: var(--van-padding-sm);
  padding: var(--van-cell-vertical-padding) 0;
  line-height: var(--van-cell-line-height);
}

.share-scenes-head .share-head-label {
  flex: none;
  width: var(--van-field-label-width);
  text-align: left;
}

.share-scenes-head .hint {
  min-width: 0;
}

.share-head-label {
  display: block;
  text-align: left;
}

.share-scene-list {
  grid-column: 2;
  min-width: 0;
}

.share-scene {
  position: relative;
  margin: 0;
  padding: var(--van-cell-vertical-padding) 0;
}

.share-scene :deep(.van-checkbox__label) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1;
  gap: var(--app-sp-lg);
  min-width: 0;
  line-height: var(--van-cell-line-height);
}

.share-scene-name {
  min-width: 0;
}

.share-scene-meta {
  flex: none;
}

.share-unavailable {
  grid-column: 2;
  padding-top: var(--app-sp-sm);
}

.share-restore-empty {
  padding: var(--app-sp-lg) 0;
  text-align: center;
}

.share-scenes-body {
  grid-column: 2;
  min-width: 0;
}

.share-scenes-summary {
  flex: 0 1 auto;
  min-width: 0;
}

/* 工具组贴标题行右缘：搜索框可缩，三枚动作不缩 */
.share-scene-tools {
  align-items: center;
  display: flex;
  flex: none;
  gap: var(--app-sp-sm);
  margin-left: auto;
}

.share-scene-search {
  --van-cell-vertical-padding: 0;
  flex: 0 1 150px;
  min-width: 0;
  padding: 0;
}

.share-reread-icon.is-spinning {
  animation: share-reread-spin .9s linear infinite;
}

@keyframes share-reread-spin {
  to { transform: rotate(360deg); }
}

/* 全选开关：字形读复选框那一档尺寸，左缘仍与下方复选框落在同一条竖线。
   外壳走 .icon-action（裸图标动作：悬停浮底色），它自带一档内边距，这里用等量负的左外边距抵掉，
   字形不被推离竖线；上下不抵，正好用来撑开点击面。 */
.share-scenes-head .share-select-all.iconfont {
  margin-left: calc(var(--app-sp-tight) * -1);
  font-size: var(--van-checkbox-size);
  color: var(--van-text-color-3);
}

.share-scenes-head .share-select-all.is-all {
  color: var(--van-primary-color);
}

.share-scenes-head .share-select-all.is-disabled {
  opacity: .35;
  pointer-events: none;
}
</style>
