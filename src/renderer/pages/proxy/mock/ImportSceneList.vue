<template>
  <!-- 远端场景清单住在共用的 MockSharePanel 里（位置配置与场景表是同一块面板），
       这一层只负责把它接进导入弹窗，并把「选中场景」与「关闭」原样交回宿主 -->
  <MockSharePanel :show="show" :fill="true" mode="restore"
    @source="emit('source', $event)" @close="emit('close')" />
</template>

<script lang="ts" setup>
import type { MockImportSource } from './import-source'
import MockSharePanel from './MockSharePanel.vue'

defineProps<{
  /** 导入弹窗的显隐：面板据此收回读数与草稿 */
  show: boolean
}>()

const emit = defineEmits<{
  source: [MockImportSource]
  close: []
}>()
</script>
