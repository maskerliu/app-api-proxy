<template>
  <div v-if="rows.length === 0" class="msg-empty hint">
    {{ emptyText }}
  </div>
  <!-- 只渲染可视窗口内的行，上下用等高占位撑住总高度：滚动条长度与贴底判定都和全量渲染时一致 -->
  <div v-else ref="wrapperEl" class="msg-window"
    :style="{ paddingTop: `${padTop}px`, paddingBottom: `${padBottom}px` }">
    <div v-for="row in visibleRows" :key="row.seq" class="list-row msg-row mono"
      :class="{ 'is-selected': row.seq === selectedSeq }" @click="$emit('select', row.seq)">
      <span class="msg-time num" v-tip="row.atTip">{{ row.timeText }}</span>
      <span class="msg-dir"><i class="iconfont dir-icon" :class="row.dirClass"></i></span>
      <span class="msg-opcode num">{{ row.opcode }}</span>
      <span class="msg-preview truncate" v-tip="row.preview">{{ row.preview }}</span>
      <van-tag v-if="row.truncated" plain type="warning" class="msg-tag">
        {{ $t('proxy.socket.truncated') }}
      </van-tag>
      <span class="msg-size num">{{ row.sizeText }}</span>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// 行文案由父组件按筛选结果一次算好：每秒计时与工具栏交互引起的父级重渲染不会再波及这上千行，
// 行数为 0 时的空态文案也只随筛选条件变化
interface SocketFrameRow {
  seq: number
  atTip: string
  timeText: string
  dirClass: string
  opcode: number
  preview: string
  truncated: boolean
  sizeText: string
}

const props = defineProps<{
  rows: SocketFrameRow[]
  selectedSeq: number | null
  emptyText: string
  /** 视口滚动位置与高度：由父组件从 OverlayScrollbars 实例回传 */
  scrollTop: number
  viewportHeight: number
}>()

defineEmits<{ select: [seq: number] }>()

// 上下各多渲染几行，滚动时不会露白
const OVERSCAN = 8

const wrapperEl = ref<HTMLElement | null>(null)

/** 首帧还没有可测量的行：先按全局字号推算行高，挂载后立刻用实测值校正 */
function estimateRowHeight(): number {
  if (typeof window === 'undefined') return 30
  const raw = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--van-font-size-sm'))
  return Number.isFinite(raw) && raw > 0 ? raw * 2.2 : 30
}

const rowHeight = ref(estimateRowHeight())
let resizeObserver: ResizeObserver | null = null

/** 行高取首行实测值：字号设置变化时行高会跟着变，写死像素会让窗口偏移算错 */
function measureRowHeight() {
  const height = wrapperEl.value?.querySelector('.msg-row')?.getBoundingClientRect().height ?? 0
  if (height > 0 && Math.abs(height - rowHeight.value) > 0.5) rowHeight.value = height
}

function observeWrapper() {
  resizeObserver?.disconnect()
  if (resizeObserver != null && wrapperEl.value != null) resizeObserver.observe(wrapperEl.value)
}

onMounted(() => {
  measureRowHeight()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => measureRowHeight())
    observeWrapper()
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})

watch(wrapperEl, () => {
  observeWrapper()
  void nextTick(measureRowHeight)
})

watch(() => props.rows, () => { void nextTick(measureRowHeight) })

// 视口高度还没从滚动容器回传时按窗口高度估算，保证首屏也只渲染一个窗口而不是全部帧
const viewportSize = computed(() => props.viewportHeight > 0
  ? props.viewportHeight
  : (typeof window === 'undefined' ? 800 : window.innerHeight))

const visibleCount = computed(() =>
  Math.ceil(viewportSize.value / rowHeight.value) + OVERSCAN * 2)

const start = computed(() => {
  const first = Math.floor(props.scrollTop / rowHeight.value) - OVERSCAN
  const maxStart = Math.max(0, props.rows.length - visibleCount.value)
  return Math.min(maxStart, Math.max(0, first))
})

const visibleRows = computed(() =>
  props.rows.slice(start.value, start.value + visibleCount.value))

const padTop = computed(() => start.value * rowHeight.value)
const padBottom = computed(() =>
  Math.max(0, (props.rows.length - start.value - visibleRows.value.length) * rowHeight.value))
</script>

<style scoped>
.msg-row {
  display: flex;
  align-items: center;
  gap: var(--app-sp-tight);
  height: calc(var(--van-font-size-sm) * 2.2);
  padding: 0 var(--app-sp-md);
  font-size: var(--van-font-size-sm);
  color: var(--van-text-color-2);
}

/* 选中态与 hover 读 global.css 的 .list-row：原先这里是实心主色 + 整行反白，
   要逐个点子元素的颜色才能压住，方向图标也跟着失色；换成淡底后这些覆盖一条都不需要。 */

/* 时间/类型/字节三列是次要信息，宽度按字号比例给足等宽字符数，既列对齐又跟随字号缩放 */
.msg-time,
.msg-opcode,
.msg-size {
  flex: none;
  color: var(--van-text-color-2);
}

.msg-time {
  width: calc(var(--van-font-size-sm) * 4.6);
  text-align: right;
}

.msg-opcode {
  /* 最长 opcode 是 "binary"（6 字 × 0.55em = 3.3em），3.7em 留到 6.7 字，不让末字压出列宽 */
  width: calc(var(--van-font-size-sm) * 3.7);
}

.msg-size {
  width: calc(var(--van-font-size-sm) * 5);
  text-align: right;
}

.msg-dir {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  /* 图标 1em（.dir-icon 走 font-size:inherit，不再是 iconfont 写死的 16px），1.2em 刚好包住 */
  width: calc(var(--van-font-size-sm) * 1.2);
}

.msg-preview {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--van-text-color);
}

.msg-tag {
  flex: none;
}

.msg-empty {
  padding: 24px 12px;
  text-align: center;
}
</style>
