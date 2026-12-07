import type { MainCallResult } from '@shared/ipc.api'
import type { MockShareConfig } from '@shared/mock.share'
import type { MockShareCredentialState } from '@shared/mock.share.credential'
import { showNotify } from 'vant'
import type { Ref } from 'vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CommonStore } from '../../../store'

type ShareKind = 'dir' | 'webdav' | 's3'
type S3Preset = 'r2' | 'aws' | 'minio' | 'custom'

interface DestinationDeps {
  busy: Ref<boolean>
  linked: Ref<boolean>
  setStatus: (text: string, problem: boolean) => void
  call: <T>(run: () => Promise<MainCallResult<T>>) => Promise<T | null>
  show: () => boolean
  /** 配置落盘或凭据清除后，把任务与场景读数一起收回 */
  reset: () => void
  /** 测试通过后补读一次清单：位置没变时不会触发 source watcher */
  reloadScenes: () => void
}

/**
 * 备份位置：三通道表单（本机目录 / WebDAV / S3）的草稿、已存凭据读数与「保存并测试」。
 * 改动先落在草稿里，点「保存并测试」才落配置；凭据读数始终跟当前这一档配对。
 */
export function useShareDestinations(deps: DestinationDeps) {
  const { t } = useI18n()
  const { busy, linked, setStatus, call, show, reset, reloadScenes } = deps
  const commonStore = CommonStore()

  const configKind = ref<ShareKind>('dir')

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
  const credential = ref<MockShareCredentialState | null>(null)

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

  /**
   * 已存 WebDAV 凭据且三格都没动过：账号不回读，此刻没有可重存的内容，
   * 「保存并测试」退化成只测连通，按钮也不再要求重填账号。
   */
  const webdavUnchanged = computed(() => {
    const state = credential.value
    return state?.channel === 'webdav' && state.hasCredential
      && baseDraft.value.trim() === (state.baseUrl ?? '').trim()
      && userDraft.value.trim() === ''
      && secretDraft.value === ''
  })

  /** 三格一次提交，所以三格齐了才让按；已存凭据且未改动时直接放行 */
  const credReady = computed(() => webdavUnchanged.value
    || (baseDraft.value.trim() !== '' && userDraft.value.trim() !== ''
      && (webdavStored.value || secretDraft.value !== '')))

  const credNote = computed(() => webdavStored.value
    ? t('settings.share.webdavCredKeptNote')
    : t('settings.share.webdavCredAskNote'))

  /**
   * S3 一次提交坐标与两把密钥：坐标三格总是必填；两把密钥只在「还没存过」时必填。
   * 已存过时留空表示保持原值，这样只改服务地址/存储桶不需要重打 Access Key。
   */
  const s3Ready = computed(() => s3EndpointDraft.value.trim() !== '' && s3RegionDraft.value.trim() !== ''
    && s3BucketDraft.value.trim() !== ''
    && (s3Stored.value || (accessKeyDraft.value.trim() !== '' && s3SecretDraft.value !== '')))

  /** 当前通道已存凭据时，「保存并测试」左侧并出「清除」；本机目录没有凭据可清 */
  const storedCredential = computed(() => configKind.value === 'webdav'
    ? webdavStored.value
    : configKind.value === 's3' && s3Stored.value)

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

  const restoreEmptyText = computed(() => locationMissingText.value)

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

  function onClearStoredCredential() {
    if (configKind.value === 's3') void onClearS3Credential()
    else void onClearCredential()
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

  async function onConfigKindChange(name: string | number) {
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
    // 位置类型本身就是「读哪一档」的依据：只切页签不落盘时，主进程仍按旧 kind 读清单，
    // 会把上一档（例如本机目录）的场景当成当前档的远端场景。这里只提交 kind，
    // 坐标与凭据仍走各自的「保存并测试」，切页签不会把未保存的草稿写进配置。
    if (share.value.kind === kind) return
    if (await save({ ...share.value, kind })) reset()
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

  /** 「保存并测试」的最后一步：位置没变时 watcher 不会触发，这里补读一次清单 */
  async function finishTest(sourceBefore: string) {
    await onCheck()
    if (lastBackupSource.value === sourceBefore) reloadScenes()
  }

  async function onSaveConfig() {
    // 三档同一个提交节奏：先校验、再落配置与凭据、最后提示并测试。
    // 按钮在未就绪时本就是灰的，这里兜住回车或程序化触发，提示文案按当前档给。
    if (!configReady.value) {
      if (configKind.value === 'webdav') setStatus(t('settings.share.webdavFillRequired'), true)
      if (configKind.value === 's3') setStatus(t('settings.share.s3FillRequired'), true)
      return
    }
    const sourceBefore = lastBackupSource.value

    if (configKind.value === 'dir') {
      busy.value = true
      let saved = false
      try {
        saved = await save({ ...share.value, kind: 'dir', dir: dirDraft.value.trim() })
      } finally {
        busy.value = false
      }
      if (!saved) return
      reset()
      setStatus(t('settings.share.locationSaved'), false)
      await finishTest(sourceBefore)
      return
    }

    if (configKind.value === 'webdav') {
      // 已存凭据且三格没改：账号本就不回读，没有东西可保存，直接测连通
      if (webdavUnchanged.value) {
        await finishTest(sourceBefore)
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
      await finishTest(sourceBefore)
      return
    }

    // S3 与 WebDAV 同序：先凭据后坐标，避免坐标已落盘而凭据失败时留下一个残缺的当前位置
    const value = await call(() => window.mainApi.mockShareSetCredential({
      channel: 's3',
      accessKeyId: accessKeyDraft.value.trim(),
      secretAccessKey: s3SecretDraft.value,
    }))
    if (value == null) return
    credential.value = value
    s3SecretDraft.value = ''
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
    reset()
    setStatus(t('settings.share.credentialSaved'), false)
    await finishTest(sourceBefore)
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

  async function onCheck() {
    linked.value = false
    const value = await call(() => window.mainApi.mockShareCheck())
    if (value == null) return
    linked.value = true
  }

  // 位置换了一档就把凭据读数换成那一档的。
  watch(() => share.value.kind, (kind) => {
    if (kind === 'webdav' || kind === 's3') {
      if (credential.value?.channel !== kind) void loadCredential(kind)
    }
  })

  // 配置常驻铺开：弹窗一打开就把已保存的位置填进草稿
  watch(show, (visible) => {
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

  return {
    configKind,
    dirDraft,
    baseDraft,
    userDraft,
    userPlaceholder,
    secretDraft,
    credNote,
    s3Preset,
    s3EndpointDraft,
    s3RegionDraft,
    s3BucketDraft,
    s3PrefixDraft,
    s3PathStyleDraft,
    accessKeyDraft,
    accessKeyPlaceholder,
    s3SecretDraft,
    storedCredential,
    configReady,
    hasManifest,
    canUseRemote,
    locationReady,
    locationTitle,
    locationSummary,
    restoreEmptyText,
    lastBackupSource,
    onConfigKindChange,
    onPickDir,
    onClearDir,
    onS3PresetChange,
    onClearStoredCredential,
    onSaveConfig,
  }
}
