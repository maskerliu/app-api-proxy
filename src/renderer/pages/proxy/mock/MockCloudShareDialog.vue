<template>
  <van-dialog v-model:show="show" width="var(--app-popup-w-md)" :show-confirm-button="false" close-on-click-overlay>
    <!-- 开与关只由这一枚开关说，它长在标题行右侧、不新占一行（同类计数与切换控件并入标题行是全站口径）。
         「关闭」原先是分段条的第一档，那等于让同一件事有两个说话人：分段条选它、开关也选它。
         现在分段条只在三档之间选，关闭态整条置灰。 -->
    <template #title>
      <div class="share-head">
        <span>{{ $t('settings.share.title') }}</span>
        <!-- 范围说明并入标题行（2026-11-28 用户「share-scope 合并到 share-head，标题后面」），原先它独占正文第一行。
             这句话是本能力唯一交代「备份只脱凭证头、不清洗正文」的地方，而这一行里只有它的长度不可预知，
             所以放不下时截的是它、标题与开关都不让位，被省略号吃掉的半句靠 `v-tip` 拿回（与连接状态、
             底部动作行那两个截断点同一口径）。 -->
        <span class="hint share-scope truncate" v-tip="$t('settings.share.scopeNote')">{{ $t('settings.share.scopeNote')
          }}</span>
        <van-switch :model-value="enabled" size="var(--app-switch-size)" :disabled="busy"
          @update:model-value="onEnabledChange" />
      </div>
    </template>

    <div class="share-shell">
      <!-- 三档通道用分段控件，常驻在滚动区之外：滚动只发生在下面那一块 tab 的内容里，分段条不在滚动容器内，
           因此不靠 sticky 把自己钉住。原先那是一枚 MiniSelect 下拉——通道互斥这件事藏在下拉里，切换要两次点击 -->
      <van-tabs v-model:active="channelTab" class="share-tabs" :ellipsis="false" @change="onChannelTabChange">
        <van-tab v-for="opt in channelOptions" :key="opt.value" :name="opt.value" :title="opt.label"
          :disabled="busy || !enabled" />
      </van-tabs>

      <div class="share-scroll">
        <!-- 配置区只放「让这台端点可用」的动作：选目录、清除目录、应用地址、保存/清除凭据。
             测试连接归连接状态行、预统计归预统计行，其余对远端做事的动作在底部动作行，都不混进配置区 -->
        <div v-if="share.channel === 'dir'" class="share-config">
          <!-- `:border="false"`：下面那句说明属于这一行，线不能夹在两者之间，组底那道由 `.share-config:after` 收尾
               （与 MockImportDialog 的 `.import-block.has-note` 同一判据：说明紧贴所属行、分界画在组底）。 -->
          <van-field center readonly :border="false" label-align="right" :label="$t('settings.share.dirLabel')">
            <template #input>
              <span v-if="share.dir" class="share-value truncate" v-tip="share.dir">{{ share.dir }}</span>
              <!-- 「未选择目录」是引导不是错误，走次级文字色；给它 danger 会让人以为出了故障 -->
              <span v-else class="hint share-missing">{{ $t('settings.share.noDir') }}</span>
            </template>
            <template #right-icon>
              <div class="share-dir-actions">
                <van-button size="small" plain :disabled="busy" @click="onPickDir">{{ $t('settings.share.pickDir') }}
                </van-button>
                <van-button size="small" plain :disabled="busy || !share.dir" @click="onClearDir">
                  {{ $t('settings.share.clearDir') }}
                </van-button>
              </div>
            </template>
          </van-field>
          <!-- 这一句在本档常驻，不是失败时才出现的提示：档位名与格名都叫「备份目录」之后，剩下的歧义不在
               「叫什么」而在「规则搬不搬走」——只读的路径格与右侧动作都回答不了它。 -->
          <div class="hint share-config-note">{{ $t('settings.share.dirNote') }}</div>
        </div>

        <div v-else-if="share.channel === 'url'" class="share-config">
          <van-field v-model="urlDraft" class="share-field-url" label-align="right"
            :label="$t('settings.share.urlLabel')" :placeholder="$t('settings.share.urlPlaceholder')"
            :error-message="urlInsecure ? $t('settings.share.urlInsecure') : ''">
            <template #right-icon>
              <van-button size="small" plain :disabled="busy || urlUnchanged" @click="onApplyUrl">
                {{ $t('settings.share.applyUrl') }}
              </van-button>
            </template>
          </van-field>
        </div>

        <!-- WebDAV 的三格一次提交（技术设计 §7）：口令这一格只进得来、出不去——这里显示的永远是用户正在打的字，
             永远不会是把存好的口令读回来（读方向那个形状里根本没有能放它的字段）。
             「保存」承担三格一起提交，不做「改哪格存哪格」：地址与账号单独存出一份对不上号的组合，
             下一次失败会报成 401，而实情是这台机器上存着两条各说各话的记录。 -->
        <div v-else-if="share.channel === 'webdav'" class="share-config">
          <van-field v-model="baseDraft" label-align="right" :label="$t('settings.share.webdavUrlLabel')"
            :placeholder="$t('settings.share.webdavUrlPlaceholder')" />
          <van-field v-model="userDraft" label-align="right" :label="$t('settings.share.webdavUserLabel')"
            :placeholder="userPlaceholder" autocomplete="off" />
          <!-- 空态那格 placeholder 说的是「该输什么」，用的是 D10 那句原文而不是新造一句：
               「输入口令」这种同义反复没有信息量，而 401 的成因正是有人输了登录密码。
               已存态仍说「留空则不修改」——那一态要防的是「以为留空等于清空」。
               口令格下面那句常驻说明保留：placeholder 一打字就没、而且划不走（user-select 对 placeholder 也生效），
               同屏重复一次的代价换的是「最需要这句话的那一刻它还在」。 -->
          <!-- `:border="false"` 的理由同「备份目录」那格：下面那一行（说明 + 保存/清除）是这一格的收尾，
               线压在输入框与它之间会把它推到配置组的分界之外，组底那道仍由 `.share-config:after` 画。 -->
          <van-field v-model="secretDraft" label-align="right" type="password" autocomplete="new-password"
            :border="false" :label="$t('settings.share.webdavSecretLabel')"
            :placeholder="hasCredential ? $t('settings.share.webdavSecretSaved') : $t('settings.share.webdavAppPassword')" />
          <!-- 口令那一格的说明与两枚按钮同一行、超出省略、全文交 `v-tip`：2026-11-28 先并成一把键一句（第十九批），
               同日按用户「与保存清除按钮合并一行，超出部分省略」把它压回这一行（判据与连接状态那格同源——
               一个位置、一句话，长度不可预知就截，不靠换行把按钮挤下台）。可见的是句首那段承诺，
               被省略号吃掉的靠悬停拿回；按钮行是第八批那格「按钮被挤出描边」的现场，所以 `flex: none` 在按钮上。 -->
          <div class="share-cred">
            <span class="hint share-cred-note truncate" v-tip="credNote">{{ credNote }}</span>
            <van-button size="small" plain type="primary" :disabled="busy || !credReady" @click="onSaveCredential">
              {{ $t('settings.share.webdavSave') }}
            </van-button>
            <van-button size="small" plain :disabled="busy || !hasCredential" @click="onClearCredential">
              {{ $t('settings.share.webdavClear') }}
            </van-button>
          </div>
        </div>

        <!-- S3 兼容对象存储：端点坐标（地址、区域、桶、前缀）进配置文件，两把密钥进密钥链，与 WebDAV 同一条分家。
             坐标与凭据一次提交：分开存会产出「地址换了、密钥还是旧的」这种只在远端才暴露的组合。 -->
        <div v-else-if="share.channel === 's3'" class="share-config">
          <van-field v-model="s3EndpointDraft" label-align="right" :label="$t('settings.share.s3EndpointLabel')"
            :placeholder="$t('settings.share.s3EndpointPlaceholder')" />
          <van-field v-model="s3RegionDraft" label-align="right" :label="$t('settings.share.s3RegionLabel')"
            :placeholder="$t('settings.share.s3RegionPlaceholder')" />
          <van-field v-model="s3BucketDraft" label-align="right" :label="$t('settings.share.s3BucketLabel')"
            :placeholder="$t('settings.share.s3BucketPlaceholder')" />
          <van-field v-model="s3PrefixDraft" label-align="right" :label="$t('settings.share.s3PrefixLabel')"
            :placeholder="$t('settings.share.s3PrefixPlaceholder')" />
          <van-checkbox v-model="s3PathStyleDraft" class="share-config-check">
            {{ $t('settings.share.s3PathStyleLabel') }}
          </van-checkbox>
          <van-field v-model="accessKeyDraft" label-align="right" :label="$t('settings.share.s3AccessKeyLabel')"
            :placeholder="accessKeyPlaceholder" autocomplete="off" />
          <!-- 与 WebDAV 口令格同一条：这一格只进得来、出不去，空值表示保持原值而不是清空。 -->
          <van-field v-model="s3SecretDraft" label-align="right" type="password" autocomplete="new-password"
            :border="false" :label="$t('settings.share.s3SecretLabel')"
            :placeholder="hasCredential ? $t('settings.share.s3SecretSaved') : $t('settings.share.s3SecretPlaceholder')" />
          <div class="share-cred">
            <span class="hint share-cred-note truncate" v-tip="$t('settings.share.s3CredNote')">{{
              $t('settings.share.s3CredNote') }}</span>
            <van-button size="small" plain type="primary" :disabled="busy || !s3Ready" @click="onSaveS3">
              {{ $t('settings.share.s3Save') }}
            </van-button>
            <van-button size="small" plain :disabled="busy || !hasCredential" @click="onClearS3Credential">
              {{ $t('settings.share.s3Clear') }}
            </van-button>
          </div>
        </div>

        <!-- 读数族的分隔线由 Vant cell 自己画，真收尾格由 `:last-child` 收线；说明都留在各自 cell 内。 -->
        <!-- 连接状态这格单行、超出省略，全文交 `v-tip`。远端清单统计只由「立即备份」与「恢复」承载，
             这里不再拼场景数、记录数、字节数、上次备份时间或设备名；错误与操作结论仍可能较长，所以保留截断。 -->
        <van-cell class="share-readout" center :title="$t('settings.share.statusLabel')">
          <template #value>
            <span class="share-status truncate" :class="{ 'is-problem': status.problem }" v-tip="statusText">{{
              statusText }}</span>
          </template>
          <!-- `#right-icon` 不生成额外包裹层，按钮直接吃 cell 的剩余空间；状态文字先收缩，按钮保持完整。 -->
          <template #right-icon>
            <van-button v-if="share.channel !== 'off'" size="small" plain class="share-readout-action"
              :disabled="busy || !canUseRemote || (share.channel === 'dir' && !share.dir)" @click="onCheck">
              {{ $t('settings.share.testAction') }}
            </van-button>
          </template>
        </van-cell>

        <!-- 能力等级是 WebDAV 独有的常驻读数，探测中只换占位、不收起这一行。 -->
        <template v-if="share.channel === 'webdav'">
          <van-cell class="share-readout" :title="$t('settings.share.capabilityLabel')">
            <template #value>
              <van-row class="share-capability" align="center" :wrap="false">
                <div class="share-capability-value truncate" v-tip="capabilityText">{{ capabilityText }}</div>
                <!-- 说明与读数同行，上距只在能力等级这一格归零；预统计说明仍保留自己的第二行。 -->
                <div class="hint share-readout-note share-capability-note truncate" v-tip="capabilityNote">{{
                  capabilityNote }}</div>
              </van-row>
            </template>
          </van-cell>
        </template>

        <!-- 有清单可数、可勾、可断点续传的通道共用这一族读数。判据是「这个通道有没有 manifest」，
               不是「是不是目录通道」：S-B5 在主进程收掉的那处按通道分支，在界面这边长的是同一个形状——
               多一档时漏改一处的后果是这一族在新通道上根本不出现。 -->
        <template v-if="hasManifest">
          <van-cell class="share-readout" center :title="$t('settings.share.estimateLabel')">
            <template #value>
              <div>{{ estimateText }}</div>
              <!-- 请求数那一格只在有请求墙的通道上说（`budget` 为 null 时这句不出现，而不是显示「0 个请求」）；
                   它与「撞速率限制怎么办」合住值列这一段，住处的理由在 budgetText 那里；
                   这一行刻意不带数字对照：服务商的额度必须带复测日期才敢写进界面，而矩阵那一格至今空白 -->
              <div v-if="budget != null" class="hint share-readout-note">{{ budgetText }}</div>
            </template>
            <!-- 与连接状态同款：读数先收缩，按钮保持完整，不参与底部动作行的折行。 -->
            <template #right-icon>
              <van-button size="small" plain class="share-readout-action" :disabled="busy || !canUseRemote"
                @click="onEstimate">
                {{ $t('settings.share.estimateAction') }}
              </van-button>
            </template>
          </van-cell>

          <van-cell class="share-readout" :title="$t('settings.share.backupLabel')">
            <template #value>
              <span :class="{ num: !running }">{{ progressText }}</span>
            </template>
          </van-cell>

          <van-cell class="share-readout" :title="$t('settings.share.restoreLabel')">
            <template #value>{{ sceneSummary || $t('settings.share.notRead') }}</template>
          </van-cell>
        </template>

        <!-- 清单读完就地展开，跟着内容区一起滚，不再自己封顶：设置页时代两层滚动会互相抢，
             弹窗里同理，而「恢复所选」已经搬到底部动作行，滚到哪都按得到 -->
        <div v-if="overview != null" class="share-scenes">
          <div class="share-scenes-head">
            <span class="share-head-label">{{ $t('settings.share.scenesLabel') }}</span>
          </div>
          <van-checkbox-group v-model="checkedKeys" class="share-scene-list">
            <van-checkbox v-for="scene in overview.scenes" :key="scene.key" :name="scene.key" shape="square"
              class="share-scene">
              <span class="share-scene-name truncate" v-tip="scene.name">{{ scene.name }}</span>
              <span class="hint share-scene-meta num">{{ sceneMetaText(scene) }}</span>
            </van-checkbox>
          </van-checkbox-group>
          <div v-if="overview.unavailable.length > 0" class="hint share-unavailable">
            {{ $t('settings.share.unavailableNote', { count: overview.unavailable.length }) }}
          </div>
        </div>
      </div>

      <!-- 底部动作行贴底常驻，说明与按钮同一行（2026-11-27 裁决「这个应不换行」）：不换行走 Vant Row 自己的
           `:wrap="false"`（挂 `.van-row--nowrap`，与导出、导入弹窗的动作行同款），不在页面里手写 flex-wrap。
           空间不够先截说明、全文交给 `v-tip`；按钮组折行退成「连单行按钮都放不下」时的最后兜底。
           空说明（关闭态）仍占着这一格，`flex: 1 1 0` 把它长满剩余宽度，按钮因此钉在右缘 -->
      <van-row class="share-actions actions-bar" align="center" justify="space-between" :wrap="false">
        <span class="hint share-foot-note" v-tip="footNote">{{ footNote }}</span>
        <van-row class="share-foot-buttons actions-bar" align="center" justify="end">
          <template v-if="share.channel !== 'off'">
            <template v-if="hasManifest">
              <!-- `!canUseRemote` 拦的是「凭据还没存就点备份」：那一格要求的是界面上就先拦住，
                   而不是发一次请求拿 `credential=missing` 回来报成远端故障（技术设计 §9 第一格） -->
              <!-- 备份进行中那枚「开始备份」原位换成「取消」：槽位不增删，这一行的高度不随任务状态跳 -->
              <van-button v-if="running" size="small" plain type="warning" @click="onCancel">
                {{ $t('settings.share.cancelAction') }}
              </van-button>
              <van-button v-else size="small" plain type="primary" :disabled="busy || !canUseRemote" @click="onBackup">
                {{ $t('settings.share.backupAction') }}
              </van-button>
              <van-button size="small" plain :disabled="busy || !canUseRemote" @click="onReadOverview">
                {{ overview == null ? $t('settings.share.readAction') : $t('settings.share.rereadAction') }}
              </van-button>
              <van-button v-if="overview != null" size="small" plain type="primary"
                :disabled="busy || !canUseRemote || selectedKeys.length === 0" @click="onRestore">
                {{ $t('settings.share.restoreAction', { count: selectedKeys.length }) }}
              </van-button>
            </template>
            <van-button v-else size="small" plain type="primary" :disabled="busy" @click="onRestore">
              {{ $t('settings.share.restoreUrlAction') }}
            </van-button>
          </template>
          <van-button size="small" plain @click="show = false">{{ $t('settings.share.closeAction') }}</van-button>
        </van-row>
      </van-row>
    </div>
  </van-dialog>

  <!-- 导入弹窗是本组件的兄弟节点而不是弹窗正文的后代：`.van-dialog{overflow:hidden}` 会把
       摆在正文里的第二层对话框连遮罩一起裁掉，而 MockImportDialog 自己也是 van-dialog，
       后打开的那枚靠 Vant 的自增 z-index 盖在前面这枚之上 -->
  <mock-import-dialog v-model:show="showImport" :remote="remoteSource" can-goto @goto="onGoto" />
