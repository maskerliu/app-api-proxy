<template>
  <van-cell-group inset :title="$t('settings.sys.title')">
    <van-field center input-align="right" :label="$t('settings.sys.protocol')" label-width="12.3em" readonly>
      <template #input>
        <van-radio-group v-model="protocol" direction="horizontal">
          <van-radio :name="0">https</van-radio>
          <van-radio :name="1">http</van-radio>
        </van-radio-group>
      </template>
    </van-field>

    <van-field input-align="right" :label="$t('settings.sys.server')" label-width="12.3em" readonly>
      <template #input>
        <MiniSelect :model-value="curServerIp?.address" :options="ipOptions" align="end"
          :placeholder="$t('settings.sys.server')" @change="onSelectIPByAddress" />
      </template>
    </van-field>

    <van-field center input-align="right" :label="$t(item.tooltip)" label-width="12.3em" v-for="item in perferences"
      v-model="commonStore.serverConfig[item.key]" :readonly="item.readonly ? true : item.readonly"
      :error-message="item.tooltip == 'settings.sys.port' ? portErrorMessage : null" />

    <van-cell v-if="canSaveConfig">
      <template #value>
        <van-button plain type="primary" size="small" block @click="onSave">
          {{ $t('common.save') }}
        </van-button>
      </template>
    </van-cell>
  </van-cell-group>
</template>
<script lang="ts" setup>
import { LocalIP } from '@shared'
import { parsePort } from '@shared/port'
import { showNotify } from 'vant'
import { computed, inject, onMounted, ref, Ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { CommonStore } from '../../store'
import { capabilities } from '../../common/capabilities'
import MiniSelect from '../components/MiniSelect.vue'

type SettingPreference = {
  key: string
  tooltip: string
  statusKey?: string
  readonly?: boolean
}

const { t } = useI18n()
const router = useRouter()
const commonStore = CommonStore()
const curServerIp = ref<LocalIP>(null)
const canSaveConfig = capabilities.canSaveConfig
// 经 /settings 路由直达时上层是 router-view 而非 Proxy，没有 provider；
// 此时「关闭设置」无意义，留一枚本地 ref 而不是让保存流程抛错
const showSettings = inject<Ref<boolean>>('showSettings', ref(false))
// 经 /settings 路由直达时没有 popup 可收，保存后回到代理页，避免停在已保存的表单上
const closeSettings = inject<() => void>('closeSettings', () => {
  showSettings.value = false
  router.push('/proxy')
})
const protocol = ref(0)

// 端口只接受 1–65535 的纯数字；非法值不能再静默回落到默认端口
const portRangeInvalid = computed(() => parsePort(commonStore.serverConfig.port) == null)
const portErrorMessage = computed(() => {
  if (portRangeInvalid.value) return t('settings.sys.portInvalid')
  return commonStore.serverConfig.portValid === false ? t('settings.sys.portError') : ''
})

const ipOptions = computed(() =>
  (commonStore.serverConfig.ips ?? []).map(ip => ({
    label: `${ip.name}  ${ip.address}`,
    value: ip.address,
  })),
)

let perferences = [
  // Web 版没有本地落盘通道，域名与其余主机项一样置灰，避免改完刷新即丢
  { tooltip: 'settings.sys.serverDomain', key: 'domain', readonly: !canSaveConfig },
  { tooltip: 'settings.sys.port', key: 'port', readonly: !canSaveConfig },
  { tooltip: 'settings.sys.updateServer', key: 'updateServer', readonly: !canSaveConfig },
  { tooltip: 'settings.sys.apiDefineServer', key: 'apiDefineServer', readonly: !canSaveConfig },
] as Array<SettingPreference>

// 下拉框展示已生效的 serverConfig.ip，而不是固定取第一块网卡，否则重开设置页会盖掉用户的选择
function syncCurrentIp() {
  const ips = commonStore.serverConfig.ips ?? []
  curServerIp.value = ips.find(it => it.address === commonStore.serverConfig.ip) ?? ips[0] ?? null
}

onMounted(() => {
  syncCurrentIp()
  protocol.value = commonStore.serverConfig.protocol == 'https' ? 0 : 1
})

watch(() => commonStore.serverConfig, syncCurrentIp)

watch(() => protocol.value, () => {
  commonStore.serverConfig.protocol = protocol.value == 0 ? 'https' : 'http'
})

function onSelectIP(ip: LocalIP) {
  curServerIp.value = ip
  commonStore.serverConfig.ip = ip.address
}

function onSelectIPByAddress(address: string) {
  const ip = (commonStore.serverConfig.ips ?? []).find(x => x.address === address)
  if (ip) onSelectIP(ip)
}

async function onSave() {
  if (portRangeInvalid.value) {
    showNotify({ type: 'warning', message: t('settings.sys.portInvalid') })
    return
  }
  if (curServerIp.value) commonStore.serverConfig.ip = curServerIp.value.address

  try {
    const config = await window.mainApi?.updateBizConfig(JSON.stringify(commonStore.serverConfig))
    if (config) {
      // 服务可能因端口/协议变化而重启，以主进程返回的配置为准同步渲染层与推送连接
      commonStore.updateServerConfig(config)
    }
    closeSettings()
  } catch (err: any) {
    showNotify({ type: 'warning', message: t('settings.sys.saveConfigFailed', { reason: err?.message ?? err }) })
  }
}

</script>
