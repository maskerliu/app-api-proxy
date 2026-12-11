<template>
  <!-- 写库进行中遮罩不给关：那一段时间里唯一的有效动作是「取消导入」，而结果页（部分写入、场景名撞过号）
       只在弹窗里说明，关掉就等于把这些交代丢在后台 -->
  <van-dialog v-model:show="show"
    width="var(--app-popup-w-form)"
    :show-confirm-button="false" :close-on-click-overlay="!writing">
    <!-- 统计长在标题行：这一页要放的行本来就多，五个数各占一行会把明细区挤到看不全。
       常规计数排成一句弱色文本，只有需要用户处理的异常计数（非 0）才单独出一枚 tag——五枚 tag 里三枚恒亮等于没表达 -->
    <template #title>
      <div class="import-head">
        <span>{{ headTitle }}</span>
        <span v-if="headCounts.length > 0" class="import-head-counts">{{ headCounts.join(' · ') }}</span>
        <van-tag v-for="stat in headAlarms" :key="stat.key" plain :type="stat.type">{{ stat.text }}</van-tag>
      </div>
    </template>

    <!-- 各屏共用同一档高度：选源 / 预览 / 结果来回切不跳弹窗，明细区与备份面板各自在内部滚动 -->
    <div class="import-body dialog-body">
      <!-- 选源步骤：本机文件 / URL / 备份位置，各自只出自己那一行输入 -->
      <template v-if="step === 'pick'">
        <!-- Web 只有本机文件一档，单项选择不成选择，整行不出现 -->
        <van-field v-if="!isWeb" class="import-radio-field" :label="$t('mock.import.sourceLabel')">
          <template #input>
            <van-radio-group v-model="sourceKind" direction="horizontal" class="form-radios" :disabled="busy">
              <van-radio name="file">{{ $t('mock.import.sourceFile') }}</van-radio>
              <van-radio name="url">{{ $t('mock.import.sourceUrl') }}</van-radio>
              <van-radio name="backup">{{ $t('mock.import.sourceRemote') }}</van-radio>
            </van-radio-group>
          </template>
        </van-field>

        <ImportLocationPicker v-model:url-draft="urlDraft" :source-kind="sourceKind"
          :url-insecure="urlInsecure" :busy="busy" :show="show"
          @pick-file="onPickFile" @read-url="onReadUrl" @source="onShareSource" @close="show = false" />
      </template>

      <!-- 预览/写库：来源已定，先给一行来源名（可更换），下面是写入选项 -->
      <template v-else>
        <div v-if="result == null" class="import-block" :class="fileNote ? 'has-note' : ''">
          <van-cell class="import-file-cell" :title="$t('mock.import.remoteLabel')" :border="false" center>
            <template #value>
              <div class="import-control-main">
                <span class="import-file truncate" :class="{ 'is-empty': sourceLabel === '' }"
                  v-tip="sourceLabel || $t('mock.import.noFile')">{{ sourceLabel || $t('mock.import.noFile') }}</span>
                <van-button class="import-pick" size="small" plain
                  :disabled="busy || writing" @click="onChangeSource">
                  {{ $t('mock.import.changeSource') }}
                </van-button>
              </div>
            </template>
          </van-cell>
          <!-- 包级失败与条数上限都只由「这个来源」决定，两者也互斥：读不出内容就没有预览数字。
               失败留在原地而不是弹 toast：用户要对着同一行改成什么才能再试一次 -->
          <div v-if="fileNote === 'error'" class="import-help is-error">
            <span class="import-help-title">{{ sourceProblemTitle }}</span>
            <span>{{ packError }}</span>
          </div>
          <div v-else-if="fileNote === 'quota'" class="import-help" :class="{ 'is-reject': quotaReject }">{{ quotaText }}</div>
        </div>

        <template v-if="result == null">
          <van-field class="import-radio-field hint-label-field">
            <template #label>
              <span class="hint-label">{{ $t('mock.import.modeLabel') }}<van-icon class="iconfont icon-info hint-icon"
                v-tip="modeHint" /></span>
            </template>
            <template #input>
              <div class="import-control-main">
                <van-radio-group v-model="mode" direction="horizontal" class="form-radios" :disabled="busy || writing">
                  <van-radio name="new">{{ $t('mock.import.modeNew') }}</van-radio>
                  <van-radio name="merge" :disabled="ruleId == null">{{ $t('mock.import.modeMerge') }}</van-radio>
                </van-radio-group>
              </div>
            </template>
          </van-field>

          <!-- 冲突策略只在合并模式出现：新建模式包内每条都写进新场景，库里没有可撞的对象 -->
          <van-field v-if="mode === 'merge'" class="import-radio-field" :label="$t('mock.import.conflictLabel')">
            <template #input>
              <van-radio-group v-model="conflict" direction="horizontal" class="form-radios" :disabled="busy || writing">
                <van-radio name="skip">{{ $t('mock.import.conflictSkip') }}</van-radio>
                <van-radio name="overwrite">{{ $t('mock.import.conflictOverwrite') }}</van-radio>
                <van-radio name="copy">{{ $t('mock.import.conflictCopy') }}</van-radio>
              </van-radio-group>
            </template>
          </van-field>
        </template>
      </template>

      <!-- 结果页的三态标注：取消、部分写入、场景名追加过序号，各自说清库里现在是什么样子 -->
      <template v-if="result != null">
        <div v-if="result.aborted" class="import-note">{{ $t('mock.import.aborted') }}</div>
        <div v-else-if="result.partial" class="import-note">
          {{ $t('mock.import.partial', { count: writtenCount }) }}
        </div>
        <div v-if="result.nameCollided" class="import-note">{{ $t('mock.import.nameCollided') }}</div>
        <!-- RK6：导入的记录一律不自动启用，这句不说清用户会以为代理已经被这份包接管了 -->
        <div v-if="writtenCount > 0" class="import-enable">
          <!-- 一批全是「覆盖」时这句没有可说的对象：那几条的启用位是库里那条自己的属性，本窗口既不报也不改 -->
          <span v-if="createdCount > 0">{{ enableSummary }}</span>
          <!-- 只启用本次新建的那几条：覆盖到的库里那条保持它落库时的样子，一次点击不该改用户自己写好的记录 -->
          <van-button v-if="enableTargets.length > 0" size="small" plain type="primary"
            :loading="enabling" @click="onEnableRecords">
            {{ $t('mock.import.enableRecords', { count: enableTargets.length }) }}
          </van-button>
          <!-- 启用记录不等于启用场景，第二枚负责把人带到场景那一页去开那个开关 -->
          <van-button v-if="canGoto && sceneCount > 0" size="small" plain @click="onGoto">
            {{ $t('mock.import.gotoScene') }}
          </van-button>
        </div>
      </template>

      <!-- 明细区自己滚动，弹窗高度不跟着内容长缩：这是本仓库既有的弹窗约束 -->
      <ImportPreviewGroups :groups="groups" :preview="preview" :result="result" />

      <!-- 备份位置这一档由面板自己带「关闭」，这里不再重复一枚 -->
      <van-row v-if="step !== 'pick' || sourceKind !== 'backup'" class="import-actions actions-bar"
        align="center" justify="end" :wrap="false">
        <template v-if="writing">
          <span v-if="progressText" class="import-progress">{{ progressText }}</span>
          <van-button size="small" plain type="danger" :disabled="cancelSent" @click="onCancelImport">
            {{ cancelSent ? $t('mock.import.cancelSent') : $t('mock.import.cancelImport') }}
          </van-button>
          <van-button size="small" type="primary" loading disabled>
            {{ $t('mock.import.importing') }}
          </van-button>
        </template>
        <template v-else-if="result != null">
          <van-button size="small" plain @click="onRestart">{{ $t('mock.import.again') }}</van-button>
          <van-button size="small" type="primary" @click="show = false">{{ $t('mock.import.done') }}</van-button>
        </template>
        <template v-else-if="step === 'preview'">
          <van-button size="small" plain @click="show = false">{{ $t('common.cancel') }}</van-button>
          <van-button size="small" type="primary" :disabled="!canImport || busy" @click="onImport">
            {{ willImportText }}
          </van-button>
        </template>
        <template v-else>
          <van-button size="small" plain @click="show = false">{{ $t('common.cancel') }}</van-button>
        </template>
      </van-row>
    </div>
  </van-dialog>
