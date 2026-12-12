<template>
  <van-config-provider :theme="commonStore.theme" :theme-vars="commonStore.themeVars" theme-vars-scope="global"
    class="full-row">
    <div class="drag-bar" v-if="!isWeb" :class="{ 'drag-bar-raised': titleBarMasked }"></div>

    <router-view class="biz-content" v-slot="{ Component, route }">
      <transition name="fade" mode="out-in" v-if="canRender">
        <component :is="Component" :key="route.path" />
      </transition>
    </router-view>

    <van-floating-bubble v-if="enableDebug" :offset="offset" axis="xy" :gap="10" magnetic="x"
      @click="onOpenDebugPanel">
      <van-icon class="iconfont icon-debug" size="var(--van-floating-bubble-icon-size)" />
    </van-floating-bubble>

    <van-popup v-model:show="commonStore.showDebugPanel" position="left">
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
let offNetworkChanged: (() => void) | null = null
const loadingTimer = setTimeout(() => {
  if (!canRender.value) {
    closeLoading = showLoadingToast({ message: i18n.t('common.loading'), forbidClick: true, duration: 0 })
  }
}, 200)
const offset = ref({
  x: window.innerWidth - 42,
  y: window.innerHeight - 150
})

// Windows 的窗口控制按钮由系统绘制在网页之上，弹框遮罩盖不住右上角那块原生区域。覆盖层的底色
// 被做成几乎全透明（见主进程 constants），遮罩因此直接透上去、淡入淡出天然同帧；这里推过去的
// 强度只用来决定浅色主题下黑图标何时翻白——遮罩压到过半时黑图标就糊进暗底了。
// Vant 的遮罩统一是 .van-overlay，底色 rgba(0, 0, 0, .7)，元素自身还有一层 opacity，
// 两者相乘才是此刻压在页面上的强度。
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

// 遮罩此刻的强度（含淡入淡出的 opacity）：取所有可见遮罩里最强的那层
function overlayDim() {
  let dim = 0
  for (const el of Array.from(document.querySelectorAll('.van-overlay'))) {
    // 关掉的 popup 是自己或祖先 display:none；checkVisibility 会连祖先一起看，
    // 也不像 getClientRects 那样每帧触发同步布局。别按 opacity 判可见性，淡入首帧它就是 0。
    if (!el.checkVisibility()) continue
    const style = getComputedStyle(el)
    const current = alphaOf(style.backgroundColor) * Number(style.opacity)
    if (current > dim) dim = current
  }
  return dim
}

function syncTitleBarMask() {
  if (maskSentDim === 0 && !document.querySelector('.van-overlay')) return
  if (maskRaf) return
  maskStableTicks = 0
  const tick = () => {
    maskRaf = 0
    const dim = overlayDim()
    // 归零必须发出去，否则拖拽条会一直停在抬升状态
    const changed = dim === 0 ? maskSentDim !== 0 : Math.abs(dim - maskSentDim) >= 0.01
    if (changed) {
      maskSentDim = dim
      titleBarMasked.value = dim > 0.001
      window.mainApi?.setTitleBarDim(dim)
    }
    maskStableTicks = dim === maskLastDim ? maskStableTicks + 1 : 0
    maskLastDim = dim
    if (maskStableTicks < 12) maskRaf = requestAnimationFrame(tick)
  }
  maskRaf = requestAnimationFrame(tick)
}

// 规则管理器抽屉的右缘要顶住标题栏最小化按钮的左边界：窗口控制件（titleBarOverlay）画在网页之上，
// 它占掉的宽度随窗口状态与系统缩放变化，只能现场量。标题栏区从 x=0 起、右缘就是最小化按钮左边界时，
// 它的宽度正是「视口宽 - 控制件宽」；值写到 documentElement 上，弹层 teleport 到 body 之后也读得到。
// Web 没有控制件，量不到就撤掉这条内联值，回落到 global.css 里的兜底档。
type WindowControlsOverlayLike = {
  visible: boolean
  getTitlebarAreaRect(): DOMRect
  addEventListener?: (type: 'geometrychange', listener: () => void) => void
  removeEventListener?: (type: 'geometrychange', listener: () => void) => void
}

function windowControlsOverlay(): WindowControlsOverlayLike | undefined {
  return (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike }).windowControlsOverlay
}

function syncDrawerWidth() {
  const overlay = windowControlsOverlay()
  const rect = overlay?.visible ? overlay.getTitlebarAreaRect() : null
  // 控制件在右侧（Windows/Linux）时右缘才是最小化按钮的左边界；macOS 红绿灯在左侧，不套这一档。
  if (rect != null && rect.x <= 0) {
    document.documentElement.style.setProperty('--app-drawer-width', `${Math.ceil(rect.width)}px`)
  } else {
    document.documentElement.style.removeProperty('--app-drawer-width')
  }
}

async function onConfigReady(config?: LocalServerConfig) {
  await commonStore.init(config)
  // 订阅放在 init 之后：配置快照是启动时取的，先让 init 落地再接主进程推来的刷新，免得被旧快照盖回去
  offNetworkChanged = window.mainApi?.onNetworkChanged(next => commonStore.updateServerConfig(next)) ?? null
  i18n.locale.value = commonStore.lang
  window.mainApi?.setAppTheme(commonStore.theme)
  window.mainApi?.setAppLanguage(commonStore.lang)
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
    syncDrawerWidth()
  })

  // 最大化/还原只改标题栏区尺寸时不一定触发 window resize，几何变化要单独跟
  syncDrawerWidth()
  windowControlsOverlay()?.addEventListener?.('geometrychange', syncDrawerWidth)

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
  offNetworkChanged?.()
  offNetworkChanged = null
  windowControlsOverlay()?.removeEventListener?.('geometrychange', syncDrawerWidth)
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
