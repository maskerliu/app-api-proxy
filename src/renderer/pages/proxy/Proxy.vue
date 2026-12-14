<template>
  <van-row class="proxy-page" :wrap="false">
    <van-col class="bg-border left-panel">
      <van-row class="left-toolbar" justify="space-between" :wrap="false">
        <van-checkbox-group class="proxy-type-group" :class="{ 'is-disabled': panelMode !== 'live' }"
          :disabled="panelMode !== 'live'" v-model="recordStore.proxyTypes" direction="horizontal">
          <van-checkbox shape="square" name="5010">
            <i class="iconfont icon-api proxy-type-icon"></i>
          </van-checkbox>
          <van-checkbox shape="square" name="5030">
            <van-icon class="iconfont icon-websocket proxy-type-icon"
              :class="{ 'is-live': recordStore.activeSocketCount > 0 }" />
          </van-checkbox>
          <div class="proxy-type-stat">
            <van-checkbox shape="square" name="5020" style="margin-right: 4px;">
              <van-icon class="iconfont icon-statistics proxy-type-icon" v-tip="$t('proxy.statForwardHint')" />
            </van-checkbox>
            <span class="proxy-type-stat-split"></span>
            <van-icon class="iconfont icon-edit icon-action action-glyph stat-config-trigger"
              v-tip="$t('proxy.statConfigTitle')" @click.stop="panelMode === 'live' && (statConfigVisible = true)" />
          </div>

        </van-checkbox-group>
        <van-row class="left-toolbar-actions" align="center" :wrap="false">
          <van-icon class="iconfont icon-network left-panel-icon icon-action" v-tip="$t('composer.open')" @click="openComposer()" />
          <van-icon class="iconfont icon-qrcode left-panel-icon icon-action" @click="commonStore.showQrCode = true" />
          <van-icon class="iconfont icon-rule left-panel-icon icon-action" @click="openRuleMgr" />
          <van-icon class="iconfont icon-setting left-panel-icon icon-action" @click="openSettings">
            <span class="badge-dot"></span>
          </van-icon>
        </van-row>
      </van-row>
      <!-- 模式切换与 Mock 状态条同行：分段控件在左，开关收在状态条线框内 -->
      <van-row v-if="panelMode === 'live'" class="panel-context-row" align="center" :wrap="false">
        <panel-mode-switch mode="live" @change="switchPanel" />
        <van-row class="mock-global-bar" :class="{ 'is-on': mockEnabled }" align="center" :wrap="false"
          @click="toggleMock">
          <i class="iconfont icon-rule mock-global-icon"></i>
          <span class="mock-global-text truncate" v-tip="mockLabel">{{ mockLabel }}</span>
          <van-switch :model-value="mockEnabled" :loading="mockToggling" class="mock-global-switch"
            @click.stop="toggleMock" />
        </van-row>
      </van-row>
      <!-- 以下两块都是实时抓包的开关（目标端、节流）；历史模式只读落盘记录，不再显示 -->
      <van-row v-if="panelMode === 'live'" class="proxy-delay-bar" align="center" :wrap="false">
        <mini-select class="client-picker" :model-value="targetUid ?? ''" :options="clientOptions" font-size="sm"
          :placeholder="$t('proxy.clientUnset')" v-tip="$t('proxy.clientScopeHint')" @open="loadClients"
          @change="onClientChange" />
        <mini-select v-model="delayPreset" class="delay-preset" :options="delayOptions" font-size="sm" align="end"
          v-tip="delayHint" @change="onPresetChange" />
      </van-row>
      <van-row v-if="panelMode === 'live' && showCustomDelay" class="proxy-delay-custom" align="center" :wrap="false">
        <van-field ref="delayField" v-model="proxyDelay" type="digit" class="delay-input" maxlength="5"
          label-width="auto" :placeholder="$t('proxy.delayPlaceholder')" @keyup.enter="applyDelay">
          <template #label><span class="delay-label">{{ $t('proxy.delay') }}</span></template>
          <template #right-icon>
            <span class="delay-actions">
              <span class="delay-unit">ms</span>
              <span v-if="delayDirty" class="delay-dirty" v-tip="$t('proxy.delayPending')"></span>
              <van-loading v-if="delaySaving" type="spinner" size="var(--app-glyph-size)"
                color="var(--van-primary-color)" />
              <van-icon v-else class="iconfont icon-check icon-action action-glyph"
                :class="delayDirty ? 'action-glyph--primary' : 'action-glyph--disabled'" v-tip="$t('proxy.delayApply')"
                @click="delayDirty && !delaySaving && applyDelay()" />
              <van-icon class="iconfont icon-cancel icon-action action-glyph" v-tip="$t('proxy.delayClose')"
                @click="closeCustomDelay" />
            </span>
          </template>
        </van-field>
      </van-row>
      <div v-show="panelMode === 'live'" class="live-panel">
        <van-search v-model="recordStore.filterKeyword" show-action class="record-search"
          :placeholder="$t('common.searchPlaceholder')">
          <template #left-icon>
            <van-icon class="iconfont icon-search" size="var(--van-font-size-md)" />
          </template>
          <template #action>
            <van-icon class="iconfont icon-remove action-icon" @click="recordStore.clearRecords" />
          </template>
        </van-search>

        <OverlayScrollbarsComponent class="snap-panel border-bg" :options="scrollOptions" defer>
          <div v-if="showSocketEmpty" class="socket-empty-state">
            <van-empty :image="socketEmptyQuery ? 'search' : 'network'" image-size="120"
              :description="socketEmptyQuery ? $t('proxy.socket.emptyQuery') : $t('proxy.socket.emptyTitle')">
              <div v-if="!socketEmptyQuery" class="socket-empty-hint">
                <div>{{ $t('proxy.socket.emptyHint') }}</div>
              </div>
            </van-empty>
          </div>
          <van-list v-else>
            <proxy-record-snap v-for="(record, idx) in recordStore.visibleRecords" :key="record.id"
              :source="record as ProxyMock.ProxyRequestRecord" :density="densityOf(record.id)"
              :above-socket="isSocketRow(idx - 1)" @replay="onLiveReplay" />
          </van-list>
        </OverlayScrollbarsComponent>
      </div>
      <history-panel v-if="panelMode === 'history'" @replay="onHistoryReplay">
        <template #mode>
          <panel-mode-switch mode="history" @change="switchPanel" />
        </template>
      </history-panel>
    </van-col>
    <OverlayScrollbarsComponent class="right-panel" :options="scrollOptions" defer>
      <template v-if="panelMode === 'history'">
        <div v-if="historyStore.detailLoading" class="detail-state">
          <van-loading vertical>{{ $t('common.loading') }}</van-loading>
        </div>
        <van-empty v-else-if="historyStore.detailError !== ''" class="detail-state" image="error"
          :description="historyStore.detailError">
          <van-button size="small" type="primary" plain @click="historyStore.retryDetail()">
            {{ $t('history.retry') }}
          </van-button>
        </van-empty>
        <proxy-request-detail v-else-if="historyStore.detailRecord != null" :record="historyStore.detailRecord"
          :meta="historyStore.detailMeta" @compose="openComposer" @replay="onDetailReplay"
          @open-replay-of="openReplayOf" />
        <span v-else></span>
      </template>
      <template v-else>
        <span v-if="recordStore.curRecord() == null"></span>
        <socket-detail :record="recordStore.records.get(recordStore.curRecordId) as ProxyMock.SocketRecord"
          v-else-if="recordStore.curRecord()?.type == 5030" />
        <proxy-request-detail :record="recordStore.records.get(recordStore.curRecordId) as ProxyMock.ProxyRequestRecord"
          v-else @compose="openComposer" @replay="onDetailReplay" @open-replay-of="openReplayOf" />
      </template>
    </OverlayScrollbarsComponent>

    <van-popup v-model:show="showPopup" position="left" @closed="onPopupClosed">
      <mock-rule-mgr v-if="showMockRuleMgr" />
      <settings v-if="showSettings" />
    </van-popup>

    <stat-config-dialog v-model:show="statConfigVisible" />

    <composer-panel v-model:show="composerVisible" :uid="targetUid" :prefill="composerPrefill"
      :replay-of="composerReplayOf" @sent="onComposerSent" />

    <van-popup v-model:show="commonStore.showQrCode" round>
      <qrcode-vue v-if="commonStore.registerUrl" :value="commonStore.registerUrl" :size="310" :margin="2" level="Q"
        gradient gradient-type="linear" gradient-start-color="#4338ca" gradient-end-color="#0f766e" />
      <div class="register-url" @click="copyRegisterUrl">
        {{ commonStore.registerUrl || $t('proxy.waitingRegister') }}
      </div>
    </van-popup>
  </van-row>