</template>

<script lang="ts" setup>
import type { MainCallResult } from '@shared/ipc.api'
import { MOCK_SHARE_CODES } from '@shared/mock.errors'
import type { MockPackImportOptions, MockPackImportResult, MockPackPreviewResult } from '@shared/mock.pack'
import type {
  MockShareBackupEstimate, MockShareBackupProgress, MockShareBackupResult, MockShareCapabilityReading,
  MockShareChannel, MockShareConfig, MockShareRemoteOverview, MockShareSceneSummary,
  MockShareWebDavLevel,
} from '@shared/mock.share'
import type { MockShareCredentialInput, MockShareCredentialState } from '@shared/mock.share.credential'
import { showNotify } from 'vant'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatBytes } from '../../../common/format'
import { CommonStore } from '../../../store'
import type { MockImportSource } from './import-source'
import MockImportDialog from './MockImportDialog.vue'

const show = defineModel<boolean>('show', { required: true })
// 备份任务住在这一份组件里，`running` 向外镜像：场景页标题行那枚浮标读它，关掉弹窗也还能找回进度
const running = defineModel<boolean>('running', { required: true })

const { t, te } = useI18n()
const commonStore = CommonStore()

const busy = ref(false)
const progress = ref<MockShareBackupProgress>(null)
const status = ref({ text: '', problem: false })
const estimate = ref<MockShareBackupEstimate>(null)
const backup = ref<MockShareBackupResult>(null)
const lastBackup = ref<MockShareRemoteOverview>(null)
const lastBackupLoading = ref(false)
const lastBackupFailed = ref(false)
const lastBackupKnown = ref(false)
const overview = ref<MockShareRemoteOverview>(null)
const checkedKeys = ref<string[]>([])
const showImport = ref(false)
const remoteSource = ref<MockImportSource>(null)
const urlDraft = ref('')
// WebDAV 那三格的草稿与两份读数。口令草稿只在用户打字时有内容，保存成功就地清空——
// 「永不回填」不是一句注释，而是这一格从来没有能从主进程拿回口令的通路（读方向那个形状里没有它）。
const baseDraft = ref('')
const userDraft = ref('')
const secretDraft = ref('')
// S3 的坐标草稿与两把密钥：坐标是配置面的一部分，密钥与 WebDAV 口令同一套「只进不出」。
const s3EndpointDraft = ref('')
const s3RegionDraft = ref('')
const s3BucketDraft = ref('')
const s3PrefixDraft = ref('')
const s3PathStyleDraft = ref(true)
const accessKeyDraft = ref('')
const s3SecretDraft = ref('')
const credential = ref<MockShareCredentialState>(null)
const capability = ref<MockShareCapabilityReading>(null)
// 「探测中」只认测试连接那一条路径：备份同样吃 `busy`，共用一个标记会把那行读数说成正在探测
const probing = ref(false)
// 分段控件的选中项跟着配置走，点完再以配置回写一次：保存失败时配置没变，分段不许停在没生效的那一档。
// 关闭态下这一项停在「关闭以前那一档」而不是空着：整条置灰时它说的是「打开以后回哪儿」，不是「现在在用哪一档」。
const channelTab = ref<string>('dir')

