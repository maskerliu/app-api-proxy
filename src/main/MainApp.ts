import { exec } from 'child_process'
import {
  app, BrowserWindow, BrowserWindowConstructorOptions,
  globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, screen, session, Tray
} from 'electron'
import fs from 'original-fs'
import os from 'os'
import path from 'path'
import { MAIN_API_CMD } from '@shared/ipc.api'
import './ipc-handlers'
import en from '../lang/en'
import zhCN from '../lang/zh-CN'
import { APP_NAME, IS_DEV, NETWORK_POLL_MS, TITLE_BAR_LIGHT, USER_DATA_DIR } from './constants'
import { MainServer } from './MainServer'
import { clearChromiumData } from './misc/data-maintenance'

const BUILD_CONFIG = JSON.parse(process.env.BUILD_CONFIG!)

const VUE_PLUGIN = os.platform() == 'darwin' ? '/Users/chris/Downloads/vue-devtools/7.6.8_0' : 'D:/vue-devtools/7.6.5_0'

export default class MainApp {
  private mainWindow: BrowserWindow | null = null
  private devToolsWin: BrowserWindow | null = null
  private tray: Tray | null = null
  /** 托盘文案跟着界面语言走；渲染层在配置就绪与切语言时经 SetAppLanguage 同步过来 */
  private trayLang: 'zh-CN' | 'en' = 'zh-CN'
  private winURL: string = IS_DEV ? `${BUILD_CONFIG.protocol}://localhost:9080` : `file://${__dirname}/index.html`
  private staticDir: string
  private trayIconPath: string
  private mainServer: MainServer = new MainServer()
  private shutdownStarted = false
  private networkTimer: NodeJS.Timeout | null = null

  constructor(private readonly pendingDataClear: boolean = false) {
    this.staticDir = path.join(__dirname, IS_DEV ? '../../icons' : './static')
    let ext = os.platform() == 'win32' ? 'ico' : 'png'
    this.trayIconPath = path.join(this.staticDir, `icon.${ext}`)
    this.mainServer.bootstrap()
  }

  public async startApp() {
    if (!app.requestSingleInstanceLock()) {
      app.quit()
      return
    }

    app.setName(APP_NAME)
    app.setPath('crashDumps', path.join(USER_DATA_DIR, 'crashDumps'))
    // app.disableHardwareAcceleration()
    app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors')
    app.commandLine.appendSwitch('ignore-certificate-errors')
    app.commandLine.appendSwitch('disable-software-rasterizer')

    if (IS_DEV) {
      app.commandLine.appendSwitch('trace-deprecation')
      app.commandLine.appendSwitch('trace-warnings')
      app.commandLine.appendSwitch('experimental-worker')
      app.commandLine.appendSwitch('experimental-wasm-threads')
      app.commandLine.appendSwitch('unhandled-rejections', 'strict')
      app.commandLine.appendSwitch('inspect', '5858')
      app.commandLine.appendSwitch('enable-feature', 'AutofillFeature')
    }

    if (os.platform() == 'linux' && os.userInfo().username == 'root') {
      app.commandLine.appendSwitch('disable-chromium-sandbox')
      app.commandLine.appendSwitch('disable-gpu-sandbox')
      app.commandLine.appendSwitch('no-sandbox')
      app.commandLine.appendSwitch('force-device-scale-factor', '2')
    }

    app.on('activate', () => {
      if (this.mainWindow == null) {
        this.createMainWindow()
      }
    })

    app.on('ready', async () => {
      // dev 下跑的是裸 Electron.app，BrowserWindow 的 icon 在 mac 上被忽略，Dock 只能运行时覆盖。
      // 用 icon-mac.png（tools/gen-mac-icon.cjs 按 Apple 网格留边重排版）；nativeImage 不解 icns，喂了是空图
      if (IS_DEV && os.platform() === 'darwin') {
        app.dock?.setIcon(nativeImage.createFromPath(path.join(this.staticDir, 'icon-mac.png')))
      }

      globalShortcut.register('CommandOrControl+q', () => {
        app.quit()
      })

      globalShortcut.register('CommandOrControl+r', () => {
        BrowserWindow.getFocusedWindow()?.reload()
      })

      // 清除所有数据后的首次启动：文件已在 index.ts 删除，这里再清 localStorage / IndexedDB / 缓存。
      // 必须在建窗之前完成，否则渲染层会先读到旧的 localStorage。
      if (this.pendingDataClear) {
        try {
          await clearChromiumData()
        } catch (err) {
          console.error('clear chromium data failed:', err)
        }
      }

      this.initSessionConfig()
      await this.initIPCService()

      if (this.mainWindow == null) {
        this.createMainWindow()
      }

      this.addFirewallRule()
      this.createTrayMenu()
      this.startNetworkWatcher()
    })

    app.on('second-instance', (_, args, workDir) => {
      console.log(args, workDir)
      if (this.mainWindow == null) this.createMainWindow()
      this.mainWindow?.show()
      this.mainWindow?.focus()
    })

    // 退出前必须先等服务真正收完连接，否则重启/更新时旧端口还没释放，新实例直接撞 EADDRINUSE
    app.on('will-quit', (event) => {
      if (this.shutdownStarted) return
      event.preventDefault()
      this.shutdownStarted = true
      this.stopNetworkWatcher()
      this.mainServer.stop()
        .catch(err => console.error(err))
        .finally(() => {
          app.releaseSingleInstanceLock()
          app.quit()
        })
    })

    app.on('window-all-closed', () => {
      this.mainWindow?.destroy()
      this.mainWindow = null
      if (os.platform() !== 'win32') app.quit()
    })

    Menu.setApplicationMenu(null)

    this.initAppEnv()
    try {
      await this.mainServer.start()
    } catch (error) {
      console.error(error)
    }
  }