</template>

<script lang="ts" setup>
import {
  ProxyMock,
  getActiveMockRule,
  getAllPushClients,
  getMockRuleDetail, getProxyConfig, getSocketConnections,
  saveMockRule, saveProxyConfig
} from '@shared'
import type { ComposerSendResult } from '@shared/composer.models'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import QrcodeVue from 'qrcode.vue'
import type { FieldInstance } from 'vant'
import { showNotify } from 'vant'
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { copyToClipboard } from '../../common/clipboard'
import { perfMark } from '../../common/perf'
import { scrollOptions } from '../../common/scroll'
import { CommonStore, HistoryRecordStore, MAX_RECORDS, ProxyRecordStore } from '../../store'
import MiniSelect from '../components/MiniSelect.vue'
import Settings from '../settings/Settings.vue'
import ComposerPanel from './ComposerPanel.vue'
import HistoryPanel from './HistoryPanel.vue'
import PanelModeSwitch from './PanelModeSwitch.vue'
import ProxyRecordSnap from './ProxyRecordSnap.vue'
import ProxyRequestDetail from './ProxyRequestDetail.vue'
import SocketDetail from './SocketDetail.vue'
import StatConfigDialog from './StatConfigDialog.vue'
import {
  DELAY_CUSTOM_KEY, DELAY_CUSTOM_LABEL_KEY, DELAY_PRESETS, presetKeyOf, presetMsOf, toDelayMs,
} from './delayPreset'
import { densityRows, type DensityRow } from './density'
import MockRuleMgrSkeleton from './mock/MockRuleMgrSkeleton.vue'
import { MockMgrTarget } from './mock/recording'
import { readRecentRuleId } from './mock/ruleRecent'

