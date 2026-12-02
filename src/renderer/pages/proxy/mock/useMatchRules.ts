import type { ProxyMock } from '@shared'
import { parseLooseUrl } from '@shared/url'
import { computed, watch } from 'vue'
import { ensureBodyMatch, ensureRecordMatch } from './match'

/**
 * 匹配 Tab 的公共底座：`match` 是整页唯一读写的规则对象，其余 composable 都从它派生。
 * 这里只负责「记录上必须始终有一份可编辑的 match」，以及换记录/URL 变化时的同步与清理。`
 */
export function useMatchRules(props: { record: ProxyMock.MockRecord }) {
  const match = computed(() => props.record?.match)
  const recordSwitchHandlers: Array<() => void> = []
  let lastUrl = ''

  // 首次渲染就要有可编辑对象，否则模板读取 match.method 会报空
  if (props.record != null) {
    ensureRecordMatch(props.record)
    ensureBodyMatch(props.record.match)
    lastUrl = props.record.url ?? ''
  }

  function ensureMatch() {
    ensureRecordMatch(props.record)
    ensureBodyMatch(props.record?.match)
    lastUrl = props.record?.url ?? ''
  }

  function pathFromUrl(url: string | undefined): string {
    return parseLooseUrl(String(url ?? ''))?.pathname ?? ''
  }

  /** 换记录要清的临时态分属多个 composable，各自在这里登记清理动作 */
  function onRecordSwitch(handler: () => void) {
    recordSwitchHandlers.push(handler)
  }

  // 顺序与原实现一致：先补可编辑对象，再让各 feature 清自己的状态，最后才是 URL 派生
  watch(() => props.record?.id, () => {
    ensureMatch()
    for (const handler of recordSwitchHandlers) handler()
  })

  // 头部 URL 变化时同步派生 Path/Method，仅在新记录或路径仍跟随 URL 时生效
  watch(() => props.record?.url, (url) => {
    const current = match.value
    if (current == null) return
    const nextPath = pathFromUrl(url)
    const previousPath = pathFromUrl(lastUrl)
    const follows = current.path === '' || current.path === previousPath
    lastUrl = url ?? ''
    if (!follows) return
    current.path = nextPath
    const method = props.record?.source?.method
    if (method && current.method === 'ANY') current.method = method
  })

  return { match, ensureMatch, onRecordSwitch }
}
