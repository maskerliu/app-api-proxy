<template>
  <van-row class="mgr-content">
    <!-- 这一页是 position=right 的抽屉，popup 从视口 y=0 起，右侧直接压在系统画的最小化/最大化/关闭上
         （MainApp.ts 的 titleBarOverlay），所以桌面端首行要让开 App.vue .drag-bar 那 32px 再留一档间距；
         Web 分支没有窗口控制件，让位为 0。 -->
    <van-row class="border-bg top-bar" justify="start" style="width: calc(100% - var(--app-card-gutter) * 2);"
      :style="{ paddingTop: isWeb ? '0' : 'calc(6px + var(--app-sp-md))' }">
      <van-col class="rule-search-col" :style="searchColStyle">
        <van-popover class="rule-search-popover" v-model:show="showSearchResult" trigger="manual"
          placement="bottom-start" :show-arrow="false" :offset="[0, 2]">
          <template #reference>
            <div ref="searchBox" style="width: 100%;" @click="onSearchBoxClick">
              <van-field v-model="keyword" class="control-field rule-search-field"
                :placeholder="$t('common.searchPlaceholder')">
                <template #left-icon>
                  <van-icon class="iconfont icon-search" size="var(--van-font-size-md)" />
                </template>
                <template #right-icon>
                  <van-icon class="iconfont icon-plus icon-action action-glyph action-glyph--primary"
                    @click.stop="onRuleEdit(null)" />
                </template>
              </van-field>
            </div>
          </template>

          <OverlayScrollbarsComponent class="search-result"
            :style="searchWidth > 0 ? { width: searchWidth + 'px' } : null" :options="scrollOptions" defer>
            <van-list :error="rules?.length == 0" :error-text="$t('common.searchNoMatch')">
              <van-cell center class="rule-snap-item" is-link v-for="(rule, idx) in rules" @click="onRuleSelect(rule)">
                <template #title>
                  <van-row class="result-title-row" align="center" :wrap="false">
                    <span class="result-name truncate" v-tip="rule.name">{{ rule.name }}</span>
                    <span class="result-desc truncate" v-tip="rule.desc">{{ rule.desc }}</span>
                  </van-row>
                </template>
                <template #value>
                  <div>
                    <van-icon class="iconfont icon-edit icon-action action-glyph action-glyph--primary"
                      @click.stop="onRuleEdit(rule)" />
                    <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
                      @click.stop="onRuleDelete(rule)" />
                  </div>
                </template>
                <template #right-icon>
                  <van-icon class="iconfont icon-arrow van-cell__right-icon" />
                </template>
              </van-cell>
            </van-list>
          </OverlayScrollbarsComponent>
        </van-popover>
      </van-col>
      <van-col class="rule-head-col">
        <van-cell :clickable="false" center class="rule-head-cell" :title-style="{ flexGrow: 1.2 }"
          value-class="rule-mgr-cell-value">
          <template #icon>
            <!-- 取消这枚与同排编辑/删除同一套类：字形尺寸、热区内边距、hover 底色、置灰档都不另立第二种 -->
            <van-icon class="iconfont icon-cancel icon-action action-glyph rule-cancel-icon"
              :class="curRule._id == null ? 'action-glyph--disabled' : 'action-glyph--danger'"
              @click="onRuleSelect(null)" />
          </template>
          <template #title>
            <van-row class="rule-head-title" align="center" :wrap="false">
              <span class="rule-head-name truncate" v-tip="curRule?.name">[{{ curRule?.name == null ?
                $t('mock.rule.name') : curRule?.name }}]</span>
              <van-tag v-if="curRule._id != null" class="rule-state-tag" plain
                :type="curRule.isMock ? 'success' : 'warning'" v-tip="mockStateTip">
                {{ curRule.isMock ? $t('mock.rule.enabled') : $t('mock.rule.disabled') }}
              </van-tag>
              <!-- 导出进行中：关掉弹窗不等于取消任务，这里留一个把它找回来的入口（并入标题行，不另起一行） -->
              <van-tag v-if="exportRunning" class="rule-progress-tag" plain type="primary" @click="openExport('file')">
                {{ $t('mock.export.viewProgress') }}
              </van-tag>
              <!-- 备份同理：导出弹窗关掉之后任务仍在主进程里跑，这枚浮标把它带回「备份位置」那一档。
                   两条浮标共用同一档样式，同时出现的窗口很窄（导出与备份各自锁着对方的按钮） -->
              <van-tag v-if="backupRunning" class="rule-progress-tag" plain type="primary"
                @click="openExport('backup')">
                {{ $t('settings.share.runningTag') }}
              </van-tag>
              <span class="rule-head-desc truncate" v-tip="curRule?.desc">{{ curRule?.desc || $t('mock.rule.desc')
              }}</span>
            </van-row>
          </template>
          <template #value>
            <div class="rule-head-actions">
              <!-- 头部三枚一律用裸图标：与搜索结果的行内动作同款，按钮外壳只会把这一排的固有宽度顶到溢出 -->
              <van-icon class="iconfont icon-edit icon-action action-glyph"
                :class="curRule._id == null ? 'action-glyph--disabled' : 'action-glyph--primary'"
                @click="curRule._id != null && onRuleEdit(curRule)" />
              <van-icon class="iconfont icon-delete icon-action action-glyph"
                :class="curRule._id == null ? 'action-glyph--disabled' : 'action-glyph--danger'"
                @click="onRuleDelete(curRule)" />
              <!-- 数据搬运与场景 CRUD 不同类，导入/导出收进「更多」菜单 -->
              <van-popover v-model:show="showHeadMenu" trigger="click" placement="bottom-end" class="head-menu-popover"
                :actions="headMenuActions" @select="onHeadMenuSelect">
                <template #reference>
                  <!-- 次级动作不给按钮外壳：一枚裸图标，热区与悬停底交给共享的 .icon-action -->
                  <van-icon class="iconfont icon-more icon-action action-glyph action-glyph--primary"
                    v-tip="$t('mock.rule.more')" />
                </template>
                <template #action="{ action }">
                  <!-- 用 Vant 自带的那层 action-text 包住条目：竖排菜单的分隔线本来就钉在它的 :after 上，
                       末条不画线也由 Vant 的 :last-child 规则管；#action 槽直接返回内容时这层不存在，线才会消失 -->
                  <div class="van-popover__action-text van-hairline--bottom">
                    <div class="head-menu-item">
                      <i class="iconfont head-menu-icon" :class="action.icon" />
                      <div class="head-menu-body">
                        <span class="head-menu-text">{{ action.text }}</span>
                        <!-- 置灰条目把「为什么现在还不能点」写在行内：菜单里没有悬浮提示可依赖 -->
                        <span v-if="action.hint" class="head-menu-hint">{{ action.hint }}</span>
                      </div>
                    </div>
                  </div>
                </template>
              </van-popover>
            </div>
          </template>
          <template #right-icon>
            <van-row class="rule-mock-switch" v-tip="mockStateTip" align="center" :wrap="false">
              <!-- 盒高与铅笔、垃圾桶的字形同高（md13 15.6px、md14 16.8px）：算式收在 global.css 的
                   --app-switch-size 里（Vant 把 size 落到 font-size，盒高还要加那 4px 壳），全站同排开关都读它。
                   原先对的是 hover 方格那一档（--app-action-square，26 / 28px）——方格平时看不见，
                   开关按它做出来就比同排图标大一截。 -->
              <van-switch v-model="curRule.isMock" size="var(--app-switch-size)" @change="onMockSwitchChanged(curRule)"
                :disabled="curRule._id == null || (curRule.limitState?.reject === true && !curRule.isMock)" />
            </van-row>
          </template>
        </van-cell>
      </van-col>
    </van-row>
    <van-row class="mgr-body">
      <van-col class="record-pane">
        <van-row class="record-filter" align="center" :wrap="false">
          <van-field v-model="recordKeyword" class="control-field record-field" clearable label-width="auto"
            :placeholder="$t('mock.list.searchPlaceholder')">
            <template #left-icon>
              <van-icon class="iconfont icon-search" size="var(--van-font-size-md)" />
            </template>
            <!-- 新建记录与排序三档合并进同一个右侧图标槽：排序原先在输入框外单占一列，收进来后整行只剩
                 一个控件，窄屏不必再把排序折到下一行。字形用 iconfont 新哈希里的
                 icon-modify-time / icon-create-time / icon-priority，字面仍留在 v-tip。 -->
            <template #right-icon>
              <div class="record-field-actions">

                <div class="record-sort">
                  <van-icon v-for="opt in sortOptions" :key="opt.value"
                    class="iconfont icon-action action-glyph record-sort-icon"
                    :class="[opt.icon, { 'is-active': recordSort === opt.value }]" v-tip="opt.label"
                    @click="onSortChange(opt.value)" />
                  <van-icon class="iconfont icon-plus icon-action action-glyph"
                    :class="curRule._id == null ? 'action-glyph--disabled' : 'action-glyph--primary'"
                    @click.stop="curRule._id != null && addRecord()" />
                </div>
              </div>
            </template>
          </van-field>
        </van-row>
        <van-notice-bar v-if="curRule.limitState?.warn" class="record-limit" wrapable :scrollable="false"
          :class="{ 'is-reject': curRule.limitState.reject }" :text="curRule.limitState.reject
            ? $t('mock.list.limitReject', { count: curRule.limitState.count, limit: MOCK_RECORD_REJECT_LIMIT })
            : $t('mock.list.limitWarn', { count: curRule.limitState.count })" />
        <OverlayScrollbarsComponent ref="recordListRef" class="border-bg record-list" :options="scrollOptions" defer>
          <van-empty v-if="curRule._id != null && recordTotal === 0 && !isNew && !recordLoading" image="search"
            image-size="64" :description="$t('mock.recordsEmpty')" />
          <van-empty v-else-if="recordTotal > 0 && recordList.length === 0" image="search" image-size="64"
            :description="$t('mock.list.noMatch')">
            <van-button size="mini" plain type="primary" @click="recordKeyword = ''">
              {{ $t('mock.list.clearFilter') }}
            </van-button>
          </van-empty>
          <van-list>
            <van-cell v-if="isNew && draft != null" center clickable class="record-row record-draft-row"
              @click="recordEditorRef?.focusField({ code: 'urlEmpty', field: 'url' })">
              <template #title>
                <div class="record-line">
                  <span class="record-title truncate">{{ draft.name || $t('mock.editor.newRecord') }}</span>
                  <van-tag plain type="warning" class="record-draft-tag">{{ $t('mock.editor.unsaved') }}</van-tag>
                </div>
              </template>
              <!-- v-if 必须挂在插槽本身：挂在里面的 div 上时 Vant 仍会渲染空的 label 节点，
                   那 5.6px 上边距会把 title 列撑高，居中后文字与右侧 × 就错开了 -->
              <template v-if="draft.url" #label>
                <div class="record-line record-line--meta">
                  <span class="record-path mono truncate">{{ draft.url }}</span>
                </div>
              </template>
              <template #right-icon>
                <van-icon class="iconfont icon-cancel icon-action record-action record-action--muted"
                  @click.stop="clearEditorState" />
              </template>
            </van-cell>
            <van-cell center clickable v-for="row in recordRows" :key="row.record.id"
              @click="onRecordSelected(row.record)" :data-record-id="row.record.id" class="list-row record-row"
              :class="{ 'is-selected': row.record.id === curRecordId, 'record-flash': row.record.id === flashRecordId }">
              <template #title>
                <div class="record-line">
                  <van-tag v-if="row.summary" :type="methodTagType(row.summary.method)" class="method-square"
                    v-tip="row.summary.method">
                    {{ row.summary.method.charAt(0) }}
                  </van-tag>
                  <span class="record-title truncate" v-tip="row.titleHint">
                    <span class="record-title-text truncate">{{ row.title }}</span>
                  </span>
                </div>
              </template>
              <template #label>
                <div class="record-line record-line--meta">
                  <span v-if="row.servesVariant" class="record-meta truncate"
                    v-tip="$t('mock.editor.servesVariantHint', { name: row.servingVariantName || $t('mock.editor.variantName') })">
                    {{ $t(row.servingLabelKey, { name: row.servingVariantName }) }}
                  </span>
                  <van-tag v-if="row.warning" plain :type="warningTagType(row.warning.type)" class="record-warn"
                    v-tip="warningTitle(row.record)">
                    <van-icon class="iconfont icon-warning" />
                    {{ $t(warningLabelKey(row.warning.type)) }}
                    <template v-if="row.warningExtra > 0">+{{ row.warningExtra }}</template>
                  </van-tag>
                  <span class="record-status-group">
                    <!-- 停用优先于档位：关闭参与匹配后档位不再生效，继续显示「严格」会误导 -->
                    <van-tag v-if="row.summary && !row.matchEnabled" plain type="warning" class="record-level"
                      v-tip="$t('mock.list.matchOffHint')">
                      {{ $t('mock.list.matchOff') }}
                    </van-tag>
                    <van-tag v-else-if="row.summary" plain :type="levelTagType(row.summary.level)" class="record-level"
                      v-tip="$t(`mock.match.levelHint.${row.summary.level}`)">
                      {{ $t(`mock.match.level.${row.summary.level}`) }}
                    </van-tag>
                    <van-tag plain :type="row.statusOk ? 'success' : 'danger'" class="record-status mono"
                      v-tip="`HTTP ${row.statusCode}`">
                      {{ row.statusCode }}
                    </van-tag>
                  </span>
                </div>
              </template>
              <template #right-icon>
                <van-icon class="iconfont icon-delete icon-action record-action record-action--danger"
                  @click.stop="onRecordDelete(row.record.id)" />
              </template>
            </van-cell>
            <van-cell v-if="recordHasMore" clickable center class="record-load-more-cell" @click="loadRecords()">
              <template #title>
                <span class="record-load-more">
                  {{ recordLoading ? $t('common.loading') : $t('mock.loadMore') }}
                </span>
              </template>
            </van-cell>
          </van-list>
        </OverlayScrollbarsComponent>
      </van-col>

      <van-col class="rule-editor-col">
        <mock-record-editor v-if="draft != null" ref="recordEditorRef" v-model:record="draft" :dirty="dirty"
          :saving="saving" :new-record="isNew" @save="onRecordSave" />
        <van-empty v-else class="editor-placeholder" image="search" image-size="96"
          :description="curRule._id == null ? $t('mock.editor.noRule') : $t('mock.editor.noRecord')" />
      </van-col>
    </van-row>

    <van-dialog :title="$t('mock.rule.delete.title')" v-model:show="showRuleDelete" show-cancel-button
      close-on-click-overlay class="dialog--danger" :cancel-button-text="$t('common.cancel')"
      :confirm-button-text="$t('common.done')" @confirm="onRuleDeleteConfirm"
      :message="$t('mock.rule.delete.confirm', { rule: curRule != null ? curRule.name : '' })" />

    <!-- 点遮罩关闭不另写一套：Dialog 把 before-close 透传给 Popup，遮罩那一路调用不带 action，
         正好落进 onRuleEditClose 的取消分支，回滚照旧 -->
    <van-dialog :title="$t('mock.rule.title')" v-model:show="showRuleEdit" show-cancel-button close-on-click-overlay
      :cancel-button-text="$t('common.cancel')" :confirm-button-text="$t('common.done')"
      :before-close="onRuleEditClose">
      <van-form ref="form" label-width="6.9em" v-if="curRule != null">
        <van-field :label="$t('mock.rule.name')" v-model="curRule.name" :placeholder="$t('mock.rule.name')" />
        <van-field rows="4" type="textarea" v-model="curRule.desc" :placeholder="$t('mock.rule.desc')" />
      </van-form>
    </van-dialog>

    <van-dialog :title="$t('mock.record.delete.title')" v-model:show="showRecordDelete" show-cancel-button
      close-on-click-overlay class="dialog--danger" :cancel-button-text="$t('common.cancel')"
      :confirm-button-text="$t('common.done')" @confirm="onRecordDeleteConfirm"
      :message="$t('mock.record.delete.confirm')" />

    <van-dialog v-model:show="showConflict" :title="$t('mock.record.conflictTitle')" :show-confirm-button="false">
      <div class="conflict-message">{{ $t('mock.record.conflictMessage') }}</div>
      <van-row class="conflict-actions actions-bar" align="center" justify="end" :wrap="false">
        <van-button size="small" plain @click="showConflict = false">{{ $t('common.cancel') }}</van-button>
        <van-button size="small" plain type="primary" @click="onConflictReload">
          {{ $t('mock.record.reload') }}
        </van-button>
        <van-button size="small" type="primary" :loading="saving" @click="onConflictOverwrite">
          {{ $t('mock.record.overwrite') }}
        </van-button>
      </van-row>
    </van-dialog>

    <!-- 导出分两档：本机文件（M03 打包保存）与备份位置（M04 远端备份），同一弹窗里切 -->
    <mock-export-dialog v-model:show="showExport" v-model:running="exportRunning" v-model:target="exportTarget"
      v-model:backup-running="backupRunning" :rule-id="curRule?._id" :rule-name="curRule?.name" />

    <!-- 导入分三档：本机文件 / URL / 备份位置；恢复与 URL 的预览、写库都回到同一个弹窗里 -->
    <mock-import-dialog v-model:show="showImport" :rule-id="curRule?._id" :rule-name="curRule?.name"
      @goto="onImportGoto" @imported="onImported" />

  </van-row>