// 规则管理器是首开才拉的异步 chunk：抽成常量既给异步组件用，也供首屏空闲时预取
const loadMockRuleMgr = () => import('./mock/MockRuleMgr.vue')
// chunk 未到位时立刻画骨架：默认 200ms 延迟会让抽屉先以空白滑出
const MockRuleMgr = defineAsyncComponent({
  loader: loadMockRuleMgr,
  loadingComponent: MockRuleMgrSkeleton,
  delay: 0,
})
const proxyDelay = ref('0')
// savedDelay 是最近一次写入服务端的值，档位与脏态都由它推导
const savedDelay = ref(0)
const delayPreset = ref(presetKeyOf(0))
// 档位为自定义时输入行是否展开，档位标签本身仍由 presetKeyOf 推导
const customOpen = ref(false)
const delaySaving = ref(false)
const delayField = ref<FieldInstance>()
const targetUid = ref<string>(null)
const clientInfos = ref<ProxyMock.ClientInfo[]>([])
const commonStore = CommonStore()
const recordStore = ProxyRecordStore()
const historyStore = HistoryRecordStore()
const panelMode = ref<'live' | 'history'>('live')
const { t } = useI18n()
const router = useRouter()

const showPopup = ref(false)
const showMockRuleMgr = ref<boolean>(false)
// 录制成功后通过深链打开规则管理器：定位规则，可选定位记录
const mockMgrTarget = ref<MockMgrTarget>(null)
const showSettings = ref<boolean>(false)
const statConfigVisible = ref<boolean>(false)
const composerVisible = ref(false)
const composerPrefill = ref<ProxyMock.ProxyRequestRecord | null>(null)
// 重放带入的原记录 id：新记录落库后靠它回跳原记录，普通预填保持为空
const composerReplayOf = ref('')
// 发送后按关联 id 等回环请求的 START 记录出现，再把它选中
const pendingCorrelationId = ref('')
let pendingTimer: ReturnType<typeof setTimeout> | null = null

const mockRuleId = ref('')
const mockRuleName = ref('')
const mockToggling = ref(false)
const mockEnabled = computed(() => mockRuleId.value !== '')
const mockLabel = computed(() => mockEnabled.value
  ? t('mock.global.enabled', { rule: mockRuleName.value || shortUid(mockRuleId.value) })
  : t('mock.global.disabled'))

// 在线列表为空时用哨兵项占位：它的值不等于任何 uid，被选中时直接忽略
const CLIENT_NONE = '__client_none__'
// targetUid 可能来自本机注册或上次的兜底选择，此刻还没进在线列表；
// 不补一项的话 MiniSelect 查不到文案，触发条会退回「选择客户端」而不是当前设备
const clientOptions = computed(() => {
  const items = clientInfos.value.map(it => ({ label: it.uid, value: it.uid, tag: uidTag(it.uid) }))
  if (targetUid.value != null && !items.some(it => it.value === targetUid.value)) {
    items.unshift({ label: targetUid.value, value: targetUid.value, tag: uidTag(targetUid.value) })
  }
  return items.length > 0 ? items : [{ label: t('proxy.noClients'), value: CLIENT_NONE }]
})

const delayOptions = computed(() => [
  ...DELAY_PRESETS.map(it => ({ value: it.key, label: t(it.labelKey) })),
  { value: DELAY_CUSTOM_KEY, label: t(DELAY_CUSTOM_LABEL_KEY) },
])
const showCustomDelay = computed(() => delayPreset.value === DELAY_CUSTOM_KEY && customOpen.value)
const delayDirty = computed(() => toDelayMs(proxyDelay.value) !== savedDelay.value)
// 档位标签不再带毫秒数，对应关系放进悬停说明，数字仍取自档位表本身
const delayHint = computed(() => `${t('proxy.delayHint')}（${DELAY_PRESETS
  .map(it => `${t(it.labelKey)}=${it.ms}ms`).join(' · ')}）`)

// 「埋点」勾选同时是转发开关：勾上才把上报体抄送给设置里的埋点规则服务，取消立即停发；
// 主进程按 viewer uid 各记一份，状态不落配置，窗口重启后回到未勾选
const statForwardOn = computed(() => recordStore.proxyTypes.includes(String(ProxyMock.ProxyType.STATISTICS)))
function sendStatForward(enabled: boolean) {
  commonStore.sendMessage({
    type: ProxyMock.PushMsgType.TXT,
    payload: { type: ProxyMock.BizType.StatForward, content: enabled },
  })
}
watch(statForwardOn, (enabled) => sendStatForward(enabled))
// 重连后服务端会分配新 uid，补发一次让新 uid 继承本窗口的勾选态
watch(() => commonStore.uid, (uid) => {
  if (uid == null || uid === '' || !statForwardOn.value) return
  sendStatForward(true)
})

