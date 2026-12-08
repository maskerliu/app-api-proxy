<template>
  <van-cell-group inset :title="$t('settings.broadcast.onlineClient') + '[' + clients.length + ']'">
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
        <van-field label="client id" input-align="right" :model-value="selectClient.uid" readonly />
        <van-field label="client key" input-align="right" :model-value="selectClient.connId" readonly />
        <van-field label="client ip" input-align="right" :model-value="`${selectClient.ip}:${selectClient.port}`"
          readonly />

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
</template>
<script lang="ts" setup>
import { ProxyMock, getAllPushClients } from '@shared'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { showNotify } from 'vant'
import { computed, onMounted, ref } from 'vue'
import { scrollOptions } from '../../common/scroll'
import { CommonStore } from '../../store'

const commonStore = CommonStore()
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

</script>
<style scoped>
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