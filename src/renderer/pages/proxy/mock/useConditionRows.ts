import type { ProxyMock } from '@shared'
import type { MockMatchRule, MockMultiValueMode } from '@shared/mock.models'
import type { ComputedRef } from 'vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ConditionLocation, ConditionRow, QuerySuggestion } from './match'
import {
  addHeaderCondition,
  addQueryCondition,
  applyQuerySuggestion,
  conditionName, conditionRowsOf,
  operatorKeysFor, operatorNeedsValue,
  querySuggestionsOf, relocateCondition, removeCondition, setConditionName,
} from './match'

const CONDITION_LOCATIONS: ConditionLocation[] = ['query', 'header']

/**
 * Query / Header 合表后的条件表：位置切换、增删行、改名、运算符选项，以及
 * 「Query 参数参与匹配」这个总开关。置灰与折叠提示都由这一份模型派生。
 */
export function useConditionRows(props: { record: ProxyMock.MockRecord },
  match: ComputedRef<MockMatchRule | undefined>, touch: () => void) {
  const { t } = useI18n()

  // 折叠面板名：模板的 :name 与点「+」时的自动展开取同一个值，写两处必然漂移
  const CONDITIONS_PANEL = 'matchConditions'
  // 「+」新行的归属：跟最近一次动过的条件位置走，没动过就默认 Query。
  // 记位置而不是记焦点——位置下拉本身已经把「用户刚才在哪一侧」说清楚了，再挂一层焦点监听只是换个来源读同一件事。
  const lastConditionLocation = ref<ConditionLocation>('query')
  // 默认折叠：折叠态也看得出条数与「几条不参与匹配」（说明已挪到标题行），面板只在选择档位后再点开
  const expandedSections = ref<string[]>([])

  const locationOptions = computed(() => CONDITION_LOCATIONS.map(value => ({
    value, label: t(`mock.match.location.${value}`)
  })))
  // 运算符选项只随语言变化：预先备好两份，模板按行位置查表，不必每行每次渲染都重建并逐项翻译
  const operatorOptionsFull = computed(() => operatorKeysFor('query').map(value => ({
    value, label: t(`mock.match.op.${value}`)
  })))
  const operatorOptionsHeader = computed(() => operatorKeysFor('header').map(value => ({
    value, label: t(`mock.match.op.${value}`)
  })))

  const conditionRows = computed(() => conditionRowsOf(match.value))
  const needsValue = (row: ConditionRow) => operatorNeedsValue(row.condition.op)
  const inertCount = computed(() => conditionRows.value.filter(row => row.inert).length)
  // Query 参数到底参不参与匹配，界面只认这一处：卡内第一行的开关、说明选句、条件行的置灰与折叠标题的置灰提示全读它
  const queryParticipate = computed(() => match.value?.query?.mode === 'match')
  const queryModeHint = computed(() => t(queryParticipate.value
    ? 'mock.match.queryModeOn'
    : 'mock.match.queryModeOff'))
  // 开关关掉时 testQuery 整段放行，置灰的是全部 Query 行，说「N 条」会被读成「其中几条」，两种成因各用一句
  const inertHintText = computed(() => t(queryParticipate.value
    ? 'mock.match.conditionsInertHint'
    : 'mock.match.conditionsInertAllHint', { count: inertCount.value }))
  const querySuggestions = computed(() => querySuggestionsOf(props.record, match.value))

  // Vant RadioGroup 在 modelValue 被程序替换时也会触发 change，分档应用会因此被误判为手动编辑；
  // 换成开关后同样只接用户交互那一路——开关只在 @update:model-value 上写值，档位套用不会走到这里。
  function toggleQueryMode(value: boolean) {
    if (match.value == null) return
    match.value.query.mode = value === true ? 'match' : 'ignore'
    touch()
  }

  function onMultiValueChange(value: MockMultiValueMode) {
    if (match.value == null) return
    match.value.query.multiValue = value
    touch()
  }

  // 折叠态下只改数据不出图，写条件前先把这一栏展开
  function expandConditions() {
    if (expandedSections.value.indexOf(CONDITIONS_PANEL) === -1) {
      expandedSections.value = [CONDITIONS_PANEL]
    }
  }

  function onAddCondition() {
    if (match.value == null) return
    expandConditions()
    if (lastConditionLocation.value === 'header') addHeaderCondition(match.value)
    else addQueryCondition(match.value)
    touch()
  }

  function addQuerySuggestion(item: QuerySuggestion) {
    if (match.value == null) return
    if (match.value.query.conditions.some(it => it.key === item.key)) return
    expandConditions()
    applyQuerySuggestion(match.value, item)
    lastConditionLocation.value = 'query'
    touch()
  }

  // 切位置只换归属：条件本身跟着走，不顺手拨动 Query 的开关——用户刚把它关掉就该停在关掉
  function onLocationChange(row: ConditionRow, value: string) {
    if (match.value == null) return
    relocateCondition(match.value, row, value as ConditionLocation)
    lastConditionLocation.value = value as ConditionLocation
    touch()
  }

  function onRowName(row: ConditionRow, value: string) {
    setConditionName(row, value)
    touch()
  }

  function removeRow(row: ConditionRow) {
    if (match.value == null) return
    removeCondition(match.value, row)
    touch()
  }

  return {
    CONDITIONS_PANEL,
    expandedSections,
    lastConditionLocation,
    locationOptions,
    operatorOptionsFull,
    operatorOptionsHeader,
    conditionRows,
    needsValue,
    inertCount,
    queryParticipate,
    queryModeHint,
    inertHintText,
    querySuggestions,
    conditionName,
    toggleQueryMode,
    onMultiValueChange,
    expandConditions,
    onAddCondition,
    addQuerySuggestion,
    onLocationChange,
    onRowName,
    removeRow,
  }
}
