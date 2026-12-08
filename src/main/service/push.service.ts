import { Server } from 'http'
import { injectable } from 'inversify'
import { Connection, createServer, Server as SockServer } from 'sockjs'
import { ProxyMock } from '@shared/proxy.models'
import type { MockStatusBroadcast } from '@shared/mock.models'
import { generateUid } from '@shared/uid'

type PushClient = { conn: Connection, uid: string, username: string, connId: string }
type DeviceClient = { uid: string, ownerUid: string, username: string }

@injectable()
export class PushService {
  pushClients: Map<string, PushClient>
  private devices: Map<string, DeviceClient>
  // 注册地址里的 uid：只负责把扫码的流量认到 viewer 名下，与 viewer 自身 uid 解耦，
  // 这样每接入一台设备就换发新地址，已按桌面端 uid 配置 x-mock-uid 的客户端不受影响
  private registerTokens: Map<string, string>
  // 注册地址 uid 被哪台设备消费过：设备拿地址里的 uid 直接发请求时，记录归到这台设备
  private tokenDevices: Map<string, string>
  private sockjsServer: SockServer

  // 连接断开/重新注册时由外部清理该 uid 对应的代理与 Mock 状态
  public onClientClosed?: (uid: string) => void
  // 渲染层切换「埋点」勾选时通知主进程，按发起窗口的 uid 记转发开关
  public onStatForwardChange?: (uid: string, enabled: boolean) => void

  constructor() {
    this.pushClients = new Map()
    this.devices = new Map()
    this.registerTokens = new Map()
    this.tokenDevices = new Map()
    this.sockjsServer = createServer({ prefix: '/echo', websocket: true })
    this.sockjsServer.on('connection', (conn: any) => {
      conn.on('data', (data: any) => { this.handleMsg(conn, data) })
      conn.on('close', () => { this.handleClose(conn) })
      conn.on("error", () => { this.handleError(conn) })
    })
  }

  public bindServer(httpServer: Server) {
    this.sockjsServer.installHandlers(httpServer)
  }

  public closeWebSocketServer(callback?: any) {
    this.pushClients.forEach(it => {
      it.conn.close()
      it.conn.destroy()
    })
    this.pushClients.clear()
    this.devices.clear()
    this.registerTokens.clear()
    this.tokenDevices.clear()
    callback?.()
  }

  public sendMessage(clientUid: string | null, data: ProxyMock.PushMsg<any>) {
    this.safeWrite(this.resolveOwnerUid(clientUid), data)
  }

  // Mock 开关是多窗口共享状态：任一窗口切换后广播给所有 viewer
  public broadcastMockStatus(status: MockStatusBroadcast) {
    const msg: ProxyMock.PushMsg<MockStatusBroadcast> = {
      type: ProxyMock.PushMsgType.TXT,
      payload: {
        type: ProxyMock.BizType.MockStatus,
        content: status,
      }
    }
    this.safeBroadcast(msg)
  }

  public sendProxyMessage(clientUid: string | null,
    data: ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord) {
    this.stampUid(data, clientUid)
    let pushMsg: ProxyMock.PushMsg<ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord> = {
      type: ProxyMock.PushMsgType.TXT,
      payload: {
        type: ProxyMock.BizType.Proxy,
        content: data
      }
    }
    this.sendMessage(clientUid, pushMsg)
  }

  // WebSocket 客户端 UID 无对应 viewer 时，广播给所有 viewer
  public broadcastProxyMessage(
    data: ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord,
    originUid?: string | null) {
    this.stampUid(data, originUid)
    const pushMsg: ProxyMock.PushMsg<ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord> = {
      type: ProxyMock.PushMsgType.TXT,
      payload: {
        type: ProxyMock.BizType.Proxy,
        content: data
      }
    }
    this.safeBroadcast(pushMsg)
  }

  // 记录带上发起方 uid（设备用自己的、桌面端用 viewer 的），渲染层按当前所选客户端把列表分开；
  // 注册地址 uid 优先归到消费它的设备，没人消费时归到所属 viewer
  private stampUid(
    data: ProxyMock.ProxyRequestRecord | ProxyMock.ProxyStatRecord | ProxyMock.SocketRecord,
    uid: string | null | undefined) {
    if (uid == null || uid === '' || data.uid != null) return
    data.uid = this.tokenDevices.get(uid) ?? this.registerTokens.get(uid) ?? uid
  }

