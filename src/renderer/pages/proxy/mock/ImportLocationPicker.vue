<template>
  <!-- 选源屏不含「已选文件」这一态：点完就进预览，这一行只负责给入口按钮 -->
  <van-cell v-if="sourceKind === 'file'" class="import-file-cell import-pick-cell import-source-row"
    :title="$t('mock.import.fileLabel')" center>
    <template #right-icon>
      <van-button size="small" plain :disabled="busy" @click="emit('pickFile')">
        {{ $t('mock.import.pickFile') }}
      </van-button>
    </template>
  </van-cell>

  <div v-else-if="sourceKind === 'url'" class="import-block import-source-row">
    <!-- 分隔线由 import-block 画在字段下面，字段自己那条不再叠一层 -->
    <van-field v-model="urlDraft" class="import-url-field hint-label-field" :border="false"
      :placeholder="$t('settings.share.urlPlaceholder')"
      :error-message="urlInsecure ? $t('settings.share.urlInsecure') : ''" @keyup.enter="emit('readUrl')">
      <template #label>
        <span class="hint-label">{{ $t('mock.import.sourceUrl') }}<van-icon class="iconfont icon-info hint-icon"
          v-tip="$t('settings.share.urlImportNote')" /></span>
      </template>
      <template #button>
        <van-button size="small" plain type="primary" :disabled="busy || urlDraft.trim() === ''" @click="emit('readUrl')">
          {{ $t('mock.import.readAction') }}
        </van-button>
      </template>
    </van-field>
  </div>

  <!-- 备份位置：选择远端场景后由面板交出导入源，本弹窗接着走下面的预览与写库 -->
  <ImportSceneList v-else :show="show" @source="emit('source', $event)" @close="emit('close')" />
</template>

<script lang="ts" setup>
import type { MockImportSource } from './importSource'
import ImportSceneList from './ImportSceneList.vue'

type SourceKind = 'file' | 'url' | 'backup'

defineProps<{
  /** 选源屏当前那一档：决定这一块出文件入口、URL 输入还是备份位置面板 */
  sourceKind: SourceKind
  /** 备份位置面板的显隐：导入弹窗自己那枚 v-model 留在宿主 */
  show: boolean
  /** URL 档的「明文 http」提示 */
  urlInsecure: boolean
  busy: boolean
}>()

const urlDraft = defineModel<string>('urlDraft', { required: true })

const emit = defineEmits<{
  pickFile: []
  readUrl: []
  source: [MockImportSource]
  close: []
}>()
</script>

<style scoped>
/* 这一组的分隔线由 import-block 自己画，两种状态同源。交给 cell 画不出来：Vant 有一条
   `.van-cell:last-child:after,.van-cell--borderless:after{display:none}`，没有副说明时这枚 cell 正好是组的
   最后一个子元素，线被静默吃掉（2026-11-22 实拍发现「选择文件」底下没有线）；有说明时线又必须压在说明下面，
   而不是夹在行与说明之间。几何照 global.css 的 `.van-cell:after`：左右顶齐容器两端、
   颜色读 --van-cell-border-color，才和上下 field 行的线落在同一条沟道上。不用 van-hairline--bottom，
   那条是四边 -50% + scale(.5) 的满宽线，颜色另读 --van-border-color，与行线不同源。position: relative 是给这条伪元素找锚点，
   没有它线会按弹窗定位。 */
.import-block {
  position: relative;
}

.import-block:after {
  border-bottom: 1px solid var(--van-cell-border-color);
  bottom: 0;
  box-sizing: border-box;
  content: " ";
  left: 0;
  pointer-events: none;
  position: absolute;
  right: 0;
  transform: scaleY(0.5);
}

/* 文件那一格改用 cell（只读值 + 动作，不是输入框）之后的两条补偿：
   1) cell 的标题列默认与值列各 flex:1（各占一半），会和上下两行 field 那 6.2em 的固定标签列错开，
      所以照 field 的同一份 token 对齐，标签右缘与上下两行落在同一条竖线上；
   2) 标题色：field 的标签由 global.css 统一成 text-2，cell 标题仍是主文本色，同屏会读出两档深浅。 */
.import-file-cell :deep(.van-cell__title) {
  color: var(--van-text-color-2);
  flex: none;
  margin-right: var(--van-padding-sm);
  width: var(--van-field-label-width);
}

/* 选源屏的「文件」行只有一段标签和一枚按钮：标题占满剩余宽度，按钮压到行尾；
   预览屏那格（文件名 + 更换）仍读上面的固定标签列。 */
.import-pick-cell :deep(.van-cell__title) {
  flex: 1;
  margin-right: 0;
  width: auto;
}

/* 「URL 地址」这一档的标签行盒与右侧按钮等高，两种状态都对齐输入框。
   高度读弹窗里那一档按钮（global.css 把 .van-dialog 内的按钮统一压到 --app-control-height），
   不是组件给 size="small" 的那一档：按 2.5em 量会让标签行盒比按钮高 3.9px，整行跟着长。 */
.import-url-field :deep(.van-cell__title) {
  line-height: var(--app-control-height);
}

/* 按钮槽在 Vant 里是块级行盒：按钮还要再算半截前导，整行会比「本机文件」那格高一截。
   改成 flex 让按钮直接量高，两档行盒读数完全一致。 */
.import-url-field :deep(.van-field__button) {
  display: flex;
}

/* 这两档的行盒收到单选行那一档（cellLineHeight + 上下各一档 cellVerticalPadding），与「备份」的
   位置类型行一致：切换导入来源时第二行不再各自长缩。行内那枚按钮比正文行盒高出的那一截，
   从上下内边距各让掉一半——用内边距而不是写死高度，URL 档的「明文 http」报错行还要在行内长出来。
   --app-sp-lg 与 store 里 cellVerticalPadding 同为 md×0.6，所以减掉差值的一半正好落在同一读数上。 */
.import-pick-cell,
.import-url-field {
  --van-cell-vertical-padding: calc(var(--app-sp-lg) - (var(--app-control-height) - var(--van-cell-line-height)) / 2);
}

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
</style>
