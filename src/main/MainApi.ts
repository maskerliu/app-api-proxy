import { ipcRenderer } from 'electron'
import type { LocalServerConfig } from '@shared/base.models'
import type {
  MockPackExportOptions, MockPackExportProgress, MockPackImportOptions, MockPackImportResult,
  MockPackPreviewOptions, MockPackPreviewResult,
} from '@shared/mock.pack'
import type {
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult, MockShareCheckResult,
  MockShareRemoteOverview,
} from '@shared/mock.share'
import type { MockShareCredentialInput, MockShareCredentialState } from '@shared/mock.share.credential'
import {
  ClearAppDataResult, IMainAPI, MAIN_API_CMD, MainCallResult, SaveFileResult, SaveMockPackResult, SelectSavePathResult,
} from '@shared/ipc.api'

let downloadUpdateListener: ((event: any, ...args: any[]) => void) | null = null
let exportPackProgressListener: ((event: any, ...args: any[]) => void) | null = null
let shareProgressListener: ((event: any, ...args: any[]) => void) | null = null
let networkChangedListener: ((event: any, config: LocalServerConfig) => void) | null = null

type OpenListener = (event: any) => void
const openListeners: Record<string, OpenListener> = {}

// 托盘菜单会反复触发，不能用 once（第一次点完监听就没了）；返回注销函数供组件卸载时调用
function onOpenCommand(cmd: string, callback: any): () => void {
  const previous = openListeners[cmd]
  if (previous != null) ipcRenderer.removeListener(cmd, previous)
  const listener: OpenListener = () => callback()
  openListeners[cmd] = listener
  ipcRenderer.on(cmd, listener)
  return () => {
    if (openListeners[cmd] !== listener) return
    ipcRenderer.removeListener(cmd, listener)
    delete openListeners[cmd]
  }
}

