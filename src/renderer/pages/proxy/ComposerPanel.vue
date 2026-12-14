<template>
  <van-popup :show="show" position="right" class="composer-popup" @update:show="onShowChange">
    <div class="composer-head" :style="{ paddingTop: isWeb ? '0' : 'calc(6px + var(--app-sp-md))' }">
      <van-nav-bar :title="$t('composer.title')" :border="false">
        <template #right>
          <div class="composer-head-actions">
            <van-icon class="iconfont icon-import icon-action action-glyph" v-tip="$t('curl.importAction')"
              @click="openImport" />
            <van-icon class="iconfont icon-export icon-action action-glyph"
              :class="{ 'action-glyph--disabled': url.trim() === '' }" v-tip="$t('curl.exportAction')"
              @click="openExport" />
            <van-icon name="cross" class="icon-action action-glyph" @click="close" />
          </div>
        </template>
      </van-nav-bar>
    </div>

    <div class="composer-scroll">
      <van-notice-bar v-if="prefill != null" class="composer-prefill" left-icon="info-o" wrapable
        :scrollable="false" :text="$t('composer.prefillHint')" />
      <!-- 提示统一收在内容顶部，页面底部不再单独留一条提示区 -->
      <van-notice-bar v-if="errorText" class="composer-error" type="danger" left-icon="warning-o" wrapable
        :scrollable="false" :text="errorText" />

      <van-cell-group inset class="composer-target">
        <!-- 方法与 URL 共用一行标准 field：行高、内边距、下划线都交给 Vant -->
        <van-field class="composer-target-field" :label="$t('composer.method')" label-width="4.5em" center>
          <template #input>
            <div class="target-input">
              <mini-select v-model="method" class="composer-method-select" :options="methodOptions"
                :disabled="sending" />
              <van-field v-model="url" class="composer-url" :border="false"
                :placeholder="$t('composer.urlPlaceholder')" :disabled="sending">
                <template #right-icon>
                  <!-- 发送入口就钉在 path 行末，与同排图标共用 icon-action 的热区与悬停底色 -->
                  <van-loading v-if="sending" type="spinner" size="var(--app-glyph-size)"
                    color="var(--van-primary-color)" />
                  <van-icon v-else class="iconfont icon-send icon-action action-glyph action-glyph--primary"
                    v-tip="$t('composer.send')" @click="send" />
                </template>
              </van-field>
            </div>
          </template>
        </van-field>

        <!-- 投递模式紧跟请求行：先定怎么发，再填参数 -->
        <van-field class="composer-mode" :label="$t('composer.mode')" label-width="4.5em">
          <template #input>
            <div class="mode-input">
              <van-radio-group v-model="mode" direction="horizontal" :disabled="sending">
                <van-radio name="proxy">{{ $t('composer.modeProxy') }}</van-radio>
                <van-radio name="upstream">{{ $t('composer.modeUpstream') }}</van-radio>
              </van-radio-group>
              <!-- 说明与选项同一行，右贴边；窄屏放不下时省略，全文交给悬浮提示 -->
              <span class="mode-hint truncate"
                v-tip="mode === 'proxy' ? $t('composer.modeProxyHint') : $t('composer.modeUpstreamHint')">
                {{ mode === 'proxy' ? $t('composer.modeProxyHint') : $t('composer.modeUpstreamHint') }}
              </span>
            </div>
          </template>
        </van-field>
      </van-cell-group>

      <van-cell-group inset class="composer-tabs-group">
        <van-tabs v-model:active="activeTab" class="composer-tabs" shrink>
          <!-- 新增行入口收进行末：目标随当前页签变化，Body 非表单模式时隐藏 -->
          <template #nav-right>
            <van-row v-if="canAddRow" class="composer-add-bar" align="center" :wrap="false">
              <van-icon class="iconfont icon-plus icon-action action-glyph composer-add-icon"
                :class="sending ? 'action-glyph--disabled' : 'action-glyph--primary'"
                v-tip="addRowLabel" @click="onAddRow" />
            </van-row>
          </template>

          <van-tab :title="$t('composer.tabParams')" name="params">
            <div class="composer-pane">
              <section v-if="params.length > 0" class="section-card composer-list">
                <div v-for="row in params" :key="row.id" class="kv-row">
                  <van-field v-model="row.key" class="control-field kv-key" placeholder="key" :disabled="sending" />
                  <span class="kv-sep">=</span>
                  <van-field v-model="row.value" class="control-field kv-value" placeholder="value" :disabled="sending" />
                  <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
                    @click="removeParam(row)" />
                </div>
              </section>
              <van-empty v-else class="composer-state" image="search" :description="$t('composer.empty')" />
            </div>
          </van-tab>

          <van-tab :title="$t('composer.tabHeaders')" name="headers">
            <div class="composer-pane">
              <section v-if="headers.length > 0" class="section-card composer-list">
                <div v-for="row in headers" :key="row.id" class="kv-row">
                  <van-checkbox v-model="row.enabled" class="kv-check" :disabled="sending" />
                  <van-field v-model="row.key" class="control-field kv-key" placeholder="Header" :disabled="sending" />
                  <span class="kv-sep">:</span>
                  <van-field v-model="row.value" class="control-field kv-value" placeholder="value" :disabled="sending" />
                  <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
                    @click="removeHeader(row)" />
                </div>
              </section>
              <van-empty v-else class="composer-state" image="search" :description="$t('composer.empty')" />
            </div>
          </van-tab>

          <van-tab :title="$t('composer.tabBody')" name="body">
            <div class="composer-pane">
              <van-radio-group v-model="bodyKind" direction="horizontal" class="body-kinds" :disabled="sending">
                <van-radio name="none">{{ $t('composer.bodyNone') }}</van-radio>
                <van-radio name="json">{{ $t('composer.bodyJson') }}</van-radio>
                <van-radio name="text">{{ $t('composer.bodyText') }}</van-radio>
                <van-radio name="formUrlencoded">{{ $t('composer.bodyForm') }}</van-radio>
              </van-radio-group>

              <section v-if="bodyKind === 'formUrlencoded'" class="section-card composer-list">
                <div v-for="row in formFields" :key="row.id" class="kv-row">
                  <van-field v-model="row.key" class="control-field kv-key" placeholder="field" :disabled="sending" />
                  <span class="kv-sep">=</span>
                  <van-field v-model="row.value" class="control-field kv-value" placeholder="value" :disabled="sending" />
                  <van-icon class="iconfont icon-delete icon-action action-glyph action-glyph--danger"
                    @click="removeField(row)" />
                </div>
              </section>
              <vue-ace-editor v-else-if="bodyKind === 'json' || bodyKind === 'text'" v-model:data="bodyText"
                :lang="bodyKind === 'json' ? 'json' : 'text'" :read-only="sending" :max-lines="14" />
              <van-empty v-else class="composer-state" image="search" :description="$t('composer.bodyNone')" />
            </div>
          </van-tab>
        </van-tabs>
      </van-cell-group>
    </div>

    <curl-dialog v-model:show="curlVisible" :mode="curlMode" :masked-command="curlMasked" :real-command="curlReal"
      @imported="applyImportedCurl" />
  </van-popup>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ProxyMock } from '@shared'
