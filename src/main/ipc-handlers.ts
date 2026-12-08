import { spawn } from 'child_process'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import type { OpenDialogOptions } from 'electron'
import fse from 'fs-extra'
import os from 'os'
import path from 'path'
import type { Version } from '@shared/base.models'
import type {
  MockPackExportOptions, MockPackImportOptions, MockPackPreviewOptions,
} from '@shared/mock.pack'
import { MockError } from '@shared/mock.errors'
import { MAIN_API_CMD, ClearAppDataResult, MainCallResult, SaveFileResult, SaveMockPackResult, SelectSavePathResult } from '@shared/ipc.api'
import { bizContainer } from './IocContainer'
import { IOC_TYPES, TITLE_BAR_DARK, TITLE_BAR_LIGHT, USER_DATA_DIR } from './constants'
import type { MockPackService } from './service/mock.pack.service'
import type { MockShareService } from './service/mock.share.service'
import type { MockShareCredentialInput } from '@shared/mock.share.credential'
import type { MockShareCredentialStore } from './service/mock.share.credential'
import { cancelUpdate, runUpdate } from './update.runner'
import { getAppWindow } from './misc/utils'
import { saveDialogOptions, toSaveFileName } from './misc/save-path'
import { relaunchApp, scheduleDataClear } from './misc/data-maintenance'

// showSaveDialog 的窗口参数不接受 null：没有焦点窗口时改用无父窗口那个重载
async function showSaveDialog(options: ReturnType<typeof saveDialogOptions>) {
  const win = BrowserWindow.getFocusedWindow()
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
}

/**
 * 异常跨 IPC 只剩 `message`，而界面文案是按 `MockError.code` 取的（C5「不许统一成一句」）——
 * 所以这一层负责把码与 detail 摊平成载荷，而不是让它作为一个 reject 出去。
 * 取消单独占一档：它是用户按的，混进 failed 就会在取消之后弹一句错误（同 `SaveFileResult` 的理由）。
 * 认不出码的那些不替它编一个远端码——那句确实是没预料到的错。
 */
async function shareCall<T>(run: () => Promise<T>): Promise<MainCallResult<T>> {
  try {
    return { status: 'ok', data: await run() }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') return { status: 'canceled' }
    if (err instanceof MockError) {
      return err.detail == null ? { status: 'failed', code: err.code } : { status: 'failed', code: err.code, detail: err.detail }
    }
    return { status: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }
}

ipcMain.handle(MAIN_API_CMD.Relaunch, (_) => {
  const resourcesUpdate = path.join(process.resourcesPath, 'update.asar')
  const stagedUpdate = path.join(USER_DATA_DIR, 'update', 'update.asar')
  const pending = fse.pathExistsSync(resourcesUpdate) || fse.pathExistsSync(stagedUpdate)

  if (pending && app.isPackaged) {
    const logDir = app.getPath('logs')
    fse.ensureDirSync(logDir)
    const helper = path.join(process.resourcesPath, 'update-helper.cjs')

    if (os.platform() == 'win32' && fse.pathExistsSync(helper)) {
      // Electron 的 Node 模式是 GUI 子系统进程，不会弹出控制台窗口；helper 负责等待进程退出、
      // 替换 app.asar（安装目录不可写时通过 elevate.exe 提权）并重新启动应用
      const child = spawn(process.execPath, [
        helper,
        '--resources', process.resourcesPath,
        '--exe', app.getPath('exe'),
        '--log', path.join(logDir, 'update.log'),
        '--pid', String(process.pid),
        '--staged', stagedUpdate
      ], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      })
      child.on('error', err => console.error('spawn update helper failed:', err.message))
      child.unref()
    } else if (os.platform() != 'win32') {
      const out = fse.openSync(path.join(logDir, 'out.log'), 'a')
      const err = fse.openSync(path.join(logDir, 'err.log'), 'a')
      const updateSh = `sh ${path.join(process.resourcesPath, 'update.sh')}`
      const child = spawn(
        updateSh,
        [`"${process.resourcesPath}"`, `"${app.getPath('exe')}"`],
        {
          detached: true,
          shell: true,
          stdio: ['ignore', out, err]
        })
      child.unref()
    } else {
      app.relaunch({ execPath: app.isPackaged ? process.execPath : __dirname })
    }
  } else {
    app.relaunch({ execPath: app.isPackaged ? process.execPath : __dirname })
  }
  app.quit()
})

