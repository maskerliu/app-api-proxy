/** 纯函数模块：主进程与渲染进程共用，禁止引入环境依赖。 */
export const PORT_MIN = 1
export const PORT_MAX = 65535

/**
 * 入口与渲染层共用的端口解析：只接受纯数字字符串且在 1–65535 内。
 * 返回 null 表示非法，调用方必须显式拒绝，不能回落到默认端口。
 */
export function parsePort(value: unknown): number | null {
  const raw = String(value ?? '').trim()
  if (!/^\d+$/.test(raw)) return null
  const port = Number(raw)
  return port >= PORT_MIN && port <= PORT_MAX ? port : null
}
