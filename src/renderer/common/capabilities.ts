// Web 构建没有主进程通道，能力判定集中在这里，不再各处直接读 window.isWeb。
// 用 getter 而不是常量：模块求值早于 index.ts 写入 window.isWeb。
export const capabilities = {
  /** 配置写入依赖主进程 IPC，Web 版只读 */
  get canSaveConfig(): boolean {
    return window.isWeb !== true
  },
  /** 更新下载与安装依赖主进程更新器，Web 版不渲染入口 */
  get canDownloadUpdate(): boolean {
    return window.isWeb !== true
  },
  /** 托盘菜单只存在于桌面壳，渲染层据此隐藏与托盘相关的入口 */
  get canUseTray(): boolean {
    return window.isWeb !== true
  },
}
