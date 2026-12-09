<template>
  <van-dialog v-model:show="show" :title="$t('proxy.statConfigTitle')"
    width="var(--app-popup-w-form)" close-on-click-overlay :show-confirm-button="false">
    <!-- 埋点三件事就地配置：匹配哪条路径、转发给哪个服务、去哪看抓包。转发开关仍由列表顶部的勾选框承载 -->
    <div class="stat-config-body dialog-body">
      <!-- 两条字段说明各占一行会把弹层撑高，收进各自 label 后的问号 -->
      <van-field v-model="draftRequestUrl" label-width="auto" input-align="right" :readonly="isWeb"
        placeholder="/burying-point" :border="false">
        <template #label>
          <span class="stat-config-label">
            {{ $t('proxy.statRequestUrl') }}
            <van-icon class="iconfont icon-help stat-config-help" v-tip="$t('proxy.statRequestUrlHint')" />
          </span>
        </template>
      </van-field>
      <div class="stat-config-divider" />

      <van-field v-model="draftRuleServer" label-width="auto" input-align="right" :readonly="isWeb"
        :border="false">
        <template #label>
          <span class="stat-config-label">
            {{ $t('proxy.statRuleServer') }}
            <van-icon class="iconfont icon-help stat-config-help" v-tip="$t('proxy.statRuleServerHint')" />
          </span>
        </template>
      </van-field>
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
/* label 宽度随内容走，问号紧跟在文字后；inline-flex 让图标与文字同一基线居中 */
.stat-config-label {
  align-items: center;
  display: inline-flex;
  gap: var(--app-sp-xs);
}

.stat-config-help {
  color: var(--van-text-color-3);
  cursor: help;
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
