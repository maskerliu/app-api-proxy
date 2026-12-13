import { app } from 'electron'

export const IS_DEV = process.env.NODE_ENV === 'development'
export const USER_DATA_DIR = app.getPath('userData')

export const APP_NAME = 'AppApiProxy'

// 网卡变化没有跨平台事件可监听，只能轮询；比对的是一份地址指纹，5 秒一次足够跟上换网
export const NETWORK_POLL_MS = 5000

// 退出时给会话队列的最长 flush 时间：超时直接放弃未写完的记录，不能让退出卡死
export const SESSION_SHUTDOWN_TIMEOUT_MS = 2000

// 窗口控制件覆盖层（Windows/Linux）的配色：只跟应用主题走，不跟系统主题走——应用是浅色时
// 系统是深色也不能画成深色按钮条。底色刻意取「几乎全透明」（实际只压暗 1%），让网页连同弹框
// 遮罩一起透到按钮区：遮罩有 0.3s 淡入淡出，底色透明时按钮区天然同帧跟随，不用逐帧重设覆盖层
// （逐帧重设会让整条原生按钮区跟着重绘，看着就是闪）。不能取 alpha=0，全透明时 Windows 会退回
// 按系统主题绘制按钮，symbolColor 连同悬停高亮一起失效。
export const TITLE_BAR_LIGHT = { color: 'rgba(0, 0, 0, 0.01)', symbolColor: 'black' }
export const TITLE_BAR_DARK = { color: 'rgba(0, 0, 0, 0.01)', symbolColor: 'white' }

export const IOC_TYPES = {
  AppMockRouter: Symbol.for('AppMockRouter'),
  ProxyRouter: Symbol.for('ProxyRouter'),
  CommonService: Symbol.for('CommonService'),
  PushService: Symbol.for('PushService'),
  MocksService: Symbol.for('MockService'),
  ProxyService: Symbol.for('ProxyService'),
  SocketProxyService: Symbol.for('SocketProxyService'),
  DiagnosticService: Symbol.for('DiagnosticService'),
  MockRepo: Symbol.for('MockRepo'),
  SessionRepo: Symbol.for('SessionRepo'),
  SessionRecordService: Symbol.for('SessionRecordService'),
  SessionService: Symbol.for('SessionService'),
  ComposerService: Symbol.for('ComposerService'),
  MockCache: Symbol.for('MockCache'),
  MockPackService: Symbol.for('MockPackService'),
  MockShareService: Symbol.for('MockShareService'),
  MockShareCredentialStore: Symbol.for('MockShareCredentialStore'),
  MockMigration: Symbol.for('MockMigration')
}