import type { MockBodyCondition, MockBodyMode, MockMatchRule } from '@shared/mock.models'
import type { ComputedRef } from 'vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { showConfirmDialog } from 'vant'
import {
  addBodyCondition,
  BODY_MODES,
  bodyKeyOf,
  bodyOperatorKeys,
  bodyOperatorNeedsValue,
  removeBodyCondition,
  setBodyKey,
  switchBodyMode,
} from './match'

// Body 条件表与 Query 条件表各自折叠，互不联动
const BODY_CONDITIONS_PANEL = 'bodyConditions'

/**
 * Body 卡（仅 POST）：开关、方式与重复键语义、条件行。关闭只置灰不清条件行，
 * 方式切换会清空旧行，所以有行时先确认再清。
 */
export function useBodyConditions(match: ComputedRef<MockMatchRule | undefined>, touch: () => void) {
  const { t } = useI18n()
  const expandedBodySections = ref<string[]>([])

  // Body 卡的状态全从这里读：开关、方式说明与条件行共用同一份模型
  const bodyMatch = computed(() => match.value?.body ?? null)
  const bodyHintText = computed(() => {
    const body = bodyMatch.value
    if (body == null) return ''
    return body.enabled ? t(`mock.match.bodyModeHint.${body.mode}`) : t('mock.match.bodyDisabledHint')
  })
  const bodyOperatorOptions = computed(() => bodyOperatorKeys(bodyMatch.value?.mode ?? 'text')
    .map(value => ({ value, label: t(`mock.match.bodyOp.${value}`) })))
  // 开关关掉时条件行仍在，标题行要自己说明这些行不参与，与 Query 同一句
  const bodyInertHintText = computed(() =>
    t('mock.match.conditionsInertAllHint', { count: bodyMatch.value?.conditions.length ?? 0 }))
  const bodyNeedsValue = (condition: MockBodyCondition) => bodyOperatorNeedsValue(condition.op)

  // Body 卡：开关与方式都会影响指纹，按手动编辑处理；关闭只置灰、不清空条件行
  function toggleBody(value: boolean) {
    const body = bodyMatch.value
    if (body == null) return
    body.enabled = value === true
    touch()
  }

  function onBodyModeChange(value: string | number | boolean) {
    const body = bodyMatch.value
    if (match.value == null || body == null) return
    const mode = String(value) as MockBodyMode
    if (body.mode === mode) return
    const apply = () => {
      switchBodyMode(match.value!, mode)
      touch()
    }
    // 结构不同的行留着只会读到上一个方式的字段，有行时先确认再清
    if (body.conditions.length === 0) {
      apply()
      return
    }
    showConfirmDialog({ title: t('mock.match.bodyLabel'), message: t('mock.match.bodyModeSwitchConfirm') })
      .then(apply)
      .catch(() => { })
  }

  function onBodyMultiValueChange(value: string | number | boolean) {
    if (bodyMatch.value == null) return
    bodyMatch.value.multiValue = String(value) === 'all' ? 'all' : 'any'
    touch()
  }

  function onAddBodyCondition() {
    if (match.value == null) return
    addBodyCondition(match.value)
    // 折叠态下只改数据不出图，写条件前先把这一栏展开（与 Query 条件表同法）
    if (expandedBodySections.value.indexOf(BODY_CONDITIONS_PANEL) === -1) {
      expandedBodySections.value = [BODY_CONDITIONS_PANEL]
    }
    touch()
  }

  function onBodyKeyChange(condition: MockBodyCondition, value: string) {
    const body = bodyMatch.value
    if (body == null) return
    setBodyKey(condition, body.mode, String(value ?? ''))
    touch()
  }

  // 切到无值运算符时清掉旧值，避免保存时把的是「看不见的期望值」带进指纹
  function onBodyOpChange(condition: MockBodyCondition) {
    if (!bodyOperatorNeedsValue(condition.op)) condition.value = ''
    touch()
  }

  function removeBodyRow(condition: MockBodyCondition) {
    if (match.value == null) return
    removeBodyCondition(match.value, condition)
    touch()
  }

  return {
    BODY_MODES,
    BODY_CONDITIONS_PANEL,
    expandedBodySections,
    bodyMatch,
    bodyHintText,
    bodyOperatorOptions,
    bodyInertHintText,
    bodyNeedsValue,
    bodyKeyOf,
    toggleBody,
    onBodyModeChange,
    onBodyMultiValueChange,
    onAddBodyCondition,
    onBodyKeyChange,
    onBodyOpChange,
    removeBodyRow,
  }
}
