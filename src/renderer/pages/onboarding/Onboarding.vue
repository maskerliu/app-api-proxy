<template>
  <div class="page-container" :style="{ paddingTop: isWeb ? '24px' : 'calc(24px + 32px)' }">
    <div class="card-container">
      <div class="onboarding-head">
        <van-row class="onboarding-title" align="center" :wrap="false">
          <span>{{ $t('onboarding.title') }}</span>
          <span class="onboarding-subtitle">{{ $t('onboarding.subtitle') }}</span>
        </van-row>
        <van-steps :active="step" active-color="var(--van-success-color)" inactive-color="var(--van-gray-5)">
          <van-step>
            <template #active-icon>
              <i class="iconfont icon-check van-step__icon" style="color: var(--van-success-color)" />
            </template>
            {{ $t('onboarding.step.service') }}
          </van-step>
          <van-step>
            <template #active-icon>
              <i class="iconfont icon-check van-step__icon" style="color: var(--van-success-color)" />
            </template>
            {{ $t('onboarding.step.client') }}
          </van-step>
          <van-step>
            <template #active-icon>
              <i class="iconfont icon-check van-step__icon" style="color: var(--van-success-color)" />
            </template>
            {{ $t('onboarding.step.verify') }}
          </van-step>
          <van-step>
            <template #active-icon>
              <i class="iconfont icon-check van-step__icon" style="color: var(--van-success-color)" />
            </template>
            {{ $t('onboarding.step.mock') }}
          </van-step>
        </van-steps>
      </div>

      <OverlayScrollbarsComponent class="onboarding-body" :options="scrollOptions" defer>
        <!-- 1. 服务就绪 -->
        <div v-if="step === 0" class="step-panel">
          <van-row class="step-head" align="center" :wrap="false">
            <i class="iconfont icon-check step-icon"
              :style="{ color: health?.ok ? 'var(--van-success-color)' : 'var(--van-gray-5)' }" />
            <span>{{ $t('onboarding.service.title') }}</span>
          </van-row>
          <div class="step-desc">{{ $t('onboarding.service.desc') }}</div>
          <van-cell-group inset>
            <van-cell :title="$t('onboarding.service.status')"
              :value="health?.ok ? $t('onboarding.service.running') : '--'" />
            <van-cell :title="$t('onboarding.service.protocol')" :value="config.protocol || '--'" />
            <van-cell :title="$t('onboarding.service.ip')" :value="config.ip || '--'" />
            <van-cell :title="$t('onboarding.service.port')" :value="config.port == null ? '--' : `${config.port}`" />
            <van-cell :title="$t('onboarding.service.uptime')" :value="formatUptime(health?.uptimeSec)" />
          </van-cell-group>
          <van-notice-bar v-if="config.portValid === false" wrapable :scrollable="false"
            color="var(--van-warning-color)" background="color-mix(in srgb, var(--van-warning-color) 10%, transparent)"
            :text="$t('onboarding.service.portInvalid')">
            <template #left-icon>
              <i class="iconfont icon-warning notice-icon" />
            </template>
          </van-notice-bar>
          <van-row class="step-actions" align="center" :wrap="false">
            <van-button plain type="primary" size="small" :loading="healthLoading" @click="refreshHealth(true)">
              {{ $t('onboarding.service.refresh') }}
            </van-button>
            <van-button plain size="small" :disabled="!proxyBaseUrl"
              @click="copyText(proxyBaseUrl, $t('onboarding.service.copied'))">
              {{ $t('onboarding.service.copy') }}
            </van-button>
          </van-row>
          <div class="proxy-address mono">{{ proxyBaseUrl || '--' }}</div>
        </div>

        <!-- 2. 接入客户端 -->
        <div v-else-if="step === 1" class="step-panel client-step">
          <van-row class="step-head" align="center" :wrap="false">
            <i class="iconfont icon-qrcode step-icon" style="color: var(--van-primary-color)" />
            <span>{{ $t('onboarding.client.title') }}</span>
          </van-row>
          <div class="step-desc">{{ $t('onboarding.client.desc') }}</div>

          <van-row class="client-grid">
            <div class="client-col qr-col">
              <div class="col-title">{{ $t('onboarding.client.qrcode') }}</div>
              <qrcode-vue v-if="commonStore.registerUrl" :value="commonStore.registerUrl" :size="180" :margin="1"
                level="Q" gradient gradient-type="linear" gradient-start-color="#4338ca" gradient-end-color="#0f766e" />
              <div class="register-url mono" @click="copyText(commonStore.registerUrl, $t('common.copy'))">
                {{ commonStore.registerUrl || $t('onboarding.client.waitingUid') }}
              </div>
            </div>

            <div class="client-col">
              <van-field v-model="targetHost" :label="$t('onboarding.client.targetHost')" label-width="8.5em"
                :placeholder="$t('onboarding.client.targetHostPlaceholder')" clearable />
              <van-row class="snippet-bar" align="center" :wrap="false">
                <span class="col-title snippet-label">{{ $t('onboarding.client.snippet') }}</span>
                <van-radio-group v-model="snippetIndex" direction="horizontal" class="snippet-tabs">
                  <van-radio v-for="(item, idx) in snippets" :key="item.lang" :name="idx">{{ item.label }}</van-radio>
                </van-radio-group>
                <van-icon class="iconfont icon-copy icon-action action-glyph action-glyph--primary snippet-copy"
                  v-tip="$t('onboarding.client.copySnippet')"
                  @click="copyText(activeSnippet.code, $t('onboarding.client.snippetCopied'))" />
              </van-row>
              <div class="snippet">
                <SnippetAce :mode="activeSnippet.mode" :code="activeSnippet.code" />
              </div>
            </div>
          </van-row>

          <van-notice-bar wrapable :scrollable="false" color="var(--van-warning-color)"
            background="color-mix(in srgb, var(--van-warning-color) 10%, transparent)"
            :text="$t('onboarding.client.note')">
            <template #left-icon>
              <i class="iconfont icon-info notice-icon" />
            </template>
          </van-notice-bar>
        </div>

        <!-- 3. 连接验证 -->
        <div v-else-if="step === 2" class="step-panel">
          <van-row class="step-head" align="center" :wrap="false">
            <i class="iconfont step-icon" :class="received ? 'icon-check' : 'icon-refresh'"
              :style="{ color: received ? 'var(--van-success-color)' : 'var(--van-gray-5)' }" />
            <span>{{ $t('onboarding.verify.title') }}</span>
            <van-loading v-if="!received" size="14" />
            <van-button class="btn-icon-only step-refresh" plain size="small" :loading="healthLoading"
              v-tip="$t('onboarding.verify.refresh')" :aria-label="$t('onboarding.verify.refresh')"
              @click="refreshHealth(true)">
              <template #icon>
                <van-icon class="iconfont icon-refresh" />
              </template>
            </van-button>
          </van-row>
          <div class="step-desc">{{ $t('onboarding.verify.desc') }}</div>

          <van-notice-bar v-if="latestRequest" wrapable :scrollable="false" color="var(--van-success-color)"
            background="color-mix(in srgb, var(--van-success-color) 8%, transparent)"
            :text="$t('onboarding.verify.received')">
            <template #left-icon>
              <i class="iconfont icon-check notice-icon" />
            </template>
          </van-notice-bar>
          <div v-if="latestRequest" class="latest-request">
            <van-row class="latest-line" align="center" :wrap="false">
              <van-tag type="success">{{ latestRequest.method }}</van-tag>
              <span class="latest-url mono">{{ latestRequest.url }}</span>
            </van-row>
            <van-row class="latest-meta" align="center">
              <span>{{ latestRequest.host || '--' }}</span>
              <span>UID: {{ latestRequest.uid || '(empty)' }}</span>
              <van-tag :type="latestRequest.uidKnown ? 'primary' : 'danger'">
                {{ latestRequest.uidKnown ? $t('diagnostic.uidKnown') : $t('diagnostic.uidUnknown') }}
              </van-tag>
            </van-row>
          </div>
          <van-empty v-else image="search" :description="$t('onboarding.verify.empty')" />

          <van-notice-bar v-if="unknownRequests.length > 0" wrapable :scrollable="false"
            color="var(--van-warning-color)" background="color-mix(in srgb, var(--van-warning-color) 10%, transparent)"
            :text="$t('onboarding.verify.unknownUidTip')">
            <template #left-icon>
              <i class="iconfont icon-warning notice-icon" />
            </template>
          </van-notice-bar>
          <van-cell-group v-if="unknownRequests.length > 0" inset>
            <van-cell :title="$t('onboarding.verify.unknownUid')" :label="unknownUidList" />
            <van-cell :title="$t('onboarding.verify.currentUid')" :value="commonStore.uid || '--'" is-link
              @click="copyText(commonStore.uid, $t('onboarding.verify.uidCopied'))">
              <template #right-icon>
                <van-icon class="iconfont icon-arrow van-cell__right-icon" />
              </template>
            </van-cell>
          </van-cell-group>

          <div v-if="!received" class="hint wait-hint">{{ $t('onboarding.verify.waiting') }}</div>
        </div>

        <!-- 4. 第一条 Mock -->
        <div v-else class="step-panel">
          <van-row class="step-head" align="center" :wrap="false">
            <i class="iconfont step-icon" :class="mockHit ? 'icon-check' : 'icon-mock'"
              :style="{ color: mockHit ? 'var(--van-success-color)' : 'var(--van-primary-color)' }" />
            <span>{{ $t('onboarding.mock.title') }}</span>
          </van-row>
          <div class="step-desc">{{ $t('onboarding.mock.desc') }}</div>

          <van-cell-group inset>
            <van-field v-model="ruleName" :label="$t('onboarding.mock.ruleName')" label-width="6.9em"
              :disabled="mockCreated" />
            <van-field v-model="mockPath" :label="$t('onboarding.mock.path')" label-width="6.9em"
              placeholder="/api/demo" :disabled="mockCreated" />
          </van-cell-group>
          <div class="body-label">{{ $t('onboarding.mock.body') }}</div>
          <textarea v-model="responseBody" class="json-editor mono" spellcheck="false"
            :disabled="mockCreated"></textarea>

          <van-row class="step-actions" align="center" :wrap="false">
            <van-button type="primary" size="small" :loading="creating" :disabled="mockCreated" @click="createMock">
              {{ creating ? $t('onboarding.mock.creating') : $t('onboarding.mock.create') }}
            </van-button>
            <van-button v-if="latestRequest && !mockCreated" plain size="small" @click="applyLatestRequest">
              {{ $t('onboarding.mock.useLatest') }}
            </van-button>
            <van-tag v-if="mockCreated" type="success">{{ $t('onboarding.mock.created') }}</van-tag>
          </van-row>

          <template v-if="mockCreated">
            <van-notice-bar v-if="mockHit" wrapable :scrollable="false" color="var(--van-success-color)"
              background="color-mix(in srgb, var(--van-success-color) 8%, transparent)"
              :text="$t('onboarding.mock.hit')">
              <template #left-icon>
                <i class="iconfont icon-check notice-icon" />
              </template>
            </van-notice-bar>
            <van-notice-bar v-else wrapable :scrollable="false" color="var(--van-primary-color)"
              background="color-mix(in srgb, var(--van-primary-color) 8%, transparent)"
              :text="$t('onboarding.mock.testing')">
              <template #left-icon>
                <i class="iconfont icon-refresh notice-icon" />
              </template>
            </van-notice-bar>

            <div class="body-label">{{ $t('onboarding.mock.curlTip') }}</div>
            <pre class="snippet">{{ mockCurl }}</pre>
            <van-button plain type="primary" size="mini"
              @click="copyText(mockCurl, $t('onboarding.client.snippetCopied'))">
              {{ $t('common.copy') }}
            </van-button>
          </template>
        </div>
      </OverlayScrollbarsComponent>

      <van-row class="onboarding-foot" justify="space-between" align="center" :wrap="false">
        <van-button plain size="small" @click="finish">{{ $t('onboarding.skip') }}</van-button>
        <div class="foot-right">
          <van-button v-if="step > 0" plain size="small" style="margin-right: 10px;" @click="step--">
            {{ $t('onboarding.prev') }}
          </van-button>
          <van-button v-if="step < 3" type="primary" size="small" @click="step++">
            {{ $t('onboarding.next') }}
          </van-button>
          <van-button v-else type="primary" size="small" @click="finish">
            {{ $t('onboarding.finish') }}
          </van-button>
        </div>
      </van-row>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { ProxyMock, saveMockRecord, saveMockRule } from '@shared'
