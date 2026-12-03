<template>
  <van-row class="switch-row body-mode-row" align="center" justify="space-between" :wrap="false">
    <span class="row-label">{{ $t('mock.match.bodyParticipate') }}</span>
    <span class="body-hint hint truncate" v-tip="bodyHintText">{{ bodyHintText }}</span>
    <van-switch :model-value="bodyMatch?.enabled === true" size="var(--app-switch-size)"
      @update:model-value="toggleBody" />
  </van-row>

  <!-- 方式与重复键判定只在参与时出现，与 Query 的两行设置同构 -->
  <div v-if="bodyMatch != null && bodyMatch.enabled" class="sub-block">
    <van-row class="switch-row" align="center" :wrap="false">
      <span class="row-label">{{ $t('mock.match.bodyLabel') }}</span>
      <van-radio-group :model-value="bodyMatch.mode" direction="horizontal" class="inline-radio"
        @update:model-value="onBodyModeChange">
        <van-radio v-for="mode in bodyModes" :key="mode" :name="mode">{{ $t(`mock.match.bodyModes.${mode}`)
          }}</van-radio>
      </van-radio-group>
    </van-row>
    <van-row v-if="bodyMatch.mode === 'form'" class="switch-row" align="center" :wrap="false">
      <span class="row-label">{{ $t('mock.match.multiValue') }}</span>
      <van-radio-group :model-value="bodyMatch.multiValue" direction="horizontal" class="inline-radio"
        @update:model-value="onBodyMultiValueChange">
        <van-radio name="any">{{ $t('mock.match.multiAny') }}</van-radio>
        <van-radio name="all">{{ $t('mock.match.multiAll') }}</van-radio>
      </van-radio-group>
    </van-row>
  </div>

  <div v-if="bodyMatch != null" class="sub-block">
    <van-collapse v-model="expandedBodySections" :border="false" class="condition-collapse">
      <van-collapse-item :name="bodyConditionsPanel" :border="false">
        <template #title>
          <van-row class="collapse-title" align="center" :wrap="false">
            <span class="sub-title">{{ $t('mock.match.conditions') }}</span>
            <van-tag round type="primary">{{ bodyMatch.conditions.length }}</van-tag>
            <span v-if="!bodyMatch.enabled && bodyMatch.conditions.length > 0" class="inert-hint hint truncate"
              v-tip="bodyInertHintText">{{ bodyInertHintText }}</span>
          </van-row>
        </template>
        <template #right-icon>
          <van-icon name="plus" class="icon-action action-glyph action-glyph--primary"
            v-tip="$t('mock.match.addCondition')" @click.stop="onAddBodyCondition" />
        </template>
        <div v-if="bodyMatch.conditions.length === 0" class="empty-tip hint">
          {{ $t('mock.match.bodyConditionEmpty') }}
        </div>
        <van-row v-for="(condition, idx) in bodyMatch.conditions" :key="idx" class="condition-row"
          :class="{ 'is-inert': !bodyMatch.enabled }" align="center" :wrap="false">
          <van-field v-if="bodyMatch.mode !== 'text'" :model-value="bodyKeyOf(condition)"
            class="control-field condition-key"
            :placeholder="$t(bodyMatch.mode === 'json' ? 'mock.match.bodyJsonPath' : 'mock.match.bodyFormKey')"
            @update:model-value="onBodyKeyChange(condition, $event)" />
          <mini-select :model-value="condition.op" class="match-select op-select" :options="bodyOperatorOptions"
            font-size="md" @update:model-value="emit('body-op', condition, $event)"
            @change="onBodyOpChange(condition)" />
          <van-field :model-value="condition.value" class="control-field condition-value"
            :disabled="!bodyNeedsValue(condition)"
            :placeholder="$t(bodyNeedsValue(condition) ? 'mock.match.conditionValue' : 'mock.match.conditionValueSkip')"
            @update:model-value="onValueUpdate(condition, $event)" />
          <van-icon name="cross" class="icon-action row-delete" @click="removeBodyRow(condition)" />
        </van-row>
      </van-collapse-item>
    </van-collapse>
  </div>
</template>

<script lang="ts" setup>
import type { MockBodyCondition, MockBodyMatch, MockBodyMode } from '@shared/mock.models'
import { bodyKeyOf } from './match'
import MiniSelect from '../../components/MiniSelect.vue'

interface Option {
  value: string
  label: string
}

const props = defineProps<{
  bodyMatch: MockBodyMatch | null
  bodyModes: readonly MockBodyMode[]
  bodyConditionsPanel: string
  bodyHintText: string
  bodyOperatorOptions: Option[]
  bodyInertHintText: string
  bodyNeedsValue: (condition: MockBodyCondition) => boolean
  toggleBody: (value: boolean) => void
  onBodyModeChange: (value: string | number | boolean) => void
  onBodyMultiValueChange: (value: string | number | boolean) => void
  onAddBodyCondition: () => void
  onBodyKeyChange: (condition: MockBodyCondition, value: string) => void
  onBodyOpChange: (condition: MockBodyCondition) => void
  removeBodyRow: (condition: MockBodyCondition) => void
  touch: () => void
}>()

const expandedBodySections = defineModel<string[]>('expandedBodySections', { required: true })
const emit = defineEmits<{
  'body-op': [condition: MockBodyCondition, value: string]
  'body-value': [condition: MockBodyCondition, value: string]
}>()