</template>

<script lang="ts" setup>
import {
  canonicalMatch, deleteMockRecord, deleteMockRule, getActiveMockRule,
  getMockRecord, getMockRecords, getMockRuleDetail, MOCK_RECORD_REJECT_LIMIT, ProxyMock,
  saveMockRecord, saveMockRule, searchMockRules, validateMockRecord
} from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { showConfirmDialog, showNotify } from 'vant'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, Ref, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { scrollOptions } from '../../../common/scroll'
import { methodTagType } from '../../../common/tag'
import MockExportDialog from './MockExportDialog.vue'
import MockImportDialog from './MockImportDialog.vue'
import MockRecordEditor from './MockRecordEditor.vue'
import type { RecordSnapshot } from './record'
import { cloneRecord, emptyRecord, prettifyRecordJson, recordSnapshot, sameSnapshot } from './record'
import {
  levelTagType, matchesKeyword, recordRowOf, sortRecords, warningLabelKey, warningTagType,
} from './recordRow'
import { findRecordByUrl, MockMgrTarget } from './recording'
import { describeMockSaveError, normalizeErrorText } from './saveError'

const { t } = useI18n()
const searchBox = ref<HTMLElement>()
const keyword = ref<string>('')
const showSearchResult = ref<boolean>(false)
const searchWidth = ref<number>(0)
const rules = ref<Array<ProxyMock.MockRule>>(null)
const curRecordId = ref<string>(null)
const pendingDeleteId = ref<string>(null)
const showRuleEdit = ref(false)
const showRuleDelete = ref(false)
const showRecordDelete = ref(false)
const showConflict = ref(false)
// 导出选项在打开对话框时按当前场景重置，那套状态与任务本身都住在 MockExportDialog 里
const showExport = ref(false)
// 导出弹窗停在哪一档：本机文件还是备份位置；浮标与菜单各自点名，不靠弹窗记上次
const exportTarget = ref<'file' | 'backup'>('file')
// 导入的整个流程（选来源→预览→写库→结果）都在 MockImportDialog 里，这一页只留开关与跳转
const showImport = ref(false)
const showHeadMenu = ref(false)
// 导出与备份两套任务都住在导出弹窗里，这里各镜像一个在跑状态：菜单条目与标题行的浮标读它们
const exportRunning = ref(false)
const backupRunning = ref(false)
// 「无规则时导出置灰」需要知道库里到底有没有场景，页面上没有常驻的场景总数可读
const exportRuleTotal = ref<number>(null)
const curRule = ref<ProxyMock.MockRule>(new ProxyMock.MockRule())
const recordListWidth = ref<number>(0)
let recordListObserver: ResizeObserver = null
const draft = ref<ProxyMock.MockRecord>(null)
const savedSnapshot = ref<RecordSnapshot | null>(null)
const saving = ref(false)
const isNew = ref(false)
const recordOffset = ref(0)
const recordHasMore = ref(false)
const recordLoading = ref(false)
const recordListRef = ref<InstanceType<typeof OverlayScrollbarsComponent>>()
const flashRecordId = ref<string>(null)
const recordEditorRef = ref<InstanceType<typeof MockRecordEditor>>()
const recordKeyword = ref('')
type RecordSort = 'updated' | 'created' | 'priority'
const recordSort = ref<RecordSort>('updated')