import { API_URL } from '@shared/api.const'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import QrcodeVue from 'qrcode.vue'
import { showNotify } from 'vant'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { copyToClipboard } from '../../common/clipboard'
import { formatUptime } from '../../common/format'
import { scrollOptions } from '../../common/scroll'
import { useHealth } from '../../common/useHealth'
import { CommonStore } from '../../store'
import SnippetAce from './SnippetAce.vue'
import { buildSnippets } from './snippets'

const commonStore = CommonStore()
// 桌面端顶部 32px 是 App.vue 的拖拽条与系统窗口控制件，卡片上移会压到它们上面，只有 Web 端不需要让位
const isWeb = window.isWeb
const router = useRouter()
const { t } = useI18n()

const step = ref(0)
const { health, healthLoading, refreshHealth } = useHealth(2000)
const targetHost = ref('https://api.example.com')
const snippetIndex = ref(0)
const ruleName = ref('接入向导示例')
const mockPath = ref('/api/demo')
const responseBody = ref(JSON.stringify({ code: 0, message: 'hello from AppApiProxy', data: { uid: 'demo' } }, null, 2))
const creating = ref(false)
const mockCreated = ref(false)

const config = computed(() => commonStore.serverConfig ?? ({} as any))
const proxyBaseUrl = computed(() => {
  const { protocol, ip, port } = config.value
  if (!protocol || port == null) return ''
  return `${protocol}://${ip || '127.0.0.1'}:${port}${API_URL.Proxy}`
})
const snippets = computed(() => buildSnippets({
  proxyUrl: proxyBaseUrl.value,
  targetHost: targetHost.value,
  uid: commonStore.uid,
  path: mockPath.value || '/',
}))
const activeSnippet = computed(() => snippets.value[Math.min(snippetIndex.value, snippets.value.length - 1)])
const latestRequest = computed(() => health.value?.recentRequests?.[0] ?? null)
const unknownRequests = computed(() => health.value?.unknownUidRequests ?? [])
const unknownUidList = computed(() => unknownRequests.value
  .slice(0, 3)
  .map(it => `${it.method} ${it.url} (${it.uid || 'empty'})`)
  .join(' / '))
