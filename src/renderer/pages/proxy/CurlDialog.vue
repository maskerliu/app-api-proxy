<template>
  <van-dialog v-model:show="show" :title="title" width="min(560px, 92vw)" close-on-click-overlay
    :show-confirm-button="false">
    <div class="curl-body dialog-body">
      <template v-if="mode === 'export'">
        <van-cell :title="$t('curl.showReal')" class="curl-switch-cell">
          <template #right-icon>
            <van-switch v-model="showReal" size="var(--app-switch-size)" />
          </template>
        </van-cell>
        <pre class="curl-command mono">{{ text }}</pre>
      </template>
      <template v-else>
        <van-field v-model="draft" type="textarea" rows="7" autosize class="curl-input"
          :placeholder="$t('curl.importPlaceholder')" />
        <div v-if="errorText !== ''" class="curl-error">{{ errorText }}</div>
      </template>

      <van-row class="actions-bar" align="center" justify="end" :wrap="false">
        <van-button size="small" plain @click="close">{{ $t('common.cancel') }}</van-button>
        <van-button v-if="mode === 'export'" size="small" type="primary" @click="copy">
          {{ $t('common.copy') }}
        </van-button>
        <van-button v-else size="small" type="primary" @click="confirmImport">
          {{ $t('curl.importAction') }}
        </van-button>
      </van-row>
    </div>
  </van-dialog>
</template>

<script lang="ts" setup>
import { showToast } from 'vant'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { parseCurl, type CurlParseFailure, type CurlParseSuccess } from '@shared/curl'
import { copyToClipboard } from '../../common/clipboard'

const props = withDefaults(defineProps<{
  mode: 'export' | 'import'
  maskedCommand?: string
  realCommand?: string
}>(), { maskedCommand: '', realCommand: '' })

const emit = defineEmits<{
  (event: 'imported', value: CurlParseSuccess): void
}>()

const show = defineModel<boolean>('show', { required: true })
const { t } = useI18n()

const showReal = ref(false)
const draft = ref('')
const errorText = ref('')

const title = computed(() => props.mode === 'export' ? t('curl.exportTitle') : t('curl.importTitle'))
const text = computed(() => showReal.value ? props.realCommand : props.maskedCommand)

watch(show, visible => {
  if (!visible) return
  showReal.value = false
  draft.value = ''
  errorText.value = ''
})

function parseErrorText(failure: CurlParseFailure): string {
  switch (failure.reason) {
    case 'unsupported': return t('curl.error.unsupported', { option: failure.detail ?? '' })
    case 'file': return t('curl.error.file', { option: failure.detail ?? '' })
    case 'quote': return t('curl.error.quote')
    case 'header': return t('curl.error.header', { detail: failure.detail ?? '' })
    case 'empty': return t('curl.error.empty')
    case 'command': return t('curl.error.command')
    case 'url': return t('curl.error.url')
    default: return t('curl.error.syntax', { detail: failure.detail ?? '' })
  }
}

async function copy(): Promise<void> {
  try {
    await copyToClipboard(text.value)
    showToast(t('curl.copied'))
  } catch {
    showToast(t('common.copyFailed'))
  }
}

function confirmImport(): void {
  const result = parseCurl(draft.value)
  // strictNullChecks 关闭时 `!result.ok` 不收窄联合类型，这里必须显式与 false 比较
  if (result.ok === false) {
    errorText.value = parseErrorText(result)
    return
  }
  errorText.value = ''
  emit('imported', result)
  show.value = false
}

function close(): void {
  show.value = false
}
</script>

<style scoped>
.curl-switch-cell {
  padding-left: 0;
  padding-right: 0;
}

.curl-command {
  box-sizing: border-box;
  max-height: min(46vh, 320px);
  margin: var(--app-sp-md) 0 0;
  padding: var(--app-sp-lg);
  overflow: auto;
  border-radius: var(--van-radius-md);
  background: var(--van-gray-1);
  font-size: var(--van-font-size-sm);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
}

.curl-input {
  padding-left: 0;
  padding-right: 0;
}

.curl-error {
  margin-top: var(--app-sp-sm);
  font-size: var(--van-font-size-sm);
  color: var(--van-danger-color);
}

/* 按钮行与正文留一档间距，与任务卡导出弹窗的底部动作同口径，避免贴着输入区或命令框 */
.actions-bar {
  margin-top: var(--app-sp-md);
}
</style>