</template>

<script lang="ts" setup>
import ImportLocationPicker from './ImportLocationPicker.vue'
import ImportPreviewGroups from './ImportPreviewGroups.vue'
import { useImportSession } from './useImportSession'

const show = defineModel<boolean>('show', { required: true })
const props = withDefaults(defineProps<{
  /** 合并模式的目标场景就是当前选中的场景，没有它「合并」这一档不可选 */
  ruleId?: string | null
  ruleName?: string
  /** 「查看场景」要有宿主接得住（切到规则管理器并选中那条场景）；接不住的宿主把它关掉 */
  canGoto?: boolean
}>(), { ruleId: null, ruleName: '', canGoto: true })
const emit = defineEmits<{
  (e: 'goto', ruleId: string): void
  (e: 'imported', ruleIds: string[]): void
}>()
const isWeb = window.isWeb

const {
  step, sourceKind, urlDraft, mode, conflict, preview, result, packError, busy, writing, cancelSent, enabling,
  headTitle, modeHint, willImportText, sourceLabel, urlInsecure, sourceProblemTitle, canImport,
  quotaText, quotaReject, fileNote, headCounts, headAlarms, writtenCount, sceneCount, createdCount,
  enableTargets, enableSummary, groups, progressText,
  onPickFile, onReadUrl, onShareSource, onChangeSource, onImport, onCancelImport, onEnableRecords, onRestart,
  onGoto,
} = useImportSession({
  show,
  ruleId: () => props.ruleId,
  ruleName: () => props.ruleName,
  onImported: ruleIds => emit('imported', ruleIds),
  onGoto: ruleId => emit('goto', ruleId),
})
</script>