const received = computed(() => (health.value?.recentRequests?.length ?? 0) > 0)
const mockHit = computed(() => mockCreated.value
  && (health.value?.recentRequests ?? []).some(it => it.mockHit))
const mockCurl = computed(() => buildSnippets({
  proxyUrl: proxyBaseUrl.value,
  targetHost: targetHost.value,
  uid: commonStore.uid,
  path: mockPath.value || '/',
})[0].code)

async function copyText(text: string, message: string) {
  if (!text) return
  try {
    await copyToClipboard(text)
    showNotify({ message, type: 'success', duration: 800 })
  } catch (err) {
    showNotify({ message: t('common.copyFailed'), type: 'danger', duration: 1200 })
  }
}

function applyLatestRequest() {
  const request = latestRequest.value
  if (request == null) return
  mockPath.value = request.url
}

async function createMock() {
  let parsed: any
  try {
    parsed = JSON.parse(responseBody.value)
  } catch (err) {
    showNotify({ message: t('onboarding.mock.invalidJson'), type: 'warning', duration: 1200 })
    return
  }
  const path = mockPath.value.trim()
  if (!path.startsWith('/')) {
    showNotify({ message: t('onboarding.mock.invalidPath'), type: 'warning', duration: 1000 })
    return
  }

  creating.value = true
  try {
    const rule = new ProxyMock.MockRule()
    rule.name = ruleName.value.trim() || 'onboarding'
    rule.desc = 'created by onboarding'
    rule.isMock = true
    const ruleId = await saveMockRule(rule)
    if (!ruleId) throw new Error('missing rule id')

    const record: ProxyMock.MockRecord = {
      id: null,
      ruleId,
      name: `GET ${path}`,
      url: path,
      response: {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(parsed, null, 2),
        bodyType: 'json',
        delayMs: 0,
      },
      variants: [],
      activeVariantId: null,
      createdAt: 0,
      updatedAt: 0,
    }
    await saveMockRecord(record)
    mockCreated.value = true
    showNotify({ message: t('onboarding.mock.created'), type: 'success', duration: 1000 })
    await refreshHealth()
  } catch (err) {
    showNotify({ message: t('onboarding.mock.createFailed'), type: 'danger', duration: 1200 })
  } finally {
    creating.value = false
  }
}

