import type { MainCallResult } from '@shared/ipc.api'
import { MOCK_SHARE_CODES } from '@shared/mock.errors'
import { showNotify } from 'vant'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * 面板内的远程调用与反馈：`busy` 覆盖请求在途，`linked` 是「已连通」状态行（不走全局 notify），
 * 成功/失败都在原地弹一条即时 notify。
 */
export function useShareFeedback() {
  const { t, te } = useI18n()

  const busy = ref(false)
  /** 「已连通」是弹框内的状态行，不走全局 notify（见 .share-linked） */
  const linked = ref(false)

  // 状态行撤掉后，操作反馈改走即时 notify：成功/失败都在原地弹一条
  function setStatus(text: string, problem: boolean) {
    showNotify({ type: problem ? 'warning' : 'success', message: text, duration: 2000 })
  }

  async function call<T>(run: () => Promise<MainCallResult<T>>): Promise<T | null> {
    busy.value = true
    try {
      const result = await run()
      if (result.status === 'ok') return result.data ?? null
      if (result.status === 'canceled') {
        setStatus(t('settings.share.canceled'), false)
        return null
      }
      setStatus(problemText(result), true)
      return null
    } finally {
      busy.value = false
    }
  }

  function problemText(result: MainCallResult<unknown>): string {
    const code = result.code
    if (code == null || !(MOCK_SHARE_CODES as readonly string[]).includes(code) || !te(`mock.share.${code}`)) {
      return result.detail ?? t('settings.share.failed')
    }
    const text = t(`mock.share.${code}`)
    return result.detail == null || result.detail === '' ? text : `${text}（${result.detail}）`
  }

  return { busy, linked, setStatus, call, problemText }
}
