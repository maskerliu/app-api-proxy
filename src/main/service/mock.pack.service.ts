import { createWriteStream } from 'fs'
import { rename, rm } from 'fs/promises'
import { app } from 'electron'
import { inject, injectable } from 'inversify'
import { ProxyMock } from '@shared/proxy.models'
import { MockError } from '@shared/mock.errors'
import type { MockMatchRule } from '@shared/mock.models'
import {
  MOCK_PACK_FORMAT, MOCK_PACK_MAX_FILE_BYTES, MOCK_PACK_MAX_RECORDS, MOCK_PACK_VERSION, MOCK_PACK_VERSION_BODY,
  MockPackConflict, MockPackConflictStrategy, MockPackExportOptions, MockPackExportProgress, MockPackImportOptions,
  MockPackImportProgress, MockPackImportResult, MockPackIssue, MockPackPreparedRecord, MockPackPreviewOptions,
  MockPackPreviewResult, MockPackRecord, MockPackRecordCheck, MockPackSkipped, MockPack,
  assertMockPackEnvelope, emptyMockPackImportResult, mockPackQuotaOf, mockPackVersionOf, pageMockPackIssues,
  prepareMockPackRecord, readMockPackText, redactPackRecord, suggestMockPackRuleName, validateMockPackRecords,
} from '@shared/mock.pack'
import { fingerprintOf } from '../repository/mock.docs'
import type { MockRecordSummary } from '../repository/mock.docs'
import type { MockRecordImportOptions, MockRecordImportResult } from '../repository/mock.repo'
import { mapHarEntries, parseHarEntries, readHarText } from './mock.har'
import { IOC_TYPES } from '../constants'

/**
 * 包侧只依赖仓库的这几把**读**原语：`iterateRecords` 不受列表分页上限约束，
 * 是唯一能读全一个场景所有记录的入口（`listRecords` 会被 MAX_RECORD_PAGE_LIMIT 截断）；
 * `listRecordSummaries` 是预览专用——冲突索引只要 `_id`/`name`/`match.enabled`/指纹，
 * 用 `iterateRecords` 会把每个响应体都拉进内存再丢掉（库内单条上限 2MB）。
 */
export interface MockPackSource {
  listRules(): Promise<ProxyMock.MockRule[]>
  getRule(ruleId: string): Promise<ProxyMock.MockRule>
  countRecords(ruleId?: string): Promise<number>
  iterateRecords(ruleId: string,
    visitor: (record: ProxyMock.MockRecord) => void | Promise<void>,
    pageSize?: number): Promise<void>
  listRecordSummaries(ruleId: string, pageSize?: number): Promise<MockRecordSummary[]>
}

/**
 * 写入路径再多要两把原语：建场景（`save`，`_id` 留空即新建）与批量写记录（`importRecords`，六步齐全的批语义）。
 * 依旧不给 `bulkSave()`：裸 `bulkDocs` 是 R4C-15 就禁掉的那条路，接口里不出现比文档里写一句「别用」更可靠。
 */
export interface MockPackWriteSource extends MockPackSource {
  save(rule: ProxyMock.MockRule): Promise<string>
  importRecords(ruleId: string, records: ProxyMock.MockRecord[],
    options?: MockRecordImportOptions): Promise<MockRecordImportResult>
  /**
   * 回滚用（R4C-19）：新建模式那个场景整批没写进去一条时把壳删掉。
   * 就是 `MockRepo.delete`（`mock.repo.ts:257-270`：`enqueueSave` 串行 + 分页清记录 + `{type:'remove'}` 通知缓存 +
   * 复位 `lastActiveRuleId`），服务层不许自己补任何一步。名字跟着仓库走：`this.mockRepo` 由 IOC 直接注进来的是仓库本体，
   * 这里声明一个仓库没有的方法，编译期发现不了、运行时才炸。
   */
  delete(ruleId: string): Promise<boolean>
}

/**
 * 运行时注入的一组东西，与 `MockPackImportOptions` 分开是有意的：
 * 后者是端点能收的 query（客户端说了不算的语义不进那一层，同 `preserveTimestamps` 不当入参的理由），
 * 取消信号与进度回调只能由持有任务的那一层（`MockPackService` 的单例）递进来。
 */
export interface MockPackImportRuntime {
  signal?: AbortSignal
  /** 每写完一批报一次，转给持有任务的那一层记进度 */
  onBatch?: (written: number, total: number) => void
}

/** 正在进行的那一个导入任务：控制器 + 最后一批的读数，取消与进度都从这一份状态出 */
interface MockPackImportTask {
  controller: AbortController
  written: number
  total: number
}

/** 读侧分片大小：与写侧 MOCK_PACK_WRITE_BATCH 同量级，但两者没有耦合关系 */
const PACK_EXPORT_PAGE_SIZE = 200
/** 落盘缓冲：攒够 1MB 才 write()，既不让千万次小写拖慢磁盘，也不让缓冲吃掉整个包 */
const PACK_WRITE_CHUNK_BYTES = 1024 * 1024

/** 组装的出口：字符串（Web 下载）或文件（桌面端边拼边写），同一套分片循环喂两边 */
export interface MockPackSink {
  write(text: string): Promise<void>
}

export interface MockPackEstimate {
  ruleCount: number
  recordCount: number
  /** 条数超过导入上限：导出仍然放行（本端读得动就该导得出），但 UI 要先给耗时预估 */
  oversized: boolean
}

export interface MockPackMeta {
  ruleCount: number
  recordCount: number
}

export interface MockPackText extends MockPackMeta {
  /** 包文本：Web 分支包成 Blob 下载；桌面分支不走这里，见 `exportMockPackToFile` */
  content: string
}

/** 单场景包拆成的三段：拼回去必须逐字节等于 `assembleMockPack` 的产物，见 `readMockPackSceneParts` */
export interface MockPackSceneParts {
  /** 信封 + 规则头，到 `"records":[` 为止 */
  before: string
  /** 两条右括号：关掉 records 数组与整篇文档 */
  after: string
  /** 逐条记录的 JSON 文本，顺序即包内顺序 */
  records: string[]
}

