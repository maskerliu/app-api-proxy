<template>
  <div class="history-panel">
    <template v-if="ownerReady">
      <div class="history-storage" :class="{ 'is-degraded': store.storageError !== '' }">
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

      <van-row class="history-filters" :wrap="false">
        <mini-select class="history-session" :model-value="store.sessionId" :options="sessionOptions" font-size="sm"
          @change="onSessionChange" />
        <mini-select class="history-status" :model-value="store.statusClass" :options="statusOptions" font-size="sm"
          align="end" @change="onStatusChange" />
      </van-row>

      <van-row class="history-search-row" :wrap="false">
        <!-- 与实时列表共用 record-search：同一套高度、灰底与动作区口径 -->
        <van-search v-model="keywordDraft" show-action class="record-search history-search"
          :placeholder="$t('history.searchPlaceholder')" @search="applyKeyword" @clear="applyKeyword">
          <template #left-icon>
            <van-icon class="iconfont icon-search" size="var(--van-font-size-md)" />
          </template>
          <template #action>
            <van-icon class="iconfont icon-check action-icon" v-tip="$t('history.searchTip')"
              @click="applyKeyword" />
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
              class="history-row-check" @click.stop @change="store.toggleSelect(item._id)" />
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
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SessionRecordSummaryDoc } from '@shared/session.models'
import { HistoryRecordStore } from '../../store'
import { formatBytes } from '../../common/format'
import { methodTagType, type TagType } from '../../common/tag'
import { scrollOptions } from '../../common/scroll'
import MiniSelect from '../components/MiniSelect.vue'

const { t } = useI18n()
const store = HistoryRecordStore()

const ownerReady = computed(() => store.ownerUid !== '')
const keywordDraft = ref(store.keyword)
const favoriteDraft = ref(store.favoriteOnly)
watch(() => store.keyword, (value) => { keywordDraft.value = value })
watch(() => store.favoriteOnly, (value) => { favoriteDraft.value = value })

const sessionOptions = computed(() => [
  { label: t('history.allSessions'), value: '' },
  ...store.sessions.map(it => ({ label: it.label, value: it._id })),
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
  margin-top: var(--app-sp-tight);
}

.history-storage {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--app-sp-sm);
  min-width: 0;
  padding: 0 var(--app-sp-sm);
  font-size: var(--van-font-size-xs);
  color: var(--van-text-color-3);
}

.history-storage.is-degraded {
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

.history-filters {
  flex: none;
  gap: var(--app-sp-sm);
}

.history-session {
  flex: 1 1 60%;
  min-width: 0;
}

.history-status {
  flex: 1 1 40%;
  min-width: 0;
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