// 新建草稿的初始快照同样参与比较，填入内容后才会进入未保存状态
const dirty = computed(() => draft.value != null
  && !sameSnapshot(recordSnapshot(draft.value), savedSnapshot.value))

const recordCount = computed(() => curRule.value?.requests?.size ?? 0)
const recordTotal = computed(() => curRule.value?.limitState?.count ?? recordCount.value)
// 列表筛选与排序都在已加载页内完成，翻页后同样生效
const recordList = computed(() => sortRecords(
  [...(curRule.value?.requests?.values() ?? [])].filter(it => matchesKeyword(it, recordKeyword.value)),
  recordSort.value))

// 行内容一次性算好：标题取名称/Path，副标题只在能补充信息时展示，避免与标题重复
const recordRows = computed(() => recordList.value.map(recordRowOf))

// 三档都是降序（新的在前 / 优先级数值大的在前）；字形用 iconfont 新哈希里自带的创建/更新/优先级三枚，不再借义
const sortOptions = computed(() => [
  { value: 'updated', label: t('mock.list.sortUpdated'), icon: 'icon-modify-time' },
  { value: 'created', label: t('mock.list.sortCreated'), icon: 'icon-create-time' },
  { value: 'priority', label: t('mock.list.sortPriority'), icon: 'icon-priority' },
])

function onSortChange(value: string) {
  recordSort.value = value as RecordSort
}

function warningTitle(record: ProxyMock.MockRecord): string {
  return (record.matchWarnings ?? []).map(it => t(warningLabelKey(it.type))).join(' / ')
}

// 开关与状态标签共用同一提示，避免两处文案不一致
const mockStateTip = computed(() => {
  if (curRule.value?._id == null) return t('mock.editor.selectRuleFirst')
  // 超过上限只阻止开启；已开启时仍允许关闭
  if (curRule.value.limitState?.reject === true && !curRule.value.isMock) {
    return t('mock.list.limitReject', {
      count: curRule.value.limitState.count, limit: MOCK_RECORD_REJECT_LIMIT
    })
  }
  return curRule.value.isMock ? t('mock.rule.enabledTip') : t('mock.rule.disabledTip')
})

// 顶部搜索框与左侧记录列表同宽：列表宽度受窗口宽度影响，测量后回写给搜索列，再让出搜索列那条注释里算的
// 那点 inset，右缘才与记录筛选行的排序条对齐。
// 必须用 min() 封顶：主体在 @container mgr (max-width: 60em) 以下改成上下堆叠，列表变成满宽，
// 测量值照抄过来会把规则信息列压成 0，右侧操作按钮整组溢出被 .mgr-content 裁掉。
// 封顶就用 --app-record-pane-width 这把现成的尺子，堆叠时搜索列维持并排档的宽度，不再另立第二个上限。
// 上限取的是「列表卡片宽」而不是原先随手减的 sp-xl：那两条在 md 13 起就互相错开 0.4~1.2px，
// 谁生效取决于字号，收 inset 时这点差会原样留在其中一条上（量得末两档各差 0.41 / 1.21px），
// 同一把尺子重写后四个字号都归零。
const searchColStyle = computed(() => recordListWidth.value > 0
  ? {
    width: `min(calc(${recordListWidth.value}px - var(--rule-search-right-inset)), calc(var(--app-record-pane-width) - var(--app-card-gutter) * 2 - var(--rule-search-right-inset)))`
  }
  : null)

