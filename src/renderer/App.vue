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
// 只能把这层状态告诉主进程，让覆盖层一起压暗。Vant 的遮罩统一是 .van-overlay。
let maskObserver: MutationObserver | null = null
let maskRaf = 0
const titleBarMasked = ref(false)

function hasVisibleOverlay() {
  const overlays = document.querySelectorAll('.van-overlay')
  for (const el of Array.from(overlays)) {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    // 元素自身 display 不是 none，但祖先可能是 display:none（关掉的 popup），
    // 此时 getClientRects 为空；只看 display 会把关闭的弹框也算成有遮罩。
    // 不看 opacity：淡入首帧、淡出尾帧的 opacity 会是 0，但这两段正是遮罩应该算数的时候。
    if (el.getClientRects().length === 0) continue
    return true
  }
  return false
}

function syncTitleBarMask() {
  if (maskRaf) return
  maskRaf = requestAnimationFrame(() => {
    maskRaf = 0
    const masked = hasVisibleOverlay()
    if (masked === titleBarMasked.value) return
    titleBarMasked.value = masked
    window.mainApi?.setTitleBarMask(masked)
  })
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
