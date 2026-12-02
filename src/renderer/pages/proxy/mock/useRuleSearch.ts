import { ProxyMock, searchMockRules } from '@shared'
import { showNotify } from 'vant'
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * 顶部规则搜索：关键字、结果集与搜索浮层的显隐都在这里。
 * 搜索框宽度依赖 DOM 测量，留在组件里。
 */
export function useRuleSearch() {
  const { t } = useI18n()
  const keyword = ref<string>('')
  const showSearchResult = ref<boolean>(false)
  const rules = ref<Array<ProxyMock.MockRule> | null>(null)

  // 关键字清空时收起浮层并丢弃结果，否则按关键字重新查询；响应回来时关键字已变则丢弃
  watch(keyword, async () => {
    if (keyword.value == '') {
      showSearchResult.value = false
      rules.value = null
      return
    }

    const kw = keyword.value
    try {
      const result = await searchMockRules(kw)
      if (keyword.value !== kw) return
      rules.value = result ?? []
    } catch (err) {
      if (keyword.value !== kw) return
      rules.value = []
      showNotify({ message: t('common.searchNoMatch'), type: 'danger', duration: 800 })
    }
    showSearchResult.value = true
  })

  function onSearchBoxClick() {
    if (keyword.value != '' && (rules.value?.length ?? 0) > 0) showSearchResult.value = true
  }

  // 搜索结果的名称来自缓存，规则改名后需要刷新，否则会继续显示旧名字
  async function refreshRuleSearch() {
    const kw = keyword.value
    if (kw === '') return
    try {
      const result = await searchMockRules(kw)
      if (keyword.value !== kw) return
      rules.value = result ?? []
    } catch (err) {
      // 刷新失败不影响已保存结果
    }
  }

  return { keyword, rules, showSearchResult, onSearchBoxClick, refreshRuleSearch }
}
