<template>
  <div class="share-panel" :class="[`share-panel--${mode}`, { 'is-fill': fill }]">
    <div v-if="!configOpen" class="share-shell">
      <div class="share-head">
        <span class="hint share-scope truncate" v-tip="$t('settings.share.scopeNote')">{{ $t('settings.share.scopeNote') }}</span>
        <van-switch v-if="mode === 'backup'" :model-value="enabled" :disabled="busy" size="var(--app-switch-size)"
          @update:model-value="onEnabledChange" />
      </div>

      <div class="share-scroll">
        <section class="share-location">
          <div class="share-location-head">
            <span class="share-location-name">{{ locationTitle }}</span>
            <span class="share-status truncate" :class="{ 'is-problem': status.problem }" v-tip="statusText">{{ statusText }}</span>
          </div>
          <div class="share-location-summary">
            <span v-if="locationSummary !== ''" class="share-value truncate" v-tip="locationSummary">{{ locationSummary }}</span>
            <span v-else class="hint share-missing">{{ locationMissingText }}</span>
          </div>
          <div class="share-location-actions">
            <van-button size="small" plain :disabled="busy" @click="onOpenConfig">
              {{ channelKind != null ? $t('settings.share.changeLocation') : $t('settings.share.chooseLocation') }}
            </van-button>
            <van-button v-if="channelKind != null" size="small" plain :disabled="busy || !canUseRemote || !locationReady" @click="onCheck">
              {{ $t('settings.share.testAction') }}
            </van-button>
            <van-button v-if="detailsAvailable" size="small" plain @click="showDetails = !showDetails">
              {{ showDetails ? $t('settings.share.hideDetails') : $t('settings.share.showDetails') }}
            </van-button>
          </div>
          <div v-if="showDetails && detailsAvailable" class="share-details">
            <template v-if="share.kind === 'webdav'">
              <div class="share-detail-row">
                <span class="hint">{{ $t('settings.share.capabilityLabel') }}</span>
                <span class="share-detail-value truncate" v-tip="capabilityText">{{ capabilityText }}</span>
              </div>
              <div class="hint share-detail-note">{{ capabilityNote }}</div>
            </template>
            <div v-if="budgetText !== ''" class="hint share-detail-note">{{ budgetText }}</div>
          </div>
        </section>

        <template v-if="mode === 'backup'">
          <van-cell v-if="running || backup != null" class="share-readout" :title="$t('settings.share.backupLabel')">
            <template #value>
              <span :class="{ num: !running }">{{ progressText }}</span>
            </template>
          </van-cell>
          <van-cell v-if="hasManifest" class="share-readout" :title="$t('settings.share.lastBackupLabel')">
            <template #value>
              <span class="truncate" v-tip="lastBackupText">{{ lastBackupText }}</span>
            </template>
          </van-cell>
        </template>

        <template v-else>
          <div v-if="hasManifest" class="share-scenes">
            <div class="share-scenes-head">
              <span class="share-head-label">{{ $t('settings.share.scenesLabel') }}</span>
              <span class="hint">{{ overviewSummary }}</span>
            </div>
            <div class="share-scenes-body">
              <template v-if="overview != null">
                <van-field v-model="sceneQuery" class="share-scene-search" :placeholder="$t('settings.share.searchPlaceholder')" clearable />
                <div class="share-scene-tools">
                  <van-button size="mini" plain @click="onSelectAll">{{ $t('settings.share.selectAll') }}</van-button>
                  <van-button size="mini" plain @click="onClearSelection">{{ $t('settings.share.clearSelection') }}</van-button>
                  <van-button size="mini" plain :disabled="busy" @click="onReloadOverview">{{ $t('settings.share.rereadAction') }}</van-button>
                </div>
                <van-checkbox-group v-model="checkedKeys" class="share-scene-list">
                  <van-checkbox v-for="scene in filteredScenes" :key="scene.key" :name="scene.key" shape="square" class="share-scene">
                    <span class="share-scene-name truncate" v-tip="scene.name">{{ scene.name }}</span>
                    <span class="hint share-scene-meta num">{{ sceneMetaText(scene) }}</span>
                  </van-checkbox>
                </van-checkbox-group>
                <div v-if="filteredScenes.length === 0" class="hint share-unavailable">{{ $t('settings.share.noMatch') }}</div>
                <div v-if="overview.unavailable.length > 0" class="hint share-unavailable">
                  {{ $t('settings.share.unavailableNote', { count: overview.unavailable.length }) }}
                </div>
              </template>
              <div v-else class="hint share-unavailable">{{ overviewEmptyText }}</div>
            </div>
          </div>
          <div v-else class="hint share-restore-empty">{{ restoreEmptyText }}</div>
        </template>
      </div>

      <van-row class="share-actions actions-bar" align="center" justify="space-between" :wrap="false">
        <span class="hint share-foot-note" v-tip="footNote">{{ footNote }}</span>
        <van-row class="share-foot-buttons actions-bar" align="center" justify="end">
          <template v-if="mode === 'backup'">
            <van-button v-if="running" size="small" plain type="warning" @click="onCancel">
              {{ $t('settings.share.cancelAction') }}
            </van-button>
            <van-button v-else size="small" plain type="primary" :disabled="busy || !enabled || !canUseRemote || !locationReady" @click="onStartBackup">
              {{ $t('settings.share.backupAction') }}
            </van-button>
          </template>
          <template v-else>
            <van-button size="small" plain type="primary"
              :disabled="busy || !canUseRemote || !locationReady || selectedKeys.length === 0" @click="onRestore">
              {{ $t('settings.share.restoreAction', { count: selectedKeys.length }) }}
            </van-button>
          </template>
          <van-button size="small" plain @click="emit('close')">{{ $t('settings.share.closeAction') }}</van-button>
        </van-row>
      </van-row>
    </div>

    <div v-else class="share-config-shell">
      <van-tabs v-model:active="configKind" class="share-tabs" :ellipsis="false" @change="onConfigKindChange">
        <van-tab name="dir" :title="$t('settings.share.channelDir')" />
        <van-tab name="webdav" :title="$t('settings.share.channelWebdav')" />
        <van-tab name="s3" :title="$t('settings.share.channelS3')" />
      </van-tabs>

      <div class="share-config-scroll">
        <div v-if="configKind === 'dir'" class="share-config">
          <van-field class="share-dir-field" :model-value="dirDraft" :border="false" readonly label-align="right" :label="$t('settings.share.dirLabel')" :placeholder="$t('settings.share.noDir')">
            <template #button>
              <div class="share-dir-actions">
                <van-button size="small" plain @click="onPickDir">{{ $t('settings.share.pickDir') }}</van-button>
                <van-button v-if="dirDraft !== ''" size="small" plain @click="onClearDir">{{ $t('settings.share.clearDir') }}</van-button>
              </div>
            </template>
          </van-field>
          <div class="hint share-config-note">{{ $t('settings.share.dirNote') }}</div>
        </div>

        <div v-else-if="configKind === 'webdav'" class="share-config">
          <van-field v-model="baseDraft" label-align="right" :label="$t('settings.share.webdavUrlLabel')" :placeholder="$t('settings.share.webdavUrlPlaceholder')" />
          <van-field v-model="userDraft" label-align="right" :label="$t('settings.share.webdavUserLabel')" :placeholder="userPlaceholder" />
          <van-field v-model="secretDraft" type="password" :border="false" label-align="right" :label="$t('settings.share.webdavSecretLabel')" :placeholder="$t('settings.share.webdavSecretSaved')" />
          <div class="share-cred">
            <span class="hint share-cred-note truncate" :title="credNote">{{ credNote }}</span>
            <van-button v-if="webdavStored" size="small" plain @click="onClearCredential">{{ $t('settings.share.webdavClear') }}</van-button>
          </div>
          <div class="hint share-config-note">{{ $t('settings.share.webdavAppPassword') }}</div>
        </div>

        <div v-else class="share-config">
          <van-field label-align="right" :label="$t('settings.share.s3PresetLabel')">
            <template #input>
              <van-radio-group v-model="s3Preset" direction="horizontal" class="share-preset" @change="onS3PresetChange">
                <van-radio name="r2">R2</van-radio>
                <van-radio name="aws">AWS</van-radio>
                <van-radio name="minio">MinIO</van-radio>
                <van-radio name="custom" disabled>{{ $t('settings.share.s3PresetCustom') }}</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <van-field v-model="s3EndpointDraft" label-align="right" :label="$t('settings.share.s3EndpointLabel')" :placeholder="$t('settings.share.s3EndpointPlaceholder')" />
          <van-field v-model="s3RegionDraft" label-align="right" :label="$t('settings.share.s3RegionLabel')" :placeholder="$t('settings.share.s3RegionPlaceholder')" />
          <van-field v-model="s3BucketDraft" label-align="right" :label="$t('settings.share.s3BucketLabel')" :placeholder="$t('settings.share.s3BucketPlaceholder')" />
          <van-field v-model="s3PrefixDraft" label-align="right" :label="$t('settings.share.s3PrefixLabel')" :placeholder="$t('settings.share.s3PrefixPlaceholder')" />
          <van-field label-align="right" :label="$t('settings.share.s3PathStyleLabel')">
            <template #input>
              <van-switch v-model="s3PathStyleDraft" size="20" />
            </template>
          </van-field>
          <van-field v-model="accessKeyDraft" label-align="right" :label="$t('settings.share.s3AccessKeyLabel')" :placeholder="accessKeyPlaceholder" />
          <van-field v-model="s3SecretDraft" type="password" :border="false" label-align="right" :label="$t('settings.share.s3SecretLabel')" :placeholder="$t('settings.share.s3SecretPlaceholder')" />
          <div class="share-cred">
            <span class="hint share-cred-note truncate" :title="$t('settings.share.s3CredNote')">{{ $t('settings.share.s3CredNote') }}</span>
            <van-button v-if="s3Stored" size="small" plain @click="onClearS3Credential">{{ $t('settings.share.s3Clear') }}</van-button>
          </div>
          <div class="hint share-config-note">{{ $t('settings.share.s3ConfigNote') }}</div>
        </div>
      </div>

      <div class="share-config-actions">
        <van-button size="small" plain @click="configOpen = false">
          {{ $t('settings.share.backAction') }}
        </van-button>
        <van-button size="small" plain type="primary" :disabled="busy || !configReady" @click="onSaveConfig">
          {{ $t('settings.share.saveAndTest') }}
        </van-button>
      </div>
    </div>
  </div>

  <van-dialog v-model:show="confirming" width="var(--app-popup-w-sm)" :show-confirm-button="false">
    <template #title>
      <div class="share-confirm-head">{{ $t('settings.share.confirmTitle') }}</div>
    </template>
    <div class="share-confirm">
      <div class="share-confirm-location">
        <span>{{ locationTitle }}</span>
        <span v-if="locationSummary !== ''" class="hint truncate" :title="locationSummary">{{ locationSummary }}</span>
      </div>
      <div>{{ estimateText }}</div>
      <div v-if="budgetText !== ''" class="hint">{{ budgetText }}</div>
      <div v-if="estimate != null && estimate.skipped === estimate.scenes" class="hint">
        {{ $t('settings.share.confirmNoChanges') }}
      </div>
    </div>
    <template #footer>
      <div class="share-confirm-actions">
        <van-button size="small" plain @click="confirming = false">{{ $t('settings.share.closeAction') }}</van-button>
        <van-button size="small" plain type="primary" :disabled="busy" @click="onConfirmBackup">
          {{ $t('settings.share.confirmBackup') }}
        </van-button>
      </div>
    </template>
  </van-dialog>
