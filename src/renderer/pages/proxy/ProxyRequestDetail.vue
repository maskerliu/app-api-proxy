<template>
  <van-cell-group label-align="right" colon :border="false">
    <div ref="urlBar" class="url-bar" :style="{ top: `${stickyTop}px`, marginTop: `${stickyTop}px` }">
      <van-cell-group inset title="">
        <van-cell center>
          <template #title>
            <div class="van-ellipsis" v-tip="record.url">{{ record.url }}</div>
          </template>
          <template #right-icon>
            <mock-status-button :record="record" />
            <van-button v-if="canCompose" v-tip="$t('proxy.replay')" class="btn-icon-only" style="margin-left: 10px;"
              plain size="small" @click="replay">
              <template #icon>
                <van-icon class="iconfont icon-refresh" />
              </template>
            </van-button>
            <van-button v-if="canCompose" v-tip="$t('curl.exportAction')" class="btn-icon-only"
              style="margin-left: 10px;" plain size="small" @click="openCurl">
              <template #icon>
                <van-icon class="iconfont icon-export" />
              </template>
            </van-button>
            <van-button v-if="canCompose" v-tip="$t('composer.open')" class="btn-icon-only" style="margin-left: 10px;"
              plain size="small" type="primary" @click="compose">
              <template #icon>
                <van-icon class="iconfont icon-edit" />
              </template>
            </van-button>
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

    <section v-if="meta == null && record.replayOf" class="history-meta">
      <van-tag plain type="warning" class="history-meta-tag" v-tip="$t('history.detail.replayOfTip')"
        @click="openReplayOf(record.replayOf)">
        {{ $t('history.detail.replayOf', { id: record.replayOf }) }}
      </van-tag>
    </section>

    <section v-if="meta != null" class="history-meta">
      <van-tag plain type="primary" class="history-meta-tag" v-tip="meta.sessionId">
        {{ $t('history.detail.session', { label: meta.sessionLabel || meta.sessionId }) }}
      </van-tag>
      <van-tag plain :type="meta.origin === 'composer' ? 'success' : 'default'" class="history-meta-tag">
        {{ meta.origin === 'composer' ? $t('history.detail.originComposer') : $t('history.detail.originProxy') }}
      </van-tag>
      <van-tag v-if="meta.replayOf" plain type="warning" class="history-meta-tag"
        v-tip="$t('history.detail.replayOfTip')" @click="openReplayOf(meta.replayOf)">
        {{ $t('history.detail.replayOf', { id: meta.replayOf }) }}
      </van-tag>
      <span v-if="meta.capturedAt" class="history-meta-time num">{{ formatCapturedAt(meta.capturedAt) }}</span>
      <van-tag plain type="default" class="history-meta-tag">{{ $t('history.detail.readOnly') }}</van-tag>
    </section>

    <section v-if="timingView" class="section-card timing-card">
      <van-row tag="header" class="timing-head" align="center" :wrap="false">
        <span class="timing-title" v-tip="$t('proxy.timing.note')">{{ $t('proxy.timing.title') }}</span>
        <div class="timing-legend">
          <span v-for="item in timingView.items" :key="item.key" class="timing-legend-item"
            :class="{ 'has-tip': item.tip != null }" v-tip="item.tip">
            <i class="timing-dot" :class="`is-${item.key}`"></i>
            <span>{{ item.label }}</span>
            <b class="num">{{ item.text }}</b>
          </span>
        </div>
        <van-tag v-if="timingView.reused" plain type="primary">{{ $t('proxy.timing.reused') }}</van-tag>
        <span class="timing-total num">{{ timingView.totalText }}</span>
      </van-row>
      <div class="timing-bar">
        <span v-for="seg in timingView.bars" :key="seg.key" class="timing-seg" :class="`is-${seg.key}`"
          :style="{ width: `${seg.percent}%` }" v-tip="`${seg.label} ${seg.ms}ms`"></span>
      </div>
      <div v-if="timingView.reason" class="timing-reason">{{ timingView.reason }}</div>
      <div v-else-if="timingView.incomplete" class="timing-reason is-muted">{{ $t('proxy.timing.incomplete') }}</div>
    </section>

    <van-collapse v-model="expandedHeaders" :border="false" class="header-collapse" @transitionend="syncResponseFill">
      <van-collapse-item name="requestHeader" :title="$t('proxy.requestHeader')">
        <template #right-icon>
          <van-icon class="iconfont icon-arrow van-cell__right-icon" />
        </template>
        <div class="header-list">
          <div v-for="(item, idx) in requestHeaders" :key="`${item.key}-${idx}`" class="header-row">
            <span class="header-key" v-tip="item.key"><bdi>{{ item.key }}</bdi></span>
            <span class="header-value">{{ item.value }}</span>
          </div>
        </div>
      </van-collapse-item>
      <van-collapse-item name="responseHeader" :title="$t('proxy.responseHeader')">
        <template #right-icon>
          <van-icon class="iconfont icon-arrow van-cell__right-icon" />
        </template>
        <div class="header-list">
          <div v-for="(item, idx) in responseHeaders" :key="`${item.key}-${idx}`" class="header-row">
            <span class="header-key" v-tip="item.key"><bdi>{{ item.key }}</bdi></span>
            <span class="header-value">{{ item.value }}</span>
          </div>
        </div>
      </van-collapse-item>
      <van-collapse-item v-if="requestParams.length > 0" name="requestParams" :title="$t('proxy.requestParams')">
        <template #right-icon>
          <van-icon class="iconfont icon-arrow van-cell__right-icon" />
        </template>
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
            :lang="responseLang" :data="responseText" />
        </template>
      </van-cell>
    </van-cell-group>
  </van-cell-group>

  <curl-dialog v-model:show="curlVisible" mode="export" :masked-command="curlMasked" :real-command="curlReal" />