const RECORD_PAGE_SIZE = 100

let detailTask: Promise<void> = null
let recordLoadSeq = 0
let flashTimer: ReturnType<typeof setTimeout> = null

const mockMgrTarget = inject<Ref<MockMgrTarget>>('mockMgrTarget', null)

const isWeb = window.isWeb

onMounted(() => {
  window.addEventListener('resize', updateSearchWidth)
  updateSearchWidth()

  // 记录列表宽度随窗口/媒体查询变化，直接测量后回写给搜索列
  const listHost = recordListRef.value?.$el as HTMLElement
  if (listHost != null) {
    recordListObserver = new ResizeObserver(() => {
      recordListWidth.value = listHost.offsetWidth
    })
    recordListObserver.observe(listHost)
  }

  curRule.value = new ProxyMock.MockRule()
  const target = mockMgrTarget?.value
  if (target?.ruleId != null) {
    void openTargetRule(target)
  } else {
    selectActiveMockRule()
  }
})

// 面板打开期间再次录制并点击「查看」时，直接切换定位
watch(() => mockMgrTarget?.value, (target) => {
  if (target?.ruleId != null) void openTargetRule(target)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateSearchWidth)
  recordListObserver?.disconnect()
  recordListObserver = null
  if (flashTimer != null) clearTimeout(flashTimer)
})

watch(showSearchResult, (show) => {
  if (show) updateSearchWidth()
})

// 搜索列宽度变化后，结果面板宽度需要按新的输入框宽度重算
watch(recordListWidth, () => nextTick(updateSearchWidth))

function updateSearchWidth() {
  searchWidth.value = searchBox.value?.offsetWidth ?? 0
}

function onSearchBoxClick() {
  if (keyword.value != '' && rules.value?.length > 0) showSearchResult.value = true
}

watch(keyword, async () => {
  if (keyword.value == '') {
    showSearchResult.value = false
    rules.value = null
    return
  }

  const kw = keyword.value
  try {
    const result = await searchMockRules(kw)
    if (keyword.value !== kw) return
    rules.value = result ?? []
  } catch (err) {
    if (keyword.value !== kw) return
    rules.value = []
    showNotify({ message: t('common.searchNoMatch'), type: 'danger', duration: 800 })
  }
  showSearchResult.value = true
})

function startNewRecord() {
  if (curRule.value?._id == null) return
  draft.value = emptyRecord(curRule.value._id)
  savedSnapshot.value = recordSnapshot(draft.value)
  isNew.value = true
  curRecordId.value = null
  nextTick(() => recordEditorRef.value?.focusField({ code: 'urlEmpty', field: 'url' }))
}

// 深链 / 重复 URL / 冲突恢复共用：把一条记录装入列表并进入编辑态
function openRecord(record: ProxyMock.MockRecord) {
  if (record == null) return
  if (curRule.value.requests == null) curRule.value.requests = new Map()
  curRule.value.requests.set(record.id, record)
  curRecordId.value = record.id
  draft.value = prettifyRecordJson(cloneRecord(record))
  savedSnapshot.value = recordSnapshot(draft.value)
  isNew.value = false
}

// 草稿、快照、脏标记与列表选中项必须一起归零，漏一行就会出现「编辑器空了但列表仍高亮」
function clearEditorState() {
  draft.value = null
  savedSnapshot.value = null
  isNew.value = false
  curRecordId.value = null
}

// 保存成功后的回显：本地草稿换成服务端生成的 id 与最新 updatedAt，再落到列表并闪一下
function applySavedRecord(result: ProxyMock.MockRecordSaveResult) {
  const saved = cloneRecord(draft.value)
  saved.id = result.id
  saved.updatedAt = result.updatedAt
  openRecord(saved)
  locateRecord(saved.id, true)
  showNotify({ message: t('mock.editor.saveSuccess'), type: 'success', duration: 1000 })
}

function locateRecord(id: string, flash: boolean = false) {
  if (id == null) return
  if (flash) {
    flashRecordId.value = id
    if (flashTimer != null) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      flashRecordId.value = null
      flashTimer = null
    }, 1200)
  }
  nextTick(() => {
    const host = recordListRef.value?.$el as HTMLElement
    host?.querySelector(`[data-record-id="${id}"]`)?.scrollIntoView({ block: 'nearest' })
  })
}

async function openTargetRule(target: MockMgrTarget) {
  if (target.record != null && target.record.ruleId != null && target.record.ruleId !== target.ruleId) return
  curRule.value = { _id: target.ruleId } as ProxyMock.MockRule
  detailTask = fetchMockRuleDetail()
  await detailTask
  if (target.record != null && curRule.value?._id === target.ruleId) {
    openRecord(target.record)
    locateRecord(target.record.id)
  }
}

async function addRecord() {
  if (curRule.value?._id == null) {
    showNotify({ message: t('mock.editor.selectRuleFirst'), type: 'warning', duration: 800 })
    return
  }
  if (!await confirmDiscard()) return
  if (detailTask != null) await detailTask
  startNewRecord()
}

async function onRecordSave() {
  // 重入保护：保存中重复点击不再发请求，否则新建可能落两条同 url 记录
  if (saving.value) return
  if (curRule.value?._id == null) {
    showNotify({ message: t('mock.editor.selectRuleFirst'), type: 'warning', duration: 800 })
    return
  }
  if (draft.value == null) return
  // 无改动时重复保存会推进 updatedAt，让其他窗口的锁提前失效
  if (!dirty.value && !isNew.value) return

  const issues = validateMockRecord(draft.value)
  if (issues.length > 0) {
    const issue = issues[0]
    showNotify({ message: t(`mock.editor.validation.${issue.code}`), type: 'warning', duration: 1500 })
    recordEditorRef.value?.focusField(issue)
    return
  }

  if (detailTask != null) await detailTask
  saving.value = true
  try {
    // 保存前先查重，避免拿服务端错误去提示；唯一性以匹配条件为准
    const duplicate = await findRecordByUrl(curRule.value._id, draft.value.url)
    if (duplicate != null && duplicate.id !== draft.value.id && isSameMatch(duplicate, draft.value)) {
      if (await confirmOpenExisting()) openRecord(duplicate)
      return
    }

    const expectedUpdatedAt = isNew.value ? undefined : draft.value.updatedAt
    const result = await saveMockRecord(draft.value, expectedUpdatedAt, { silentError: true })
    applySavedRecord(result)
  } catch (err) {
    const info = describeMockSaveError(err)
    if (info.kind === 'conflict') {
      // 冲突时保留本地内容，由用户选择覆盖保存或加载最新版本
      showConflict.value = true
      return
    }
    if (info.kind === 'duplicateUrl') {
      const existing = info.existingRecordId != null
        ? await getMockRecord(info.existingRecordId, { silentError: true })
        : await findRecordByUrl(curRule.value._id, draft.value.url)
      if (existing != null && existing.id !== draft.value.id && await confirmOpenExisting()) {
        openRecord(existing)
        return
      }
      showNotify({ message: t('mock.recordPanel.duplicateMessage'), type: 'warning', duration: 1500 })
      return
    }
    if (info.kind === 'validation' && info.code) {
      showNotify({ message: t(`mock.editor.validation.${info.code}`), type: 'warning', duration: 1500 })
      return
    }
    showNotify({ message: t('mock.editor.saveFailed'), type: 'danger', duration: 1500 })
  } finally {
    saving.value = false
  }
}