import { COMPOSER_MAX_BODY, type ComposerSendRequest, type ComposerSendResult } from '@shared/composer.models'
import { absoluteRequestUrl, buildCurl, recordBodyText, type CurlBody, type CurlParseSuccess } from '@shared/curl'
import {
  APPMOCK_INTERNAL_HEADERS, HOP_BY_HOP_HEADERS, MOCK_HOST_HEADER, MOCK_UID_HEADER, pickHeader,
} from '@shared/http-header'
import { sendComposerRequest } from '@shared/session.api'
import CurlDialog from './CurlDialog.vue'
import MiniSelect from '../components/MiniSelect.vue'
import VueAceEditor from '../components/VueAceEditor.vue'

const props = withDefaults(defineProps<{
  show: boolean
  prefill?: ProxyMock.ProxyRequestRecord | null
  uid?: string | null
  /** 重放入口带入的原记录 id；空白新建与普通预填为空 */
  replayOf?: string | null
}>(), { prefill: null, uid: null, replayOf: null })

const emit = defineEmits<{
  (event: 'update:show', value: boolean): void
  (event: 'sent', result: ComposerSendResult): void
}>()

interface KeyValueRow {
  id: number
  key: string
  value: string
  enabled: boolean
}

const { t } = useI18n()
const isWeb = window.isWeb

