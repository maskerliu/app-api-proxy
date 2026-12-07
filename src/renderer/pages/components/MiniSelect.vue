<template>
  <div ref="rootRef" class="mini-select"
    :class="[`mini-select--font-${fontSize}`, { 'is-disabled': disabled, 'mini-select--up': opensUp, 'mini-select--tagged': hasTag }]"
    @pointerdown="prepareDirection">
    <van-dropdown-menu :overlay="false" :duration="0.15" :direction="opensUp ? 'up' : 'down'">
      <van-dropdown-item ref="itemRef" :model-value="modelValue" :options="[]" :disabled="disabled"
        :title="selectedText == null ? placeholder : undefined" class="mini-select-popup"
        :class="[`mini-select-popup--font-${fontSize}`, { 'mini-select-popup--tagged': hasTag }]" teleport="body"
        :data-mini-select="popupId" @change="onChange" @open="onOpen" @opened="onOpened" @close="onClosing">
        <!-- 选项行统一由本组件排版：正文段交给省略号收缩，末尾标签固定不参与截断，勾选改用图标字体 -->
        <template #title>
          <span class="mini-select-text truncate">{{ selectedText ?? placeholder }}</span>
          <span v-if="selectedTag" class="mini-select-tag">{{ selectedTag }}</span>
        </template>
        <van-cell v-for="it in options" :key="it.value"
          class="van-dropdown-item__option van-haptics-feedback"
          :class="{ 'van-dropdown-item__option--active': it.value === modelValue }" role="menuitem" clickable
          :tabindex="it.value === modelValue ? 0 : -1" @click="pick(it.value)">
          <template #title>
            <span class="mini-select-text truncate">{{ it.label }}</span>
            <span v-if="it.tag" class="mini-select-tag">{{ it.tag }}</span>
          </template>
          <template #value>
            <van-icon v-if="it.value === modelValue" class="iconfont icon-check van-dropdown-item__icon" />
          </template>
        </van-cell>
      </van-dropdown-item>
    </van-dropdown-menu>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue'

const props = withDefaults(defineProps<{
  modelValue?: string
  // tag 是钉在文案末尾、不参与截断的一段（如「(本机)」），没有它时整条文案一起收缩
  options?: Array<{ label: string; value: string; tag?: string }>
  placeholder?: string
  disabled?: boolean
  // 弹层选项的间距档位；选中值字号始终跟随所在行
  fontSize?: 'sm' | 'md'
  // 弹层横向贴触发条哪一侧：行末的选择器用 end，才不会往右伸出窗口
  align?: 'start' | 'end'
}>(), {
  modelValue: '',
  options: () => [],
  placeholder: '',
  disabled: false,
  fontSize: 'sm',
  align: 'start',
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
  // 每次展开都通知使用方，供「打开时刷新选项」这类需求挂接
  (e: 'open'): void
}>()

const rootRef = ref<HTMLElement>()
const popupId = useId()
// 弹层朝上弹时要把 Vant 的 direction 切到 up：Vant 的滑入动画与裁剪边都跟着 direction 走
const opensUp = ref(false)
const measuredHeight = ref(0)
const columns = computed(() => (props.options ?? []).map(it => ({ text: it.label, value: it.value })))
// 带 tag 时改由本组件渲染选项行：Vant 的 Cell title prop 只接受 string|number，
// 把 VNode 塞进 option.text 虽然能渲染，但每次都会打一条 Invalid prop 警告
const hasTag = computed(() => (props.options ?? []).some(it => !!it.tag))
const selectedText = computed(() => props.options.find(it => it.value === props.modelValue)?.label ?? null)
const selected = computed(() => props.options.find(it => it.value === props.modelValue))
const selectedTag = computed(() => selected.value?.tag ?? '')

// Vant 的 DropdownItem 把 toggle 暴露出来，自制选项行要点开后才收起面板
const itemRef = ref<{ toggle: (show?: boolean) => void }>()
let scrollRaf = 0

function pick(value: string) {
  itemRef.value?.toggle(false)
  if (value === props.modelValue) return
  emit('update:modelValue', value)
  emit('change', value)
}

function baseFontSize(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--van-font-size-md')) || 13
}

function barRect(): DOMRect | null {
  const bar = rootRef.value?.querySelector('.van-dropdown-menu__bar') as HTMLElement | null
  return bar == null ? null : bar.getBoundingClientRect()
}

// 方向必须在展开前定好（展开后再切 direction 会让滑入动画翻转），
// 首次打开用选项行高估算，之后沿用上次量到的内容高度
function prepareDirection() {
  const rect = barRect()
  if (rect == null) return
  // 展开中不再改方向：Vant 只在展开时缓存锚点，收起前切方向会让弹层跳位
  const popup = popupEl()
  if (popup != null && popup.offsetHeight > 0) return
  const spaceBelow = window.innerHeight - rect.bottom - 8
  const spaceAbove = rect.top - 8
  const estimated = measuredHeight.value || columns.value.length * baseFontSize() * 2.8
  opensUp.value = estimated > spaceBelow && spaceAbove > spaceBelow
}

function onOpen() {
  emit('open')
  alignPopup()
  // overlay=false 时 Vant 不再用遮罩层捕获外部点击，弹层会一直挂在屏幕上，这里自己补上
  document.addEventListener('pointerdown', onDocPointerDown, true)
  // Vant 只在挂载时解析一次滚动父级；设置页的 OverlayScrollbars 延迟初始化，
  // 解析时真实滚动容器还没生成，监听落到了 window 上，内部 viewport 滚动时弹层不跟随。
  // 这里改用 document 捕获阶段收全页的 scroll（任意滚动容器都会经过这条路径）
  document.addEventListener('scroll', onDocScroll, { capture: true, passive: true })
}

// 触发条与 teleport 到 body 的弹层都不算「外部」，其余任何位置按下都收起
function onDocPointerDown(e: PointerEvent) {
  const target = e.target as Node | null
  if (target == null) return
  if (rootRef.value?.contains(target)) return
  if (popupEl()?.contains(target)) return
  itemRef.value?.toggle(false)
}

function onDocScroll() {
  if (scrollRaf !== 0) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    reanchorPopup()
  })
}

