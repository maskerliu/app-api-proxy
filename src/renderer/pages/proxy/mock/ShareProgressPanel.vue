<template>
  <van-cell v-if="running || hasBackup" class="share-readout" :title="$t('settings.share.backupLabel')">
    <template #value>
      <span :class="{ num: !running }">{{ progressText }}</span>
    </template>
  </van-cell>
  <van-cell v-if="hasManifest" class="share-readout" :title="$t('settings.share.lastBackupLabel')">
    <template #value>
      <span class="truncate" v-tip="lastBackupText">{{ lastBackupText }}</span>
    </template>
  </van-cell>
</template>

<script setup lang="ts">
defineProps<{
  running: boolean
  hasBackup: boolean
  progressText: string
  hasManifest: boolean
  lastBackupText: string
}>()
</script>

<style scoped>
.share-readout {
  --van-cell-text-color: var(--van-text-color-2);
  --van-cell-value-color: var(--van-text-color);
}

/* 读数行与上面几行同一条标签竖线，但标题靠左：标签宽度仍留给值列，值不从行首起排。 */
.share-readout :deep(.van-cell__title) {
  flex: none;
  width: var(--van-field-label-width);
  margin-right: var(--van-padding-sm);
  text-align: left;
}

.share-readout :deep(.van-cell__value) {
  text-align: left;
  min-width: 0;
}
</style>
