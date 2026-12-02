import type { ProxyMock } from '@shared'
import type { MockMatchLevel, MockMatchRule } from '@shared/mock.models'
import type { ComputedRef } from 'vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LevelPresetPreview } from './match'
import { diffLinesOf, MATCH_LEVELS, previewLevel } from './match'

/**
 * 记录级启用与档位：启用只是打开/关闭这条记录，切档则先出预览、点「应用」才写回记录。
 * `touch` 是「用户手动改过条件」的唯一入口——改过就把档位打回自定义并收起预览。
 */
export function useLevelPreset(props: { record: ProxyMock.MockRecord },
  match: ComputedRef<MockMatchRule | undefined>) {
  const { t } = useI18n()
  const pending = ref<LevelPresetPreview | null>(null)
  const currentLevel = computed<MockMatchLevel>(() => match.value?.level ?? 'custom')

  function touch() {
    if (match.value != null && match.value.level !== 'custom') match.value.level = 'custom'
    pending.value = null
  }

  /**
   * 启用这一动作刻意不走 `touch()`：`canonicalMatch` 不含 enabled（也不含 level），
   * 把它当成手动编辑会把档位无故改成「自定义」，还会让指纹看起来要重算。
   */
  function toggleEnabled(value: boolean) {
    if (match.value == null) return
    match.value.enabled = value === true
  }

  function onLevelClick(level: MockMatchLevel) {
    if (match.value == null) return
    const preview = previewLevel(level, props.record)
    // 已在当前档位且条件无差异时不再弹预览
    if (!preview.changed || (match.value.level === level && preview.diff.empty)) {
      pending.value = null
      return
    }
    pending.value = preview
  }

  const diffLines = computed(() => diffLinesOf(pending.value, t))

  function applyPending() {
    if (pending.value == null || pending.value.reason === 'sourceMissing') return
    props.record.match = pending.value.match
    pending.value = null
  }

  return {
    MATCH_LEVELS,
    pending,
    currentLevel,
    touch,
    toggleEnabled,
    onLevelClick,
    diffLines,
    applyPending,
  }
}