async function finish() {
  await commonStore.markOnboarded()
  router.replace('/proxy')
}
</script>

<style scoped>
.onboarding-head {
  flex: none;
  margin-bottom: var(--app-sp-2xl);
}

.onboarding-title {
  gap: var(--app-sp-lg);
  margin-bottom: var(--app-sp-xl);
  font-size: var(--van-font-size-lg);
  font-weight: 600;
}

.onboarding-logo {
  /* 写死 22px 不随字号缩放；1.7 档在默认字号（md=13px）下即 22.1px */
  font-size: calc(var(--van-font-size-md) * 1.7);
  color: var(--van-primary-color);
}

.onboarding-subtitle {
  margin-left: auto;
  text-align: right;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  font-weight: normal;
}

.onboarding-body {
  flex: 1 1 auto;
  min-height: 0;
  padding-right: var(--app-sp-sm);
}

/* 视口默认按内容撑高，保持步骤面板按滚动区高度铺满的原有布局 */
.onboarding-body :deep([data-overlayscrollbars-padding]),
.onboarding-body :deep([data-overlayscrollbars-viewport]) {
  height: 100%;
}

.step-panel {
  padding-top: var(--app-sp-sm);
}

.step-head {
  gap: var(--app-sp-md);
  margin-bottom: var(--app-sp-sm);
  font-size: var(--van-font-size-lg);
  font-weight: 600;
}