ipcMain.handle(MAIN_API_CMD.ClearAppData, (): ClearAppDataResult => {
  try {
    scheduleDataClear()
  } catch (err) {
    return { status: 'failed', detail: err instanceof Error ? err.message : String(err) }
  }

  // 留出一次 IPC 往返的时间，让渲染层先把确认按钮切成「正在清除并重启…」再退出进程
  setTimeout(() => {
    try {
      relaunchApp()
    } catch (err) {
      console.error('relaunch after clear data failed:', err)
    }
    app.quit()
  }, 500)

  return { status: 'ok' }
})

ipcMain.handle(MAIN_API_CMD.SelectFile, async (): Promise<string | undefined> => {
  const options: OpenDialogOptions = {
    properties: ['openFile'],
    filters: [
      {
        name: 'Image',
        extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']
      }
    ]
  }
  const win = BrowserWindow.getFocusedWindow()
  let result = win == null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(win, options)

  if (result.canceled || result.filePaths.length === 0) return undefined
  return os.platform() == 'darwin' ? `file://${result.filePaths[0]}` : result.filePaths[0]
})

ipcMain.handle(MAIN_API_CMD.SelectFolder, async (): Promise<string | undefined> => {
  const options: OpenDialogOptions = {
    properties: ['openDirectory'],
  }
  const win = BrowserWindow.getFocusedWindow()
  let result = win == null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(win, options)

  if (result.canceled || result.filePaths.length === 0) return undefined
  return os.platform() == 'darwin' ? `file://${result.filePaths[0]}` : result.filePaths[0]
})

ipcMain.handle(MAIN_API_CMD.OpenFolder, async (_, target: string) => {
  if (!target) return
  await shell.openPath(target)
})

// 渲染层只应打开网页：限制协议，避免把 file:// 或自定义协议交给系统执行
ipcMain.handle(MAIN_API_CMD.OpenExternal, async (_, url: string) => {
  const target = String(url ?? '').trim()
  if (!/^https?:\/\//i.test(target)) return
  await shell.openExternal(target)
})

ipcMain.handle(MAIN_API_CMD.WriteClipboard, (_, text: string) => {
  clipboard.writeText(String(text ?? ''))
})

// 落盘结果必须回到调用方：写失败原先只 console.log，渲染层照样提示「导出成功」；
// 而取消不是失败，混在一起会让「取消」弹成错误。
ipcMain.handle(MAIN_API_CMD.SaveFileAs, async (_, title: string, fileName: string, data: string | ArrayBuffer, silent = false): Promise<SaveFileResult> => {
  // 名字先剥成最后一段再拼：`silent` 那一档不经对话框直接写盘，带 `../` 的名字等于让渲染层自己挑目录
  const safeName = toSaveFileName(fileName)
  if (safeName === '') return { status: 'failed', error: 'invalid file name' }
  const defaultPath = path.join(USER_DATA_DIR, safeName)
  const buf = Buffer.from(data as any)

  try {
    await fse.ensureDir(path.dirname(defaultPath))

    if (silent) {
      await fse.writeFile(defaultPath, buf)
      return { status: 'saved', filePath: defaultPath }
    }

    const result = await showSaveDialog(saveDialogOptions(title, USER_DATA_DIR, safeName))
    if (result.canceled || !result.filePath) return { status: 'canceled' }

    await fse.writeFile(result.filePath, buf)
    return { status: 'saved', filePath: result.filePath }
  } catch (e) {
    return { status: 'failed', error: e instanceof Error ? e.message : String(e) }
  }
})

// 导出这类「数据由主进程产生」的落盘要拆成两步：先只拿路径，再让主进程边拼边写目标文件。
// 合成一步就得把整包文本经 structured clone 交给渲染进程再交回来，内存峰值下界仍是包体积。
ipcMain.handle(MAIN_API_CMD.SelectSavePath, async (_, title: string, fileName: string): Promise<SelectSavePathResult> => {
  const result = await showSaveDialog(saveDialogOptions(title, USER_DATA_DIR, fileName))
  if (result.canceled || !result.filePath) return { status: 'canceled' }
  return { status: 'selected', filePath: result.filePath }
})

ipcMain.handle(MAIN_API_CMD.ExportMockPack, async (_, filePath: string, options: MockPackExportOptions): Promise<SaveMockPackResult> => {
  if (!filePath) return { status: 'failed', error: 'missing target path' }
  try {
    // 进度按场景推：一个场景一次，最多几十条消息，不值得再合并节流
    const meta = await bizContainer.get<MockPackService>(IOC_TYPES.MockPackService)
      .exportToFile(filePath, options, (progress) => getAppWindow()?.webContents.send(MAIN_API_CMD.ExportPackProgress, progress))
    return { status: 'saved', filePath, ...meta }
  } catch (e) {
    return { status: 'failed', error: e instanceof Error ? e.message : String(e) }
  }
})

// 云共享（v1.3 Phase A）走主进程直调，不进 8884 那两个 multipart 端点：那边收的是文件，
// 而这里要回的是一句「远端此刻答了什么」——错误码与阶段是内容本身，不是日志。
ipcMain.handle(MAIN_API_CMD.MockShareCheck, () =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).check()))

