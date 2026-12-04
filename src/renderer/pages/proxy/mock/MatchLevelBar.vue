<template>
  <div class="section-card">
    <van-row class="switch-row enabled-row" align="center" :wrap="false">
      <span class="row-label">{{ $t('mock.match.enabled') }}</span>
      <span class="switch-hint hint">{{ $t('mock.match.enabledHint') }}</span>
      <van-switch :model-value="enabled" size="var(--app-switch-size)"
        @update:model-value="toggleEnabled" />
    </van-row>

    <van-row class="level-bar" align="center">
      <span class="bar-label">{{ $t('mock.match.levelLabel') }}</span>
      <van-radio-group :model-value="currentLevel" direction="horizontal" class="level-chips"
        @update:model-value="onLevelClick">
        <van-radio v-for="level in levels" :key="level" :name="level">{{ $t(`mock.match.level.${level}`)
          }}</van-radio>
      </van-radio-group>
    </van-row>
    <p class="level-hint hint">{{ $t(`mock.match.levelHint.${currentLevel}`) }}</p>
  </div>

  <!-- 切档的二次确认原先是一行内嵌预览条，与档位卡挤在同一条阅读流里，说明和按钮抢宽度；
       改成弹框确认后，差异清单有整宽可读。文案交给 van-dialog 的 message 渲染，
       才能吃到全站统一的标题/正文沟道与行高，点遮罩等同取消 -->
  <van-dialog
    v-model:show="confirmVisible"
    :title="confirmTitle" show-cancel-button close-on-click-overlay message-align="left"
    :message="confirmMessage"
    :confirm-button-text="$t('mock.match.apply')" :cancel-button-text="$t('common.cancel')"
    :confirm-button-disabled="pending?.reason === 'sourceMissing'"
    class="level-confirm"
    @confirm="applyPending" @cancel="emit('cancel')" />
</template>

<script lang="ts" setup>
import type { MockMatchLevel } from '@shared/mock.models'
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LevelPresetPreview } from './match'

const props = defineProps<{
  enabled: boolean
  levels: readonly MockMatchLevel[]
  currentLevel: MockMatchLevel
  pending: LevelPresetPreview | null
  diffLines: string[]
  toggleEnabled: (value: boolean) => void
  onLevelClick: (level: MockMatchLevel) => void
  applyPending: () => void
}>()

const emit = defineEmits<{ cancel: [] }>()
const { t } = useI18n()

// 弹框的标题/正文在收起时要跟着 Vant 的离场动画一起淡出，不能一置空就抽走内容；
// 所以这里缓存最后一份文案，pending 只负责触发显隐
const confirmVisible = ref(false)
const confirmTitle = ref('')
const confirmMessage = ref('')

// message 走 Van 的正文槽：有标题时顶距、左右沟道、行距都由全站统一的那套接管，逐条差异各占一行
watch(() => props.pending, preview => {
  if (preview == null) {
    confirmVisible.value = false
    return
  }
  confirmTitle.value = t('mock.match.confirmTitle', { level: t(`mock.match.level.${preview.level}`) })
  confirmMessage.value = preview.reason === 'sourceMissing'
    ? t('mock.match.sourceMissing')
    : props.diffLines.length === 0
      ? t('mock.match.diffEmpty')
      : props.diffLines.map(line => `· ${line}`).join('\n')
  confirmVisible.value = true
}, { immediate: true })

// 弹框自己收起（点遮罩 / 取消 / 按钮）时回抛取消，由档位组合逻辑清掉待应用预览
watch(confirmVisible, value => {
  if (!value) emit('cancel')
})
</script>

<style scoped>
/* 启用行的标签与档位行的标签共用同一档正文（text-2 + md） */
.bar-label,
.row-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
}

.row-label {
  flex: none;
  min-width: calc(var(--van-font-size-md) * 3.7);
}

/* 两行同卡之后，档位行的上距从跨卡的 sp-lg 收到 sp-md：启用与档位读成一组「这条记录怎么用」，
   留 sp-lg 会被读成两组（同卡内 .sub-block 那档间距是带分隔线的，这里没有线）。
   列间距仍 sp-lg，与卡片外那几行的标签列同节奏。 */
.level-bar {
  gap: var(--app-sp-lg);
  margin-top: var(--app-sp-md);
}

.level-chips {
  display: flex;
  gap: var(--app-sp-md);
  flex-wrap: wrap;
}

.level-hint {
  margin: var(--app-sp-sm) 0 0;
}

.switch-row {
  gap: var(--app-sp-lg);
  padding: var(--app-sp-xs) 0;
  /* 标签行一律占满控件那一档高度：开关与输入框切换时行高不变，纯文字行（Body）也和带控件的行同节奏。
     内容盒 28.6 + 上下内边距 2.6×2 = 33.8，与带输入框的行实测等高 */
  min-height: var(--app-control-height);
}

/* 独立成卡的标签行（Body）不自己加上下沟道：卡片本身已有 .section-card 的 lg 内边距，
   去掉后行高回到控件那一档，正好与折叠面板的标题行等高。区块内相邻的两行（允许多余参数 / 多值语义）
   仍走上面的间距，否则两行会贴在一起。
   优先级那行合进请求标识卡后带上了 .field-row，排除它才不会与同卡另两行的间距错开——那一档 padding
   是它和 Method / Path 行同高的依据。 */
.section-card>.switch-row:not(.field-row) {
  padding: 0;
}

/* 说明与开关同行排，空间不够时折的是说明自己，不能把开关挤扁 */
/* 三枚开关的盒高档位写在模板的 size 上，读 global.css 的 --app-switch-size（与 MockRuleMgr 头部开关、
   同排裸图标的字形同高，且随字号缩放）；原先这里写死 18px，既不跟字号也与图标不同档。这里只留不收缩。 */
.switch-row .van-switch {
  flex: none;
}

/* 同一条右缘竖线：Query 那一块三行的控制件（主开关、允许额外参数、多值语义）与「启用此记录」行的开关。
   两元素的行走模板上的 justify="space-between"，带说明的三元素行 space-between 会把说明推到正中、
   开关停在行中间，所以那一类行连同单选组都由这里钉住（说明文字一律留在控制件左侧）。
   选择器只列这两处、不放宽成 .section-card > .switch-row：请求标识卡的优先级开关同样挂 .switch-row，
   但它裹在 .switch-col 里与 Method / Path 的下拉同列，被这条推到行尾就毁掉那三行的列对齐。 */
.enabled-row>.van-switch {
  margin-left: auto;
}

.switch-hint {
  min-width: 0;
}
</style>
