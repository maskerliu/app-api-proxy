<template>
  <!-- 规则管理器首开占位：异步 chunk 到位前先撑出与 .mgr-content 同宽的抽屉外框，抽屉滑出时不再是一段空白。
       只画顶部搜索条与左侧记录卡片两段轮廓，chunk 到位后整块被真页面替换。 -->
  <div class="mgr-skeleton">
    <div class="skel-top border-bg" :style="{ paddingTop: isWeb ? '0' : 'calc(2px + var(--app-sp-md))' }">
      <div class="skel-block skel-search"></div>
      <div class="skel-head">
        <div class="skel-block skel-line skel-line--title"></div>
        <div class="skel-block skel-line skel-line--desc"></div>
      </div>
    </div>
    <div class="skel-body">
      <div class="skel-list">
        <div v-for="row in ROWS" :key="row" class="skel-block skel-row"></div>
      </div>
      <div class="skel-editor"></div>
    </div>
  </div>
</template>

<script lang="ts" setup>
// 抽屉滑出时先可见的行数；固定值即可，不跟随真实数据
const ROWS = 8
const isWeb = window.isWeb
</script>

<style scoped>
/* 尺寸与 MockRuleMgr 的 .mgr-content 同一套取值：抽屉宽度、整屏高度、不溢出 */
.mgr-skeleton {
  display: flex;
  flex-direction: column;
  width: var(--app-drawer-width);
  min-width: min(375px, 100vw);
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}

/* 顶部与 .top-bar 一致：两侧留下卡片沟道，桌面端顶部让开 32px 拖拽带 */
.skel-top {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--app-sp-md);
  width: calc(100% - var(--app-card-gutter) * 2);
  padding-bottom: var(--app-sp-sm);
}

.skel-search {
  flex: none;
  width: calc(var(--app-record-pane-width) - var(--app-card-gutter) * 2);
  height: var(--app-control-height);
}

.skel-head {
  display: flex;
  flex: 1 1 0;
  min-width: 0;
  flex-direction: column;
  gap: var(--app-sp-tight);
}

.skel-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  flex-wrap: nowrap;
}

.skel-list {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: var(--app-sp-md);
  width: var(--app-record-pane-width);
  padding: var(--app-card-gutter);
  box-sizing: border-box;
}

.skel-row {
  flex: none;
  height: var(--app-control-height);
}

/* 占位块统一取主题感知的浅底（暗色下不会变成一块浅灰），与卡片圆角同档 */
.skel-block {
  background: var(--app-panel-tint);
  border-radius: var(--app-radius-sm);
}

.skel-line {
  height: calc(var(--van-font-size-md) * 0.6);
}

.skel-line--title {
  width: 40%;
}

.skel-line--desc {
  width: 65%;
}

/* 右侧编辑器区在真页面里是空状态，这里同样留白，避免骨架与真页面错位 */
.skel-editor {
  flex: 1 1 0;
  min-width: 0;
}
</style>