const share = computed(() => commonStore.serverConfig.mockShare ?? { channel: 'off' as MockShareChannel })

/** 开与关的唯一说话人。判据仍是配置里那一格，开关自己不存状态：`channel === 'off'` 只有一种说法 */
const enabled = computed(() => share.value.channel !== 'off')

/** 重新打开回哪一档。配置一直是关闭（这功能从没开过）时留默认档 `dir`——三档里唯一不需要地址与凭据就能用的那档 */
const lastChannel = ref<Exclude<MockShareChannel, 'off'>>('dir')

const channelOptions = computed(() => [
  { label: t('settings.share.channelUrl'), value: 'url' },
  { label: t('settings.share.channelDir'), value: 'dir' },
  { label: t('settings.share.channelWebdav'), value: 'webdav' },
  { label: t('settings.share.channelS3'), value: 's3' },
])

/** 有没有清单可数、可勾：`dir`、`webdav`、`s3` 同一族，`url` 只读回一个整包 */
const hasManifest = computed(() => share.value.channel === 'dir'
  || share.value.channel === 'webdav' || share.value.channel === 's3')

/** 上次备份读数的来源；本机档跟着目录，云备份跟着已保存凭据里的端点，缺任一素材都不算读过 */
const lastBackupSource = computed(() => {
  const value = share.value
  if (value.channel === 'dir') return value.dir == null || value.dir === '' ? '' : `dir:${value.dir}`
  if (value.channel === 'webdav') {
    const state = credential.value
    return state?.channel === 'webdav' && state.hasCredential && state.baseUrl != null && state.baseUrl !== ''
      ? `webdav:${state.baseUrl}`
      : ''
  }
  if (value.channel === 's3') {
    const state = credential.value
    const ready = state?.channel === 's3' && state.hasCredential
      && (value.endpoint ?? '') !== '' && (value.bucket ?? '') !== ''
    return ready ? `s3:${value.endpoint}/${value.bucket}/${value.prefix ?? ''}` : ''
  }
  return ''
})

/**
 * 凭据读数与「现在这一档」配对：两档凭据分文件存，`credential` 这一格可能还留着上一档的答案，
 * 只认 `channel` 对得上的那一份，切档瞬间的按钮置灰就不会漏判。
 */
const hasCredential = computed(() => credential.value != null
  && credential.value.channel === share.value.channel && credential.value.hasCredential)

/**
 * 这一档能不能对外发请求。判据用严格 `=== true` 而不是 `!= null`：读数还没拿到（首次挂载那一下、
 * 或 `state()` 自己失败）时按钮该是灰的，而不是让人点下去拿一个 `credential=missing`。
 * 目录与订阅两档没有这一问——它们的素材就在配置里，缺了由状态那一格说话。
 */
const canUseRemote = computed(() => (share.value.channel !== 'webdav' && share.value.channel !== 's3')
  || hasCredential.value)

/** 三格一次提交，所以三格齐了才让按：地址与账号在契约里都是必填（口令留空 = 保持原值，§7 那张表） */
const credReady = computed(() => baseDraft.value.trim() !== '' && userDraft.value.trim() !== ''
  && (hasCredential.value || secretDraft.value !== ''))

const credNote = computed(() => hasCredential.value
  ? t('settings.share.webdavCredKeptNote')
  : t('settings.share.webdavCredAskNote'))

/** S3 一次提交坐标与两把密钥；缺任何一格都在按钮上先拦住，不让人点下去拿一个远端 403 */
const s3Ready = computed(() => s3EndpointDraft.value.trim() !== '' && s3RegionDraft.value.trim() !== ''
  && s3BucketDraft.value.trim() !== '' && accessKeyDraft.value.trim() !== ''
  && (hasCredential.value || s3SecretDraft.value !== ''))

/** Access Key ID 与 WebDAV 账号同一条：存过之后只回脱敏形态，原文不越过密钥链那道线 */
const accessKeyPlaceholder = computed(() => {
  const masked = credential.value?.channel === 's3' ? credential.value.accessKeyIdMasked : null
  return masked == null || masked === '' ? t('settings.share.s3AccessKeyPlaceholder') : masked
})

/**
 * 存过凭据之后，账号那一格摆的是脱敏读数（首字符 + 域名）而不是原文——回填原文就得让账号从密钥链
 * 流回渲染进程，§7 分家防的正是这件事。placeholder 因此是「认出是哪个账号」的最小补偿，
 * 而重输一次账号是它为这条边界付的代价，这句话写进 `webdavCredKeptNote` 而不藏在这里。
 */
