<template>
  <OverlayScrollbarsComponent class="settings" :options="scrollOptions" defer>
    <!-- 整页首组上方让开 App.vue 那条 absolute 的 32px .drag-bar，取值与 MockRuleMgr 顶栏同源。 -->
    <div label-align="right" colon :style="{ paddingTop: isWeb ? '0' : 'calc(10px + var(--app-sp-md))' }">
      <sys-info />
      <van-cell-group inset :title="$t('settings.help.title')">
        <van-field class="settings-nav-field" :label="$t('settings.help.onboarding')" is-link readonly
          @click="open('/onboarding')">
          <template #left-icon>
            <van-icon class="iconfont icon-help setting-cell-icon" />
          </template>
          <template #right-icon>
            <van-icon class="iconfont icon-arrow settings-nav-arrow" />
          </template>
        </van-field>
        <van-field class="settings-nav-field" :label="$t('settings.help.diagnostic')" is-link readonly
          @click="open('/diagnostic')">
          <template #left-icon>
            <van-icon class="iconfont icon-diagnostic setting-cell-icon" />
          </template>
          <template #right-icon>
            <van-icon class="iconfont icon-arrow settings-nav-arrow" />
          </template>
        </van-field>
      </van-cell-group>
      <version-theme />
      <client-mgr />
      <data-reset v-if="canSaveConfig" />
    </div>
  </OverlayScrollbarsComponent>
</template>

<script lang="ts" setup>
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { useRouter } from 'vue-router'
import { scrollOptions } from '../../common/scroll'
import { capabilities } from '../../common/capabilities'
import ClientMgr from './ClientMgr.vue'
import DataReset from './DataReset.vue'
import SysInfo from './SysInfo.vue'
import VersionTheme from './VersionTheme.vue'

const router = useRouter()
const isWeb = window.isWeb
const canSaveConfig = capabilities.canSaveConfig

function open(path: string) {
  router.push(path)
}
</script>

<style scoped>
.settings {
  width: var(--app-popup-w-md);
  min-width: min(375px, 100vw);
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  background-color: var(--van-gray-1);
}

/* Vant 的 .van-field 默认 flex-wrap: wrap，抽屉被窗口拉窄时，标签加取值的内容宽度一旦超出，
   取值整块会折到第二行。设置页所有行保持单行：标签不折行，取值区允许压到 0。
   拖到很窄时由各控件自己收尾（输入框裁剪、MiniSelect 省略号）。 */
.settings :deep(.van-field) {
  flex-wrap: nowrap;
}

.settings :deep(.van-field__label) {
  white-space: nowrap;
}

.settings :deep(.van-cell__value) {
  min-width: 0;
}

/* 设置页的 cell 分割线保留 Vant 原生口径：左右各缩进一档（--van-padding-md），
   不跟随全站 .van-cell:after 的顶满写法——这页是密排的读数与开关列表，通栏线会切碎卡片圆角。 */
.settings :deep(.van-cell:after) {
  left: var(--van-padding-md);
  right: var(--van-padding-md);
}

/* is-link 行尾箭头由 Vant Cell 内部绘制，这里隐去原生箭头，改由字段右侧图标槽渲染图标字体；
   槽的负边距归零，让图标右缘与原箭头落在同一位置 */
.settings-nav-field :deep(.van-cell__right-icon) {
  display: none;
}

.settings-nav-field :deep(.van-field__right-icon) {
  margin-right: 0;
  padding-right: 0;
}

.settings-nav-field :deep(.settings-nav-arrow) {
  font-size: var(--app-glyph-size);
  color: var(--van-cell-right-icon-color);
}
</style>
