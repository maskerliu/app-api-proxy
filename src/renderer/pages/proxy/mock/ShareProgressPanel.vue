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

/* 读数行与上面几行同一条标签竖线，但标题靠左：标签至少占字段标签列宽，值不从行首起排。
   宽度改为按内容伸缩并禁止折行：英文标签（Last backup）比字段列宽时整行不再折成两行，
   多出的宽度由右侧值列让出（值列本来就是可收缩的 truncate） */
.share-readout :deep(.van-cell__title) {
  flex: none;
  width: auto;
  min-width: var(--van-field-label-width);
  margin-right: var(--van-padding-sm);
  text-align: left;
  white-space: nowrap;
}

.share-readout :deep(.van-cell__value) {
  text-align: left;
  min-width: 0;
}
</style>