.step-icon {
  /* 写死 20px；1.5 档在默认字号下 19.5px */
  font-size: calc(var(--van-font-size-md) * 1.5);
  line-height: 1;
}

.notice-icon {
  font-size: var(--van-font-size-md);
}

.step-desc {
  margin-bottom: var(--app-sp-2xl);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  line-height: 1.6;
}

.step-actions {
  gap: var(--app-sp-xl);
  margin-top: var(--app-sp-2xl);
}

/* 验证请求的刷新收进标题行右侧，与诊断中心的刷新按钮同款；底部只留等待提示 */
.step-refresh {
  margin-left: auto;
}

.wait-hint {
  margin-top: var(--app-sp-2xl);
}

/* 步骤 3「等待请求…」：全局 .hint 读 --van-text-color-3，暗色实测 #4d4d4d 压在 #1c1c1e 上只剩 2.01。
   照 R4C-09 导出说明的先例只在本站点降到 -2；.hint 全站十几处要不要整体提一档仍是未裁决项，不动 global。 */
.hint {
  color: var(--van-text-color-2);
}

.proxy-address,
.register-url {
  margin-top: var(--app-sp-lg);
  padding: var(--app-sp-lg) var(--app-sp-xl);
  border-radius: var(--app-radius-md);
  background-color: var(--app-panel-tint);
  font-size: var(--van-font-size-sm);
  word-break: break-all;
  cursor: pointer;
}

.register-url {
  margin-top: var(--app-sp-xl);
  width: 100%;
  box-sizing: border-box;
  text-align: center;
}

