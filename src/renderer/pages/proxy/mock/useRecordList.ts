import { deleteMockRecord, getMockRecords, ProxyMock } from '@shared'
import { showNotify } from 'vant'
import { computed, Ref, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { matchesKeywordRow, recordRowOf, sortRecords, warningLabelKey } from './recordRow'

export interface RecordListOptions {
  curRule: Ref<ProxyMock.MockRule>
  /** 记录删除成功后通知编辑层：删的是当前编辑项就把草稿一并归零 */
  onRecordRemoved?: (id: string) => void
}

type RecordSort = 'updated' | 'created' | 'priority'
const RECORD_PAGE_SIZE = 100

/**
 * 记录列表：关键字筛选、排序、分页加载与删除确认。
 * 列表 DOM 与滚动定位由组件持有，这里只维护数据与分页游标。
 */
export function useRecordList(options: RecordListOptions) {
  const { curRule, onRecordRemoved } = options
  const { t } = useI18n()

  const recordKeyword = ref('')
  const recordSort = ref<RecordSort>('updated')
  const recordOffset = ref(0)
  const recordHasMore = ref(false)
  const recordLoading = ref(false)
  const pendingDeleteId = ref<string | null>(null)
  const showRecordDelete = ref(false)

  let recordLoadSeq = 0

  const recordCount = computed(() => curRule.value?.requests?.size ?? 0)
  const recordTotal = computed(() => curRule.value?.limitState?.count ?? recordCount.value)
  // 列表筛选与排序都在已加载页内完成，翻页后同样生效；
  // 行内容一次性算好后再按关键字筛行，同一条记录的摘要只需推导一次
  const recordRows = computed(() => sortRecords(
    [...(curRule.value?.requests?.values() ?? [])], recordSort.value)
    .map(recordRowOf)
    .filter(row => matchesKeywordRow(row, recordKeyword.value)))

  const sortOptions = computed(() => [
    { value: 'updated', label: t('mock.list.sortUpdated') },
    { value: 'created', label: t('mock.list.sortCreated') },
    { value: 'priority', label: t('mock.list.sortPriority') },
  ])

  function onSortChange(value: string) {
    recordSort.value = value as RecordSort
  }

  function warningTitle(record: ProxyMock.MockRecord): string {
    return (record.matchWarnings ?? []).map(it => t(warningLabelKey(it.type))).join(' / ')
  }

  // 记录按 createdAt 分页加载，避免大规则一次性读全量
  async function loadRecords(reset: boolean = false) {
    const rule = curRule.value
    if (rule?._id == null) return
    if (!reset && (recordLoading.value || !recordHasMore.value)) return

    const seq = ++recordLoadSeq
    if (reset) {
      recordOffset.value = 0
      recordHasMore.value = false
      if (rule.requests == null) rule.requests = new Map()
      else rule.requests.clear()
    }

    recordLoading.value = true
    try {
      const page = await getMockRecords(rule._id, recordOffset.value, RECORD_PAGE_SIZE)
      if (seq !== recordLoadSeq || curRule.value?._id !== rule._id) return
      if (rule.requests == null) rule.requests = new Map()
      for (const record of page?.items ?? []) {
        if (record.id == null) continue
        rule.requests.set(record.id, record)
      }
      recordOffset.value += page?.items?.length ?? 0
      recordHasMore.value = page?.hasMore === true
    } catch (err) {
      if (seq === recordLoadSeq) showNotify({ message: t('mock.recordLoadFailed'), type: 'danger', duration: 1200 })
    } finally {
      if (seq === recordLoadSeq) recordLoading.value = false
    }
  }

  // 切换或删除规则后分页游标归零，等待下一次记录加载
  function resetPaging() {
    recordOffset.value = 0
    recordHasMore.value = false
  }

  function onRecordDelete(id: string) {
    pendingDeleteId.value = id
    showRecordDelete.value = true
  }

  async function onRecordDeleteConfirm() {
    const id = pendingDeleteId.value
    pendingDeleteId.value = null
    showRecordDelete.value = false
    if (curRule.value?._id == null || id == null) return

    try {
      await deleteMockRecord(id)
      curRule.value.requests?.delete(id)
      // 删除的是已加载区间内的记录，游标同步回退一位，避免下次翻页漏读
      recordOffset.value = Math.max(0, recordOffset.value - 1)
      onRecordRemoved?.(id)
    } catch (err) {
      showNotify({ message: t('mock.deleteFailed'), type: 'warning', duration: 1000 })
    }
  }

  return {
    recordKeyword, recordSort, sortOptions, onSortChange, warningTitle,
    recordCount, recordTotal, recordRows, recordOffset, recordHasMore, recordLoading,
    loadRecords, resetPaging, onRecordDelete, onRecordDeleteConfirm, showRecordDelete,
  }
}