</template>

<script setup lang="ts">
import { MOCK_SHARE_CODES } from '@shared/mock.errors'
import type { MainCallResult } from '@shared/ipc.api'
import type { MockPackImportOptions, MockPackImportResult, MockPackPreviewResult } from '@shared/mock.pack'
import type {
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult, MockShareCapabilityReading,
  MockShareConfig, MockShareRemoteOverview, MockShareSceneSummary,
  MockShareWebDavLevel,
} from '@shared/mock.share'
import type { MockShareCredentialState } from '@shared/mock.share.credential'
import { showNotify } from 'vant'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatBytes } from '../../../common/format'
import { CommonStore } from '../../../store'
import type { MockImportSource } from './import-source'

type ShareMode = 'backup' | 'restore'
type ShareKind = 'dir' | 'webdav' | 's3'
type S3Preset = 'r2' | 'aws' | 'minio' | 'custom'

const props = withDefaults(defineProps<{
  /** 所在弹窗是否打开且停在这一档：关掉要把状态收回，下次打开停在主视图 */
  show?: boolean
  /** 备份面板还是恢复面板；备份与恢复共用位置卡片与配置视图 */
  mode?: ShareMode
  /** 嵌在固定高度弹窗里时把它撑满，而不是自带 55vh */
  fill?: boolean
}>(), { show: true, mode: 'backup', fill: false })

