import SockJS from 'sockjs-client'
import { showNotify } from 'vant'
import { ProxyMock } from '@shared/proxy.models'
import { generateUid } from '@shared/uid'
import { $t } from '../../lang'
import { CommonStore, ProxyRecordStore } from '../store'

export class PushClient {
  private static MAX_PENDING = 20
  // 服务端在注册后分配；本地保存并在下次注册时回传，重启后历史仍归到同一个 viewer
  private static UID_KEY = 'pushUid'
  // 窗口级标识：sessionStorage 刷新后仍在、关窗即清，服务端据此识别同一窗口的重连
  private static SESSION_KEY = 'pushSession'
  private uid: string
  private sessionKey: string
  private host: string
  private sockjs: WebSocket | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private reconnectAttempt = 0
  private pending: string[] = []

  private commonStore: any
  private proxyRecordStore: any

  constructor() {
    this.commonStore = CommonStore()
    this.proxyRecordStore = ProxyRecordStore()
    this.sessionKey = window.sessionStorage.getItem(PushClient.SESSION_KEY) ?? ''
    if (this.sessionKey === '') {
      this.sessionKey = generateUid()
      window.sessionStorage.setItem(PushClient.SESSION_KEY, this.sessionKey)
    }
  }

  public start(host: string): void {
    // 地址没变时复用现有连接，避免保存配置时无谓地重新注册换 uid
    if (this.sockjs != null && this.host === host) return
    this.host = host
    this.reconnectAttempt = 0
    this.teardown()
    this.connect()
  }

  public send(data: ProxyMock.PushMsg<any>): void {
    data.from = this.uid
    const payload = JSON.stringify(data)
    if (this.sockjs?.readyState === WebSocket.OPEN) {
      this.sockjs.send(payload)
      return
    }
    // 断线期间先入队，注册成功后补发；超过上限丢最旧的，避免无限堆积
    this.pending.push(payload)
    if (this.pending.length > PushClient.MAX_PENDING) this.pending.shift()
  }

  private connect(): void {
    let ws: WebSocket
    try {
      ws = new SockJS(`${this.host}/echo`, { transports: 'websocket' })
    } catch (err) {
      this.scheduleReconnect()
      return
    }
    this.sockjs = ws
    ws.onopen = () => {
      if (this.sockjs !== ws) return
      this.reconnectAttempt = 0
      this.register()
      this.flush()
    }
    ws.onmessage = (e: any) => { this.handleMsg(e.data) }
    ws.onclose = () => {
      // 旧连接的关闭事件不能触发新一轮重连，否则切地址时会连出两条
      if (this.sockjs !== ws) return
      this.sockjs = null
      this.scheduleReconnect()
    }
    ws.onerror = () => {
      try { ws.close() } catch (err) { }
    }
  }

  private scheduleReconnect(): void {
    if (this.host == null || this.reconnectTimer != null) return
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempt), 15000)
    this.reconnectAttempt++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private teardown(): void {
    if (this.reconnectTimer != null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const ws = this.sockjs
    this.sockjs = null
    if (ws == null) return
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
    try { ws.close() } catch (err) { }
  }

  private flush(): void {
    if (this.pending.length === 0) return
    const queued = this.pending.splice(0)
    for (const payload of queued) {
      if (this.sockjs?.readyState !== WebSocket.OPEN) {
        this.pending.push(payload)
        return
      }
      this.sockjs.send(payload)
    }
  }

  private register(): void {
    let msg: ProxyMock.PushMsg<any> = {
      type: ProxyMock.PushMsgType.CMD,
      payload: {
        type: ProxyMock.CMDType.REGISTER,
        content: {
          username: localStorage.username,
          uid: localStorage.getItem(PushClient.UID_KEY) ?? undefined,
          sessionKey: this.sessionKey
        }
      }
    }
    this.send(msg)
  }

  private handleMsg(data: any): void {
    let msg: ProxyMock.PushMsg<any>
    try {
      msg = JSON.parse(data)
    } catch (err) {
      console.warn('push message parse failed:', err)
      return
    }
    if (msg?.payload == null) return

    switch (msg.type) {
      case ProxyMock.PushMsgType.CMD: {
        this.handleCMD(msg.payload)
        break
      }
      case ProxyMock.PushMsgType.TXT: {
        this.handlePayload(msg.payload)
        break
      }
      default:
        showNotify({ message: $t('proxy.push.unhandled', { code: msg.type }), type: 'warning' })
    }
  }

  private handleCMD(msg: ProxyMock.PushMsgPayload<any>) {
    switch (msg.type) {
      case ProxyMock.CMDType.REGISTERED: {
        const uid: string = typeof msg.content === 'string' ? msg.content : msg.content?.uid
        if (uid == null) break
        const registerUid: string | undefined = typeof msg.content === 'string' ? undefined : msg.content?.registerUid
        this.uid = uid
        // 记住服务端分配的 uid：下次启动优先沿用，历史按 ownerUid 隔离才不会因重启换号而清空
        localStorage.setItem(PushClient.UID_KEY, uid)
        this.commonStore.applyRegister(uid, registerUid)
        this.commonStore.updateShowQrCode(false)
        showNotify({ message: $t('proxy.push.registered'), type: 'success', duration: 500 })
        break
      }
      case ProxyMock.CMDType.DEVICE_REGISTERED: {
        const uid: string = typeof msg.content === 'string' ? msg.content : msg.content?.uid
        const registerUid: string | undefined = typeof msg.content === 'string' ? undefined : msg.content?.registerUid
        this.commonStore.updateShowQrCode(false)
        this.commonStore.noteDeviceRegistered(uid)
        // 注册地址一次性：服务端已换发新 uid，二维码/注册地址随即刷新，下一次扫码属于另一台设备
        if (registerUid != null) this.commonStore.applyRegisterUid(registerUid)
        showNotify({ message: $t('proxy.push.deviceRegistered', { uid }), type: 'success', duration: 800 })
        break
      }
      case ProxyMock.CMDType.KICKDOWN:
        showNotify({ message: $t('proxy.push.kickedDown'), type: 'danger', duration: 1200 })
        window.close()
        break
    }
  }

  private handlePayload(msg: ProxyMock.PushMsgPayload<any>) {
    switch (msg.type) {
      case ProxyMock.BizType.Proxy: {
        this.proxyRecordStore.updateRecord(msg.content)
        break
      }
      case ProxyMock.BizType.IM: {
        showNotify({ message: msg.content, type: 'success', duration: 500 })
        break
      }
      case ProxyMock.BizType.ClientInfos: {
        this.commonStore.updateClientInfos(msg.content)
        break
      }
      case ProxyMock.BizType.MockStatus: {
        this.commonStore.updateMockStatus(msg.content)
        break
      }
    }
  }
}
