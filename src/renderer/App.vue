<template>
  <van-config-provider :theme="commonStore.theme" :theme-vars="commonStore.themeVars" theme-vars-scope="global"
    class="full-row">
    <div class="drag-bar" v-if="!isWeb" :class="{ 'drag-bar-raised': titleBarMasked }"></div>

    <router-view class="biz-content" v-slot="{ Component, route }">
      <transition name="fade" mode="out-in" v-if="canRender">
        <component :is="Component" :key="route.path" />
      </transition>
    </router-view>

    <van-floating-bubble v-if="enableDebug" :offset="offset" axis="xy" :gap="10" magnetic="x" icon="fire-o"
      @click="onOpenDebugPanel" />

    <van-popup v-model:show="commonStore.showDebugPanel" position="left" closeable close-icon="close">
      <debug-panel />
    </van-popup>

    <global-tooltip />
  </van-config-provider>
</template>

<script lang="ts" setup>
import { LocalServerConfig } from '@shared'
import { showLoadingToast, type ToastWrapperInstance } from 'vant'
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import GlobalTooltip from './pages/components/GlobalTooltip.vue'
import { CommonStore } from './store'

const DebugPanel = defineAsyncComponent(() => import('./pages/components/DebugPanel.vue'))

const isWeb = window.isWeb
const commonStore = CommonStore()
const i18n = useI18n()
const router = useRouter()
const canRender = ref(false)
const enableDebug = __DEV__
// 启动 200ms 内未完成配置则弹全局加载 toast；配置就绪后调用 closeLoading 关闭
let closeLoading: ToastWrapperInstance | null = null
const loadingTimer = setTimeout(() => {
  if (!canRender.value) {
    closeLoading = showLoadingToast({ message: i18n.t('common.loading'), forbidClick: true, duration: 0 })
  }
}, 200)
const offset = ref({
  x: window.innerWidth - 42,
  y: window.innerHeight - 150
})

// Windows 的窗口控制按钮由系统绘制在网页之上，弹框遮罩盖不住右上角那块原生区域，
// 只能按遮罩的实际不透明度把覆盖层一起压暗。Vant 的遮罩统一是 .van-overlay，
// 底色 rgba(0, 0, 0, .7)，元素自身还有一层 opacity，两者相乘才是压在页面上的强度。
let maskObserver: MutationObserver | null = null
let maskRaf = 0
let maskStableTicks = 0
let maskLastDim = -1
let maskSentDim = 0
const titleBarMasked = ref(false)

function alphaOf(color: string) {
  if (!color.startsWith('rgba(')) return 1
  const parts = color.slice(5, -1).split(',')
  return parts.length === 4 ? Number(parts[3]) : 1
}

function overlayDim() {
  let dim = 0
  for (const el of Array.from(document.querySelectorAll('.van-overlay'))) {
    // 关掉的 popup 是自己或祖先 display:none；checkVisibility 会连祖先一起看，
    // 也不像 getClientRects 那样每帧触发同步布局。别按 opacity 判可见性，淡入首帧它就是 0。
    if (!el.checkVisibility()) continue
    const style = getComputedStyle(el)
    dim = Math.max(dim, alphaOf(style.backgroundColor) * Number(style.opacity))
  }
  return dim
}

// 遮罩的淡入淡出是 CSS 动画，动画过程中没有新的 DOM 变动：只在变动点同步的话，
// 遮罩已经消失、按钮区还停在暗色，看着就是恢复不同步。这里开采样循环跟着实际不透明度走，
// 连续若干帧不再变化就停，期间只在数值真的变了才发 IPC。
function syncTitleBarMask() {
  if (maskSentDim === 0 && !document.querySelector('.van-overlay')) return
  if (maskRaf) return
  maskStableTicks = 0
  maskLastDim = -1
  const tick = () => {
    maskRaf = 0
    const dim = overlayDim()
    maskStableTicks = dim === maskLastDim ? maskStableTicks + 1 : 0
    maskLastDim = dim
    // 归零必须发出去，否则拖拽条会一直停在抬升状态
    const changed = dim === 0 ? maskSentDim !== 0 : Math.abs(dim - maskSentDim) >= 0.01
    if (changed) {
      maskSentDim = dim
      titleBarMasked.value = dim > 0.001
      window.mainApi?.setTitleBarDim(dim)
    }
    if (maskStableTicks < 20) maskRaf = requestAnimationFrame(tick)
  }
  maskRaf = requestAnimationFrame(tick)
}

