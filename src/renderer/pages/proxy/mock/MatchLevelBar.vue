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

  <van-row v-if="pending != null" class="section-card is-primary level-preview" align="center" :wrap="false">
    <div v-if="pending.reason === 'sourceMissing'" class="preview-warn">
      {{ $t('mock.match.sourceMissing') }}
    </div>
    <div v-else-if="diffLines.length === 0" class="preview-empty hint">{{ $t('mock.match.diffEmpty') }}</div>
    <van-row v-else class="preview-tags">
      <span v-for="(line, idx) in diffLines" :key="idx" class="preview-tag">{{ line }}</span>
    </van-row>
    <van-row class="preview-actions" :wrap="false">
      <van-button size="mini" plain class="match-mini-button" @click="emit('cancel')">{{ $t('common.cancel')
        }}</van-button>
      <van-button size="mini" type="primary" class="match-mini-button" :disabled="pending.reason === 'sourceMissing'"
        @click="applyPending">
        {{ $t('mock.match.apply') }}
      </van-button>
    </van-row>
  </van-row>
</template>

<script lang="ts" setup>
import type { MockMatchLevel } from '@shared/mock.models'
import type { LevelPresetPreview } from './match'

defineProps<{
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

.level-preview {
  gap: var(--app-sp-md);
  /* 外框、圆角、底色读 global.css 的 .section-card + is-primary；这里只留这一块的密排内边距 */
  padding: var(--app-sp-sm) var(--app-sp-md);
}

.preview-warn {
  flex: 1;
  color: var(--van-warning-color);
  font-size: var(--van-font-size-sm);
}

.preview-empty {
  flex: 1;
}

.preview-tags {
  flex: 1;
  gap: var(--app-sp-xs);
}

.preview-tag {
  padding: var(--app-sp-xs) var(--app-sp-lg);
  border-radius: var(--van-radius-sm);
  background: color-mix(in srgb, var(--van-primary-color) 12%, transparent);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-xs);
  line-height: 1.5;
}

.preview-actions {
  gap: var(--app-sp-xs);
  flex-shrink: 0;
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
