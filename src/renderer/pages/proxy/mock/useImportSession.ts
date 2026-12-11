import { cancelMockPackImport, enableMockRecords, getMockPackImportProgress } from '@shared'
import type {
  MockPackConflict, MockPackImportMode, MockPackImportOptions, MockPackImportResult,
  MockPackIssue, MockPackPreviewResult, MockPackConflictStrategy,
} from '@shared/mock.pack'
import { MOCK_PACK_CODES, MOCK_SHARE_CODES } from '@shared/mock.errors'
import type { MainCallResult } from '@shared/ipc.api'
import { showConfirmDialog, showNotify } from 'vant'
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { pickPackFile } from '../../../common/packFile'
import { CommonStore } from '../../../store'
import type { MockImportSource } from './importSource'
import { fileImportSource } from './importSource'
import { normalizeErrorText } from './saveError'

type SourceKind = 'file' | 'url' | 'backup'

interface Stat { key: string, text: string, type: 'warning' | 'danger' }
interface DetailRow { where: string, text: string, tip: string }
interface DetailGroup { key: string, title: string, total: number, rows: DetailRow[], more: number }

export interface ImportSessionOptions {
  /** 弹窗显隐：重新打开时清掉上一次的来源与结果，写库进行中不重置 */
  show: Ref<boolean>
  /** 合并模式的目标场景 id；换了场景要按新口径重算预览 */
  ruleId: () => string | null
  /** 目标场景名，用于「合并到某某场景」的提示 */
  ruleName: () => string
  /** 写库成功后把新的场景 id 交回宿主 */
  onImported: (ruleIds: string[]) => void
  /** 结果页「查看场景」由宿主接住 */
  onGoto: (ruleId: string) => void
}

/**
 * Mock 导入弹窗的会话：选源（本机文件 / URL / 备份位置）、预览、写库、取消与结果页的启用动作。
 * 模板与弹窗显隐、宿主 props/emit 的对接留在组件里，这里只认输入源与回调。
 */