<style scoped>
/* 标题行落在 Vant 的 .van-dialog__header 里，那一格只有文字排版：要拿沟道与「放不下就整体换行」得自己起 flex。
   flex-wrap 让异常 tag 挤不下时整枚掉到第二行，而不是把计数串劈成两截（计数串 flex: none 是这条的前提）。 */
.import-head {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: var(--app-sp-sm);
}

.import-head-counts {
  color: var(--van-text-color-2);
  flex: none;
  font-size: var(--van-font-size-sm);
}

/* 写库进度占掉按钮行前面的剩余空间，读数出现在取消按钮左侧 */
.import-progress {
  color: var(--van-text-color-2);
  flex: 1;
  font-size: var(--van-font-size-sm);
  min-width: 0;
  overflow: hidden;
  text-align: end;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 自带内容的弹窗：沟道、横向内边距归零与上下小内边距走全局 .dialog-body（见 global.css 的弹窗一节），
   这里只留纵向排版——定高给明细区滚动，行高由 cell/field 自己撑。
   34/64 与导出弹窗的两档一致（见 MockExportDialog 的 .export-form），一对弹窗同高；
   选源屏没有明细区时剩余空间由贴底的按钮行吃掉（见 .import-body>.import-actions）。 */
.import-body {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: min(calc(var(--van-font-size-md) * 34), 64vh);
}

/* field 已经自带行距，再叠一档会比全站表单松；只有成组的行、明细区与按钮行读这一档。
   备份位置面板自带位置类型行与分割线，不再叠这档组间距，否则「位置类型」上方会明显比下方松。
   选源屏那一行同样是单行（文件入口或 URL 输入），这半档只长在上边、把行盒顶高，随备份面板一并摘掉。 */
.import-body>*+*:not(.share-panel):not(.import-source-row) {
  margin-top: var(--app-sp-md);
}

/* 固定高度 + flex:1 的明细区之间，行不能被压缩：Vant 给 cell/field 的 overflow: hidden 会把压扁后的控件裁掉 */
.import-block,
.import-body>.van-cell,
.import-body>.van-field {
  flex: none;
}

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

/* 带说明的那一行自己成一组：说明紧贴所属行（紧邻即从属，比行与行之间紧一档），分隔线在组底，
   cell 自带的那份下留白就不再重复计一次——不收掉的话整组比说明散在表单尾部那版还高 13px。
   display 必须是 flex 列：gap 只在 flex/grid 上生效，默认 block 时那档 sp-tight 是条死声明
   （实测说明贴所属行 0px，行底留白又收成 0，两句之间只剩行高自带的余量）。 */
.import-block.has-note {
  display: flex;
  flex-direction: column;
  gap: var(--app-sp-tight);
}

.import-block.has-note>.van-cell {
  padding-bottom: 0;
}

/* 「文件」那一格里文件名与按钮并排：这档 flex 容器同时服务 cell 的值列与 field 的自定义控件槽，
   两边都只差一枚行内沟道（field 那层容器本就 flex + 垂直居中，cell 的值列不是）。
   flex:1 在 field 的 body 里让容器吃满剩余宽度，这样末尾那枚「当前场景」hint 的 margin-left:auto
   才真的能把 hint 顶到右沟道；在 cell 的值列里容器是 block 子元素，flex:1 不生效、无害。 */
.import-control-main {
  align-items: center;
  display: flex;
  flex: 1;
  gap: var(--app-sp-lg);
  justify-content: flex-end;
  min-width: 0;
}

/* 文件那一格改用 cell（只读值 + 动作，不是输入框）之后的两条补偿：
   1) cell 的标题列默认与值列各 flex:1（各占一半），会和上下两行 field 那 6.2em 的固定标签列错开，
      所以照 field 的同一份 token 对齐，标签右缘与上下两行落在同一条竖线上；
   2) 标题色：field 的标签由 global.css 统一成 text-2，cell 标题仍是主文本色，同屏会读出两档深浅。
   限定在 .import-block 内：选源屏「文件 / 选择文件」那行（ImportLocationPicker）同名带 import-file-cell，
   但标题必须 flex:1 才能把按钮顶到行尾；不限定的话这条 flex:none + 固定标签宽会按样式注入顺序压过子组件
   自己的 .import-pick-cell，按钮就贴到标签后面去了。 */
.import-block .import-file-cell :deep(.van-cell__title) {
  color: var(--van-text-color-2);
  flex: none;
  margin-right: var(--van-padding-sm);
  width: var(--van-field-label-width);
}

/* 值列默认右对齐 + 次级灰，那是给「值文本」定的；这一格放的是控件，
   由文件名自己吃满剩余宽度把按钮顶到右沟道上。min-width:0 让窄弹窗里先让文件名截断，而不是把按钮挤出描边。 */
.import-block .import-file-cell :deep(.van-cell__value) {
  min-width: 0;
  text-align: left;
}

/* 文件名是主文本色（值列那条灰色是给值文本的），只有「未选择文件」那一档占位才走灰 */
.import-file {
  color: var(--van-text-color);
  flex: 1;
  min-width: 0;
}

.import-file.is-empty {
  color: var(--van-text-color-2);
}

.import-pick {
  flex: none;
}

/* 单选行与导出弹窗同形：标签靠左、单选组压行尾。Vant 把 #input 槽包在
   .van-field__control--custom 里，那一层是 block 加满宽，只有在它上面右对齐才到得了行尾。 */
.import-radio-field :deep(.van-field__control--custom) {
  display: flex;
  justify-content: flex-end;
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

.import-help,
.import-note {
  flex: none;
  color: var(--van-text-color-2);
  font-size: var(--van-font-size-sm);
}

.import-help.is-reject {
  color: var(--van-danger-color);
}

.import-help.is-error {
  color: var(--van-danger-color);
  display: flex;
  gap: var(--app-sp-sm);
}

.import-help-title {
  flex: none;
  font-weight: 500;
}

.import-enable {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--app-sp-lg);
  color: var(--van-text-color);
}

/* 按钮行始终贴在 body 底边：没选文件那一档既没有明细区也没有空态占位（两者各自 flex:1），
   body 里没人吃剩余高度，按钮就浮在配置块下面。margin-top:auto 把这一档的剩余空间全给它；
   有 flex:1 兄弟时剩余空间已被吃掉，这条自动失效，两种状态同源。
   选择器带上 .import-body> 是为了压过上面那条 .import-body>*+* 的 sp-md（同特异度要靠文件顺序，别赌）。 */
.import-body>.import-actions {
  flex: none;
  margin-top: auto;
}
</style>