const socketEmptyQuery = computed(() => String(recordStore.filterKeyword ?? '').trim() !== '')
const showSocketEmpty = computed(() => recordStore.proxyTypes.includes(String(ProxyMock.ProxyType.SOCKET))
  && recordStore.visibleRecords.length === 0)

// 超过展示上限的旧记录开始被清理时提示一次；失败行、进行中连接与选中项始终保留
watch(() => recordStore.trimmedCount, (count, prev) => {
  if (count === 0 || (prev ?? 0) > 0) return
  showNotify({ message: t('proxy.recordsTrimmed', { limit: MAX_RECORDS }), type: 'warning', duration: 2400 })
})

// 波次密度：长连接不是请求突发，不参与切波；其余按渲染顺序（上=新）用相邻时间差算同组连线
const densityById = computed(() => {
  const items = recordStore.visibleRecords
    .filter(it => it.type != ProxyMock.ProxyType.SOCKET)
    .map(it => ({ source: it as ProxyMock.ProxyRequestRecord, timestamp: it.timestamp ?? it.id }))
  const byId = new Map<number, DensityRow<ProxyMock.ProxyRequestRecord>>()
  for (const row of densityRows(items)) byId.set(row.source.id, row)
  return byId
})

function densityOf(id: number) {
  return densityById.value.get(id) ?? null
}

// 长连接恒排在列表最前，所以只有「第一段 HTTP 突发」的段首会挨着它们
function isSocketRow(idx: number) {
  return recordStore.visibleRecords[idx]?.type == ProxyMock.ProxyType.SOCKET
}

provide('mockMgrTarget', mockMgrTarget)
provide('showSettings', showSettings)
provide('openMockRuleMgr', openMockRuleMgr)
// 设置页保存成功后要连同承载它的 popup 一起收起，只置 showSettings=false 会留下一个空抽屉和遮罩
provide('closeSettings', () => { showPopup.value = false })

let offOpenMockRuleMgr: (() => void) | null = null
let offOpenSettings: (() => void) | null = null

// 空闲预取规则管理器 chunk：首次打开抽屉时模块已在内存里，省掉下载那一段。
// requestIdleCallback 在后台窗口可能迟迟不回调，用 setTimeout 兜底
function prefetchMockRuleMgr() {
  const run = () => { void loadMockRuleMgr().catch(() => { }) }
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 2000 })
    return
  }
  setTimeout(run, 800)
}

onMounted(async () => {
  offOpenMockRuleMgr = window.mainApi?.onOpenMockRuleMgr(() => { openRuleMgr() }) ?? null
  offOpenSettings = window.mainApi?.onOpenSettings(() => { openSettings() }) ?? null
  await loadClients()
  await refreshMockRule()
  await loadSocketSnapshot()
  // 首屏三件事做完再预取规则管理器 chunk，此刻主线程空闲，不跟首屏抢带宽
  prefetchMockRuleMgr()
})

onUnmounted(() => {
  offOpenMockRuleMgr?.()
  offOpenSettings?.()
  offOpenMockRuleMgr = null
  offOpenSettings = null
  if (pendingTimer != null) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
})

// 其他窗口切换 Mock 后同步本窗口的全局开关
watch(() => commonStore.mockStatus, (status) => {
  if (status == null) return
  mockRuleId.value = status.enabled ? (status.ruleId ?? '') : ''
  mockRuleName.value = status.enabled ? (status.ruleName ?? '') : ''
})

// 注册前 uid 为空，拿到服务端分配的 uid 后补选默认客户端
watch(() => commonStore.uid, async (uid) => {
  if (!uid || (targetUid.value != null && targetUid.value !== '')) return
  targetUid.value = uid
  await loadDelay()
})

// 所选客户端同时决定记录列表作用域：切换后列表与 5030 徽标一起换到该 uid
watch(targetUid, (uid) => recordStore.setSourceUid(uid), { immediate: true })

// 历史按 ownerUid 隔离；客户端作用域只给实时列表，历史由会话下拉自行收窄
watch(() => commonStore.uid, (uid) => {
  historyStore.configure(uid ?? '')
  if (panelMode.value === 'history') void historyStore.refresh()
}, { immediate: true })

// 实时列表数据在 store 里，切走再切回不会丢；历史首次进入才拉数据
function switchPanel(mode: 'live' | 'history') {
  if (panelMode.value === mode) return
  panelMode.value = mode
  if (mode === 'history') void historyStore.ensureLoaded()
}

// 空参进入是新建；带记录进入是预填，编辑后仍走同一套回环发送
function openComposer(prefill: ProxyMock.ProxyRequestRecord | null = null, replayOf = '') {
  composerPrefill.value = prefill
  composerReplayOf.value = replayOf
  composerVisible.value = true
}

// 实时记录用会话内的 liveId 关联；历史记录用持久化 recordId，跨会话仍可回跳
function onLiveReplay(record: ProxyMock.ProxyRequestRecord) {
  openComposer(record, String(record.id))
}

