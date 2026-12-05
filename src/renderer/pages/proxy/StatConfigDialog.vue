<template>
  <van-dialog v-model:show="show" :title="$t('proxy.statConfigTitle')"
    width="var(--app-popup-w-form)" close-on-click-overlay :show-confirm-button="false">
    <!-- 埋点三件事就地配置：匹配哪条路径、转发给哪个服务、去哪看抓包。转发开关仍由列表顶部的勾选框承载 -->
    <div class="stat-config-body dialog-body">
      <van-field v-model="draftRequestUrl" :label="$t('proxy.statRequestUrl')"
        label-width="7.4em" input-align="right" :readonly="isWeb" placeholder="/burying-point" :border="false" />
      <div class="hint stat-config-hint">{{ $t('proxy.statRequestUrlHint') }}</div>
      <div class="stat-config-divider" />

      <van-field v-model="draftRuleServer" :label="$t('proxy.statRuleServer')"
        label-width="7.4em" input-align="right" :readonly="isWeb" :border="false" />
      <div class="hint stat-config-hint">{{ $t('proxy.statRuleServerHint') }}</div>
      <div class="stat-config-divider" />

      <van-cell class="stat-capture-cell" :title="$t('proxy.statOpenCapture')" is-link :border="false"
        @click="openCapture">
        <template #right-icon>
          <van-icon class="iconfont icon-arrow van-cell__right-icon" />
        </template>
      </van-cell>

      <van-row class="actions-bar" align="center" justify="end" :wrap="false">
        <van-button size="small" plain @click="show = false">
          {{ isWeb ? $t('common.close') : $t('common.cancel') }}
        </van-button>
        <van-button v-if="!isWeb" size="small" type="primary" @click="onSave">
          {{ $t('common.save') }}
        </van-button>
      </van-row>
    </div>
  </van-dialog>
</template>

<script lang="ts" setup>
import { statVerifyUrl } from '@shared/url'
import { showNotify } from 'vant'
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CommonStore } from '../../store'

const show = defineModel<boolean>('show', { required: true })

const { t } = useI18n()
const commonStore = CommonStore()
const isWeb = window.isWeb

// 弹层内先改草稿：点取消、点遮罩关闭都不写回配置，只有保存成功才落盘
const draftRequestUrl = ref('')
const draftRuleServer = ref('')
watch(show, (visible) => {
  if (!visible) return
  draftRequestUrl.value = commonStore.serverConfig.statRequestUrl ?? ''
  draftRuleServer.value = commonStore.serverConfig.statRuleServer ?? ''
}, { immediate: true })

// 抓包页固定为 <规则服务>/et/verify?connId=<uid>&autoStart=1，地址取当前草稿
function openCapture() {
  const base = String(draftRuleServer.value ?? '').trim()
  if (base === '') {
    showNotify({ type: 'warning', message: t('proxy.statRuleServerEmpty') })
    return
  }
  const url = statVerifyUrl(base)
  if (url == null) {
    showNotify({ type: 'warning', message: t('proxy.statRuleServerInvalid') })
    return
  }
  url.searchParams.set('connId', commonStore.uid ?? '')
  url.searchParams.set('autoStart', '1')
  const target = url.toString()
  if (window.mainApi?.openExternal) window.mainApi.openExternal(target)
  else window.open(target, '_blank')
}

async function onSave() {
  try {
    // 整份配置提交：只传埋点字段会让服务端把其它项按缺省值回填
    const config = {
      ...commonStore.serverConfig,
      statRequestUrl: draftRequestUrl.value,
      statRuleServer: draftRuleServer.value,
    }
    const saved = await window.mainApi?.updateBizConfig(JSON.stringify(config))
    if (saved) commonStore.updateServerConfig(saved)
    show.value = false
  } catch (err: any) {
    showNotify({ type: 'warning', message: t('settings.sys.saveConfigFailed', { reason: err?.message ?? err }) })
  }
}
</script>

<style scoped>
/* 说明文字贴在输入行下方，分线落在说明之后：note 坐在分割线上，而不是被线穿过。
   上移后会压进 van-cell 的底部内边距，而 van-cell 是 position: relative 的定位元素，
   静态说明会被它的白底盖住顶部；这里同样定位，让说明画在上层。 */
.stat-config-hint {
  position: relative;
  margin-top: calc(var(--app-sp-xs) * -1);
}

.stat-config-divider {
  height: 1px;
  margin: var(--app-sp-sm) 0 0;
  transform: scaleY(.5);
  background: var(--van-border-color);
}

.stat-capture-cell {
  margin-top: var(--app-sp-sm);
}
</style>
