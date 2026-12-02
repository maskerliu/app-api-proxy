import { app } from 'electron'

export const IS_DEV = process.env.NODE_ENV === 'development'
export const USER_DATA_DIR = app.getPath('userData')

export const APP_NAME = 'AppApiProxy'

// 窗口控制件覆盖层（Windows/Linux）的配色：只跟应用主题走，不跟系统主题走——应用是浅色时
// 系统是深色也不能画成深色按钮条。底色必须不透明，alpha 为 0 时系统会退回按系统主题绘制
// 按钮，浅色页面上出现白图标、悬停高亮也一并看不见。取值与页面顶部底色 --van-gray-1 一致
// （store 的 GRAYS：浅色 #f5f6f8、深色 #333333），让覆盖层与页面无缝衔接。
export const TITLE_BAR_LIGHT = { color: '#f5f6f8', symbolColor: 'black' }
export const TITLE_BAR_DARK = { color: '#333333', symbolColor: 'white' }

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
  MockCache: Symbol.for('MockCache'),
  MockPackService: Symbol.for('MockPackService'),
  MockShareService: Symbol.for('MockShareService'),
  MockShareCredentialStore: Symbol.for('MockShareCredentialStore'),
  MockMigration: Symbol.for('MockMigration')
}