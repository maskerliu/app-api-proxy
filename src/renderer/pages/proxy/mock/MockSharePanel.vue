<template>
  <div class="share-panel" :class="[`share-panel--${mode}`, { 'is-fill': fill }]">
    <div class="share-shell">
      <OverlayScrollbarsComponent class="share-scroll" :options="scrollOptions" defer>
        <ShareDestinationForm
          v-model:config-kind="configKind"
          v-model:base-draft="baseDraft"
          v-model:user-draft="userDraft"
          v-model:secret-draft="secretDraft"
          v-model:s3-preset="s3Preset"
          v-model:s3-endpoint-draft="s3EndpointDraft"
          v-model:s3-region-draft="s3RegionDraft"
          v-model:s3-bucket-draft="s3BucketDraft"
          v-model:s3-prefix-draft="s3PrefixDraft"
          v-model:s3-path-style-draft="s3PathStyleDraft"
          v-model:access-key-draft="accessKeyDraft"
          v-model:s3-secret-draft="s3SecretDraft"
          :dir-draft="dirDraft"
          :user-placeholder="userPlaceholder"
          :cred-note="credNote"
          :access-key-placeholder="accessKeyPlaceholder"
          :stored-credential="storedCredential"
          :config-ready="configReady"
          :busy="busy"
          @config-kind-change="onConfigKindChange"
          @s3-preset-change="onS3PresetChange"
          @pick-dir="onPickDir"
          @clear-dir="onClearDir"
          @clear-credential="onClearStoredCredential"
          @save-config="onSaveConfig"
        />

        <ShareProgressPanel v-if="mode === 'backup'" :running="running" :has-backup="backup != null"
          :progress-text="progressText" :has-manifest="hasManifest" :last-backup-text="lastBackupText" />

        <ShareSceneList v-else :has-manifest="hasManifest" :overview="overview"
          v-model:scene-query="sceneQuery" v-model:checked-keys="checkedKeys"
          :filtered-scenes="filteredScenes" :all-selected="allSelected"
          :overview-summary="overviewSummary"
          :restore-empty-text="restoreEmptyText" :busy="busy"
          @toggle-select-all="onToggleSelectAll" @reload-overview="onReloadOverview" />
      </OverlayScrollbarsComponent>

      <van-row class="share-actions actions-bar" align="center" justify="space-between" :wrap="false">
        <!-- 连通结果并进说明行最左：这句说的是这个位置刚刚答了，不单独占一行 -->
        <span v-if="linked" class="share-linked">
          <van-icon class="iconfont icon-check" />
          <span>{{ $t('settings.share.checkOk') }}</span>
        </span>
        <span class="hint share-foot-note" v-tip="footNote">{{ footNote }}</span>
        <van-row class="share-foot-buttons actions-bar" align="center" justify="end">
          <template v-if="mode === 'backup'">
            <van-button v-if="running" size="small" plain type="warning" @click="onCancel">
              {{ $t('settings.share.cancelAction') }}
            </van-button>
            <van-button v-else size="small" plain type="primary" :disabled="busy || !canUseRemote || !locationReady" @click="onStartBackup">
              {{ $t('settings.share.backupAction') }}
            </van-button>
          </template>
          <template v-else>
            <van-button size="small" plain type="primary"
              :disabled="busy || !canUseRemote || !locationReady || selectedKeys.length === 0" @click="onRestore">
              {{ $t('settings.share.restoreAction', { count: selectedKeys.length }) }}
            </van-button>
          </template>
          <van-button size="small" plain @click="emit('close')">{{ $t('settings.share.closeAction') }}</van-button>
        </van-row>
      </van-row>
    </div>
  </div>

  <!-- 这一枚住在导出弹窗的内容里（不 teleport），它的遮罩盖在导出弹窗之上：不给 close-on-click-overlay，
       点淡出区哪一层都不收，用户只能回去按「关闭」。给了就是按层收——第一次点掉这一层，
       导出弹窗的遮罩才重新露出来，第二次点才轮到它。语义与「关闭」那枚一致（只改 confirming）。 -->
  <van-dialog v-model:show="confirming" width="var(--app-popup-w-sm)" :show-confirm-button="false"
    close-on-click-overlay :title="$t('settings.share.confirmTitle')">
    <div class="share-confirm">
      <div class="share-confirm-location">
        <span>{{ locationTitle }}</span>
        <span v-if="locationSummary !== ''" class="hint truncate" :title="locationSummary">{{ locationSummary }}</span>
      </div>
      <div>{{ estimateText }}</div>
      <div v-if="budgetText !== ''" class="hint">{{ budgetText }}</div>
      <div v-if="estimate != null && estimate.skipped === estimate.scenes" class="hint">
        {{ $t('settings.share.confirmNoChanges') }}
      </div>
    </div>
    <template #footer>
      <div class="share-confirm-actions">
        <van-button size="small" plain @click="confirming = false">{{ $t('settings.share.closeAction') }}</van-button>
        <van-button size="small" plain type="primary" :disabled="busy" @click="onConfirmBackup">
          {{ $t('settings.share.confirmBackup') }}
        </van-button>
      </div>
    </template>
  </van-dialog>