function toPackRecord(record: ProxyMock.MockRecord, options: MockPackExportOptions): MockPackRecord {
  const packed: MockPackRecord = {
    id: record.id ?? null,
    name: record.name,
    match: record.match,
    response: record.response,
  }
  // url / matchFingerprint / matchInvalid 一律不落包：都是派生值，落包后手改文件
  // 就能造出指纹与 match 不符的记录，绕过导入查重（见 mock.pack.ts 的 MockPackRecord 注释）
  if (options.includeVariants !== false && record.variants?.length) {
    packed.variants = record.variants
    if (record.activeVariantId != null) packed.activeVariantId = record.activeVariantId
  }
  if (options.includeSource !== false && record.source != null) packed.source = record.source
  if (record.createdAt != null) packed.createdAt = record.createdAt
  if (record.updatedAt != null) packed.updatedAt = record.updatedAt
  return redactPackRecord(packed, options.redact !== false)
}

/** 范围解析：非 all 一律按单场景，缺 ruleId 与场景不存在都以错误码回，不返回空包糊弄调用方 */
async function resolveRules(source: MockPackSource, options: MockPackExportOptions) {
  if (options.scope === 'all') return source.listRules()
  const ruleId = options.ruleId ?? null
  if (ruleId == null) throw new MockError('ruleMissing', 'export scope=rule requires ruleId')
  const rule = await source.getRule(ruleId)
  if (rule == null) throw new MockError('ruleMissing', ruleId)
  return [rule]
}

/**
 * 头版本必须在写第一条记录前定下来，而 Body 条件散落在记录里：
 * 先用摘要（只含 match，不含响应体）扫一遍，含有效 Body 条件才升 v3。
 */
async function detectPackVersion(source: MockPackSource, rules: ProxyMock.MockRule[]): Promise<number> {
  for (const rule of rules) {
    const summaries = await source.listRecordSummaries(rule._id)
    if (mockPackVersionOf(summaries) === MOCK_PACK_VERSION_BODY) return MOCK_PACK_VERSION_BODY
  }
  return MOCK_PACK_VERSION
}

/**
 * 组装的唯一一段循环：分片喂给 sink，不在内存里攒整棵对象图。
 * 空场景也会留下 `"records":[]`，否则导入侧无从区分「这个场景是空的」和「这个场景没导出」。
 */
async function writeMockPack(source: MockPackSource, options: MockPackExportOptions,
  sink: MockPackSink, appVersion?: string,
  onProgress?: (p: MockPackExportProgress) => void, stamp = true): Promise<MockPackMeta> {
  const rules = await resolveRules(source, options)
  const version = await detectPackVersion(source, rules)
  // 总数在场景解析完才知道，先报一次 0/N：界面据此决定这轮进度是「N 分之一」还是只有「正在导出」
  onProgress?.({ rulesDone: 0, ruleTotal: rules.length, recordCount: 0 })
  const header: Record<string, unknown> = {
    format: MOCK_PACK_FORMAT,
    version,
  }
  // `stamp` 关掉的是「这份包是哪一刻打的」这一行。本地导出留着它，云备份去掉它：
  // 远端的字节数必须是内容的纯函数，否则每次时间戳都变，「内容未变即跳过」永远不成立。
  // 备份时刻由 manifest 的 `createdAt` 回答（PRD 6.2），不在正文里再放一份会漂移的读数。
  if (stamp) header.exportedAt = Date.now()
  if (appVersion != null) header.appVersion = appVersion

  // 切掉 stringify 的右括号，接着往同一个对象里补数组字段
  await sink.write(`${JSON.stringify(header).slice(0, -1)},"rules":[`)
  let recordCount = 0
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    const ruleHeader = JSON.stringify({
      id: rule._id ?? null,
      name: rule.name ?? '',
      desc: rule.desc ?? '',
      createdAt: rule.createdAt,
      updatedAt: rule.updatedAt,
    })
    if (i > 0) await sink.write(',')
    await sink.write(`${ruleHeader.slice(0, -1)},"records":[`)
    let seen = 0
    await source.iterateRecords(rule._id, async (record) => {
      if (seen++ > 0) await sink.write(',')
      await sink.write(JSON.stringify(toPackRecord(record, options)))
    }, PACK_EXPORT_PAGE_SIZE)
    recordCount += seen
    await sink.write(']}')
    onProgress?.({ rulesDone: i + 1, ruleTotal: rules.length, recordCount })
  }
  await sink.write(']}')
  return { ruleCount: rules.length, recordCount }
}

/**
 * 字符串出口：Web 分支要把包文本交给 Blob 下载，只能整体返回。
 * 峰值下界由出口形态决定，不由分片决定：5,000 条 / 42.7MB 实测收尾活堆 +85.5MB，
 * 与「聚合成对象再 stringify」同档（见技术设计 6.3 三档对照表）——分片省不下最后一次 join 的完整副本。
 * 桌面端因此走 `exportMockPackToFile`。
 */
export async function assembleMockPack(source: MockPackSource, options: MockPackExportOptions,
  appVersion?: string): Promise<MockPackText> {
  const chunks: string[] = []
  const meta = await writeMockPack(source, options, {
    write: async (text) => { chunks.push(text) }
  }, appVersion)
  return { content: chunks.join(''), ...meta }
}

/**
 * 单场景包的部件级出口（S-A3）：`before` + 各条记录 JSON 用逗号相连 + `after` 就是合法包文本，
 * 云通道据此把超限场景切成「每片自己都是一个合法单场景包」（PRD 6.1），而不是按字节把 JSON 劈成两段。
 * 走的是 `writeMockPack` 同一段循环，脱敏、变体、录制来源那些口径因此不可能与本地导出走偏。
 * 只有单场景包能这么切：多场景包的 `after` 里带着「下一个场景」的信封，切不动。
 */
export async function readMockPackSceneParts(source: MockPackSource,
  options: MockPackExportOptions): Promise<MockPackSceneParts> {
  const fragments: string[] = []
  const meta = await writeMockPack(source, { ...options, scope: 'rule' }, {
    write: async (text) => { fragments.push(text) }
  }, undefined, undefined, false)
  if (meta.ruleCount !== 1) throw new MockError('packModeUnsupported', `scenes=${meta.ruleCount}`)
  // 片段顺序由 `writeMockPack` 决定：信封、规则头，然后「逗号 + 记录」交替，最后两个右括号
  const records = fragments.slice(2, -2).filter(text => text !== ',')
  return { before: fragments[0] + fragments[1], after: fragments.slice(-2).join(''), records }
}

