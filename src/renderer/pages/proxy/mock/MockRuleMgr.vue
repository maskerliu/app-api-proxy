<template>
  <van-row class="mgr-content">
    <!-- 这一页是 position=left 的抽屉，popup 从视口 y=0 起，顶端仍压在 App.vue .drag-bar 那条 32px
         拖拽区之下（遮罩出现时 drag-bar 还会提到 9999 层，盖在抽屉上），首行控件落在带内就点不到。
         所以桌面端首行整段让开 32px 再留一档间距；Web 分支没有拖拽区，让位为 0。 -->
    <van-row class="border-bg top-bar" justify="start" style="width: calc(100% - var(--app-card-gutter) * 2);"
      :style="{ paddingTop: isWeb ? '0' : 'calc(2px + var(--app-sp-md))' }">
      <van-col class="rule-search-col" :style="searchColStyle">
        <van-popover class="rule-search-popover" v-model:show="showSearchResult" trigger="manual"
          placement="bottom-start" :show-arrow="false" :offset="[0, 2]">
          <template #reference>
            <div ref="searchBox" style="width: 100%;" @click="onSearchBoxClick">
              <van-field v-model="keyword" class="control-field rule-search-field"
                :placeholder="$t('common.searchPlaceholder')">
                <template #left-icon>
                  <van-icon name="search" size="var(--van-font-size-md)" />
                </template>
                <template #right-icon>
                  <van-icon name="plus" class="icon-action action-glyph action-glyph--primary"
                    @click.stop="onRuleEdit(null)" />
                </template>
              </van-field>
            </div>
          </template>

          <RuleSearchPopover :rules="rules" :width="searchWidth" @select="onRuleSelect" @edit="onRuleEdit"
            @delete="onRuleDelete" />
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
      <van-col class="record-panel">
        <van-row class="record-panel-head" align="center" justify="space-between" :wrap="false">
          <span class="record-panel-title">{{ $t('mock.records') }}</span>
          <van-icon name="plus" class="icon-action action-glyph"
            :class="curRule._id == null ? 'action-glyph--disabled' : 'action-glyph--primary'"
            @click="curRule._id != null && addRecord()" />
        </van-row>
        <van-row class="record-filter" align="center" :wrap="false">
          <van-field v-model="recordKeyword" class="control-field record-field" clearable
            :placeholder="$t('mock.list.searchPlaceholder')">
            <template #left-icon>
              <van-icon name="search" size="var(--van-font-size-md)" />
            </template>
          </van-field>
          <mini-select :model-value="recordSort" class="record-sort" :options="sortOptions" align="end"
            @update:model-value="onSortChange" />
        </van-row>
        <van-notice-bar v-if="curRule.limitState?.warn" class="record-limit" wrapable :scrollable="false"
          :class="{ 'is-reject': curRule.limitState.reject }" :text="curRule.limitState.reject
            ? $t('mock.list.limitReject', { count: curRule.limitState.count, limit: MOCK_RECORD_REJECT_LIMIT })
            : $t('mock.list.limitWarn', { count: curRule.limitState.count })" />
        <RecordListPanel ref="recordListRef" :rule-id="curRule._id" :record-rows="recordRows"
          :record-total="recordTotal" :record-loading="recordLoading" :record-has-more="recordHasMore" :is-new="isNew"
          :draft="draft" :cur-record-id="curRecordId" :flash-record-id="flashRecordId" :warning-title="warningTitle"
          @select="onRecordSelected" @delete="onRecordDelete" @load-more="loadRecords()"
          @clear-filter="recordKeyword = ''"
          @focus-draft="recordEditorRef?.focusField({ code: 'urlEmpty', field: 'url' })"
          @clear-draft="clearEditorState" />
      </van-col>

      <van-col class="rule-editor-col">
        <mock-record-editor v-if="draft != null" ref="recordEditorRef" v-model:record="draft" :dirty="dirty"
          :saving="saving" :new-record="isNew" @save="onRecordSave" />
        <van-empty v-else class="editor-placeholder" image="search" image-size="96"
          :description="curRule._id == null ? $t('mock.editor.noRule') : $t('mock.editor.noRecord')" />
      </van-col>
    </van-row>

    <van-dialog :title="$t('mock.rule.delete.title')" v-model:show="showRuleDelete" show-cancel-button
      class="dialog--danger" :cancel-button-text="$t('common.cancel')" :confirm-button-text="$t('common.done')"
      @confirm="onRuleDeleteConfirm"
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
      class="dialog--danger" :cancel-button-text="$t('common.cancel')" :confirm-button-text="$t('common.done')"
      @confirm="onRecordDeleteConfirm" :message="$t('mock.record.delete.confirm')" />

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
import { MOCK_RECORD_REJECT_LIMIT } from '@shared'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { perfMark } from '../../../common/perf'
import MiniSelect from '../../components/MiniSelect.vue'
import MockExportDialog from './MockExportDialog.vue'
import MockImportDialog from './MockImportDialog.vue'
import MockRecordEditor from './MockRecordEditor.vue'
import RecordListPanel from './RecordListPanel.vue'
import RuleSearchPopover from './RuleSearchPopover.vue'
import { useRuleMgr } from './useRuleMgr'