/** 双方都有 match 时按匹配条件判断重复；旧记录无 match 时退回 url 比较 */
function isSameMatch(left: ProxyMock.MockRecord, right: ProxyMock.MockRecord): boolean {
  if (left?.match == null || right?.match == null) return true
  return canonicalMatch(left.match) === canonicalMatch(right.match)
}

async function confirmOpenExisting(): Promise<boolean> {
  try {
    await showConfirmDialog({
      title: t('mock.record.openExistingTitle'),
      message: t('mock.record.openExistingMessage', { rule: curRule.value?.name ?? '' }),
      confirmButtonText: t('mock.record.openExisting'),
      cancelButtonText: t('mock.record.keepEditing')
    })
    return true
  } catch (err) {
    return false
  }
}

async function onConflictReload() {
  showConflict.value = false
  await reloadLatest()
}

// 覆盖保存：以服务端最新 updatedAt 作为期望值重试，保留本地内容
async function onConflictOverwrite() {
  showConflict.value = false
  const recordId = draft.value?.id
  if (recordId == null || saving.value) return
  saving.value = true
  try {
    const latest = await getMockRecord(recordId, { silentError: true })
    if (latest == null) {
      showNotify({ message: t('mock.record.missing'), type: 'warning', duration: 1500 })
      return
    }
    const result = await saveMockRecord(draft.value, latest.updatedAt, { silentError: true })
    applySavedRecord(result)
  } catch (err) {
    const info = describeMockSaveError(err)
    if (info.kind === 'conflict') {
      showConflict.value = true
      return
    }
    if (info.kind === 'duplicateUrl') {
      showNotify({ message: t('mock.recordPanel.duplicateMessage'), type: 'warning', duration: 1500 })
      return
    }
    showNotify({ message: t('mock.editor.saveFailed'), type: 'danger', duration: 1500 })
  } finally {
    saving.value = false
  }
}

async function reloadLatest() {
  const recordId = draft.value?.id
  if (recordId == null) return
  try {
    const latest = await getMockRecord(recordId, { silentError: true })
    if (latest == null) {
      showNotify({ message: t('mock.record.missing'), type: 'warning', duration: 1500 })
      return
    }
    openRecord(latest)
    showNotify({ message: t('mock.record.latestLoaded'), type: 'success', duration: 800 })
  } catch (err) {
    showNotify({ message: t('mock.record.latestLoadFailed'), type: 'danger', duration: 1200 })
  }
}

async function confirmDiscard(): Promise<boolean> {
  if (!dirty.value) return true
  try {
    await showConfirmDialog({
      title: t('mock.editor.unsavedTitle'),
      message: t('mock.editor.unsavedConfirm'),
      confirmButtonText: t('common.done'),
      cancelButtonText: t('common.cancel')
    })
    return true
  } catch (err) {
    return false
  }
}

async function onRuleSelect(rule: ProxyMock.MockRule) {
  // 未选中规则时取消按钮置灰不可用
  if (rule == null && curRule.value?._id == null) return
  if (!await confirmDiscard()) return

  if (rule != null) {
    curRule.value = rule
    curRule.value.requests = new Map()
    detailTask = fetchMockRuleDetail()
  } else {
    curRule.value = new ProxyMock.MockRule()
    detailTask = null
  }
  clearEditorState()
  recordOffset.value = 0
  recordHasMore.value = false
  keyword.value = ''
  showSearchResult.value = false
}

async function selectActiveMockRule() {
  try {
    const ruleId = await getActiveMockRule()
    // 用户已手动选择了规则时不再覆盖
    if (ruleId && curRule.value._id == null) onRuleSelect({ _id: ruleId } as ProxyMock.MockRule)
  } catch (err) {
    // 当前没有开启的规则时保持默认空规则
  }
}

async function fetchMockRuleDetail() {
  if (curRule.value.name == null && curRule.value._id == null) return

  const ruleId = curRule.value._id
  try {
    const detail = await getMockRuleDetail(ruleId)
    // 快速切换规则时丢弃过期响应，避免覆盖后选中的规则
    if (curRule.value?._id !== ruleId) return
    curRule.value = detail
    curRule.value.requests = new Map()
    clearEditorState()
    await loadRecords(true)
  } catch (err) {
    if (curRule.value?._id !== ruleId) return
    showNotify({ message: t('mock.ruleNotFound'), type: 'warning', duration: 1000 })
  }
}

// 记录按 createdAt 分页加载，避免大规则一次性读全量
async function loadRecords(reset: boolean = false) {
  const rule = curRule.value
  if (rule?._id == null) return
  if (!reset && (recordLoading.value || !recordHasMore.value)) return

  const seq = ++recordLoadSeq
  if (reset) {
    recordOffset.value = 0
    recordHasMore.value = false
    if (rule.requests == null) rule.requests = new Map()
    else rule.requests.clear()
  }

  recordLoading.value = true
  try {
    const page = await getMockRecords(rule._id, recordOffset.value, RECORD_PAGE_SIZE)
    if (seq !== recordLoadSeq || curRule.value?._id !== rule._id) return
    if (rule.requests == null) rule.requests = new Map()
    for (const record of page?.items ?? []) rule.requests.set(record.id, record)
    recordOffset.value += page?.items?.length ?? 0
    recordHasMore.value = page?.hasMore === true
  } catch (err) {
    if (seq === recordLoadSeq) showNotify({ message: t('mock.recordLoadFailed'), type: 'danger', duration: 1200 })
  } finally {
    if (seq === recordLoadSeq) recordLoading.value = false
  }
}

// 弹窗直接绑定 curRule，取消或保存失败时回滚，避免标题栏显示未保存的名称
const ruleEditBackup = ref<{ name: string, desc: string }>(null)

function onRuleEdit(rule?: ProxyMock.MockRule) {
  curRule.value = rule == null ? new ProxyMock.MockRule() : rule
  ruleEditBackup.value = { name: curRule.value.name ?? '', desc: curRule.value.desc ?? '' }
  showSearchResult.value = false
  showRuleEdit.value = true
}

function onRuleEditClose(action: string): Promise<boolean> | boolean {
  if (action === 'confirm') return saveRule(true)
  if (ruleEditBackup.value != null && curRule.value != null) {
    curRule.value.name = ruleEditBackup.value.name
    curRule.value.desc = ruleEditBackup.value.desc
  }
  ruleEditBackup.value = null
  return true
}

function onRuleDelete(rule: ProxyMock.MockRule) {
  if (rule == null || rule._id == null) return
  curRule.value = rule
  showSearchResult.value = false
  showRuleDelete.value = true
}

async function onRuleDeleteConfirm() {
  try {
    await deleteMockRule(curRule.value._id)
    curRule.value = new ProxyMock.MockRule()
    detailTask = null
    clearEditorState()
    recordOffset.value = 0
    recordHasMore.value = false
    showRuleDelete.value = false
  } catch (err) {
    showNotify({ message: t('mock.deleteFailed'), type: 'warning', duration: 1000 })
  }
}

async function onMockSwitchChanged(rule: ProxyMock.MockRule) {
  curRule.value = rule
  const next = rule.isMock
  // 状态切换用专用提示，保存失败必须回退开关，避免界面与实际生效状态不一致
  if (!await saveRule(false)) {
    rule.isMock = !next
    return
  }
  showNotify({
    message: next ? t('mock.rule.enabledToast') : t('mock.rule.disabledToast'),
    type: next ? 'success' : 'warning',
    duration: 800
  })
}