ipcMain.handle(MAIN_API_CMD.MockShareEstimate, () =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).estimate()))

ipcMain.handle(MAIN_API_CMD.MockShareBackup, () => shareCall(() =>
  // 进度按场景推，与导出同一形态：一个场景一次，最多几十条消息，不值得再合并节流
  bizContainer.get<MockShareService>(IOC_TYPES.MockShareService)
    .backup((progress) => getAppWindow()?.webContents.send(MAIN_API_CMD.MockShareProgress, progress))))

ipcMain.handle(MAIN_API_CMD.MockShareCancel, () =>
  bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).cancel())

ipcMain.handle(MAIN_API_CMD.MockShareOverview, () =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).overview()))

ipcMain.handle(MAIN_API_CMD.MockSharePreview, (_, keys: string[], options: MockPackPreviewOptions) =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).preview(keys, options)))

ipcMain.handle(MAIN_API_CMD.MockShareImport, (_, keys: string[], options: MockPackImportOptions) =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).import(keys, options)))

// 从 URL 导入不再是「第四档备份」：这两条只认地址，不读 `mockShare` 配置，也不经过通道装配。
// 地址不是当前备份位置，导入也不应该要求先打开备份开关。
ipcMain.handle(MAIN_API_CMD.MockSharePreviewUrl, (_, url: string, options: MockPackPreviewOptions) =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).previewUrl(url, options)))

ipcMain.handle(MAIN_API_CMD.MockShareImportUrl, (_, url: string, options: MockPackImportOptions) =>
  shareCall(() => bizContainer.get<MockShareService>(IOC_TYPES.MockShareService).importUrl(url, options)))

// 凭据三条的方向是单向的：入参里的口令只往下交，这一层不回显它、也不把它拼进 detail。
// 「读方向拿不到口令」由 `MockShareCredentialState` 的类型形状守住，不是由下面这三句注释守住。
ipcMain.handle(MAIN_API_CMD.MockShareSetCredential, (_, input: MockShareCredentialInput) =>
  shareCall(() => bizContainer.get<MockShareCredentialStore>(IOC_TYPES.MockShareCredentialStore).set(input)))

ipcMain.handle(MAIN_API_CMD.MockShareClearCredential, (_, channel: 'webdav' | 's3') =>
  shareCall(() => bizContainer.get<MockShareCredentialStore>(IOC_TYPES.MockShareCredentialStore).clear(channel)))

ipcMain.handle(MAIN_API_CMD.MockShareCredentialState, (_, channel: 'webdav' | 's3') =>
  shareCall(() => bizContainer.get<MockShareCredentialStore>(IOC_TYPES.MockShareCredentialStore).state(channel)))