function onDetailReplay(record: ProxyMock.ProxyRequestRecord) {
  const replayOf = panelMode.value === 'history' ? (historyStore.detail?._id ?? '') : String(record.id)
  openComposer(record, replayOf)
}

function onHistoryReplay(payload: { record: ProxyMock.ProxyRequestRecord, replayOf: string }) {
  openComposer(payload.record, payload.replayOf)
}

async function openReplayOf(id: string) {
  const liveId = Number(id)
  if (Number.isFinite(liveId) && recordStore.records.has(liveId)) {
    switchPanel('live')
    recordStore.curRecordId = liveId
    return
  }
  const opened = await historyStore.openRecordById(id)
  if (!opened) {
    showNotify({ message: t('history.replayMissing'), type: 'warning', duration: 1600 })
    return
  }
  switchPanel('history')
}

function onComposerSent(result: ComposerSendResult) {
  composerVisible.value = false
  switchPanel('live')
  pendingCorrelationId.value = result.correlationId
  if (pendingTimer != null) clearTimeout(pendingTimer)
  // 关联 id 唯一，等不到只可能是请求没有进入本窗口作用域，超时后停止等待
  pendingTimer = setTimeout(() => {
    pendingCorrelationId.value = ''
    pendingTimer = null
  }, 20000)
  selectPendingRecord()
}

// 新记录先到 START、再由 END 补齐内容；选中同一个 id，右侧详情会随后续推送自动更新
function selectPendingRecord() {
  if (pendingCorrelationId.value === '') return
  for (const id of recordStore.order) {
    const record = recordStore.records.get(id) as ProxyMock.ProxyRequestRecord | undefined
    if (record?.correlationId !== pendingCorrelationId.value) continue
    recordStore.curRecordId = id
    pendingCorrelationId.value = ''
    if (pendingTimer != null) {
      clearTimeout(pendingTimer)
      pendingTimer = null
    }
    return
  }
}

watch(() => recordStore.order.length, () => selectPendingRecord())

// 设备扫码注册成功后默认切到它的记录列表，紧接着拿到的新 uid 只负责下次注册
watch(() => commonStore.lastDeviceUid, async (uid) => {
  if (!uid) return
  targetUid.value = uid
  await loadDelay()
})

// 在线客户端由服务端广播：设备注册后立刻补进下拉，不必等下次展开重新拉取
watch(() => commonStore.clientInfos, (list) => {
  clientInfos.value = list
})

function openRuleMgr() {
  openMockRuleMgr(null)
}

function openMockRuleMgr(target?: MockMgrTarget) {
  // 首开链路起点：从点击到组件挂载、详情就绪、记录首行出现，后续打点都挂在这个标记上
  perfMark('mockmgr:open')
  showPopup.value = true
  showSettings.value = false
  mockMgrTarget.value = target ?? null
  showMockRuleMgr.value = true
}

function onPopupClosed() {
  showMockRuleMgr.value = false
  mockMgrTarget.value = null
  showSettings.value = false
  // 规则管理器中可能切换了启用场景
  void refreshMockRule()
}

async function refreshMockRule() {
  try {
    const ruleId = await getActiveMockRule()
    if (ruleId == null || ruleId === '') {
      mockRuleId.value = ''
      mockRuleName.value = ''
      return
    }
    const detail = await getMockRuleDetail(ruleId).catch(() => null)
    mockRuleId.value = ruleId
    mockRuleName.value = detail?.name ?? ''
  } catch (err) {
    // 读取失败保留当前展示，避免开关闪烁
  }
}

// 关闭时直接停用当前场景；开启时优先恢复上次使用的场景，没有则进入规则管理器
async function toggleMock() {
  if (mockToggling.value) return
  mockToggling.value = true
  try {
    if (mockEnabled.value) {
      const detail = await getMockRuleDetail(mockRuleId.value)
      await saveMockRule({ ...detail, isMock: false })
      mockRuleId.value = ''
      mockRuleName.value = ''
      return
    }

    const ruleId = readRecentRuleId()
    if (ruleId === '') {
      openMockRuleMgr(null)
      showNotify({ message: t('mock.global.selectRule'), type: 'warning', duration: 1200 })
      return
    }
    let detail: ProxyMock.MockRule
    try {
      detail = await getMockRuleDetail(ruleId)
    } catch (err) {
      openMockRuleMgr(null)
      showNotify({ message: t('mock.global.ruleMissing'), type: 'warning', duration: 1600 })
      return
    }
    await saveMockRule({ ...detail, isMock: true })
    mockRuleId.value = ruleId
    mockRuleName.value = detail.name ?? ''
  } catch (err) {
    showNotify({ message: t('mock.global.toggleFailed'), type: 'danger', duration: 1200 })
    await refreshMockRule()
  } finally {
    mockToggling.value = false
  }
}

function openSettings() {
  showPopup.value = true
  showMockRuleMgr.value = false
  showSettings.value = true
}

// 刷新或新窗口打开时，恢复仍在进行的 WS 连接，避免 5030 徽标归零
async function loadSocketSnapshot() {
  try {
    const list = await getSocketConnections()
    recordStore.applySocketSnapshot(list ?? [])
  } catch (err) {
    // 快照失败不影响后续实时推送
  }
}