async function saveRule(notifySuccess: boolean): Promise<boolean> {
  if (curRule.value == null) return false

  const name = (curRule.value.name ?? '').trim()
  if (name === '') {
    showNotify({ message: t('mock.rule.nameRequired'), type: 'warning', duration: 1000 })
    return false
  }
  curRule.value.name = name

  const isNewRule = curRule.value._id == null
  let saved = false
  try {
    // 只保存规则元信息，请求记录由 onRecordSave 单独落盘
    curRule.value._id = await saveMockRule(curRule.value)
    // 已有规则无需重载记录，避免切换开关/改名时丢掉已加载的分页
    if (isNewRule) await fetchMockRuleDetail()
    saved = true
    if (notifySuccess) showNotify({ message: t('mock.ruleSaveSuccess'), type: 'success', duration: 500 })
    // 搜索结果带名称缓存，改名后不刷新会继续显示旧名字
    await refreshRuleSearch()
  } catch (err) {
    // 规则在别处被删除时服务端只会返回“不存在”，提示重新选择比笼统失败更明确
    const message = normalizeErrorText(err).includes('不存在')
      ? t('mock.ruleNotFound')
      : t('mock.ruleSaveFailed')
    showNotify({ message, type: 'danger', duration: 1200 })
  }
  // 保存失败时保留弹窗，避免用户丢失刚输入的名称
  if (saved) {
    ruleEditBackup.value = null
    showRuleEdit.value = false
  }
  return saved
}

async function refreshRuleSearch() {
  const kw = keyword.value
  if (kw === '') return
  try {
    const result = await searchMockRules(kw)
    if (keyword.value !== kw) return
    rules.value = result ?? []
  } catch (err) {
    // 刷新失败不影响已保存结果
  }
}

async function onRecordSelected(record: ProxyMock.MockRecord) {
  if (record.id === curRecordId.value && !isNew.value) return
  if (!await confirmDiscard()) return
  curRecordId.value = record.id
  draft.value = prettifyRecordJson(cloneRecord(record))
  // 快照取自格式化后的草稿，仅改变展示时不会出现“未保存”
  savedSnapshot.value = recordSnapshot(draft.value)
  isNew.value = false
}

function onRecordDelete(id: string) {
  pendingDeleteId.value = id
  showRecordDelete.value = true
}

async function onRecordDeleteConfirm() {
  const id = pendingDeleteId.value
  pendingDeleteId.value = null
  showRecordDelete.value = false
  if (curRule.value?._id == null || id == null) return

  try {
    await deleteMockRecord(id)
    curRule.value.requests?.delete(id)
    // 删除的是已加载区间内的记录，游标同步回退一位，避免下次翻页漏读
    recordOffset.value = Math.max(0, recordOffset.value - 1)
    if (curRecordId.value === id) {
      clearEditorState()
    }
  } catch (err) {
    showNotify({ message: t('mock.deleteFailed'), type: 'warning', duration: 1000 })
  }
}

// 数据搬运只留两个入口：导入（文件 / URL / 备份位置）与导出（本机文件 / 备份位置）。
// 备份不再是独立入口——它只是导出的一种目标，恢复则是导入的一种来源。
const headMenuActions = computed(() => [
  { key: 'import', text: t('mock.import.menuTitle'), icon: 'icon-import' },
  {
    key: 'export',
    text: t('mock.export.menuTitle'),
    icon: 'icon-export',
    // 进行中不再发起第二份（文件导出与备份共用这一项），空库也不给导一个空包；原因写在条目第二行
    disabled: exportRunning.value || backupRunning.value || exportRuleTotal.value === 0,
    hint: exportRunning.value || backupRunning.value
      ? t('mock.export.menuBusy')
      : exportRuleTotal.value === 0 ? t('mock.export.menuEmpty') : undefined
  },
])

function onHeadMenuSelect(action: { key?: string }) {
  showHeadMenu.value = false
  if (action.key === 'export') openExport('file')
  if (action.key === 'import') showImport.value = true
}

/** 打开导出弹窗并点名停在哪一档：菜单走本机文件，标题行的备份浮标走备份位置 */
function openExport(target: 'file' | 'backup') {
  exportTarget.value = target
  showExport.value = true
}

/** 「查看场景」跳的就是导入结果里那几个场景之一，走的是与列表选中同一条路径（含未保存改动的确认） */
function onImportGoto(ruleId: string) {
  showImport.value = false
  onRuleSelect({ _id: ruleId } as ProxyMock.MockRule)
}

// 合并到当前场景会把库内记录改掉，而这一页的记录列表是进场景时读的一次；不重读用户看到的就是旧的一半
function onImported(ruleIds: string[]) {
  if (ruleIds.includes(curRule.value?._id)) detailTask = fetchMockRuleDetail()
}

// 「无规则时导出置灰」要的是库内场景总数，而这一页只在搜索时读规则，没有别的常驻读数可用，
// 只能在菜单展开的当口取一次。判据只认明确数出来的 0：查询失败或返回空体都记成未知并放行，
// 置灰错了会把导出彻底锁死，比晚一格置灰贵得多
watch(showHeadMenu, async (open) => {
  if (!open) return
  try {
    const result = await searchMockRules('')
    exportRuleTotal.value = result?.length ?? null
  } catch (err) {
    exportRuleTotal.value = null
  }
})

</script>

<style scoped>
/* 分栏阈值要跟着字号走，所以这里做成查询容器而不是用视口 @media：容器查询里的 em 按容器的 font-size
   解析（#app 继承下来的 --van-font-size-md，中间没有任何一层改过字号），与右侧编辑区那些 min-width
   全部用 md 倍数的行是同一把尺子。@container 管不到容器自己，本条查询的三条规则都在后代上。
   副作用 checked 过：inline-size containment 带出的 layout containment 会让本元素成为 fixed 后代的包含块，
   而子树里的浮层都绕开了——确认弹窗挂 body、van-popover 是 absolute 且本元素早已是 position:relative。 */
.mgr-content {
  flex-direction: column;
  /* van-row 默认 wrap，列方向下高度超出弹层时会把主体换到右侧列并移出可视区 */
  flex-wrap: nowrap;
  position: relative;
  width: var(--app-popup-w-lg);
  min-width: min(375px, 100vw);
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  container-type: inline-size;
  container-name: mgr;
  /* background: var(--van-gray-1); */
}

.top-bar {
  flex: none;
  flex-wrap: nowrap;
}

.rule-search-col {
  /* 顶部搜索框的右缘与记录筛选行的排序条右端对齐：排序条右缘离 pane 右缘一个 sp-xl，而列左缘比 pane 左缘
     先让出一个沟道，两头相减就是这条 inset（md13 收 5.4px，随字号缩放）。
     原先这里收的是让两颗「+」落在同一条竖线上的差，记录的「+」挪进搜索框之后那条依据不再成立。 */
  --rule-search-right-inset: calc(var(--app-sp-xl) - var(--app-card-gutter));
  flex: none;
  /* 宽度由记录列表实测值内联覆盖，这里只作首帧兜底：列表卡片宽（pane 宽减左右外边距）再让出上面那点 inset */
  width: calc(var(--app-record-pane-width) - var(--app-card-gutter) * 2 - var(--rule-search-right-inset));
  /* 与右侧两行高度的规则信息居中对齐 */
  display: flex;
  align-items: center;
}

/* Vant 把 .van-cell 的行高钉成 24px，落进这只定高控件会把行末裸图标的 hover 方格撑到 35px、
   溢出下划线；方格本来只该是字形加上下各 sp-tight，所以行高交还给图标自己。
   Vant 给这一层另带的 8px 左右内边距（配 -8px 的 margin-right 顶回单元格内容右缘）一并清零：
   「+」的落点由热区右缘钉住，清零前后一模一样，省下的那 8px 全还给输入框——排序并到两枚之后
   占位符仍差一档，就是靠这 8px 补上的。 */
.record-field :deep(.van-field__right-icon),
.rule-search-field :deep(.van-field__right-icon) {
  line-height: 1;
  padding: 0;
  margin-right: 0;
}

.rule-head-col {
  /* 搜索列宽度固定后，剩余空间全部给规则信息列 */
  flex: 1 1 0;
  min-width: 0;
  white-space: nowrap;
}

.mgr-body {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  /* 编辑器列的内容宽度较大，允许换行会把编辑区挤到列表下方并被弹层裁掉 */
  flex-wrap: nowrap;
}

