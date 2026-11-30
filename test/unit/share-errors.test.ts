import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MOCK_CONFLICT_CODES, MOCK_ERROR_CODES, MOCK_PACK_CODES, MOCK_SHARE_CODES, MOCK_SERVER_CODES, MOCK_VALIDATION_CODES,
} from '@shared/mock.errors'
import en from '../../src/lang/en'
import zhCN from '../../src/lang/zh-CN'

// mock.share.* 与 mock.pack.* 同样是「数据字面量当键、由界面动态拼键交给 $t」，没有 te() 兜底：
// 码表与两侧文案任缺其一，远端失败就显示成原始键名——而远端失败恰恰是最需要一句人话的那类错误。
// 断言照 pack-errors.test.ts 抄，不发明第二套闸门。
describe('v1.3 云共享码表与 i18n', () => {
  const shareKeys = (messages: any) => Object.keys(messages?.mock?.share ?? {})

  it('第五组自身无重复，且与其他四组互不重叠', () => {
    assert.equal(new Set(MOCK_SHARE_CODES).size, MOCK_SHARE_CODES.length)
    const others = new Set<string>([
      ...MOCK_VALIDATION_CODES, ...MOCK_SERVER_CODES, ...MOCK_CONFLICT_CODES, ...MOCK_PACK_CODES,
    ])
    for (const code of MOCK_SHARE_CODES) {
      assert.equal(others.has(code), false, `${code} 同时存在于云共享码表与既有码表`)
    }
  })

  it('第五组并入全表', () => {
    const all = [
      ...MOCK_VALIDATION_CODES, ...MOCK_SERVER_CODES, ...MOCK_CONFLICT_CODES, ...MOCK_PACK_CODES, ...MOCK_SHARE_CODES,
    ]
    assert.deepEqual([...MOCK_ERROR_CODES].sort(), all.sort())
  })

  it('中英两侧的 mock.share 键集与码表完全相等', () => {
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      assert.deepEqual(
        shareKeys(messages).sort(),
        [...MOCK_SHARE_CODES].sort(),
        `${locale} 的 mock.share 键集与 MOCK_SHARE_CODES 不一致`
      )
    }
  })

  it('mock.share 文案非空', () => {
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      for (const code of MOCK_SHARE_CODES) {
        const text = (messages as any).mock.share[code]
        assert.equal(typeof text, 'string', `${locale} mock.share.${code} 缺失`)
        assert.notEqual(text.trim(), '', `${locale} mock.share.${code} 为空`)
      }
    }
  })

  it('远端码不塞进编辑器校验块，也不与导入码同块', () => {
    const validationKeys = new Set(Object.keys((zhCN as any).mock.editor.validation))
    const packKeys = new Set(Object.keys((zhCN as any).mock.pack))
    for (const code of MOCK_SHARE_CODES) {
      assert.equal(validationKeys.has(code), false, `${code} 应在 mock.share 而不是 mock.editor.validation`)
      assert.equal(packKeys.has(code), false, `${code} 应在 mock.share 而不是 mock.pack`)
    }
  })

  // C6 最后一条：界面不许把「只脱了凭证头」说成「可放心分享」。文案块里出现这种承诺就该拦下——
  // 这条比逐条目测稳定，因为下一次改文案的人不会读到 PRD 那一行。
  it('远端文案不许出现「可以放心 / safe to share」这类夸大', () => {
    const banned = [/放心/, /安全无风险/, /safe to share/, /fully private/, /no privacy risk/]
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      for (const code of MOCK_SHARE_CODES) {
        const text = String((messages as any).mock.share[code])
        for (const re of banned) {
          assert.equal(re.test(text), false, `${locale} mock.share.${code} 含夸大措辞：${text}`)
        }
      }
    }
  })

  // C1-4 / 11.3 的唯一可见落点就是这几句：拒读类必须说清本地库没被动过，否则用户只能猜。
  it('拒读类文案说明本地库未受影响', () => {
    const refusal = ['remoteCorrupted', 'remoteUnreachable']
    for (const code of refusal) {
      assert.match(String((zhCN as any).mock.share[code]), /本地库未受影响/, `${code} 缺本机侧结论`)
      assert.match(String((en as any).mock.share[code]), /local data untouched/i, `${code} 缺本机侧结论`)
    }
  })

  // PRD 10 节状态矩阵那格要求「这个目录里还没有备份」这句提示由码本身带出来
  it('远端没有 manifest 与远端连不上是两句话', () => {
    assert.match(String((zhCN as any).mock.share.remoteNotFound), /还没有备份/)
    assert.doesNotMatch(String((zhCN as any).mock.share.remoteUnreachable), /还没有备份/)
  })

  // 云共享弹窗把主进程的证据串拼在这句后面（`（stage=read name=…）`），字面里再钉死一个文件名，
  // 遇到证据不是 index.json 的那一格（清单列出的分片、写侧的探针名）就自相矛盾
  it('remoteNotFound 的字面不替远端证据报文件名', () => {
    for (const [locale, dict] of [['zh', zhCN], ['en', en]] as const) {
      assert.doesNotMatch(String((dict as any).mock.share.remoteNotFound), /index\.json/i,
        `${locale} 的字面钉死了文件名，与后面拼的证据串冲突`)
    }
  })
})