</template>

<script setup lang="ts">
import type { MainCallResult } from '@shared/ipc.api'
import type { MockPackImportOptions, MockPackImportResult, MockPackPreviewResult } from '@shared/mock.pack'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { scrollOptions } from '../../../common/scroll'
import type { MockImportSource } from './importSource'
import ShareDestinationForm from './ShareDestinationForm.vue'
import ShareProgressPanel from './ShareProgressPanel.vue'
import ShareSceneList from './ShareSceneList.vue'
import { useShareDestinations } from './useShareDestinations'
import { useShareFeedback } from './useShareFeedback'
import { useShareScenes } from './useShareScenes'
import { useShareTask } from './useShareTask'

type ShareMode = 'backup' | 'restore'

const props = withDefaults(defineProps<{
  /** 所在弹窗是否打开：关掉要收回读数与草稿，下次打开从最新配置重新铺 */
  show?: boolean
  /** 备份面板还是恢复面板；备份与恢复共用位置配置与场景表 */
  mode?: ShareMode
  /** 嵌在宿主里时收回自己那条沟道（由宿主 .dialog-body 给），高度仍由外壳自己那档恒定 */
  fill?: boolean
}>(), { show: true, mode: 'backup', fill: false })

const emit = defineEmits<{ close: []; source: [MockImportSource] }>()

// 备份任务住在这一份组件里，`running` 向外镜像：场景页标题行那枚浮标读它，关掉弹窗也还能找回进度
const running = defineModel<boolean>('running', { default: false })

const { t } = useI18n()

// 确认弹窗的显隐与模板强耦合，留在组件里；估算在任务 composable 里完成，拿到结果才开弹窗。
const confirming = ref(false)

const feedback = useShareFeedback()
const { busy, linked, problemText } = feedback

const {
  configKind, onConfigKindChange, dirDraft, onPickDir, onClearDir,
  baseDraft, userDraft, userPlaceholder, secretDraft, credNote,
  s3Preset, onS3PresetChange, s3EndpointDraft, s3RegionDraft, s3BucketDraft,
  s3PrefixDraft, s3PathStyleDraft, accessKeyDraft, accessKeyPlaceholder, s3SecretDraft,
  storedCredential, onClearStoredCredential, configReady, onSaveConfig,
  hasManifest, canUseRemote, locationReady, locationTitle, locationSummary,
  restoreEmptyText, lastBackupSource,
} = useShareDestinations({
  ...feedback,
  show: () => props.show,
  reset: () => reset(),
  reloadScenes: () => scenes.onReloadOverview(),
})

const task = useShareTask({
  running,
  canUseRemote,
  locationReady,
  call: feedback.call,
  setStatus: feedback.setStatus,
  onBackupFinished: () => scenes.resetRemote(),
})
const {
  backup, estimate, progressText, estimateText, budgetText, estimateBackup, runBackup, onCancel,
} = task

const scenes = useShareScenes({
  ...feedback,
  show: () => props.show,
  mode: () => props.mode,
  running,
  lastBackupSource,
  clearBackup: () => { backup.value = null },
})
const {
  overview, sceneQuery, checkedKeys, filteredScenes, allSelected, overviewSummary,
  lastBackupText, selectedKeys, onToggleSelectAll, onReloadOverview,
} = scenes

const footNote = computed(() => props.mode === 'restore'
  ? t('settings.share.restoreNote')
  : t('settings.share.backupFootNote'))

/** 开始备份的第一段：先估算。估算失败直接收场，不出现确认弹窗，也不启动备份。 */
async function onStartBackup() {
  const value = await estimateBackup()
  if (value == null) return
  confirming.value = true
}