// 用户填的 Host 与内部头由服务端统一重写，预填时不把它们铺进表单
const SKIP_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS, 'host', 'content-length', MOCK_HOST_HEADER, MOCK_UID_HEADER,
  ...APPMOCK_INTERNAL_HEADERS,
].map(name => name.toLowerCase()))

let rowId = 0
function newRow(key = '', value = '', enabled = true): KeyValueRow {
  rowId += 1
  return { id: rowId, key, value, enabled }
}

// 请求方法固定为 HTTP 标准动词，不允许用户自由输入拼写错误的方法名
const methodOptions = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
  .map(value => ({ value, label: value }))

const activeTab = ref<'params' | 'headers' | 'body'>('params')
const method = ref('GET')
const url = ref('')
const params = ref<KeyValueRow[]>([])
const headers = ref<KeyValueRow[]>([])
const formFields = ref<KeyValueRow[]>([])
const bodyKind = ref<'none' | 'json' | 'text' | 'formUrlencoded'>('none')
const bodyText = ref('')
const mode = ref<'proxy' | 'upstream'>('upstream')
const sending = ref(false)
const errorText = ref('')
const curlVisible = ref(false)
const curlMode = ref<'export' | 'import'>('export')

const bodyBytes = computed(() => new TextEncoder().encode(bodyText.value).length)
// 导出默认打码，切换「显示真实值」时读同一份表单重新拼一遍
const curlMasked = computed(() => buildComposerCurl(true))
const curlReal = computed(() => buildComposerCurl(false))

function resetFromPrefill(): void {
  activeTab.value = 'params'
  params.value = []
  headers.value = []
  formFields.value = []
  bodyKind.value = 'none'
  bodyText.value = ''
  errorText.value = ''
  mode.value = 'upstream'
  method.value = 'GET'
  url.value = ''

  const record = props.prefill
  if (record == null) return

  const rawHeaders = (record.headers ?? {}) as Record<string, string | string[] | undefined>
  method.value = (record.method ?? 'GET').toUpperCase()
  url.value = absoluteRequestUrl(record.url ?? '', rawHeaders)
  // 回放命中的请求默认继续走代理，未命中过的请求默认直连上游
  mode.value = record.isMock ? 'proxy' : 'upstream'

  try {
    const parsed = new URL(url.value)
    for (const [key, value] of parsed.searchParams) params.value.push(newRow(key, value))
  } catch {
    // URL 不完整时 Param 页留空，由用户手动补
  }

  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase()
    if (value == null || SKIP_HEADERS.has(lower)) continue
    headers.value.push(newRow(key, Array.isArray(value) ? value.join(', ') : String(value)))
  }

  const contentType = String(pickHeader(rawHeaders, 'content-type') ?? '').toLowerCase()
  // requestData 只在 GET 上是查询参数；表单体只从非 GET 记录的表单字段还原
  if (contentType.includes('x-www-form-urlencoded') && record.requestData != null
    && method.value !== 'GET' && method.value !== 'HEAD') {
    bodyKind.value = 'formUrlencoded'
    for (const [key, value] of Object.entries(record.requestData as Record<string, unknown>)) {
      formFields.value.push(newRow(key, value == null ? '' : String(value)))
    }
    return
  }

  const text = recordBodyText(record.data)
  if (text !== '') {
    bodyKind.value = contentType.includes('json') ? 'json' : 'text'
    bodyText.value = text
  }
}

watch(() => props.show, visible => {
  if (visible) {
    resetFromPrefill()
    activeTab.value = 'params'
  }
}, { immediate: true })

// 行末「+」只在当前页签可增行时出现：Params/Headers 恒有，Body 仅在表单模式
const canAddRow = computed(() => activeTab.value !== 'body' || bodyKind.value === 'formUrlencoded')
const addRowLabel = computed(() => {
  if (activeTab.value === 'headers') return t('composer.addHeader')
  if (activeTab.value === 'body') return t('composer.addField')
  return t('composer.addParam')
})

function onAddRow(): void {
  if (sending.value) return
  if (activeTab.value === 'headers') addHeader()
  else if (activeTab.value === 'body') addField()
  else addParam()
}

function addParam(): void {
  params.value.push(newRow())
}

function removeParam(row: KeyValueRow): void {
  params.value = params.value.filter(item => item.id !== row.id)
}

function addHeader(): void {
  headers.value.push(newRow())
}

function removeHeader(row: KeyValueRow): void {
  headers.value = headers.value.filter(item => item.id !== row.id)
}

