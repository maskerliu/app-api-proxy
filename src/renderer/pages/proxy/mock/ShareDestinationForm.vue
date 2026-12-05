<template>
  <section class="share-location">
    <!-- 位置不再收在「选择位置」的展开入口后面：三通道单选与当前档的配置常驻铺开，
         改动经「保存并测试」落配置 -->
    <div class="share-location-config">
      <van-cell class="share-config-kind">
        <template #title>
          <span class="hint-label">{{ $t('settings.share.channelLabel') }}<van-icon class="iconfont icon-info hint-icon"
            v-tip="$t('settings.share.scopeNote')" /></span>
        </template>
        <template #right-icon>
          <van-radio-group :model-value="configKind" direction="horizontal" class="form-radios"
            @update:model-value="onConfigKindInput" @change="emit('config-kind-change', $event)">
            <van-radio name="dir">{{ $t('settings.share.channelDir') }}</van-radio>
            <van-radio name="webdav">{{ $t('settings.share.channelWebdav') }}</van-radio>
            <van-radio name="s3">{{ $t('settings.share.channelS3') }}</van-radio>
          </van-radio-group>
        </template>
      </van-cell>
      <div v-if="configKind === 'dir'" class="share-config">
        <van-field class="share-dir-field hint-label-field" :model-value="dirDraft" :border="false" readonly input-align="right" :placeholder="$t('settings.share.noDir')">
          <template #label>
            <span class="hint-label">{{ $t('settings.share.dirLabel') }}<van-icon class="iconfont icon-info hint-icon"
              v-tip="$t('settings.share.dirNote')" /></span>
          </template>
          <template #button>
            <div class="share-dir-actions">
              <van-button size="small" plain @click="emit('pick-dir')">{{ $t('settings.share.pickDir') }}</van-button>
              <van-button v-if="dirDraft !== ''" size="small" plain @click="emit('clear-dir')">{{ $t('settings.share.clearDir') }}</van-button>
            </div>
          </template>
        </van-field>
      </div>

      <div v-else-if="configKind === 'webdav'" class="share-config">
        <van-field :model-value="baseDraft" @update:model-value="emit('update:baseDraft', $event)" input-align="right" :label="$t('settings.share.webdavUrlLabel')" :placeholder="$t('settings.share.webdavUrlPlaceholder')" />
        <van-field :model-value="userDraft" @update:model-value="emit('update:userDraft', $event)" input-align="right" :label="$t('settings.share.webdavUserLabel')" :placeholder="userPlaceholder" />
        <van-field :model-value="secretDraft" @update:model-value="emit('update:secretDraft', $event)" class="hint-label-field" type="password" :border="false" input-align="right" :placeholder="$t('settings.share.webdavSecretSaved')">
          <template #label>
            <span class="hint-label">{{ $t('settings.share.webdavSecretLabel') }}<van-icon class="iconfont icon-info hint-icon"
              v-tip="$t('settings.share.webdavAppPassword') + '\n' + credNote" /></span>
          </template>
        </van-field>
      </div>

      <div v-else class="share-config">
        <van-cell class="share-control-cell" :title="$t('settings.share.s3PresetLabel')">
          <template #right-icon>
            <van-radio-group :model-value="s3Preset" direction="horizontal" class="share-preset"
              @update:model-value="onS3PresetInput" @change="emit('s3-preset-change', $event)">
              <van-radio name="r2">R2</van-radio>
              <van-radio name="aws">AWS</van-radio>
              <van-radio name="minio">MinIO</van-radio>
              <van-radio name="custom" disabled>{{ $t('settings.share.s3PresetCustom') }}</van-radio>
            </van-radio-group>
          </template>
        </van-cell>
        <van-field :model-value="s3EndpointDraft" @update:model-value="emit('update:s3EndpointDraft', $event)" input-align="right" :label="$t('settings.share.s3EndpointLabel')" :placeholder="$t('settings.share.s3EndpointPlaceholder')" />
        <van-field :model-value="s3RegionDraft" @update:model-value="emit('update:s3RegionDraft', $event)" input-align="right" :label="$t('settings.share.s3RegionLabel')" :placeholder="$t('settings.share.s3RegionPlaceholder')" />
        <van-field :model-value="s3BucketDraft" @update:model-value="emit('update:s3BucketDraft', $event)" input-align="right" :label="$t('settings.share.s3BucketLabel')" :placeholder="$t('settings.share.s3BucketPlaceholder')" />
        <van-field :model-value="s3PrefixDraft" @update:model-value="emit('update:s3PrefixDraft', $event)" input-align="right" :label="$t('settings.share.s3PrefixLabel')" :placeholder="$t('settings.share.s3PrefixPlaceholder')" />
        <van-cell class="share-control-cell" center :title="$t('settings.share.s3PathStyleLabel')">
          <template #right-icon>
            <!-- 盒高档位与全站开关同档，读 global.css 的 --app-switch-size -->
            <van-switch :model-value="s3PathStyleDraft" @update:model-value="emit('update:s3PathStyleDraft', $event)"
              size="var(--app-switch-size)" />
          </template>
        </van-cell>
        <van-field :model-value="accessKeyDraft" @update:model-value="emit('update:accessKeyDraft', $event)" input-align="right" :label="$t('settings.share.s3AccessKeyLabel')" :placeholder="accessKeyPlaceholder" />
        <van-field :model-value="s3SecretDraft" @update:model-value="emit('update:s3SecretDraft', $event)" class="hint-label-field" type="password" :border="false" input-align="right" :placeholder="$t('settings.share.s3SecretPlaceholder')">
          <template #label>
            <span class="hint-label">{{ $t('settings.share.s3SecretLabel') }}<van-icon class="iconfont icon-info hint-icon"
              v-tip="$t('settings.share.s3CredNote')" /></span>
          </template>
        </van-field>
      </div>

      <div class="share-config-actions">
        <van-button v-if="storedCredential" size="small" plain :disabled="busy" @click="emit('clear-credential')">
          {{ configKind === 's3' ? $t('settings.share.s3Clear') : $t('settings.share.webdavClear') }}
        </van-button>
        <van-button size="small" plain type="primary" :disabled="busy || !configReady" @click="emit('save-config')">
          {{ $t('settings.share.saveAndTest') }}
        </van-button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
