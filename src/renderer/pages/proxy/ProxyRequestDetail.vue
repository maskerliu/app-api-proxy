<template>
  <van-cell-group label-align="right" colon>
    <div ref="urlBar" class="url-bar" :style="{ top: `${stickyTop}px`, marginTop: `${stickyTop}px` }">
      <van-cell-group inset title="">
        <van-cell center>
          <template #title>
            <div class="van-ellipsis" v-tip="record.url">{{ record.url }}</div>
          </template>
          <template #right-icon>
            <van-button class="btn-icon-only" style="margin: 0 10px;" plain size="small" type="success"
              @click="copyLink">
              <template #icon>
                <van-icon class="iconfont icon-copy" />
              </template>
            </van-button>
            <mock-record-panel :record="record" />
          </template>
        </van-cell>
      </van-cell-group>
    </div>

    <section v-if="mockMeta?.hit" class="section-card is-success mock-hit">
      <van-row tag="header" class="hit-head" align="center" :wrap="false">
        <van-icon name="passed" class="hit-icon" />
        <span class="hit-title">{{ $t('mock.hit.title') }}</span>
        <van-tag v-if="mockMeta.level" plain type="primary">
          {{ $t(`mock.match.level.${mockMeta.level}`) }}
        </van-tag>
        <van-tag v-if="mockMeta.variantId" plain type="success">{{ $t('mock.hit.variant') }}</van-tag>
      </van-row>
      <van-row class="hit-line" align="center" :wrap="false">
        <span class="hit-label">{{ $t('mock.hit.record') }}</span>
        <span class="hit-value truncate" v-tip="hitRecord?.name || hitRecord?.url || mockMeta.recordId">{{
          hitRecord?.name
          || hitRecord?.url || mockMeta.recordId }}</span>
        <van-button size="mini" plain type="primary" @click="openHitRecord">{{ $t('mock.hit.open') }}</van-button>
      </van-row>
      <van-row v-if="hitRecord" class="hit-line" align="center" :wrap="false">
        <span class="hit-label">{{ $t('mock.hit.conditions') }}</span>
        <span class="hit-value truncate" v-tip="summaryText(hitRecord, $t)">{{ summaryText(hitRecord, $t) }}</span>
      </van-row>
      <van-row v-if="mockMeta.ignoredKeys?.length" class="hit-line" align="center" :wrap="false">
        <span class="hit-label">{{ $t('mock.hit.ignored', { count: mockMeta.ignoredKeys.length }) }}</span>
        <span class="hit-value mono truncate" v-tip="mockMeta.ignoredKeys.join(',')">{{ mockMeta.ignoredKeys.join(',')
          }}</span>
        <van-button size="mini" plain type="warning" @click="openHitRecord">{{ $t('mock.hit.tighten') }}</van-button>
      </van-row>
      <van-row class="hit-line hit-meta" align="center" :wrap="false">
        <span v-if="mockMeta.ordering">{{ $t('mock.hit.orderingValue', {
          value: $t(orderingLabelKey(mockMeta.ordering))
        })
        }}</span>
        <span v-if="mockMeta.elapsedMs != null">{{ $t('mock.hit.elapsed', { ms: mockMeta.elapsedMs }) }}</span>
      </van-row>
      <div v-if="mockMeta.degraded" class="hit-degraded">{{ $t('mock.hit.degraded') }}</div>
    </section>

    <mock-miss-panel v-else-if="mockMeta?.miss" :miss="mockMeta.miss" :degraded="mockMeta.degraded" class="detail-miss"
      @ignore-key="onMissIgnore" @loosen="onMissLoosen" @edit="openMissRecord" />

    <section v-if="timingView" class="section-card timing-card">
      <van-row tag="header" class="timing-head" align="center" :wrap="false">
        <span class="timing-title">{{ $t('proxy.timing.title') }}</span>
        <span class="timing-note" v-tip="$t('proxy.timing.note')">{{ $t('proxy.timing.note') }}</span>
        <van-tag v-if="timingView.reused" plain type="primary">{{ $t('proxy.timing.reused') }}</van-tag>
        <span class="timing-total num">{{ timingView.totalText }}</span>
      </van-row>
      <div class="timing-bar">
        <span v-for="seg in timingView.bars" :key="seg.key" class="timing-seg" :class="`is-${seg.key}`"
          :style="{ width: `${seg.percent}%` }" v-tip="`${seg.label} ${seg.ms}ms`"></span>
      </div>
      <van-collapse v-model="timingExpanded" :border="false" class="timing-collapse">
        <van-collapse-item name="rows">
          <template #title>
            <div class="timing-legend">
              <span v-for="seg in timingView.legend" :key="seg.key" class="timing-legend-item">
                <i class="timing-dot" :class="`is-${seg.key}`"></i>
                <span>{{ seg.label }}</span>
                <b class="num">{{ seg.ms }}ms</b>
              </span>
            </div>
          </template>
          <div class="timing-rows">
            <div v-for="row in timingView.rows" :key="row.key" class="timing-row">
              <span class="timing-row-label" :class="{ 'is-sub': row.sub }">{{ row.label }}</span>
              <span class="timing-row-value num">{{ row.text }}</span>
            </div>
          </div>
        </van-collapse-item>
      </van-collapse>
      <div v-if="timingView.reason" class="timing-reason">{{ timingView.reason }}</div>
      <div v-else-if="timingView.incomplete" class="timing-reason is-muted">{{ $t('proxy.timing.incomplete') }}</div>
    </section>

    <van-collapse v-model="expandedHeaders" :border="false" class="header-collapse" @transitionend="syncResponseFill">
      <van-collapse-item name="requestHeader" :title="$t('proxy.requestHeader')">
        <div class="header-list">
          <div v-for="(item, idx) in requestHeaders" :key="`${item.key}-${idx}`" class="header-row">
            <span class="header-key" v-tip="item.key"><bdi>{{ item.key }}</bdi></span>
            <span class="header-value">{{ item.value }}</span>
          </div>
        </div>
      </van-collapse-item>
      <van-collapse-item name="responseHeader" :title="$t('proxy.responseHeader')">
        <div class="header-list">
          <div v-for="(item, idx) in responseHeaders" :key="`${item.key}-${idx}`" class="header-row">
            <span class="header-key" v-tip="item.key"><bdi>{{ item.key }}</bdi></span>
            <span class="header-value">{{ item.value }}</span>
          </div>
        </div>
      </van-collapse-item>
      <van-collapse-item v-if="requestParams.length > 0" name="requestParams" :title="$t('proxy.requestParams')">
        <div class="header-list">
          <div v-for="(item, idx) in requestParams" :key="`${item.key}-${idx}`" class="header-row">
            <span class="header-key" v-tip="item.key"><bdi>{{ item.key }}</bdi></span>
            <span class="header-value">{{ item.value }}</span>
          </div>
        </div>
      </van-collapse-item>
    </van-collapse>

    <van-cell-group class="detail-content body-group" inset :title="$t('proxy.requestBody')" v-if="record.data != null">
      <van-cell class="detail-content" style="padding: 0 var(--van-padding-md);">
        <proxy-request-body :data="record.data" :headers="record.headers" />
      </van-cell>
    </van-cell-group>

    <van-cell-group ref="detailResp" class="detail-content body-group" inset :title="$t('proxy.responseBody')"
      style="margin-bottom: 5px;">
      <van-cell style="padding: 0;">
        <template #value>
          <vue-ace-editor ref="responseEditor" :fold="false" :fill="true" :fill-max-inset="stickyInset" searchable
            :data="record.responseData == null ? '{}' : JSON.stringify(record.responseData, null, '\t')" />
        </template>
      </van-cell>
    </van-cell-group>
  </van-cell-group>
