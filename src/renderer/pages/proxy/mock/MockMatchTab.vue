<template>
  <div class="match-tab">
    <!-- 记录级启用与档位同属「这条记录怎么用」，2026-11-25 合成一张卡（改前启用独占一张只有一行的卡、档位裸在卡外）。
         启用仍排在档位之前：导入的记录一律带着停用标记落库，这一枚是把它打开的唯一入口，
         放在档位后面会让人以为档位才是这条记录开不开的关键 -->
    <MatchLevelBar :enabled="match.enabled !== false" :levels="MATCH_LEVELS" :current-level="currentLevel"
      :pending="pending" :diff-lines="diffLines" :toggle-enabled="toggleEnabled" :on-level-click="onLevelClick"
      :apply-pending="applyPending" @cancel="pending = null">
      <!-- 手动优先级只在「按优先级排序」时有意义，跟档位同卡读成一组「这条记录参与匹配的档位」。
           原先为对齐 Method / Path 下拉而套的定宽开关列已随卡片搬迁去掉：这里没有下拉列可对，
           开关紧跟标签，数字框随开启出现，说明常驻行尾 -->
      <van-row class="priority-row field-row switch-row" align="center" :wrap="false">
        <span class="row-label">{{ $t('mock.match.priority') }}</span>
        <van-field v-if="match.priority != null" ref="priorityField" v-model="priorityText" type="digit"
          class="control-field priority-input" />
        <span class="switch-hint hint truncate" v-tip="priorityTip">{{ priorityTip }}</span>
        <van-switch :model-value="match.priority != null" size="var(--app-switch-size)"
          @update:model-value="togglePriority" />
      </van-row>
    </MatchLevelBar>

    <!-- 记录关闭后，本页其余操作（请求标识、条件、Body、稳定性、试匹配）一并停用：
         原生 inert 连点击、焦点与键盘一起拦掉，置灰只做提示；启用开关留在上面作为恢复入口 -->
    <div class="match-body" :class="{ 'is-disabled': match.enabled === false }" :inert="match.enabled === false">
      <div class="section-card">
      <van-row class="section-title" align="center" justify="space-between" :wrap="false">
        {{ $t('mock.match.identity') }}
      </van-row>
      <van-row class="field-row identity-row" align="center" :wrap="false">
        <span class="row-label">{{ $t('mock.match.method') }}</span>
        <mini-select v-model="match.method" class="match-select method-select" :options="methodOptions" font-size="md"
          @change="touch" />
        <van-field ref="hostField" class="control-field match-field" :label="$t('mock.match.host')" v-model="match.host"
          :placeholder="$t('mock.match.hostPlaceholder')" @update:model-value="touch" />
      </van-row>
      <van-row class="field-row identity-row path-row" align="center">
        <span class="row-label">{{ $t('mock.match.path') }}</span>
        <mini-select v-model="match.pathType" class="match-select path-type-select" :options="pathTypeOptions"
          font-size="md" @change="touch" />
        <van-field ref="pathField" class="control-field path-input" v-model="match.path"
          :placeholder="$t('mock.match.pathPlaceholder')" @update:model-value="touch" />
      </van-row>
      <van-row v-if="match.pathOriginal && match.pathOriginal !== match.path" class="path-original hint" align="center"
        :wrap="false">
        <span>{{ $t('mock.match.pathParameterized', { original: match.pathOriginal, path: match.path }) }}</span>
        <van-icon class="iconfont icon-undo icon-action action-glyph action-glyph--primary"
          v-tip="$t('mock.match.restorePath')" :aria-label="$t('mock.match.restorePath')" @click="restorePath" />
      </van-row>
      <!-- Path 匹配的两个布尔选项原先没有控件，只能去已下线的「原始」页改 JSON；
           收进请求标识卡后与 Method / Path 同卡，改动同样经 touch 打回自定义档位 -->
      <van-row class="field-row identity-row switch-row path-option-row" align="center" :wrap="false">
        <span class="row-label">{{ $t('mock.match.pathOptions') }}</span>
        <div class="path-option" v-tip="$t('mock.match.ignoreCaseHint')">
          <span class="path-option-label">{{ $t('mock.match.ignoreCase') }}</span>
          <van-switch :model-value="match.pathIgnoreCase === true" size="var(--app-switch-size)"
            @update:model-value="togglePathIgnoreCase" />
        </div>
        <div class="path-option" v-tip="$t('mock.match.ignoreSlashHint')">
          <span class="path-option-label">{{ $t('mock.match.ignoreSlash') }}</span>
          <van-switch :model-value="match.ignoreTrailingSlash !== false" size="var(--app-switch-size)"
            @update:model-value="toggleIgnoreSlash" />
        </div>
      </van-row>
    </div>

    <!-- 「Query 参数参与匹配」与「匹配条件」原是两张卡。并表之后忽略成了条件表里的一行，两块的归属本就重合，
         再分两卡会把 Header 条件挂到 Query 名下；这里合成一张，主开关降为卡内第一行（开关仍顶到行尾，与改前卡标题那一排同法），
         条件表的折叠标题留在下方。折叠只收条件行，不收开关与说明——
         开关关掉时「这段其实不生效」必须一眼读得到，抽走控件会让卡片高度随开关跳。 -->
    <div ref="conditionsSection" class="section-card">
      <ConditionTable v-model:expanded-sections="expandedSections" v-model:allow-extra="match.query.allowExtra"
        :condition-rows="conditionRows" :inert-count="inertCount" :query-participate="queryParticipate"
        :query-mode-hint="queryModeHint" :inert-hint-text="inertHintText" :query-suggestions="querySuggestions"
        :location-options="locationOptions" :operator-options-full="operatorOptionsFull"
        :operator-options-header="operatorOptionsHeader" :multi-value="match.query.multiValue"
        :conditions-panel="CONDITIONS_PANEL" :condition-name="conditionName" :needs-value="needsValue"
        :toggle-query-mode="toggleQueryMode" :on-multi-value-change="onMultiValueChange"
        :on-add-condition="onAddCondition" :add-query-suggestion="addQuerySuggestion"
        :on-location-change="onLocationChange" :on-row-name="onRowName" :remove-row="removeRow" :touch="touch"
        @row-op="onConditionOpChange" @row-value="onConditionValueChange" />
    </div>

    <!-- Body 是可选第六维：开关关闭时条件行保留但置灰，重新打开即可继续编辑；
         方式切换会清空旧行（三种方式的行结构不同），有行时先确认再清；
         卡片只对 POST 规则展示，其余方法没有请求体可判 -->
    <div v-if="match?.method === 'POST'" ref="bodySection" class="section-card">
      <BodyConditionPanel v-model:expanded-body-sections="expandedBodySections" :body-match="bodyMatch"
        :body-modes="BODY_MODES" :body-conditions-panel="BODY_CONDITIONS_PANEL" :body-hint-text="bodyHintText"
        :body-operator-options="bodyOperatorOptions" :body-inert-hint-text="bodyInertHintText"
        :body-needs-value="bodyNeedsValue" :toggle-body="toggleBody" :on-body-mode-change="onBodyModeChange"
        :on-body-multi-value-change="onBodyMultiValueChange" :on-add-body-condition="onAddBodyCondition"
        :on-body-key-change="onBodyKeyChange" :on-body-op-change="onBodyOpChange"
        :remove-body-row="removeBodyRow" :touch="touch" @body-op="onBodyOpInput"
        @body-value="onBodyValueInput" />
    </div>

    <mock-stability-panel :record="record" />

    <MatchTestPanel v-model:test-method="testMethod" v-model:test-url="testUrl" v-model:test-body="testBody"
      :method-options="methodOptions" :testing="testing" :test-error="testError" :test-hit="testHit"
      :test-miss="testMiss" :test-hit-url-text="testHitUrlText" :test-hit-level-text="testHitLevelText"
      :ordering-label-key="orderingLabelKey" :seed-test="seedTest" :run-test="runTest"
      :on-ignore-miss-key="onIgnoreMissKey" :on-loosen="onLoosen" @edit="testMiss = null" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { ProxyMock } from '@shared'
