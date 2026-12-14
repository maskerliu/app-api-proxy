<template>
  <div class="history-panel">
    <!-- 模式切换与存储状态同行；ownerReady 之前也保留切换入口，避免卡在历史页无法返回实时 -->
    <div class="history-storage" :class="{ 'is-degraded': store.storageError !== '' }">
      <slot name="mode" />
      <!-- 存储状态条与实时 Mock 状态条同款线框：文字与刷新收在框内，模式切换留在框外 -->
      <div v-if="ownerReady" class="history-status-bar">
        <template v-if="store.storageError !== ''">
          <i class="iconfont icon-warning history-storage-icon" />
          <span class="history-storage-text truncate" v-tip="store.storageError">{{ $t('history.degraded') }}</span>
          <van-icon class="iconfont icon-refresh icon-action action-glyph history-storage-refresh"
            v-tip="$t('history.retry')" @click="store.loadStorage()" />
        </template>
        <template v-else-if="store.storage != null">
          <span class="history-storage-text truncate" v-tip="storageTip">{{ usageText }}</span>
          <i v-if="store.storage.droppedRecords > 0" class="iconfont icon-warning history-storage-icon is-warn"
            v-tip="$t('history.dropped', { count: store.storage.droppedRecords })" />
          <van-icon class="iconfont icon-refresh icon-action action-glyph history-storage-refresh"
            v-tip="$t('history.refresh')" @click="store.loadStorage()" />
        </template>
      </div>
    </div>

    <template v-if="ownerReady">
      <van-row class="history-filters" :wrap="false">
        <mini-select class="history-session" :model-value="store.sessionId" :options="sessionOptions" font-size="sm"
          @change="onSessionChange" />
        <mini-select class="history-status" :model-value="store.statusClass" :options="statusOptions" font-size="sm"
          align="end" @change="onStatusChange" />
      </van-row>

      <van-row class="history-search-row" :wrap="false">
        <van-search v-model="keywordDraft" class="record-search history-search"
          :placeholder="$t('history.searchPlaceholder')" @search="applyKeyword" @clear="applyKeyword">
          <template #left-icon>
            <van-icon class="iconfont icon-search" size="var(--van-font-size-md)" />
          </template>
        </van-search>
        <van-checkbox v-model="favoriteDraft" shape="square" class="history-fav-filter"
          icon-size="var(--van-checkbox-size)" @change="onFavoriteChange">
          {{ $t('history.favoriteOnly') }}
        </van-checkbox>
      </van-row>

      <div v-if="store.selectMode" class="history-select-bar">
        <span class="history-select-text">{{ $t('history.selected', { count: store.selectedCount }) }}</span>
        <van-button class="history-select-btn" size="mini" plain @click="store.selectAll()">
          {{ $t('history.selectAll') }}
        </van-button>
        <van-button class="history-select-btn" size="mini" type="danger" plain :disabled="store.selectedCount === 0"
          @click="removeSelected">
          {{ $t('history.delete') }}
        </van-button>
      </div>

      <OverlayScrollbarsComponent class="history-list" :options="scrollOptions" defer>
        <div v-if="store.loading" class="history-state">
          <van-loading vertical>{{ $t('common.loading') }}</van-loading>
        </div>
        <van-empty v-else-if="store.error !== ''" class="history-state" image="error" :description="store.error">
          <van-button size="small" type="primary" plain @click="store.refresh()">
            {{ $t('history.retry') }}
          </van-button>
        </van-empty>
        <van-empty v-else-if="store.items.length === 0" class="history-state" image="search"
          :description="$t('history.empty')">
          <div class="hint">{{ $t('history.emptyHint') }}</div>
        </van-empty>
        <template v-else>
          <div v-for="item in store.items" :key="item._id" class="list-row history-row"
            :class="{ 'is-selected': isSelected(item), 'is-active': store.activeId === item._id }"
            @click="onRowClick(item)">
            <van-checkbox v-if="store.selectMode" :model-value="isSelected(item)" shape="square"
              class="history-row-check" @click.stop @update:model-value="store.toggleSelect(item._id)" />
            <van-tag :type="methodTagType(item.method ?? '')" class="method-square">
              {{ (item.method ?? '?').charAt(0) }}
            </van-tag>
            <div class="history-row-main">
              <div class="history-row-url truncate" v-tip="item.url">{{ item.url }}</div>
              <div class="history-row-meta">
                <van-tag plain :type="statusTagType(item.statusCode)">{{ statusText(item.statusCode) }}</van-tag>
                <span class="num">{{ formatTime(item.capturedAt) }}</span>
                <span v-if="item.time != null" class="num">{{ item.time }}ms</span>
                <van-icon v-if="item.isMock" class="iconfont icon-shuiguan history-row-mock"
                  v-tip="$t('history.mock')" />
              </div>
            </div>
            <van-icon v-if="!store.selectMode" class="iconfont icon-refresh history-row-replay"
              :class="{ 'is-busy': replayingId === item._id }" v-tip="$t('proxy.replay')"
              @click.stop="onReplay(item)" />
            <van-icon :name="item.favorite === true ? 'star' : 'star-o'" class="history-row-star"
              :class="{ 'is-on': item.favorite === true }"
              v-tip="item.favorite === true ? $t('history.unfavorite') : $t('history.favorite')"
              @click.stop="store.toggleFavorite(item)" />
          </div>
          <div class="history-more">
            <van-button v-if="store.hasMore" size="small" plain :loading="store.loadingMore"
              @click="store.loadMore()">
              {{ $t('history.loadMore') }}
            </van-button>
            <span v-else class="hint">{{ $t('history.noMore') }}</span>
          </div>
        </template>
      </OverlayScrollbarsComponent>

      <van-row class="history-footer" justify="space-between" align="center" :wrap="false">
        <span class="history-footer-count">{{ $t('history.loaded', { count: store.items.length }) }}</span>
        <van-button size="mini" plain @click="store.toggleSelectMode()">
          {{ store.selectMode ? $t('common.cancel') : $t('history.batch') }}
        </van-button>
      </van-row>
    </template>
    <div v-else class="history-state">
      <van-loading vertical>{{ $t('history.waiting') }}</van-loading>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { showToast } from 'vant'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ProxyMock } from '@shared/proxy.models'
