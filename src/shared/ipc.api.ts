import type { LocalServerConfig } from "./base.models"
import type {
  MockPackExportOptions, MockPackExportProgress, MockPackImportOptions, MockPackImportResult,
  MockPackPreviewOptions, MockPackPreviewResult,
} from './mock.pack'
import type {
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult, MockShareCheckResult,
  MockShareRemoteOverview,
} from './mock.share'
import type { MockShareCredentialInput, MockShareCredentialState } from './mock.share.credential'

export const MAIN_API_CMD = {
  Relaunch: 'relaunch',
  SelectFile: 'selectFile',
  SelectFolder: 'selectFolder',
  OpenFolder: 'openFolder',
  OpenExternal: 'openExternal',
  SaveFileAs: 'saveFile',
  SelectSavePath: 'selectSavePath',
  ExportMockPack: 'exportMockPack',
  ExportPackProgress: 'exportPackProgress',
  MockShareCheck: 'mockShareCheck',
  MockShareEstimate: 'mockShareEstimate',
  MockShareBackup: 'mockShareBackup',
  MockShareCancel: 'mockShareCancel',
  MockShareProgress: 'mockShareProgress',
  MockShareOverview: 'mockShareOverview',
  MockSharePreview: 'mockSharePreview',
  MockShareImport: 'mockShareImport',
  MockSharePreviewUrl: 'mockSharePreviewUrl',
  MockShareImportUrl: 'mockShareImportUrl',
  MockShareSetCredential: 'mockShareSetCredential',
  MockShareClearCredential: 'mockShareClearCredential',
  MockShareCredentialState: 'mockShareCredentialState',
  OpenDevTools: 'openDevTools',
  OpenMockRuleMgr: 'openMockRuleMgr',
  OpenSettings: 'openSettings',
  OpenOnboarding: 'openOnboarding',
  GetBizConfig: 'getBizConfig',
  UpdateBizConfig: 'updateBizConfig',
  NetworkChanged: 'networkChanged',
  SetAppTheme: 'setAppTheme',
  SetAppLanguage: 'setAppLanguage',
  SetTitleBarDim: 'setTitleBarDim',
  DownloadUpdate: 'downloadUpdate',
  CancelUpdate: 'cancelUpdate',
  ClearAppData: 'clearAppData',
  WriteClipboard: 'writeClipboard'
}

/**
 * @public
 * 主进程直调的回执。错误码必须自己带上：structured clone 只搬 `Error` 的 name/message/stack，
 * `MockError.code` 上了 IPC 就没了，而界面文案（`mock.share.*`）正是按码取的——
 * 只回一句 message 等于把 C5「不许统一成『同步失败』」在传输那一层抹平。
 */
export interface MainCallResult<T> {
  status: 'ok' | 'canceled' | 'failed'
  data?: T
  code?: string
  detail?: string
}

/**
 * @public
 * 落盘结果三态：用户取消不是失败。合成一个布尔会让 UI 在取消后弹「导出失败」。
 */
export interface SaveFileResult {
  status: 'saved' | 'canceled' | 'failed'
  filePath?: string
  error?: string
}

/**
 * @public
 * 只弹保存框拿路径，不写任何字节。导出必须走这一步再加 `exportMockPack`：
 * 合成一把 `saveFile(data)` 就等于把几十 MB 的包文本经 structured clone 搬进渲染进程再搬回来，
 * 内存峰值下界仍是包体积（见技术设计 6.3 基准）。
 */
export interface SelectSavePathResult {
  status: 'selected' | 'canceled'
  filePath?: string
}

/**
 * @public
 * 清除本机用户数据的回执。返回 ok 只代表重启标记已写入并已安排重启；
 * 真正的文件删除发生在下一次启动，失败项只记主进程日志，不再跨重启回传。
 */
export interface ClearAppDataResult {
  status: 'ok' | 'failed'
  detail?: string
}

/**
 * @public
 * 落盘回执带条数：UI 据此提示「已导出 N 条」，并在超过 `MOCK_PACK_MAX_RECORDS` 时说明
 * 这份包本程序读得动、导入侧却会整包拒绝。
 */
export interface SaveMockPackResult extends SaveFileResult {
  ruleCount?: number
  recordCount?: number
}

export interface IMainAPI {

  relaunch(): void

  selectFile(callback?: (result?: string) => void): Promise<string | undefined>

  selectFolder(callback?: (result?: string) => void): Promise<string | undefined>

  /**
   * Mock 云共享（v1.3 Phase A）的桌面端入口。全部走主进程直调，不进 8884 那两个 multipart 端点：
   * 那两个端点收的是文件，而这里的失败归因空间（配置 / 网络 / 权限 / 内容 / 写 / 上限）比本地导入大一整截。
   * 备份正文与恢复正文都不经渲染进程——和导出同一个理由，几十 MB 经 IPC 会被克隆两遍。
   *
   * 「读取并预览」与「导入」各读一次远端：中间隔着用户点确认，快照留在这儿就等于把
   * 「远端此刻有什么」这句话改成「刚才那一刻有什么」。
   */
  mockShareCheck(): Promise<MainCallResult<MockShareCheckResult>>