import type { MockBodyCondition, MockQueryOperator } from '@shared/mock.models'
import type { FieldInstance } from 'vant'
import { nextTick, onMounted, ref } from 'vue'
import MiniSelect from '../../components/MiniSelect.vue'
import BodyConditionPanel from './BodyConditionPanel.vue'
import ConditionTable from './ConditionTable.vue'
import MatchLevelBar from './MatchLevelBar.vue'
import MatchTestPanel from './MatchTestPanel.vue'
import MockStabilityPanel from './MockStabilityPanel.vue'
import type { ConditionRow } from './match'
import { useBodyConditions } from './useBodyConditions'
import { useConditionRows } from './useConditionRows'
import { useLevelPreset } from './useLevelPreset'
import { useMatchIdentity } from './useMatchIdentity'
import { useMatchRules } from './useMatchRules'
import { useMatchTest } from './useMatchTest'

const props = defineProps<{ record: ProxyMock.MockRecord }>()

// 编辑器实例与 DOM 引用只服务模板和 focusField，和组合逻辑无关，留在组件里
const hostField = ref<FieldInstance>()
const pathField = ref<FieldInstance>()
const priorityField = ref<FieldInstance>()
const conditionsSection = ref<HTMLElement>()
const bodySection = ref<HTMLElement>()