type ShareKind = 'dir' | 'webdav' | 's3'
type S3Preset = 'r2' | 'aws' | 'minio' | 'custom'

defineProps<{
  configKind: ShareKind
  dirDraft: string
  baseDraft: string
  userDraft: string
  userPlaceholder: string
  secretDraft: string
  credNote: string
  s3Preset: S3Preset
  s3EndpointDraft: string
  s3RegionDraft: string
  s3BucketDraft: string
  s3PrefixDraft: string
  s3PathStyleDraft: boolean
  accessKeyDraft: string
  accessKeyPlaceholder: string
  s3SecretDraft: string
  storedCredential: boolean
  configReady: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  'update:configKind': [value: ShareKind]
  'config-kind-change': [value: string | number]
  'update:baseDraft': [value: string]
  'update:userDraft': [value: string]
  'update:secretDraft': [value: string]
  'update:s3Preset': [value: S3Preset]
  's3-preset-change': [value: string | number | boolean]
  'update:s3EndpointDraft': [value: string]
  'update:s3RegionDraft': [value: string]
  'update:s3BucketDraft': [value: string]
  'update:s3PrefixDraft': [value: string]
  'update:s3PathStyleDraft': [value: boolean]
  'update:accessKeyDraft': [value: string]
  'update:s3SecretDraft': [value: string]
  'pick-dir': []
  'clear-dir': []
  'clear-credential': []
  'save-config': []
}>()

function onConfigKindInput(value: string | number) {
  emit('update:configKind', value as ShareKind)
}

function onS3PresetInput(value: string | number | boolean) {
  emit('update:s3Preset', value as S3Preset)
}
</script>

<style scoped>
/* 说明类提示收进标签旁的小图标：悬停出 tooltip，正文不再各占一行 */
.hint-label {
  align-items: center;
  display: inline-flex;
  gap: 2px;
  white-space: nowrap;
}

.hint-icon {
  color: var(--van-text-color-3);
  font-size: var(--van-font-size-sm);
}

/* #label 槽替换掉了 Field 自带的 .van-field__label 外壳，把标签列宽、右间距与标签灰补回来，
   免得标题吃掉值列、与上下没带图标的行错开 */
.hint-label-field :deep(.van-cell__title) {
  color: var(--van-text-color-2);
  flex: none;
  margin-right: var(--van-field-label-margin-right);
  text-align: left;
  width: var(--van-field-label-width);
}

/* 与导出弹窗的「导出到」「导出范围」同形：标题靠左、控件压行尾。
   标题占满剩余宽度（cell 默认 flex:1），控件不再紧贴在标签后面。 */
.share-config-kind :deep(.van-cell__title),
.share-control-cell :deep(.van-cell__title) {
  color: var(--van-text-color-2);
}

/* 长标签（如「使用 path-style 地址」）单行排，不折成竖排 */
.share-control-cell :deep(.van-cell__title) {
  white-space: nowrap;
}

.share-config {
  --van-cell-horizontal-padding: 0;
  --van-cell-value-color: var(--van-text-color);
  position: relative;
  padding-top: var(--app-sp-xs);
}

.share-dir-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--app-sp-sm);
}

.share-config :deep(.van-cell__value) {
  min-width: 0;
}

.share-location {
  /* 位置类型行上方只留 cell 自己的内边距：它与下方分割线之间也只有这一档，
     上下对称；再叠上边距会让它离上一行明显更远 */
  padding: 0 0 var(--app-sp-sm);
}

/* 配置区就地展开在位置卡片下方：不再是整屏外壳，也不自带定高滚动。
   备份档随内容收高，恢复档（fill）与场景表共用 .share-scroll 那一档滚动。 */
.share-location-config {
  display: flex;
  flex-direction: column;
}

.share-config-actions {
  display: flex;
  flex: none;
  justify-content: flex-end;
  gap: var(--app-sp-sm);
  padding-top: var(--app-sp-sm);
}

.share-preset {
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-sp-sm);
}
</style>
