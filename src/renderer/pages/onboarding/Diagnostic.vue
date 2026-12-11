<template>
  <div class="page-container" :style="{ paddingTop: isWeb ? '24px' : 'calc(24px + 32px)' }">
    <div class="card-container">
      <van-row class="diagnostic-head" justify="space-between" :wrap="false">
        <div class="head-left">
          <i class="iconfont icon-arrow-left head-icon" @click="goBack" />
          <div>
            <div class="head-title">{{ $t('diagnostic.title') }}</div>
            <div class="head-desc">{{ $t('diagnostic.desc') }}</div>
          </div>
        </div>
        <van-row class="head-actions" align="center" :wrap="false">
          <van-button class="btn-icon-only" plain size="small" :loading="healthLoading"
            v-tip="$t('diagnostic.refresh')" :aria-label="$t('diagnostic.refresh')" @click="refreshHealth(true)">
            <template #icon>
              <van-icon class="iconfont icon-refresh" />
            </template>
          </van-button>
          <van-button class="btn-icon-only" plain type="primary" size="small" v-tip="$t('diagnostic.report')"
            :aria-label="$t('diagnostic.report')" @click="copyReport">
            <template #icon>
              <van-icon class="iconfont icon-copy" />
            </template>
          </van-button>
          <van-button class="btn-icon-only" plain type="primary" size="small" v-tip="$t('diagnostic.reportMarkdown')"
            :aria-label="$t('diagnostic.reportMarkdown')" @click="copyMarkdownReport">
            <template #icon>
              <van-icon class="iconfont icon-edit" />
            </template>
          </van-button>
        </van-row>
      </van-row>

      <OverlayScrollbarsComponent class="diagnostic-body" :options="scrollOptions" defer>
        <van-cell-group inset>
          <van-cell :title="$t('onboarding.service.status')" :value="health?.ok ? $t('onboarding.service.running') : '--'">
            <template #icon>
              <i class="iconfont icon-check status-icon" :style="{ color: health?.ok ? 'var(--van-success-color)' : 'var(--van-gray-5)' }" />
            </template>
          </van-cell>
          <van-cell :title="$t('diagnostic.address')"
            :value="address" />
          <van-cell :title="$t('diagnostic.clients')"
            :value="health == null ? '--' : `${health.clients.viewers} / ${health.clients.devices}`"
            :label="`${$t('diagnostic.viewers')} / ${$t('diagnostic.devices')}`" />
          <van-cell :title="$t('diagnostic.activeMocks')" :value="health?.activeMockRules ?? '--'" />
          <van-cell :title="$t('diagnostic.uptime')" :value="formatUptime(health?.uptimeSec)" />
        </van-cell-group>

        <van-cell-group inset :title="$t('diagnostic.unknownUid')">
          <van-cell v-for="item in unknownRequests" :key="`${item.sessionId}-${item.at}`"
            class="diagnostic-cell"
            :label="`UID: ${item.uid || '(empty)'} | ${item.host || '--'} | ${formatTime(item.at)}`">
            <template #title>
              <span class="truncate" v-tip="`${item.method} ${item.url}`">{{ item.method }} {{ item.url }}</span>
            </template>
            <template #value>
              <van-tag type="danger">{{ $t('diagnostic.uidUnknown') }}</van-tag>
            </template>
          </van-cell>
          <van-cell v-if="unknownRequests.length === 0" :title="$t('diagnostic.unknownUidEmpty')" />
        </van-cell-group>

        <van-cell-group inset :title="$t('diagnostic.errors')">
          <van-cell v-for="(item, index) in recentErrors" :key="`${item.at}-${index}`"
            class="diagnostic-cell"
            :label="`UID: ${item.uid || '(empty)'} | ${item.url || '--'} | ${formatTime(item.at)}`">
            <template #title>
              <span class="truncate" v-tip="item.error">{{ item.error }}</span>
            </template>
          </van-cell>
          <van-cell v-if="recentErrors.length === 0" :title="$t('diagnostic.errorsEmpty')" />
        </van-cell-group>

        <van-cell-group inset :title="$t('diagnostic.requests')">
          <van-cell v-for="item in recentRequests" :key="`${item.sessionId}-${item.at}`"
            class="diagnostic-cell"
            :label="`UID: ${item.uid || '(empty)'} | ${item.host || '--'} | ${formatTime(item.at)}`">
            <template #title>
              <span class="truncate" v-tip="`${item.method} ${item.url}`">{{ item.method }} {{ item.url }}</span>
            </template>
            <template #value>
              <van-tag v-if="item.mockHit" type="success" style="margin-right: 4px;">{{ $t('diagnostic.mockHit') }}</van-tag>
              <van-tag :type="item.uidKnown ? 'primary' : 'danger'">
                {{ item.uidKnown ? $t('diagnostic.uidKnown') : $t('diagnostic.uidUnknown') }}
              </van-tag>
            </template>
          </van-cell>
          <van-cell v-if="recentRequests.length === 0" :title="$t('diagnostic.requestsEmpty')" />
        </van-cell-group>

        <van-cell-group inset :title="$t('diagnostic.target')">
          <van-field v-model="target" :placeholder="$t('diagnostic.targetPlaceholder')" clearable
            @keyup.enter="runDiagnose">
            <template #button>
              <van-button size="small" type="primary" :loading="diagnosing" @click="runDiagnose">
                {{ diagnosing ? $t('diagnostic.diagnosing') : $t('diagnostic.start') }}
              </van-button>
            </template>
          </van-field>
        </van-cell-group>

        <div v-if="result" class="diagnose-result">
          <van-row class="result-head" align="center" :wrap="false">
            <van-tag :type="result.ok ? 'success' : 'danger'">
              {{ result.ok ? $t('diagnostic.reachable') : $t('diagnostic.unreachable') }}
            </van-tag>
            <span class="result-target mono">{{ result.target }}</span>
          </van-row>
          <div v-for="step in result.steps" :key="step.step" class="result-step">
            <van-tag :type="step.ok ? 'success' : 'danger'" plain>{{ $t(`diagnostic.step.${step.step}`) }}</van-tag>
            <span class="step-ms">{{ step.ms }}ms</span>
            <span class="step-detail" :title="step.ok ? undefined : step.detail">
              {{ step.ok
                ? step.detail || (step.statusCode == null ? '' : `HTTP ${step.statusCode}`)
                : stepHint(step) }}
            </span>
          </div>
        </div>
      </OverlayScrollbarsComponent>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { Diagnostic, diagnose, diagnosticHintOf } from '@shared'