const { match, ensureMatch, onRecordSwitch } = useMatchRules(props)
const {
  MATCH_LEVELS, pending, currentLevel, touch, toggleEnabled, onLevelClick, diffLines, applyPending,
} = useLevelPreset(props, match)
const {
  methodOptions, pathTypeOptions, priorityText, togglePriority, priorityTip, restorePath,
  togglePathIgnoreCase, toggleIgnoreSlash,
} = useMatchIdentity(match, touch)
const {
  CONDITIONS_PANEL, expandedSections, lastConditionLocation, locationOptions, operatorOptionsFull,
  operatorOptionsHeader, conditionRows, needsValue, inertCount, queryParticipate, queryModeHint,
  inertHintText, querySuggestions, conditionName, toggleQueryMode, onMultiValueChange, expandConditions,
  onAddCondition, addQuerySuggestion, onLocationChange, onRowName, removeRow,
} = useConditionRows(props, match, touch)
const {
  BODY_MODES, BODY_CONDITIONS_PANEL, expandedBodySections, bodyMatch, bodyHintText, bodyOperatorOptions,
  bodyInertHintText, bodyNeedsValue, toggleBody, onBodyModeChange, onBodyMultiValueChange,
  onAddBodyCondition, onBodyKeyChange, onBodyOpChange, removeBodyRow,
} = useBodyConditions(match, touch)
const {
  testing, testError, testMethod, testUrl, testBody, testHit, testMiss, testHitUrlText, testHitLevelText,
  orderingLabelKey, seedTest, runTest, onIgnoreMissKey, onLoosen,
} = useMatchTest(props, match, touch, { expandConditions, lastConditionLocation })

onMounted(() => {
  ensureMatch()
  seedTest()
})

// 换记录后的清理：重铺测试种子，并清掉上一条留下的请求体、档位预览与测试结果。
// 各份状态分属不同 composable，只有组合根知道它们要一起清，所以登记在这里。
onRecordSwitch(() => {
  seedTest()
  testBody.value = ''
  pending.value = null
  testHit.value = null
  testMiss.value = null
})

// 条件行的运算符与值列由子组件回传，写回的是同一批条件对象；改动仍走 touch 打回自定义档位。
function onConditionOpChange(row: ConditionRow, value: string) {
  row.condition.op = value as MockQueryOperator
}

function onConditionValueChange(row: ConditionRow, value: string) {
  row.condition.value = value
}

function onBodyOpInput(condition: MockBodyCondition, value: string) {
  (condition as { op: string }).op = value
}

function onBodyValueInput(condition: MockBodyCondition, value: string) {
  condition.value = value
}