// 滚动时只重锚位置，不重新量尺寸：宽度与内容高度不受滚动影响，
// 复用打开时算好的宽度，避免再次量 max-content 造成抖动
function reanchorPopup() {
  const popup = popupEl()
  const rect = barRect()
  // 宽度是 alignPopup 首次量好后写上的；没有它说明这轮展开还没完成，先不插手
  const width = popup == null ? NaN : parseFloat(popup.style.width)
  if (popup == null || rect == null || popup.offsetHeight === 0 || !Number.isFinite(width) || width <= 0) return
  const offset = props.align === 'end' ? rect.right - width : rect.left
  popup.style.left = `${Math.max(4, Math.min(offset, window.innerWidth - width - 4))}px`
  anchorPopup(popup)
}

function stopScrollTracking() {
  document.removeEventListener('scroll', onDocScroll, { capture: true })
  if (scrollRaf !== 0) {
    cancelAnimationFrame(scrollRaf)
    scrollRaf = 0
  }
}

function onChange(value: string) {
  emit('update:modelValue', value)
  emit('change', value)
}

function popupEl() {
  return document.querySelector(`.van-dropdown-item[data-mini-select="${popupId}"]`) as HTMLElement | null
}

// 弹层被 teleport 到 body：Vant 按 direction 负责纵向定位与滑入裁剪，
// 这里只对齐触发条的横向位置，并把高度限制在可用空间内
async function alignPopup() {
  // 打开事件先于懒渲染的列表挂载，等一帧再量尺寸
  await nextTick()
  const root = rootRef.value
  const rect = barRect()
  const popup = popupEl()
  if (root == null || rect == null || popup == null) return

  const content = popup.querySelector('.van-dropdown-item__content') as HTMLElement | null
  // 弹层被 teleport 到 body，把触发条实际字号带过去，选中值与选项字号才一致
  const title = root.querySelector('.van-dropdown-menu__title') as HTMLElement | null
  if (title != null) popup.style.setProperty('--mini-select-font-size', getComputedStyle(title).fontSize)
  if (content != null) content.style.maxHeight = ''
  const contentHeight = content?.scrollHeight ?? 0
  if (contentHeight > 0) measuredHeight.value = contentHeight

  // 选项文案可能比触发条宽，先按内容自然宽度量一次，避免换行
  let naturalWidth = 0
  if (content != null) {
    content.style.width = 'max-content'
    naturalWidth = Math.ceil(content.getBoundingClientRect().width)
    content.style.width = ''
  }

  const minWidth = baseFontSize() * 9.2
  const width = Math.min(Math.max(rect.width, naturalWidth, minWidth), window.innerWidth - 8)
  // end 档把弹层右缘贴住触发条右缘，再按视口收敛
  const offset = props.align === 'end' ? rect.right - width : rect.left
  popup.style.left = `${Math.max(4, Math.min(offset, window.innerWidth - width - 4))}px`
  popup.style.right = 'auto'
  popup.style.width = `${width}px`
  // 开合动画期间保持裁剪，滑入/滑出才不会飘到触发条外侧
  popup.style.overflow = 'hidden'
  popup.style.zIndex = `${Math.max(2000, stackingZ(root) + 1)}`
  anchorPopup(popup)

  const spaceBelow = window.innerHeight - rect.bottom - 8
  const spaceAbove = rect.top - 8
  if (content != null) {
    const fs = baseFontSize()
    const height = opensUp.value
      ? Math.min(contentHeight || spaceAbove, spaceAbove)
      : Math.min(contentHeight || fs * 24.615, Math.max(fs * 7.385, spaceBelow))
    content.style.maxHeight = `${height}px`
  }
}

