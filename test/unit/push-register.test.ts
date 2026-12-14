import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Connection } from 'sockjs'
import { PushService } from '@main/service/push.service'

function fakeConn(id: string): Connection {
  return { id, write: () => true, close: () => { } } as unknown as Connection
}

// 让 viewer 名下挂一台已注册设备，返回设备 uid
function registerDeviceFor(service: PushService, viewerUid: string): string {
  ;(service as any).registerTokens.set(`token-${viewerUid}`, viewerUid)
  return service.registerDevice(`token-${viewerUid}`, 'phone').uid
}

describe('PushService 注册 uid 复用', () => {
  it('桌面端带回上次 uid 且空闲时沿用，重启后历史 owner 不变', () => {
    const service = new PushService()
    const result = service.registerClient(fakeConn('c1'), 'me', 'stable-uid')
    assert.equal(result.uid, 'stable-uid')
  })

  it('带回的 uid 已被占用时重新分配，避免同一个 uid 串流', () => {
    const service = new PushService()
    service.registerClient(fakeConn('c1'), 'me', 'taken')
    const second = service.registerClient(fakeConn('c2'), 'me', 'taken')
    assert.notEqual(second.uid, 'taken')
  })

  it('未带 uid 时仍按原逻辑分配新号', () => {
    const service = new PushService()
    const result = service.registerClient(fakeConn('c1'), 'me')
    assert.notEqual(result.uid, '')
  })

  it('同一窗口刷新且旧连接尚未关闭：接管 uid，已注册设备保留', () => {
    const service = new PushService()
    const first = service.registerClient(fakeConn('c1'), 'me', 'window-uid', 'session-1')
    const deviceUid = registerDeviceFor(service, first.uid)

    const second = service.registerClient(fakeConn('c2'), 'me', 'window-uid', 'session-1')
    assert.equal(second.uid, 'window-uid')
    assert.equal((service as any).pushClients.get('window-uid').connId, 'c2')
    assert.deepEqual(service.getAllPushClients().filter(it => it.kind === 'device').map(it => it.uid), [deviceUid])
  })

  it('刷新先断开再重连：宽限期内沿用 uid，设备与注册地址不被清理', () => {
    const service = new PushService()
    const conn = fakeConn('c1')
    const first = service.registerClient(conn, 'me', 'window-uid', 'session-1')
    const deviceUid = registerDeviceFor(service, first.uid)
    const cleaned: string[] = []
    service.onClientClosed = uid => cleaned.push(uid)

    ;(service as any).removeClient(conn)
    assert.equal((service as any).devices.has(deviceUid), true, '宽限期内设备先保留')

    const second = service.registerClient(fakeConn('c2'), 'me', 'window-uid', 'session-1')
    assert.equal(second.uid, 'window-uid')
    assert.equal((service as any).devices.has(deviceUid), true)
    assert.deepEqual(cleaned, [], '重连后旧 uid 的状态不清空')
    assert.equal((service as any).pendingCleanups.size, 0)
  })

  it('另一个窗口带同一个 uid 但 sessionKey 不同，仍分配新号', () => {
    const service = new PushService()
    service.registerClient(fakeConn('c1'), 'me', 'window-uid', 'session-1')
    const second = service.registerClient(fakeConn('c2'), 'me', 'window-uid', 'session-2')
    assert.notEqual(second.uid, 'window-uid')
  })
})