.client-grid {
  gap: var(--app-sp-3xl);
}

.client-col {
  flex: 1 1 320px;
  min-width: 280px;
}

.qr-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 0 0 220px;
}

.col-title {
  margin: var(--app-sp-md) 0;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

@media (min-width: 720px) {
  .client-step {
    height: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
  }

  .client-step .client-grid {
    flex: 1 1 auto;
    min-height: 0;
    align-items: stretch;
    flex-wrap: nowrap;
  }

  .client-step .client-col {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .client-step .qr-col {
    justify-content: flex-start;
  }

  .client-step .van-tabs {
    flex: none;
  }

  .client-step>.van-notice-bar {
    flex: none;
    margin-top: var(--app-sp-lg);
  }
}

.snippet-bar {
  gap: var(--app-sp-md);
  margin-bottom: var(--app-sp-sm);
}

.snippet-label {
  margin: 0;
}

.snippet-tabs {
  flex: 1 1 auto;
  min-width: 0;
}

.snippet-copy {
  margin-left: auto;
}

.snippet {
  position: relative;
  box-sizing: border-box;
  margin: 0 0 var(--app-sp-lg);
  height: 160px;
  padding: var(--app-sp-md) 0 var(--app-sp-md) var(--app-sp-md);
  overflow: hidden;
  border-radius: var(--app-radius-md);
  /* Ace 那侧刻意保持透明、底色由本容器给（见 SnippetAce），所以这一档必须与 Ace 暗主题自带的 #282c34 同调：
     原先的 gray-2 在暗色是 #646566 中灰，语法色实测只剩 1.9~2.3；tint 后标识符 10.9、关键字与字符串 4.8~5.7。 */
  background-color: var(--app-panel-tint);
}

/* 步骤 4 的 curl 片段：下面的 @media 覆盖只命中 .client-step（步骤 1），这里的 pre 会退回固定 160px
   并把超出的命令直接裁掉、连滚动条都没有，改成随字号的上限 + 内部滚动换行 */
pre.snippet {
  height: auto;
  max-height: calc(var(--van-font-size-md) * 11.5);
  padding-right: var(--app-sp-md);
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.snippet :deep(.ace_scroller) {
  overscroll-behavior: contain;
}

@media (min-width: 720px) {
  .client-step .snippet {
    flex: 1 1 0;
    height: auto;
    min-height: 0;
    box-sizing: border-box;
  }
}

.latest-request {
  margin: var(--app-sp-xl) 0;
  padding: var(--app-sp-xl) var(--app-sp-2xl);
  border-radius: var(--van-radius-md);
  background-color: var(--app-panel-tint);
}

.latest-line {
  gap: var(--app-sp-lg);
}

.latest-url {
  word-break: break-all;
}

.latest-meta {
  gap: var(--app-sp-2xl);
  margin-top: var(--app-sp-md);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.body-label {
  margin: var(--app-sp-xl) 0 var(--app-sp-md);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.json-editor {
  width: 100%;
  /* 高度与字号挂钩：原来的 150px 在字号 10 下只能看到两行 JSON */
  height: calc(var(--van-font-size-md) * 11.5);
  padding: var(--app-sp-md);
  box-sizing: border-box;
  border: 1px solid var(--van-border-color);
  border-radius: var(--app-radius-md);
  background-color: var(--van-gray-1);
  color: var(--van-text-color);
  /* 与所在页其他正文同级，不再用全站最小的 xs */
  font-size: var(--van-font-size-sm);
  line-height: 1.6;
  resize: vertical;
}

.onboarding-foot {
  position: relative;
  flex: none;
  margin-top: var(--app-sp-3xl);
  padding-top: var(--app-sp-2xl);
}

/* 底部操作区上边界与 Vant 单元格分割线同款：1px 经 scaleY(.5) 落在视觉 0.5px */
.onboarding-foot::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  border-top: 1px solid var(--van-border-color);
  transform: scaleY(.5);
  transform-origin: 0 0;
  pointer-events: none;
  content: '';
}
</style>