</template>

<script lang="ts" setup>
import {
  getMockRecord, ProxyMock, saveMockRecord
} from '@shared'
import type { MockHitMeta, MockMissFailure } from '@shared/mock.models'
import { showNotify, showToast } from 'vant'
import { computed, inject, nextTick, onMounted, onUnmounted, PropType, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { copyToClipboard } from '../../common/clipboard'
import { toKeyValueEntries } from '../../common/headerUtil'
import VueAceEditor from '../components/VueAceEditor.vue'
import { addIgnoreRow, ensureRecordMatch, orderingLabelKey, previewLevel, summaryText } from './mock/match'
import MockMissPanel from './mock/MockMissPanel.vue'
import MockRecordPanel from './mock/MockRecordPanel.vue'
import { MockMgrTarget } from './mock/recording'
import { describeMockSaveError } from './mock/save-error'
import ProxyRequestBody from './ProxyRequestBody.vue'

// 吸顶位置相对右侧滚动容器计算：electron 标题栏拖拽区 32px，容器顶部距窗口 5px，
// 留 25px 使卡片上沿稳定停在拖拽区下方。margin-top 同步加同样距离，
// 让卡片原位就等于吸顶位置，否则吸顶后会压住下方请求头，破坏与其它区块一致的间距
const stickyTop = window.isWeb ? 0 : 25

const props = defineProps({
  record: { type: Object as PropType<ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord> },
})

const { t } = useI18n()

const detailResp = ref()
const urlBar = ref<HTMLElement>()
const responseEditor = ref<InstanceType<typeof VueAceEditor>>()
// 吸顶区块占据的高度：响应体编辑器的最大高度 = 父容器高度 - 该值
const stickyInset = ref(stickyTop)
const openMockRuleMgr = inject<(target?: MockMgrTarget) => void>('openMockRuleMgr')

const hitRecord = ref<ProxyMock.MockRecord>(null)
const mockMeta = computed<MockHitMeta>(() => (props.record as ProxyMock.ProxyRequestRecord)?.mock ?? null)

const expandedHeaders = ref<string[]>([])
// 明细默认收起，堆叠条与归因先给出结论，需要逐段核对时再展开
const timingExpanded = ref<string[]>([])

const requestHeaders = computed(() => toKeyValueEntries(props.record?.headers))
const responseHeaders = computed(() => toKeyValueEntries(props.record?.responseHeaders))
const requestParams = computed(() => toKeyValueEntries(props.record?.requestData))

type TimingBarKey = 'connection' | 'send' | 'wait' | 'download' | 'overhead'

function formatTimingMs(value: number | null): string {
  return value == null ? '—' : `${value}ms`
}

// 耗时分解只依赖 REQUEST_END 上的 timings；Mock 命中、413 与旧记录没有该字段，整块不渲染
const timingView = computed(() => {
  const record = props.record as ProxyMock.ProxyRequestRecord
  const timings = record?.timings
  if (timings == null) return null

  const normalize = (value?: number) => (value == null ? null : Math.max(0, Math.round(value)))
  const dns = normalize(timings.dnsMs)
  const tcp = normalize(timings.tcpMs)
  const tls = normalize(timings.tlsMs)
  const send = normalize(timings.sendMs)
  const wait = normalize(timings.waitMs)
  const download = normalize(timings.downloadMs)
  const overhead = normalize(timings.overheadMs)
  const total = normalize(record.time) ?? 0
  const connection = dns == null && tcp == null && tls == null
    ? null : (dns ?? 0) + (tcp ?? 0) + (tls ?? 0)

  const segments: { key: TimingBarKey, label: string, ms: number | null }[] = [
    { key: 'connection', label: t('proxy.timing.connection'), ms: connection },
    { key: 'send', label: t('proxy.timing.send'), ms: send },
    { key: 'wait', label: t('proxy.timing.wait'), ms: wait },
    { key: 'download', label: t('proxy.timing.download'), ms: download },
    { key: 'overhead', label: t('proxy.timing.overhead'), ms: overhead },
  ]
  const percentOf = (ms: number) => (total > 0 ? Math.min(100, (ms / total) * 100) : 0)

  const bars = segments.filter(it => it.ms != null && it.ms > 0)
    .map(it => ({ key: it.key, label: it.label, ms: it.ms, percent: percentOf(it.ms) }))
  const legend = segments.map(it => ({ key: it.key, label: it.label, ms: it.ms ?? 0 }))

  const rows = [
    { key: 'dns', label: t('proxy.timing.dns'), sub: true, text: formatTimingMs(dns) },
    { key: 'tcp', label: t('proxy.timing.tcp'), sub: true, text: formatTimingMs(tcp) },
    { key: 'tls', label: t('proxy.timing.tls'), sub: true, text: formatTimingMs(tls) },
    { key: 'send', label: t('proxy.timing.send'), sub: false, text: formatTimingMs(send) },
    { key: 'wait', label: t('proxy.timing.wait'), sub: false, text: formatTimingMs(wait) },
    { key: 'download', label: t('proxy.timing.download'), sub: false, text: formatTimingMs(download) },
    { key: 'overhead', label: t('proxy.timing.overhead'), sub: false, text: formatTimingMs(overhead) },
    { key: 'total', label: t('proxy.timing.total'), sub: false, text: record.time != null ? `${record.time}ms` : '—' },
  ]

  // 归因只在完整响应（有代理开销）且总耗时达到阈值时给出；失败请求没有 overhead，只列已采集阶段
  let reason: string | null = null
  if (overhead != null && total >= 500) {
    const groups = [
      { key: 'connection', ms: connection ?? 0 },
      { key: 'wait', ms: wait ?? 0 },
      { key: 'transfer', ms: (send ?? 0) + (download ?? 0) },
      { key: 'overhead', ms: overhead ?? 0 },
    ]
    const top = groups.reduce((a, b) => (b.ms > a.ms ? b : a))
    const percent = total > 0 ? Math.round((top.ms / total) * 100) : 0
    reason = top.ms > 0 && percent >= 50
      ? t(`proxy.timing.reason.${top.key}`, { ms: top.ms, percent })
      : t('proxy.timing.reason.none')
  }

  return {
    reused: timings.reused,
    totalText: record.time != null ? `${record.time}ms` : '—',
    bars,
    legend,
    rows,
    reason,
    incomplete: overhead == null,
  }
})

function syncResponseFill() {
  // 展开折叠块时保留响应体当前高度，让页面滚动高度随内容增长；收起时再补足剩余空间
  responseEditor.value?.syncFillHeight(false)
}

// 请求体区块随记录有没有而增减，responseBody 的顶部位置会变，需要重新贴合父容器底部
watch(() => props.record, () => nextTick(() => responseEditor.value?.syncFillHeight()))

// 命中元数据只带 recordId，详情区按 id 补名称并支持跳转编辑
watch(() => mockMeta.value?.recordId, async (recordId) => {
  hitRecord.value = null
  if (recordId == null) return
  try {
    hitRecord.value = await getMockRecord(recordId, { silentError: true })
  } catch (err) {
    // 记录可能已被删除，保留 id 展示即可
  }
}, { immediate: true })

function openHitRecord() {
  const record = hitRecord.value
  if (record?.ruleId != null) {
    openMockRuleMgr?.({ ruleId: record.ruleId, record })
    return
  }
  showToast(t('mock.record.missing'))
}

async function openMissRecord() {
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
  const recordId = mockMeta.value?.miss?.recordId
  if (recordId == null) return
  const saved = await saveMatch(recordId, (record) => {
    record.match = previewLevel('loose', record).match
  })
  if (saved) showNotify({ message: t('mock.miss.loosenSaved'), type: 'success', duration: 1200 })
}

function measureStickyInset() {
  stickyInset.value = stickyTop + (urlBar.value?.offsetHeight ?? 0)
}

// 吸顶卡片高度随内容/主题变化，同步更新响应体可用的最大高度
let urlBarObserver: ResizeObserver

onMounted(() => {
  measureStickyInset()
  urlBarObserver = new ResizeObserver(measureStickyInset)
  if (urlBar.value) urlBarObserver.observe(urlBar.value)
})

onUnmounted(() => {
  urlBarObserver?.disconnect()
})

async function copyLink() {
  const url = props.record?.url
  if (url == null) {
    showToast(t('mock.recordPanel.selectRecordFirst'))
    return
  }

  try {
    await copyToClipboard(url)
    showToast(`[ ${url} ] ${t('mock.recordPanel.copied')}`)
  } catch (err) {
    showToast(t('common.copyFailed'))
  }
}
</script>

<style scoped>
.url-bar {
  position: sticky;
  z-index: 99;
}

/* 吸顶时 URL 卡片要浮在滚动内容之上：描边与投影取全站浮层口径（居中弹窗、MiniSelect 下拉同款） */
.url-bar :deep(.van-cell-group--inset) {
  border: 1px solid var(--van-border-color);
  box-shadow: var(--app-shadow-float);
}

/* 长 URL 不换行时标题项默认不收缩，会把右侧录制按钮挤出 van-cell（其 overflow:hidden 会直接裁掉） */
.url-bar :deep(.van-cell__title) {
  min-width: 0;
}

/* 内容区块与折叠头部同宽：抵消 cell-group inset 的默认边距，使标题与 van-collapse 标题对齐 */
.body-group {
  margin-left: 0;
  margin-right: 0;
}

/* inset 模式下标题的左边距需与 van-collapse-item 标题对齐 */
:deep(.van-cell-group__title--inset) {
  margin-top: calc(var(--van-padding-md));
  padding-left: var(--van-padding-md);
}

/* 命中解释：命中记录、忽略键、排序依据与耗时同属一个区块 */
.mock-hit {
  /* 描边与底色读 global.css 的 .section-card + is-success；横向沟道跟同页的 .header-collapse 对齐，
     纵向内边距比分区卡片宽一档，是因为这一块里是整段命中说明文字 */
  margin: var(--van-padding-md) var(--van-padding-md) 0;
  padding: var(--app-sp-lg) var(--app-sp-2xl);
}

.hit-head {
  gap: var(--app-sp-md);
}

.hit-icon {
  color: var(--van-success-color);
}

.hit-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--van-font-size-md);
  font-weight: 600;
}