  private createMainWindow() {

    if (this.mainWindow != null) {
      this.mainWindow.show()
      return
    }

    const isDark = nativeTheme.shouldUseDarkColors
    let winOpt: BrowserWindowConstructorOptions = {
      icon: this.trayIconPath,
      title: APP_NAME,
      width: 1100,
      height: 670,
      minHeight: 640,
      useContentSize: true,
      transparent: false,
      backgroundColor: isDark ? '#1a1a1a' : '#f2f3f5',
      frame: true,
      resizable: true,
      show: false,
      titleBarStyle: os.platform() === 'darwin' ? 'hidden' : 'hidden',
      // 先按应用默认主题（浅色）给，真实主题由渲染层的 SetAppTheme 盖回来；不能按系统主题给，
      // 否则系统深色 + 应用浅色时会先画出一条深色按钮条。
      titleBarOverlay: TITLE_BAR_LIGHT,
      trafficLightPosition: { x: os.platform() == 'darwin' ? 1030 : 10, y: 10 },
      webPreferences: {
        offscreen: false,
        webSecurity: false,
        devTools: true,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        preload: path.join(__dirname, 'preload.cjs')
      },
    }

    this.mainWindow = new BrowserWindow(winOpt)
    this.mainWindow.loadURL(this.winURL)
    this.mainWindow.setVibrancy('window')
    this.mainWindow.webContents.session.setSpellCheckerEnabled(false)
    const win = this.mainWindow

    win.on('resize', () => {
      if (os.platform() == 'darwin')
        win.setWindowButtonPosition({ x: win.getBounds().width - 70, y: 10 })
    })

    this.mainWindow.on('closed', () => {
      // console.log(this.mainWindow)
    })

    this.mainWindow.webContents.on('preload-error', (event, preloadPath, error) => {
      console.error('preload error', preloadPath, error)
    })

    this.mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.error('[FATAL] render-process-gone:', details.reason, details.exitCode)
    })

    this.mainWindow.webContents.on('unresponsive', () => {
      console.error('[FATAL] renderer unresponsive')
    })

    win.on('ready-to-show', () => {
      win.show()
      win.focus()
      if (IS_DEV) this.openDevTools()
    })
  }

  // detach 的 devtools 是 Chromium 原生窗口，不在 BrowserWindow.getAllWindows() 里也没有尺寸入口；
  // 用 setDevToolsWebContents 把它装进自建的固定大小窗口托管
  private openDevTools() {
    const wc = this.mainWindow?.webContents
    if (wc == null) return
    if (this.devToolsWin == null || this.devToolsWin.isDestroyed()) {
      this.devToolsWin = new BrowserWindow({
        width: 980,
        height: 620,
        show: false,
        title: `DevTools - ${APP_NAME}`,
        webPreferences: { sandbox: true }
      })
      this.placeDevTools()
      wc.setDevToolsWebContents(this.devToolsWin.webContents)
      // 快捷键手动重开 devtools 时也走这对事件，把托管窗口带回来/收下去
      wc.on('devtools-opened', () => {
        this.showDevToolsBehindApp()
      })
      wc.on('devtools-closed', () => {
        if (this.devToolsWin != null && !this.devToolsWin.isDestroyed()) this.devToolsWin.hide()
      })
      this.devToolsWin.on('closed', () => {
        this.devToolsWin = null
        if (!wc.isDestroyed()) wc.closeDevTools()
      })
    }
    this.showDevToolsBehindApp()
    wc.openDevTools({ mode: 'detach', activate: false })
  }

  // 托管窗口默认会落在应用窗口的同一中心，被 moveTop 压住后整块都看不见。
  // 按应用窗口错开一档：右边多露出 peek，顶部抬出一截标题栏，需要时能直接抓住拖出来
  private placeDevTools() {
    if (this.devToolsWin == null || this.devToolsWin.isDestroyed()) return
    if (this.mainWindow == null || this.mainWindow.isDestroyed()) return
    const appBounds = this.mainWindow.getBounds()
    const devBounds = this.devToolsWin.getBounds()
    const { workArea } = screen.getDisplayMatching(appBounds)
    const peek = 40
    const x = Math.min(
      Math.max(appBounds.x + appBounds.width - devBounds.width + peek, workArea.x),
      workArea.x + workArea.width - devBounds.width
    )
    const y = Math.min(
      Math.max(appBounds.y - peek, workArea.y),
      workArea.y + workArea.height - devBounds.height
    )
    this.devToolsWin.setPosition(x, y)
  }

  // devtools 只是辅助窗口，不抢应用的层级：无焦点显示后把应用窗口提回最前
  private showDevToolsBehindApp() {
    if (this.devToolsWin == null || this.devToolsWin.isDestroyed()) return
    this.devToolsWin.showInactive()
    if (this.mainWindow == null || this.mainWindow.isDestroyed()) return
    this.mainWindow.moveTop()
  }

  private createTrayMenu() {
    // 语言切换时整个菜单重建，旧图标先销毁，避免任务栏里叠出第二个托盘图标
    if (this.tray != null) {
      this.tray.destroy()
      this.tray = null
    }

    let iconDir = IS_DEV ? path.join(this.staticDir, 'common') : this.staticDir
    this.tray = new Tray(path.join(iconDir, 'icon-tray.png'))
    const text = this.trayLang === 'en' ? en.tray : zhCN.tray
    const contextMenu = Menu.buildFromTemplate([
      {
        icon: path.join(iconDir, 'ic-rule.png'),
        label: text.rules,
        click: () => {
          this.mainWindow?.show()
          this.mainWindow?.webContents.send(MAIN_API_CMD.OpenMockRuleMgr)
        }
      },
      {
        icon: path.join(iconDir, 'ic-setting.png'),
        label: text.settings,
        click: () => {
          this.mainWindow?.show()
          this.mainWindow?.webContents.send(MAIN_API_CMD.OpenSettings)
        }
      },
      {
        icon: path.join(iconDir, 'ic-rule.png'),
        label: text.onboarding,
        click: () => {
          this.mainWindow?.show()
          this.mainWindow?.webContents.send(MAIN_API_CMD.OpenOnboarding)
        }
      },
      // 开发者面板不走 IPC：原先发给渲染层的 OpenDevTools 没有监听方，点了等于没反应
      ...(IS_DEV ? [{
        icon: path.join(iconDir, 'ic-debug.png'),
        label: text.devTools,
        click: () => {
          this.mainWindow?.show()
          this.openDevTools()
        }
      }] : []),
      {
        icon: path.join(iconDir, 'ic-exit.png'),
        label: text.quit, click: () => {
          // 统一交给 will-quit 收尾，避免这里与 will-quit 并发调用 stop()
          app.quit()
        }
      }
    ])

    this.tray.on('click', () => {
      if (this.mainWindow == null) {
        this.createMainWindow()
      } else {
        this.mainWindow.show()
        this.mainWindow.focus()
      }
    })

    this.tray.setToolTip(APP_NAME)
    this.tray.setContextMenu(contextMenu)
  }

  private initAppEnv() {
    let dbPath = path.join(USER_DATA_DIR, 'biz_storage')
    fs.access(dbPath, err => {
      if (err) fs.mkdir(dbPath, err => console.log(err))
    })

    let updatePath = path.join(USER_DATA_DIR, 'update')
    fs.access(updatePath, err => {
      if (err) fs.mkdir(updatePath, err => console.log(err))
    })

    let dataPath = path.join(USER_DATA_DIR, 'data')
    fs.access(dataPath, err => {
      if (err) fs.mkdir(dataPath, err => console.log(err))
    })
  }

  private initSessionConfig() {

    if (IS_DEV && os.platform() != 'linux' && fs.existsSync(VUE_PLUGIN)) {
      session.defaultSession.extensions.loadExtension(VUE_PLUGIN)
        .catch(err => console.warn('load vue devtools failed:', err.message))
    }

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      if (details.url.indexOf('.amap.com') !== -1
        || details.url.indexOf('alicdn.com') !== -1
        || details.url.indexOf('qcloud.com') !== -1) {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Access-Control-Allow-Origin': '*'
          },
        })
      } else {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          }
        })
      }
    })
  }

  private async initIPCService() {
    ipcMain.handle(MAIN_API_CMD.GetBizConfig, () => this.mainServer.getBizConfig())

    ipcMain.handle(MAIN_API_CMD.UpdateBizConfig, async (_, configJson: string) => {
      const config = JSON.parse(configJson)
      await this.mainServer.updateBizConfig(config)
      return this.mainServer.getBizConfig()
    })

    // 托盘在渲染层之外，语言只能由界面显式同步；配置就绪与切语言各推一次
    ipcMain.handle(MAIN_API_CMD.SetAppLanguage, (_, lang: string) => {
      const next = lang === 'en' ? 'en' : 'zh-CN'
      if (next === this.trayLang) return
      this.trayLang = next
      if (this.tray != null) this.createTrayMenu()
    })
  }

  private startNetworkWatcher() {
    this.stopNetworkWatcher()
    this.networkTimer = setInterval(() => {
      const config = this.mainServer.refreshNetwork()
      if (config == null) return
      if (this.mainWindow == null || this.mainWindow.isDestroyed()) return
      this.mainWindow.webContents.send(MAIN_API_CMD.NetworkChanged, config)
    }, NETWORK_POLL_MS)
  }

  private stopNetworkWatcher() {
    if (this.networkTimer == null) return
    clearInterval(this.networkTimer)
    this.networkTimer = null
  }

  private addFirewallRule() {
    if (os.platform() !== 'win32') return

    const appPath = process.execPath
    const ruleName = IS_DEV ? 'Electron' : APP_NAME
    const checkCommand = `netsh advfirewall firewall show rule name="${ruleName}"`

    exec(checkCommand, (error, stdout) => {
      if (stdout?.includes('No rules match') || stdout?.includes('没有与指定标准相匹配的规则')) {
        const ruleCommand = (dir: 'in' | 'out') =>
          `netsh advfirewall firewall add rule name="${ruleName}" dir=${dir} action=allow program="${appPath}" enable=yes`

        exec(ruleCommand('in'), (err) => {
          if (err) console.error(`inbound rule add failed: ${err.message}`)
          else console.log('inbound rule added')
        })
        exec(ruleCommand('out'), (err) => {
          if (err) console.error(`outbound rule add failed: ${err.message}`)
          else console.log('outbound rule added')
        })
      } else {
        console.log('firewall rule exists')
      }
    })
  }
}