async function loadClients() {
  try {
    clientInfos.value = await getAllPushClients() ?? []
  } catch (err) {
    clientInfos.value = commonStore.clientInfos
  }

  if (targetUid.value != null && clientInfos.value.some(it => it.uid == targetUid.value)) return
  // 优先选中最近扫码注册的设备；没有设备记录时再退回非本机的在线客户端
  const latest = clientInfos.value.find(it => it.uid == commonStore.lastDeviceUid)
  const other = latest ?? clientInfos.value.find(it => it.kind == 'device')
    ?? clientInfos.value.find(it => it.uid != commonStore.uid)
  targetUid.value = (other ?? clientInfos.value[0])?.uid ?? (commonStore.uid || null)
  await loadDelay()
}

// 载入或写入成功后统一重置基线值、输入文本与档位
function setDelay(ms: number) {
  savedDelay.value = ms
  proxyDelay.value = `${ms}`
  delayPreset.value = presetKeyOf(ms)
}

async function loadDelay() {
  if (targetUid.value == null) return
  try {
    const config = await getProxyConfig(targetUid.value)
    setDelay(toDelayMs(config?.delay) ?? 0)
  } catch (err) {
    // 错误提示已由请求层弹出
  }
}

async function onClientChange(uid: string) {
  if (uid == CLIENT_NONE || uid == targetUid.value) return
  targetUid.value = uid
  await loadDelay()
}

// 本机/设备标签：交给 MiniSelect 当 tag 渲染，触发条与弹层选项里都单独成段、不参与截断
function uidTag(uid: string): string {
  if (!uid) return ''
  if (uid == commonStore.uid) return t('proxy.clientLocal')
  return clientInfos.value.find(it => it.uid == uid)?.kind == 'device' ? t('proxy.clientDevice') : ''
}

function shortUid(uid: string) {
  return uid.length > 12 ? `${uid.slice(0, 6)}…${uid.slice(-4)}` : uid
}

// 预设档位立即写盘；自定义档位只展开输入框，由回车或应用按钮提交
async function onPresetChange(key: string) {
  const ms = presetMsOf(key)
  if (ms == null) {
    customOpen.value = true
    await nextTick()
    delayField.value?.focus()
    return
  }
  customOpen.value = false
  proxyDelay.value = `${ms}`
  await applyDelay()
}

// 收起输入行只丢弃未应用的编辑，已生效的延迟与对应档位保持不变
function closeCustomDelay() {
  customOpen.value = false
  setDelay(savedDelay.value)
}

async function applyDelay() {
  if (delaySaving.value) return
  if (targetUid.value == null) {
    showNotify({ message: t('proxy.pickClientFirst'), type: 'warning', duration: 800 })
    // 没有写入对象，档位选择要退回上次生效值
    setDelay(savedDelay.value)
    customOpen.value = false
    return
  }

  const ms = toDelayMs(proxyDelay.value)
  if (ms == null) {
    showNotify({ message: t('mock.editor.validation.delayRange'), type: 'warning', duration: 1200 })
    return
  }
  if (ms === savedDelay.value) return

  delaySaving.value = true
  try {
    await saveProxyConfig(targetUid.value, { delay: ms })
    setDelay(ms)
    customOpen.value = false
    showNotify({
      message: t('proxy.delayApplied', { uid: shortUid(targetUid.value), delay: ms }),
      type: 'success',
      duration: 800,
    })
  } catch (err) {
    showNotify({ message: t('proxy.delayApplyFailed'), type: 'danger', duration: 1200 })
    // 写入失败退回上次生效值，档位与脏态才不会骗人
    setDelay(savedDelay.value)
  } finally {
    delaySaving.value = false
  }
}

async function copyRegisterUrl() {
  const url = commonStore.registerUrl
  if (!url) {
    showNotify({ message: t('proxy.waitingRegister'), type: 'warning', duration: 800 })
    return
  }
  try {
    await copyToClipboard(url)
    showNotify({ message: t('common.linkCopied'), type: 'success', duration: 800 })
  } catch (err) {
    showNotify({ message: t('common.copyFailed'), type: 'danger', duration: 1200 })
  }
}

</script>

<style>
.badge-dot {
  position: absolute;
  display: block;
  border-radius: 50%;
  font-size: var(--van-font-size-xs);
  width: 8px;
  height: 8px;
  background-color: var(--van-danger-color);
  top: -3px;
  right: -3px;
}

.left-panel {
  display: flex;
  flex-direction: column;
  /* 地板 340px 即原先写死的值：字号 7/9 都是 340，字号 10 放宽到 md*26=364。
     新增的 40% 封顶只在包含块窄于 850px 时才接管，而窗口 ≤900px 已切到上下堆叠（width:auto），
     所以字号 9 的观感与改写前一致，封顶只在中等窄窗口（约 900–950px）按回 364 以下。 */
  width: min(max(340px, calc(var(--van-font-size-md) * 26)), 40%);
  height: calc(100% - var(--app-card-gutter) * 2);
  min-height: 0;
  margin: var(--app-card-gutter);
}

