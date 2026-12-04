import {
  deleteMockRule, getActiveMockRule, getMockRuleDetail, MOCK_RECORD_REJECT_LIMIT,
  ProxyMock, saveMockRule, searchMockRules,
} from '@shared'
import { showNotify } from 'vant'
import { computed, inject, onMounted, Ref, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { perfMark } from '../../../common/perf'
import type { MockMgrTarget } from './recording'
import { normalizeErrorText } from './saveError'
import { useRecordDraft } from './useRecordDraft'
import { useRecordList } from './useRecordList'
import { useRuleSearch } from './useRuleSearch'

export interface RuleManagerOptions {
  /** 校验失败后的字段聚焦，由组件持有编辑器实例后回传 */
  focusField: (issue: { code: string; field?: string }) => void
  /** 列表滚动定位依赖组件里的列表 DOM，由组件回传 */
  locateRecord: (id: string, flash?: boolean) => void
}

/**
 * 规则管理器这一页的状态与动作：规则检索、当前规则、规则增删改与开关、导入导出入口。
 * 记录草稿与记录列表分别下沉到 useRecordDraft / useRecordList，这里只做它们的编排。
 */
export function useRuleManager(options: RuleManagerOptions) {
  const { t } = useI18n()
  const curRule = ref<ProxyMock.MockRule>(new ProxyMock.MockRule())

  const search = useRuleSearch()
  const { keyword, showSearchResult } = search

  let detailTask: Promise<void> | null = null

  const draftApi = useRecordDraft({
    curRule,
    focusField: options.focusField,
    locateRecord: options.locateRecord,
    getDetailTask: () => detailTask,
  })
  const listApi = useRecordList({ curRule, onRecordRemoved: draftApi.clearIfCurrentRecord })

  const showRuleEdit = ref(false)
  const showRuleDelete = ref(false)
  // 导出选项在打开对话框时按当前场景重置，那套状态与任务本身都住在 MockExportDialog 里
  const showExport = ref(false)
  // 导出弹窗停在哪一档：本机文件还是备份位置；浮标与菜单各自点名，不靠弹窗记上次
  const exportTarget = ref<'file' | 'backup'>('file')
  // 导入的整个流程（选来源→预览→写库→结果）都在 MockImportDialog 里，这一页只留开关与跳转
  const showImport = ref(false)
  const showHeadMenu = ref(false)
  // 导出与备份两套任务都住在导出弹窗里，这里各镜像一个在跑状态：菜单条目与标题行的浮标读它们
  const exportRunning = ref(false)
  const backupRunning = ref(false)
  // 「无规则时导出置灰」需要知道库里到底有没有场景，页面上没有常驻的场景总数可读
  const exportRuleTotal = ref<number | null>(null)

  const mockMgrTarget = inject<Ref<MockMgrTarget> | null>('mockMgrTarget', null)

  // 开关与状态标签共用同一提示，避免两处文案不一致
  const mockStateTip = computed(() => {
    if (curRule.value?._id == null) return t('mock.editor.selectRuleFirst')
    // 超过上限只阻止开启；已开启时仍允许关闭
    if (curRule.value.limitState?.reject === true && !curRule.value.isMock) {
      return t('mock.list.limitReject', {
        count: curRule.value.limitState.count, limit: MOCK_RECORD_REJECT_LIMIT
      })
    }
    return curRule.value.isMock ? t('mock.rule.enabledTip') : t('mock.rule.disabledTip')
  })

  // 数据搬运只留两个入口：导入（文件 / URL / 备份位置）与导出（本机文件 / 备份位置）。
  // 备份不再是独立入口——它只是导出的一种目标，恢复则是导入的一种来源。
  const headMenuActions = computed(() => [
    { key: 'import', text: t('mock.import.menuTitle'), icon: 'icon-import' },
    {
      key: 'export',
      text: t('mock.export.menuTitle'),
      icon: 'icon-export',
      // 进行中不再发起第二份（文件导出与备份共用这一项），空库也不给导一个空包；原因写在条目第二行
      disabled: exportRunning.value || backupRunning.value || exportRuleTotal.value === 0,
      hint: exportRunning.value || backupRunning.value
        ? t('mock.export.menuBusy')
        : exportRuleTotal.value === 0 ? t('mock.export.menuEmpty') : undefined
    },
  ])

  // 弹窗直接绑定 curRule，取消或保存失败时回滚，避免标题栏显示未保存的名称
  const ruleEditBackup = ref<{ name: string, desc: string } | null>(null)

  function onRuleEdit(rule?: ProxyMock.MockRule) {
    curRule.value = rule == null ? new ProxyMock.MockRule() : rule
    ruleEditBackup.value = { name: curRule.value.name ?? '', desc: curRule.value.desc ?? '' }
    showSearchResult.value = false
    showRuleEdit.value = true
  }

  function onRuleEditClose(action: string): Promise<boolean> | boolean {
    if (action === 'confirm') return saveRule(true)
    if (ruleEditBackup.value != null && curRule.value != null) {
      curRule.value.name = ruleEditBackup.value.name
      curRule.value.desc = ruleEditBackup.value.desc
    }
    ruleEditBackup.value = null
    return true
  }

  function onRuleDelete(rule: ProxyMock.MockRule) {
    if (rule == null || rule._id == null) return
    curRule.value = rule
    showSearchResult.value = false
    showRuleDelete.value = true
  }

  async function onRuleDeleteConfirm() {
    try {
      await deleteMockRule(curRule.value._id)
      curRule.value = new ProxyMock.MockRule()
      detailTask = null
      draftApi.clearEditorState()
      listApi.resetPaging()
      showRuleDelete.value = false
    } catch (err) {
      showNotify({ message: t('mock.deleteFailed'), type: 'warning', duration: 1000 })
    }
  }

  async function onMockSwitchChanged(rule: ProxyMock.MockRule) {
    curRule.value = rule
    const next = rule.isMock
    // 状态切换用专用提示，保存失败必须回退开关，避免界面与实际生效状态不一致
    if (!await saveRule(false)) {
      rule.isMock = !next
      return
    }
    showNotify({
      message: next ? t('mock.rule.enabledToast') : t('mock.rule.disabledToast'),
      type: next ? 'success' : 'warning',
      duration: 800
    })
  }

  async function saveRule(notifySuccess: boolean): Promise<boolean> {
    if (curRule.value == null) return false

    const name = (curRule.value.name ?? '').trim()
    if (name === '') {
      showNotify({ message: t('mock.rule.nameRequired'), type: 'warning', duration: 1000 })
      return false
    }
    curRule.value.name = name

    const isNewRule = curRule.value._id == null
    let saved = false
    try {
      // 只保存规则元信息，请求记录由 onRecordSave 单独落盘
      const savedId = await saveMockRule(curRule.value)
      // 正常保存必有 id，空回执按失败处理，避免把 undefined 写进 _id
      if (savedId == null) throw new Error('mock rule save returned no id')
      curRule.value._id = savedId
      // 已有规则无需重载记录，避免切换开关/改名时丢掉已加载的分页
      if (isNewRule) await fetchMockRuleDetail()
      saved = true
      if (notifySuccess) showNotify({ message: t('mock.ruleSaveSuccess'), type: 'success', duration: 500 })
      // 搜索结果带名称缓存，改名后不刷新会继续显示旧名字
      await search.refreshRuleSearch()
    } catch (err) {
      // 规则在别处被删除时服务端只会返回“不存在”，提示重新选择比笼统失败更明确
      const message = normalizeErrorText(err).includes('不存在')
        ? t('mock.ruleNotFound')
        : t('mock.ruleSaveFailed')
      showNotify({ message, type: 'danger', duration: 1200 })
    }
    // 保存失败时保留弹窗，避免用户丢失刚输入的名称
    if (saved) {
      ruleEditBackup.value = null
      showRuleEdit.value = false
    }
    return saved
  }

  async function onRuleSelect(rule: ProxyMock.MockRule) {
    // 未选中规则时取消按钮置灰不可用
    if (rule == null && curRule.value?._id == null) return
    if (!await draftApi.confirmDiscard()) return

    if (rule != null) {
      curRule.value = rule
      curRule.value.requests = new Map()
      detailTask = fetchMockRuleDetail()
    } else {
      curRule.value = new ProxyMock.MockRule()
      detailTask = null
    }
    draftApi.clearEditorState()
    listApi.resetPaging()
    keyword.value = ''
    showSearchResult.value = false
  }

  async function selectActiveMockRule() {
    try {
      const ruleId = await getActiveMockRule()
      // 用户已手动选择了规则时不再覆盖
      if (ruleId && curRule.value._id == null) onRuleSelect({ _id: ruleId } as ProxyMock.MockRule)
    } catch (err) {
      // 当前没有开启的规则时保持默认空规则
    }
  }

  async function fetchMockRuleDetail() {
    if (curRule.value.name == null && curRule.value._id == null) return

    const ruleId = curRule.value._id
    try {
      const detail = await getMockRuleDetail(ruleId)
      // 快速切换规则时丢弃过期响应，避免覆盖后选中的规则
      if (curRule.value?._id !== ruleId) return
      // 空回执等同详情不存在，保留当前占位规则等待用户重新选择
      if (detail == null) return
      curRule.value = detail
      curRule.value.requests = new Map()
      draftApi.clearEditorState()
      // 详情就绪，到记录首行出现之间只剩一次列表请求
      perfMark('mockmgr:detail', 'mockmgr:mount')
      await listApi.loadRecords(true)
    } catch (err) {
      if (curRule.value?._id !== ruleId) return
      showNotify({ message: t('mock.ruleNotFound'), type: 'warning', duration: 1000 })
    }
  }

  async function openTargetRule(target: MockMgrTarget) {
    if (target.record != null && target.record.ruleId != null && target.record.ruleId !== target.ruleId) return
    curRule.value = { _id: target.ruleId } as ProxyMock.MockRule
    detailTask = fetchMockRuleDetail()
    await detailTask
    if (target.record != null && curRule.value?._id === target.ruleId) {
      draftApi.openRecord(target.record)
      if (target.record.id != null) options.locateRecord(target.record.id)
    }
  }

  async function addRecord() {
    if (curRule.value?._id == null) {
      showNotify({ message: t('mock.editor.selectRuleFirst'), type: 'warning', duration: 800 })
      return
    }
    if (!await draftApi.confirmDiscard()) return
    if (detailTask != null) await detailTask
    draftApi.startNewRecord()
  }

  function onHeadMenuSelect(action: { key?: string }) {
    showHeadMenu.value = false
    if (action.key === 'export') openExport('file')
    if (action.key === 'import') showImport.value = true
  }

  /** 打开导出弹窗并点名停在哪一档：菜单走本机文件，标题行的备份浮标走备份位置 */
  function openExport(target: 'file' | 'backup') {
    exportTarget.value = target
    showExport.value = true
  }

  /** 「查看场景」跳的就是导入结果里那几个场景之一，走的是与列表选中同一条路径（含未保存改动的确认） */
  function onImportGoto(ruleId: string) {
    showImport.value = false
    onRuleSelect({ _id: ruleId } as ProxyMock.MockRule)
  }

  // 合并到当前场景会把库内记录改掉，而这一页的记录列表是进场景时读的一次；不重读用户看到的就是旧的一半
  function onImported(ruleIds: string[]) {
    if (ruleIds.includes(curRule.value?._id)) detailTask = fetchMockRuleDetail()
  }

  // 「无规则时导出置灰」要的是库内场景总数，而这一页只在搜索时读规则，没有别的常驻读数可用，
  // 只能在菜单展开的当口取一次。判据只认明确数出来的 0：查询失败或返回空体都记成未知并放行，
  // 置灰错了会把导出彻底锁死，比晚一格置灰贵得多
  watch(showHeadMenu, async (open) => {
    if (!open) return
    try {
      const result = await searchMockRules('')
      exportRuleTotal.value = result?.length ?? null
    } catch (err) {
      exportRuleTotal.value = null
    }
  })

  onMounted(() => {
    curRule.value = new ProxyMock.MockRule()
    const target = mockMgrTarget?.value
    if (target?.ruleId != null) {
      void openTargetRule(target)
    } else {
      selectActiveMockRule()
    }
  })

  // 面板打开期间再次录制并点击「查看」时，直接切换定位
  watch(() => mockMgrTarget?.value, (target) => {
    if (target?.ruleId != null) void openTargetRule(target)
  })

  return {
    curRule,
    ...search,
    ...draftApi,
    ...listApi,
    mockStateTip,
    headMenuActions,
    showRuleEdit,
    showRuleDelete,
    showExport,
    exportTarget,
    showImport,
    showHeadMenu,
    exportRunning,
    backupRunning,
    onRuleEdit,
    onRuleEditClose,
    onRuleDelete,
    onRuleDeleteConfirm,
    onMockSwitchChanged,
    onRuleSelect,
    addRecord,
    onHeadMenuSelect,
    openExport,
    onImportGoto,
    onImported,
  }
}
