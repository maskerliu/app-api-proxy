<template>
  <div class="section-card">
    <van-row class="switch-row enabled-row" align="center" :wrap="false">
      <span class="row-label">{{ $t('mock.match.enabled') }}</span>
      <span class="switch-hint hint">{{ $t('mock.match.enabledHint') }}</span>
      <van-switch :model-value="enabled" size="var(--app-switch-size)"
        @update:model-value="toggleEnabled" />
    </van-row>

    <!-- 记录关闭后，卡内其余操作（档位、优先级）一起停用；开关本身留在外面，是唯一的恢复入口 -->
    <div class="level-body" :class="{ 'is-disabled': !enabled }" :inert="!enabled">
      <van-row class="level-bar" align="center" :wrap="false">
        <span class="bar-label">{{ $t('mock.match.levelLabel') }}</span>
        <span class="level-hint hint truncate"
          v-tip="$t(`mock.match.levelHint.${currentLevel}`)">{{ $t(`mock.match.levelHint.${currentLevel}`) }}</span>
        <van-radio-group :model-value="currentLevel" direction="horizontal" class="level-chips"
          @update:model-value="onLevelClick">
          <van-radio v-for="level in levels" :key="level" :name="level">{{ $t(`mock.match.level.${level}`)
            }}</van-radio>
        </van-radio-group>
      </van-row>
      <!-- 档位卡内的追加行（优先级）：由父组件插槽注入，状态与校验留在父作用域 -->
      <slot />
    </div>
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
/* 启用行的标签与档位行的标签共用同一档正文（text-2 + md），并共用同一列宽：
   以「启用此记录」五字定宽，档位标题不换行、后面的说明从同一竖线起笔 */
.bar-label,
.row-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
  flex: none;
  min-width: calc(var(--van-font-size-md) * 5);
  white-space: nowrap;
}

/* 两行同卡之后，档位行的上距从跨卡的 sp-lg 收到 sp-md：启用与档位读成一组「这条记录怎么用」，
   留 sp-lg 会被读成两组（同卡内 .sub-block 那档间距是带分隔线的，这里没有线）。
   列间距仍 sp-lg，与卡片外那几行的标签列同节奏。 */
.level-bar {
  gap: var(--app-sp-lg);
  margin-top: var(--app-sp-md);
}

/* 记录关闭时档位与优先级整块置灰：inert 已拦住点击与焦点，这里只补视觉提示 */
.level-body.is-disabled {
  opacity: .55;
}

.level-chips {
  display: flex;
  gap: var(--app-sp-md);
  /* 档位组整组不换行也不再被挤压：空间不够时让左侧说明先收（省略号），
     档位始终排在同一行，右缘仍钉在行尾 */
  flex: none;
  flex-wrap: nowrap;
  margin-left: auto;
  justify-content: flex-end;
}

/* Vant 给每个横向单选项都带右外边距（含最后一枚），会把整组的视觉右缘往左缩一截，
   与本组 gap 叠成双倍间距；这里统一去掉，间距只由 gap 决定 */
.level-chips :deep(.van-radio) {
  margin-right: 0;
}

/* 说明与档位同行排在标签之后：可收缩，放不下时打点收尾（全文走 v-tip），不把单选组挤走 */
.level-hint {
  flex: 0 1 auto;
  min-width: 0;
  margin: 0;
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
   选择器只列这两处、不放宽成 .section-card > .switch-row：卡里由父组件插槽注入的优先级行也挂 .switch-row，
   行内边距归父组件自己管，放宽会把两边的节奏绑定在一起。 */
.enabled-row>.van-switch {
  margin-left: auto;
}

.switch-hint {
  min-width: 0;
}
</style>