/**
 * 落盘出口：分片直接进文件流，攒到 1MB 一次写入并尊重背压，
 * 所以峰值是「一个写缓冲」而不是「整个包」，与包大小无关。
 * 先写 `.part` 再改名：中途失败不会把用户已有的同名文件截成半截。
 */
export async function exportMockPackToFile(filePath: string, source: MockPackSource,
  options: MockPackExportOptions, appVersion?: string,
  onProgress?: (p: MockPackExportProgress) => void): Promise<MockPackMeta> {
  const stagingPath = `${filePath}.part`
  const stream = createWriteStream(stagingPath)
  let buffer = ''
  let failed: Error | null = null
  // 写盘的错误是异步抛的：不接住它，半截文件会被当成导出成功
  stream.on('error', (err) => { failed = err })

  const writeThrough = async (text: string) => {
    if (failed != null) throw failed
    if (stream.write(text)) return
    // 背压时 drain 可能永远不来（磁盘错、句柄已坏），等 error 与 drain 谁先到。
    // 不用 Promise.race([once(drain), once(error)])：先到的一方只摘自己的监听器，
    // 另一方每冲刷一次就留一个悬空 once——几十次后报 MaxListeners，迟到的 error 还会成 unhandled rejection。
    await new Promise<void>((resolve) => {
      const settle = () => {
        stream.off('drain', settle)
        stream.off('error', settle)
        resolve()
      }
      stream.once('drain', settle)
      stream.once('error', settle)
    })
    if (failed != null) throw failed
  }

  const flush = async (force: boolean) => {
    if (buffer.length === 0 || (!force && buffer.length < PACK_WRITE_CHUNK_BYTES)) return
    const pending = buffer
    buffer = ''
    await writeThrough(pending)
  }

  try {
    const meta = await writeMockPack(source, options, {
      write: async (text) => { buffer += text; await flush(false) }
    }, appVersion, onProgress)
    await flush(true)
    if (failed != null) throw failed
    await new Promise<void>((resolve, reject) => {
      // 只等 end 的回调，落盘错误就永远等不到「finish」：导出挂在那里不返回
      stream.once('finish', () => (failed == null ? resolve() : reject(failed)))
      stream.once('error', reject)
      stream.end()
    })
    await rename(stagingPath, filePath)
    return meta
  } catch (err) {
    stream.destroy()
    // Windows 的 open 是异步的：不等 close 就 rm，open 完成后又会把 .part 建回来
    if (!stream.closed) {
      await new Promise<void>((resolve) => stream.once('close', () => resolve()))
    }
    await rm(stagingPath, { force: true })
    throw err
  }
}

export async function estimateMockPack(source: MockPackSource,
  options: MockPackExportOptions): Promise<MockPackEstimate> {
  const rules = await resolveRules(source, options)
  let recordCount = 0
  if (options.scope === 'all') {
    recordCount = await source.countRecords()
  } else {
    for (const rule of rules) recordCount += await source.countRecords(rule._id)
  }
  return { ruleCount: rules.length, recordCount, oversized: recordCount > MOCK_PACK_MAX_RECORDS }
}

/** 归一化之后的记录，外加它的匹配指纹 */
export interface MockPackPrepared extends MockPackPreparedRecord {
  /** 冲突比对（R4C-13/18）要用指纹，而指纹是 `canonicalMatch` 单向导出的派生值：在这里算一次，别到写库那段再算一遍 */
  fingerprint: string
}

/**
 * 三阶段读完一个包的交付物（技术设计 D8）：包级不过整包拒绝，条目级不过只跳那一条，
 * 跳剩的那些再归一化成「库里那种形状」。
 * 定义在主进程侧而不是共享层：它是「编排的产物」，不是包契约的一部分——预览与导入各自只取其中几项。
 */
export interface MockPackRead extends MockPackRecordCheck {
  pack: MockPack
  /** 与 `valid` 同序：坐标一致，明细要能指回包里第几个场景的第几条 */
  prepared: MockPackPrepared[]
  /** 归一化替包补了哪些字段（`packFieldDefaulted`）——是提示不是失败，不与 `issues` 混计数 */
  notes: MockPackIssue[]
}

/**
 * 校验 + 归一化的唯一入口（D8 阶段一～R4C-12）：预览与写入都从这里拿数，包级不过就连一个字符都不往下带。
 * 字节数在这一侧算——`Buffer.byteLength` 只扫不分配，换成 `mock.validation.utf8ByteLength`（它真的
 * 编码一次）就要为 50MB 的包多备一份副本；那个 helper 的量级是 2MB 响应体，不是整包。
 * 上传通道的上限只比这里多 1MB 余量，所以越过 50MB 的包确实能走到这一步，而不是先在传输层断掉。
 */
export function readMockPack(text: string | undefined): MockPackRead {
  return prepareMockPackRead(readMockPackText(text, Buffer.byteLength(text ?? '', 'utf8')))
}

/**
 * 值入口：手里已经有一个包对象时，别再为了走闸门把它序列化成文本。
 * 云恢复逐片校验后合并出来的就是这个形状——旧实现 stringify 一次再交给 `readMockPack` parse 回来，
 * 大包等于凭空多一份整串副本，而两边的校验结果本来就该是同一套。
 * `bytes` 由持有方算（恢复侧用清单声明的体积，同时也是预读时已经用过的那个读数）。
 * 顺序照 `readMockPackText`：先体积、再包级闸门，最后才是条目级。
 */
export function readMockPackValue(pack: MockPack, bytes: number): MockPackRead {
  if (bytes > MOCK_PACK_MAX_FILE_BYTES) throw new MockError('packTooLarge', `bytes=${bytes}`)
  return prepareMockPackRead(assertMockPackEnvelope(pack))
}

/** 阶段二、三（R4C-11/12）的唯一实现：文本入口与值入口在这里汇合，预览与导入都从这里拿数 */
function prepareMockPackRead(pack: MockPack): MockPackRead {
  const check = validateMockPackRecords(pack)
  const prepared = check.valid.map(located => {
    const item = prepareMockPackRecord(located)
    // 阶段二保证了 match 存在（缺它就拿 matchMissing 跳过），所以指纹不必判空
    const match = item.record.match as MockMatchRule
    return { ...item, fingerprint: fingerprintOf(match) }
  })
  const notes: MockPackIssue[] = []
  for (const item of prepared) {
    for (const field of item.defaulted) {
      notes.push({
        code: 'packFieldDefaulted', field,
        ruleIndex: item.ruleIndex, recordIndex: item.recordIndex, recordId: item.record.id ?? undefined,
      })
    }
  }
  return { pack, ...check, prepared, notes }
}