function addField(): void {
  formFields.value.push(newRow())
}

function removeField(row: KeyValueRow): void {
  formFields.value = formFields.value.filter(item => item.id !== row.id)
}

function mergedUrl(): string {
  const raw = url.value.trim()
  const active = params.value.filter(row => row.key.trim() !== '')
  if (active.length === 0) return raw
  try {
    const parsed = new URL(raw)
    parsed.search = ''
    for (const row of active) parsed.searchParams.append(row.key.trim(), row.value)
    return parsed.toString()
  } catch {
    return raw
  }
}

function requestBody(): ComposerSendRequest['body'] {
  if (bodyKind.value === 'none') return undefined
  if (bodyKind.value === 'formUrlencoded') {
    return {
      kind: 'formUrlencoded',
      fields: formFields.value
        .filter(row => row.key.trim() !== '')
        .map(row => [row.key.trim(), row.value] as [string, string]),
    }
  }
  if (bodyBytes.value > COMPOSER_MAX_BODY) throw new Error('M10-E04')
  return { kind: bodyKind.value, text: bodyText.value }
}

function composerCurlBody(): CurlBody | null {
  if (bodyKind.value === 'none') return null
  if (bodyKind.value === 'formUrlencoded') {
    const fields = new URLSearchParams()
    for (const row of formFields.value) {
      if (row.key.trim() === '') continue
      fields.append(row.key.trim(), row.value)
    }
    return { kind: 'text', value: fields.toString() }
  }
  return bodyText.value === '' ? null : { kind: 'text', value: bodyText.value }
}

function buildComposerCurl(maskSensitive: boolean): string {
  return buildCurl({
    method: method.value,
    url: mergedUrl(),
    headers: headers.value
      .filter(row => row.enabled && row.key.trim() !== '')
      .map(row => ({ key: row.key.trim(), value: row.value })),
    body: composerCurlBody(),
  }, { maskSensitive })
}

function openImport(): void {
  curlMode.value = 'import'
  curlVisible.value = true
}

function openExport(): void {
  if (url.value.trim() === '') return
  curlMode.value = 'export'
  curlVisible.value = true
}

function applyImportedCurl(result: CurlParseSuccess): void {
  errorText.value = ''
  method.value = result.method
  url.value = result.url
  params.value = []
  headers.value = []
  formFields.value = []
  bodyKind.value = 'none'
  bodyText.value = ''

  try {
    const parsed = new URL(result.url)
    for (const [key, value] of parsed.searchParams) params.value.push(newRow(key, value))
  } catch {
    // URL 不完整时 Param 页留空，由用户手动补
  }

  let contentType = ''
  for (const header of result.headers) {
    const lower = header.key.toLowerCase()
    if (lower === 'content-type') contentType = header.value.toLowerCase()
    if (SKIP_HEADERS.has(lower)) continue
    headers.value.push(newRow(header.key, header.value))
  }

  const body = result.body ?? ''
  if (body !== '') {
    if (contentType.includes('x-www-form-urlencoded')) {
      bodyKind.value = 'formUrlencoded'
      for (const [key, value] of new URLSearchParams(body)) formFields.value.push(newRow(key, value))
    } else {
      bodyKind.value = contentType.includes('json') ? 'json' : 'text'
      bodyText.value = body
    }
  }
  activeTab.value = body === '' ? 'params' : 'body'
}

function errorMessage(err: any): string {
  switch (err?.errorCode) {
    case 'M10-E04': return t('composer.error.bodyTooLarge')
    case 'M10-E05': return t('composer.error.invalidTarget')
    case 'M10-E06': return t('composer.error.loopback')
    default: return err?.message || t('composer.error.sendFailed')
  }
}

async function send(): Promise<void> {
  errorText.value = ''
  if (props.uid == null || props.uid === '') {
    errorText.value = t('composer.error.uid')
    return
  }
  const target = mergedUrl()
  try {
    const parsed = new URL(target)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
  } catch {
    errorText.value = t('composer.error.invalidUrl')
    return
  }
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(method.value.trim())) {
    errorText.value = t('composer.error.invalidMethod')
    return
  }

  let body: ComposerSendRequest['body']
  try {
    body = requestBody()
  } catch {
    errorText.value = t('composer.error.bodyTooLarge')
    return
  }

  sending.value = true
  try {
    const result = await sendComposerRequest({
      uid: props.uid,
      method: method.value.trim().toUpperCase(),
      url: target,
      headers: headers.value
        .filter(row => row.enabled && row.key.trim() !== '')
        .map(row => ({ key: row.key.trim(), value: row.value, enabled: true })),
      body,
      mode: mode.value,
      replayOf: props.replayOf ?? undefined,
    })
    errorText.value = ''
    emit('update:show', false)
    emit('sent', result)
  } catch (err: any) {
    errorText.value = errorMessage(err)
  } finally {
    sending.value = false
  }
}