const emit = defineEmits<{ close: []; source: [MockImportSource] }>()

// 备份任务住在这一份组件里，`running` 向外镜像：场景页标题行那枚浮标读它，关掉弹窗也还能找回进度
const running = defineModel<boolean>('running', { default: false })
// 配置视图开着时由宿主把遮罩关闭关掉，避免丢掉未保存的位置草稿
const configOpen = defineModel<boolean>('configOpen', { default: false })

const { t, te } = useI18n()
const commonStore = CommonStore()

const configKind = ref<ShareKind>('dir')
const confirming = ref(false)
const showDetails = ref(false)
const sceneQuery = ref('')

const busy = ref(false)
const progress = ref<MockShareBackupProgress>(null)
const status = ref({ text: '', problem: false })
const estimate = ref<MockShareBackupEstimate>(null)
const backup = ref<MockShareBackupResult>(null)
const lastBackup = ref<MockShareRemoteOverview>(null)
const lastBackupLoading = ref(false)
const lastBackupFailed = ref(false)
const lastBackupKnown = ref(false)
const overview = ref<MockShareRemoteOverview>(null)
const checkedKeys = ref<string[]>([])

// 本机目录草稿：选目录不再立刻落配置，先落在配置视图里，与 WebDAV/S3 的「保存并测试」同一套提交时机。
const dirDraft = ref('')
// WebDAV 三格草稿。口令草稿只在用户打字时有内容，保存成功就地清空。
const baseDraft = ref('')
const userDraft = ref('')
const secretDraft = ref('')
// S3 坐标草稿与两把密钥。
const s3EndpointDraft = ref('')
const s3RegionDraft = ref('')
const s3BucketDraft = ref('')
const s3PrefixDraft = ref('')
const s3PathStyleDraft = ref(true)
const accessKeyDraft = ref('')
const s3SecretDraft = ref('')
const s3Preset = ref<S3Preset>('custom')
const credential = ref<MockShareCredentialState>(null)
const capability = ref<MockShareCapabilityReading>(null)
const probing = ref(false)

const share = computed<MockShareConfig>(() => commonStore.serverConfig.mockShare
  ?? { channel: 'off', enabled: false, kind: 'off' })

/** 开关只拦备份：关掉以后测试连接、清单概览、恢复照常 */
const enabled = computed(() => share.value.enabled === true)

/** 当前备份位置；`off` 返回 null，位置卡片只说「未选择」 */
const channelKind = computed<ShareKind | null>(() => {
  const kind = share.value.kind
  return kind === 'dir' || kind === 'webdav' || kind === 's3' ? kind : null
})

const hasManifest = computed(() => channelKind.value != null)

const locationTitle = computed(() => {
  const kind = channelKind.value
  if (kind === 'dir') return t('settings.share.channelDir')
  if (kind === 'webdav') return t('settings.share.channelWebdav')
  if (kind === 's3') return t('settings.share.channelS3')
  return t('settings.share.locationEmpty')
})

const webdavStored = computed(() => credential.value?.channel === 'webdav' && credential.value.hasCredential)
const s3Stored = computed(() => credential.value?.channel === 's3' && credential.value.hasCredential)

/** 凭据读数与「现在这一档」配对：两档凭据分文件存，`credential` 可能还留着上一档的答案 */
const hasCredential = computed(() => credential.value != null
  && credential.value.channel === share.value.kind && credential.value.hasCredential)

/** 位置素材是否齐备：目录要路径，WebDAV 要已保存凭据，S3 要坐标 + 凭据。与开关无关 */
const locationReady = computed(() => {
  const value = share.value
  if (value.kind === 'dir') return (value.dir ?? '') !== ''
  if (value.kind === 'webdav') return hasCredential.value
  if (value.kind === 's3') {
    return hasCredential.value && (value.endpoint ?? '') !== '' && (value.region ?? '') !== '' && (value.bucket ?? '') !== ''
  }
  return false
})

/** 这一档能不能对外发请求；读数还没拿到时按钮该是灰的 */
const canUseRemote = computed(() => (share.value.kind !== 'webdav' && share.value.kind !== 's3')
  || hasCredential.value)