// 条件行合并后 query/header 两类校验错误落在同一区块，只看 code 分不开：
// queryOperatorInvalid 既可能是档位非法也可能是运算符非法，归属要靠 field
function focusField(code: string, field?: string) {
  if (match.value == null) ensureMatch()
  if (code === 'methodInvalid') {
    conditionsSection.value?.scrollIntoView({ block: 'nearest' })
    return
  }
  if (code === 'hostInvalid') {
    hostField.value?.focus()
    return
  }
  if (code === 'pathEmpty' || code.startsWith('pathRegex')) {
    pathField.value?.focus()
    return
  }
  if (code === 'priorityInvalid') {
    priorityField.value?.focus()
    return
  }
  // Body 方式/路径/正则各有独立错误码，统一滚进 Body 卡；卡内三列都可能落错，不猜具体控件
  if (code.startsWith('body')) {
    bodySection.value?.scrollIntoView({ block: 'nearest' })
    return
  }
  if (code.startsWith('header') || field?.includes('.conditions[') === true) {
    focusConditions()
    return
  }
  // Query 侧其它错误（如 queryModeInvalid）只把本卡滚进视野，不聚焦：那一档的控件是主开关，而 Vant 的开关渲染成
  // div[role=switch]、卡里没有属于它的 input。改前这张 Query 卡里还有忽略名单的输入框可指，名单并入条件表之后就
  // 一直是空查；并卡之后同一句会落到条件表第一行的键名框——错误说的是档位，光标却跳进条件行，所以宁可只滚。
  // 要真聚焦控件得改指 .query-mode-row .van-switch（它是 tabindex=0 可聚焦的）。
  conditionsSection.value?.scrollIntoView({ block: 'nearest' })
}

// 折叠起来就没有条件行可定位，先展开再找。
// 选择器点明 .condition-row：条件校验的错要落进的就是那一行，不靠「卡里第一个 input 恰好是它」这个巧合——
// 并卡之后这张卡上方还摆着 Query 的开关与说明，那两样在 Vant 4 里都不产出 input，所以今天两种写法确实等价。
function focusConditions() {
  expandConditions()
  conditionsSection.value?.scrollIntoView({ block: 'nearest' })
  nextTick(() => {
    const input = conditionsSection.value?.querySelector('.condition-row input') as HTMLInputElement
    input?.focus()
  })
}

defineExpose({ focusField })
</script>

<style scoped>
.match-tab {
  /* 控件高度读全局 --app-control-height（原先这里另起一个同值别名，子面板要跨文件继承它）；
     只留本 tab 自己的密排内边距档 */
  --match-control-padding-y: calc(var(--van-font-size-md) * 0.3);
  --mini-select-bar-height: var(--app-control-height);
  /* 控件列单源：Method / Path 两枚下拉与优先级行的开关列同宽，三行的第二列同中线、
     第三列（Host / Path / 优先级数字框）才同左缘起笔 */
  --match-select-width: calc(var(--van-font-size-md) * 6.8);
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-lg);
  padding-bottom: var(--app-sp-lg);
}

/* 关闭记录后除启用开关外的内容统一停用：结构与间距保持不变，置灰只做提示，交互由 inert 拦 */
.match-body {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-lg);
}

.match-body.is-disabled {
  opacity: .55;
}

/* 宿主表单的 mini 按钮统一提到 sm；专用类挡住 :deep 穿透到子面板 */
.match-tab :deep(.van-button--mini.match-mini-button) {
  height: var(--app-control-height);
  padding: 0 var(--match-control-padding-y);
  font-size: var(--van-font-size-sm);
  box-sizing: border-box;
}

/* 行标签的正文档（text-2 + md），列宽由 .row-label 自己补 */
.row-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
}

.section-title {
  /* 字号/字重见 global.css 的 .section-title；颜色与卡内「Query匹配」那一行同为次级文字色，
     两块的卡标题才读成同一档。这里只留这一行自己的排布 */
  color: var(--van-text-color-2);
  gap: var(--app-sp-lg);
  margin-bottom: var(--app-sp-md);
}

.field-row {
  gap: var(--app-sp-lg);
  padding: var(--app-sp-xs) 0;
}

.row-label {
  flex: none;
  min-width: calc(var(--van-font-size-md) * 3.7);
}

/* 请求标识两行统一：首列标签固定列宽、置灰、右对齐，控件同宽描边 */
.identity-row .row-label {
  width: calc(var(--van-font-size-md) * 4.8);
  min-width: calc(var(--van-font-size-md) * 4.8);
  text-align: right;
}

