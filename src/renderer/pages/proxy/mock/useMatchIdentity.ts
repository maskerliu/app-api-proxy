import type { MockMatchRule } from '@shared/mock.models'
import type { ComputedRef } from 'vue'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MATCH_METHODS, PATH_TYPES } from './match'

/**
 * 请求标识卡：Method / Path 下拉选项、优先级开关与数字框、Path 参数化后的还原。
 * 这些字段都直接写在 match 上，改动一律经 `touch` 打回自定义档位。
 */
export function useMatchIdentity(match: ComputedRef<MockMatchRule | undefined>, touch: () => void) {
  const { t } = useI18n()
  const priorityText = ref('')

  const methodOptions = computed(() => MATCH_METHODS.map(value => ({ value, label: value })))
  const pathTypeOptions = computed(() => PATH_TYPES.map(value => ({
    value, label: t(`mock.match.pathTypes.${value}`)
  })))

  function togglePriority(enabled: boolean) {
    if (match.value == null) return
    match.value.priority = enabled ? 0 : null
    priorityText.value = enabled ? '0' : ''
    touch()
  }

  // 优先级那一行的说明只有这一处出处：开着说方向（原先这串字挂在 placeholder 上，而开关一开就预填 0，
  // 等于从来没露过面），关着说这条规则改按什么排，与使用说明「排序」那条同序。
  const priorityTip = computed(() => match.value?.priority == null
    ? t('mock.match.priorityAuto')
    : t('mock.match.priorityHint'))

  watch(priorityText, (value) => {
    if (match.value == null || match.value.priority == null) return
    const num = Number.parseInt(value)
    match.value.priority = Number.isFinite(num) ? num : 0
    if (match.value.level !== 'custom') match.value.level = 'custom'
  })

  function restorePath() {
    if (match.value == null) return
    match.value.path = match.value.pathOriginal ?? match.value.path
    match.value.pathOriginal = undefined
    match.value.parameterizedSegmentIndex = null
    touch()
  }

  // Path 比较的两个选项：开启即写入 true，关闭写回 false（`ignoreTrailingSlash` 缺省按 true 处理）
  function togglePathIgnoreCase(value: boolean) {
    if (match.value == null) return
    match.value.pathIgnoreCase = value === true
    touch()
  }

  function toggleIgnoreSlash(value: boolean) {
    if (match.value == null) return
    match.value.ignoreTrailingSlash = value === true
    touch()
  }

  return {
    methodOptions,
    pathTypeOptions,
    priorityText,
    togglePriority,
    priorityTip,
    restorePath,
    togglePathIgnoreCase,
    toggleIgnoreSlash,
  }
}