import { maskUrlTokens } from '@shared/url'
import { OverlayScrollbarsComponent } from 'overlayscrollbars-vue'
import { showNotify } from 'vant'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useHealth } from '../../common/useHealth'
import { scrollOptions } from '../../common/scroll'
import { formatUptime } from '../../common/format'
import { copyToClipboard } from '../../common/clipboard'
import { CommonStore } from '../../store'

const commonStore = CommonStore()
// 桌面端顶部 32px 是 App.vue 的拖拽条与系统窗口控制件，卡片上移会压到它们上面，只有 Web 端不需要让位
const isWeb = window.isWeb
const router = useRouter()
const { t } = useI18n()

const { health, healthLoading, refreshHealth } = useHealth(3000)
const target = ref('')
const diagnosing = ref(false)
const result = ref<Diagnostic.DiagnoseResult>(null)

const address = computed(() => {
  const { protocol, ip, port } = commonStore.serverConfig ?? ({} as any)
  if (!protocol || port == null) return '--'
  return `${protocol}://${ip || '127.0.0.1'}:${port}`
})
const unknownRequests = computed(() => health.value?.unknownUidRequests ?? [])
const recentErrors = computed(() => health.value?.errors ?? [])
const recentRequests = computed(() => health.value?.recentRequests ?? [])

