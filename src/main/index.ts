
'use strict'
import path from 'path'
import { install } from 'source-map-support'
import MainApp from './MainApp'
import { consumePendingDataClear } from './misc/data-maintenance'

install()

process.env.SILENT = 'true'

if (process.env.NODE_ENV !== 'development') {
  (<any>global).__static = path.join(__dirname, '/static').replace(/\\/g, '\\\\')
}

process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true'

process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err)
})
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] unhandledRejection:', reason)
})

// 清除所有数据走「先写标记、重启、下次启动再删」：这里必须早于 new MainApp()，
// 否则 CommonService 会先把即将被删除的 local.config.json 读进内存。
const pendingDataClear = consumePendingDataClear()
let mainApp = new MainApp(pendingDataClear)
mainApp.startApp()