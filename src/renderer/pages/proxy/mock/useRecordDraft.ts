import {
  canonicalMatch, getMockRecord, ProxyMock, saveMockRecord, validateMockRecord,
} from '@shared'
import { showConfirmDialog, showNotify } from 'vant'
import { computed, nextTick, Ref, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { cloneRecord, emptyRecord, prettifyRecordJson, recordSnapshot, sameSnapshot } from './record'
import type { RecordSnapshot } from './record'
import { findRecordByUrl } from './recording'
import { describeMockSaveError } from './saveError'

export interface RecordDraftOptions {
  curRule: Ref<ProxyMock.MockRule>
  /** 校验失败后的字段聚焦，由组件持有编辑器实例后回传 */
  focusField: (issue: { code: string; field?: string }) => void
  /** 列表滚动定位依赖组件里的列表 DOM，由组件回传 */
  locateRecord: (id: string, flash?: boolean) => void
  /** 规则详情仍在加载时，保存前先等它落地，与切规则时的异步读取保持同一顺序 */
  getDetailTask: () => Promise<void> | null
}

/**
 * 记录草稿与保存：draft/savedSnapshot/dirty、冲突处理与删除确认之外的一切都收在这里。
 * 列表分页、规则检索等不在此层。
 */
export function useRecordDraft(options: RecordDraftOptions) {
  const { curRule, focusField, locateRecord, getDetailTask } = options
  const { t } = useI18n()

  const draft = ref<ProxyMock.MockRecord | null>(null)
  const savedSnapshot = ref<RecordSnapshot | null>(null)
  const saving = ref(false)
  const isNew = ref(false)
  const curRecordId = ref<string | null>(null)
  const showConflict = ref(false)

  // 新建草稿的初始快照同样参与比较，填入内容后才会进入未保存状态
  const dirty = computed(() => draft.value != null
    && !sameSnapshot(recordSnapshot(draft.value), savedSnapshot.value))

  function startNewRecord() {
    if (curRule.value?._id == null) return
    draft.value = emptyRecord(curRule.value._id)
    savedSnapshot.value = recordSnapshot(draft.value)
    isNew.value = true
    curRecordId.value = null
    nextTick(() => focusField({ code: 'urlEmpty', field: 'url' }))
  }

  // 深链 / 重复 URL / 冲突恢复共用：把一条记录装入列表并进入编辑态
  function openRecord(record: ProxyMock.MockRecord) {
    if (record == null || record.id == null) return
    if (curRule.value.requests == null) curRule.value.requests = new Map()
    curRule.value.requests.set(record.id, record)
    curRecordId.value = record.id
    const cloned = cloneRecord(record)
    if (cloned == null) return
    draft.value = prettifyRecordJson(cloned)
    savedSnapshot.value = recordSnapshot(draft.value)
    isNew.value = false
  }

  // 草稿、快照、脏标记与列表选中项必须一起归零，漏一行就会出现「编辑器空了但列表仍高亮」
  function clearEditorState() {
    draft.value = null
    savedSnapshot.value = null
    isNew.value = false
    curRecordId.value = null
  }

  /** 删除记录后调用：被删的是当前编辑项才归零，其它行不动编辑器 */
  function clearIfCurrentRecord(id: string) {
    if (curRecordId.value === id) clearEditorState()
  }

  // 保存成功后的回显：本地草稿换成服务端生成的 id 与最新 updatedAt，再落到列表并闪一下
  function applySavedRecord(result: ProxyMock.MockRecordSaveResult) {
    const current = draft.value
    if (current == null) return
    const saved = cloneRecord(current)
    if (saved == null) return
    saved.id = result.id
    saved.updatedAt = result.updatedAt
    openRecord(saved)
    locateRecord(result.id, true)
    showNotify({ message: t('mock.editor.saveSuccess'), type: 'success', duration: 1000 })
  }

  async function onRecordSave() {
    // 重入保护：保存中重复点击不再发请求，否则新建可能落两条同 url 记录
    if (saving.value) return
    if (curRule.value?._id == null) {
      showNotify({ message: t('mock.editor.selectRuleFirst'), type: 'warning', duration: 800 })
      return
    }
    if (draft.value == null) return
    // 无改动时重复保存会推进 updatedAt，让其他窗口的锁提前失效
    if (!dirty.value && !isNew.value) return

    const issues = validateMockRecord(draft.value)
    if (issues.length > 0) {
      const issue = issues[0]
      showNotify({ message: t(`mock.editor.validation.${issue.code}`), type: 'warning', duration: 1500 })
      focusField(issue)
      return
    }

    const detailTask = getDetailTask()
    if (detailTask != null) await detailTask
    saving.value = true
    try {
      // 保存前先查重，避免拿服务端错误去提示；唯一性以匹配条件为准
      const duplicate = await findRecordByUrl(curRule.value._id, draft.value.url ?? '')
      if (duplicate != null && duplicate.id !== draft.value.id && isSameMatch(duplicate, draft.value)) {
        if (await confirmOpenExisting()) openRecord(duplicate)
        return
      }

      const expectedUpdatedAt = isNew.value ? undefined : draft.value.updatedAt
      const result = await saveMockRecord(draft.value, expectedUpdatedAt, { silentError: true })
      // 正常保存必有回执，空回执按失败走下面的统一提示
      if (result == null) throw new Error('mock record save returned no result')
      applySavedRecord(result)
    } catch (err) {
      const info = describeMockSaveError(err)
      if (info.kind === 'conflict') {
        // 冲突时保留本地内容，由用户选择覆盖保存或加载最新版本
        showConflict.value = true
        return
      }
      if (info.kind === 'duplicateUrl') {
        const existing = info.existingRecordId != null
          ? await getMockRecord(info.existingRecordId, { silentError: true })
          : await findRecordByUrl(curRule.value._id, draft.value.url ?? '')
        if (existing != null && existing.id !== draft.value.id && await confirmOpenExisting()) {
          openRecord(existing)
          return
        }
        showNotify({ message: t('mock.recordPanel.duplicateMessage'), type: 'warning', duration: 1500 })
        return
      }
      if (info.kind === 'validation' && info.code) {
        showNotify({ message: t(`mock.editor.validation.${info.code}`), type: 'warning', duration: 1500 })
        return
      }
      showNotify({ message: t('mock.editor.saveFailed'), type: 'danger', duration: 1500 })
    } finally {
      saving.value = false
    }
  }

  /** 双方都有 match 时按匹配条件判断重复；旧记录无 match 时退回 url 比较 */
  function isSameMatch(left: ProxyMock.MockRecord, right: ProxyMock.MockRecord): boolean {
    if (left?.match == null || right?.match == null) return true
    return canonicalMatch(left.match) === canonicalMatch(right.match)
  }

  async function confirmOpenExisting(): Promise<boolean> {
    try {
      await showConfirmDialog({
        title: t('mock.record.openExistingTitle'),
        message: t('mock.record.openExistingMessage', { rule: curRule.value?.name ?? '' }),
        confirmButtonText: t('mock.record.openExisting'),
        cancelButtonText: t('mock.record.keepEditing')
      })
      return true
    } catch (err) {
      return false
    }
  }

  async function onConflictReload() {
    showConflict.value = false
    await reloadLatest()
  }

  // 覆盖保存：以服务端最新 updatedAt 作为期望值重试，保留本地内容
  async function onConflictOverwrite() {
    showConflict.value = false
    const recordId = draft.value?.id
    if (draft.value == null || recordId == null || saving.value) return
    saving.value = true
    try {
      const latest = await getMockRecord(recordId, { silentError: true })
      if (latest == null) {
        showNotify({ message: t('mock.record.missing'), type: 'warning', duration: 1500 })
        return
      }
      const result = await saveMockRecord(draft.value, latest.updatedAt, { silentError: true })
      // 与首次保存一致：空回执按失败处理，避免把 undefined 当保存结果
      if (result == null) throw new Error('mock record save returned no result')
      applySavedRecord(result)
    } catch (err) {
      const info = describeMockSaveError(err)
      if (info.kind === 'conflict') {
        showConflict.value = true
        return
      }
      if (info.kind === 'duplicateUrl') {
        showNotify({ message: t('mock.recordPanel.duplicateMessage'), type: 'warning', duration: 1500 })
        return
      }
      showNotify({ message: t('mock.editor.saveFailed'), type: 'danger', duration: 1500 })
    } finally {
      saving.value = false
    }
  }

  async function reloadLatest() {
    const recordId = draft.value?.id
    if (recordId == null) return
    try {
      const latest = await getMockRecord(recordId, { silentError: true })
      if (latest == null) {
        showNotify({ message: t('mock.record.missing'), type: 'warning', duration: 1500 })
        return
      }
      openRecord(latest)
      showNotify({ message: t('mock.record.latestLoaded'), type: 'success', duration: 800 })
    } catch (err) {
      showNotify({ message: t('mock.record.latestLoadFailed'), type: 'danger', duration: 1200 })
    }
  }

  async function confirmDiscard(): Promise<boolean> {
    if (!dirty.value) return true
    try {
      await showConfirmDialog({
        title: t('mock.editor.unsavedTitle'),
        message: t('mock.editor.unsavedConfirm'),
        confirmButtonText: t('common.done'),
        cancelButtonText: t('common.cancel')
      })
      return true
    } catch (err) {
      return false
    }
  }

  async function onRecordSelected(record: ProxyMock.MockRecord) {
    if (record.id === curRecordId.value && !isNew.value) return
    if (!await confirmDiscard()) return
    curRecordId.value = record.id
    const cloned = cloneRecord(record)
    if (cloned == null) return
    draft.value = prettifyRecordJson(cloned)
    // 快照取自格式化后的草稿，仅改变展示时不会出现“未保存”
    savedSnapshot.value = recordSnapshot(draft.value)
    isNew.value = false
  }

  return {
    draft, savedSnapshot, saving, isNew, curRecordId, showConflict, dirty,
    startNewRecord, openRecord, clearEditorState, clearIfCurrentRecord,
    onRecordSave, onConflictReload, onConflictOverwrite, reloadLatest,
    confirmDiscard, onRecordSelected,
  }
}
