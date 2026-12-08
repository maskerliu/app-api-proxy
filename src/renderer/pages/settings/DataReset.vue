<template>
  <van-cell-group inset :title="$t('settings.data.title')">
    <van-field class="settings-nav-field data-reset-field" :label="$t('settings.data.clear')" is-link readonly
      @click="openConfirm">
      <template #left-icon>
        <van-icon class="iconfont icon-delete setting-cell-icon" />
      </template>
    </van-field>
    <div class="data-reset-hint">{{ $t('settings.data.clearDesc') }}</div>
  </van-cell-group>

  <van-dialog v-model:show="confirmVisible" class="dialog--danger" :title="$t('settings.data.confirmTitle')"
    :show-cancel-button="!clearing" :confirm-button-text="clearing ? $t('settings.data.clearing') : $t('settings.data.confirmButton')"
    :cancel-button-text="$t('common.cancel')" :confirm-button-disabled="clearing"
    :close-on-click-overlay="!clearing" :before-close="beforeClose">
    <div class="data-reset-body">
      <p>{{ $t('settings.data.confirmIntro') }}</p>
      <ul>
        <li>{{ $t('settings.data.confirmMock') }}</li>
        <li>{{ $t('settings.data.confirmConfig') }}</li>
        <li>{{ $t('settings.data.confirmLocal') }}</li>
      </ul>
      <p class="data-reset-keep">{{ $t('settings.data.confirmKeep') }}</p>
    </div>
  </van-dialog>
</template>

<script lang="ts" setup>
import { showNotify } from 'vant'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const confirmVisible = ref<boolean>(false)
const clearing = ref<boolean>(false)

function openConfirm() {
  if (clearing.value) return
  confirmVisible.value = true
}

async function beforeClose(action: string): Promise<boolean> {
  if (action !== 'confirm') return !clearing.value
  if (clearing.value) return false

  clearing.value = true
  try {
    const result = await window.mainApi?.clearAppData()
    if (result?.status === 'ok') {
      // 保持弹窗与「正在清除并重启…」直到主进程退出，避免关窗动画之后留下没有反馈的空窗。
      return false
    }
    clearing.value = false
    showNotify({
      type: 'warning',
      message: t('settings.data.failed', { reason: result?.detail ?? t('settings.data.unknownReason') }),
    })
    return false
  } catch (err) {
    clearing.value = false
    showNotify({
      type: 'warning',
      message: t('settings.data.failed', { reason: err instanceof Error ? err.message : t('settings.data.unknownReason') }),
    })
    return false
  }
}
</script>

<style scoped>
.data-reset-field :deep(.van-field__label) {
  color: var(--van-danger-color);
}

.data-reset-hint {
  padding: var(--van-padding-sm) var(--van-padding-md) var(--van-padding-md);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  line-height: 1.5;
}

.data-reset-body {
  padding: 0 var(--van-padding-md) var(--van-padding-md);
  color: var(--van-text-color);
  font-size: var(--van-font-size-md);
  line-height: 1.6;
  text-align: left;
}

.data-reset-body ul {
  margin: var(--van-padding-xs) 0;
  padding-left: 1.4em;
}

.data-reset-keep {
  color: var(--van-text-color-2);
}
</style>