/* 列表内容过长时只压缩列表，避免头部工具行被挤扁后与相邻行重叠 */
.left-panel>.van-row {
  flex: none;
}

.right-panel {
  flex-grow: 19;
  flex-basis: 50%;
  min-width: 375px;
  height: calc(100% - var(--app-card-gutter) * 2);
  min-height: 0;
  margin: var(--app-card-gutter) var(--app-sp-xs);
}

.right-panel [data-overlayscrollbars-content] {
  height: 100%;
}

.left-panel-icon {
  /* rem 基准恒 16px，字号设置调不动它；1.7 档对应原先的 1.4rem≈22.4px */
  font-size: calc(var(--van-font-size-md) * 1.7);
  /* .icon-action 给了 sp-tight 内边距，这里用负外距抵回：hover 方格扩到 32.8px，
     工具栏的占位宽度与行高仍是原来的 35.4×27.6，不挤动筛选区也不推高下方内容 */
  margin: calc(var(--app-sp-xs) - var(--app-sp-tight)) calc(var(--app-sp-md) - var(--app-sp-tight));
  color: var(--van-gray-8)
}

/* 顶部工具行：左侧类型筛选 + 右侧功能图标，禁用拖拽区穿透 */
.left-toolbar {
  z-index: 100;
  -webkit-app-region: no-drag;
}

.left-toolbar-actions {
  /* 右侧功能图标始终贴右，左侧筛选组在历史模式下只禁用不改宽度 */
  margin-left: auto;
  padding: 1px 0;
}

/* 模式切换与模式状态同行：左侧分段控件，右侧是 Mock 状态条（实时）或存储用量（历史） */
.panel-context-row {
  flex: none;
  gap: var(--app-sp-sm);
  margin-top: var(--app-sp-sm);
  padding: 0 0 0 var(--app-sp-sm);
}

/* 实时面板用 v-show 保活：切到历史再切回来，列表数据与滚动位置都不丢 */
.live-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.detail-state {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--app-sp-3xl) 0;
}

.left-panel .van-checkbox__label .proxy-type-icon {
  /* 写死 14px；1.1 档在默认字号下 14.3px */
  font-size: calc(var(--van-font-size-md) * 1.1);
  font-weight: bold;
}

/* 类型筛选组：宽度按内容自适应，避免因图标字号变化后固定宽度不足 */
.proxy-type-group {
  padding-left: 7px;
}

/* 埋点这一项做成分段控件：左段方块管筛选，右段管配置，边框与竖线把两者绑成一组，与 WS 勾选框拉开 */
.proxy-type-stat {
  position: relative;
  display: inline-flex;
  align-items: center;
  align-self: center;
  margin: 0 var(--app-sp-sm);
  padding-left: 5px;
  border-radius: var(--van-radius-md);
}

/* 外框线宽与 Vant 单元格发丝线一致：1px 线经 scale(.5) 落在视觉 0.5px，颜色读同一套 --van-border-color */
.proxy-type-stat::after {
  content: '';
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
}

.proxy-type-stat-split {
  width: 1px;
  align-self: stretch;
  margin: 4px 0;
  background: var(--van-border-color);
  transform: scaleX(.5);
}

/* 次级文字色，不与主图标抢注意力；点它只开配置，不切换勾选 */
.stat-config-trigger {
  align-self: center;
  color: var(--van-text-color-2);
}

/* 历史模式下筛选组整体禁用：勾选框由 Vant 处理，配置入口与在线态需按禁用色收拢 */
.proxy-type-group.is-disabled .stat-config-trigger {
  color: var(--van-text-color-3);
  cursor: not-allowed;
}

.proxy-type-group.is-disabled .proxy-type-icon.is-live {
  color: inherit;
}

.proxy-type-group :deep(.van-checkbox) {
  padding: 5px 10px;
  --van-checkbox-size: 16px;
}

/* 必须排在上面那条通用内边距之后：同特异性下靠源码顺序生效，分段控件的左内边距要更宽 */
.proxy-type-group .proxy-type-stat :deep(.van-checkbox) {
  padding: 4px 6px 4px 14px;
}

/* 有活跃连接时图标变绿，配合徽标数字作为 WS 入口提示 */
.proxy-type-icon.is-live {
  color: var(--van-success-color);
}

.socket-empty-state {
  padding: 24px 12px;
  /* 默认 24px；副文案要跟说明贴在一起，只留一行文字级的间隙 */
  --van-empty-bottom-margin-top: var(--app-sp-sm);
}

.socket-empty-hint {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-md);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
  text-align: left;
}

/* 暗色下 vant 把整个 van-empty 压到 50% 透明度，叠加 --van-text-color-3(#4d4d4d) 后副文案不可读；
   文字恢复满不透明并升一档，插画仍按 vant 的意图压暗 */
.van-theme-dark .socket-empty-state .van-empty {
  opacity: 1;
}

.van-theme-dark .socket-empty-state .van-empty__image {
  opacity: .5;
}

