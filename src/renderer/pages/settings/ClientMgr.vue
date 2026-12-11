<template>
  <van-cell-group v-if="clients.length > 0" inset :title="$t('settings.broadcast.onlineClient') + '[' + clients.length + ']'">
    <van-field :border="false" :placeholder="$t('settings.broadcast.placeholder')" v-model="broadcastMsg">
      <template #right-icon>
        <van-button class="btn-icon-only" plain size="small" type="primary" @click="sendBroadcastMsg">
          <template #icon>
            <van-icon class="iconfont icon-send" />
          </template>
        </van-button>
      </template>
    </van-field>

    <OverlayScrollbarsComponent class="client-grid" :options="scrollOptions" defer>
      <van-grid :column-num="3" clickable>
        <van-grid-item v-for="item in clients" :key="item.uid" class="client-item" @click="showOpMenu(item)">
          <template #text>
            <span class="single-line truncate" v-tip="item.uid">{{ item.uid }}</span>
          </template>
          <template #icon>
            <van-icon class="iconfont icon-network-data"
              :style="{ color: commonStore.uid == item.uid ? 'var(--van-success-color)' : 'var(--van-gray-5)' }" />
          </template>
        </van-grid-item>
      </van-grid>
    </OverlayScrollbarsComponent>

    <van-popup class="client-popup" round v-model:show="dialogVisible" teleport="#app">
      <div class="client-popup-head">{{ $t('settings.broadcast.clientDetail') }}</div>
      <van-cell-group class="client-detail" :border="false">
        <van-field :label="$t('settings.broadcast.clientId')" input-align="right" :model-value="selectClient.uid" readonly />
        <van-field :label="$t('settings.broadcast.clientKey')" input-align="right" :model-value="selectClient.connId" readonly />
        <van-field :label="$t('settings.broadcast.clientIp')" input-align="right"
          :model-value="`${selectClient.ip}:${selectClient.port}`" readonly />

        <van-field :placeholder="$t('settings.broadcast.placeholder')" v-model="imMsg">
          <template #right-icon>
            <van-button class="btn-icon-only" plain @click="sendMsg" size="small">
              <template #icon>
                <van-icon class="iconfont icon-send" />
              </template>
            </van-button>
          </template>
        </van-field>
      </van-cell-group>
    </van-popup>
  </van-cell-group>

  <!-- 空态不只说「没有」：直接给出接入向导入口，省掉用户回头找菜单 -->
  <div v-else class="client-empty">
    <van-icon class="iconfont icon-network-data client-empty-icon" />
    <div class="client-empty-title">{{ $t('settings.broadcast.emptyTitle') }}</div>
    <div class="hint">{{ $t('settings.broadcast.emptyDesc') }}</div>
    <van-button size="small" plain type="primary" @click="openOnboarding">
      {{ $t('settings.broadcast.emptyAction') }}
    </van-button>
  </div>
</template>
<script lang="ts" setup>
import { ProxyMock, getAllPushClients } from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { showNotify } from 'vant'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { scrollOptions } from '../../common/scroll'
import { CommonStore } from '../../store'

const commonStore = CommonStore()
const router = useRouter()
const dialogVisible = ref(false)
const selectClient = ref<ProxyMock.ClientInfo>()
const broadcastMsg = ref('')
const imMsg = ref('')

// 在线列表以下发推送为准，避免本地快照与真实连接状态不一致
const clients = computed(() => commonStore.clientInfos)

onMounted(async () => {
  try {
    const list = await getAllPushClients()
    if (commonStore.clientInfos.length === 0) commonStore.updateClientInfos(list ?? [])
  } catch (error) {
    showNotify(error)
  }
})

function sendBroadcastMsg(): void {
  let msg: ProxyMock.PushMsg<any> = {
    type: ProxyMock.PushMsgType.TXT,
    payload: {
      type: ProxyMock.BizType.IM,
      content: broadcastMsg.value
    }
  }
  commonStore.sendMessage(msg)
  broadcastMsg.value = ''
}

function sendMsg(): void {
  let msg: ProxyMock.PushMsg<any> = {
    to: selectClient.value.uid,
    type: ProxyMock.PushMsgType.TXT,
    payload: {
      type: ProxyMock.BizType.IM,
      content: imMsg.value,
    },
  }
  commonStore.sendMessage(msg)
  imMsg.value = null
}

function showOpMenu(client: ProxyMock.ClientInfo): void {
  dialogVisible.value = true
  selectClient.value = client
}

function openOnboarding(): void {
  router.push('/onboarding')
}

</script>
<style scoped>
/* 空态占位：与列表卡片同宽同圆角，虚线框只在没有客户端时出现 */
.client-empty {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--app-sp-sm);
  margin: 0 var(--app-dialog-gutter);
  padding: var(--van-padding-lg) var(--van-padding-md);
  border: 1px dashed var(--van-border-color);
  border-radius: var(--van-radius-lg);
  text-align: center;
}

.client-empty-icon {
  font-size: calc(var(--van-font-size-md) * 2.3);
  color: var(--van-gray-5);
}

.client-empty-title {
  color: var(--van-text-color);
  font-size: var(--van-font-size-md);
  font-weight: var(--van-font-bold);
  line-height: var(--van-line-height-md);
}

.client-grid {
  /* 客户端网格内滚动，避免大数量时把 Settings 页拉得过长；用视口比例替代魔法数字 */
  max-height: 50vh;
}

/* 详情弹层的宽走全局档位 */
.client-popup {
  width: var(--app-popup-w-sm);
}

/* 标题从 cell-group 的灰色小标题换成弹层自己的标题行：主文本色、加粗、与字段同一条 24px 沟道；
   右侧留出 Vant 关闭按钮的位置，避免 ✕ 压住标题 */
.client-popup-head {
  padding: var(--van-padding-md) calc(var(--van-popup-close-icon-margin) * 2 + var(--van-popup-close-icon-size)) var(--van-padding-sm) var(--app-dialog-gutter);
  color: var(--van-text-color);
  font-size: var(--van-font-size-lg);
  font-weight: var(--van-font-bold);
  line-height: var(--van-line-height-lg);
}

/* 去掉 inset 的二次缩进：字段与标题落在同一条沟道上，底部留一档收边 */
.client-detail {
  padding-bottom: var(--van-padding-md);
}

.client-detail :deep(.van-cell) {
  padding-left: var(--app-dialog-gutter);
  padding-right: var(--app-dialog-gutter);
}

/* 弹层 teleport 到 #app，落在 Settings.vue 的 scoped 分割线规则之外，会吃全站的通栏线；
   这里按本行自己的横向内边距收回，线与字段文字同列，和设置页其余列表一致。
   cell-group 的顶/底边线一并关掉（见模板 :border="false"），标题与正文之间不再多一条通栏线 */
.client-detail :deep(.van-cell:after) {
  left: var(--app-dialog-gutter);
  right: var(--app-dialog-gutter);
}

/* 卡片高度与图标尺寸改为随字号缩放：原先 80px + 30px 图标 + 120px 文本轨三重冻结，
   字号 10 时一张卡片里只剩几十像素留给 UID */
.client-item {
  max-height: calc(var(--van-font-size-md) * 6.2);
}

.client-item :deep(.van-icon) {
  font-size: calc(var(--van-font-size-md) * 2.3);
}

.single-line {
  max-width: calc(var(--van-font-size-md) * 9.2);
  font-size: var(--van-font-size-sm);
  color: var(--van-text-color);
  padding: var(--app-sp-tight);
  display: block;
}
</style>