import type { SessionRecordSummaryDoc } from '@shared/session.models'
import { HistoryRecordStore } from '../../store'
import { formatBytes, shortSessionLabel } from '../../common/format'
import { methodTagType, type TagType } from '../../common/tag'
import { scrollOptions } from '../../common/scroll'
import MiniSelect from '../components/MiniSelect.vue'

const emit = defineEmits<{
  (event: 'replay', payload: { record: ProxyMock.ProxyRequestRecord, replayOf: string }): void
}>()

const { t } = useI18n()
const store = HistoryRecordStore()
const replayingId = ref('')

const ownerReady = computed(() => store.ownerUid !== '')
const keywordDraft = ref(store.keyword)
const favoriteDraft = ref(store.favoriteOnly)
watch(() => store.keyword, (value) => { keywordDraft.value = value })
watch(() => store.favoriteOnly, (value) => { favoriteDraft.value = value })

const sessionOptions = computed(() => [
  { label: t('history.allSessions'), value: '' },
  ...store.sessions.map(it => ({ label: shortSessionLabel(it.label), value: it._id })),
])
const statusOptions = computed(() => [
  { label: t('history.statusAll'), value: '' },
  { label: '2xx', value: '2xx' },
  { label: '3xx', value: '3xx' },
  { label: '4xx', value: '4xx' },
  { label: '5xx', value: '5xx' },
  { label: t('history.statusError'), value: 'error' },
])

const usageText = computed(() => {
  const info = store.storage
  if (info == null) return ''
  return t('history.usage', {
    used: formatSize(info.usedBytes),
    limit: formatSize(info.sizeLimitBytes),
    records: info.recordCount,
    sessions: info.sessionCount,
    days: info.retentionDays,
  })
})
const storageTip = computed(() => {
  const info = store.storage
  if (info == null) return ''
  const parts = [usageText.value]
  if (info.droppedRecords > 0) parts.push(t('history.dropped', { count: info.droppedRecords }))
  if (info.lastCleanupAt != null) parts.push(t('history.lastCleanup', { time: formatTime(info.lastCleanupAt) }))
  return parts.join('\n')
})

function formatSize(bytes?: number): string {
  const value = Math.max(0, Number(bytes) || 0)
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
  return formatBytes(value)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTime(at?: number): string {
  if (at == null || !Number.isFinite(at)) return ''
  const date = new Date(at)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function statusText(statusCode?: number): string {
  return statusCode == null ? '---' : String(statusCode)
}

function statusTagType(statusCode?: number): TagType {
  if (statusCode == null) return 'default'
  if (statusCode >= 200 && statusCode < 300) return 'success'
  if (statusCode >= 400 && statusCode < 500) return 'warning'
  if (statusCode >= 500) return 'danger'
  return 'primary'
}

function isSelected(item: SessionRecordSummaryDoc): boolean {
  return store.selected.includes(item._id)
}

function onRowClick(item: SessionRecordSummaryDoc) {
  if (store.selectMode) {
    store.toggleSelect(item._id)
    return
  }
  void store.openRecord(item)
}

// 列表只有摘要，重放前先按 recordId 取完整记录；取不到时给一次可读提示
async function onReplay(item: SessionRecordSummaryDoc): Promise<void> {
  if (replayingId.value !== '') return
  replayingId.value = item._id
  const record = await store.fetchRecordForReplay(item)
  replayingId.value = ''
  if (record == null) {
    showToast(t('history.replayFailed'))
    return
  }
  emit('replay', { record, replayOf: item.recordId })
}

function onSessionChange(value: string) {
  void store.setSession(value)
}

function onStatusChange(value: string) {
  void store.setStatusClass(value as '' | '2xx' | '3xx' | '4xx' | '5xx' | 'error')
}

function applyKeyword() {
  void store.setKeyword(keywordDraft.value)
}

function onFavoriteChange(value: unknown) {
  void store.setFavoriteOnly(value === true)
}

async function removeSelected() {
  await store.removeSelected()
}
</script>

<style scoped>
.history-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--app-sp-sm);
  min-height: 0;
  /* 与实时模式的状态行同一起点：模式切换在这两处都紧贴工具栏下方 */
  margin-top: var(--app-sp-sm);
}