/** 三格一次提交，所以三格齐了才让按 */
const credReady = computed(() => baseDraft.value.trim() !== '' && userDraft.value.trim() !== ''
  && (webdavStored.value || secretDraft.value !== ''))

const credNote = computed(() => webdavStored.value
  ? t('settings.share.webdavCredKeptNote')
  : t('settings.share.webdavCredAskNote'))

/** S3 一次提交坐标与两把密钥；缺任何一格都在按钮上先拦住 */
const s3Ready = computed(() => s3EndpointDraft.value.trim() !== '' && s3RegionDraft.value.trim() !== ''
  && s3BucketDraft.value.trim() !== '' && accessKeyDraft.value.trim() !== ''
  && (s3Stored.value || s3SecretDraft.value !== ''))

const accessKeyPlaceholder = computed(() => {
  const masked = credential.value?.channel === 's3' ? credential.value.accessKeyIdMasked : null
  return masked == null || masked === '' ? t('settings.share.s3AccessKeyPlaceholder') : masked
})

const userPlaceholder = computed(() => {
  const masked = credential.value?.channel === 'webdav' ? credential.value.usernameMasked : null
  return masked == null || masked === '' ? t('settings.share.webdavUserPlaceholder') : masked
})

const locationSummary = computed(() => {
  const value = share.value
  if (value.kind === 'dir') return value.dir ?? ''
  if (value.kind === 'webdav') {
    const state = credential.value
    if (state?.channel !== 'webdav') return ''
    return [state.baseUrl ?? '', state.usernameMasked ?? ''].filter(part => part !== '').join(' · ')
  }
  if (value.kind === 's3') {
    const prefix = (value.prefix ?? '').replace(/^\/+|\/+$/g, '')
    const base = [value.endpoint ?? '', value.bucket ?? ''].filter(part => part !== '').join('/')
    return prefix === '' ? base : `${base}/${prefix}`
  }
  return ''
})

const locationMissingText = computed(() => {
  const kind = share.value.kind
  if (kind === 'dir') return t('settings.share.noDir')
  if (kind === 's3') return s3Stored.value ? t('settings.share.statusUnconfigured') : t('settings.share.statusNoCredentialS3')
  if (kind === 'webdav') return webdavStored.value ? t('settings.share.statusUnconfigured') : t('settings.share.statusNoCredential')
  return t('settings.share.statusUnconfigured')
})

const configReady = computed(() => {
  if (configKind.value === 'dir') return dirDraft.value.trim() !== ''
  if (configKind.value === 'webdav') return credReady.value
  return s3Ready.value
})

const detailsAvailable = computed(() => share.value.kind === 'webdav' || budgetText.value !== '')

const budget = computed(() => estimate.value?.budget ?? null)

const capabilityReading = computed<MockShareCapabilityReading>(() => {
  const value = capability.value
  if (value != null) return value
  const cost = budget.value
  return cost == null || cost.channel !== 'webdav' || cost.probedAt == null ? null
    : { level: cost.level, source: 'cache', methods: [], probedAt: cost.probedAt }
})

const capabilityText = computed(() => {
  if (probing.value) return t('settings.share.capabilityProbing')
  const value = capabilityReading.value
  if (value == null || value.source === 'default') return t('settings.share.capabilityUnknown')
  const labels: Record<MockShareWebDavLevel, string> = {
    L1: t('settings.share.levelAtomic'),
    L2: t('settings.share.levelSemiAtomic'),
    L3: t('settings.share.levelNonAtomic'),
  }
  if (value.source === 'probe') return `${labels[value.level]} · ${t('settings.share.capabilityJustProbed')}`
  const at = value.probedAt == null ? '' : t('settings.share.capabilityCached', { time: timeText(value.probedAt) })
  return at === '' ? labels[value.level] : `${labels[value.level]} · ${at}`
})

const capabilityNote = computed(() => {
  const value = capabilityReading.value
  if (value == null || value.source === 'default') return t('settings.share.levelNoteUnknown')
  const notes: Record<MockShareWebDavLevel, string> = {
    L1: t('settings.share.levelNoteAtomic'),
    L2: t('settings.share.levelNoteSemi'),
    L3: t('settings.share.levelNoteNonAtomic'),
  }
  return notes[value.level]
})

const statusText = computed(() => {
  if (status.value.text !== '') return status.value.text
  const kind = share.value.kind
  if (kind === 'off') return t('settings.share.statusOff')
  if ((kind === 'webdav' || kind === 's3') && credential.value == null) {
    return t('settings.share.statusCredentialPending')
  }
  if (!locationReady.value) return locationMissingText.value
  // 关掉备份不影响恢复，状态行只说「备份没开」，不把位置说成不可用
  return enabled.value ? t('settings.share.statusIdle') : t('settings.share.statusBackupOff')
})

const estimateText = computed(() => {
  const value = estimate.value
  if (value == null) return t('settings.share.estimateUnknown')
  const parts = [t('settings.share.estimateValue', {
    scenes: value.scenes,
    records: value.records,
    bytes: formatBytes(value.bytes),
    written: formatBytes(value.writtenBytes),
    skipped: value.skipped,
  })]
  if (value.oversize.length > 0) parts.push(t('settings.share.oversizeNote', { count: value.oversize.length }))
  return parts.join(' · ')
})

const budgetText = computed(() => {
  const value = estimate.value?.budget
  if (value == null) return ''
  const parts = [t('settings.share.budgetValue', { files: value.files, requests: value.requests })]
  if (value.channel === 'webdav' && value.probedAt == null) parts.push(t('settings.share.budgetByDefaultLevel'))
  parts.push(t('settings.share.budgetNote'))
  return parts.join(' · ')
})

