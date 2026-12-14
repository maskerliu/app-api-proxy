import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import en from '../../src/lang/en'
import zhCN from '../../src/lang/zh-CN'
import { parsePort } from '@shared/port'
import { generateUid } from '@shared/uid'
import { normalizeFontSizeValue } from '@renderer/store'
import { PushService } from '@main/service/push.service'

function fakeConn(id = 'conn-1') {
  return {
    id,
    remoteAddress: '127.0.0.1',
    remotePort: 50000,
    write: () => true,
    close: () => { },
    destroy: () => { },
  } as any
}

function onlineViewer(service: PushService, uid = 'viewer-1') {
  const conn = fakeConn()
  service.pushClients.set(uid, { conn, uid, username: 'desk', connId: conn.id, sessionKey: 'win-1' })
  return conn
}

describe('字号档位归一', () => {
  it('越界夹到 7–10，非法值回默认 9', () => {
    assert.equal(normalizeFontSizeValue(6), 7)
    assert.equal(normalizeFontSizeValue(7), 7)
    assert.equal(normalizeFontSizeValue(9), 9)
    assert.equal(normalizeFontSizeValue(10), 10)
    assert.equal(normalizeFontSizeValue(11), 10)
    assert.equal(normalizeFontSizeValue('8'), 8)
    assert.equal(normalizeFontSizeValue('8.6'), 8, '字符串档位只取整数部分')
    assert.equal(normalizeFontSizeValue(''), 9)
    assert.equal(normalizeFontSizeValue('abc'), 9)
  })
})

describe('UID 生成', () => {
  it('长度 22、以 o 结尾、批量不重复', () => {
    const uids = new Set<string>()
    for (let index = 0; index < 1000; index++) {
      const uid = generateUid()
      assert.equal(uid.length, 22)
      assert.equal(uid.endsWith('o'), true)
      uids.add(uid)
    }
    assert.equal(uids.size, 1000)
  })
})

describe('端口解析', () => {
  it('只接受 1–65535 的纯数字，其余一律 null', () => {
    assert.equal(parsePort(8884), 8884)
    assert.equal(parsePort('8884'), 8884)
    assert.equal(parsePort(' 8884 '), 8884, '输入框两侧空白应被忽略')
    assert.equal(parsePort(1), 1)
    assert.equal(parsePort(65535), 65535)
    for (const bad of [0, 65536, -1, '80.5', '1e3', '', '  ', null, undefined, 'abc', {}]) {
      assert.equal(parsePort(bad), null, `${String(bad)} 必须判非法`)
    }
  })
})

describe('设备注册归属', () => {
  it('owner 离线直接报错，设备 UID 不重复', () => {
    const service = new PushService()
    assert.throws(() => service.registerDevice('missing'), /not online/)

    onlineViewer(service)
    ;(service as any).registerTokens.set('tok-1', 'viewer-1')
    const first = service.registerDevice('tok-1', 'phone')
    const nextToken = [...(service as any).registerTokens.keys()].find((key: string) => key !== 'tok-1')
    const second = service.registerDevice(nextToken, 'pad')

    assert.equal(first.ownerUid, 'viewer-1')
    assert.equal(first.uid === second.uid, false, '每台设备独立 UID')
    assert.equal((service as any).devices.get(first.uid).ownerUid, 'viewer-1')
    assert.equal((service as any).tokenDevices.get('tok-1'), first.uid, '旧地址绑定到消费它的设备')
    assert.deepEqual(service.getAllPushClients().filter(it => it.kind === 'device').map(it => it.uid).sort(),
      [first.uid, second.uid].sort())
  })

  it('viewer 断开后先保留设备，宽限期结束才回收并通知外部清理', () => {
    const service = new PushService()
    const conn = onlineViewer(service)
    ;(service as any).registerTokens.set('tok-1', 'viewer-1')
    const device = service.registerDevice('tok-1', 'phone')
    const cleaned: string[] = []
    service.onClientClosed = (uid: string) => cleaned.push(uid)

    mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const changed = (service as any).detachConnection(conn)
      assert.equal(changed, true)
      // 刷新页面会立刻断开再重连：宽限期内设备与注册地址先留着
      assert.equal((service as any).devices.size, 1)
      assert.equal((service as any).registerTokens.size, 2)

      mock.timers.tick(60_000)
      assert.equal((service as any).devices.size, 0)
      assert.equal((service as any).registerTokens.size, 0)
      assert.deepEqual(cleaned.sort(), [device.uid, 'viewer-1'].sort())
    } finally {
      mock.timers.reset()
    }
  })
})

function leafKeys(object: any, prefix = ''): string[] {
  return Object.entries(object).flatMap(([key, value]) => {
    const path = prefix === '' ? key : `${prefix}.${key}`
    if (value != null && typeof value === 'object') return leafKeys(value, path)
    return [path]
  })
}

describe('i18n 键集对等', () => {
  it('中英文键路径完全一致，不留单边文案', () => {
    const zh = leafKeys(zhCN).sort()
    const enKeys = leafKeys(en).sort()
    assert.deepEqual(zh.filter(key => !enKeys.includes(key)), [], '英文缺少这些键')
    assert.deepEqual(enKeys.filter(key => !zh.includes(key)), [], '中文缺少这些键')
  })
})