// S-B7：云共享弹窗 WebDAV 那几格。这些断言不进码表那一族，因为文案住在 `settings.share` 而不在 `mock.share`——
// 但风险是同一个：裁决定的句子一旦被后人「顺手改顺嘴」，界面上就没任何东西能证明口令存哪儿、401 该怎么办。
// 所以 D-B1/D10 点名的句子按字面锁，`C6` 那条夸大扫描一并扩到这一族（任务拆分卡 S-B7 最后一条）。
describe('v1.3 云共享弹窗 WebDAV 文案', () => {
  const webdavKeys = [
    'channelWebdav', 'webdavUrlLabel', 'webdavUrlPlaceholder', 'webdavUserLabel', 'webdavUserPlaceholder',
    'webdavSecretLabel', 'webdavSecretSaved', 'webdavSave', 'webdavClear',
    'webdavCredKeptNote', 'webdavCredAskNote', 'webdavAppPassword',
    'capabilityLabel', 'capabilityProbing', 'capabilityUnknown', 'capabilityJustProbed', 'capabilityCached',
    'levelAtomic', 'levelSemiAtomic', 'levelNonAtomic',
    'levelNoteAtomic', 'levelNoteSemi', 'levelNoteNonAtomic', 'levelNoteUnknown',
    'budgetValue', 'budgetByDefaultLevel', 'budgetNote',
    'statusNoCredential', 'statusCredentialPending', 'credentialSaved', 'credentialCleared',
  ]

  it('WebDAV 新增键在中英两侧齐全且非空', () => {
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      for (const key of webdavKeys) {
        const text = String(messages?.settings?.share?.[key] ?? '')
        assert.notEqual(text.trim(), '', `${locale} settings.share.${key} 缺失或为空`)
      }
    }
  })

  it('整组 settings.share 不许出现夸大措辞（含本期新增的凭据说明）', () => {
    const banned = [/放心/, /不会泄露/, /无风险/, /绝对/, /safe to share/, /fully private/, /no privacy risk/, /perfectly safe/]
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      for (const [key, value] of Object.entries(messages?.settings?.share ?? {})) {
        for (const re of banned) {
          assert.equal(re.test(String(value)), false, `${locale} settings.share.${key} 含夸大措辞：${value}`)
        }
      }
    }
  })

  it('401 那句必须直接点名「第三方应用授权密码」（§9 唯一能让用户自己走出来的话）', () => {
    const zh = String((zhCN as any).settings.share.webdavAppPassword)
    assert.match(zh, /第三方应用授权密码/)
    assert.match(zh, /不是登录密码/)
    const text = String((en as any).settings.share.webdavAppPassword)
    assert.match(text, /app-specific password/i)
    assert.match(text, /not your login password/i)
  })

  it('口令的去向、留空语义与重输的触发挤在同一句里，两态各一句且都不许省略', () => {
    // 2026-11-27 并句（D-B11）：原先「密钥链不可用」与「换机重输」是两把键，在凭据只活在内存那一态会同时出现，
    // 而「只以密钥链加密保存」在那一态根本不成立。
    // 2026-11-28 并渲染点：界面上那一族只剩 `credNote` 一个位置，「存哪儿」因此必须跟着「留空算什么」两把键各写一遍——
    // 断言按两把键循环，锁的是并点之后没有任何一把键把六个事实说丢。
    for (const key of ['webdavCredAskNote', 'webdavCredKeptNote']) {
      const zh = String((zhCN as any).settings.share[key])
      assert.match(zh, /加密/, `${key} 丢了存储形态`)
      assert.match(zh, /不上传/, `${key} 丢了「不上传」`)
      assert.match(zh, /不进配置文件/, `${key} 丢了「不进配置文件」`)
      assert.match(zh, /留空/, `${key} 丢了留空语义`)
      assert.match(zh, /密钥链不可用/, `${key} 丢了密钥链不可用那一态`)
      assert.match(zh, /换机器/, `${key} 丢了换机器`)
      assert.match(zh, /重新输入/, `${key} 丢了出路`)
      // DPAPI 绑定当前用户这条（§7 反过来那条「必须写」）：不写就等于让人以为拷目录能带走凭据，
      // 英文侧靠 "this machine's keychain" 那三个词说它
      const text = String((en as any).settings.share[key])
      assert.match(text, /encrypted/i, `${key} lost its storage form`)
      assert.match(text, /never uploaded/i, `${key} lost "never uploaded"`)
      assert.match(text, /config file/i, `${key} lost the config-file clause`)
      assert.match(text, /empty/i, `${key} lost the empty-field meaning`)
      assert.match(text, /keychain is unavailable/i, `${key} lost the unavailable-keychain case`)
      assert.match(text, /another machine/i, `${key} lost the machine move`)
      assert.match(text, /retype/i, `${key} lost the way out`)
    }
  })

  it('口令格显示的是「已保存 · 更换」，不是一句会被读成回填的话', () => {
    const zh = String((zhCN as any).settings.share.webdavSecretSaved)
    assert.equal(zh, '已保存 · 更换')
    assert.match(String((en as any).settings.share.webdavSecretSaved), /Saved/i)
    // 「保持原值」这条语义只在留空时成立，界面上得有第二句话说清，否则人会以为留空 = 清空口令
    assert.match(String((zhCN as any).settings.share.webdavCredKeptNote), /留空/)
  })

  it('非原子那句带「重做备份」，半原子那句带「不保证互斥」（§5.3 界面措辞真源）', () => {
    assert.match(String((zhCN as any).settings.share.levelNoteNonAtomic), /非原子/)
    assert.match(String((zhCN as any).settings.share.levelNoteNonAtomic), /重做/)
    assert.match(String((zhCN as any).settings.share.levelNoteSemi), /互斥/)
    assert.match(String((en as any).settings.share.levelNoteNonAtomic), /non-atomic/i)
    assert.match(String((en as any).settings.share.levelNoteSemi), /exclusive/i)
    // 「未探测」三个字是 §9 点名的读数，且不许在它句子里冒充一个探测时间
    assert.equal(String((zhCN as any).settings.share.capabilityUnknown), '未探测')
    assert.doesNotMatch(String((zhCN as any).settings.share.levelNoteUnknown), /探测于/)
  })

  it('凭据未保存说成引导而不是远端故障，请求预算不说成月配额', () => {
    // §9 第一格「不许报成远端不可达」：这一句是界面把「本机没存凭据」与「连不上」分开说的唯一机会
    assert.doesNotMatch(String((zhCN as any).settings.share.statusNoCredential), /不可达|连不上/)
    assert.doesNotMatch(String((en as any).settings.share.statusNoCredential), /unreachab|cannot connect/i)
    // S-B6 那条措辞禁令：600 请求/30min 是速率墙不是月配额，且服务商额度在 §12 复测之前不许进界面
    assert.doesNotMatch(String((zhCN as any).settings.share.budgetNote), /一个月|600/)
    assert.doesNotMatch(String((en as any).settings.share.budgetNote), /month|600/)
  })

  it('上次备份的读取中、读取失败与确实无备份是三句不同的话', () => {
    for (const [locale, messages] of [['zh-CN', zhCN], ['en', en]] as const) {
      for (const key of ['backupLoading', 'backupReadFailed', 'backupUnknown']) {
        assert.notEqual(String(messages?.settings?.share?.[key] ?? '').trim(), '',
          `${locale} settings.share.${key} 缺失或为空`)
      }
    }
    assert.match(String((zhCN as any).settings.share.backupLoading), /正在读取/)
    assert.match(String((zhCN as any).settings.share.backupReadFailed), /读取失败/)
    assert.match(String((zhCN as any).settings.share.backupUnknown), /还没有备份/)
    assert.doesNotMatch(String((zhCN as any).settings.share.backupUnknown), /目录/)
    assert.match(String((en as any).settings.share.backupLoading), /Reading/i)
    assert.match(String((en as any).settings.share.backupReadFailed), /Could not read/i)
    assert.match(String((en as any).settings.share.backupUnknown), /no backup/i)
    assert.doesNotMatch(String((en as any).settings.share.backupUnknown), /folder/i)
  })
})
