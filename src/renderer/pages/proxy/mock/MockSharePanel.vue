<template>
  <div class="share-panel" :class="[`share-panel--${mode}`, { 'is-fill': fill }]">
    <div class="share-shell">
      <div class="share-scroll">
        <section class="share-location">
          <!-- 位置不再收在「选择位置」的展开入口后面：三通道单选与当前档的配置常驻铺开，
               改动经「保存并测试」落配置 -->
          <div class="share-location-config">
            <van-cell class="share-config-kind" :border="false">
              <template #title>
                <span class="hint-label">{{ $t('settings.share.channelLabel') }}<van-icon name="info-o"
                  class="hint-icon" v-tip="$t('settings.share.scopeNote')" /></span>
              </template>
              <template #right-icon>
                <van-radio-group v-model="configKind" direction="horizontal" class="form-radios" @change="onConfigKindChange">
                  <van-radio name="dir">{{ $t('settings.share.channelDir') }}</van-radio>
                  <van-radio name="webdav">{{ $t('settings.share.channelWebdav') }}</van-radio>
                  <van-radio name="s3">{{ $t('settings.share.channelS3') }}</van-radio>
                </van-radio-group>
              </template>
            </van-cell>
            <div v-if="configKind === 'dir'" class="share-config">
              <van-field class="share-dir-field hint-label-field" :model-value="dirDraft" :border="false" readonly input-align="right" :placeholder="$t('settings.share.noDir')">
                <template #label>
                  <span class="hint-label">{{ $t('settings.share.dirLabel') }}<van-icon name="info-o"
                    class="hint-icon" v-tip="$t('settings.share.dirNote')" /></span>
                </template>
                <template #button>
                  <div class="share-dir-actions">
                    <van-button size="small" plain @click="onPickDir">{{ $t('settings.share.pickDir') }}</van-button>
                    <van-button v-if="dirDraft !== ''" size="small" plain @click="onClearDir">{{ $t('settings.share.clearDir') }}</van-button>
                  </div>
                </template>
              </van-field>
            </div>

            <div v-else-if="configKind === 'webdav'" class="share-config">
              <van-field v-model="baseDraft" input-align="right" :label="$t('settings.share.webdavUrlLabel')" :placeholder="$t('settings.share.webdavUrlPlaceholder')" />
              <van-field v-model="userDraft" input-align="right" :label="$t('settings.share.webdavUserLabel')" :placeholder="userPlaceholder" />
              <van-field v-model="secretDraft" class="hint-label-field" type="password" :border="false" input-align="right" :placeholder="$t('settings.share.webdavSecretSaved')">
                <template #label>
                  <span class="hint-label">{{ $t('settings.share.webdavSecretLabel') }}<van-icon name="info-o"
                    class="hint-icon" v-tip="$t('settings.share.webdavAppPassword') + '\n' + credNote" /></span>
                </template>
              </van-field>
            </div>

            <div v-else class="share-config">
              <van-cell class="share-control-cell" :title="$t('settings.share.s3PresetLabel')">
                <template #right-icon>
                  <van-radio-group v-model="s3Preset" direction="horizontal" class="share-preset" @change="onS3PresetChange">
                    <van-radio name="r2">R2</van-radio>
                    <van-radio name="aws">AWS</van-radio>
                    <van-radio name="minio">MinIO</van-radio>
                    <van-radio name="custom" disabled>{{ $t('settings.share.s3PresetCustom') }}</van-radio>
                  </van-radio-group>
                </template>
              </van-cell>
              <van-field v-model="s3EndpointDraft" input-align="right" :label="$t('settings.share.s3EndpointLabel')" :placeholder="$t('settings.share.s3EndpointPlaceholder')" />
              <van-field v-model="s3RegionDraft" input-align="right" :label="$t('settings.share.s3RegionLabel')" :placeholder="$t('settings.share.s3RegionPlaceholder')" />
              <van-field v-model="s3BucketDraft" input-align="right" :label="$t('settings.share.s3BucketLabel')" :placeholder="$t('settings.share.s3BucketPlaceholder')" />
              <van-field v-model="s3PrefixDraft" input-align="right" :label="$t('settings.share.s3PrefixLabel')" :placeholder="$t('settings.share.s3PrefixPlaceholder')" />
              <van-cell class="share-control-cell" :title="$t('settings.share.s3PathStyleLabel')">
                <template #right-icon>
                  <van-switch v-model="s3PathStyleDraft" size="20" />
                </template>
              </van-cell>
              <van-field v-model="accessKeyDraft" input-align="right" :label="$t('settings.share.s3AccessKeyLabel')" :placeholder="accessKeyPlaceholder" />
              <van-field v-model="s3SecretDraft" class="hint-label-field" type="password" :border="false" input-align="right" :placeholder="$t('settings.share.s3SecretPlaceholder')">
                <template #label>
                  <span class="hint-label">{{ $t('settings.share.s3SecretLabel') }}<van-icon name="info-o"
                    class="hint-icon" v-tip="$t('settings.share.s3CredNote')" /></span>
                </template>
              </van-field>
            </div>

            <div class="share-config-actions">
              <van-button v-if="storedCredential" size="small" plain :disabled="busy" @click="onClearStoredCredential">
                {{ configKind === 's3' ? $t('settings.share.s3Clear') : $t('settings.share.webdavClear') }}
              </van-button>
              <van-button size="small" plain type="primary" :disabled="busy || !configReady" @click="onSaveConfig">
                {{ $t('settings.share.saveAndTest') }}
              </van-button>
            </div>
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
              <!-- 全选与清空合成一枚裸图标开关：字形与下方场景复选框同尺寸，左缘与复选框同一条竖线 -->
              <van-icon v-if="overview != null" class="iconfont icon-select-all icon-action share-select-all"
                :class="{ 'is-all': allSelected }"
                v-tip="allSelected ? $t('settings.share.clearSelection') : $t('settings.share.selectAll')"
                @click="onToggleSelectAll" />
              <span class="hint share-scenes-summary truncate" :title="overviewSummary">{{ overviewSummary }}</span>
              <!-- 搜索与工具动作并进标题行：下面只留场景清单，工具不再单独占两行 -->
              <div v-if="overview != null" class="share-scene-tools">
                <van-field v-model="sceneQuery" class="share-scene-search" :border="false"
                  :placeholder="$t('settings.share.searchPlaceholder')" clearable />
                <van-button size="mini" plain :disabled="busy" @click="onReloadOverview">{{ $t('settings.share.rereadAction') }}</van-button>
              </div>
            </div>
            <div class="share-scenes-body">
              <template v-if="overview != null">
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
        <!-- 连通结果并进说明行最左：这句说的是这个位置刚刚答了，不单独占一行 -->
        <span v-if="linked" class="share-linked">
          <van-icon name="passed" />
          <span>{{ $t('settings.share.checkOk') }}</span>
        </span>
        <span class="hint share-foot-note" v-tip="footNote">{{ footNote }}</span>
        <van-row class="share-foot-buttons actions-bar" align="center" justify="end">
          <template v-if="mode === 'backup'">
            <van-button v-if="running" size="small" plain type="warning" @click="onCancel">
              {{ $t('settings.share.cancelAction') }}
            </van-button>
            <van-button v-else size="small" plain type="primary" :disabled="busy || !canUseRemote || !locationReady" @click="onStartBackup">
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
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult,
  MockShareConfig, MockShareRemoteOverview, MockShareSceneSummary,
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
  /** 所在弹窗是否打开：关掉要收回读数与草稿，下次打开从最新配置重新铺 */
  show?: boolean
  /** 备份面板还是恢复面板；备份与恢复共用位置配置与场景表 */
  mode?: ShareMode
  /** 嵌在宿主里时收回自己那条沟道（由宿主 .dialog-body 给），高度仍由外壳自己那档恒定 */
  fill?: boolean
}>(), { show: true, mode: 'backup', fill: false })