ipcMain.handle(MAIN_API_CMD.OpenDevTools, (_, args?: any) => {
  getAppWindow()?.webContents.openDevTools({ mode: 'detach', activate: false })
})

// 配色只看应用主题（'system' 时才回落到系统），与 MainApp 创建窗口时同一口径；覆盖层底色是
// 近乎全透明的固定值（见 constants），弹框遮罩直接透上来，这里只负责按遮罩强度决定符号色。
let appTitleTheme: ('system' | 'light' | 'dark') = 'light'
// 弹框遮罩的等效不透明度（0~1），由渲染层逐帧推过来。底色透明后按钮区自己会跟着遮罩变暗，
// 这个值只用于判断黑图标什么时候该翻白；浅色主题下遮罩压到过半时，黑图标就糊进暗底了。
let appTitleDim = 0
// 上一次写进覆盖层的配色。遮罩淡入淡出期间渲染层每帧都会推送，DWM 那边每次调用都要重绘整条
// 按钮区，所以只有在符号色真的变了才下发。
let titleBarOverlayKey = ''

function applyTitleBarOverlay(win: BrowserWindow, dark: boolean, force = false) {
  if (os.platform() === 'darwin') return
  const base = dark ? TITLE_BAR_DARK : TITLE_BAR_LIGHT
  const symbolColor = !dark && appTitleDim > 0.45 ? '#ffffff' : base.symbolColor
  const key = `${base.color}|${symbolColor}`
  if (!force && key === titleBarOverlayKey) return
  titleBarOverlayKey = key
  win.setTitleBarOverlay({ color: base.color, symbolColor })
}

function applyTitleBarTheme(win: BrowserWindow, theme: ('system' | 'light' | 'dark')) {
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  // 主题切换后系统会异步重绘一次标题栏按钮，可能把刚写进去的配色盖回默认；这次重写必须真的
  // 落到原生侧，不能因为配色没变就被上面的缓存挡掉。
  applyTitleBarOverlay(win, dark, true)
  win.setBackgroundColor(dark ? '#1a1a1a' : '#f2f3f5')
}

// 改 themeSource 会让系统异步重绘一次标题栏按钮；只在 IPC 回调里同步写一次 overlay，
// 可能被那次重绘盖回默认色，表现为切了明暗但按钮区还停在上一档。主题落地后再补写一次。
nativeTheme.on('updated', () => {
  const win = getAppWindow()
  if (win) applyTitleBarTheme(win, appTitleTheme)
})

ipcMain.handle(MAIN_API_CMD.SetAppTheme, (event, theme: ('system' | 'light' | 'dark')) => {
  appTitleTheme = theme
  nativeTheme.themeSource = theme
  // 优先用发消息的渲染进程所在窗口，不再依赖窗口标题匹配：页面标题一旦与 APP_NAME 不同，
  // getAppWindow 就找不到窗口，标题栏会一直停在创建时给的浅色
  const win = BrowserWindow.fromWebContents(event.sender) ?? getAppWindow()
  if (!win) return
  applyTitleBarTheme(win, theme)
  setImmediate(() => {
    if (!win.isDestroyed()) applyTitleBarTheme(win, theme)
  })
})

ipcMain.handle(MAIN_API_CMD.SetTitleBarDim, (event, dim: number) => {
  appTitleDim = Math.min(Math.max(Number(dim) || 0, 0), 1)
  const win = BrowserWindow.fromWebContents(event.sender) ?? getAppWindow()
  if (win && !win.isDestroyed()) {
    applyTitleBarOverlay(win, appTitleTheme === 'dark'
      || (appTitleTheme === 'system' && nativeTheme.shouldUseDarkColors))
  }
})

ipcMain.handle(MAIN_API_CMD.DownloadUpdate, async (_, newVersion: Version) => {
  await runUpdate(newVersion)
})

ipcMain.handle(MAIN_API_CMD.CancelUpdate, () => {
  cancelUpdate()
})