</template>

<script lang="ts" setup>
import { ProxyMock } from '@shared'
import { pickHeader } from '@shared/http-header'
import { buildCurl, curlRequestOfRecord } from '@shared/curl'
import { showToast } from 'vant'
import { computed, nextTick, onMounted, onUnmounted, PropType, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { copyToClipboard } from '../../common/clipboard'
import { responseBodyLang, responseBodyText } from '../../common/format'
import { toKeyValueEntries } from '../../common/headerUtil'
import type { HistoryDetailMeta } from '../../store/historyRecords'
import VueAceEditor from '../components/VueAceEditor.vue'
import CurlDialog from './CurlDialog.vue'
import MockRecordPanel from './mock/MockRecordPanel.vue'
import MockStatusButton from './mock/MockStatusButton.vue'
import ProxyRequestBody from './ProxyRequestBody.vue'

// 窗口控制件（titleBarOverlay）压在页面顶部，高度由系统和窗口状态决定：实测普通 29px、最大化 23px，
// 并不等于 App.vue 拖拽条的 32px。只要 Window Controls Overlay 可见（桌面窗口，含无边框浏览器窗口），
// 就按真实标题栏高度让位，卡片上沿才不会压在最小化/最大化/关闭按钮上；容器顶部距窗口 5px，
// 偏移取标题栏高度正好留出这一档沟道。没有控制件（普通浏览器页签）时偏移为 0。
// margin-top 与吸顶位置同步，让卡片原位就等于吸顶位置，否则吸顶后会压住下方请求头，破坏与其它区块一致的间距。
type WindowControlsOverlayLike = {
  visible: boolean
  getTitlebarAreaRect(): DOMRect
  addEventListener?: (type: 'geometrychange', listener: () => void) => void
  removeEventListener?: (type: 'geometrychange', listener: () => void) => void
}

function windowControlsOverlay(): WindowControlsOverlayLike | undefined {
  return (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike }).windowControlsOverlay
}

function titleBarInset(): number {
  const overlay = windowControlsOverlay()
  const height = overlay?.visible ? overlay.getTitlebarAreaRect().height : 0
  // 拖拽条本体也有 32px，量到的高度更小时以拖拽条为准，避免卡片顶进拖拽区
  if (height > 0) return Math.max(32, Math.ceil(height))
  return window.isWeb ? 0 : 32
}

const stickyTop = ref(titleBarInset())

const props = defineProps({
  record: { type: Object as PropType<ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord> },
  /** 历史详情头部元信息；实时详情不传，头部保持原样 */
  meta: { type: Object as PropType<HistoryDetailMeta> },
})

const emit = defineEmits<{
  (event: 'compose', record: ProxyMock.ProxyRequestRecord): void
  (event: 'replay', record: ProxyMock.ProxyRequestRecord): void
  (event: 'openReplayOf', id: string): void
}>()

// 统计记录没有请求语义，只有请求记录能一键带入 Composer
const canCompose = computed(() => {
  const type = props.record?.type
  return type === ProxyMock.ProxyType.REQUEST_START || type === ProxyMock.ProxyType.REQUEST_END
})

function compose(): void {
  if (!canCompose.value || props.record == null) return
  emit('compose', props.record as ProxyMock.ProxyRequestRecord)
}

function replay(): void {
  if (!canCompose.value || props.record == null) return
  emit('replay', props.record as ProxyMock.ProxyRequestRecord)
}

function openReplayOf(id: string): void {
  if (id === '') return
  emit('openReplayOf', id)
}

const curlVisible = ref(false)
// cURL 只在打开弹窗时读取：这里保持轻量计算，敏感头默认打码、切换后导出真实值
const curlMasked = computed(() => buildCurl(curlRequestOfRecord(props.record ?? {}), { maskSensitive: true }))
const curlReal = computed(() => buildCurl(curlRequestOfRecord(props.record ?? {}), { maskSensitive: false }))