// 搜索框、记录列表与编辑器都是模板里的 DOM 引用，实例留在组件里；
// 宽度测量与滚动定位这类直接读 DOM 的逻辑也一并留在这里。
const searchBox = ref<HTMLElement>()
const recordListRef = ref<InstanceType<typeof RecordListPanel>>()
const recordEditorRef = ref<InstanceType<typeof MockRecordEditor>>()
const recordListWidth = ref<number>(0)
const searchWidth = ref<number>(0)
const flashRecordId = ref<string>(null)
let recordListObserver: ResizeObserver = null
let flashTimer: ReturnType<typeof setTimeout> = null

const isWeb = window.isWeb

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

const {
  curRule, keyword, showSearchResult, rules, onSearchBoxClick, onRuleSelect,
  draft, dirty, saving, isNew, curRecordId,
  recordKeyword, recordSort, sortOptions, onSortChange, warningTitle,
  recordRows, recordTotal, recordLoading, recordHasMore, loadRecords,
  onRecordSelected, onRecordSave, showConflict, onConflictReload, onConflictOverwrite,
  clearEditorState, showRecordDelete, onRecordDelete, onRecordDeleteConfirm,
  mockStateTip, showRuleEdit, showRuleDelete, onRuleEdit, onRuleEditClose,
  onRuleDelete, onRuleDeleteConfirm, onMockSwitchChanged, addRecord,
  showHeadMenu, headMenuActions, onHeadMenuSelect,
  exportRunning, backupRunning, showExport, exportTarget, showImport,
  openExport, onImportGoto, onImported,
} = useRuleMgr({
  focusField: (issue) => recordEditorRef.value?.focusField(issue),
  locateRecord,
})

// 记录首行出现是用户真正看到内容的时刻：只记第一次非空，之后筛选/翻页不再打点
let recordsMarked = false
watch(recordRows, (rows) => {
  if (recordsMarked || rows.length === 0) return
  recordsMarked = true
  perfMark('mockmgr:records', 'mockmgr:detail')
}, { flush: 'post' })

// 顶部搜索框与左侧记录列表同宽：列表宽度受窗口宽度影响，测量后回写给搜索列，再让出搜索列那条注释里算的
// 那点 inset，两颗「+」才对得齐。
// 必须用 min() 封顶：主体在 @container mgr (max-width: 60em) 以下改成上下堆叠，列表变成满宽，
// 测量值照抄过来会把规则信息列压成 0，右侧操作按钮整组溢出被 .mgr-content 裁掉。
// 封顶就用 --app-record-pane-width 这把现成的尺子，堆叠时搜索列维持并排档的宽度，不再另立第二个上限。
// 上限取的是「列表卡片宽」而不是原先随手减的 sp-xl：那两条在 md 13 起就互相错开 0.4~1.2px，
// 谁生效取决于字号，收 inset 时这点差会原样留在其中一条上（量得末两档各差 0.41 / 1.21px），
// 同一把尺子重写后四个字号都归零。
const searchColStyle = computed(() => recordListWidth.value > 0
  ? {
    width: `min(calc(${recordListWidth.value}px - var(--rule-search-plus-inset)), calc(var(--app-record-pane-width) - var(--app-card-gutter) * 2 - var(--rule-search-plus-inset)))`
  }
  : null)

function updateSearchWidth() {
  searchWidth.value = searchBox.value?.offsetWidth ?? 0
}

