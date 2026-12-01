<template>
  <div class="match-tab">
    <!-- 记录级启用与档位同属「这条记录怎么用」，2026-11-25 合成一张卡（改前启用独占一张只有一行的卡、档位裸在卡外）。
         启用仍排在档位之前：导入的记录一律带着停用标记落库，这一枚是把它打开的唯一入口，
         放在档位后面会让人以为档位才是这条记录开不开的关键 -->
    <div class="section-card">
      <van-row class="switch-row enabled-row" align="center" :wrap="false">
        <span class="row-label">{{ $t('mock.match.enabled') }}</span>
        <span class="switch-hint hint">{{ $t('mock.match.enabledHint') }}</span>
        <van-switch :model-value="match.enabled !== false" size="var(--app-switch-size)"
          @update:model-value="toggleEnabled" />
      </van-row>

      <van-row class="level-bar" align="center">
        <span class="bar-label">{{ $t('mock.match.levelLabel') }}</span>
        <van-radio-group :model-value="currentLevel" direction="horizontal" class="level-chips"
          @update:model-value="onLevelClick">
          <van-radio v-for="level in MATCH_LEVELS" :key="level" :name="level">{{ $t(`mock.match.level.${level}`)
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
        <van-button size="mini" plain class="match-mini-button" @click="pending = null">{{ $t('common.cancel')
          }}</van-button>
        <van-button size="mini" type="primary" class="match-mini-button" :disabled="pending.reason === 'sourceMissing'"
          @click="applyPending">
          {{ $t('mock.match.apply') }}
        </van-button>
      </van-row>
    </van-row>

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
        <van-button size="mini" plain type="primary" class="restore-path match-mini-button" @click="restorePath">
          {{ $t('mock.match.restorePath') }}
        </van-button>
      </van-row>
      <!-- 优先级原先独占一张卡，合进来后与 Method / Path 共用首列那 4.8md 标签列（标签随之从「手动优先级」
           收成「优先级」——列宽装不下五个汉字，而开关本身就分手动/自动，不必在标签里说满）。
           开关单独套一层与上方下拉同宽的列：开关盒只有 1.8em + 4px，直接排在标签后会把数字框整体往左推，
           右邻的输入框就对不上 Host / Path 的左缘。
           输入框一并换到全局 .control-field：同组里不能出现两种下划线，Vant 单元格默认那条是 scaleY(.5)
           的半像素线、还按 --van-cell-horizontal-padding 缩进，比相邻两行的 1px 实线短一截。
           说明文字常驻一整句（开关侧不再有 v-else 换控件）：开着说方向，关着说这条规则按什么排。 -->
      <van-row class="field-row identity-row switch-row" align="center" :wrap="false">
        <span class="row-label">{{ $t('mock.match.priority') }}</span>
        <div class="switch-col">
          <van-switch :model-value="match.priority != null" size="var(--app-switch-size)"
            @update:model-value="togglePriority" />
        </div>
        <van-field v-if="match.priority != null" ref="priorityField" v-model="priorityText" type="digit"
          class="control-field priority-input" />
        <span class="switch-hint hint truncate" v-tip="priorityTip">{{ priorityTip }}</span>
      </van-row>
    </div>

    <!-- 「Query 参数参与匹配」与「匹配条件」原是两张卡。并表之后忽略成了条件表里的一行，两块的归属本就重合，
         再分两卡会把 Header 条件挂到 Query 名下；这里合成一张，主开关降为卡内第一行（开关仍顶到行尾，与改前卡标题那一排同法），
         条件表的折叠标题留在下方。折叠只收条件行，不收开关与说明——
         开关关掉时「这段其实不生效」必须一眼读得到，抽走控件会让卡片高度随开关跳。 -->
    <div ref="conditionsSection" class="section-card">
      <!-- 这一枚原是两张 radio（「忽略 / 匹配」），换开关是因为引擎在 ignore 档整段放行 Query（testQuery 第一句就
           return true），「参与 / 不参与」才对得上代码 -->
      <van-row class="switch-row query-mode-row" align="center" justify="space-between" :wrap="false">
        <span class="row-label">{{ $t('mock.match.queryMode') }}</span>
        <!-- 说明常驻且两态各一句：关着的这一句要让忽略行和条件自己承认不生效，否则界面看着还像在工作 -->
        <span class="query-hint hint truncate" v-tip="queryModeHint">{{ queryModeHint }}</span>
        <van-switch :model-value="queryParticipate" size="var(--app-switch-size)"
          @update:model-value="toggleQueryMode" />
      </van-row>

      <div v-if="queryParticipate" class="sub-block">
        <van-row class="switch-row" align="center" :wrap="false">
          <span class="row-label">{{ $t('mock.match.queryAllowExtra') }}</span>
          <span class="switch-hint hint">{{ $t('mock.match.queryAllowExtraHint') }}</span>
          <van-switch v-model="match.query.allowExtra" size="var(--app-switch-size)" @change="touch" />
        </van-row>
        <van-row class="switch-row" align="center" :wrap="false">
          <span class="row-label">{{ $t('mock.match.multiValue') }}</span>
          <van-radio-group :model-value="match.query.multiValue" direction="horizontal" class="inline-radio"
            @update:model-value="onMultiValueChange">
            <van-radio name="any">{{ $t('mock.match.multiAny') }}</van-radio>
            <van-radio name="all">{{ $t('mock.match.multiAll') }}</van-radio>
          </van-radio-group>
        </van-row>
      </div>

      <div class="sub-block">
        <van-collapse v-model="expandedSections" :border="false" class="condition-collapse">
          <van-collapse-item :name="CONDITIONS_PANEL" :border="false">
            <template #title>
              <van-row class="collapse-title" align="center" :wrap="false">
                <span class="sub-title">{{ $t('mock.match.conditions') }}</span>
                <van-tag round type="primary">{{ conditionRows.length }}</van-tag>
                <!-- 置灰必须自己说明自己，否则看上去像控件坏了；折叠态也要看得到，所以写在标题行而不是面板内 -->
                <span v-if="inertCount > 0" class="inert-hint hint truncate" v-tip="inertHintText">{{ inertHintText
                  }}</span>
              </van-row>
            </template>
            <template #right-icon>
              <van-icon name="plus" class="icon-action action-glyph action-glyph--primary"
                v-tip="$t('mock.match.addCondition')" @click.stop="onAddCondition" />
            </template>
            <div v-if="conditionRows.length === 0" class="empty-tip hint">{{ $t('mock.match.conditionEmpty') }}</div>
            <van-row v-for="(row, idx) in conditionRows" :key="idx" class="condition-row"
              :class="{ 'is-inert': row.inert }" align="center" :wrap="false">
              <mini-select :model-value="row.location" class="match-select location-select" :options="locationOptions"
                font-size="md" @change="onLocationChange(row, $event)" />
              <van-field :model-value="conditionName(row)" class="control-field condition-key"
                :placeholder="$t(row.location === 'header' ? 'mock.match.headerName' : 'mock.match.conditionKey')"
                @update:model-value="onRowName(row, $event)" />
              <mini-select v-model="row.condition.op" class="match-select op-select" :options="operatorOptions(row)"
                font-size="md" @change="touch" />
              <!-- 值列常驻：随运算符拆掉整列会把行末宽度腾出来，键名列与删除钮都跟着平移 -->
              <van-field v-model="row.condition.value" class="control-field condition-value"
                :disabled="!needsValue(row)"
                :placeholder="$t(needsValue(row) ? 'mock.match.conditionValue' : 'mock.match.conditionValueSkip')"
                @update:model-value="touch" />
              <van-icon name="cross" class="icon-action row-delete" @click="removeRow(row)" />
            </van-row>
            <van-row v-if="querySuggestions.length > 0" class="suggest-row" align="center">
              <span class="hint">{{ $t('mock.match.querySuggest') }}</span>
              <van-tag v-for="item in querySuggestions" :key="item.key" type="primary"
                class="suggest-tag query-suggest truncate" v-tip="`${item.key}=${item.value}`"
                @click="addQuerySuggestion(item)">
                {{ item.key }}={{ item.value }}
              </van-tag>
            </van-row>
          </van-collapse-item>
        </van-collapse>
      </div>
    </div>

    <!-- Body 是可选第六维：开关关闭时条件行保留但置灰，重新打开即可继续编辑；
         方式切换会清空旧行（三种方式的行结构不同），有行时先确认再清；
         卡片只对 POST 规则展示，其余方法没有请求体可判 -->
    <div v-if="match?.method === 'POST'" ref="bodySection" class="section-card">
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
            <van-radio v-for="mode in BODY_MODES" :key="mode" :name="mode">{{ $t(`mock.match.bodyModes.${mode}`)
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
          <van-collapse-item :name="BODY_CONDITIONS_PANEL" :border="false">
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
              <mini-select v-model="condition.op" class="match-select op-select" :options="bodyOperatorOptions"
                font-size="md" @change="onBodyOpChange(condition)" />
              <van-field v-model="condition.value" class="control-field condition-value"
                :disabled="!bodyNeedsValue(condition)"
                :placeholder="$t(bodyNeedsValue(condition) ? 'mock.match.conditionValue' : 'mock.match.conditionValueSkip')"
                @update:model-value="touch" />
              <van-icon name="cross" class="icon-action row-delete" @click="removeBodyRow(condition)" />
            </van-row>
          </van-collapse-item>
        </van-collapse>
      </div>
    </div>

    <mock-stability-panel :record="record" />

    <div class="section-card test-section">
      <van-row class="section-title" align="center" justify="space-between" :wrap="false">
        <span>{{ $t('mock.match.test') }}</span>
      </van-row>
      <van-row class="test-row" align="center">
        <mini-select v-model="testMethod" class="match-select method-select" :options="methodOptions" font-size="md"
          v-tip="$t('mock.match.method')" />
        <van-field v-model="testUrl" class="control-field test-url"
          :placeholder="$t('mock.match.testUrlPlaceholder')" />
        <van-button size="mini" type="primary" class="match-mini-button" :loading="testing" @click="runTest">
          {{ $t('mock.match.testRun') }}
        </van-button>
        <van-icon name="replay" class="icon-action action-glyph" v-tip="$t('mock.match.testSeed')" @click="seedTest" />
      </van-row>
      <!-- 只有 POST 才展示请求体：其余方法按空正文测试，隐藏的输入不会偷偷参与判定 -->
      <van-field v-if="testMethod === 'POST'" v-model="testBody" type="textarea" rows="2" autosize
        class="control-field test-body" :placeholder="$t('mock.match.testBody')" />
      <div v-if="testError" class="test-error">{{ testError }}</div>
      <div v-if="testHit != null" class="section-card is-success test-hit">
        <div class="test-hit-title">
          <span class="test-hit-url truncate" v-tip="testHitUrlText">{{ testHitUrlText }}</span>
          <span class="test-hit-level">{{ testHitLevelText }}</span>
        </div>
        <div v-if="testHit.meta?.ignoredKeys?.length" class="test-hit-meta">
          {{ $t('mock.match.testIgnored', { keys: testHit.meta.ignoredKeys.join(',') }) }}
        </div>
        <div class="test-hit-meta">
          {{ $t('mock.match.testOrdering', {
            value: $t(orderingLabelKey(testHit.meta?.ordering ?? 'updated-at'))
          }) }}
        </div>
        <div v-if="testHit.explain?.conditions?.length" class="explain-list">
          <van-row v-for="(condition, idx) in testHit.explain.conditions" :key="idx" class="explain-row"
            :class="{ 'is-failed': !condition.passed, 'is-ignored': condition.ignored }" align="center" :wrap="false">
            <van-tag plain :type="condition.passed ? 'success' : 'danger'" class="explain-tag">
              {{ testHit.explain ? $t(`mock.miss.dim.${condition.dimension}`) : '' }}
            </van-tag>
            <span class="explain-key mono">{{ condition.key }}</span>
            <span class="explain-value truncate">{{ condition.expected }}</span>
            <span v-if="condition.ignored" class="explain-ignored">{{ $t('mock.match.ignored') }}</span>
          </van-row>
        </div>
      </div>
      <mock-miss-panel v-if="testMiss != null" :miss="testMiss" @ignore-key="onIgnoreMissKey" @loosen="onLoosen"
        @edit="testMiss = null" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import { matchMockRecord, ProxyMock } from '@shared'
import type {
  MatchMockResponse, MockBodyCondition, MockBodyMode, MockMatchLevel, MockMissDiagnostic, MockMissFailure,
  MockMultiValueMode,
} from '@shared/mock.models'
import { MOCK_MAX_BODY_MATCH_BYTES } from '@shared/mock.models'
import { parseLooseUrl } from '@shared/url'
import type { FieldInstance } from 'vant'
import { showConfirmDialog, showNotify } from 'vant'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import MiniSelect from '../../components/MiniSelect.vue'
import MockMissPanel from './MockMissPanel.vue'
import MockStabilityPanel from './MockStabilityPanel.vue'
import type { ConditionLocation, ConditionRow, LevelPresetPreview, QuerySuggestion } from './match'
import {
  addBodyCondition,
  addHeaderCondition,
  addIgnoreRow,
  addQueryCondition,
  applyQuerySuggestion,
  BODY_MODES,
  bodyKeyOf,
  bodyOperatorKeys,
  bodyOperatorNeedsValue,
  conditionName, conditionRowsOf, diffLinesOf,
  ensureBodyMatch,
  ensureRecordMatch,
  MATCH_LEVELS, MATCH_METHODS,
  operatorKeysFor, operatorNeedsValue, orderingLabelKey,
  PATH_TYPES,
  previewLevel,
  querySuggestionsOf, relocateCondition, removeBodyCondition, removeCondition,
  setBodyKey, setConditionName, switchBodyMode, testSeedOf,
} from './match'

const props = defineProps<{ record: ProxyMock.MockRecord }>()
const { t } = useI18n()

const CONDITION_LOCATIONS: ConditionLocation[] = ['query', 'header']

const hostField = ref<FieldInstance>()
const pathField = ref<FieldInstance>()
const priorityField = ref<FieldInstance>()
const conditionsSection = ref<HTMLElement>()
const bodySection = ref<HTMLElement>()
// 折叠面板名：模板的 :name 与点「+」时的自动展开取同一个值，写两处必然漂移
const CONDITIONS_PANEL = 'matchConditions'
// Body 条件表与 Query 条件表各自折叠，互不联动
const BODY_CONDITIONS_PANEL = 'bodyConditions'
// 「+」新行的归属：跟最近一次动过的条件位置走，没动过就默认 Query。
// 记位置而不是记焦点——位置下拉本身已经把「用户刚才在哪一侧」说清楚了，再挂一层焦点监听只是换个来源读同一件事。
const lastConditionLocation = ref<ConditionLocation>('query')
// 默认折叠：折叠态也看得出条数与「几条不参与匹配」（说明已挪到标题行），面板只在选择档位后再点开
const expandedSections = ref<string[]>([])
const expandedBodySections = ref<string[]>([])
const priorityText = ref('')
const pending = ref<LevelPresetPreview>(null)
const testing = ref(false)
const testError = ref('')
const testMethod = ref('ANY')
const testUrl = ref('')
const testBody = ref('')
const testHit = ref<MatchMockResponse>(null)
const testMiss = ref<MockMissDiagnostic>(null)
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
let lastUrl = ''

const match = computed(() => props.record?.match)
const currentLevel = computed<MockMatchLevel>(() => match.value?.level ?? 'custom')

const methodOptions = computed(() => MATCH_METHODS.map(value => ({ value, label: value })))
const pathTypeOptions = computed(() => PATH_TYPES.map(value => ({
  value, label: t(`mock.match.pathTypes.${value}`)
})))
const operatorOptions = (row: ConditionRow) => operatorKeysFor(row.location, row.condition.op).map(value => ({
  value, label: t(`mock.match.op.${value}`)
}))
const locationOptions = computed(() => CONDITION_LOCATIONS.map(value => ({
  value, label: t(`mock.match.location.${value}`)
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

// 首次渲染就要有可编辑对象，否则模板读取 match.method 会报空
if (props.record != null) {
  ensureRecordMatch(props.record)
  ensureBodyMatch(props.record.match)
  lastUrl = props.record.url ?? ''
}

onMounted(() => {
  ensureMatch()
  seedTest()
})

watch(() => props.record?.id, () => {
  ensureMatch()
  seedTest()
  testBody.value = ''
  pending.value = null
  testHit.value = null
  testMiss.value = null
})

// 头部 URL 变化时同步派生 Path/Method，仅在新记录或路径仍跟随 URL 时生效
watch(() => props.record?.url, (url) => {
  const current = match.value
  if (current == null) return
  const nextPath = pathFromUrl(url)
  const previousPath = pathFromUrl(lastUrl)
  const follows = current.path === '' || current.path === previousPath
  lastUrl = url ?? ''
  if (!follows) return
  current.path = nextPath
  const method = props.record?.source?.method
  if (method && current.method === 'ANY') current.method = method
})

function ensureMatch() {
  ensureRecordMatch(props.record)
  ensureBodyMatch(props.record?.match)
  lastUrl = props.record?.url ?? ''
}

function pathFromUrl(url: string): string {
  return parseLooseUrl(String(url ?? ''))?.pathname ?? ''
}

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

function restorePath() {
  if (match.value == null) return
  match.value.path = match.value.pathOriginal ?? match.value.path
  match.value.pathOriginal = undefined
  match.value.parameterizedSegmentIndex = null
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
  lastConditionLocation.value = 'query'
  // 忽略行藏在折叠面板里，不展开就等于点完只有一句提示、看不出数据改了哪
  expandConditions()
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

/* 宿主表单的 mini 按钮统一提到 sm；专用类挡住 :deep 穿透到子面板 */
.match-tab :deep(.van-button--mini.match-mini-button) {
  height: var(--app-control-height);
  padding: 0 var(--match-control-padding-y);
  font-size: var(--van-font-size-sm);
  box-sizing: border-box;
}

/* 区块小标题与行标签共用同一档正文（text-2 + md），列宽由 .row-label 自己补 */
.sub-title,
.bar-label,
.row-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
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

.section-title {
  /* 颜色/字号/字重见 global.css 的 .section-title，这里只留这一行自己的排布 */
  gap: var(--app-sp-lg);
  margin-bottom: var(--app-sp-md);
}

/* 主开关行由「卡标题」降为卡内第一行：水平排法照卡标题那一排（标签靠左、开关顶到行尾），
   与下方 allowExtra / multiValue 两行同竖线——见 `.sub-block .switch-row > .van-switch` 那条。 */
.query-mode-row {
  margin-bottom: var(--app-sp-md);
}

/* 说明合并到标题后：与标题同处一行，宽度不足时自行换行，不把开关挤出行外 */
.query-hint {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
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

/* Host 与变体行 / 响应行的「状态码」对齐到同一个样子：标签收进框内，下划线连着标签一起压住。
   行外标签只能贴在家门口（定宽右对齐会在方法下拉和它之间留一截没有归属的空档），但线就断在输入框左缘。
   标签排法照 MockRecordEditor 的 .variant-meta-field 与 MockResponseForm 的 .status-field 那一档：
   不吃 Vant 默认的 6.2em 标签列，随文字收缩。这三处同规格，等编辑器头部那两格的标签间距定了再一起上提。 */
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

/* 长路径只挤说明文字，按钮保持单行 */
.path-original .restore-path {
  flex: none;
  white-space: nowrap;
}

/* 沟道只留在相邻两枚之间：末档那截右距算进单选组的盒宽，组顶到行尾后会把手柄从右缘往左推一档，
   与上方两枚开关错开——右缘竖线要三行同源，就得多出来的那段不留。 */
.inline-radio :deep(.van-radio:not(:last-child)) {
  margin-right: var(--app-sp-xl);
}

.inline-radio :deep(.van-radio__label) {
  font-size: var(--van-font-size-md);
}

/* 虚线只作为分组的上边界：留一档给上一组收尾、贴紧下一组，上下各留一档会把这一组推离标题 */
.sub-block {
  margin-top: var(--app-sp-lg);
  padding-top: var(--app-sp-lg);
  border-top: 1px dashed var(--van-border-color);
}

/* 小标题只负责说明，不参与让位：中文没有词边界，不锁收缩会被压成一字一行。
   折叠面板的「匹配条件」标题同款，那一行的计数标签与右侧 + 按钮各自定尺寸，挤的时候先缩说明文字。 */
.sub-title {
  flex: none;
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

/* 位置列只装 Query / Header 两个词，宽度按较长的那个留 */
.location-select {
  width: calc(var(--van-font-size-md) * 7.6);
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
.condition-value.van-field--disabled {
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
.enabled-row>.van-switch,
.sub-block .switch-row>.van-switch,
.sub-block .switch-row .inline-radio {
  margin-left: auto;
}

/* 优先级行的开关列：开关盒只有 1.8em + 4px，直接跟在标签后面会把数字框推到 Host / Path 输入框左缘之左。
   这一层取上方下拉那一档宽度（--match-select-width）并把开关居中，第二列因此三行同中线、第三列同左缘。
   纵向仍由所在 van-row 的 align=center 负责，这里只管列宽与列内水平位置。 */
.switch-col {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--match-select-width);
}

.switch-hint {
  min-width: 0;
}

/* 外框尺寸、内边距与下划线读 global.css 的 .control-field（与同卡 Method / Host / Path 那三格同源），
   这里只留「这一格占多宽」：数字框不该撑满整行，窄到装不下时让位的是右侧说明（.switch-hint 的 min-width:0）。 */
.priority-input {
  flex: none;
  width: calc(var(--van-font-size-md) * 7.4);
}

.suggest-row {
  gap: var(--app-sp-md);
  margin-top: var(--app-sp-md);
}

.suggest-tag {
  cursor: pointer;
}

/* 建议正文是 key=value，值常是长 token：Vant 的 tag 是 inline-flex，text-overflow 要落到 inline-block 上才出省略号，
   全文由 title 给出 */
.query-suggest {
  display: inline-block;
  max-width: calc(var(--van-font-size-md) * 13);
  vertical-align: middle;
}

.test-row {
  gap: var(--app-sp-md);
}

/* Body 卡与 Query 卡同一套排法：开关行 + 参与时的设置行 + 可折叠的条件表 */
/* 说明紧跟标题、与开关同处一行；宽度不足时省略，全文走 tooltip */
.body-hint {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.test-body {
  margin-top: var(--app-sp-md);
}

.test-url {
  flex: 1 1 calc(var(--van-font-size-md) * 15.4);
  min-width: 0;
}

.test-error {
  margin-top: var(--app-sp-md);
  color: var(--van-danger-color);
  font-size: var(--van-font-size-sm);
}

.test-hit {
  /* 描边、底色、内边距读 global.css 的 .section-card + is-success，这里只留它与上方表单的间距 */
  margin-top: var(--app-sp-lg);
}

.test-hit-title {
  display: flex;
  align-items: baseline;
  gap: var(--app-sp-xs);
  color: var(--van-success-color);
  font-size: var(--van-font-size-md);
  font-weight: 500;
}

/* URL 段吃掉剩余宽度并省略，等级固定不缩，窄窗口下也始终可见 */
.test-hit-url {
  flex: 1 1 auto;
  min-width: 0;
}

.test-hit-level {
  flex: none;
}

.test-hit-meta {
  margin-top: var(--app-sp-xs);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  overflow-wrap: anywhere;
}

.explain-list {
  margin-top: var(--app-sp-md);
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-xs);
}

.explain-row {
  gap: var(--app-sp-md);
  font-size: var(--van-font-size-sm);
}

.explain-tag {
  flex: none;
}

.explain-key {
  flex: none;
}

.explain-value {
  min-width: 0;
  color: var(--van-text-color-2);
}

.explain-ignored {
  flex: none;
  color: var(--van-text-color-3);
}

.is-failed .explain-value {
  color: var(--van-danger-color);
}

.is-ignored {
  opacity: 0.65;
}
</style>