function close(): void {
  if (sending.value) return
  emit('update:show', false)
}

function onShowChange(value: boolean): void {
  if (!value) close()
  else emit('update:show', true)
}
</script>

<style scoped>
.composer-popup {
  display: flex;
  flex-direction: column;
  width: var(--app-popup-w-form);
  height: 100%;
  background: var(--van-gray-1);
}

.composer-head {
  flex: none;
  background: var(--van-background-2);
}

.composer-head-actions {
  display: flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

.composer-scroll {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.composer-prefill {
  margin-top: var(--app-sp-md);
}

.composer-target {
  margin-top: var(--app-sp-xl);
}

/* 只收上下内边距，左右沿用 cell 默认值，保证与下一行模式 label 左边缘对齐 */
.composer-target-field {
  padding: var(--app-sp-md) var(--van-cell-horizontal-padding);
}

.target-input {
  display: flex;
  align-items: center;
  gap: var(--app-sp-lg);
  width: 100%;
  min-width: 0;
}

/* 方法下拉只占动词本身需要的宽度，把余量留给 URL */
.composer-method-select {
  flex: none;
  width: calc(var(--van-font-size-md) * 6.8);
  max-width: 100%;
}

/* 内层只做输入：不再占 cell 的内边距与边框，整行下划线由外层 field 提供；
   cell 自带 overflow:hidden，这里放开并改用 min-height，图标热区不会被下缘裁掉 */
.composer-url {
  flex: 1 1 0;
  min-width: 0;
  min-height: var(--app-control-height);
  padding: 0;
  align-items: center;
  overflow: visible;
  background: transparent;
}

/* 图标容器自己按 flex 居中，避免 inline-block 基线把图标压偏 */
.composer-url :deep(.van-field__right-icon) {
  display: flex;
  align-items: center;
}

/* 页签与内容一起收进卡片，和上方请求行卡片同宽同圆角 */
.composer-tabs-group {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  margin-top: var(--app-sp-md);
  margin-bottom: var(--app-sp-xl);
}

.composer-tabs {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.composer-tabs :deep(.van-tabs__wrap) {
  background: var(--van-background-2);
}

.composer-tabs :deep(.van-tabs__content) {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.composer-pane {
  padding: var(--app-sp-xl) var(--app-card-gutter) var(--app-sp-4xl);
}

.composer-list {
  padding-top: 0;
  padding-bottom: 0;
}

.kv-row {
  display: flex;
  align-items: center;
  gap: var(--app-sp-sm);
}

.kv-check {
  flex: none;
}

.kv-key {
  flex: 0 0 38%;
  min-width: 0;
}

.kv-value {
  flex: 1;
  min-width: 0;
}

.kv-sep {
  flex: none;
  color: var(--van-text-color-2);
}

.composer-state {
  padding: var(--app-sp-5xl) 0;
}

.composer-add-bar {
  flex: 1 1 auto;
  min-width: 0;
  margin-left: var(--app-sp-3xl);
  padding-right: var(--app-sp-sm);
}

/* auto 外边距吃掉标题与图标之间的余量，把「+」推到导航行右端 */
.composer-add-icon {
  margin-left: auto;
}

.body-kinds {
  margin-bottom: var(--app-sp-xl);
}

/* 选项在左、说明右贴边，共用同一行高 */
.mode-input {
  display: flex;
  align-items: center;
  gap: var(--app-sp-lg);
  width: 100%;
  min-width: 0;
}

.mode-input .van-radio-group {
  flex: none;
}

.mode-hint {
  flex: 1 1 0;
  min-width: 0;
  text-align: right;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
  line-height: 1.4;
}

.composer-error {
  margin-top: var(--app-sp-md);
  border-radius: var(--van-radius-md);
}
</style>