export function useImportSession(options: ImportSessionOptions) {
  const { show, ruleId, ruleName, onImported, onGoto } = options
  const { t } = useI18n()
  const commonStore = CommonStore()

  // 两屏：选源与预览。选源那一屏只在没有外部指定来源时出现
  const step = ref<'pick' | 'preview'>('pick')
  const sourceKind = ref<SourceKind>('file')
  const urlDraft = ref('')
  const remoteInternal = ref<MockImportSource | null>(null)

  const mode = ref<MockPackImportMode>('new')
  const conflict = ref<MockPackConflictStrategy>('skip')
  const file = ref<File | null>(null)
  const preview = ref<MockPackPreviewResult | null>(null)
  const result = ref<MockPackImportResult | null>(null)
  const packError = ref('')
  const busy = ref(false)
  const writing = ref(false)
  // 写库期间的累计进度：服务层按整次导入的条数报，弹窗只负责显示
  const progress = ref({ written: 0, total: 0 })
  let progressTimer: ReturnType<typeof setInterval> | null = null
  const cancelSent = ref(false)
  // 这一次点「启用这 N 条」实际翻开过的 id：结果页要按它把那句说明换成「已启用几条」，也让按钮只数还没开的
  const enabledIds = ref<Set<string>>(new Set())
  const enabling = ref(false)

  const headTitle = computed(() => t(result.value == null ? 'mock.import.previewTitle' : 'mock.import.resultTitle'))
  const suggestedName = computed(() => preview.value?.suggestedRuleName ?? '')
  // 场景名不进 radio 标签：标签长度由库里那条规则决定，弹窗压到地板宽时它会把同组另一枚顶出描边
  const mergeHint = computed(() => mode.value === 'merge' && ruleName()
    ? t('mock.import.mergeTarget', { name: ruleName() }) : '')
  // 建议名只在新建模式给（多场景包连一个名字都代表不了），合并模式那一格换成指认「当前场景」是哪个
  const modeHint = computed(() => suggestedName.value === '' ? mergeHint.value
    : t('mock.import.suggestedName', { name: suggestedName.value }))

  // 「将导入 N 条」= 包内条数减去条目级不通过的那几条，两个数在预览响应体里本就分得很清楚
  const willImportCount = computed(() => {
    const p = preview.value
    return p == null ? 0 : Math.max(0, p.recordCount - p.invalidCount)
  })
  const willImportText = computed(() => preview.value == null
    ? t('mock.import.confirmPlain')
    : t('mock.import.confirm', { count: willImportCount.value }))

  /**
   * 输入源只这一个读法：外部指定优先，其次按选源那一屏的三档取。
   * 后面的预览与写库都从这里取，不在两处各写一遍「是文件还是远端」的判断。
   */
  const activeSource = computed<MockImportSource | null>(() => {
    if (sourceKind.value === 'file') return file.value == null ? null : fileImportSource(file.value)
    return remoteInternal.value
  })
  const sourceLabel = computed(() => activeSource.value?.label ?? '')
  const urlInsecure = computed(() => /^http:\/\//i.test(urlDraft.value.trim()))
  // 文件那一档的失败讲「文件问题」，URL / 备份位置讲「来源问题」
  const sourceProblemTitle = computed(() => sourceKind.value === 'file'
    ? t('mock.import.fileProblem') : t('mock.import.remoteProblem'))

  const canImport = computed(() => activeSource.value != null && preview.value != null && preview.value.quota?.reject !== true)

  const quotaText = computed(() => {
    const q = preview.value?.quota
    if (q == null) return ''
    return q.reject
      ? t('mock.import.quotaReject', { total: q.totalRecordCount, incoming: q.incomingRecordCount, existing: q.existingRecordCount })
      : q.warn ? t('mock.import.quotaWarn', { total: q.totalRecordCount, incoming: q.incomingRecordCount, existing: q.existingRecordCount }) : ''
  })
  const quotaReject = computed(() => preview.value?.quota?.reject === true)
  // 文件那一行的说明只有一个格子：包级失败优先，它成立时根本没有预览数字
  const fileNote = computed(() => packError.value !== '' ? 'error' : (quotaText.value !== '' ? 'quota' : ''))

  /** 常规计数：标题行里排成一句弱色文本，不需要单独占位就能读完 */
  const headCounts = computed<string[]>(() => {
    const r = result.value
    if (r != null)
      return [
        t('mock.import.statRules', { count: r.ruleIds.length }),
        t('mock.import.statCreated', { count: r.created.length }),
        t('mock.import.statUpdated', { count: r.updated.length }),
      ]
    const p = preview.value
    if (p == null) return []
    return [
      t('mock.import.statRules', { count: p.ruleCount }),
      t('mock.import.statRecords', { count: p.recordCount }),
      t('mock.import.statVariants', { count: p.variantCount }),
    ]
  })

  /** 异常计数：预览看条目级不通过与库内冲突，结果看跳过与写失败；为 0 就整枚不出现 */
  const headAlarms = computed<Stat[]>(() => {
    const r = result.value
    if (r != null) {
      const failed = r.invalidTotal + r.failed.length
      return [
        r.skipped.length > 0 ? { key: 'skipped', text: t('mock.import.statSkipped', { count: r.skipped.length }), type: 'warning' } : null,
        failed > 0 ? { key: 'failed', text: t('mock.import.statFailed', { count: failed }), type: 'danger' } : null,
      ].filter((stat): stat is Stat => stat != null)
    }
    const p = preview.value
    if (p == null) return []
    return [
      p.invalidCount > 0 ? { key: 'invalid', text: t('mock.import.statInvalid', { count: p.invalidCount }), type: 'warning' } : null,
      p.conflictCount > 0 ? { key: 'conflicts', text: t('mock.import.statConflicts', { count: p.conflictCount }), type: 'warning' } : null,
    ].filter((stat): stat is Stat => stat != null)
  })

  const writtenCount = computed(() => {
    const r = result.value
    return r == null ? 0 : r.created.length + r.updated.length
  })
  const sceneCount = computed(() => result.value?.ruleIds.length ?? 0)

  /**
   * 那句「均未启用」说得起的只有本次新建的那几条：「覆盖」换掉的那几条沿用库里原本的启用位，
   * 而界面既读不到库里那条是开着还是停着，那枚按钮也不碰它们——按 `created + updated` 计会在覆盖档把话说满。
   */
  const createdCount = computed(() => result.value?.created.length ?? 0)

  /** 只有新建的那几条是这次导入「带进来」的，覆盖那批的启用位属于库里原有那条记录，不在这次点击的范围里 */
  const enableTargets = computed<string[]>(() => {
    const created = result.value?.created ?? []
    return created.filter(id => !enabledIds.value.has(id))
  })

  /** 那句话必须跟着点击变：点了之后还说「均未启用」，用户会以为按钮没生效 */
  const enableSummary = computed(() => {
    const opened = enabledIds.value.size
    if (opened === 0) return t('mock.import.notEnabled', { count: createdCount.value })
    const rest = createdCount.value - opened
    return rest > 0
      ? t('mock.import.enabledSome', { count: opened, rest })
      : t('mock.import.enabledAll', { count: opened })
  })

  /** 码表里的码走文案块（包内的走 mock.pack，远端取回那批走 mock.share），其余（例如服务端给的原始消息）照原文显示 */
  function codeText(code?: string, detail?: string): string {
    const pack = code != null && (MOCK_PACK_CODES as readonly string[]).includes(code)
    const share = code != null && (MOCK_SHARE_CODES as readonly string[]).includes(code)
    const text = pack ? t(`mock.pack.${code}`) : share ? t(`mock.share.${code}`) : (code ?? '')
    return detail == null || detail === '' ? text : `${text}（${detail}）`
  }

  function locationOf(item: { ruleIndex?: number, recordIndex?: number }): string {
    if (item.ruleIndex == null || item.recordIndex == null) return ''
    return t('mock.import.location', { rule: item.ruleIndex + 1, record: item.recordIndex + 1 })
  }

  function fieldOf(item: MockPackIssue): string {
    return item.field == null || item.field === '' ? '' : ` ${item.field}:`
  }

  function rowsOf<T extends { ruleIndex?: number, recordIndex?: number }>(items: T[],
    text: (item: T) => string): DetailRow[] {
    return items.map((item) => {
      const body = text(item)
      const where = locationOf(item)
      return { where, text: body, tip: where === '' ? body : `${where} ${body}` }
    })
  }

  /**
   * 三类失败分开措辞（技术设计 §8「失败文案」）：包级是文件问题、条目级是数据问题、
   * 冲突与跳过是库内状态问题——同一句「失败」指向三种完全不同的修法。
   * 明细只回传前 MOCK_PACK_ISSUE_PAGE_LIMIT 条，总数另读响应体里的计数字段。
   */
  const groups = computed<DetailGroup[]>(() => {
    const p = preview.value
    if (result.value == null) {
      if (p == null) return []
      return [
        {
          key: 'issues', title: t('mock.import.dataProblem'), total: p.issueTotal, more: p.issueTotal - p.issues.length,
          rows: rowsOf(p.issues, (item) => `${codeText(item.code)}${fieldOf(item)} ${item.detail ?? ''}`.trim()),
        },
        {
          key: 'conflicts',
          title: p.enabledConflictCount > 0
            ? `${t('mock.import.stateProblem')} · ${t('mock.import.conflictAffected', { count: p.enabledConflictCount })}`
            : t('mock.import.stateProblem'),
          total: p.conflictCount,
          more: p.conflictCount - p.conflicts.length, rows: rowsOf(p.conflicts, conflictText),
        },
        {
          key: 'notes', title: t('mock.import.defaulted'), total: p.noteTotal, more: p.noteTotal - p.notes.length,
          rows: rowsOf(p.notes, (item) => `${codeText(item.code)}${fieldOf(item)}`),
        },
      ].filter((group) => group.total > 0)
    }

    const r = result.value
    return [
      {
        key: 'skipped', title: t('mock.import.stateProblem'), total: r.skipped.length, more: 0,
        rows: rowsOf(r.skipped, (item) => codeText(item.reason, item.detail)),
      },
      {
        key: 'invalid', title: t('mock.import.dataProblem'), total: r.invalidTotal, more: r.invalidTotal - r.invalid.length,
        rows: rowsOf(r.invalid, (item) => `${codeText(item.code)}${fieldOf(item)}`),
      },
      {
        key: 'failed', title: t('mock.import.writeProblem'), total: r.failed.length, more: 0,
        rows: rowsOf(r.failed, (item) => codeText(item.code, item.detail)),
      },
    ].filter((group) => group.total > 0)
  })

  function conflictText(item: MockPackConflict): string {
    const kind = t(item.kind === 'id' ? 'mock.import.conflictId'
      : item.kind === 'idOtherScene' ? 'mock.import.conflictIdOtherScene' : 'mock.import.conflictFingerprint')
    const target = item.existingName ?? item.existingRecordId
    const enabled = item.existingEnabled === true ? ` · ${t('mock.import.conflictEnabled')}` : ''
    const scene = item.existingRuleName ? ` · ${t('mock.import.conflictScene', { name: item.existingRuleName })}` : ''
    return `${kind} · ${t('mock.import.conflictWith', { name: target })}${scene}${enabled}`
  }

  watch(show, (open) => {
    if (!open || writing.value) return
    file.value = null
    preview.value = null
    result.value = null
    packError.value = ''
    cancelSent.value = false
    enabledIds.value = new Set()
    remoteInternal.value = null
    urlDraft.value = commonStore.serverConfig.mockShare?.url ?? ''
    step.value = 'pick'
    sourceKind.value = 'file'
  })

  // 预览的口径跟着模式与目标场景变（quota、冲突数、建议名都是），换了就重算一次；
  // 冲突策略不改预览数字，所以它不在这组依赖里
  watch([mode, ruleId], () => {
    if (show.value && step.value === 'preview' && activeSource.value != null) runPreview()
  })

  async function onPickFile() {
    const picked = await pickPackFile('pack')  // 取消与超限都在通道里给了交代，这里只当「什么都没发生」
    if (picked == null) return
    file.value = picked
    remoteInternal.value = null
    result.value = null
    packError.value = ''
    step.value = 'preview'
    await runPreview()
  }

  /** URL / 备份位置的读取走 MainCallResult：成功取 data，其余按码表转成异常交给同一套就地说明 */
  function unwrap<T>(run: Promise<MainCallResult<T> | undefined>): Promise<T> {
    return run.then((res) => {
      if (res == null) throw new Error(t('mock.import.failed'))
      if (res.status === 'ok' && res.data != null) return res.data
      const error: any = new Error(codeText(res.code, res.detail))
      error.errorCode = res.code
      error.detail = res.detail
      throw error
    })
  }

  /** URL 导入：只读整包，不写备份位置、也不要求开启备份；地址由主进程的 readShareUrlPack 取回 */
  async function onReadUrl() {
    const url = urlDraft.value.trim()
    if (url === '') return
    remoteInternal.value = {
      label: url,
      preview: (options: MockPackImportOptions): Promise<MockPackPreviewResult> =>
        unwrap(window.mainApi?.mockSharePreviewUrl(url, options)),
      import: (options: MockPackImportOptions): Promise<MockPackImportResult> =>
        unwrap(window.mainApi?.mockShareImportUrl(url, options)),
    }
    file.value = null
    result.value = null
    packError.value = ''
    step.value = 'preview'
    await runPreview()
  }

  /** 备份位置：面板交出「所选几个场景」的导入源，接着在同一弹窗里预览与写库 */
  function onShareSource(source: MockImportSource) {
    remoteInternal.value = source
    file.value = null
    result.value = null
    packError.value = ''
    step.value = 'preview'
    void runPreview()
  }

  /** 回到选源那一屏：清掉已选来源与预览，换一档重新来 */
  function onChangeSource() {
    step.value = 'pick'
    file.value = null
    remoteInternal.value = null
    preview.value = null
    result.value = null
    packError.value = ''
    cancelSent.value = false
  }

  function importOptions(): MockPackImportOptions {
    return {
      mode: mode.value,
      targetRuleId: mode.value === 'merge' ? ruleId() ?? null : null,
      conflict: conflict.value,
    }
  }

  /**
   * 上传一次就是一次完整的读包 + 校验 + 统计，改一个选项等于重来一遍——通道没有可复用的服务端缓存，
   * 这里不假装「切个模式只是改个显示」。silentError：失败由 packError 就地说明，不弹 toast。
   */
  async function runPreview() {
    const source = activeSource.value
    if (source == null) return
    busy.value = true
    preview.value = null
    packError.value = ''
    try {
      preview.value = await source.preview(importOptions())
    } catch (err) {
      packError.value = failureText(err)
    } finally {
      busy.value = false
    }
  }

  /** 写库进度：分母为 0 时不显示，避免第一批量还没落库就闪一个 0/0 */
  const progressText = computed(() => progress.value.total > 0
    ? t('mock.import.progress', { written: progress.value.written, total: progress.value.total })
    : '')

  function stopProgressPolling() {
    if (progressTimer == null) return
    clearInterval(progressTimer)
    progressTimer = null
  }

  async function pollProgress() {
    try {
      const current = await getMockPackImportProgress({ silentError: true })
      if (current == null) return
      progress.value = { written: current.written, total: current.total }
    } catch (err) {
      // 进度读不到不影响写库本身；下一次轮询再试，失败不弹提示
    }
  }

  function startProgressPolling() {
    stopProgressPolling()
    progress.value = { written: 0, total: 0 }
    progressTimer = setInterval(pollProgress, 300)
  }

  onScopeDispose(stopProgressPolling)

  async function onImport() {
    const source = activeSource.value
    if (source == null) return
    writing.value = true
    cancelSent.value = false
    startProgressPolling()
    try {
      const imported = await source.import(importOptions())
      result.value = imported
      onImported(imported.ruleIds)
    } catch (err) {
      // 写库那一步的包级失败（recordTooMany、迁移闸门、并发导入）同样就地说明，库里没动过
      packError.value = failureText(err)
    } finally {
      stopProgressPolling()
      writing.value = false
      // 预览是写库之前算的，写完之后条数与冲突都变了，不重算就等于让用户照着过期的数字再点一次
      if (result.value != null) preview.value = null
    }
  }

  /** 包级失败优先按码表说话（那些文案是「这份文件怎么改」），只有码不在表里才退回服务端原文 */
  function failureText(err: unknown): string {
    const extra = err as any
    const detail = typeof extra?.detail === 'string' ? extra.detail : undefined
    const text = codeText(extra?.errorCode ?? extra?.code, detail)
    return text !== '' ? text : (normalizeErrorText(err) || t('mock.import.failed'))
  }

  /** 取消只发信号，剩下的条目由服务层写进 failed 里；这一次点击不结束那次请求 */
  async function onCancelImport() {
    cancelSent.value = true
    try {
      await cancelMockPackImport({ silentError: true })
    } catch (err) {
      showNotify({ message: normalizeErrorText(err), type: 'warning', duration: 1500 })
      cancelSent.value = false
    }
  }

  function onGotoAction() {
    const ids = result.value?.ruleIds ?? []
    if (ids.length > 0) onGoto(ids[0])
  }

  /**
   * 二次确认里就要把「这只开记录、不开场景」写完：点完才发现代理还没走这个场景，
   * 用户只会当成按钮坏了，而那实际上是另一枚开关。
   */
  async function onEnableRecords() {
    const ids = enableTargets.value
    try {
      await showConfirmDialog({
        title: t('mock.import.enableTitle'),
        message: t('mock.import.enableConfirm', { count: ids.length }),
        showCancelButton: true,
        confirmButtonText: t('common.done'),
        cancelButtonText: t('common.cancel')
      })
    } catch (err) {
      return
    }
    enabling.value = true
    try {
      const res = await enableMockRecords(ids)
      // 通道没有回执（服务端答非所问）时按失败处理，与 unwrap 对空响应的口径一致
      if (res == null) throw new Error(t('mock.import.failed'))
      enabledIds.value = new Set([...enabledIds.value, ...res.enabled])
      // 打不开的那几条不改变句子结构，只补一声：本次新建的计数（createdCount）里它们仍然算「停用」
      if (res.unavailable > 0) {
        showNotify({
          message: t('mock.import.enableFailed', { count: res.unavailable }),
          type: 'warning', duration: 2000,
        })
      }
    } catch (err) {
      showNotify({ message: normalizeErrorText(err), type: 'warning', duration: 2000 })
    } finally {
      enabling.value = false
    }
  }

  /** 继续导入：清掉上一次的两态与来源，回到选源那一屏 */
  function onRestart() {
    result.value = null
    preview.value = null
    file.value = null
    remoteInternal.value = null
    packError.value = ''
    enabledIds.value = new Set()
    step.value = 'pick'
  }

  return {
    step, sourceKind, urlDraft, mode, conflict, preview, result, packError, busy, writing, cancelSent, enabling,
    headTitle, modeHint, willImportText, sourceLabel, urlInsecure, sourceProblemTitle, canImport,
    quotaText, quotaReject, fileNote, headCounts, headAlarms, writtenCount, sceneCount, createdCount,
    enableTargets, enableSummary, groups, progressText,
    onPickFile, onReadUrl, onShareSource, onChangeSource, onImport, onCancelImport, onEnableRecords, onRestart,
    onGoto: onGotoAction,
  }
}