const userPlaceholder = computed(() => {
  const masked = credential.value?.channel === 'webdav' ? credential.value.usernameMasked : null
  return masked == null || masked === '' ? t('settings.share.webdavUserPlaceholder') : masked
})

const budget = computed(() => estimate.value?.budget ?? null)

/**
 * 那行只读读数的**来源**。两条来路，同一份缓存（技术设计 §5.2 第一条硬规则：谁都不许为这一刻现探）：
 * - 测试连接 / 备份的回执优先：`source === 'default'` 说的是主进程刚读过缓存而里面没有结论
 *   （过期也算没有），这种时刻不许拿下面那条补成「有结论」；
 * - 还没有任何回执时，用预统计那份读数补一格：估算为了说清「按哪一档估的」本来就读过 `current()`，
 *   `probedAt` 非空即缓存里活着一条结论。不接这一条的话，重启之后明明上周探出来过，那行还只能说
 *   「未探测」，而这一格一个请求都没多付。
 */
const capabilityReading = computed<MockShareCapabilityReading>(() => {
  const value = capability.value
  if (value != null) return value
  const cost = budget.value
  // S3 的预算没有档位这回事（`PUT` 原子），只有 WebDAV 那一支带 `probedAt`
  return cost == null || cost.channel !== 'webdav' || cost.probedAt == null ? null
    : { level: cost.level, source: 'cache', methods: [], probedAt: cost.probedAt }
})

/**
 * 那行只读读数。四格各有各的说法，其中两格是裁决点名的：
 * - 「未探测」当且仅当 `source === 'default'`（§9），此刻 `probedAt` 是 null，一个时间都不许显示；
 *   还没有任何读数（刚进这一档、还没点测试连接）同样落在这三个字上——那正是它当时的实情。
 * - `source === 'cache'` 要把探测时刻一并显示：缓存的 TTL 是七天，用户得知道这句结论多旧。
 */
const capabilityText = computed(() => {
  if (probing.value) return t('settings.share.capabilityProbing')
  const value = capabilityReading.value
  if (value == null || value.source === 'default') return t('settings.share.capabilityUnknown')
  const labels: Record<MockShareWebDavLevel, string> = {
    L1: t('settings.share.levelAtomic'),
    L2: t('settings.share.levelSemiAtomic'),
    L3: t('settings.share.levelNonAtomic'),
  }
  // 刚探出来的不重复报一个「就是现在」的时间：那只会让读数在十秒内显得越来越旧
  if (value.source === 'probe') return `${labels[value.level]} · ${t('settings.share.capabilityJustProbed')}`
  const at = value.probedAt == null ? '' : t('settings.share.capabilityCached', { time: timeText(value.probedAt) })
  return at === '' ? labels[value.level] : `${labels[value.level]} · ${at}`
})

/**
 * 非 L1 时那句解释常驻、不折叠（§9），三档的说法照技术设计 §5.3 的「界面措辞」那一列抄，
 * L1 给的是同一列那句「与『本地目录』同一句话」。这一行一直存在：档位换了字面不许把行撑塌，
 * 而「常驻」在这里既是要求也是布局的保证。
 */
const capabilityNote = computed(() => {
  const value = capabilityReading.value
  if (value == null || value.source === 'default') return t('settings.share.levelNoteUnknown')
  const notes: Record<MockShareWebDavLevel, string> = {
    L1: t('settings.share.levelNoteAtomic'),
    L2: t('settings.share.levelSemi'),
    L3: t('settings.share.levelNoteNonAtomic'),
  }
  return notes[value.level]
})