  // 设备 uid 与注册地址 uid 的推送统一交给所属 viewer，保证请求记录展示在扫码的桌面端
  public resolveOwnerUid(uid: string | null): string | null {
    if (uid == null) return null
    return this.devices.get(uid)?.ownerUid ?? this.registerTokens.get(uid) ?? uid
  }

  public hasClient(uid: string | null): boolean {
    if (uid == null) return false
    return this.pushClients.has(uid) || this.devices.has(uid) || this.registerTokens.has(uid)
  }

  // viewer 每次注册都由服务端分配新的 uid，避免同一个 uid 被多次注册、串流
  public registerClient(conn: Connection, username?: string): ProxyMock.RegisterResult {
    const uid = this.nextUid()
    // 同一连接重复注册时，把该连接旧 uid 名下的设备迁移到新 uid
    this.detachConnection(conn, uid)
    this.pushClients.set(uid, { conn, uid, username: username ?? '', connId: conn.id })

    // 注册地址用单独的 uid：viewer 自身 uid 不随设备接入更换
    const registerUid = this.nextUid()
    this.registerTokens.set(registerUid, uid)

    const result: ProxyMock.RegisterResult = { uid, registerUid, message: '注册成功' }
    this.sendMessage(uid, {
      type: ProxyMock.PushMsgType.CMD,
      payload: {
        type: ProxyMock.CMDType.REGISTERED,
        content: result
      }
    })
    this.broadcastClientInfos()
    return result
  }

  // 设备通过注册地址接入：分配独立 uid，并归属到扫码的 viewer
  public registerDevice(registerUid: string, username?: string): ProxyMock.RegisterResult {
    if (registerUid == null || registerUid.length === 0) throw new Error('invalid uid')
    const ownerUid = this.resolveOwnerUid(registerUid)
    const owner = ownerUid == null ? null : this.pushClients.get(ownerUid)
    if (owner == null || ownerUid == null) throw new Error(`client [${registerUid}] is not online`)

    const uid = this.nextUid()
    this.devices.set(uid, { uid, ownerUid, username: username ?? owner.username })
    // 地址里的 uid 被这台设备消费：它后续直接拿该 uid 发请求时，记录算到这台设备头上；
    // 本机 uid 不能这样绑定，否则桌面端自己的流量会被误记到设备上
    if (this.registerTokens.has(registerUid)) this.tokenDevices.set(registerUid, uid)

    // 注册地址一次性：接入成功后换发新 uid 并通知桌面端刷新二维码；
    // 旧地址保留解析能力，避免已拿旧 uid 发请求的客户端直接被丢弃
    const nextRegisterUid = this.nextUid()
    this.registerTokens.set(nextRegisterUid, ownerUid)

    const result: ProxyMock.RegisterResult = { uid, ownerUid, message: '注册成功' }
    this.sendMessage(ownerUid, {
      type: ProxyMock.PushMsgType.CMD,
      payload: {
        type: ProxyMock.CMDType.DEVICE_REGISTERED,
        // 只把下一次注册地址下发给桌面端，设备自己拿到的响应保持原样
        content: { ...result, registerUid: nextRegisterUid }
      }
    })
    this.broadcastClientInfos()
    return result
  }

  public getAllPushClients() {
    let result: ProxyMock.MsgPushClient[] = []
    this.pushClients.forEach(it => {
      result.push({
        connId: it.conn.id,
        uid: it.uid,
        username: it.username,
        ip: it.conn.remoteAddress,
        port: it.conn.remotePort,
        kind: 'viewer'
      })
    })
    this.devices.forEach(it => {
      result.push({
        connId: '',
        uid: it.uid,
        username: it.username,
        ip: '-',
        port: 0,
        kind: 'device',
        ownerUid: it.ownerUid
      })
    })

    return result
  }

  private handleMsg(conn: Connection, data: any) {
    let msg: ProxyMock.PushMsg<any>
    try {
      msg = JSON.parse(String(data))
    } catch (err) {
      console.warn('push message parse failed:', err)
      return
    }
    if (msg?.payload == null) return

    switch (msg.type) {
      case ProxyMock.PushMsgType.CMD: {
        this.handleCMD(conn, msg)
        break
      }
      case ProxyMock.PushMsgType.TXT: {
        this.handleTXT(conn, msg)
        break
      }
    }
  }

  private handleClose(conn: Connection) {
    this.removeClient(conn)
  }