/** 目标场景的冲突索引：一次摘要扫描建两张表，之后每条记录只做两次查表 */
interface MockPackTargetIndex {
  byId: Map<string, MockRecordSummary>
  byFingerprint: Map<string, MockRecordSummary>
}

/** `_id` 全局唯一：只扫包内带 id 的记录，找齐即停，不为一次预览把全库翻两遍 */
async function findRecordIdsInOtherScenes(source: MockPackSource, targetRuleId: string, wanted: Set<string>) {
  const owners = new Map<string, { name?: string; ruleName: string }>()
  for (const rule of await source.listRules()) {
    if (rule._id === targetRuleId) continue
    for (const summary of await source.listRecordSummaries(rule._id, PACK_EXPORT_PAGE_SIZE)) {
      if (wanted.has(summary._id)) owners.set(summary._id, { name: summary.name, ruleName: rule.name ?? rule._id })
    }
    if (owners.size >= wanted.size) break
  }
  return owners
}

async function indexMockPackTarget(source: MockPackSource, ruleId: string): Promise<MockPackTargetIndex> {
  const byId = new Map<string, MockRecordSummary>()
  const byFingerprint = new Map<string, MockRecordSummary>()
  for (const item of await source.listRecordSummaries(ruleId, PACK_EXPORT_PAGE_SIZE)) {
    byId.set(item._id, item)
    // 同指纹在库里本该被 `MockRepo.saveRecord` 的指纹查重挡住，真出现（迁移遗留、历史脏数据）就记第一条：
    // 预览要说的是「会撞上谁」，不是「被撞了几次」
    if (item.matchFingerprint != null && !byFingerprint.has(item.matchFingerprint)) {
      byFingerprint.set(item.matchFingerprint, item)
    }
  }
  return { byId, byFingerprint }
}

/** 包内记录在目标场景里撞到的库内记录：预览要列出「撞了谁」，写入要据此选落点，两边必须是同一次判定 */
interface MockPackClash {
  /** 库里 `_id` 与包内 id 相同的那条——同 ID 换条件、纯重放都从这里出来 */
  sameId: MockRecordSummary | null
  /** 匹配指纹已被库里**另一条**占住（占住者正是本条要更新的那条自己就不算撞） */
  sameFingerprint: MockRecordSummary | null
}

function classifyMockPackClash(index: MockPackTargetIndex, item: MockPackPrepared): MockPackClash {
  const sameId = item.record.id == null ? null : index.byId.get(item.record.id) ?? null
  const owner = index.byFingerprint.get(item.fingerprint)
  return { sameId, sameFingerprint: owner != null && owner._id !== item.record.id ? owner : null }
}

/**
 * 预览（R4C-13 + R4C-20）：把三阶段的产出折算成响应体，全程只读——用的四把原语（`listRules`/`getRule`/
 * `countRecords`/`listRecordSummaries`）里没有一把写得住东西，
 * 「预览不落库」因此是结构事实，不是一句约定。
 *
 * 冲突只在合并模式算：指纹查重在库里就是规则级的（`findByFingerprint(ruleId, …)`），跨场景同指纹合法；
 * **但 `_id` 是全局唯一的**，所以除了目标场景内的同 id，还要扫一遍别的场景——包里带 id 的记录一旦被
 * 别的场景占住，写库必然整批失败，这盏灯必须在预览就亮，不能留到 R4C-15 被 PouchDB 顶回来。
 */
export async function previewMockPack(source: MockPackSource, text: string | undefined,
  options: MockPackPreviewOptions): Promise<MockPackPreviewResult> {
  return previewMockPackRead(source, readMockPack(text), options)
}

/** 预览的值入口：读数已经归一化好，本函数只负责统计与冲突，不碰文本形状 */
async function previewMockPackRead(source: MockPackSource, read: MockPackRead,
  options: MockPackPreviewOptions): Promise<MockPackPreviewResult> {
  const result: MockPackPreviewResult = {
    kind: 'pack',
    packVersion: read.pack.version,
    appVersion: read.pack.appVersion,
    ruleCount: read.pack.rules.length,
    recordCount: read.pack.rules.reduce((sum, it) => sum + it.records.length, 0),
    variantCount: read.prepared.reduce((sum, it) => sum + (it.record.variants?.length ?? 0), 0),
    invalidCount: read.invalidCount,
    conflictCount: 0,
    enabledConflictCount: 0,
    issues: pageMockPackIssues(read.issues),
    issueTotal: read.issues.length,
    conflicts: [],
    notes: pageMockPackIssues(read.notes),
    noteTotal: read.notes.length,
  }
  if (options.mode !== 'merge') {
    // 多场景包不填建议名：一个名字代表不了 N 个场景，逐条对照是 UI 拿 `rules[i].name` 自己做的事
    if (read.pack.rules.length === 1) {
      const rules = await source.listRules()
      result.suggestedRuleName = suggestMockPackRuleName(read.pack.rules[0].name, rules.map(it => it.name))
    }
    return result
  }

  const ruleId = options.targetRuleId ?? null
  if (ruleId == null) throw new MockError('ruleMissing', 'merge preview requires targetRuleId')
  if (await source.getRule(ruleId) == null) throw new MockError('ruleMissing', ruleId)
  // 「库内已有」取仓库的 `countRecords` 而不是摘要扫描的条数：写库前那道复核读的就是这个数，
  // 预览与它同源才不会出现「预览没亮灯、导入却被整批拒」。待写入数按全算新增取上界（跳过与覆盖不新增条目），
  // 所以预览只会提前警告、不会漏报。
  result.quota = mockPackQuotaOf(await source.countRecords(ruleId), read.prepared.length)
  const index = await indexMockPackTarget(source, ruleId)
  const conflicts: MockPackConflict[] = []
  const idsOutsideTarget = new Set<string>()
  for (const item of read.prepared) {
    const existingOf = (existing: MockRecordSummary) => ({
      ruleIndex: item.ruleIndex, recordIndex: item.recordIndex, recordId: item.record.id ?? undefined,
      existingRecordId: existing._id, existingName: existing.name, existingEnabled: isExistingEnabled(existing),
    })
    const clash = classifyMockPackClash(index, item)
    if (clash.sameId != null) conflicts.push({ kind: 'id', ...existingOf(clash.sameId) })
    else if (item.record.id != null) idsOutsideTarget.add(item.record.id)
    if (clash.sameFingerprint != null) conflicts.push({ kind: 'fingerprint', ...existingOf(clash.sameFingerprint) })
  }
  // `_id` 全局唯一：包里带 id 的记录若命中别的场景，写库必然整批失败，预览就把这盏灯点亮
  if (idsOutsideTarget.size > 0) {
    const owners = await findRecordIdsInOtherScenes(source, ruleId, idsOutsideTarget)
    for (const item of read.prepared) {
      const id = item.record.id
      if (id == null) continue
      const owner = owners.get(id)
      if (owner == null) continue
      conflicts.push({
        kind: 'idOtherScene', ruleIndex: item.ruleIndex, recordIndex: item.recordIndex,
        recordId: id, existingRecordId: id, existingName: owner.name, existingRuleName: owner.ruleName,
      })
    }
  }
  result.conflicts = pageMockPackIssues(conflicts)
  result.conflictCount = conflicts.length
  // 覆盖影响面：一条库内记录可能同时被 id 与指纹两条包内记录撞上，按 `_id` 去重才是「会替换几条」
  result.enabledConflictCount = new Set(conflicts
    .filter(it => it.kind !== 'idOtherScene' && it.existingEnabled === true)
    .map(it => it.existingRecordId)).size
  return result
}

