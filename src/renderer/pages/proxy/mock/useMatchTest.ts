import { matchMockRecord } from '@shared'
import type { ProxyMock } from '@shared'
import type {
  MatchMockResponse, MockMatchRule, MockMissDiagnostic, MockMissFailure,
} from '@shared/mock.models'
import { MOCK_MAX_BODY_MATCH_BYTES } from '@shared/mock.models'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { showNotify } from 'vant'
import type { ConditionLocation } from './match'
import { addIgnoreRow, orderingLabelKey, previewLevel, testSeedOf } from './match'

interface MatchTestDeps {
  expandConditions: () => void
  lastConditionLocation: Ref<ConditionLocation>
}

/**
 * 测试匹配：发出一次与运行时同口径的匹配请求，命中给命中卡，未命中把诊断交给未命中面板。
 * 面板里的「忽略该参数」「放宽档位」会直接写回当前草稿，所以需要条件表的展开与「+」归属。
 */
export function useMatchTest(props: { record: ProxyMock.MockRecord },
  match: ComputedRef<MockMatchRule | undefined>, touch: () => void, deps: MatchTestDeps) {
  const { t } = useI18n()
  const testing = ref(false)
  const testError = ref('')
  const testMethod = ref('ANY')
  const testUrl = ref('')
  const testBody = ref('')
  const testHit = ref<MatchMockResponse | null>(null)
  const testMiss = ref<MockMissDiagnostic | null>(null)
  // 命中行只让 URL 段单行省略，匹配等级固定可见
  const testHitUrlText = computed(() => {
    const hit = testHit.value
    if (hit == null) return ''
    const record = hit.record?.name || hit.record?.url || hit.recordId
    return t('mock.match.testHitUrl', { record })
  })
  const testHitLevelText = computed(() => t('mock.match.testHitLevel', {
    level: testHit.value?.meta?.level ? t(`mock.match.level.${testHit.value.meta.level}`) : '-',
  }))

  function seedTest() {
    const seed = testSeedOf(props.record)
    testMethod.value = seed.method || 'ANY'
    testUrl.value = seed.url ?? ''
  }

  async function runTest() {
    const url = testUrl.value.trim()
    if (url === '') {
      testError.value = t('mock.match.testUrlRequired')
      return
    }
    // 非 POST 不展示请求体，切换方法后残留的文本也不能带进这次测试
    const body = testMethod.value === 'POST' ? testBody.value ?? '' : ''
    // 与运行时同一个上限：超了连判定入口都不进，避免测试给出与真实请求不一致的命中
    if (new TextEncoder().encode(body).length > MOCK_MAX_BODY_MATCH_BYTES) {
      testError.value = t('mock.match.testBodyTooLarge')
      return
    }
    if (props.record?.ruleId == null || testing.value) return
    testing.value = true
    testError.value = ''
    testHit.value = null
    testMiss.value = null
    try {
      const result = await matchMockRecord({
        ruleId: props.record.ruleId,
        method: testMethod.value,
        url,
        headers: props.record.source?.headers,
        body,
      }, { silentError: true })
      if (result?.matched) testHit.value = result
      else testMiss.value = result?.meta?.miss ?? null
      if (!result?.matched && testMiss.value == null) testError.value = t('mock.match.testNotEnabled')
    } catch (err) {
      testError.value = t('mock.match.testFailed')
    } finally {
      testing.value = false
    }
  }

  // 测试面板中的「忽略该参数」写回当前草稿，保存后即可命中
  function onIgnoreMissKey(failure: MockMissFailure) {
    if (match.value == null || failure?.key == null) return
    addIgnoreRow(match.value, failure.key)
    deps.lastConditionLocation.value = 'query'
    // 忽略行藏在折叠面板里，不展开就等于点完只有一句提示、看不出数据改了哪
    deps.expandConditions()
    touch()
    testMiss.value = null
    showNotify({ message: t('mock.match.ignoreApplied', { key: failure.key }), type: 'success', duration: 800 })
  }

  function onLoosen() {
    if (match.value == null) return
    const preview = previewLevel('loose', props.record)
    props.record.match = preview.match
    testMiss.value = null
    showNotify({ message: t('mock.match.loosenApplied'), type: 'success', duration: 800 })
  }

  return {
    testing,
    testError,
    testMethod,
    testUrl,
    testBody,
    testHit,
    testMiss,
    testHitUrlText,
    testHitLevelText,
    orderingLabelKey,
    seedTest,
    runTest,
    onIgnoreMissKey,
    onLoosen,
  }
}
