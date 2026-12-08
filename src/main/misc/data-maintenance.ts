import { app, session } from 'electron'
import { USER_DATA_DIR } from '../constants'
import {
  clearAppDataFiles, hasDataClearMarker, removeDataClearMarker, writeDataClearMarker,
} from './data.reset'

/**
 * 写重启标记。真正的删除放到下次启动、`new MainApp()` 之前做：
 * 运行中的 PouchDB / Chromium 文件仍被占用，就地删除容易半途失败。
 */
export function scheduleDataClear(): void {
  writeDataClearMarker(USER_DATA_DIR)
}

/**
 * 启动时消费重启标记。返回 true 表示本次启动需要继续清浏览器存储。
 *
 * 无论文件删除是否全部成功都消费标记：否则下次启动会把刚重新生成的配置与库再删一遍。
 * 失败项写主进程日志，不阻断启动。
 */
export function consumePendingDataClear(): boolean {
  if (!hasDataClearMarker(USER_DATA_DIR)) return false

  let logsDir: string | undefined
  try {
    logsDir = app.getPath('logs')
  } catch {
    logsDir = undefined
  }

  const failed = clearAppDataFiles(USER_DATA_DIR, logsDir)
  if (failed.length > 0) console.error('[data-clear] 部分数据未能删除:\n' + failed.join('\n'))
  try {
    removeDataClearMarker(USER_DATA_DIR)
  } catch (err) {
    // 标记删不掉只影响下一次启动是否会再清一遍，不应阻断本次启动。
    console.error('[data-clear] 重启标记未能删除:', err)
  }
  return true
}

/** 清掉渲染层可见的浏览器数据；必须在建窗之前调用，否则 localStorage 会被先读一遍。 */
export async function clearChromiumData(): Promise<void> {
  const ses = session.defaultSession
  await ses.clearStorageData()
  await ses.clearCache()
  await ses.clearCodeCaches({})
  await ses.clearAuthCache()
  await ses.clearHostResolverCache()
}

/** 打包构建按默认参数重启；开发模式保留原始入口参数，避免丢掉启动脚本。 */
export function relaunchApp(): void {
  if (app.isPackaged) {
    app.relaunch()
  } else {
    app.relaunch({ execPath: process.execPath, args: process.argv.slice(1) })
  }
}