/** 合并模式下一条包内记录的落点：`skip` 表示这条根本不碰库 */
type MockPackPlacement =
  | { action: 'write'; record: ProxyMock.MockRecord }
  | { action: 'skip'; reason: MockPackSkipped['reason']; detail: string }

/** 落点改写：`MockRecord.id` 名义上是 `string`，而仓库那条判据看的是「有没有包内 ID」（`!= null`） */
function recordWithId(record: ProxyMock.MockRecord, id: string | null): ProxyMock.MockRecord {
  return { ...record, id: id as string }
}

/** 库里那条此刻在不在生效：判据与 `normalizeMatchRule`（缺省即 true）、`mock.matcher.ts` 同一份，别在这里立第二条标准 */
function isExistingEnabled(existing: MockRecordSummary): boolean {
  return existing.match?.enabled !== false
}

/**
 * 覆盖换的是内容，不是用户在本机拧过的那枚开关。
 * 包里那条的 `match.enabled` 早在阶段三被钉成 `false`（RK6 要的是「导入不许自己启用东西」），
 * 照原样写下去就会变成「一次导入把一条正在生效的记录悄悄停下」——那是 RK6 反过来咬人。
 */
function withExistingEnabled(record: ProxyMock.MockRecord, existing: MockRecordSummary): ProxyMock.MockRecord {
  const match = record.match
  if (match == null || !isExistingEnabled(existing)) return record
  return { ...record, match: { ...match, enabled: true } }
}

/**
 * 三策略 × 冲突象限的落点表（技术设计 D5、PRD 4.4.4）。「算不算撞」只有 `classifyMockPackClash` 一份实现，
 * 这里只决定撞上之后把这条放哪儿——仓库层那句 `findByFingerprint` 查重（`mock.repo.ts:430`）是代码级判据、
 * 不是唯一索引，服务层再算一遍就是两套标准，症状与包校验开第二条标准时一样。
 */
function placeMockPackRecord(item: MockPackPrepared, clash: MockPackClash,
  strategy: MockPackConflictStrategy): MockPackPlacement {
  if (clash.sameId == null && clash.sameFingerprint == null) return { action: 'write', record: item.record }
  if (strategy === 'overwrite') {
    // 指纹优先于 ID：同 ID 那条若留着别的条件，按 ID 覆盖会放行「库里出现两条同指纹」，
    // 而那一对记录此后在编辑器里双双存不下。没有指纹冲突时才按包内 id 精确覆盖（PRD 的那一格）。
    const id = clash.sameFingerprint != null ? clash.sameFingerprint._id : item.record.id
    // 被盖住的那条就是决定落点的那条：指纹占住者优先，其次同 ID 那条——启用位也从它身上取
    const replaced = clash.sameFingerprint ?? clash.sameId!
    return { action: 'write', record: withExistingEnabled(recordWithId(item.record, id), replaced) }
  }
  if (strategy === 'copy') {
    // 复制为新记录：ID 交回仓库那唯一一次分配，撞不撞指纹由它那把查重裁决（撞上了报 duplicate 进 skipped）。
    // 不开「同指纹也硬写一份」这条路——那条路就是在造上面那对存不下的记录。
    return { action: 'write', record: recordWithId(item.record, null) }
  }
  // 其余（含认不出的取值）落回最安全那一档：盖掉库内数据比漏跳几条难发现。路由层已经用
  // `toMockPackConflictStrategy` 收过一次，这里不重复杂化，只是让默认档长在结构上而不是长在调用方自觉上。
  // 纯重放（同 ID 同条件）也照样跳过：AC-R4-04 要的是「已存在的 recordId 不被修改」，
  // 内容一样仍要走一次写库并把 `updatedAt` 顶成现在，只有不动它才叫没改过。
  if (clash.sameId != null) {
    return { action: 'skip', reason: 'packIdCollision', detail: `库里已有同 ID 记录 ${clash.sameId._id}` }
  }
  // 走到这里两条早退都没中，占住指纹的那条必然存在
  return { action: 'skip', reason: 'matchDuplicate', detail: `匹配条件与库内记录 ${clash.sameFingerprint!._id} 相同` }
}

/** 交给仓库的那条记录连同包内坐标：`importRecords` 的 `outcomes[].index` 要靠它指回文件里那一行 */
interface MockPackWriteItem {
  ruleIndex: number
  recordIndex: number
  record: ProxyMock.MockRecord
}