const emit = defineEmits<{ close: []; source: [MockImportSource] }>()

// 备份任务住在这一份组件里，`running` 向外镜像：场景页标题行那枚浮标读它，关掉弹窗也还能找回进度
const running = defineModel<boolean>('running', { default: false })

const { t, te } = useI18n()
const commonStore = CommonStore()

const configKind = ref<ShareKind>('dir')
const confirming = ref(false)
const sceneQuery = ref('')

const busy = ref(false)
/** 「已连通」是弹框内的状态行，不走全局 notify（见 .share-linked） */
const linked = ref(false)
const progress = ref<MockShareBackupProgress>(null)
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

const share = computed<MockShareConfig>(() => commonStore.serverConfig.mockShare
  ?? { channel: 'off', enabled: false, kind: 'off' })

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

/** 位置素材是否齐备：目录要路径，WebDAV 要已保存凭据，S3 要坐标 + 凭据 */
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

/** 当前通道已存凭据时，「保存并测试」左侧并出「清除」；本机目录没有凭据可清 */
const storedCredential = computed(() => configKind.value === 'webdav'
  ? webdavStored.value
  : configKind.value === 's3' && s3Stored.value)

function onClearStoredCredential() {
  if (configKind.value === 's3') void onClearS3Credential()
  else void onClearCredential()
}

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
  if (kind === 's3') return s3Stored.value ? t('settings.share.locationEmpty') : t('settings.share.statusNoCredentialS3')
  if (kind === 'webdav') return webdavStored.value ? t('settings.share.locationEmpty') : t('settings.share.statusNoCredential')
  return t('settings.share.locationEmpty')
})