const urlUnchanged = computed(() => urlDraft.value.trim() === (share.value.url ?? ''))
// 主进程 http/https 都放行，明文地址是风险不是填错，所以只在填的那一刻提示，不拦「应用」
const urlInsecure = computed(() => /^http:\/\//i.test(urlDraft.value.trim()))

// 一格四种说法：没开、开了但没选位置、选好了但还没测过、测过的读数（需求 10 节那 8 格的落点）
const statusText = computed(() => {
  if (status.value.text !== '') return status.value.text
  const value = share.value
  if (value.channel === 'off') return t('settings.share.statusOff')
  // 协议通道的「素材齐不齐」不在配置里问：地址与密钥根本不在配置文件，只问本机存没存着凭据（技术设计 §7）。
  // 读数还没拿到时不许写成「未配置凭据」——那是把一次还没发生的读取说成一个结论；
  // 而「未配置凭据」这一格要的是引导 + 按钮置灰，不是报成远端不可达（§9 第一格）。
  if (value.channel === 'webdav' || value.channel === 's3') {
    if (credential.value == null || credential.value.channel !== value.channel) {
      return t('settings.share.statusCredentialPending')
    }
    return hasCredential.value
      ? t('settings.share.statusIdle')
      : value.channel === 's3' ? t('settings.share.statusNoCredentialS3') : t('settings.share.statusNoCredential')
  }
  const ready = value.channel === 'dir' ? value.dir != null : value.url != null
  return ready ? t('settings.share.statusIdle') : t('settings.share.statusUnconfigured')
})

const estimateText = computed(() => {
  const value = estimate.value
  if (value == null) return t('settings.share.estimateUnknown')
  const parts = [t('settings.share.estimateValue', {
    scenes: value.scenes,
    records: value.records,
    bytes: formatBytes(value.bytes),
    written: formatBytes(value.writtenBytes),
    skipped: value.skipped,
  })]
  if (value.oversize.length > 0) parts.push(t('settings.share.oversizeNote', { count: value.oversize.length }))
  return parts.join(' · ')
})

// 预算读数住在读数区那行整幅说明里，不住值列：三段话连起来比值列宽，留在值列等于被省略号吃掉后半句，
// 而「发多少个请求」正是点「预统计」要看的那个数。文案一个字没改，只是换了住的地方。
// `budget` 为 null 说的是「这条通道没有请求墙」，不是「这个数没算出来」——所以整行不出现，
// 界面拿不到「0 个请求」这种既假又好看的读数（技术设计 §10 结论 ①）。
const budgetText = computed(() => {
  const value = estimate.value?.budget
  if (value == null) return ''
  const parts = [t('settings.share.budgetValue', { files: value.files, requests: value.requests })]
  // 「按哪一档估的」在数据里，就在句子里分这一句：`probedAt` 为 null 是这台端点还没探过，
  // 于是这一句是「按未探测时的默认方式估」，而不是某个具体档位的报价。S3 没有档位，这句话不出现。
  if (value.channel === 'webdav' && value.probedAt == null) parts.push(t('settings.share.budgetByDefaultLevel'))
  parts.push(t('settings.share.budgetNote'))
  return parts.join(' · ')
})

const progressText = computed(() => {
  if (running.value) {
    const value = progress.value
    if (value == null) return t('settings.share.backupWaiting')
    return t('settings.share.backupProgress', {
      done: value.scenesDone,
      total: value.sceneTotal,
      records: value.records,
      written: formatBytes(value.writtenBytes),
    })
  }
  const value = backup.value
  if (value != null) {
    const base = t('settings.share.backupResult', {
      scenes: value.scenes,
      records: value.records,
      bytes: formatBytes(value.bytes),
      written: formatBytes(value.writtenBytes),
      skipped: value.skipped,
      time: timeText(value.createdAt),
    })
    return value.failed.length > 0
      ? `${base} ${t('settings.share.backupFailedNote', { count: value.failed.length })}`
      : base
  }
  if (lastBackupLoading.value) return t('settings.share.backupLoading')
  if (lastBackupFailed.value) return t('settings.share.backupReadFailed')
  if (!lastBackupKnown.value) return t('settings.share.notRead')
  const last = lastBackup.value
  if (last == null) return t('settings.share.backupUnknown')
  const parts = [t('settings.share.checkDir', {
    scenes: last.scenes.length,
    records: last.records,
    bytes: formatBytes(last.bytes),
  })]
  if (last.createdAt != null) parts.push(t('settings.share.checkAt', { time: timeText(last.createdAt) }))
  if (last.unavailable.length > 0) parts.push(t('settings.share.backupFailedNote', { count: last.unavailable.length }))
  return parts.join(' · ')
})

const sceneSummary = computed(() => {
  const value = overview.value
  if (value == null) return ''
  const base = value.scenes.length === 0
    ? t('settings.share.checkEmpty')
    : t('settings.share.sceneCount', { count: value.scenes.length, records: value.records, bytes: formatBytes(value.bytes) })
  return value.unavailable.length > 0
    ? `${base} ${t('settings.share.unavailableNote', { count: value.unavailable.length })}`
    : base
})

/**
 * 底部动作行左侧那句常驻说明：有清单的通道说「只新增与覆盖，不删本地」（需求 11.3 给这条通道唯一的
 * 安全承诺，它必须一直在界面上，只写在文档里等于没写），订阅通道说「取回的是整个包、按场景勾选只在
 * 备份目录与云备份两档下可用」——那句跟着「取回并预览」这一枚按钮走。
 */
const footNote = computed(() => hasManifest.value
  ? t('settings.share.restoreNote')
  : share.value.channel === 'url' ? t('settings.share.readUrlHint') : '')

// 只认清单上真实存在的键，顺序也按清单：勾完又重读一次的话，过期键不该被一起导进去
const selectedKeys = computed(() =>
  (overview.value?.scenes ?? []).filter(scene => checkedKeys.value.includes(scene.key)).map(scene => scene.key))

/**
 * 「查看场景」交回宿主那一页去做：这个弹窗住在 Mock 场景管理里面，选中场景走的是与列表点击同一条路径
 * （含未保存改动的确认）。原先它挂在设置页，`openMockRuleMgr` 在那条路由上根本 provide 不到，
 * 「结果页跳场景」因此从来没有出现过——搬进场景页顺带把这条路接通，弹窗本身让位给列表。
 */
const emit = defineEmits<{ goto: [ruleId: string] }>()

function onGoto(ruleId: string) {
  showImport.value = false
  emit('goto', ruleId)
}

// 配置是这一段唯一的真相：开关、分段条选中项、「打开以后回哪一档」都从它派生。
// 关闭态下分段条停在 lastChannel 而不是空着——置灰的那条说的是「打开以后回哪儿」，不是「现在在用哪一档」。
watch(() => share.value.channel, (channel) => {
  if (channel !== 'off') lastChannel.value = channel
  channelTab.value = channel === 'off' ? lastChannel.value : channel
}, { immediate: true })

let lastBackupRequest = 0
watch([show, lastBackupSource], ([visible, source]) => {
  if (!visible || source === '') {
    lastBackupRequest += 1
    lastBackup.value = null
    lastBackupLoading.value = false
    lastBackupFailed.value = false
    lastBackupKnown.value = false
    return
  }
  void loadLastBackup()
}, { immediate: true })

onMounted(() => {
  urlDraft.value = share.value.url ?? ''
  fillS3Drafts()
  // 凭据不在配置文件里，所以 `updateServerConfig` 那份读数带不出「本机存没存着凭据」——
  // 协议通道必须由渲染层单独问一次，否则状态那格会把「还没读过」显示成「未配置凭据」。
  if (share.value.channel === 'webdav' || share.value.channel === 's3') void loadCredential(share.value.channel)
  // 进度订阅挂在这一份常驻组件上（`van-dialog` 关掉只是隐藏），所以弹窗关着的时候备份进度照样收得到
  window.mainApi?.onMockShareProgress((value) => {
    if (value == null) return
    running.value = true
    progress.value = value
    // 备份一跑起来，之前那份「还没写出去」的预统计就读不到了，留着等于两个口径摆在一起
    estimate.value = null
  })
})

onBeforeUnmount(() => window.mainApi?.offMockShareProgress())

function timeText(at?: number): string {
  if (at == null || !Number.isFinite(at)) return ''
  const date = new Date(at)
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString()}`
}

function sceneMetaText(scene: MockShareSceneSummary): string {
  return t('settings.share.sceneMeta', {
    records: scene.records,
    bytes: formatBytes(scene.bytes),
    shards: scene.shards,
  })
}

/** 换通道、换目录、换地址之后，之前那份远端读数就不属于现在这个位置了 */
function reset() {
  status.value = { text: '', problem: false }
  estimate.value = null
  backup.value = null
  overview.value = null
  checkedKeys.value = []
  progress.value = null
  running.value = false
  // 档位读数绑的是「这台端点能不能信 MOVE」，换了地址、账号或通道就换了缓存键，上一句结论不属于现在这个位置。
  // `credential` 不在这里清：它说的是本机存没存着凭据，与界面这一档连哪儿无关——换目录不该抹掉读过的本机状态。
  capability.value = null
}

/** S3 坐标草稿跟着配置走：换档回来、首次挂载都从当前配置回填一次 */
function fillS3Drafts() {
  s3EndpointDraft.value = share.value.endpoint ?? ''
  s3RegionDraft.value = share.value.region ?? ''
  s3BucketDraft.value = share.value.bucket ?? ''
  s3PrefixDraft.value = share.value.prefix ?? ''
  s3PathStyleDraft.value = share.value.forcePathStyle !== false
}

async function save(next: MockShareConfig): Promise<boolean> {
  try {
    const config = await window.mainApi?.updateBizConfig(JSON.stringify({ ...commonStore.serverConfig, mockShare: next }))
    if (config) commonStore.updateServerConfig(config)
    return true
  } catch (err: any) {
    showNotify({ type: 'warning', message: t('settings.sys.saveConfigFailed', { reason: err?.message ?? err }) })
    return false
  }
}

/**
 * 分段点击之后一律以配置回写选中项：`save` 失败时配置没变，分段必须弹回原来那一档，
 * 不然界面会停在「看着已切过去、底下的动作还是上一档」的状态——那比一次失败的保存更贵。
 */
async function onChannelTabChange(name: string | number) {
  const channel = String(name) as MockShareChannel
  if (channel === share.value.channel) return
  reset()
  if (channel === 'url') urlDraft.value = share.value.url ?? ''
  if (channel === 's3') fillS3Drafts()
  // 凭据按档取：`credential` 这一格可能还留着上一档的答案，换档必须清掉再问本机。
  // 切走不必删盘上的另一档——两档分文件存，切回来还是同一条答案。
  credential.value = null
  if (channel === 'webdav' || channel === 's3') void loadCredential(channel)
  await save({ ...share.value, channel })
  channelTab.value = share.value.channel
}

/**
 * 开关写的也只是 `channel`：开就写回 `lastChannel`，关就写 `'off'`，其余两格照原样带过去——
 * 与分段点击走同一个 `save`、同一份补偿（保存失败时配置没变，开关读回原位，界面不停在「看着已开、动作还按关闭态摆」）。
 */
async function onEnabledChange(next: boolean) {
  const channel: MockShareChannel = next ? lastChannel.value : 'off'
  if (channel === share.value.channel) return
  reset()
  if (channel === 'url') urlDraft.value = share.value.url ?? ''
  if (channel === 's3') fillS3Drafts()
  credential.value = null
  if (channel === 'webdav' || channel === 's3') void loadCredential(channel)
  await save({ ...share.value, channel })
}

async function onPickDir() {
  const picked = await window.mainApi?.selectFolder()
  // 取消目录选择不是失败，这一格什么都不改
  if (picked == null || picked === '') return
  reset()
  await save({ ...share.value, channel: 'dir', dir: picked })
}

async function onClearDir() {
  if (!share.value.dir) return
  reset()
  await save({ ...share.value, channel: 'dir', dir: '' })
}

async function onApplyUrl() {
  const url = urlDraft.value.trim()
  if (url === '') return
  reset()
  await save({ ...share.value, channel: 'url', url })
}

/**
 * 读方向的三条命令共用这一个入口：`state()` 与另两条的差别只在「带不带正文」。
 *
 * 只有成功路径才写 `credential`——失败时主进程给的是错误码，那一刻「本机存没存着」这件事是**读不出来**，
 * 不是「没存」。留旧值加状态行那句故障说明，比把它摆成「未配置凭据」诚实：后者会把人引去重输一遍口令，
 * 而实情是这台机器上可能好端端存着一条。
 */
async function loadCredential(channel: 'webdav' | 's3') {
  const value = await call(() => window.mainApi.mockShareCredentialState(channel))
  if (value == null) return
  credential.value = value
  // 地址回填、账号不回填：读方向的形状里只有 `usernameMasked`，回填原文就得让账号从密钥链里流回渲染进程，
  // 而 §7 分家的全部理由就是「能反推到具体人的身份不越过这条线」。代价是换口令时要重输一次账号。
  if (value.channel === 'webdav' && value.baseUrl != null && baseDraft.value.trim() === '') {
    baseDraft.value = value.baseUrl
  }
}

/**
 * 三格一次提交（`set` 只有一个端点，没有「只存地址」那条命令）：地址与账号单独落盘会产出
 * 「一条对不上号的凭据」，那种失败下一次一定长成 401。
 */
async function onSaveCredential() {
  const input: MockShareCredentialInput = {
    channel: 'webdav',
    baseUrl: baseDraft.value.trim(),
    username: userDraft.value.trim(),
    // 口令不 trim：首尾空格属于口令本身，替用户删掉一个字符的失败模式是「每次都 401」。
    // 留空也不是「清空口令」，契约里它是「保持原值」（§7 那张表），界面因此能只改地址而不逼人重输。
    secret: secretDraft.value,
  }
  const value = await call(() => window.mainApi.mockShareSetCredential(input))
  if (value == null) return
  credential.value = value
  // 落盘成功就把草稿清空，界面上从此不再有第二份比 `credential.enc` 更好拿到的明文；
  // 留着它，下一次点保存还会把它当成「用户新打的字」写回去，而那时它早该是「保持原值」。
  secretDraft.value = ''
  // 换端点身份等于换缓存键，之前那句档位结论不再属于现在这台端点；状态行随后被「已保存」接管。
  reset()
  setStatus(t('settings.share.credentialSaved'), false)
}

async function onClearCredential() {
  const value = await call(() => window.mainApi.mockShareClearCredential('webdav'))
  if (value == null) return
  credential.value = value
  // 地址与账号留在草稿里：清除删的是本机存着的那份凭据，不是用户想连哪个端点。
  // 一起抹掉会让人在「其实只想换个口令」的场景下重抄一遍 URL，而那正是最容易填错的一格。
  secretDraft.value = ''
  reset()
  setStatus(t('settings.share.credentialCleared'), false)
}

/**
 * S3 的坐标与两把密钥一次提交：坐标先落配置文件，凭据再落密钥链。
 * 坐标那一步失败就停手——地址没存住却把密钥写进去，下一次会拿「新密钥 + 旧地址」去请求，
 * 而那种组合在远端只会回一个 403，排查时看不出是哪一半错了。
 */
async function onSaveS3() {
  if (!s3Ready.value) {
    setStatus(t('settings.share.s3FillRequired'), true)
    return
  }
  const prefix = s3PrefixDraft.value.trim().replace(/^\/+|\/+$/g, '')
  const saved = await save({
    ...share.value,
    channel: 's3',
    endpoint: s3EndpointDraft.value.trim(),
    region: s3RegionDraft.value.trim(),
    bucket: s3BucketDraft.value.trim(),
    prefix: prefix === '' ? undefined : prefix,
    forcePathStyle: s3PathStyleDraft.value,
  })
  if (!saved) return
  const value = await call(() => window.mainApi.mockShareSetCredential({
    channel: 's3',
    accessKeyId: accessKeyDraft.value.trim(),
    secretAccessKey: s3SecretDraft.value,
  }))
  if (value == null) return
  credential.value = value
  s3SecretDraft.value = ''
  reset()
  setStatus(t('settings.share.credentialSaved'), false)
}

async function onClearS3Credential() {
  const value = await call(() => window.mainApi.mockShareClearCredential('s3'))
  if (value == null) return
  credential.value = value
  s3SecretDraft.value = ''
  reset()
  setStatus(t('settings.share.credentialCleared'), false)
}

function setStatus(text: string, problem: boolean) {
  status.value = { text, problem }
}

/** 主进程把错误码带回来而不是抛异常（结构化克隆会丢掉 MockError.code），这里统一拆信封 */
async function call<T>(run: () => Promise<MainCallResult<T>>): Promise<T | null> {
  busy.value = true
  try {
    const result = await run()
    if (result.status === 'ok') return result.data ?? null
    if (result.status === 'canceled') {
      setStatus(t('settings.share.canceled'), false)
      return null
    }
    setStatus(problemText(result), true)
    return null
  } finally {
    busy.value = false
  }
}

/** 码表里的码按 mock.share 的文案说话，表外的（例如原始异常消息）照原文显示 */
function problemText(result: MainCallResult<unknown>): string {
  const code = result.code
  if (code == null || !(MOCK_SHARE_CODES as readonly string[]).includes(code) || !te(`mock.share.${code}`)) {
    return result.detail ?? t('settings.share.failed')
  }
  const text = t(`mock.share.${code}`)
  return result.detail == null || result.detail === '' ? text : `${text}（${result.detail}）`
}

async function onCheck() {
  // 「探测中」只挂在这一条路径上：§5.2 把「为这一刻现探」只给测试连接，备份拿的是缓存读数，
  // 共用这个标记会把那行读数说成正在付请求——而它一个都没多付。
  const willProbe = share.value.channel === 'webdav'
  if (willProbe) probing.value = true
  const value = await call(() => window.mainApi.mockShareCheck())
  // 失败路径也要落下这面旗：`call` 里的 finally 只关 `busy`，旗留着就等于界面永久停在「探测中」。
  if (willProbe) probing.value = false
  if (value == null) return
  // 档位由这格回执单独带出来，不进上面那句状态文案：两个读数各说各的，混在一行会让「状态」那一格
  // 在目录档与 WebDAV 档说不同的话，而 §9 要的是那一行常驻可见。
  capability.value = value.capability ?? null
  setStatus(t('settings.share.checkOk'), false)
}

async function onEstimate() {
  const value = await call(() => window.mainApi.mockShareEstimate())
  if (value != null) estimate.value = value
}

async function onBackup() {
  running.value = true
  progress.value = null
  const value = await call(() => window.mainApi.mockShareBackup())
  running.value = false
  progress.value = null
  if (value == null) return
  backup.value = value
  // 这一格要的不是「上一次测试连接探出了什么」，而是「这一次写的时候究竟按哪一档行事」：主进程在跑完
  // 之后转交 `current()`，零额外请求，因而矛盾自愈改掉的档位也会从这里自己走出来（§9「档位与实际矛盾」）。
  capability.value = value.capability ?? null
  // 远端内容刚被这次备份改掉，之前那份清单和预统计同时过期
  overview.value = null
  checkedKeys.value = []
  estimate.value = null
  const base = t('settings.share.backupDone', { scenes: value.scenes, records: value.records })
  setStatus(value.failed.length > 0
    ? `${base} ${t('settings.share.backupFailedNote', { count: value.failed.length })}`
    : base, value.failed.length > 0)
}

function onCancel() {
  void window.mainApi?.mockShareCancel()
}

/** 打开或换端点时只读清单；没有清单是正常空态，其他失败不能冒充「还没备份过」 */
async function loadLastBackup(preview = false) {
  if (lastBackupSource.value === '' || running.value) return
  const request = ++lastBackupRequest
  lastBackupLoading.value = true
  lastBackupFailed.value = false
  backup.value = null
  if (preview) busy.value = true
  try {
    const result = await window.mainApi.mockShareOverview()
    if (request !== lastBackupRequest) return
    if (result.status === 'ok') {
      const value = result.data ?? null
      lastBackup.value = value
      lastBackupKnown.value = true
      if (preview) {
        overview.value = value
        checkedKeys.value = []
        setStatus(t('settings.share.checkOk'), false)
      }
      return
    }
    if (result.status === 'canceled') {
      if (preview) setStatus(t('settings.share.canceled'), false)
      return
    }
    lastBackup.value = null
    lastBackupKnown.value = false
    if (preview) {
      overview.value = null
      checkedKeys.value = []
    }
    if (result.code === 'remoteNotFound') {
      lastBackupKnown.value = true
      if (preview) setStatus(t('settings.share.checkOk'), false)
      return
    }
    lastBackupFailed.value = true
    setStatus(problemText(result), true)
  } finally {
    if (request === lastBackupRequest) lastBackupLoading.value = false
    if (preview) busy.value = false
  }
}

async function onReadOverview() {
  await loadLastBackup(true)
}

function unwrap<T>(run: Promise<MainCallResult<T> | undefined>): Promise<T> {
  return run.then((result) => {
    if (result == null) throw new Error(t('settings.share.failed'))
    if (result.status === 'ok' && result.data != null) return result.data
    // 带上 code：导入弹窗那一行按码表说话（那些文案讲的是「这个包为什么读不出来」）
    const error: any = new Error(problemText(result))
    error.errorCode = result.code
    error.detail = result.detail
    throw error
  })
}

function onRestore() {
  const isUrl = share.value.channel === 'url'
  const keys = isUrl ? [] : selectedKeys.value
  if (!isUrl && keys.length === 0) return
  const preview = (options: MockPackImportOptions): Promise<MockPackPreviewResult> =>
    unwrap(window.mainApi?.mockSharePreview(keys, options))
  const importPack = (options: MockPackImportOptions): Promise<MockPackImportResult> =>
    unwrap(window.mainApi?.mockShareImport(keys, options))
  remoteSource.value = {
    label: isUrl ? (share.value.url ?? '') : t('settings.share.remoteScenes', { count: keys.length }),
    preview,
    import: importPack,
  }
  showImport.value = true
}
</script>

<style scoped>
/* 开关钉在标题行右缘。标题行的横向沟道已由 global.css 的 `.van-dialog__header` 给（标题与正文同列），
   这一行不再补第二次——补了就是两档沟道，标题会比正文右移一格。
   行高仍由 header 那 24px 撑住（开关盒高 md×1.2 比它矮，说明那截的行盒直接继承这 24px），
   标题行里多这两件都不改变弹窗高度。 */
.share-head {
  align-items: center;
  display: flex;
  gap: var(--app-sp-sm);
  justify-content: space-between;
}

/* 开关是定尺寸控件，标题偏长时不参与收缩 */
.share-head :deep(.van-switch) {
  flex: none;
}

/* 固定高度 + 单一滚动区，与 MockImportDialog 的 `.import-body` 同一档（24 × md 与 55vh 取小）：
   弹窗高度不随内容跳动，滚动只发生在正文里。横向沟道归本容器，cell 那 16px 一并交给它，
   于是分段条、field 标签、读数行的外缘落在同一条竖线上。 */
.share-shell {
  --van-cell-horizontal-padding: 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: min(calc(var(--van-font-size-md) * 24), 55vh);
  padding: var(--van-padding-xs) var(--app-dialog-gutter) var(--van-padding-md);
}

/* 说明在标题行里吃的是剩余宽度，收缩顺序靠 base size 表达：`flex: 1 1 0` 让它的收缩权重是 0
   （权重 = shrink × base size），一行装不下时先归零的是它，标题与开关都不让位；截断三件走 global `.truncate`。
   Vant 把 `.van-dialog__header` 的字重定成 600，而这一族说明在页面别处都是正常字重，不补这一条它就像标题的第二截
   （与 Onboarding 的 `.onboarding-subtitle` 同形）。`margin-left` 同理加在这一截而不是整行的 `gap` 上：
   标题与说明都是 CJK，只隔一行 `gap`（md×0.3）会被连读成一句，而说明与开关之间那一档不必放宽。 */
.share-scope {
  flex: 1 1 0;
  min-width: 0;
  margin-left: var(--app-sp-md);
  font-weight: normal;
}

/* 次级说明一律改读 -2：global .hint 用的 --van-text-color-3 在暗色被 Vant 钉成 #4d4d4d，压在深色底上读不出。
   读数下面那两行说明（预算、档位解释）也在这一组里：洼地面还在的最后一版量得它 1.49（浅色）/ 1.72（暗色），
   比同一组读数的标题（-2 ⇒ 2.64 / 2.93）还淡，等于最重要的那半句话最看不清。 */
.share-scope,
.share-missing,
.share-head-label,
.share-scene-meta,
.share-cred-note,
.share-config-note,
.share-foot-note,
.share-unavailable,
.share-readout-note {
  color: var(--van-text-color-2);
}

.share-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* 分段条住在滚动区之外，所以它不需要 sticky、z-index 或一份补出来的底色：清单再长也只滚它下面那块内容，
   没有内容从条背后滚过去。`flex: none`：固定行不参与压缩。 */
.share-tabs {
  flex: none;
}

/* 分段只管选档，四档的内容由下面的配置区按同一把读数渲染：把表单塞进 tab 面板会让每档各持一块高度，
   固定高度的弹窗里那块高度反过来顶住滚动区 */
.share-tabs :deep(.van-tabs__content) {
  display: none;
}

.share-config {
  position: relative;
  padding-top: var(--app-sp-xs);
}

.share-dir-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--app-sp-sm);
}

/* 组底线由组容器画，不能指望组里最后一行自己带线：
   Vant 那条隐藏线是 `.van-cell:last-child:after,.van-cell--borderless:after{display:none}`，
   只读 URL 档的 `.share-config` 只有一个子节点，那枚 field 正是 `:last-child`，线被静默收掉
   （实测伪元素 computed `display:none`、border 仍在）；本机目录、WebDAV 两档的末子节点是说明行或凭证行，根本不是 cell，
   连可收的线都没有。洼地面还在的时候这条分界由面自己的边缘承担，第三批撤面时没有补上承载物。
   读数行之间不在这里补：那些 cell 不再传 `:border="false"`，线由 Vant 自己画，与全站行线本来就是同一条规则，
   而「真收尾那一格不画线」也由 Vant 的 `:last-child` 承担——只有配置组这一界必须容器来画，因为它末尾不是 cell。
   配置组里传 `:border="false"` 的是「备份目录」那枚 field 与 WebDAV 的口令格那枚：它们下面那句说明（口令格是说明 +
   保存/清除同一行）属于这一行，线压在两者之间会把说明推到分界之外（2026-11-28 用户「框选的 note 放在分割线内」）；
   组底那道仍由这里画，收掉 cell 的线不会让它消失。
   远端场景的勾选框不是 cell：组标题下不画线，清单行之间仍由这里补线，末行用 `:not(:last-child)` 收线。
   几何照 `global.css` 的 `.van-cell:after`：左右读同一个 `--van-cell-horizontal-padding`（本弹窗外壳把它设成 0，
   于是线只铺满场景值列，不穿过标题列），颜色与压细都取 cell 那一份 token，不留第二处定义。 */
.share-config:after,
.share-scene:not(:last-child):after {
  position: absolute;
  box-sizing: border-box;
  content: ' ';
  pointer-events: none;
  right: var(--van-cell-horizontal-padding);
  bottom: 0;
  left: var(--van-cell-horizontal-padding);
  border-bottom: 1px solid var(--van-cell-border-color);
  transform: scaleY(0.5);
}

/* 「备份目录」那一格是本页唯一还在 Vant 值列里的读数（右边有按钮争宽度），所以两条都要留着：
   值列自己收缩（Vant 的 `.van-field__value{overflow:visible}` 顶掉了 `.van-cell__value` 自带的
   `overflow:hidden`，不给这一条，长路径会把右侧动作整组挤出描边、行高从 52.5 撑到 76.5），
   以及值文本吃剩余宽度并截断（路径太长是本机实情，用省略号 + 悬浮看全文，与记录名同一口径）。 */
.share-config :deep(.van-cell__value) {
  min-width: 0;
}

/* 「订阅地址」这行右侧那枚「应用」比文字行盒高（small 按钮 md×2.5 对 cell 行盒 md×1.9），而标签的行盒
   只有文字那么高、贴在行顶，标题就比输入框与按钮高出一截（md13 实测 −4.38px）。
   不用同页「备份目录」那格的 `center`：它是对整个值列居中，而这一格下面还会挂一行明文 http 提示，
   居中的对象就变成「输入框 + 提示」（实测 +12.00px，比不修更歪）。给标签一个与同行按钮等高的行盒，
   两种状态都对齐输入框（−0.37 / −0.38px），行高与格高都不变。 */
.share-field-url :deep(.van-field__label) {
  line-height: var(--van-button-small-height);
}

.share-value {
  flex: 1;
  min-width: 0;
  color: var(--van-text-color);
}

/* 读数的深浅交给 Vant cell 自己那两把颜色变量，不再覆写元素 color：标题列没有自己的 color 规则、
   继承 `.van-cell` 根上的 --van-cell-text-color，值列读 --van-cell-value-color，
   而 Vant 默认定的正是「标题跟正文、值列淡一档」，这一族读数要的恰好是反过来那一档。 */
.share-readout {
  --van-cell-text-color: var(--van-text-color-2);
  --van-cell-value-color: var(--van-text-color);
}

/* cell 的标题列默认与值列各 flex:1（各占一半），会和上面 field 那 6.2em 的固定标签列错开，
   所以照 field 的同一份 token 对齐，标签右缘与上下两行落在同一条竖线上。 */
.share-readout :deep(.van-cell__title) {
  flex: none;
  width: var(--van-field-label-width);
  margin-right: var(--van-padding-sm);
  text-align: right;
}

/* 值列整幅可换行，不设截断：这些句子（预统计、立即备份、远端清单摘要）在任何档宽下都要读全。
   连接状态那格右侧有按钮，所以只有它另走截断；预统计虽然也有按钮，但读数与说明仍要读全。 */
.share-status {
  /* `truncate` 那三条（nowrap + hidden + ellipsis）要落在盒子上才截得动，而插槽里这枚 span 默认是行内盒：
     补 `display: block` 让它自己变成那个盒子，`.share-scene-name`、`.share-foot-note` 两个截断点同形——
     这样 `v-tip` 的锚点就是可见那一段，而不是溢出到列外、看不见却可悬停的一截。 */
  display: block;
}

.share-readout-action {
  flex: none;
  margin-left: var(--app-sp-sm);
  white-space: nowrap;
}

.share-readout :deep(.van-cell__value) {
  text-align: left;
  min-width: 0;
}

/* 说明已在值列里：左缘由值列给、下的留白由 cell 自己的内边距给，不再抄一遍标签列宽。
   这里只补 Vant 说明行那两档——上距与行高读 cell label 的 token，字号仍走 global `.hint` 的 sm。
   顺带把第九批登记的那条代价关掉：解释已在同一格里，收尾线不再夹在读数与它的解释之间。 */
.share-readout-note {
  margin-top: var(--van-cell-label-margin-top);
  line-height: var(--van-cell-label-line-height);
}

.share-capability {
  gap: var(--app-sp-md);
}

.share-capability-value {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 40%;
}

.share-capability .share-readout-note {
  flex: 1 1 0;
  min-width: 0;
  margin-top: 0;
  text-align: right;
}

.share-cred {
  display: flex;
  align-items: center;
  gap: var(--app-sp-lg);
  padding-top: var(--app-sp-sm);
}

.share-cred .van-button {
  flex: none;
}

/* 按钮组顶到行尾：auto 外边距吃掉的是说明与第一枚按钮之间那段空隙（`gap` 仍留在两者之间）。
   钉住第一枚而不是给容器 space-between——三个元素时说明会被推到正中。 */
.share-cred .van-button:first-of-type {
  margin-left: auto;
}

/* 说明在 flex 行里要能被压：flex item 默认 `min-width: auto`，不显式给 0 它就不肯缩，
   省略号永远不生效、按钮被顶出描边（第八批那格目测缺陷的同一个机制）。
   截断三件套本身（overflow/text-overflow/white-space）走全局 `.truncate`，不在这里重复定义。 */
.share-cred .share-cred-note {
  min-width: 0;
}

.share-config-note {
  padding-top: var(--app-sp-tight);
}

/* path-style 勾选不是 cell，自己补一行内边距，与上下 field 的沟道对齐 */
.share-config-check {
  padding: var(--app-sp-sm) 0;
}

/* 线要落在两组之间，不能压在上一行文字的下沿：配置组以 field 收尾时下内边距（cell 那档）已经把线顶开，
   以说明行或凭证行收尾时它们只写了上内边距，实测墨迹下沿距线 0.5px——读起来像给那句说明画了下划线，
   而不是组与组之间的分界。只补「真的收尾那一条」，组中部的说明行一概不动。
   读数行的说明不在这张名单里：它自带下内边距（与值列同一条左缘那档内边距），线本来就没压到字。 */
.share-config>.share-config-note:last-child,
.share-config>.share-cred:last-child {
  padding-bottom: var(--van-cell-vertical-padding);
}

/* 失败与「配了但残缺」共用这一档，比正文弱、比说明强（暗色下不用灰阶）：直接写在值文本上，
   值文本从主文本色换成 warning，两档深浅仍在一行里 */
.is-problem {
  color: var(--van-warning-color);
}

/* 这一族的文字档由这里给：场景名原先没被赋过字号，一路继承 `.van-dialog` 的 `--van-dialog-font-size`
   （= lg = 设置值 + 6），比同弹窗的读数行（cell 的 md）大一档，成了整个弹窗里最大的一段字。
   次级那两截（每行的读数、清单末尾那句不可用说明）仍由 global `.hint` 给 sm，不跟在这里。 */
.share-scenes {
  display: grid;
  grid-template-columns: var(--van-field-label-width) minmax(0, 1fr);
  column-gap: var(--van-padding-sm);
  font-size: var(--van-font-size-md);
  padding: var(--app-sp-xs) 0 var(--app-sp-sm);
}

/* 标题与上方读数共用标签列宽、沟道与右对齐，首条场景仍与它同排。 */
.share-scenes-head {
  grid-column: 1;
  align-self: start;
  padding: var(--van-cell-vertical-padding) 0;
  line-height: var(--van-cell-line-height);
}

.share-head-label {
  display: block;
  text-align: right;
}

.share-scene-list {
  grid-column: 2;
  min-width: 0;
}

/* 清单落在值列，行高与留白仍读 cell token；多出的宽度由场景名截断承接。 */
.share-scene {
  position: relative;
  margin: 0;
  padding: var(--van-cell-vertical-padding) 0;
}

/* 勾选框标签那一格自己是场景名 + 读数两段：名称吃剩余宽度并截断，读数靠右不收缩。
   `flex: 1`：标签默认是 `flex: 0 1 auto`，短名字时它只占内容宽、读数会紧跟在名字后面而不是钉到行尾，
   上面读数那一列的右缘就没有对应物。
   行高不留在 Vant 给 checkbox 的那档（`--van-checkbox-size` = md×1.2，是给单枚行内勾选框定的，
   14px 的字排在 16.8px 的行盒里、上下只剩 1.4px），改读 cell 那一档 md×1.9——与同弹窗上面那些
   读数行同一个行高来源。 */
.share-scene :deep(.van-checkbox__label) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1;
  gap: var(--app-sp-lg);
  min-width: 0;
  line-height: var(--van-cell-line-height);
}

.share-scene-name {
  min-width: 0;
}

.share-scene-meta {
  flex: none;
}

/* 与清单值列同左缘；它只说明读不到正文的场景，不是组收尾话。 */
.share-unavailable {
  grid-column: 2;
  padding-top: var(--app-sp-sm);
}

/* 底部动作行贴底常驻（`margin-top: auto` 是固定高度弹窗里按钮行的既有做法）：
   「恢复所选」从清单底下那一行搬到这里，滚到清单任何位置都按得到，行高也不随清单长短跳动 */
.share-actions {
  flex: none;
  margin-top: auto;
  padding-top: var(--app-sp-sm);
}

/* 收缩顺序靠 base size 表达，不靠 shrink 权重：`flex: 1 1 0` 让这句在收缩分配里的权重是 0
   （权重 = shrink × base size），剩余空间全归它（grow），一行装不下时也由它先归零，压不到按钮组。
   断行判定用的也是 base size，所以外层那条 `:wrap="false"` 在正常档里读数不变，只有「按钮单行本身也
   放不下」那一档才承重（见 `.share-foot-buttons`）。截断是 2026-11-27 的裁决，全文走 `v-tip`。 */
.share-foot-note {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 按钮组的排版全部交给 Vant：`display/flex-wrap` 由 `.van-row`，居中与右对齐由 `van-row--align-center` /
   `van-row--justify-end`，间距由全站那一条 `.actions-bar`（与导出、导入、记录面板、冲突弹窗四处动作行同一档）。
   原先这里是手写的一份同款。
   组内保留折行能力，但它现在只是最后兜底：说明先归零之后，单行按钮本身也放不下时才折成第二行，
   而不是让最后那枚「关闭」整枚越出 `.van-dialog{overflow:hidden}` 的右缘——越出去命中测试打在遮罩上＝按不到。
   折行时行高由固定的外壳吃，正文滚动区自己缩 0.4 档，弹窗高度不动。 */
.share-foot-buttons {
  min-width: 0;
}

.share-foot-buttons .van-button {
  flex: none;
  white-space: nowrap;
}
</style>