function openCurl(): void {
  if (!canCompose.value) return
  curlVisible.value = true
}

const { t } = useI18n()

const detailResp = ref()
const urlBar = ref<HTMLElement>()
const responseEditor = ref<InstanceType<typeof VueAceEditor>>()
// 吸顶区块占据的高度：响应体编辑器的最大高度 = 父容器高度 - 该值
const stickyInset = ref(stickyTop.value)

const expandedHeaders = ref<string[]>([])

const requestHeaders = computed(() => toKeyValueEntries(props.record?.headers))
const responseHeaders = computed(() => toKeyValueEntries(props.record?.responseHeaders))
const requestParams = computed(() => toKeyValueEntries(props.record?.requestData))
// 响应语法跟随 Content-Type：XML 单独高亮，纯文本原样展示，结构化数据仍按 JSON 缩进
const responseContentType = computed(() =>
  String(pickHeader(props.record?.responseHeaders, 'content-type') ?? ''))
const responseLang = computed(() => responseBodyLang(responseContentType.value, props.record?.responseData))
// 响应体最多 1MB：放进 computed，避免每次重渲染（切换记录、滚动、计时）都重新序列化一遍
const responseText = computed(() => responseBodyText(props.record?.responseData, responseLang.value))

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

  // 每个阶段只出现一次；连接建立的 DNS/TCP/TLS 细分收进悬停提示，避免与主项重复占行
  const connectionTip = dns == null && tcp == null && tls == null
    ? null
    : [
      `${t('proxy.timing.dns')} ${formatTimingMs(dns)}`,
      `${t('proxy.timing.tcp')} ${formatTimingMs(tcp)}`,
      `${t('proxy.timing.tls')} ${formatTimingMs(tls)}`,
    ].join('\n')
  const items: { key: string, label: string, text: string, tip?: string | null }[] = [
    { key: 'connection', label: t('proxy.timing.connection'), text: formatTimingMs(connection), tip: connectionTip },
    { key: 'send', label: t('proxy.timing.send'), text: formatTimingMs(send) },
    { key: 'wait', label: t('proxy.timing.wait'), text: formatTimingMs(wait) },
    { key: 'download', label: t('proxy.timing.download'), text: formatTimingMs(download) },
    { key: 'overhead', label: t('proxy.timing.overhead'), text: formatTimingMs(overhead) },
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
    items,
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

function measureStickyInset() {
  stickyInset.value = stickyTop.value + (urlBar.value?.offsetHeight ?? 0)
}

// 吸顶卡片高度随内容/主题变化，同步更新响应体可用的最大高度
let urlBarObserver: ResizeObserver
const titleBarOverlay = windowControlsOverlay()

// 最大化/还原会改变标题栏高度（29/23px），跟着重算吸顶偏移
function syncTitleBarInset() {
  stickyTop.value = titleBarInset()
  measureStickyInset()
}

onMounted(() => {
  syncTitleBarInset()
  titleBarOverlay?.addEventListener?.('geometrychange', syncTitleBarInset)
  urlBarObserver = new ResizeObserver(measureStickyInset)
  if (urlBar.value) urlBarObserver.observe(urlBar.value)
})

onUnmounted(() => {
  titleBarOverlay?.removeEventListener?.('geometrychange', syncTitleBarInset)
  urlBarObserver?.disconnect()
})

function formatCapturedAt(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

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

/* 历史详情头：会话、UID、来源、重放来源与采集时间，随 URL 卡片下方滚动 */
.history-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--app-sp-sm);
  padding: var(--van-padding-md) var(--van-padding-md) 0;
}

.history-meta-tag {
  max-width: 100%;
}

.history-meta-time {
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
}

/* 吸顶时 URL 卡片要浮在滚动内容之上：描边与投影取全站浮层口径（居中弹窗、MiniSelect 下拉同款），
   描边走 Vant 单元格分割线同款发丝线——1px 经 scale(.5) 落在视觉 0.5px */
.url-bar :deep(.van-cell-group--inset) {
  position: relative;
  border: 0;
  box-shadow: var(--app-shadow-float);
}

.url-bar :deep(.van-cell-group--inset::after) {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--van-border-color);
  border-radius: calc(var(--van-radius-lg) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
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
  /* 口径说明收进悬停提示，标题自身即触发区 */
  cursor: help;
}

.timing-total {
  flex: 0 0 auto;
  margin-left: auto;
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

/* 阶段明细紧跟标题放在同一行，空间不足时在图例内部换行 */
.timing-legend {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  min-width: 0;
  gap: var(--app-sp-sm) var(--app-sp-lg);
}

.timing-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-xs);
  white-space: nowrap;
}

/* 带细分的阶段（连接建立）悬停可看提示 */
.timing-legend-item.has-tip {
  cursor: help;
}

.timing-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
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