/* Host 与响应行的「状态码」对齐到同一个样子：标签收进框内，下划线连着标签一起压住。
   行外标签只能贴在家门口（定宽右对齐会在方法下拉和它之间留一截没有归属的空档），但线就断在输入框左缘。
   标签排法照 MockResponseForm 的 .status-field 那一档：不吃 Vant 默认的 6.2em 标签列，随文字收缩。
   这两处同规格，等编辑器头部那两格的标签间距定了再一起上提。 */
.match-field :deep(.van-field__label) {
  flex: none;
  width: auto;
  margin-right: var(--app-sp-sm);
  font-size: var(--van-font-size-md);
}

/* 下划线控件的外观（高 / 左右内边距 / 下边那条约 1px 的线）与 Field 内部适配见 global.css 的 .control-field，
   这里只留每一格在行里占多宽 */
.match-field,
.path-input {
  flex: 1 1 auto;
  min-width: 0;
}

.match-select {
  flex: none;
}

/* Method / Path 两枚下拉同宽（两行标签已经都是 4.8 档对齐左缘，只差右缘）：按 Method 那一档，
   它要装最长的 OPTIONS，往下收到 Path 原先的 6.3 档会让两个使用点（这里 + 试匹配行）一起变窄。 */
.method-select,
.path-type-select {
  width: var(--match-select-width);
}

.path-input {
  flex: 1 1 calc(var(--van-font-size-md) * 12.3);
}

.path-original {
  gap: var(--app-sp-lg);
  margin-top: var(--app-sp-sm);
  word-break: break-all;
}

/* Path 选项行的标签列按内容放宽：中文「Path 选项」正好落在 4.8em 的列宽里，
   英文 "Path options" 更宽，不许换行把这一行撑高 */
.path-option-row .row-label {
  width: auto;
  min-width: calc(var(--van-font-size-md) * 4.8);
}

/* 两个布尔选项并排：选项名在前、开关在后；组间距由行内 gap 统一给，选项自己不再加外边距 */
.path-option {
  display: flex;
  align-items: center;
  gap: var(--app-sp-md);
  flex: none;
}

.path-option-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
  white-space: nowrap;
}

.switch-row {
  gap: var(--app-sp-lg);
  padding: var(--app-sp-xs) 0;
  /* 标签行一律占满控件那一档高度：开关与输入框切换时行高不变，纯文字行（Body）也和带控件的行同节奏。
     内容盒 28.6 + 上下内边距 2.6×2 = 33.8，与带输入框的行实测等高 */
  min-height: var(--app-control-height);
}

/* 说明与开关同行排，空间不够时折的是说明自己，不能把开关挤扁 */
/* 三枚开关的盒高档位写在模板的 size 上，读 global.css 的 --app-switch-size（与 MockRuleMgr 头部开关、
   同排裸图标的字形同高，且随字号缩放）；原先这里写死 18px，既不跟字号也与图标不同档。这里只留不收缩。 */
.switch-row .van-switch {
  flex: none;
}

.switch-hint {
  min-width: 0;
}

/* 优先级行搬进档位卡后与卡内两行同节奏：上距一档 sp-md，标签列同宽 5em 且左对齐
   （不再走请求标识卡 4.8em 右对齐那一套），开关紧跟标签，数字框随开启出现 */
.priority-row {
  margin-top: var(--app-sp-md);
}

.priority-row .row-label {
  flex: none;
  min-width: calc(var(--van-font-size-md) * 5);
  white-space: nowrap;
}

/* 开关钉在行尾，与「启用此记录」那颗同一条右缘；数字框与说明留在左侧 */
.priority-row .van-switch {
  margin-left: auto;
}

/* 外框尺寸、内边距与下划线读 global.css 的 .control-field（与 Compare 那几格同源），
   这里只留「这一格占多宽」：数字框不该撑满整行，窄到装不下时让位的是右侧说明（.switch-hint 的 min-width:0）。 */
.priority-input {
  flex: none;
  width: calc(var(--van-font-size-md) * 7.4);
}
</style>