/**
 * 一批写入 + 把仓库的逐条结果折算成响应体。六步齐全的落库只在 `MockRepo.importRecords` 里，
 * 这里不许出现第二次 `bulkDocs`，也不预过滤「大概会撞」的那些条目——那等于把仓库的判据搬到服务层再实现一遍。
 *
 * 返回值是**这一次调用写进库的条数**（新建模式拿它判断这个场景要不要回收，R4C-19）。
 * 整批被拒时仓库抛错、那一批一条没落库，但同一场景若分了几批、前面几批已经写进去了——
 * 所以这个数是「实际写入」，不是「尝试写入」，靠它才能判出「这个场景是不是空壳」。
 */
async function writeMockPackItems(source: MockPackWriteSource, result: MockPackImportResult,
  ruleId: string, items: MockPackWriteItem[], runtime?: MockPackImportRuntime,
  progress?: { offset: number; total: number }): Promise<number> {
  if (items.length === 0) return 0
  const locatedOf = (index: number) => ({
    ruleIndex: items[index].ruleIndex,
    recordIndex: items[index].recordIndex,
    recordId: items[index].record.id ?? undefined
  })
  let outcome: MockRecordImportResult
  try {
    // 时间戳恒注入：两种模式共用同一条优先级（新建取包值、覆盖取库内原值，Q3），
    // 包里没写的条目由 `toRecordDoc` 自己回落 `now`，不需要这里再判一次
    outcome = await source.importRecords(ruleId, items.map(it => it.record), {
      preserveTimestamps: true, signal: runtime?.signal,
      onBatch: (written, total) => {
        // 服务层把一个包里的多个场景累加成同一条进度：分母固定，分子按已完成场景之后累加
        if (progress == null) runtime?.onBatch?.(written, total)
        else runtime?.onBatch?.(progress.offset + written, progress.total)
      }
    })
  } catch (err: any) {
    // 整批被拒（`recordTooMany`、迁移闸门）：抛错那次调用一条都没写。回收与否由调用方看返回值决定（R4C-19）
    const code = err instanceof MockError ? err.code : String(err?.message ?? err)
    for (let index = 0; index < items.length; index++) result.failed.push({ code, ...locatedOf(index) })
    return 0
  }
  // 落库成功的 ID 直接取仓库那两栏；只有 skipped/failed 需要按 `index` 回指包内坐标
  result.created.push(...outcome.created)
  result.updated.push(...outcome.updated)
  for (const it of outcome.outcomes) {
    if (it.status === 'created' || it.status === 'updated') continue
    if (it.status === 'duplicate') {
      result.skipped.push({
        reason: it.reason ?? 'matchDuplicate',
        detail: `库内记录 ${it.id} 已占住同一匹配条件`, ...locatedOf(it.index)
      })
      continue
    }
    result.failed.push({ code: it.reason ?? 'unknown', ...locatedOf(it.index) })
  }
  if (outcome.aborted === true) result.aborted = true
  return outcome.created.length + outcome.updated.length
}

/**
 * 新建模式（D4）：包里几个场景就建几个新场景，名称逐个避开库内名字与本轮已用名字。
 * 「记录 ID 一律重新生成」不用这里做：`importRecords` 只在包内 id 属于**目标场景**时才当更新用，
 * 新建的场景一条都不属于，所以每条都走新分配 `rec_<uuid>`。
 */
async function importMockPackAsNewRules(source: MockPackWriteSource, read: MockPackRead,
  result: MockPackImportResult, runtime?: MockPackImportRuntime) {
  const takenNames = (await source.listRules()).map(it => it.name)
  // 分母在整包范围内固定：多场景包逐场景写入时进度只前进，不按场景重置
  const totalPrepared = read.prepared.length
  let done = 0
  for (let ruleIndex = 0; ruleIndex < read.pack.rules.length; ruleIndex++) {
    const items: MockPackWriteItem[] = read.prepared
      .filter(it => it.ruleIndex === ruleIndex)
      .map(it => ({ ruleIndex: it.ruleIndex, recordIndex: it.recordIndex, record: it.record }))
    // 一条都写不了就不建场景：PRD 4.4.7「全部失败 → 不创建任何记录」。留个空壳等于把库弄脏，
    // 而结果页没有「空场景」这一档可交代。§7 端点表把 `ruleIds` 写成恒有值，以这里为准。
    if (items.length === 0) continue
    const packed = read.pack.rules[ruleIndex]
    const name = suggestMockPackRuleName(packed.name, takenNames)
    if (name !== packed.name) result.nameCollided = true
    takenNames.push(name)
    const rule = new ProxyMock.MockRule()
    rule.name = name
    rule.desc = packed.desc ?? ''
    const ruleId = await source.save(rule)
    // 场景先写记录、写满了才记账：`ruleIds` 是结果页「跳到哪几个场景」的入口，留一个空壳进去
    // 等于让用户点进一个什么都没有的场景。整批被拒（`recordTooMany`、迁移闸门）与取消在首批之前
    // 发生是同一种局面——本场景零写入，那个刚建出来的壳没有理由留下（用户 2026-11-20 裁决）。
    const written = await writeMockPackItems(source, result, ruleId, items, runtime,
      { offset: done, total: totalPrepared })
    done += items.length
    if (written === 0) {
      await source.delete(ruleId)
      continue
    }
    result.ruleIds.push(ruleId)
  }
}

/**
 * 合并模式：全部写进目标场景，逐条按策略定落点。
 * 冲突只在目标场景内比——指纹查重在库里就是规则级的，跨场景同指纹合法（与预览同一判据）。
 */
async function importMockPackIntoRule(source: MockPackWriteSource, read: MockPackRead,
  result: MockPackImportResult, targetRuleId: string | null | undefined,
  strategy: MockPackConflictStrategy, runtime?: MockPackImportRuntime) {
  if (targetRuleId == null || targetRuleId === '') {
    throw new MockError('ruleMissing', 'merge import requires targetRuleId')
  }
  if (await source.getRule(targetRuleId) == null) throw new MockError('ruleMissing', targetRuleId)
  const index = await indexMockPackTarget(source, targetRuleId)
  const items: MockPackWriteItem[] = []
  for (const prepared of read.prepared) {
    const placement = placeMockPackRecord(prepared, classifyMockPackClash(index, prepared), strategy)
    if (placement.action === 'skip') {
      result.skipped.push({
        ruleIndex: prepared.ruleIndex, recordIndex: prepared.recordIndex,
        recordId: prepared.record.id ?? undefined, reason: placement.reason, detail: placement.detail
      })
      continue
    }
    items.push({
      ruleIndex: prepared.ruleIndex, recordIndex: prepared.recordIndex, record: placement.record
    })
  }
  result.ruleIds.push(targetRuleId)
  await writeMockPackItems(source, result, targetRuleId, items, runtime, { offset: 0, total: items.length })
}