.hit-line {
  gap: var(--app-sp-lg);
  margin-top: var(--app-sp-md);
}

.hit-label {
  flex: none;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.hit-value {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--van-font-size-sm);
}

.hit-meta {
  gap: var(--app-sp-3xl);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
}

.hit-degraded {
  margin-top: var(--app-sp-md);
  color: var(--van-warning-color);
  font-size: var(--van-font-size-xs);
}

.detail-miss {
  margin: var(--van-padding-md) var(--van-padding-md) 0;
}

/* 耗时分解：与命中解释同属详情页的分区卡片，内边距沿用那一套 */
.timing-card {
  margin: var(--van-padding-md) var(--van-padding-md) 0;
  padding: var(--app-sp-lg) var(--app-sp-2xl);
}

.timing-head {
  gap: var(--app-sp-md);
}

.timing-title {
  flex: 0 0 auto;
  font-size: var(--van-font-size-md);
  font-weight: 600;
}

/* 说明跟在标题后面，窄面板下省略，悬停看全文 */
.timing-note {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
}

.timing-total {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 堆叠条只按占比分宽，具体数值由下方明细给出 */
.timing-bar {
  display: flex;
  width: 100%;
  height: 10px;
  margin-top: var(--app-sp-md);
  overflow: hidden;
  border-radius: 999px;
  background: var(--van-gray-2);
}

.timing-seg {
  min-width: 0;
  height: 100%;
}

.timing-seg.is-connection,
.timing-dot.is-connection {
  background: var(--van-primary-color);
}

.timing-seg.is-send,
.timing-dot.is-send {
  background: var(--van-warning-color);
}

.timing-seg.is-wait,
.timing-dot.is-wait {
  background: var(--van-danger-color);
}

.timing-seg.is-download,
.timing-dot.is-download {
  background: var(--van-success-color);
}

.timing-seg.is-overhead,
.timing-dot.is-overhead {
  background: var(--van-text-color-3);
}

/* 图例现在是折叠标题的内容，去掉原来的上方间距，与右侧箭头保持同一行的垂直居中 */
.timing-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--app-sp-sm) var(--app-sp-lg);
}

.timing-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-xs);
}

.timing-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

/* 图例就是折叠面板的标题行，点它展开分段明细 */
.timing-collapse {
  margin-top: var(--app-sp-md);
}

.timing-collapse :deep(.van-cell) {
  padding-right: 0;
  padding-left: 0;
}

.timing-collapse :deep(.van-collapse-item__content) {
  padding: 0 0 var(--app-sp-sm);
  color: var(--van-text-color);
}

.timing-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 0;
  font-size: var(--van-font-size-sm);
}

.timing-row-label {
  color: var(--van-text-color-2);
}

/* DNS/TCP/TLS 是「连接建立」的子项，缩进一档表示从属关系 */
.timing-row-label.is-sub {
  padding-left: var(--app-sp-xl);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
}

.timing-row-value {
  color: var(--van-text-color);
}

.timing-reason {
  margin-top: var(--app-sp-md);
  color: var(--van-text-color);
  font-size: var(--van-font-size-sm);
}

.timing-reason.is-muted {
  color: var(--van-text-color-3);
}

</style>
