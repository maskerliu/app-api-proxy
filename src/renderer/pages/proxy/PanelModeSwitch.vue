<template>
  <div class="panel-mode-switch" role="tablist">
    <span class="panel-mode-item" :class="{ 'is-active': mode === 'live' }" role="tab"
      :aria-selected="mode === 'live'" @click="$emit('change', 'live')">
      {{ $t('history.modeLive') }}
    </span>
    <span class="panel-mode-item" :class="{ 'is-active': mode === 'history' }" role="tab"
      :aria-selected="mode === 'history'" @click="$emit('change', 'history')">
      {{ $t('history.modeHistory') }}
    </span>
  </div>
</template>

<script lang="ts" setup>
defineProps<{ mode: 'live' | 'history' }>()
defineEmits<{ (e: 'change', mode: 'live' | 'history'): void }>()
</script>

<style scoped>
/* 紧凑分段控件：与各模式的首行状态信息同行，不再单独占一行 */
.panel-mode-switch {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--app-panel-tint);
}

.panel-mode-item {
  height: calc(var(--app-control-height) * 0.62);
  padding: 0 var(--app-sp-lg);
  border-radius: 999px;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  line-height: calc(var(--app-control-height) * 0.62);
  cursor: pointer;
  user-select: none;
  transition: background-color 0.2s, color 0.2s;
}

.panel-mode-item.is-active {
  background: var(--van-background-2);
  color: var(--van-primary-color);
  font-weight: 500;
}
</style>