.record-pane {
  display: flex;
  flex-direction: column;
  width: var(--app-record-pane-width);
  /* 列表自带 5px 外边距，撑满主体高度后底边才能与右侧编辑器对齐 */
  height: 100%;
  min-height: 0;
}

/* 记录总数并进搜索框的标签槽：字号降一档，配色跟着全局那条 `.van-field__label`（已是 --van-text-color-2）。
   右距读本站的紧凑档而不是 Vant 那条恒定的 --van-padding-sm（12px 不随字号缩放）。
   标签列宽随位数涨（md13 实测「共 7 条」34.96px、「共 10000 条」60.77px），两位数以内占位符整句放得下，
   三位起就靠下面那条省略号收尾，而不是把「st」这类字形拦腰裁掉。 */
.record-total {
  font-size: var(--van-font-size-sm);
}

.record-field :deep(.van-field__label) {
  margin-right: var(--app-sp-tight);
}

.record-field :deep(.van-field__control) {
  text-overflow: ellipsis;
}

.record-filter {
  /* 标题行撤掉后这一行就是记录列的顶行，上距取原先标题行那一档，免得搜索框贴住顶部搜索栏 */
  padding: var(--app-sp-sm) var(--app-sp-xl) var(--app-sp-sm);
}

/* 下划线、定高、左右内边距全在 .control-field，这里只剩这一行自己的排版。 */
.record-field {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

/* 右侧图标槽里「新建 + 排序三档」并成一组：排序原来在输入框外单独占一列，收进来后间距读本站紧凑档，
   不再吃行级 gap。 */
.record-field-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

/* 两只搜索框的左图标同源：间距照本行自己的紧凑档，Vant 默认那条钉死 4px。 */
.record-field :deep(.van-field__left-icon),
.rule-search-field :deep(.van-field__left-icon) {
  margin-right: var(--app-sp-tight);
  color: var(--van-text-color-3);
}

/* 排序三枚图标：热区与字形档读 .icon-action / .action-glyph，未选中的那一档用文字档位而不是灰阶
   （灰阶在暗色整体反转，比能点的还抢眼）。选择器带 .record-sort 是为了压过全局的 .icon-action.action-glyph--*。 */
.record-sort {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--app-sp-xs);
}

.record-sort .record-sort-icon {
  color: var(--van-text-color-2);
}

/* 当前档要看着像被按下去的那一枚，只换色不够：底色取列表选中态那同一档（primary 8%），
   悬停再深一档，热区方格本就由 .icon-action 的 padding + radius 定好，加底不改宽。 */
.record-sort .record-sort-icon.is-active {
  color: var(--van-primary-color);
  background: color-mix(in srgb, var(--van-primary-color) 8%, transparent);
}

.record-sort .record-sort-icon.is-active:hover {
  background: color-mix(in srgb, var(--van-primary-color) 12%, transparent);
}

/* 按下态在两枚上都再深一档，且必须排在 is-active:hover 之后：两条同为 (0,4,0)，靠注入顺序决胜。 */
.record-sort .record-sort-icon:active,
.record-sort .record-sort-icon.is-active:active {
  background: color-mix(in srgb, currentColor 16%, transparent);
}

.record-limit {
  flex: none;
  margin: 0 var(--app-sp-tight) var(--app-sp-sm);
  padding: var(--app-sp-sm) var(--app-sp-lg);
  /* 限额提示是告警文案，不应落在最小号 */
  font-size: var(--van-font-size-sm);
}

.record-limit.is-reject {
  --van-notice-bar-text-color: var(--van-danger-color);
  --van-notice-bar-background: color-mix(in srgb, var(--van-danger-color) 8%, transparent);
}

/* 记录行：两行固定结构（标识行 + 元信息行），行高收住，长文本统一尾部省略 */
.record-row {
  /* 行内尺寸随全局字号缩放：正文 md 为基准，配色块按 md 的 0.77 倍跟随 */
  --record-line-font: var(--van-font-size-md);
  --record-chip-font: calc(var(--record-line-font) * 0.8);
  --record-row-pad-x: calc(var(--record-line-font) * 0.8);
  font-size: var(--record-line-font);
  padding: calc(var(--record-line-font) * 0.5) var(--record-row-pad-x);
  min-height: calc(var(--record-line-font) * 3.7);
}

/* 记录 item 的分割线与行内元素同一起点：左右各留本行自己的横向内边距，
   不跟 Vant 默认的 --van-padding-md（16px）——这行 padding 已收窄到 0.8em，
   照 16px 缩进会让线比方法色块晚起笔，和全局 .van-cell:after 的 left/right:0 也接不上。 */
.record-row:after {
  left: var(--record-row-pad-x);
  right: var(--record-row-pad-x);
}

.record-row :deep(.van-cell__title) {
  min-width: 0;
}

.record-row :deep(.van-cell__label) {
  margin-top: calc(var(--record-line-font) * 0.4);
  min-width: 0;
}

.record-line {
  display: flex;
  align-items: center;
  gap: calc(var(--record-line-font) * 0.4);
  min-width: 0;
  overflow: hidden;
}

.record-line--meta {
  gap: calc(var(--record-line-font) * 0.5);
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-xs);
  line-height: 1.78;
  min-width: 0;
}

.record-status-group {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--record-line-font) * 0.3);
  margin-left: auto;
  flex-shrink: 0;
}

.record-level {
  flex: none;
  cursor: default;
}

.record-status {
  flex: none;
  font-weight: 600;
}

.record-title {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color);
  font-size: var(--van-font-size-md);
  font-weight: 600;
  line-height: 1.54;
}

.record-title-text {
  display: inline-block;
  max-width: 100%;
  vertical-align: bottom;
}

.record-path {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color-3);
}

/* 徽标带变体名，允许收缩截断（nowrap/ellipsis 走全局 .truncate），上限用 em 跟着本行字号缩放。
   变体应答是「返回哪份响应」的属性而不是开关状态，所以不跟规则的启用一样用绿色，
   否则同一行里绿字既表示启用又表示选过变体，读不出区别。 */
.record-meta {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 8em;
  color: var(--van-text-color-2);
}

/* 告警只显示第一条，其余折叠成 +N，完整说明放在 title 里 */
.record-warn {
  flex: none;
}

.record-warn :deep(.van-icon) {
  /* 文本行内图标跟随所在行的字号 */
  font-size: 1em;
}

/* 行内操作：内边距、圆角、hover 底色读 global.css 的 .icon-action，这里只留字号与颜色语义 */
.record-action {
  margin-left: .4em;
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-lg);
}

.record-action--danger:hover {
  color: var(--van-danger-color);
}

.record-action--muted:hover {
  color: var(--van-text-color);
}

.record-load-more-cell {
  padding: .46em .77em;
}

.record-list {
  flex: 1 1 auto;
  min-height: 0;
}

.record-load-more {
  color: var(--van-primary-color);
  font-size: var(--van-font-size-sm);
}

.rule-editor-col {
  display: flex;
  flex-direction: column;
  /* flex-basis 归零，避免内容固有宽度参与换行判断 */
  flex: 1 1 0;
  min-width: 0;
  /* 让位量取列表卡片的外边距（.border-bg 的 --app-card-gutter），两侧底边才对得齐。
     原先按顶部拖拽区高度 md*0.8 扣，字号 13 档实测编辑器列比列表卡片底高出 5.4px，字号越大差得越多。 */
  height: calc(100% - var(--app-card-gutter));
  padding: 0 var(--app-sp-tight);
  position: relative;
}

.editor-placeholder {
  margin: auto;
  color: var(--van-text-color-3);
}

/* 规则状态收拢在头部：名称后的标签是唯一状态说明，避免与开关重复 */
.rule-head-title {
  gap: var(--app-sp-md);
  min-width: 0;
}

.rule-head-name {
  flex: none;
  max-width: calc(var(--van-font-size-md) * 12);
  min-width: 0;
}