async function onConfirmBackup() {
  confirming.value = false
  await runBackup()
}

function reset() {
  task.reset()
  scenes.reset()
  confirming.value = false
}

function unwrap<T>(run: Promise<MainCallResult<T> | undefined>): Promise<T> {
  return run.then((result) => {
    if (result == null) throw new Error(t('settings.share.failed'))
    if (result.status === 'ok' && result.data != null) return result.data
    const error: any = new Error(problemText(result))
    error.errorCode = result.code
    error.detail = result.detail
    throw error
  })
}

/** 恢复所选：把远端场景包成一个导入源交给宿主，由宿主在同一弹窗里走预览与写库 */
function onRestore() {
  const keys = selectedKeys.value
  if (keys.length === 0) return
  emit('source', {
    label: t('settings.share.remoteScenes', { count: keys.length }),
    preview: (options: MockPackImportOptions): Promise<MockPackPreviewResult> =>
      unwrap(window.mainApi?.mockSharePreview(keys, options)),
    import: (options: MockPackImportOptions): Promise<MockPackImportResult> =>
      unwrap(window.mainApi?.mockShareImport(keys, options)),
  })
}
</script>

<style scoped>
/* 恒定高度：通道三档（本机/WebDAV/S3）切换与场景表长短都不再跳弹窗高度，超出由 .share-scroll
   内部滚动（Vant 弹窗自己内容区不滚，不设上限会把弹窗顶出屏幕）。
   导出弹窗的本机文件表单读同一档（见 MockExportDialog），切目标同样不跳。 */
.share-shell {
  --van-cell-horizontal-padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: min(calc(var(--van-font-size-md) * 34), 64vh);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

.share-panel.is-fill {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

/* 宿主（.dialog-body）已经给过同一条 --app-dialog-gutter，这里再留一份就是 48px 双沟道；
   高度不跟着宿主收——恒定高度的口径住在 .share-shell 自己身上 */
/* 嵌进宿主定高弹窗（导入弹窗的备份位置档）时，壳不再自带高度，改为吃满宿主给的那一格 */
.share-panel.is-fill .share-shell {
  flex: 1;
  height: auto;
  min-height: 0;
  padding: 0;
}

.share-foot-note,
.share-readout-note {
  color: var(--van-text-color-2);
}

.share-scroll {
  flex: 1;
  min-height: 0;
  /* 滚动条与右对齐的值/开关之间留一档：不给的话值列紧贴滚动条槽 */
  padding-right: var(--app-sp-lg);
}

.share-actions {
  flex: none;
  margin-top: auto;
  padding-top: var(--app-sp-sm);
  /* 底部按钮与滚动区里的右对齐内容落在同一条竖线（滚动区那档见 .share-scroll） */
  padding-right: var(--app-sp-lg);
}

/* 连通结果并进底部说明行最左，不单独占一行；不塞进 notify */
.share-linked {
  align-items: center;
  color: var(--van-success-color);
  display: flex;
  flex: none;
  font-size: var(--van-font-size-sm);
  gap: var(--app-sp-tight);
}

.share-foot-note {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-foot-buttons {
  min-width: 0;
}

.share-foot-buttons .van-button {
  flex: none;
  white-space: nowrap;
}

/* 标题走 van-dialog 自带的 header（全站统一左对齐、加粗、同一条沟道），
   正文与保存冲突弹窗同口径：次级文本色 + 正文档字号，不再继承弹窗根的 lg 字号和主文本色 */
.share-confirm {
  display: grid;
  gap: var(--app-sp-sm);
  padding: var(--van-padding-xs) var(--app-dialog-gutter);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-md);
  line-height: var(--van-line-height-md);
}

/* 位置标题与地址同一行：标题定宽不折，地址吃满剩余宽度后截断（完整值在 title 里） */
.share-confirm-location {
  align-items: baseline;
  display: flex;
  gap: var(--app-sp-sm);
  min-width: 0;
}

.share-confirm-location>span:first-child {
  flex: none;
  white-space: nowrap;
}

.share-confirm-location>.truncate {
  flex: 1;
  min-width: 0;
}

/* #footer 插槽会整个替换 Vant 的 .van-dialog__footer，读不到全局那条内边距，这里按同一口径补齐：
   上 8、左右沟道、下 16，按钮才和全站弹窗落在同一位置 */
.share-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--app-sp-sm);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}
</style>