const configReady = computed(() => {
  if (configKind.value === 'dir') return dirDraft.value.trim() !== ''
  if (configKind.value === 'webdav') return credReady.value
  return s3Ready.value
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

// 全选开关的当前档：当前清单非空且每一项都已在勾选里
const allSelected = computed(() =>
  filteredScenes.value.length > 0 && filteredScenes.value.every(scene => checkedKeys.value.includes(scene.key)))

const overviewEmptyText = computed(() => {
  if (lastBackupLoading.value) return t('settings.share.loadingOverview')
  if (lastBackupFailed.value) return t('settings.share.backupReadFailed')
  return t('settings.share.checkEmpty')
})

const restoreEmptyText = computed(() => locationMissingText.value)

const footNote = computed(() => props.mode === 'restore'
  ? t('settings.share.restoreNote')
  : t('settings.share.backupFootNote'))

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

// 位置换了一档就把凭据读数换成那一档的。
watch(() => share.value.kind, (kind) => {
  if (kind === 'webdav' || kind === 's3') {
    if (credential.value?.channel !== kind) void loadCredential(kind)
  }
})

// 打开恢复态、或位置变化时自动读一次清单；备份态只更新「上次备份」读数。
let lastBackupRequest = 0
watch([() => props.show, lastBackupSource, () => props.mode], ([visible, source, currentMode]) => {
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

// 配置常驻铺开：弹窗一打开就把已保存的位置填进草稿
watch(() => props.show, (visible) => {
  if (visible) syncDrafts()
}, { immediate: true })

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
  estimate.value = null
  backup.value = null
  overview.value = null
  checkedKeys.value = []
  sceneQuery.value = ''
  progress.value = null
  running.value = false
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
    // 备份开关撤掉后位置即生效，但 `enabled` 仍是旧版本认的镜像字段，落盘时按开着写
    const config = await window.mainApi?.updateBizConfig(JSON.stringify({
      ...commonStore.serverConfig, mockShare: { ...next, enabled: next.kind !== 'off' },
    }))
    if (config) commonStore.updateServerConfig(config)
    return true
  } catch (err: any) {
    showNotify({ type: 'warning', message: t('settings.sys.saveConfigFailed', { reason: err?.message ?? err }) })
    return false
  }
}

function syncDrafts() {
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

// 状态行撤掉后，操作反馈改走即时 notify：成功/失败都在原地弹一条
function setStatus(text: string, problem: boolean) {
  showNotify({ type: problem ? 'warning' : 'success', message: text, duration: 2000 })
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
  linked.value = false
  const value = await call(() => window.mainApi.mockShareCheck())
  if (value == null) return
  linked.value = true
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
  if (preview) {
    linked.value = false
    busy.value = true
  }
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
        linked.value = true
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
      if (preview) linked.value = true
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

function onToggleSelectAll() {
  // 已全选就清空，否则把当前（可能被搜索过滤后的）清单全勾上
  checkedKeys.value = allSelected.value ? [] : filteredScenes.value.map(scene => scene.key)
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
/* 说明类提示收进标签旁的小图标：悬停出 tooltip，正文不再各占一行 */
.hint-label {
  align-items: center;
  display: inline-flex;
  gap: 2px;
  white-space: nowrap;
}

.hint-icon {
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-sm);
}

/* #label 槽替换掉了 Field 自带的 .van-field__label 外壳，把标签列宽、右间距与标签灰补回来，
   免得标题吃掉值列、与上下没带图标的行错开 */
.hint-label-field :deep(.van-cell__title) {
  color: var(--van-text-color-2);
  flex: none;
  margin-right: var(--van-field-label-margin-right);
  text-align: left;
  width: var(--van-field-label-width);
}

/* 恒定高度：通道三档（本机/WebDAV/S3）切换与场景表长短都不再跳弹窗高度，超出由 .share-scroll
   内部滚动（Vant 弹窗自己内容区不滚，不设上限会把弹窗顶出屏幕）。
   导出弹窗的本机文件表单读同一档（见 MockExportDialog），切目标同样不跳。 */
.share-shell {
  --van-cell-horizontal-padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: min(calc(var(--van-font-size-md) * 34), 64vh);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

.share-panel.is-fill {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

/* 宿主（.dialog-body）已经给过同一条 --app-dialog-gutter，这里再留一份就是 48px 双沟道；
   高度不跟着宿主收——恒定高度的口径住在 .share-shell 自己身上 */
/* 嵌进宿主定高弹窗（导入弹窗的备份位置档）时，壳不再自带高度，改为吃满宿主给的那一格 */
.share-panel.is-fill .share-shell {
  flex: 1;
  height: auto;
  min-height: 0;
  padding: 0;
}

.share-head-label,
.share-scene-meta,
.share-foot-note,
.share-unavailable,
.share-readout-note {
  color: var(--van-text-color-2);
}

.share-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* 滚动条与右对齐的值/开关之间留一档：不给的话值列紧贴滚动条槽 */
  padding-right: var(--app-sp-lg);
}

/* 与导出弹窗的「导出到」「导出范围」同形：标题靠左、控件压行尾。
   标题占满剩余宽度（cell 默认 flex:1），控件不再紧贴在标签后面。 */
.share-config-kind :deep(.van-cell__title),
.share-control-cell :deep(.van-cell__title) {
  color: var(--van-text-color-2);
}

/* 长标签（如「使用 path-style 地址」）单行排，不折成竖排 */
.share-control-cell :deep(.van-cell__title) {
  white-space: nowrap;
}

.share-config {
  --van-cell-horizontal-padding: 0;
  --van-cell-value-color: var(--van-text-color);
  position: relative;
  padding-top: var(--app-sp-xs);
}

.share-dir-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--app-sp-sm);
}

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

.share-readout {
  --van-cell-text-color: var(--van-text-color-2);
  --van-cell-value-color: var(--van-text-color);
}

/* 读数行与上面几行同一条标签竖线，但标题靠左：标签宽度仍留给值列，值不从行首起排。 */
.share-readout :deep(.van-cell__title) {
  flex: none;
  width: var(--van-field-label-width);
  margin-right: var(--van-padding-sm);
  text-align: left;
}

.share-readout :deep(.van-cell__value) {
  text-align: left;
  min-width: 0;
}

/* 远端场景整块收进一枚圆角虚线框：配置区不再用一条通栏横线收尾，区块边界由这枚框划出 */
.share-scenes {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: var(--van-field-label-width) minmax(0, 1fr);
  column-gap: var(--van-padding-sm);
  font-size: var(--van-font-size-md);
  padding: var(--app-sp-xs) var(--van-padding-sm) var(--app-sp-sm);
  border: 1px dashed var(--van-border-color);
  border-radius: var(--van-radius-md);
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

.share-actions {
  flex: none;
  margin-top: auto;
  padding-top: var(--app-sp-sm);
  /* 底部按钮与滚动区里的右对齐内容落在同一条竖线（滚动区那档见 .share-scroll） */
  padding-right: var(--app-sp-lg);
}

/* 连通结果并进底部说明行最左，不单独占一行；不塞进 notify */
.share-linked {
  align-items: center;
  color: var(--van-success-color);
  display: flex;
  flex: none;
  font-size: var(--van-font-size-sm);
  gap: var(--app-sp-tight);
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
}

.share-confirm-head {
  text-align: center;
}

/* 配置区就地展开在位置卡片下方：不再是整屏外壳，也不自带定高滚动。
   备份档随内容收高，恢复档（fill）与场景表共用 .share-scroll 那一档滚动。 */
.share-location-config {
  display: flex;
  flex-direction: column;
  padding-top: var(--app-sp-sm);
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

.share-preset {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-sp-sm);
}
</style>