.rule-state-tag {
  flex: none;
}

/* 「查看进度」是能点回弹窗的浮标，不是状态标签：Vant 的 tag 只会显示，光标得自己给 */
.rule-progress-tag {
  flex: none;
  cursor: pointer;
}

.rule-head-desc {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.rule-mock-switch {
  gap: var(--app-sp-md);
  margin-left: var(--app-sp-xl);
}

.rule-mock-switch-label {
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 草稿行：与正式记录区分，避免用户以为已落盘 */
.record-draft-row {
  background: color-mix(in srgb, var(--van-warning-color) 12%, transparent);
}

.record-flash {
  animation: record-flash 1.2s ease-out;
}

@keyframes record-flash {
  0% {
    background: color-mix(in srgb, var(--van-primary-color) 24%, transparent);
  }

  100% {
    background: transparent;
  }
}

/* 保存冲突走的是自定义内容 + 自定义动作区，不经过 van-dialog 的 message/footer，
   所以这里逐档复刻标准弹窗的间距：8/24/8 的正文 + 8/24/16 的动作区，
   与标题共用同一条沟道，否则正文比标题窄半档、底部还会多出一条白带 */
.conflict-message {
  padding: var(--van-padding-xs) var(--app-dialog-gutter);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
  line-height: 1.5;
}

.conflict-actions {
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

/* 只有搜索那枚弹层的触发器要撑满列宽；写在全页范围会连带把「更多」菜单的方格按钮拉成一整行 */
.rule-search-col :deep(.van-popover__wrapper) {
  display: block;
  width: 100%;
}

/* 取消图标只保留它与标题列之间的沟道（这是布局约束，留在站点）；
   字形尺寸、热区、配色与置灰档一律读同排那套 .icon-action / .action-glyph */
.rule-cancel-icon {
  margin-right: var(--app-sp-xl);
}

.rule-head-cell :deep(.van-cell) {
  padding: var(--app-sp-tight) var(--app-sp-xl);
  flex-wrap: nowrap;
}

.rule-head-cell :deep(.van-cell__title) {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.rule-head-cell :deep(.van-cell__value),
.rule-head-cell :deep(.van-cell__right-icon) {
  flex: none;
  white-space: nowrap;
}

/* 裸图标的字形档与配色（.action-glyph 一族）在 global.css，与同排之外的行内动作同源；
   内边距、圆角、hover 底色读同文件的 .icon-action。 */

.rule-head-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--app-sp-tight);
}

/* 菜单的宽高与两行排版都在 global.css 的浮层菜单一节：弹层被 Vant teleport 到 body，
   元素不带本页的 scope id，这里再写一份同名 scoped 规则不会命中任何元素。 */

.rule-head-col :deep(.van-cell__title) {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* 结果面板只淡入，避免默认 zoom 缩放在宽面板上产生横向拉伸 */
:global(.rule-search-popover.van-popover-zoom-enter-from),
:global(.rule-search-popover.van-popover-zoom-leave-active) {
  transform: none;
}

.search-result {
  max-height: 50vh;
}

.rule-snap-item {
  width: 100%;
}

/* Vant 把 __title 与 __value 都设成 flex:1（均分），__title 的 min-width 默认 auto 又按内容撑开，
   名称+描述一长就把放编辑/删除图标的 __value 顶出可见区。这里让标题可缩、值只占自身宽：
   截断交还给标题里的 .result-desc，按钮恒在右侧。 */
.rule-snap-item :deep(.van-cell__title) {
  flex: 1 1 0;
  min-width: 0;
}

.rule-snap-item :deep(.van-cell__value) {
  flex: none;
}

/* 名称与描述单行并排（排布同顶部规则头部，名称封顶收窄到 8em）：名称占自身宽、不参与收缩，
   描述吃剩余并截断。原先名称也带 flex-shrink，描述一长两者按比例抢宽度，名称会被压到只剩一个字符 */
.result-title-row {
  gap: var(--app-sp-md);
  min-width: 0;
}

.result-name {
  flex: none;
  max-width: calc(var(--van-font-size-md) * 8);
  min-width: 0;
}

.result-desc {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 阈值由右侧编辑区最宽的那一行反推，不是拍的。今天这一行是响应表单的响应体头部：
   「响应体」+ JSON/XML/TEXT/BINARY 四枚单选 + 体积数字 + 两枚工具按钮，两头都不许折行
   （见 MockResponseForm 的 .section-head 与 .body-type），所以它排不开时只能靠分栏来救。
   整行固有宽（字号 7~10 = md 11~14，常规数字 '1.2 KB'）：中文 331.7 / 361.5 / 391.2 / 421.0px，
   英文 376.3 / 410.2 / 444.0 / 477.9px；数字宽到 '123.5 KB' 各加 13.3px（md14）。
   这组比上一版小 4.00px 且各档相同——那 4px 就是两枚工具按钮换成裸图标后省下的 1px 描边×2×2，
   所以换算成容器宽时沿用上一版的同一把尺子（425.0px=56.4em、481.9px=63.0em 两点定出的 0.116em/px）：
     整行完整——中文任何数字 57.5em 封顶，英文常规数字 62.5em，英文宽数字 64.1em；
     只保标题+单选+按钮、数字让位——58.5em（上一版 59.0em 同比例下移）。
   取 60em 的两个边界：上沿是「最大字号（md14）不许在默认窗口翻档」——默认窗口实测容器
   879.195~881.59px = 62.80~62.97em，60em 留 2.8em（容器 39px / 窗口 49px）余量；下沿是 58.5em 那档，
   再低就要裁到单选字形。60~62.5em 之间英文常规数字让掉几个像素的省略号，这是 .body-size 的 shrink 20
   本来就管着的事，不再为它把整页改版——上一版取 65em 正是为了兜住 '123.5 KB' 那种极端读数，
   代价是默认窗口整档落进堆叠，横向空间白扔一片。取 63em 那版则是卡在 63.0em 线上，翻不翻档
   取决于两三个像素的取整；现在这条约束交给省略号吸收，翻档点离现场有 2.8em，怎么取整都翻不动。
   窗口门槛（容器宽 = 80vw，故门槛窗口宽 = 阈值 × md ÷ 0.8）：字号 10 要到窗口宽 ≤1050px 才堆叠，
   字号 9 是 975px、字号 8 是 900px、字号 7 是 825px。翻档点已离线量过：四档字号在容器 = 60×md 那一格
   各自堆叠、宽 2px 即并排，同一切片把旧 65em 也跑了一遍——只有字号 10 在默认窗口落进堆叠，正是要修的那条。
   历史：50em（只保变体行）→ 68em → 63em → 65em → 60em。
   方法账：本轮用同一 harness（真 scoped CSS 由 @vue/compiler-sfc 现编 + 真 Vant 组件）复算了上一版的
   published 值，老按钮壳在 md14 英文量得 481.86px 对 481.9px，差 0.04px，两版数字同一把尺子可比。
   Onboarding 的 720px 不跟着改：那量的是窗口，不是这个 80vw 抽屉的自身宽度。 */
@container mgr (max-width: 60em) {
  .mgr-body {
    flex-direction: column;
  }

  .record-pane {
    width: 100%;
    /* 堆叠时上下两段抢同一份高度。列表 32% 是常规档（670px 高的窗口给列表卡片约 3 行）；
       30md 是编辑器地板：编辑器列扣掉两行表头、tab 标签栏和响应区上方 11md 的固定开销后，
       正文至少要能显示 8 行，所以窗口偏矮时以这一项接管。104px 只防极矮窗口把列表压没。
       原先写死 36% 时，670px 高的窗口正文只剩 4~6 行，即「窄窗口里编辑器显示不全」。 */
    height: max(104px, min(32%, calc(100% - calc(var(--van-font-size-md) * 30))));
  }

  .rule-editor-col {
    flex: 1 1 0;
    width: 100%;
    height: auto;
    min-height: 0;
    padding: 0;
  }
}
</style>
