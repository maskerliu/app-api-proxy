import fs from 'node:fs'
import path from 'node:path'

/**
 * 「清除所有数据」的本机清理清单。
 *
 * 只列用户数据目录下由应用自己写入的内容；`update/` 与 `update.asar` 是待安装的更新包，
 * 用户目录之外的导出文件也不在清理范围。远端 WebDAV/S3 备份不在本机，删除动作不涉及它们。
 */
export const CLEAR_DATA_DIRS = [
  'biz_storage',
  'mock_share',
  'data',
  'crashDumps',
  'logs',
] as const

export const CLEAR_DATA_FILES = [
  'local.config.json',
  'local.config.json.bad',
] as const

export const CLEAR_DATA_MARKER = '.clear-data.pending'

export function markerPathOf(root: string): string {
  return path.join(root, CLEAR_DATA_MARKER)
}

export function writeDataClearMarker(root: string): void {
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(markerPathOf(root), new Date().toISOString(), 'utf-8')
}

export function hasDataClearMarker(root: string): boolean {
  return fs.existsSync(markerPathOf(root))
}

export function removeDataClearMarker(root: string): void {
  fs.rmSync(markerPathOf(root), { force: true })
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 删除本机应用数据，返回删除失败的项。
 *
 * 清理发生在重启后的新进程里，此时 PouchDB 与 Chromium 都还没有打开用户目录；
 * 仍然按项兜底，单项失败不阻断其余项，避免一个残留文件把整个清除流程卡住。
 */
export function clearAppDataFiles(root: string, logsDir?: string): string[] {
  const failed: string[] = []
  const remove = (target: string) => {
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch (err) {
      failed.push(`${target}: ${errorMessageOf(err)}`)
    }
  }

  for (const name of CLEAR_DATA_FILES) remove(path.join(root, name))
  for (const name of CLEAR_DATA_DIRS) remove(path.join(root, name))

  if (logsDir != null && path.resolve(logsDir) !== path.resolve(path.join(root, 'logs'))) {
    remove(logsDir)
  }

  // app.setPath('crashDumps', ...) 要求目录已存在；清完立刻补一个空目录。
  try {
    fs.mkdirSync(path.join(root, 'crashDumps'), { recursive: true })
  } catch (err) {
    failed.push(`${path.join(root, 'crashDumps')}: ${errorMessageOf(err)}`)
  }

  return failed
}