.van-theme-dark .socket-empty-state .socket-empty-hint {
  color: var(--van-text-color-2);
}

/* 设备作用域 chip：与右侧档位下拉同一个 MiniSelect，描边/圆角/箭头与字号都由组件与所在行提供；
   这里只规定宽度分配——chip 吃掉档位下拉之外的剩余空间 */
.client-picker {
  flex: 1 1 auto;
}

.snap-panel {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  margin: var(--app-sp-tight) 0 0 0;
}

/* 全局 Mock 开关：与模式切换同行，吃掉分段控件之外的剩余宽度；点击整条即可切换 */
.mock-global-bar {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  box-sizing: border-box;
  min-height: var(--app-context-row-height);
  gap: var(--app-sp-md);
  padding: var(--app-sp-tight) var(--app-sp-lg);
  --mock-global-border-color: var(--van-border-color);
  border-radius: var(--van-radius-md);
  background: var(--van-gray-1);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  cursor: pointer;
}

/* 外框与 Vant 单元格分割线同款：1px 经 scale(.5) 落在视觉 0.5px；is-on 只换描边色 */
.mock-global-bar::after {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--mock-global-border-color);
  border-radius: calc(var(--van-radius-md) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

.mock-global-bar.is-on {
  --mock-global-border-color: var(--van-success-color);
  background: color-mix(in srgb, var(--van-success-color) 8%, transparent);
  color: var(--van-success-color);
}

.mock-global-icon {
  flex: none;
  font-size: calc(var(--van-font-size-md) * 1.1);
}

.mock-global-switch {
  --van-switch-size: calc(var(--van-font-size-md) * 1.2);
  flex: none;
}

.mock-global-text {
  flex: 1 1 auto;
}

/* 档位行：设备 chip 吃掉剩余宽度，档位下拉定宽；两个下拉共用同一行高 */
.proxy-delay-bar {
  gap: var(--app-sp-lg);
  padding: var(--app-sp-lg) 0 var(--app-sp-sm) var(--app-sp-sm);
  --mini-select-bar-height: var(--app-control-height);
}

/* 定宽而不是按内容伸缩：切换档位时标签长短不一，让宽度跟着变会把左侧设备 chip 挤来挤去 */
.proxy-delay-bar .delay-preset {
  flex: none;
  width: var(--app-picker-fixed-width);
}

/* 自定义档位才展开的数值行：单位常驻，未应用点与应用按钮成对 */
.proxy-delay-custom {
  gap: var(--app-sp-lg);
  padding: 0 0 var(--app-sp-lg) var(--app-sp-sm);
}

.proxy-delay-custom .delay-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  white-space: nowrap;
}

/* 标签收进框内后按内容取宽，不再吃 Vant 默认的 6.2em */
.proxy-delay-custom .delay-input .van-field__label {
  width: auto;
  margin-right: var(--app-sp-sm);
}

.proxy-delay-custom .delay-input {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  height: var(--app-control-height);
  box-sizing: border-box;
  padding: 0 var(--app-sp-tight);
  border-radius: var(--van-radius-md);
  background: var(--van-background-2);
  font-size: var(--van-font-size-sm);
}

/* 输入框外框与 Vant 单元格分割线同款：1px 经 scale(.5) 落在视觉 0.5px */
.proxy-delay-custom .delay-input::after {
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

.proxy-delay-custom .delay-input .van-field__body {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}

.proxy-delay-custom .delay-unit {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.proxy-delay-custom .delay-dirty {
  flex: none;
  width: calc(var(--van-font-size-md) * 0.5);
  height: calc(var(--van-font-size-md) * 0.5);
  border-radius: 50%;
  background: var(--van-warning-color);
}

/* 未应用点与两枚裸图标都收进输入框右侧，共用一套 .icon-action 尺寸 */
.proxy-delay-custom .delay-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--app-sp-xs);
  margin-left: var(--app-sp-sm);
}

/* Vant 在字段右侧把图标改成 display:block 并继承 24px 行高，会把 28px 的动作方格顶出框高被裁掉，这里收回字形行高 */
.proxy-delay-custom .delay-actions .van-icon {
  line-height: 1;
}

/* 窄窗口下左右面板改为上下堆叠，列表占上方固定比例，详情占剩余空间 */
@media (max-width: 900px) {
  .proxy-page {
    flex-direction: column;
  }

  .left-panel {
    flex: none;
    width: auto;
    min-width: 0;
    height: 42%;
    margin: var(--app-card-gutter);
  }

  .right-panel {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
    height: auto;
    min-height: 0;
    margin: var(--app-card-gutter);
  }
}

.register-url {
  text-decoration: underline;
  width: 300px;
  color: var(--van-text-color);
  /* 下沿单给到弹层沟道那一档：5.2px 时下划线几乎压在 8px 圆角上，看着像被裁掉了 */
  padding: var(--app-sp-tight) var(--app-sp-tight) var(--app-sp-3xl);
  font-size: var(--van-font-size-md);
  user-select: text;
  word-break: break-all;
  cursor: pointer;
}

.register-url:focus {
  font-weight: bold;
}
</style>