// Vant 展开时按当时的 direction 缓存锚点，方向刚切换过可能拿到反向偏移，
// 这里按触发条重新锚定，避免弹层跳到视口外
function anchorPopup(popup: HTMLElement) {
  const rect = barRect()
  if (rect == null) return
  if (opensUp.value) {
    // Vant 给向上弹留的是「top:0 + bottom 偏移」的固定裁剪窗，配合它自己 absolute 的内容贴底排列。
    // 本组件把内容改成了 relative（要圆角裁剪与阴影），内容会从根节点顶部开始排，
    // 而 top:0 让根节点一直拉到视口顶，弹层就贴到窗口顶部。置回 auto 后根节点高度只由内容决定，
    // 底边才贴得住触发条上沿。
    popup.style.top = 'auto'
    popup.style.bottom = `${window.innerHeight - rect.top}px`
  } else {
    popup.style.top = `${rect.bottom}px`
    popup.style.bottom = ''
  }
}

// 动画结束后再放开裁剪，让描边和阴影完整显示
function onOpened() {
  const popup = popupEl()
  if (popup != null) popup.style.overflow = 'visible'
}

function onClosing() {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  stopScrollTracking()
  const popup = popupEl()
  if (popup != null) popup.style.overflow = 'hidden'
}

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  stopScrollTracking()
})

// teleport 后脱离原弹窗的层叠上下文，需要接着弹窗的 z-index 往上叠
function stackingZ(el: HTMLElement) {
  let z = 1
  for (let node: HTMLElement | null = el; node != null; node = node.parentElement) {
    const value = Number(getComputedStyle(node).zIndex)
    if (Number.isFinite(value) && value > z) z = value
  }
  return z
}
</script>

<style scoped>
.mini-select {
  position: relative;
  display: inline-flex;
  min-width: 0;
}

.mini-select :deep(.van-dropdown-menu) {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
}

.mini-select :deep(.van-dropdown-menu__bar) {
  /* 使用方可按字号覆盖触发条高度，默认保持紧凑的 28px（与全站控件基准同源） */
  position: relative;
  height: var(--mini-select-bar-height, var(--app-control-height));
  background: var(--van-background-2);
  border: 0;
  border-radius: var(--van-radius-md);
  box-shadow: none;
  box-sizing: border-box;
}