onMounted(() => {
  // 组件挂载即打点：与 Proxy 的 mockmgr:open 配对，量出 chunk 下载 + 首帧渲染的耗时
  perfMark('mockmgr:mount', 'mockmgr:open')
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

</script>

<style scoped>
/* 分栏阈值要跟着字号走，所以这里做成查询容器而不是用视口 @media：容器查询里的 em 按容器的 font-size
   解析（#app 继承下来的 --van-font-size-md，中间没有任何一层改过字号），与右侧编辑区那些 min-width
   全部用 md 倍数的行是同一把尺子。@container 管不到容器自己，本条查询的三条规则都在后代上。
   副作用 checked 过：inline-size containment 带出的 layout containment 会让本元素成为 fixed 后代的包含块，
   而子树里的浮层都绕开了——MiniSelect 的下拉 teleport="body"、确认弹窗挂 body、van-popover 是 absolute
   且本元素早已是 position:relative。 */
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
  /* 两颗「+」要落在同一条竖线上。记录标题行那枚的字形离面板右缘「标题行 padding(1.5md) + 热区(sp-tight)」，
     输入框里这枚离列右缘「输入框 padding(sp-lg) + 热区(sp-tight)」，而列左缘又比面板左缘先让出 1 个沟道；
     两头相等解出的差就是下面这条 inset（离线量得 md11 收 4.91px、md14 收 7.61px，随字号缩放，所以不是常数）。
     热区那半对两边都是 sp-tight，自己抵掉了，留在算式里的只有 padding 与沟道。 */
  --rule-search-plus-inset: calc(var(--van-font-size-md) * 1.5 - var(--app-sp-lg) - var(--app-card-gutter));
  flex: none;
  /* 宽度由记录列表实测值内联覆盖，这里只作首帧兜底：列表卡片宽（面板宽减左右外边距）再让出上面那点 inset */
  width: calc(var(--app-record-pane-width) - var(--app-card-gutter) * 2 - var(--rule-search-plus-inset));
  /* 与右侧两行高度的规则信息居中对齐 */
  display: flex;
  align-items: center;
}

/* Vant 把 .van-cell 的行高钉成 24px，落进这只定高控件会把行末裸图标的 hover 方格撑到 35px、
   溢出下划线；方格本来只该是字形加上下各 sp-tight，所以行高交还给图标自己。 */
.rule-search-field :deep(.van-field__right-icon) {
  line-height: 1;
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

.record-panel {
  display: flex;
  flex-direction: column;
  width: var(--app-record-pane-width);
  /* 列表自带 5px 外边距，撑满主体高度后底边才能与右侧编辑器对齐 */
  height: 100%;
  min-height: 0;
}

.record-panel-head {
  flex: none;
  gap: var(--app-sp-lg);
  /* 左侧与筛选行搜索图标对齐：筛选 10px + 输入框 8px；右侧与单元格内边距对齐 */
  padding: calc(var(--van-font-size-md) * 0.3) calc(var(--van-font-size-md) * 1.5) calc(var(--van-font-size-md) * 0.3) calc(var(--van-font-size-md) * 1.4);
}

.record-panel-title {
  font-size: var(--van-font-size-md);
  font-weight: 500;
  color: var(--van-text-color);
}

.record-filter {
  gap: var(--app-sp-md);
  padding: 0 var(--app-sp-xl) var(--app-sp-sm);
  /* 搜索框与筛选下拉共享同一行高，字号切换时始终对齐。
     行高直接取全局控件高度：搜索框的外观已经并进 global.css 的 .control-field，
     再在这里留一档 md*2.3 就会和下拉差出 1.3px。 */
  --record-row-h: var(--app-control-height);
}

/* 下划线、定高、左右内边距全在 .control-field，这里只剩这一行自己的排版。 */
.record-field {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

/* 两只搜索框的左图标同源：间距照本行自己的紧凑档，Vant 默认那条钉死 4px。 */
.record-field :deep(.van-field__left-icon),
.rule-search-field :deep(.van-field__left-icon) {
  margin-right: var(--app-sp-tight);
  color: var(--van-text-color-3);
}

.record-sort {
  flex: none;
  width: auto;
  min-width: calc(var(--van-font-size-md) * 6);
  height: var(--record-row-h);
  box-sizing: border-box;
  --mini-select-bar-height: var(--record-row-h);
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

  .record-panel {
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
