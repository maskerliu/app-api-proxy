/**
 * 首开链路打点：mark 一个命名时间点；给出起点时把两点间的耗时打到控制台。
 * 只在渲染层用于测量首开耗时，生产构建的 drop_console 会去掉输出，标记本身不影响业务行为。
 */
export function perfMark(name: string, from?: string): void {
  performance.mark(name)
  if (from == null) return

  const label = `${from} -> ${name}`
  try {
    performance.measure(label, from, name)
  } catch (err) {
    // 起点没打过（例如没有可恢复的场景）时不报错，标记本身已留下
    return
  }
  const entry = performance.getEntriesByName(label).pop()
  console.debug(`[mockmgr] ${label}: ${(entry?.duration ?? 0).toFixed(1)}ms`)
  performance.clearMeasures(label)
}