.history-storage {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--app-sp-sm);
  min-width: 0;
  min-height: var(--app-context-row-height);
  padding: 0 0 0 var(--app-sp-sm);
}

/* 与实时 Mock 状态条同一套线框：同样的底色、圆角、0.5px 描边与紧排内边距 */
.history-status-bar {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  box-sizing: border-box;
  min-height: var(--app-context-row-height);
  gap: var(--app-sp-md);
  /* 纵向不留内边距：刷新图标自带 26px 热区，再叠加内边距会把这条撑到比 Mock 状态条高 */
  padding: 0 var(--app-sp-lg);
  border-radius: var(--van-radius-md);
  background: var(--van-gray-1);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.history-status-bar::after {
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

.history-storage.is-degraded .history-status-bar {
  color: var(--van-danger-color);
}

.history-storage-text {
  min-width: 0;
  flex: 1 1 auto;
}

.history-storage-icon {
  flex: none;
  font-size: var(--app-glyph-size);
  color: var(--van-danger-color);
}

.history-storage-icon.is-warn {
  color: var(--van-warning-color);
}

.history-storage-refresh {
  flex: none;
}

/* 与实时目标端/节流行同一套列宽和内距：左侧吃满剩余宽度，右侧定宽 */
.history-filters {
  flex: none;
  gap: var(--app-sp-lg);
  padding-left: var(--app-sp-sm);
  /* 面板 gap 只有 sp-sm，这里补足到 sp-lg，与实时档位行的上内距一致 */
  margin-top: calc(var(--app-sp-lg) - var(--app-sp-sm));
}

.history-session {
  flex: 1 1 auto;
  min-width: 0;
}

.history-status {
  flex: none;
  width: var(--app-picker-fixed-width);
}

.history-search-row {
  flex: none;
  align-items: center;
  gap: var(--app-sp-sm);
}

.history-search {
  flex: 1 1 auto;
  min-width: 0;
}

.history-fav-filter {
  flex: none;
  font-size: var(--van-font-size-sm);
  color: var(--van-text-color-2);
}

.history-select-bar {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--app-sp-sm);
  padding: 0 var(--app-sp-sm);
  font-size: var(--van-font-size-xs);
  color: var(--van-text-color-2);
}

.history-select-text {
  flex: 1 1 auto;
  min-width: 0;
}

.history-select-btn {
  flex: none;
}

.history-list {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
}

.history-state {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--app-sp-3xl) 0;
}

.history-row {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
  padding: var(--app-sp-md) var(--app-sp-lg);
}

.history-row.is-active {
  background: color-mix(in srgb, var(--van-primary-color) 8%, transparent);
}

.history-row-check {
  flex: none;
}

.history-row-main {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  gap: var(--app-sp-sm);
}

.history-row-url {
  font-size: var(--van-font-size-md);
  font-weight: 500;
  color: var(--van-text-color);
  direction: ltr;
  text-align: left;
}

.history-row-meta {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
  overflow: hidden;
  font-size: var(--van-font-size-xs);
  color: var(--van-text-color-3);
}

.history-row-meta > * {
  flex-shrink: 0;
}

.history-row-mock {
  font-size: calc(var(--van-font-size-md) * 1.1);
  color: var(--van-warning-color);
}

.history-row-replay {
  flex: none;
  padding: var(--app-sp-xs);
  font-size: calc(var(--van-font-size-md) * 1.1);
  color: var(--van-text-color-3);
  cursor: pointer;
}

.history-row-replay:hover {
  color: var(--van-primary-color);
}

.history-row-replay.is-busy {
  opacity: .4;
  pointer-events: none;
}

.history-row-star {
  flex: none;
  padding: var(--app-sp-xs);
  font-size: calc(var(--van-font-size-md) * 1.2);
  color: var(--van-gray-5);
  cursor: pointer;
}

.history-row-star.is-on {
  color: var(--van-warning-color);
}

.history-more {
  display: flex;
  justify-content: center;
  padding: var(--app-sp-lg) 0;
}

.history-footer {
  flex: none;
  padding: 0 var(--app-sp-sm);
}

.history-footer-count {
  font-size: var(--van-font-size-xs);
  color: var(--van-text-color-3);
}
</style>
