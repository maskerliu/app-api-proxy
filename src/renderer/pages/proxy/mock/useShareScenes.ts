import type { MainCallResult } from '@shared/ipc.api'
import type { MockShareRemoteOverview, MockShareSceneSummary } from '@shared/mock.share'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatBytes } from '../../../common/format'

interface SceneDeps {
  show: () => boolean
  mode: () => 'backup' | 'restore'
  running: Ref<boolean>
  lastBackupSource: ComputedRef<string>
  /** 读清单前把上一次备份结果清掉 */
  clearBackup: () => void
  busy: Ref<boolean>
  linked: Ref<boolean>
  setStatus: (text: string, problem: boolean) => void
  problemText: (result: MainCallResult<unknown>) => string
}

/**
 * 远端场景清单：搜索过滤、勾选集合、行元信息文案，以及打开恢复态/换位置时那次清单读取。
 * 行模型带上 `meta`，勾选与搜索引起的重渲染不再逐行调用 `t()` 与 `formatBytes`。
 */
export function useShareScenes(deps: SceneDeps) {
  const { t } = useI18n()

  const sceneQuery = ref('')
  const overview = ref<MockShareRemoteOverview | null>(null)
  const lastBackup = ref<MockShareRemoteOverview | null>(null)
  const lastBackupLoading = ref(false)
  const lastBackupFailed = ref(false)
  const lastBackupKnown = ref(false)
  const checkedKeys = ref<string[]>([])
  let lastBackupRequest = 0

  const overviewError = ref('')

  // 读取状态合并进标题行摘要：读取中、读取失败（带主进程给出的具体原因）、还没有备份、正常计数
  const overviewSummary = computed(() => {
    if (lastBackupLoading.value) return t('settings.share.loadingOverview')
    if (lastBackupFailed.value) return overviewError.value || t('settings.share.backupReadFailed')
    const value = overview.value
    if (value == null) {
      return lastBackupKnown.value ? t('settings.share.checkEmpty') : t('settings.share.notRead')
    }
    return value.scenes.length === 0
      ? t('settings.share.checkEmpty')
      : t('settings.share.sceneCount', { count: value.scenes.length, records: value.records, bytes: formatBytes(value.bytes) })
  })

  const filteredScenes = computed(() => {
    const query = sceneQuery.value.trim().toLowerCase()
    const list = overview.value?.scenes ?? []
    const matched = query === ''
      ? list
      : list.filter(scene => scene.name.toLowerCase().includes(query) || scene.key.toLowerCase().includes(query))
    // 行文案只取决于场景本身：并入行模型后，勾选、搜索输入引起的重渲染不再逐行调用 t() 与 formatBytes
    return matched.map(scene => ({ ...scene, meta: sceneMetaText(scene) }))
  })

  // 勾选判断走集合：全选与已选清单原先在循环里用 includes，勾得越多越慢
  const checkedSet = computed(() => new Set(checkedKeys.value))

  // 全选开关的当前档：当前清单非空且每一项都已在勾选里
  const allSelected = computed(() =>
    filteredScenes.value.length > 0 && filteredScenes.value.every(scene => checkedSet.value.has(scene.key)))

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

  const selectedKeys = computed(() =>
    (overview.value?.scenes ?? []).filter(scene => checkedSet.value.has(scene.key)).map(scene => scene.key))

  function sceneMetaText(scene: MockShareSceneSummary): string {
    return t('settings.share.sceneMeta', {
      records: scene.records,
      bytes: formatBytes(scene.bytes),
      shards: scene.shards,
    })
  }

  function onToggleSelectAll() {
    // 已全选就清空，否则把当前（可能被搜索过滤后的）清单全勾上
    checkedKeys.value = allSelected.value ? [] : filteredScenes.value.map(scene => scene.key)
  }

  /** 打开、换位置或切到恢复态时读清单；没有清单是正常空态，其他失败不能冒充「还没备份过」 */
  async function loadLastBackup(preview = false) {
    if (deps.lastBackupSource.value === '' || deps.running.value) return
    const request = ++lastBackupRequest
    lastBackupLoading.value = true
    lastBackupFailed.value = false
    overviewError.value = ''
    deps.clearBackup()
    if (preview) {
      deps.linked.value = false
      deps.busy.value = true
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
          deps.linked.value = true
        }
        return
      }
      if (result.status === 'canceled') {
        if (preview) deps.setStatus(t('settings.share.canceled'), false)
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
        if (preview) deps.linked.value = true
        return
      }
      lastBackupFailed.value = true
      overviewError.value = deps.problemText(result)
      deps.setStatus(overviewError.value, true)
    } finally {
      if (request === lastBackupRequest) lastBackupLoading.value = false
      if (preview) deps.busy.value = false
    }
  }

  function onReloadOverview() {
    void loadLastBackup(true)
  }

  function resetRemote() {
    overview.value = null
    checkedKeys.value = []
  }

  function reset() {
    resetRemote()
    sceneQuery.value = ''
  }

  // 打开恢复态、或位置变化时自动读一次清单；备份态只更新「上次备份」读数。
  watch([deps.show, deps.lastBackupSource, deps.mode], ([visible, source, currentMode]) => {
    if (!visible || source === '') {
      lastBackupRequest += 1
      lastBackup.value = null
      lastBackupLoading.value = false
      lastBackupFailed.value = false
      lastBackupKnown.value = false
      overviewError.value = ''
      overview.value = null
      checkedKeys.value = []
      return
    }
    void loadLastBackup(currentMode === 'restore')
  }, { immediate: true })

  return {
    overview,
    sceneQuery,
    checkedKeys,
    filteredScenes,
    allSelected,
    selectedKeys,
    overviewSummary,
    lastBackupText,
    onToggleSelectAll,
    onReloadOverview,
    resetRemote,
    reset,
  }
}

export function timeText(at?: number): string {
  if (at == null || !Number.isFinite(at)) return ''
  const date = new Date(at)
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`
}
