<template>
  <!-- 命中时点状态按钮直接跳到对应记录，不再多弹一层摘要浮层；未命中的诊断仍走浮层 -->
  <van-button v-if="isHit" class="mock-status-btn" size="small" plain type="success"
    v-tip="$t('mock.status.hitTip')" @click="openHitRecord">
    <template #icon>
      <van-icon class="iconfont icon-check" />
    </template>
    {{ $t('mock.status.hit') }}
  </van-button>

  <van-popover v-else-if="hasStatus" v-model:show="showPanel" placement="bottom-end" teleport="body" :offset="[0, 6]">
    <mock-miss-detail v-if="mockMeta?.miss" :miss="mockMeta.miss" :degraded="mockMeta.degraded"
      @ignore-key="onMissIgnore" @loosen="onMissLoosen" @edit="openMissRecord" />

    <template #reference>
      <van-button class="mock-status-btn" size="small" plain type="warning"
        v-tip="$t('mock.status.missTip')">
        <template #icon>
          <van-icon class="iconfont icon-warning" />
        </template>
        {{ $t('mock.status.miss') }}
      </van-button>
    </template>
  </van-popover>
</template>

<script lang="ts" setup>
import {
  getMockRecord, ProxyMock, saveMockRecord
} from '@shared'
import type { MockHitMeta, MockMissFailure } from '@shared/mock.models'
import { showNotify, showToast } from 'vant'
import { computed, inject, PropType, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { addIgnoreRow, ensureRecordMatch, previewLevel } from './match'
import { MockMgrTarget } from './recording'
import { describeMockSaveError } from './saveError'
import MockMissDetail from './MockMissDetail.vue'

const props = defineProps({
  record: { type: Object as PropType<ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord> },
})

const { t } = useI18n()
const openMockRuleMgr = inject<(target?: MockMgrTarget) => void>('openMockRuleMgr')

const showPanel = ref(false)
const mockMeta = computed<MockHitMeta>(() => (props.record as ProxyMock.ProxyRequestRecord)?.mock ?? null)
const hasStatus = computed(() => mockMeta.value != null && (mockMeta.value.hit === true || mockMeta.value.miss != null))
const isHit = computed(() => mockMeta.value?.hit === true)

// 命中时直接跳到记录：点击当下才拉详情，避免列表逐个详情页都要多读一次库
async function openHitRecord() {
  const recordId = mockMeta.value?.recordId
  if (recordId == null) {
    showToast(t('mock.record.missing'))
    return
  }
  try {
    const record = await getMockRecord(recordId, { silentError: true })
    if (record?.ruleId == null) {
      showToast(t('mock.record.missing'))
      return
    }
    openMockRuleMgr?.({ ruleId: record.ruleId, record })
  } catch (err) {
    showToast(t('mock.record.missing'))
  }
}

async function openMissRecord() {
  showPanel.value = false
  const miss = mockMeta.value?.miss
  if (miss == null) return
  try {
    const record = await getMockRecord(miss.recordId, { silentError: true })
    if (record?.ruleId == null) {
      showToast(t('mock.record.missing'))
      return
    }
    openMockRuleMgr?.({ ruleId: record.ruleId, record })
  } catch (err) {
    showToast(t('mock.record.missing'))
  }
}

// 未命中动作直接写回记录：先取最新版本，避免覆盖其他窗口的修改
async function saveMatch(recordId: string, mutate: (record: ProxyMock.MockRecord) => void): Promise<boolean> {
  if (recordId == null) return false
  try {
    const latest = await getMockRecord(recordId, { silentError: true })
    if (latest == null) {
      showNotify({ message: t('mock.record.missing'), type: 'warning', duration: 1200 })
      return false
    }
    ensureRecordMatch(latest)
    mutate(latest)
    await saveMockRecord(latest, latest.updatedAt, { silentError: true })
    return true
  } catch (err) {
    const info = describeMockSaveError(err)
    const message = info.kind === 'conflict'
      ? t('mock.recordPanel.conflictMessage')
      : t('mock.miss.applyFailed')
    showNotify({ message, type: 'warning', duration: 1500 })
    return false
  }
}

async function onMissIgnore(failure: MockMissFailure) {
  showPanel.value = false
  const recordId = mockMeta.value?.miss?.recordId
  if (recordId == null || failure?.key == null) return
  const saved = await saveMatch(recordId, (record) => {
    if (record.match == null) return
    addIgnoreRow(record.match, failure.key)
    if (record.match.level !== 'custom') record.match.level = 'custom'
  })
  if (saved) showNotify({ message: t('mock.miss.ignoreSaved', { key: failure.key }), type: 'success', duration: 1200 })
}

async function onMissLoosen() {
  showPanel.value = false
  const recordId = mockMeta.value?.miss?.recordId
  if (recordId == null) return
  const saved = await saveMatch(recordId, (record) => {
    record.match = previewLevel('loose', record).match
  })
  if (saved) showNotify({ message: t('mock.miss.loosenSaved'), type: 'success', duration: 1200 })
}
</script>

<style scoped>
/* 夹在 URL 标题与复制按钮之间，左侧留出与标题的间距（复制按钮自带 10px 间距，右侧不再补） */
.mock-status-btn {
  margin-left: 10px;
  /* Vant small 是 2.5md，比同排 .btn-icon-only 的 2.2md 高半档；等高只认 --app-control-height */
  height: var(--app-control-height);
}
</style>