async function runDiagnose() {
  const value = target.value.trim()
  if (!value) {
    showNotify({ message: t('diagnostic.emptyTarget'), type: 'warning', duration: 1000 })
    return
  }
  diagnosing.value = true
  try {
    result.value = await diagnose(value)
  } catch (err) {
    result.value = null
  } finally {
    diagnosing.value = false
  }
}

function maskUid(uid?: string) {
  if (!uid) return '(empty)'
  if (uid.length <= 6) return `${uid.slice(0, 2)}***`
  return `${uid.slice(0, 4)}***${uid.slice(-2)}`
}

// 失败步骤给「可读原因 + 下一步动作」，原始错误留在悬停提示里供排查
function stepHint(step: Diagnostic.DiagnoseStep) {
  const kind = diagnosticHintOf(step.detail)
  return `${t(`diagnostic.hint.${kind}.title`)} — ${t(`diagnostic.hint.${kind}.action`)}`
}

function formatTime(at?: number) {
  if (at == null) return '--'
  const date = new Date(at)
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`
}

function buildReport() {
  const info = health.value
  const diag = result.value
  return {
    generatedAt: new Date().toISOString(),
    app: {
      version: info?.version,
      protocol: info?.protocol ?? commonStore.serverConfig?.protocol,
      ip: info?.ip ?? commonStore.serverConfig?.ip,
      port: info?.port ?? commonStore.serverConfig?.port,
      uptimeSec: info?.uptimeSec,
    },
    clients: info?.clients,
    activeMockRules: info?.activeMockRules,
    unknownUidRequests: (info?.unknownUidRequests ?? []).map(it => ({
      ...it, uid: maskUid(it.uid), url: maskUrlTokens(it.url),
    })),
    recentRequests: (info?.recentRequests ?? []).map(it => ({
      ...it, uid: maskUid(it.uid), url: maskUrlTokens(it.url),
    })),
    errors: (info?.errors ?? []).map(it => ({
      ...it, uid: maskUid(it.uid), url: maskUrlTokens(it.url), error: maskUrlTokens(it.error),
    })),
    // 诊断目标与请求一样可能带 query 令牌，报告里统一脱敏
    diagnose: diag == null ? null : { ...diag, target: maskUrlTokens(diag.target) },
  }
}

async function copyReport() {
  const text = JSON.stringify(buildReport(), null, 2)
  try {
    await copyToClipboard(text)
    showNotify({ message: t('diagnostic.reportCopied'), type: 'success', duration: 1000 })
  } catch (err) {
    showNotify({ message: t('diagnostic.reportFailed'), type: 'danger', duration: 1200 })
  }
}

// 群聊/Issue 里比 JSON 更好贴：概览用列表，三类缓冲用条目，诊断结果逐层展开
function buildMarkdownReport(): string {
  const report = buildReport()
  const lines: string[] = [
    `# ${t('diagnostic.title')}`,
    '',
    `- ${t('diagnostic.reportGeneratedAt')}: ${report.generatedAt}`,
    `- ${t('diagnostic.reportVersion')}: ${report.app.version ?? '--'}`,
    `- ${t('diagnostic.address')}: ${report.app.protocol ?? '--'}://${report.app.ip ?? '127.0.0.1'}:${report.app.port ?? '--'}`,
    `- ${t('diagnostic.uptime')}: ${formatUptime(report.app.uptimeSec)}`,
    `- ${t('diagnostic.clients')}: ${report.clients?.viewers ?? 0} / ${report.clients?.devices ?? 0}`,
    `- ${t('diagnostic.activeMocks')}: ${report.activeMockRules ?? '--'}`,
    '',
  ]

  const section = (title: string, items: string[], empty: string) => {
    lines.push(`## ${title}`, '')
    lines.push(...(items.length > 0 ? items : [empty]), '')
  }

  section(t('diagnostic.unknownUid'), report.unknownUidRequests.map(it =>
    `- ${formatTime(it.at)} \`${it.method}\` ${it.url} (UID: ${it.uid}, ${it.host || '--'})`), t('diagnostic.unknownUidEmpty'))
  section(t('diagnostic.requests'), report.recentRequests.map(it =>
    `- ${formatTime(it.at)} \`${it.method}\` ${it.url} (UID: ${it.uid}, ${it.host || '--'}, ${it.uidKnown ? t('diagnostic.uidKnown') : t('diagnostic.uidUnknown')})`),
  t('diagnostic.requestsEmpty'))
  section(t('diagnostic.errors'), report.errors.map(it =>
    `- ${formatTime(it.at)} ${it.error} (UID: ${it.uid}, ${it.url || '--'})`), t('diagnostic.errorsEmpty'))

  lines.push(`## ${t('diagnostic.target')}`, '')
  if (report.diagnose == null) {
    lines.push('--')
  } else {
    lines.push(`- ${report.diagnose.target}: ${report.diagnose.ok ? t('diagnostic.reachable') : t('diagnostic.unreachable')}`)
    for (const step of report.diagnose.steps ?? []) {
      const detail = step.ok ? (step.detail || (step.statusCode == null ? '' : `HTTP ${step.statusCode}`)) : stepHint(step)
      lines.push(`  - ${t(`diagnostic.step.${step.step}`)}: ${step.ok ? t('diagnostic.reachable') : t('diagnostic.unreachable')} (${step.ms}ms) ${detail}`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function copyMarkdownReport() {
  try {
    await copyToClipboard(buildMarkdownReport())
    showNotify({ message: t('diagnostic.reportMarkdownCopied'), type: 'success', duration: 1000 })
  } catch (err) {
    showNotify({ message: t('diagnostic.reportFailed'), type: 'danger', duration: 1200 })
  }
}

function goBack() {
  router.replace('/proxy')
}
</script>

<style scoped>
.diagnostic-body {
  flex: 1 1 auto;
  min-height: 0;
  padding-right: var(--app-sp-sm);
}

.diagnostic-head {
  flex: none;
  align-items: flex-start;
  gap: var(--app-sp-xl);
  margin-bottom: var(--app-sp-lg);
}

.head-left {
  display: flex;
  align-items: flex-start;
  gap: var(--app-sp-lg);
}

.head-icon {
  margin-top: var(--app-sp-sm);
  font-size: var(--van-font-size-lg);
  cursor: pointer;
}

.status-icon {
  margin-right: var(--app-sp-md);
  font-size: var(--van-font-size-md);
}

.head-title {
  font-size: var(--van-font-size-lg);
  font-weight: 600;
}

.head-desc {
  margin-top: var(--app-sp-sm);
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

/* 长内容单元格（URL / 错误信息）：标题可缩，避免不可断的 URL 横向溢出压到右侧 tag */
.diagnostic-cell :deep(.van-cell__title) {
  flex: 1 1 0;
  min-width: 0;
}

.diagnose-result {
  margin-top: var(--app-sp-2xl);
  padding: var(--app-sp-xl) var(--app-sp-2xl);
  border-radius: var(--van-radius-md);
  background-color: var(--app-panel-tint);
}

.result-head {
  gap: var(--app-sp-lg);
  margin-bottom: var(--app-sp-lg);
}

.result-target {
  font-size: var(--van-font-size-sm);
  word-break: break-all;
}

.result-step {
  display: flex;
  align-items: baseline;
  gap: var(--app-sp-lg);
  padding: var(--app-sp-xs) 0;
  font-size: var(--van-font-size-sm);
}

.step-ms {
  /* 洼地面上的读数与页头说明同档：暗色实测 2.93；用 --van-text-color-3 会掉到 1.7 档，且暗色禁用 -3 是全站已裁决的口径 */
  color: var(--van-text-color-2);
  min-width: calc(var(--van-font-size-sm) * 4.7);
}

.step-detail {
  color: var(--van-text-color-2);
  word-break: break-all;
}
</style>