/* 外框走 Vant 单元格分割线同款发丝线：1px 经 scale(.5) 落在视觉 0.5px */
.mini-select :deep(.van-dropdown-menu__bar::after) {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--van-border-color);
  border-radius: calc(var(--van-radius-md) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

.mini-select :deep(.van-dropdown-menu__item) {
  padding: 0 var(--app-sp-sm);
}

.mini-select :deep(.van-dropdown-menu__title) {
  max-width: 100%;
  padding: 0 var(--app-sp-3xl) 0 var(--app-sp-sm);
  /* 选中值跟随所在行的字号，不再单独定格 */
  font-size: inherit;
  line-height: calc(var(--van-font-size-md) * 1.5);
}

.mini-select :deep(.van-dropdown-menu__title::after) {
  right: calc(var(--van-font-size-md) * 0.3);
}

/* 带 tag 的选项：Vant 把标题文字包在 .van-ellipsis 里，改成 flex 后只有正文段参与收缩，
   末尾标签固定不动，不会被省略号吃掉 */
.mini-select--tagged :deep(.van-dropdown-menu__title .van-ellipsis) {
  display: flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

.mini-select--tagged :deep(.mini-select-text) {
  min-width: 0;
}

.mini-select--tagged :deep(.mini-select-tag) {
  flex: none;
  white-space: nowrap;
}

/* md 档用于表单内，行高随字号缩放，避免大字号下文字被 20px 行高卡住 */
.mini-select--font-md :deep(.van-dropdown-menu__title) {
  line-height: calc(var(--van-font-size-md) * 1.5);
}

/* 向上弹时 Vant 的展开/收起箭头语义是反的，这里还原成收起向下、展开向上 */
.mini-select--up :deep(.van-dropdown-menu__title--down)::after {
  margin-top: calc(var(--van-font-size-md) * -0.4);
  transform: rotate(-45deg);
}

.mini-select--up :deep(.van-dropdown-menu__title--active)::after {
  margin-top: calc(var(--van-font-size-md) * -0.1);
  transform: rotate(135deg);
}

.mini-select.is-disabled {
  opacity: 0.55;
}

/* 弹层被 teleport 到 body，字号通过自定义属性从 item 根节点继承：
   档位类只负责未展开时的兜底值，展开时 alignPopup 会把触发条的实际字号写成内联变量覆盖它 */
:global(.mini-select-popup) {
  --mini-select-font-size: var(--van-font-size-sm);
}

:global(.mini-select-popup--font-md) {
  --mini-select-font-size: var(--van-font-size-md);
}

:global(.mini-select-popup .van-dropdown-item__content) {
  position: relative;
  overflow: hidden;
  border: 0;
  border-radius: var(--van-radius-md);
  background: var(--van-background-2);
  box-shadow: var(--app-shadow-float);
}

:global(.mini-select-popup .van-dropdown-item__content::after) {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 200%;
  height: 200%;
  border: 1px solid var(--van-border-color);
  border-radius: calc(var(--van-radius-md) * 2);
  transform: scale(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}

/* 选项的内边距与行高都按弹层自身的字号计算。原先只有 --font-md 有行高规则，
   sm 档（默认档）一直落回 Vant 恒定的 24px cell 行高，字号调到 10 也不会放宽 */
:global(.mini-select-popup .van-dropdown-item__option) {
  padding: calc(var(--mini-select-font-size) * 0.5) calc(var(--mini-select-font-size) * 0.8);
  line-height: calc(var(--mini-select-font-size) * 1.8);
}

/* 全局 .van-cell:after 把分割线拉满到单元格两端（见 global.css 的「单元格分割线」一节），
   弹层里按选项自身的横向内边距收回来，线才和文字左右对齐 */
:global(.mini-select-popup .van-dropdown-item__option:after) {
  left: calc(var(--mini-select-font-size) * 0.8);
  right: calc(var(--mini-select-font-size) * 0.8);
}

/* 勾选列不参与 flex 分配：Vant 的 __value 是 flex:1，长文案会把它的宽度压到 0，
   勾选图标随之被 overflow:hidden 裁掉。这里按内容固定宽度，正文列再用省略号让出这段空间 */
:global(.mini-select-popup .van-dropdown-item__option .van-cell__value) {
  flex: none;
  margin-left: calc(var(--mini-select-font-size) * 0.6);
}

:global(.mini-select-popup .van-dropdown-item__option .van-cell__title) {
  flex: 1 1 auto;
  /* 弹层宽度受窗口限制，超长文案打点收尾而不是折行撑高面板 */
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: var(--mini-select-font-size, var(--van-font-size-sm));
}

/* 带 tag 的选项行：Cell 的 title 插槽直接落在 .van-cell__title 上，这里同样只收缩正文段 */
:global(.mini-select-popup--tagged .van-dropdown-item__option .van-cell__title) {
  display: flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

:global(.mini-select-popup--tagged .mini-select-text) {
  min-width: 0;
}

:global(.mini-select-popup--tagged .mini-select-tag) {
  flex: none;
  white-space: nowrap;
}
</style>