/**
 * 导入（R4C-18）：预览那套只读判定接上写库。包级闸门仍跑在任何 `save`/`importRecords` 之前，
 * 「拒绝即零写入」靠这一步的位置保证。
 * 导入的记录一律不自动启用（阶段三在 `prepareMockPackRecord` 里把 `match.enabled` 钉成 `false`，
 * 风险表 RK6），所以 `enabled` 恒为 `false`，UI 必须显式提示「已导入但未启用」。
 * 唯一的例外在合并·覆盖那一格：库里原本在生效的那条**沿用它自己的启用位**（`withExistingEnabled`），
 * 那是继承不是启用——这次点击没有把任何一条原本停用的记录打开，所以这句契约仍然成立。
 *
 * `runtime`（R4C-19）不进 `MockPackImportOptions`：那个类型是端点能收的 query，
 * `AbortSignal` 与回调序列化不过去，也不该由客户端指定。
 */
export async function importMockPack(source: MockPackWriteSource, text: string | undefined,
  options: MockPackImportOptions, runtime?: MockPackImportRuntime): Promise<MockPackImportResult> {
  return importMockPackRead(source, readMockPack(text), options, runtime)
}

/** 导入的值入口：预览与导入共用 `MockPackRead`，这里只做落库编排 */
async function importMockPackRead(source: MockPackWriteSource, read: MockPackRead,
  options: MockPackImportOptions, runtime?: MockPackImportRuntime): Promise<MockPackImportResult> {
  const result: MockPackImportResult = {
    ...emptyMockPackImportResult(options.mode),
    invalid: pageMockPackIssues(read.issues),
    invalidTotal: read.invalidCount,
  }
  if (options.mode === 'merge') {
    await importMockPackIntoRule(source, read, result, options.targetRuleId,
      options.conflict ?? 'skip', runtime)
  } else {
    await importMockPackAsNewRules(source, read, result, runtime)
  }
  // 「已成功保留」（PRD 4.4.4 结果页三态）：既有失败又有写入才算部分成功。
  // 取消走 `aborted` 那一栏，跟 `partial` 分开：取消在首批之前发生时 `partial` 为假、`aborted` 为真，
  // 两者混成一个布尔就没法交代「一条都没写」和「写了一半被你停住」是两回事
  result.partial = result.failed.length > 0 && (result.created.length + result.updated.length) > 0
  return result
}

/** HAR 专用入口参数（R4C-35）：`analyzedAt` 不在 `MockPackImportOptions` 里——那是端点能收的 query，而派生时间戳由服务层注入（同 `runtime` 不进 query 的理由） */
export interface MockPackHarImportOptions extends MockPackImportOptions {
  analyzedAt?: number
}

export interface MockPackHarBuild {
  /** 交给既有包链路的包文本：一个 HAR 文件就是一个单场景包 */
  packText: string
  /** 映射进包的条数，= `MockPack.rules[0].records.length`：调用方据此判「一条都没映射出来」，不必解析自己拼的包 */
  recordCount: number
  /** HAR 侧丢掉的条目（解析层与映射层两道跳过的合计），按文件 entry 下标升序 */
  skipped: MockPackSkipped[]
}

/**
 * 场景名缺失时的回落（PRD 4.4.5「场景名取文件名」只有选文件那一侧知道文件名）。
 * 用中性串而不是中文「未命名场景」：主进程里没有 i18n，写死一个中文名等于把渲染层的文案标准搬进不该有文案的地方。
 * 也比留空好——空名场景在列表里读成一格空白，用户分不清「没名字」和「名字被自己改没了」。
 */
const HAR_FALLBACK_SCENE_NAME = 'HAR'

/**
 * HAR → 规则包文本（R4C-35）：映射层交出的已经是 `MockPackRecord`，这里只做「装成一个场景」，
 * 之后的条目校验（R4C-11）、归一化（R4C-12）、时间戳（R4C-16）、写库（R4C-18）、上限复核（R4C-20）
 * 全部沿用 `importMockPack` 那条链路，一件不重写。
 *
 * 代价是多序列化一次包文本（50MB 级 HAR 多一份副本）。选择序列化而不是绕过阶段一：
 * 两种文件形态共用同一道包级闸门，比给 HAR 单写一套校验便宜，也让「HAR 走的是包链路」这句话可测。
 * `appVersion` / `exportedAt` 不填——那份文本从没经过导出，填了就是给它编一个来源版本。
 */
export function buildMockPackFromHar(text: string | undefined,
  options?: { sceneName?: string | null, includeStatic?: boolean, analyzedAt?: number }): MockPackHarBuild {
  const doc = readHarText(text, Buffer.byteLength(text ?? '', 'utf8'))
  const parsed = parseHarEntries(doc.entries)
  const mapped = mapHarEntries(parsed.entries, {
    includeStatic: options?.includeStatic === true,
    analyzedAt: options?.analyzedAt,
  })
  const name = String(options?.sceneName ?? '').trim() || HAR_FALLBACK_SCENE_NAME
  const pack: MockPack = {
    format: MOCK_PACK_FORMAT,
    version: MOCK_PACK_VERSION,
    rules: [{ name, records: mapped.records.map(it => it.record) }],
  }
  return {
    packText: JSON.stringify(pack),
    recordCount: mapped.records.length,
    // 两层跳过各数各的（R4C-24），合并后仍按下标升序：解析层跳的是「这条不是有效响应」，映射层跳的是「这条不要」，
    // 但用户在文件里找的是同一把尺——文件下标
    skipped: [...parsed.skipped, ...mapped.skipped]
      .sort((a, b) => a.entryIndex - b.entryIndex)
      .map(it => ({ entryIndex: it.entryIndex, reason: it.reason, detail: it.detail })),
  }
}

/**
 * HAR 导入（R4C-35）：先过 `readHarText` 的信封与分派（选错端点时 detail 直接说破对方形状），
 * 再把映射结果送进既有包链路。
 *
 * 一条都没映射出来时不回 `packEmpty`：那个码说的是「这个文件里没有条目」，而这里的文件有条目、只是全被跳过了，
 * 原因和条数都在 `skipped` 里。所以这一步在碰到任何库原语之前直接回空结果 + 跳过明细，
 * 结果页拿到的是「导入 0 条、跳过 N 条（每条为什么）」。
 */