  mockShareEstimate(): Promise<MainCallResult<MockShareBackupEstimate>>

  mockShareBackup(): Promise<MainCallResult<MockShareBackupResult>>

  mockShareCancel(): Promise<boolean>

  mockShareOverview(): Promise<MainCallResult<MockShareRemoteOverview>>

  mockSharePreview(keys: string[], options: MockPackPreviewOptions): Promise<MainCallResult<MockPackPreviewResult>>

  mockShareImport(keys: string[], options: MockPackImportOptions): Promise<MainCallResult<MockPackImportResult>>

  /**
   * 从 URL 导入：订阅退役后的只读导入源。
   *
   * 这两条刻意不经过 `mockShare` 的通道装配：地址不是“当前备份位置”，导入也不该要求先开备份开关。
   * 闸门与解析仍复用 `readShareUrlPack` 与 M03 的预览/导入，不另造第二条读包路径。
   */
  mockSharePreviewUrl(url: string, options: MockPackPreviewOptions): Promise<MainCallResult<MockPackPreviewResult>>

  mockShareImportUrl(url: string, options: MockPackImportOptions): Promise<MainCallResult<MockPackImportResult>>

  /**
   * 云共享凭据（Phase B / S-B1；S3 档同构）。三条命令的方向是刻意的：**口令只进不出**。
   *
   * 读方向（`mockShareCredentialState`）的返回类型里根本没有放口令的字段，所以「不许把口令搬回渲染进程」
   * 不靠纪律而靠类型挡住；`secret`/`secretAccessKey` 传空串表示保持原值，界面因此能在只改地址的场景下不逼用户重输。
   * `clear` 与 `state` 都带通道参数：两档凭据分文件存，换档不该清掉另一档。
   * 这三条也不走 8884 那两个 multipart 端点，理由与 Phase A 那八个命令相同（PRD §6.3）。
   */
  mockShareSetCredential(input: MockShareCredentialInput): Promise<MainCallResult<MockShareCredentialState>>

  mockShareClearCredential(channel: 'webdav' | 's3'): Promise<MainCallResult<MockShareCredentialState>>

  mockShareCredentialState(channel: 'webdav' | 's3'): Promise<MainCallResult<MockShareCredentialState>>

  onMockShareProgress(callback: (progress?: MockShareBackupProgress) => void): void

  offMockShareProgress(): void

  openFolder(path: string): void

  /** 用系统默认浏览器打开 http/https 页面（设置页跳转埋点规则服务） */
  openExternal(url: string): void

  saveFile(title: string, fileName: string, file: string | ArrayBuffer, silent?: boolean): Promise<SaveFileResult>

  selectSavePath(title: string, fileName: string): Promise<SelectSavePathResult>

  exportMockPack(filePath: string, options: MockPackExportOptions): Promise<SaveMockPackResult>

  openDevTools(...args: any): void

  updateBizConfig(...args: any): Promise<LocalServerConfig>

  writeClipboard(text: string): Promise<void>

  downloadUpdate(...args: any): void

  cancelUpdate(): void

  /** 写重启标记并重启；下次启动删除本机全部用户数据，回到首次启动。 */
  clearAppData(): Promise<ClearAppDataResult>

  onOpenMockRuleMgr(callback: any): () => void

  onOpenSettings(callback: any): () => void

  onOpenOnboarding(callback: any): () => void

  getBizConfig(callback: (result: LocalServerConfig) => void): void

  /**
   * 主进程检测到网卡变化后推来刷新后的配置。地址快照是启动时取的，换网后二维码、设置页下拉与
   * 渲染层自己的请求域名都停在旧地址上，不推就只能等下次启动。返回注销函数供组件卸载时调用。
   */
  onNetworkChanged(callback: (config: LocalServerConfig) => void): () => void

  setAppTheme(theme: ('system' | 'light' | 'dark')): void

  /** 把界面语言同步给主进程，托盘菜单跟着换文案 */
  setAppLanguage(lang: string): void

  /**
   * 弹框遮罩的等效不透明度（0~1，0 表示没有遮罩）。Windows 的窗口控制按钮由系统绘制在网页之上，
   * 覆盖层底色做成近乎全透明后遮罩本身就能透上去，这里推连续值只为让主进程判断浅色主题下
   * 黑图标何时翻白——遮罩压到过半时黑图标会糊进暗底。收连续值，不做布尔翻转。
   */
  setTitleBarDim(dim: number): void

  onDownloadUpdate(callback: any): void

  offDownloadUpdate(): void

  /**
   * 导出进度推送：桌面端的导出是主进程边拼边写，渲染层手里没有字节，
   * 不推就只能在对话框上挂一个和进度无关的转圈（本仓库明确不用 toast 承载进度）。
   */
  onExportPackProgress(callback: (progress?: MockPackExportProgress) => void): void

  offExportPackProgress(): void
}