function onValueUpdate(condition: MockBodyCondition, value: string) {
  emit('body-value', condition, value)
  props.touch()
}
</script>

<style scoped>
.sub-title,
.row-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
}

.row-label {
  flex: none;
  min-width: calc(var(--van-font-size-md) * 3.7);
}

/* 小标题只负责说明，不参与让位：中文没有词边界，不锁收缩会被压成一字一行。
   折叠面板的「匹配条件」标题同款，那一行的计数标签与右侧 + 按钮各自定尺寸，挤的时候先缩说明文字。 */
.sub-title {
  flex: none;
}

/* 沟道只留在相邻两枚之间：末档那截右距算进单选组的盒宽，组顶到行尾后会把手柄从右缘往左推一档，
   与上方两枚开关错开——右缘竖线要三行同源，就得多出来的那段不留。 */
.inline-radio :deep(.van-radio:not(:last-child)) {
  margin-right: var(--app-sp-xl);
}

.inline-radio :deep(.van-radio__label) {
  font-size: var(--van-font-size-md);
}

/* 分组上边界统一走 Vant 单元格分割线：1px 线经 scaleY(.5) 落在视觉 0.5px，与单元格之间的线同款；
   留一档给上一组收尾、贴紧下一组，上下各留一档会把这一组推离标题 */
.sub-block {
  position: relative;
  margin-top: var(--app-sp-lg);
  padding-top: var(--app-sp-lg);
}

.sub-block::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  border-top: 1px solid var(--van-border-color);
  transform: scaleY(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

/* 匹配条件用折叠面板，标题行贴合区块样式，内容区不额外缩进 */
/* 标题行按控件那一档定高：Vant 的 24px 单元格行高是死值，不随字号走，且右侧 + 按钮本来就把行撑到等高 */
.condition-collapse :deep(.van-collapse-item > .van-cell) {
  padding: 0;
  line-height: var(--app-control-height);
}

.condition-collapse :deep(.van-collapse-item__content) {
  padding: var(--app-sp-xs) 0 0;
}

.condition-collapse :deep(.van-collapse-item__title) {
  min-width: 0;
}

/* 折叠态也要看得出条件数与置灰说明，标题里的计数标签紧跟文字、间距同档 */
.collapse-title {
  gap: var(--app-sp-md);
}

.empty-tip {
  padding: var(--app-sp-xs) 0;
}

.condition-row {
  gap: var(--app-sp-sm);
  margin-bottom: var(--app-sp-sm);
}

.condition-key {
  /* 多了一列位置，键名列要能让位：地板按「参数名」三个字留，压到地板由输入自身裁切 */
  flex: 0 1 26%;
  min-width: calc(var(--van-font-size-md) * 5);
}

/* 8.5 档是按英文留的，运算符里最长的「不存在 / Not exists」只要 6.2 档，多出来的宽度让给期望值。
   并入忽略行后 Query 侧多出「忽略 / Ignore」一档，两侧都比现档短，Header 侧反而少一档，宽度不动 */
.op-select {
  width: calc(var(--van-font-size-md) * 6.2);
}

.condition-value {
  /* basis 不能留 auto：Vant 的 .van-cell 自带 width:100%，auto 会让值列按整行宽参加收缩，
     把同行的键名列（0 1 26%）压掉一半。0 基准＝只吃余量，键名列才拿得到设计里那 26%。 */
  flex: 1 1 0;
  min-width: 0;
}

/* 无值运算符（存在/不存在/忽略）下值列的下划线改虚线：Vant 的禁用只灰文本（--van-field-input-disabled-text-color），
   线照旧会看着像待填。只改下边那一条——其余三边没画线，写 border-style 会把它们按默认 medium 长出 3px 虚框。
   不用 opacity 收——.is-inert 行已经压了 0.55，再乘一次这格就没了。 */
.condition-value.van-field--disabled::after {
  border-bottom-style: dashed;
}

/* 删除格与同行控件等高：定边长留在站点，圆角与 hover 底色读 global.css 的 .icon-action。
   Vant 图标自带 line-height:1，靠行高而不是内边距居中，所以这里把公共内边距压回 0，方格才不会被撑大。 */
.row-delete {
  padding: 0;
  width: var(--app-control-height);
  height: var(--app-control-height);
  line-height: var(--app-control-height);
  text-align: center;
  color: var(--van-danger-color);
}

.is-inert {
  /* 「写着但不生效」的条件行压这一档：成因两种——键上已有忽略行，或 Query 参数整段关掉。
     留在原位才看得懂数据没丢，压暗才读得出它现在不比。 */
  opacity: 0.55;
}

/* 标题行里紧跟计数 tag：单行不换行，宽度不够由说明自己省略，完整句子留在 title 上。
   min-width:0 是让位链的关键——不写它，这条文字的 min-content 会顶着 Vant 单元格的标题列，
   把右侧的 + 按钮挤出面板。 */
.inert-hint {
  flex: 0 1 auto;
  min-width: 0;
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
.sub-block .switch-row>.van-switch,
.sub-block .switch-row .inline-radio {
  margin-left: auto;
}

/* Body 卡与 Query 卡同一套排法：开关行 + 参与时的设置行 + 可折叠的条件表 */
/* 说明紧跟标题、与开关同处一行；宽度不足时省略，全文走 tooltip */
.body-hint {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.match-select {
  flex: none;
}
</style>
