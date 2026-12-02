import type { MainCallResult } from '@shared/ipc.api'
import type { MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult } from '@shared/mock.share'
import type { ComputedRef, Ref } from 'vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatBytes } from '../../../common/format'
import { timeText } from './useShareScenes'

interface TaskDeps {
  running: Ref<boolean>
  canUseRemote: ComputedRef<boolean>
  locationReady: ComputedRef<boolean>
  call: <T>(run: () => Promise<MainCallResult<T>>) => Promise<T | null>
  setStatus: (text: string, problem: boolean) => void
  /** 备份成功后清空远端清单与勾选 */
  onBackupFinished: () => void
}

/**
 * 备份任务的估算与执行：先估算再确认，进度由主进程推送；取消只发指令，结果仍从 `call` 回来。
 */
export function useShareTask(deps: TaskDeps) {
  const { t } = useI18n()

  const progress = ref<MockShareBackupProgress | null>(null)
  const estimate = ref<MockShareBackupEstimate | null>(null)
  const backup = ref<MockShareBackupResult | null>(null)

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
    if (deps.running.value) {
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

  /** 开始备份的第一段：先估算。估算失败直接收场，不出现确认弹窗，也不启动备份。 */
  async function estimateBackup(): Promise<MockShareBackupEstimate | null> {
    if (!deps.canUseRemote.value || !deps.locationReady.value) return null
    const value = await deps.call(() => window.mainApi.mockShareEstimate())
    if (value == null) return null
    estimate.value = value
    return value
  }

  async function runBackup() {
    deps.running.value = true
    progress.value = null
    const value = await deps.call(() => window.mainApi.mockShareBackup())
    deps.running.value = false
    progress.value = null
    if (value == null) return
    backup.value = value
    deps.onBackupFinished()
    estimate.value = null
    const base = t('settings.share.backupDone', { scenes: value.scenes, records: value.records })
    deps.setStatus(value.failed.length > 0
      ? `${base} ${t('settings.share.backupFailedNote', { count: value.failed.length })}`
      : base, value.failed.length > 0)
  }

  function onCancel() {
    void window.mainApi?.mockShareCancel()
  }

  function reset() {
    estimate.value = null
    backup.value = null
    progress.value = null
    deps.running.value = false
  }

  onMounted(() => {
    window.mainApi?.onMockShareProgress((value) => {
      if (value == null) return
      deps.running.value = true
      progress.value = value
      estimate.value = null
    })
  })

  onBeforeUnmount(() => window.mainApi?.offMockShareProgress())

  return {
    backup,
    estimate,
    estimateText,
    budgetText,
    progressText,
    estimateBackup,
    runBackup,
    onCancel,
    reset,
  }
}