async function onConfigReady(config?: LocalServerConfig) {
  await commonStore.init(config)
  i18n.locale.value = commonStore.lang
  window.mainApi?.setAppTheme(commonStore.theme)
  canRender.value = true
  clearTimeout(loadingTimer)
  closeLoading?.close()
  closeLoading = null
  router.replace(commonStore.onboarded ? '/proxy' : '/onboarding')
}

onMounted(async () => {

  canRender.value = false
  window.isWeb = window.mainApi == null

  window.addEventListener('resize', () => {
    offset.value.x = window.innerWidth - 42
    offset.value.y = window.innerHeight - 150
  })

  window.mainApi?.onOpenOnboarding(() => router.push('/onboarding'))

  if (window.mainApi) {
    maskObserver = new MutationObserver(syncTitleBarMask)
    maskObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class']
    })
    syncTitleBarMask()
    window.mainApi.getBizConfig(onConfigReady)
  } else {
    await onConfigReady()
  }
})

onBeforeUnmount(() => {
  if (maskRaf) cancelAnimationFrame(maskRaf)
  maskObserver?.disconnect()
  maskObserver = null
})

function onOpenDebugPanel() {
  commonStore.showDebugPanel = true
}

</script>

<style>
#app {
  /* font-family: "Consolas"; */
  background: var(--van-gray-1);
  font-size: var(--van-font-size-md);
  letter-spacing: 1px;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  scroll-behavior: smooth;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}

::-webkit-scrollbar-thumb {
  border-radius: 2px;
  box-shadow: inset 0 0 5px rgba(125, 125, 125, 0.1);
  -webkit-box-shadow: inset 0 0 5px rgba(125, 125, 125, 0.1);
  background: var(--van-gray-8);
}

/* OverlayScrollbars 主题：手柄颜色取自 Vant 灰阶，深色主题下随 gray 变量自动反相 */
.os-theme-van {
  --os-size: 6px;
  --os-padding-perpendicular: 2px;
  --os-padding-axis: 2px;
  --os-track-border-radius: 3px;
  --os-handle-border-radius: 3px;
  --os-handle-interactive-area-offset: 4px;
  --os-handle-bg: color-mix(in srgb, var(--van-gray-8) 45%, transparent);
  --os-handle-bg-hover: color-mix(in srgb, var(--van-gray-8) 65%, transparent);
  --os-handle-bg-active: color-mix(in srgb, var(--van-gray-8) 85%, transparent);
}

.full-row {
  width: 100%;
  height: 100%;
  background: var(--van-background);
  overflow: hidden;
}

.border-bg {
  margin: var(--app-card-gutter);
  padding: 0;
  box-shadow: 0px 12px 8px -12px #000;
}

.biz-content {
  width: 100%;
  min-width: 0;
  height: 100vh;
  height: 100dvh;
  background: var(--van-gray-1);
  overflow: hidden auto;
}

/* 路由切换淡入淡出；out-in 保证新旧页面不同时占位导致跳动 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.15s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.drag-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 32px;
  pointer-events: auto;
  -webkit-app-region: drag;
  z-index: 1;
}

/* 弹框遮罩（.van-overlay，z-index 2000）铺上来后会盖住拖拽条，窗口在弹框期间动不了：
   把这一条提到遮罩之上，拖拽照旧。顶部这 32px 本来就不承载页面交互，代价只是
   它不再算作遮罩区域，点这里不会关闭弹框。 */
.drag-bar-raised {
  z-index: 9999;
}

.rule-mgr-cell-value {
  /* 这个类由 MockRuleMgr 的 value-class 挂进 Vant Cell 自己的模板，元素不带页面组件的 scope id，
     所以只能在这里（非 scoped）定义——页面里再写一份同名 scoped 规则不会命中任何元素。
     宽度只许按内容固有值取：Vant 给 .van-cell__value 的是 flex: 1 配 overflow: hidden，
     原先写死的 max(120px, md*9.2) 是照抄那一排按钮的固有宽度，按钮一增删就对不上——
     字号 13/14 档实测窄过内容 7.4/8.4px，最右那枚「更多」图标被裁掉半枚。 */
  flex: 0 0 auto !important;
}

</style>