export async function importHarPack(source: MockPackWriteSource, text: string | undefined,
  options: MockPackHarImportOptions, runtime?: MockPackImportRuntime): Promise<MockPackImportResult> {
  const build = buildMockPackFromHar(text, {
    sceneName: options.sceneName,
    includeStatic: options.includeStatic,
    analyzedAt: options.analyzedAt ?? Date.now(),
  })
  if (build.recordCount === 0) {
    return { ...emptyMockPackImportResult(options.mode), skipped: build.skipped }
  }
  const result = await importMockPack(source, build.packText, options, runtime)
  // HAR 层的跳过排在前面：它们比包内坐标更早发生（那些条目压根没进包），两组用的也不是同一把尺
  result.skipped = [...build.skipped, ...result.skipped]
  return result
}

@injectable()
export class MockPackService {

  @inject(IOC_TYPES.MockRepo)
  private mockRepo: MockPackWriteSource

  /** 同时只跑一个导入（R4C-19）；`import()` 进门前判空、`finally` 里交还，取消与进度都读它 */
  private importTask: MockPackImportTask | null = null

  /** 备份开始前先问一句：导入写库期间读到的会是半成品 */
  isImporting(): boolean {
    return this.importTask != null
  }

  // 预统计没有调用方，是刻意留的：技术设计 5.3 原写「>5,000 显示耗时预估」，但预估要把全库数一遍，
  // 比实测 283ms 的写盘还贵；条数改由落盘回执给出。若将来要做真正的耗时预估，别接回这里。
  async estimate(options: MockPackExportOptions) {
    return estimateMockPack(this.mockRepo, options)
  }

  async export(options: MockPackExportOptions) {
    return assembleMockPack(this.mockRepo, options, app.getVersion())
  }

  /** 桌面端出口：包文本直接进文件，不经过渲染进程（几十 MB 走 IPC 会被克隆两遍） */
  async exportToFile(filePath: string, options: MockPackExportOptions,
    onProgress?: (p: MockPackExportProgress) => void) {
    return exportMockPackToFile(filePath, this.mockRepo, options, app.getVersion(), onProgress)
  }

  /**
   * 三阶段（D8）：包级不过整包拒绝，条目级不过只跳过那一条、其余继续，剩下的归一化成库内形状。
   * 这里没有 `this.mockRepo` 是刻意的——坏包在碰到任何库原语之前就该被拒，「零写入」由这一步的位置保证，
   * 不靠后面的写库代码自觉。「库内已有 + 待写入」的上限复核要读库，属 R4C-14 写库前的那一步。
   */
  readPack(text: string | undefined) {
    return readMockPack(text)
  }

  /** 预览（R4C-13）：只读，统计 + 冲突 + 建议名；写库与上限复核属 R4C-15 */
  async preview(text: string | undefined, options: MockPackPreviewOptions) {
    return previewMockPack(this.mockRepo, text, options)
  }

  /** 已经过包闸门的读数直接预览：云恢复合并出的包对象不必再序列化成文本往返一次 */
  async previewRead(read: MockPackRead, options: MockPackPreviewOptions) {
    return previewMockPackRead(this.mockRepo, read, options)
  }

  /**
   * 导入（R4C-18）：真正写库。冲突三策略的落点在 `importMockPack`，上限复核沿用仓库那一句 `recordTooMany`。
   * 「库内已有 + 待写入」的**提示**要提前到预览给，那是 R4C-20；这里只保证写得下才写。
   */
  async import(text: string | undefined, options: MockPackImportOptions) {
    return this.withImportTask(runtime => importMockPack(this.mockRepo, text, options, runtime))
  }

  /** 读数入口的导入：与文本入口共用同一个任务槽，云恢复因此也在「与导入互斥」那把锁里面 */
  async importRead(read: MockPackRead, options: MockPackImportOptions) {
    return this.withImportTask(runtime => importMockPackRead(this.mockRepo, read, options, runtime))
  }

  /**
   * HAR 导入（R4C-35）：映射结果装成单场景包之后走 `import` 同一条链路。
   * 与规则包共用那个任务槽是刻意的——两条入口并发跑会各自复核一遍「库内已有 + 待写入」都合法、
   * 合起来把场景推过拒绝档，而取消与进度只能有一个「当前任务」。
   */
  async importHar(text: string | undefined, options: MockPackHarImportOptions) {
    return this.withImportTask(runtime => importHarPack(this.mockRepo, text, options, runtime))
  }

  /**
   * 单例闸门（R4C-19）：同时只让一个导入在跑，规则包与 HAR 两个入口都从这里过。
   * 形态抄 `update.runner.ts:25-39` 的模块级 `AbortController`，但重复请求不学它静默忽略：
   * 更新那条没人盯着，导入这条是用户按下按钮等结果的，挂住不返回比报错难交代。
   */
  private async withImportTask(run: (runtime: MockPackImportRuntime) => Promise<MockPackImportResult>) {
    if (this.importTask != null) throw new MockError('packImportInProgress')
    const task: MockPackImportTask = { controller: new AbortController(), written: 0, total: 0 }
    this.importTask = task
    try {
      return await run({
        signal: task.controller.signal,
        onBatch: (written, total) => {
          task.written = written
          task.total = total
        }
      })
    } finally {
      this.importTask = null
    }
  }

  /** 取消在批与批之间生效：已写进去的一条不动，没写的逐条报 `packWriteAborted`。返回这次到底有没有任务可取消 */
  cancelImport(): boolean {
    const task = this.importTask
    if (task == null) return false
    task.controller.abort()
    return true
  }

  /**
   * 进度读数（R4C-19）：`written`/`total` 是**整次导入**的累计条数，一个包里的多个场景共用一个分母。
   * 渲染层按 `running` 决定轮询起止，按 `written / total` 显示百分比；批次口径已在服务层折算成条数。
   */
  getImportProgress(): MockPackImportProgress {
    const task = this.importTask
    if (task == null) return { running: false, written: 0, total: 0 }
    return { running: true, written: task.written, total: task.total }
  }
}