const progressText = computed(() => {
  if (running.value) {
    const value = progress.value
    if (value == null) return t('settings.share.backupWaiting')
    return t('settings.share.backupProgress', {
      done: value.scenesDone,
      total: value.sceneTotal,
      records: value.records,
      written: formatBytes(value.writtenBytes),
    })
  }
  const value = backup.value
  if (value == null) return ''
  const base = t('settings.share.backupResult', {
    scenes: value.scenes,
    records: value.records,
    bytes: formatBytes(value.bytes),
    written: formatBytes(value.writtenBytes),
    skipped: value.skipped,
    time: timeText(value.createdAt),
  })
  return value.failed.length > 0
    ? `${base} ${t('settings.share.backupFailedNote', { count: value.failed.length })}`
    : base
})

const lastBackupText = computed(() => {
  if (lastBackupLoading.value) return t('settings.share.backupLoading')
  if (lastBackupFailed.value) return t('settings.share.backupReadFailed')
  if (!lastBackupKnown.value) return t('settings.share.notRead')
  const last = lastBackup.value
  if (last == null) return t('settings.share.backupUnknown')
  const parts = [t('settings.share.checkDir', {
    scenes: last.scenes.length,
    records: last.records,
    bytes: formatBytes(last.bytes),
  })]
  if (last.createdAt != null) parts.push(t('settings.share.checkAt', { time: timeText(last.createdAt) }))
  return parts.join(' · ')
})

const overviewSummary = computed(() => {
  const value = overview.value
  if (value == null) return ''
  return value.scenes.length === 0
    ? t('settings.share.checkEmpty')
    : t('settings.share.sceneCount', { count: value.scenes.length, records: value.records, bytes: formatBytes(value.bytes) })
})

const filteredScenes = computed(() => {
  const query = sceneQuery.value.trim().toLowerCase()
  const list = overview.value?.scenes ?? []
  return query === ''
    ? list
    : list.filter(scene => scene.name.toLowerCase().includes(query) || scene.key.toLowerCase().includes(query))
})

const overviewEmptyText = computed(() => {
  if (lastBackupLoading.value) return t('settings.share.loadingOverview')
  if (lastBackupFailed.value) return t('settings.share.backupReadFailed')
  return t('settings.share.checkEmpty')
})

const restoreEmptyText = computed(() => locationMissingText.value)

const footNote = computed(() => {
  if (props.mode === 'restore') return t('settings.share.restoreNote')
  return enabled.value ? t('settings.share.backupFootNote') : t('settings.share.backupOffNote')
})

const selectedKeys = computed(() =>
  (overview.value?.scenes ?? []).filter(scene => checkedKeys.value.includes(scene.key)).map(scene => scene.key))

const lastBackupSource = computed(() => {
  const value = share.value
  if (value.kind === 'dir') return value.dir == null || value.dir === '' ? '' : `dir:${value.dir}`
  if (value.kind === 'webdav') {
    const state = credential.value
    return state?.channel === 'webdav' && state.hasCredential && state.baseUrl != null && state.baseUrl !== ''
      ? `webdav:${state.baseUrl}`
      : ''
  }
  if (value.kind === 's3') {
    const state = credential.value
    const ready = state?.channel === 's3' && state.hasCredential
      && (value.endpoint ?? '') !== '' && (value.bucket ?? '') !== ''
    return ready ? `s3:${value.endpoint}/${value.bucket}/${value.prefix ?? ''}` : ''
  }
  return ''
})

// 位置换了一档就把凭据读数换成那一档的。看 `kind` 不看 `enabled`：关掉备份没有换位置。
watch(() => share.value.kind, (kind) => {
  if (kind === 'webdav' || kind === 's3') {
    if (credential.value?.channel !== kind) void loadCredential(kind)
  }
})

// 打开恢复态、或位置变化时自动读一次清单；备份态只更新「上次备份」读数。
let lastBackupRequest = 0
watch([() => props.show, lastBackupSource, () => props.mode], ([visible, source, currentMode]) => {
  // 整窗关掉要把「位置设置」那一屏也收回来，下次打开停在主视图
  if (!visible) configOpen.value = false
  if (!visible || source === '') {
    lastBackupRequest += 1
    lastBackup.value = null
    lastBackupLoading.value = false
    lastBackupFailed.value = false
    lastBackupKnown.value = false
    overview.value = null
    checkedKeys.value = []
    return
  }
  void loadLastBackup(currentMode === 'restore')
}, { immediate: true })

// 返回主视图时把凭据读数换回当前位置，主卡片不能停在别的档的答案上。
watch(configOpen, (visible) => {
  if (visible) return
  const kind = channelKind.value
  if (kind === 'webdav' || kind === 's3') void loadCredential(kind)
})

// 改动后的自定义预设：区域或寻址方式不再等于所选预设，就落回「自定义」。
watch([s3RegionDraft, s3PathStyleDraft], () => {
  const preset = s3Preset.value
  if (preset === 'custom') return
  const matches = preset === 'r2'
    ? s3RegionDraft.value.trim() === 'auto' && s3PathStyleDraft.value
    : preset === 'minio'
      ? s3RegionDraft.value.trim() === 'us-east-1' && s3PathStyleDraft.value
      : s3RegionDraft.value.trim() === '' && !s3PathStyleDraft.value
  if (!matches) s3Preset.value = 'custom'
})

onMounted(() => {
  fillS3Drafts()
  if (share.value.kind === 'webdav' || share.value.kind === 's3') void loadCredential(share.value.kind)
  window.mainApi?.onMockShareProgress((value) => {
    if (value == null) return
    running.value = true
    progress.value = value
    estimate.value = null
  })
})

onBeforeUnmount(() => window.mainApi?.offMockShareProgress())