  private handleError(conn: Connection) {
    this.removeClient(conn)
  }

  private removeClient(conn: Connection) {
    if (this.detachConnection(conn)) this.broadcastClientInfos()
  }

  // 移除连接持有的 uid（及其名下设备）；remapTo 用于同连接重新注册时迁移设备
  private detachConnection(conn: Connection, remapTo?: string): boolean {
    let changed = false
    const stale = [...this.pushClients.values()].filter(it => it.connId == conn.id)
    for (const client of stale) {
      this.pushClients.delete(client.uid)
      changed = true

      const devices = [...this.devices.values()].filter(it => it.ownerUid == client.uid)
      for (const device of devices) {
        if (remapTo == null) {
          this.dropDevice(device.uid)
        } else {
          device.ownerUid = remapTo
        }
      }
      // 注册地址 uid 跟着 viewer 走：重注册时改绑，真正断开时一起回收
      this.registerTokens.forEach((owner, token) => {
        if (owner != client.uid) return
        if (remapTo == null) {
          this.registerTokens.delete(token)
          this.tokenDevices.delete(token)
        } else {
          this.registerTokens.set(token, remapTo)
        }
      })
      this.onClientClosed?.(client.uid)
    }
    return changed
  }

  private dropDevice(uid: string) {
    if (!this.devices.delete(uid)) return
    // 消费过注册地址的设备下线后，该地址的流量退回 viewer，不再指向不存在的设备
    this.tokenDevices.forEach((deviceUid, token) => {
      if (deviceUid == uid) this.tokenDevices.delete(token)
    })
    this.onClientClosed?.(uid)
  }

  private nextUid(): string {
    let uid = generateUid()
    while (this.pushClients.has(uid) || this.devices.has(uid) || this.registerTokens.has(uid)) uid = generateUid()
    return uid
  }

  private safeWrite(uid: string | null | undefined, payload: any) {
    if (uid == null) return
    const client = this.pushClients.get(uid)
    if (client == null) return
    try {
      this.writeText(uid, JSON.stringify(payload))
    } catch (err) {
      console.warn(`push write failed [${uid}]:`, err)
    }
  }

  // 广播同一份 payload 时先序列化一次，避免按连接数重复 stringify
  private safeBroadcast(payload: any, excludeUid?: string) {
    let text: string
    try {
      text = JSON.stringify(payload)
    } catch (err) {
      console.warn('push broadcast serialize failed:', err)
      return
    }
    this.pushClients.forEach((_, uid) => {
      if (excludeUid != null && uid == excludeUid) return
      this.writeText(uid, text)
    })
  }

  private writeText(uid: string, text: string) {
    const client = this.pushClients.get(uid)
    if (client == null) return
    try {
      client.conn.write(text)
    } catch (err) {
      console.warn(`push write failed [${uid}]:`, err)
    }
  }

  private handleCMD(conn: Connection, msg: ProxyMock.PushMsg<any>) {
    if (msg.payload == null) return
    switch (msg.payload.type) {
      case ProxyMock.CMDType.REGISTER:
        this.registerClient(conn, this.registerUsername(msg.payload.content))
        break
      case ProxyMock.CMDType.RECONNECT:
        break
      case ProxyMock.CMDType.KICKDOWN:
        this.safeWrite(msg.to, msg)
        break
    }
  }

  private registerUsername(content: any): string {
    if (typeof content === 'string') return content
    return content?.username ?? ''
  }

  private handleTXT(conn: any, msg: ProxyMock.PushMsg<any>) {
    if (msg.payload == null) return
    switch (msg.payload.type) {
      case ProxyMock.BizType.IM: {
        if (msg.to == null) { // broadcast to everyone
          this.safeBroadcast(msg, msg.from)
        } else {
          this.safeWrite(this.resolveOwnerUid(msg.to), msg)
        }
        break
      }
      case ProxyMock.BizType.StatForward: {
        this.onStatForwardChange?.(msg.from ?? '', msg.payload?.content === true)
        break
      }
    }
  }

  private broadcastClientInfos() {
    const data = this.getAllPushClients()

    let msg: ProxyMock.PushMsg<Array<ProxyMock.ClientInfo>> = {
      type: ProxyMock.PushMsgType.TXT,
    }

    msg.payload = {
      type: ProxyMock.BizType.ClientInfos,
      content: data
    }

    this.safeBroadcast(msg)
  }
}