const mainApi: IMainAPI = {
  relaunch() {
    ipcRenderer.invoke(MAIN_API_CMD.Relaunch)
  },
  async selectFile(callback?: Function): Promise<string | undefined> {
    const result = await ipcRenderer.invoke(MAIN_API_CMD.SelectFile)
    callback?.(result)
    return result
  },
  async selectFolder(callback?: Function): Promise<string | undefined> {
    const result = await ipcRenderer.invoke(MAIN_API_CMD.SelectFolder)
    callback?.(result)
    return result
  },
  openFolder(path: string) {
    ipcRenderer.invoke(MAIN_API_CMD.OpenFolder, path)
  },
  openExternal(url: string) {
    ipcRenderer.invoke(MAIN_API_CMD.OpenExternal, url)
  },
  async saveFile(title: string, fileName: string, file: string | ArrayBuffer, silent: boolean = false): Promise<SaveFileResult> {
    return ipcRenderer.invoke(MAIN_API_CMD.SaveFileAs, title, fileName, file, silent)
  },
  async selectSavePath(title: string, fileName: string): Promise<SelectSavePathResult> {
    return ipcRenderer.invoke(MAIN_API_CMD.SelectSavePath, title, fileName)
  },
  async exportMockPack(filePath: string, options: MockPackExportOptions): Promise<SaveMockPackResult> {
    return ipcRenderer.invoke(MAIN_API_CMD.ExportMockPack, filePath, options)
  },
  async mockShareCheck(): Promise<MainCallResult<MockShareCheckResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareCheck)
  },
  async mockShareEstimate(): Promise<MainCallResult<MockShareBackupEstimate>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareEstimate)
  },
  async mockShareBackup(): Promise<MainCallResult<MockShareBackupResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareBackup)
  },
  async mockShareCancel(): Promise<boolean> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareCancel)
  },
  async mockShareOverview(): Promise<MainCallResult<MockShareRemoteOverview>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareOverview)
  },
  async mockSharePreview(keys: string[], options: MockPackPreviewOptions): Promise<MainCallResult<MockPackPreviewResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockSharePreview, keys, options)
  },
  async mockShareImport(keys: string[], options: MockPackImportOptions): Promise<MainCallResult<MockPackImportResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareImport, keys, options)
  },
  async mockSharePreviewUrl(url: string, options: MockPackPreviewOptions): Promise<MainCallResult<MockPackPreviewResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockSharePreviewUrl, url, options)
  },
  async mockShareImportUrl(url: string, options: MockPackImportOptions): Promise<MainCallResult<MockPackImportResult>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareImportUrl, url, options)
  },
  async mockShareSetCredential(input: MockShareCredentialInput): Promise<MainCallResult<MockShareCredentialState>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareSetCredential, input)
  },
  async mockShareClearCredential(channel: 'webdav' | 's3'): Promise<MainCallResult<MockShareCredentialState>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareClearCredential, channel)
  },
  async mockShareCredentialState(channel: 'webdav' | 's3'): Promise<MainCallResult<MockShareCredentialState>> {
    return ipcRenderer.invoke(MAIN_API_CMD.MockShareCredentialState, channel)
  },
  openDevTools(...args: any) {
    ipcRenderer.invoke(MAIN_API_CMD.OpenDevTools, args)
  },
  updateBizConfig(...args: any): Promise<LocalServerConfig> {
    return ipcRenderer.invoke(MAIN_API_CMD.UpdateBizConfig, ...args)
  },
  downloadUpdate(newVersion: any) {
    ipcRenderer.invoke(MAIN_API_CMD.DownloadUpdate, newVersion)
      .catch(err => console.error('downloadUpdate failed:', err))
  },

  cancelUpdate() {
    ipcRenderer.invoke(MAIN_API_CMD.CancelUpdate)
  },

  clearAppData(): Promise<ClearAppDataResult> {
    return ipcRenderer.invoke(MAIN_API_CMD.ClearAppData)
  },

  writeClipboard(text: string): Promise<void> {
    return ipcRenderer.invoke(MAIN_API_CMD.WriteClipboard, text)
  },

  getBizConfig(callback: (result: LocalServerConfig) => void) {
    ipcRenderer.invoke(MAIN_API_CMD.GetBizConfig)
      .then((result: LocalServerConfig) => callback(result))
      .catch(err => console.error('getBizConfig failed:', err))
  },

  onNetworkChanged(callback: (config: LocalServerConfig) => void): () => void {
    if (networkChangedListener != null) ipcRenderer.removeListener(MAIN_API_CMD.NetworkChanged, networkChangedListener)
    networkChangedListener = (_, config: LocalServerConfig) => callback(config)
    ipcRenderer.on(MAIN_API_CMD.NetworkChanged, networkChangedListener)
    return () => {
      if (networkChangedListener == null) return
      ipcRenderer.removeListener(MAIN_API_CMD.NetworkChanged, networkChangedListener)
      networkChangedListener = null
    }
  },

  setAppTheme(theme: ('system' | 'light' | 'dark')) {
    ipcRenderer.invoke(MAIN_API_CMD.SetAppTheme, theme)
  },

  setAppLanguage(lang: string) {
    ipcRenderer.invoke(MAIN_API_CMD.SetAppLanguage, lang)
  },

  setTitleBarDim(dim: number) {
    ipcRenderer.invoke(MAIN_API_CMD.SetTitleBarDim, dim)
  },

  onOpenMockRuleMgr(callback: any): () => void {
    return onOpenCommand(MAIN_API_CMD.OpenMockRuleMgr, callback)
  },

  onOpenSettings(callback: any): () => void {
    return onOpenCommand(MAIN_API_CMD.OpenSettings, callback)
  },

  onOpenOnboarding(callback: any): () => void {
    return onOpenCommand(MAIN_API_CMD.OpenOnboarding, callback)
  },

  onDownloadUpdate(callback: (...args: any) => void) {
    if (downloadUpdateListener != null) ipcRenderer.removeListener(MAIN_API_CMD.DownloadUpdate, downloadUpdateListener)
    downloadUpdateListener = (_, ...args: any) => callback(...args)
    ipcRenderer.on(MAIN_API_CMD.DownloadUpdate, downloadUpdateListener)
  },

  offDownloadUpdate() {
    if (downloadUpdateListener != null) {
      ipcRenderer.removeListener(MAIN_API_CMD.DownloadUpdate, downloadUpdateListener)
      downloadUpdateListener = null
    }
  },

  onExportPackProgress(callback: (progress?: MockPackExportProgress) => void) {
    if (exportPackProgressListener != null) ipcRenderer.removeListener(MAIN_API_CMD.ExportPackProgress, exportPackProgressListener)
    exportPackProgressListener = (_, progress: MockPackExportProgress) => callback(progress)
    ipcRenderer.on(MAIN_API_CMD.ExportPackProgress, exportPackProgressListener)
  },

  offExportPackProgress() {
    if (exportPackProgressListener != null) {
      ipcRenderer.removeListener(MAIN_API_CMD.ExportPackProgress, exportPackProgressListener)
      exportPackProgressListener = null
    }
  },

  onMockShareProgress(callback: (progress?: MockShareBackupProgress) => void) {
    if (shareProgressListener != null) ipcRenderer.removeListener(MAIN_API_CMD.MockShareProgress, shareProgressListener)
    shareProgressListener = (_, progress: MockShareBackupProgress) => callback(progress)
    ipcRenderer.on(MAIN_API_CMD.MockShareProgress, shareProgressListener)
  },

  offMockShareProgress() {
    if (shareProgressListener != null) {
      ipcRenderer.removeListener(MAIN_API_CMD.MockShareProgress, shareProgressListener)
      shareProgressListener = null
    }
  },
}

export default mainApi