function timeText(at?: number): string {
  if (at == null || !Number.isFinite(at)) return ''
  const date = new Date(at)
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`
}

function sceneMetaText(scene: MockShareSceneSummary): string {
  return t('settings.share.sceneMeta', {
    records: scene.records,
    bytes: formatBytes(scene.bytes),
    shards: scene.shards,
  })
}

function reset() {
  status.value = { text: '', problem: false }
  estimate.value = null
  backup.value = null
  overview.value = null
  checkedKeys.value = []
  sceneQuery.value = ''
  progress.value = null
  running.value = false
  capability.value = null
  confirming.value = false
}

function fillS3Drafts() {
  s3EndpointDraft.value = share.value.endpoint ?? ''
  s3RegionDraft.value = share.value.region ?? ''
  s3BucketDraft.value = share.value.bucket ?? ''
  s3PrefixDraft.value = share.value.prefix ?? ''
  s3PathStyleDraft.value = share.value.forcePathStyle !== false
  s3Preset.value = 'custom'
}

async function save(next: MockShareConfig): Promise<boolean> {
  try {
    const config = await window.mainApi?.updateBizConfig(JSON.stringify({ ...commonStore.serverConfig, mockShare: next }))
    if (config) commonStore.updateServerConfig(config)
    return true
  } catch (err: any) {
    showNotify({ type: 'warning', message: t('settings.sys.saveConfigFailed', { reason: err?.message ?? err }) })
    return false
  }
}

async function onEnabledChange(next: boolean) {
  if (next === enabled.value) return
  reset()
  // 只动开关：位置留在 `kind` 上，关掉备份后恢复照旧能读清单、按勾选导入
  await save({ ...share.value, enabled: next })
}

function onOpenConfig() {
  const kind = channelKind.value ?? 'dir'
  configKind.value = kind
  dirDraft.value = share.value.dir ?? ''
  baseDraft.value = ''
  userDraft.value = ''
  secretDraft.value = ''
  accessKeyDraft.value = ''
  s3SecretDraft.value = ''
  fillS3Drafts()
  if (kind === 'webdav' || kind === 's3') void loadCredential(kind)
  configOpen.value = true
}

function onConfigKindChange(name: string | number) {
  const kind = String(name) as ShareKind
  if (kind === 'dir') dirDraft.value = share.value.dir ?? ''
  if (kind === 'webdav') {
    baseDraft.value = ''
    userDraft.value = ''
    secretDraft.value = ''
    void loadCredential('webdav')
  }
  if (kind === 's3') {
    fillS3Drafts()
    accessKeyDraft.value = ''
    s3SecretDraft.value = ''
    void loadCredential('s3')
  }
}

async function onPickDir() {
  const picked = await window.mainApi?.selectFolder()
  if (picked == null || picked === '') return
  dirDraft.value = picked
}

function onClearDir() {
  dirDraft.value = ''
}

function onS3PresetChange(name: string | number | boolean) {
  const preset = String(name) as S3Preset
  if (preset === 'r2') {
    s3RegionDraft.value = 'auto'
    s3PathStyleDraft.value = true
  } else if (preset === 'aws') {
    s3RegionDraft.value = ''
    s3PathStyleDraft.value = false
  } else if (preset === 'minio') {
    s3RegionDraft.value = 'us-east-1'
    s3PathStyleDraft.value = true
  }
}

async function onSaveConfig() {
  if (configKind.value === 'dir') {
    const dir = dirDraft.value.trim()
    if (dir === '') return
    const saved = await save({ ...share.value, kind: 'dir', dir })
    if (!saved) return
    configOpen.value = false
    reset()
    await onCheck()
    return
  }

  if (configKind.value === 'webdav') {
    if (!credReady.value) {
      setStatus(t('settings.share.webdavFillRequired'), true)
      return
    }
    const value = await call(() => window.mainApi.mockShareSetCredential({
      channel: 'webdav',
      baseUrl: baseDraft.value.trim(),
      username: userDraft.value.trim(),
      secret: secretDraft.value,
    }))
    if (value == null) return
    credential.value = value
    secretDraft.value = ''
    const saved = await save({ ...share.value, kind: 'webdav' })
    if (!saved) return
    configOpen.value = false
    reset()
    setStatus(t('settings.share.credentialSaved'), false)
    await onCheck()
    return
  }

  if (!s3Ready.value) {
    setStatus(t('settings.share.s3FillRequired'), true)
    return
  }
  const prefix = s3PrefixDraft.value.trim().replace(/^\/+|\/+$/g, '')
  const saved = await save({
    ...share.value,
    kind: 's3',
    endpoint: s3EndpointDraft.value.trim(),
    region: s3RegionDraft.value.trim(),
    bucket: s3BucketDraft.value.trim(),
    prefix: prefix === '' ? undefined : prefix,
    forcePathStyle: s3PathStyleDraft.value,
  })
  if (!saved) return
  const value = await call(() => window.mainApi.mockShareSetCredential({
    channel: 's3',
    accessKeyId: accessKeyDraft.value.trim(),
    secretAccessKey: s3SecretDraft.value,
  }))
  if (value == null) return
  credential.value = value
  s3SecretDraft.value = ''
  configOpen.value = false
  reset()
  setStatus(t('settings.share.credentialSaved'), false)
  await onCheck()
}

async function loadCredential(channel: 'webdav' | 's3') {
  const value = await call(() => window.mainApi.mockShareCredentialState(channel))
  if (value == null) return
  credential.value = value
  if (value.channel === 'webdav' && value.baseUrl != null && baseDraft.value.trim() === '') {
    baseDraft.value = value.baseUrl
  }
}

async function onClearCredential() {
  const value = await call(() => window.mainApi.mockShareClearCredential('webdav'))
  if (value == null) return
  credential.value = value
  secretDraft.value = ''
  reset()
  setStatus(t('settings.share.credentialCleared'), false)
}

async function onClearS3Credential() {
  const value = await call(() => window.mainApi.mockShareClearCredential('s3'))
  if (value == null) return
  credential.value = value
  s3SecretDraft.value = ''
  reset()
  setStatus(t('settings.share.credentialCleared'), false)
}

function setStatus(text: string, problem: boolean) {
  status.value = { text, problem }
}

async function call<T>(run: () => Promise<MainCallResult<T>>): Promise<T | null> {
  busy.value = true
  try {
    const result = await run()
    if (result.status === 'ok') return result.data ?? null
    if (result.status === 'canceled') {
      setStatus(t('settings.share.canceled'), false)
      return null
    }
    setStatus(problemText(result), true)
    return null
  } finally {
    busy.value = false
  }
}

function problemText(result: MainCallResult<unknown>): string {
  const code = result.code
  if (code == null || !(MOCK_SHARE_CODES as readonly string[]).includes(code) || !te(`mock.share.${code}`)) {
    return result.detail ?? t('settings.share.failed')
  }
  const text = t(`mock.share.${code}`)
  return result.detail == null || result.detail === '' ? text : `${text}（${result.detail}）`
}

async function onCheck() {
  const willProbe = share.value.kind === 'webdav'
  if (willProbe) probing.value = true
  const value = await call(() => window.mainApi.mockShareCheck())
  if (willProbe) probing.value = false
  if (value == null) return
  capability.value = value.capability ?? null
  setStatus(t('settings.share.checkOk'), false)
}

/** 开始备份的第一段：先估算。估算失败直接收场，不出现确认弹窗，也不启动备份。 */
async function onStartBackup() {
  if (!canUseRemote.value || !locationReady.value) return
  const value = await call(() => window.mainApi.mockShareEstimate())
  if (value == null) return
  estimate.value = value
  confirming.value = true
}

async function onConfirmBackup() {
  confirming.value = false
  await runBackup()
}

async function runBackup() {
  running.value = true
  progress.value = null
  const value = await call(() => window.mainApi.mockShareBackup())
  running.value = false
  progress.value = null
  if (value == null) return
  backup.value = value
  capability.value = value.capability ?? null
  overview.value = null
  checkedKeys.value = []
  estimate.value = null
  const base = t('settings.share.backupDone', { scenes: value.scenes, records: value.records })
  setStatus(value.failed.length > 0
    ? `${base} ${t('settings.share.backupFailedNote', { count: value.failed.length })}`
    : base, value.failed.length > 0)
}

function onCancel() {
  void window.mainApi?.mockShareCancel()
}

/** 打开、换位置或切到恢复态时读清单；没有清单是正常空态，其他失败不能冒充「还没备份过」 */
async function loadLastBackup(preview = false) {
  if (lastBackupSource.value === '' || running.value) return
  const request = ++lastBackupRequest
  lastBackupLoading.value = true
  lastBackupFailed.value = false
  backup.value = null
  if (preview) busy.value = true
  try {
    const result = await window.mainApi.mockShareOverview()
    if (request !== lastBackupRequest) return
    if (result.status === 'ok') {
      const value = result.data ?? null
      lastBackup.value = value
      lastBackupKnown.value = true
      if (preview) {
        overview.value = value
        checkedKeys.value = []
        setStatus(t('settings.share.checkOk'), false)
      }
      return
    }
    if (result.status === 'canceled') {
      if (preview) setStatus(t('settings.share.canceled'), false)
      return
    }
    lastBackup.value = null
    lastBackupKnown.value = false
    if (preview) {
      overview.value = null
      checkedKeys.value = []
    }
    if (result.code === 'remoteNotFound') {
      lastBackupKnown.value = true
      if (preview) setStatus(t('settings.share.checkOk'), false)
      return
    }
    lastBackupFailed.value = true
    setStatus(problemText(result), true)
  } finally {
    if (request === lastBackupRequest) lastBackupLoading.value = false
    if (preview) busy.value = false
  }
}

function onReloadOverview() {
  void loadLastBackup(true)
}

function onSelectAll() {
  checkedKeys.value = filteredScenes.value.map(scene => scene.key)
}

function onClearSelection() {
  checkedKeys.value = []
}

function unwrap<T>(run: Promise<MainCallResult<T> | undefined>): Promise<T> {
  return run.then((result) => {
    if (result == null) throw new Error(t('settings.share.failed'))
    if (result.status === 'ok' && result.data != null) return result.data
    const error: any = new Error(problemText(result))
    error.errorCode = result.code
    error.detail = result.detail
    throw error
  })
}

/** 恢复所选：把远端场景包成一个导入源交给宿主，由宿主在同一弹窗里走预览与写库 */
function onRestore() {
  const keys = selectedKeys.value
  if (keys.length === 0) return
  emit('source', {
    label: t('settings.share.remoteScenes', { count: keys.length }),
    preview: (options: MockPackImportOptions): Promise<MockPackPreviewResult> =>
      unwrap(window.mainApi?.mockSharePreview(keys, options)),
    import: (options: MockPackImportOptions): Promise<MockPackImportResult> =>
      unwrap(window.mainApi?.mockShareImport(keys, options)),
  })
}
</script>

<style scoped>
/* 开关钉在标题行右缘。标题行的横向沟道由宿主弹窗给（标题与正文同列），这一行不再补第二次。 */
.share-head {
  align-items: center;
  display: flex;
  gap: var(--app-sp-sm);
  justify-content: space-between;
}

.share-head :deep(.van-switch) {
  flex: none;
}

/* 固定高度 + 单一滚动区，与 MockImportDialog 的 `.import-body` 同一档（24 × md 与 55vh 取小）。
   嵌在宿主里且宿主已定高时（fill）改为撑满宿主，不再自带一份高度。 */
.share-shell {
  --van-cell-horizontal-padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: min(calc(var(--van-font-size-md) * 24), 55vh);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

/* 备份档没有需要定高滚动的列表：外壳按内容收高，宿主弹窗才不会在位置区块之后空出一整块。
   恢复档的场景表仍按 24/55 定高、内部滚动；fill 那档由宿主定高，不受这条影响。 */
.share-panel--backup:not(.is-fill) .share-shell {
  height: auto;
}

.share-panel.is-fill {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.share-panel.is-fill .share-shell,
.share-panel.is-fill .share-config-shell {
  flex: 1;
  height: auto;
  min-height: 0;
  /* 宿主（.dialog-body）已经给过同一条 --app-dialog-gutter，这里再留一份就是 48px 双沟道；
     fill 的语义就是「外壳由宿主出」，高度与沟道都跟着宿主走 */
  padding: 0;
}

.share-scope {
  flex: 1 1 0;
  min-width: 0;
  margin-left: var(--app-sp-md);
  font-weight: normal;
}

.share-scope,
.share-missing,
.share-head-label,
.share-scene-meta,
.share-cred-note,
.share-config-note,
.share-foot-note,
.share-unavailable,
.share-readout-note {
  color: var(--van-text-color-2);
}

.share-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.share-tabs {
  flex: none;
}

.share-tabs :deep(.van-tabs__content) {
  display: none;
}

.share-config {
  position: relative;
  padding-top: var(--app-sp-xs);
}

.share-dir-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--app-sp-sm);
}

.share-config:after,
.share-scene:not(:last-child):after {
  position: absolute;
  box-sizing: border-box;
  content: ' ';
  pointer-events: none;
  right: var(--van-cell-horizontal-padding);
  bottom: 0;
  left: var(--van-cell-horizontal-padding);
  border-bottom: 1px solid var(--van-cell-border-color);
  transform: scaleY(0.5);
}

.share-config :deep(.van-cell__value) {
  min-width: 0;
}

.share-value {
  flex: 1;
  min-width: 0;
  color: var(--van-text-color);
}

.share-readout {
  --van-cell-text-color: var(--van-text-color-2);
  --van-cell-value-color: var(--van-text-color);
}

.share-readout :deep(.van-cell__title) {
  flex: none;
  width: var(--van-field-label-width);
  margin-right: var(--van-padding-sm);
  text-align: right;
}

.share-status {
  display: block;
}

.share-readout :deep(.van-cell__value) {
  text-align: left;
  min-width: 0;
}

.share-cred {
  display: flex;
  align-items: center;
  gap: var(--app-sp-lg);
  padding-top: var(--app-sp-sm);
}

.share-cred .van-button {
  flex: none;
}

.share-cred .van-button:first-of-type {
  margin-left: auto;
}

.share-cred .share-cred-note {
  min-width: 0;
}

.share-config-note {
  padding-top: var(--app-sp-tight);
}

.share-config>.share-config-note:last-child,
.share-config>.share-cred:last-child {
  padding-bottom: var(--van-cell-vertical-padding);
}

.is-problem {
  color: var(--van-warning-color);
}

.share-scenes {
  display: grid;
  grid-template-columns: var(--van-field-label-width) minmax(0, 1fr);
  column-gap: var(--van-padding-sm);
  font-size: var(--van-font-size-md);
  padding: var(--app-sp-xs) 0 var(--app-sp-sm);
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
  text-align: right;
}

.share-scenes-head .hint {
  min-width: 0;
}

.share-head-label {
  display: block;
  text-align: right;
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

.share-actions {
  flex: none;
  margin-top: auto;
  padding-top: var(--app-sp-sm);
}

.share-foot-note {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-foot-buttons {
  min-width: 0;
}

.share-foot-buttons .van-button {
  flex: none;
  white-space: nowrap;
}

.share-location {
  padding: var(--app-sp-xs) 0 var(--app-sp-sm);
  border-bottom: 1px solid var(--van-cell-border-color);
}

.share-location-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--app-sp-sm);
}

.share-location-name {
  flex: none;
  font-size: var(--van-font-size-md);
}

.share-location-summary {
  min-height: var(--van-cell-line-height);
  padding-top: var(--app-sp-tight);
}

.share-location-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-sp-sm);
  padding-top: var(--app-sp-sm);
}

.share-details {
  display: grid;
  gap: var(--app-sp-tight);
  padding-top: var(--app-sp-sm);
}

.share-detail-row {
  display: flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

.share-detail-value {
  flex: 1;
  min-width: 0;
  text-align: right;
}

.share-detail-note {
  line-height: var(--van-cell-label-line-height);
}

.share-confirm-head {
  text-align: center;
}

.share-config-shell {
  --van-cell-horizontal-padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: min(calc(var(--van-font-size-md) * 24), 55vh);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

.share-config-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.share-config-actions {
  display: flex;
  flex: none;
  justify-content: flex-end;
  gap: var(--app-sp-sm);
  padding-top: var(--app-sp-sm);
}

.share-confirm {
  display: grid;
  gap: var(--app-sp-sm);
  padding: var(--app-sp-sm) var(--app-dialog-gutter);
}

.share-confirm-location {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.share-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--app-sp-sm);
  padding: 0 var(--app-dialog-gutter) var(--app-sp-sm);
}

.share-restore-empty {
  padding: var(--app-sp-lg) 0;
  text-align: center;
}

.share-scenes-body {
  grid-column: 2;
  min-width: 0;
}

.share-scene-search {
  padding-left: 0;
  padding-right: 0;
}

.share-scene-tools {
  display: flex;
  gap: var(--app-sp-sm);
  padding: var(--app-sp-xs) 0;
}

.share-preset {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-sp-sm);
}
</style>
