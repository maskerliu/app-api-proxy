import axios, { HttpStatusCode, Method } from 'axios'
import compression from 'compression'
import cors, { CorsOptions } from 'cors'
import express, { Application, Request, Response } from 'express'
import fs from 'fs'
import { Server } from 'http'
import http2express from 'http2-express'
import path from 'path'
import tcpPortUsed from 'tcp-port-used'
import { API_URL } from '@shared/api.const'
import type { LocalServerConfig } from '@shared/base.models'
import { parsePort } from '@shared/port'
import { bizContainer } from './IocContainer'
import { IOC_TYPES, IS_DEV } from './constants'
import { AppMockRouter, ProxyRouter } from './router'
import { CommonService, DEFAULT_PORT, MockService, ProxyService, PushService, SessionRecordService, SocketProxyService } from './service'

export class MainServer {

  private httpServer: Server | null = null
  private httpApp: Application

  private appmockRouter: AppMockRouter
  private proxyRouter: ProxyRouter
  private commonService: CommonService
  private mockService: MockService
  private proxyService: ProxyService
  private pushService: PushService
  private socketProxyService: SocketProxyService
  private sessionRecordService: SessionRecordService

  bootstrap() {
    this.appmockRouter = bizContainer.get(IOC_TYPES.AppMockRouter)
    this.proxyRouter = bizContainer.get(IOC_TYPES.ProxyRouter)
    this.commonService = bizContainer.get(IOC_TYPES.CommonService)
    this.pushService = bizContainer.get(IOC_TYPES.PushService)
    this.proxyService = bizContainer.get(IOC_TYPES.ProxyService)
    this.socketProxyService = bizContainer.get(IOC_TYPES.SocketProxyService)
    this.sessionRecordService = bizContainer.get(IOC_TYPES.SessionRecordService)
    this.mockService = bizContainer.get(IOC_TYPES.MocksService)
    // 构造期属性注入尚未完成，埋点相关地址在容器取齐后同步一次
    this.proxyService.setStatRuleServer(this.commonService.serverConfig.statRuleServer)
    this.proxyService.setStatRequestUrl(this.commonService.serverConfig.statRequestUrl)

    // 列表顶部的「埋点」勾选决定是否把上报体转发到埋点规则服务：每个窗口（uid）各一份开关，不落配置
    this.pushService.onStatForwardChange = (uid: string, enabled: boolean) => {
      this.proxyService.setStatForward(uid, enabled)
    }

    // uid 生命周期结束（断开/重新注册）时清掉该 uid 的代理与 Mock 状态，避免残留串到下一个客户端
    this.pushService.onClientClosed = (uid: string) => {
      this.proxyService.clearClientState(uid)
      this.mockService.clearClientState(uid)
      this.socketProxyService.clearClientState(uid)
    }

    // 代理记录推送后交给会话服务旁路合并落盘：历史面板的会话与记录都从这条链路产生
    this.pushService.onProxyRecord = (ownerUid, record) => {
      this.sessionRecordService.observe(ownerUid, record)
    }
  }

  private corsOpt: CorsOptions = {
    // 调试页面可能来自任意开发服，反射请求 Origin 即可；本服务不使用 Cookie，
    // 不再让 `credentials` 与通配符 `*` 组成浏览器不接受的组合
    origin: true,
    credentials: false,
    optionsSuccessStatus: 200,
  }

  public async start() {
    const port = this.commonService.serverConfig.port ?? DEFAULT_PORT
    const portUsed = await tcpPortUsed.check(port, '127.0.0.1')

    let config = this.commonService.serverConfig
    config.portValid = !portUsed
    this.commonService.saveServerConfig(config)

    await this.stop()
    await this.waitForPortRelease(port)

    try {
      await this.mockService.init()
    } catch (err) {
      // 迁移失败不阻塞服务启动，下次启动会重试
      console.error('mock storage init failed:', err)
    }

    try {
      // 会话服务只做旁路落盘，初始化失败会自己降级，不能阻塞代理启动
      await this.sessionRecordService.init()
    } catch (err) {
      console.error('session storage init failed:', err)
    }

    this.initHttpApp()
    await this.startHttpServer()
  }

  private async waitForPortRelease(port: number, maxRetries: number = 10, delay: number = 500) {
    for (let i = 0; i < maxRetries; i++) {
      const isUsed = await tcpPortUsed.check(port, '127.0.0.1')
      if (!isUsed) {
        console.log(`port ${port} released`)
        return
      }
      console.log(`wait port ${port} release... (${i + 1}/${maxRetries})`)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    console.warn(`port ${port} used, try start server`)
  }

  public getBizConfig() {
    return this.commonService.serverConfig
  }

  /** 网卡变化后刷新地址快照；没有变化返回 null，由调用方决定要不要通知渲染层 */
  public refreshNetwork(): LocalServerConfig | null {
    return this.commonService.refreshNetworkAddresses()
  }

  public async updateBizConfig(config: LocalServerConfig) {
    const current = this.commonService.serverConfig
    // 渲染层的端口可能来自输入框字符串，比较前统一成数字；非法范围直接拒绝，不能静默回落
    const nextPort = parsePort(config.port)
    if (nextPort == null) throw new Error('端口需为 1–65535 的整数')
    const portChanged = nextPort !== current.port
    if (portChanged || current.protocol !== config.protocol) {
      this.commonService.saveServerConfig(config)
      await this.start()
      return
    }
    this.commonService.saveServerConfig(config)
  }

  public async stop(timeout: number = 5000): Promise<void> {
    // 长连接必须先关，否则 server.close() 会一直等到超时
    try {
      this.socketProxyService.closeAll()
    } catch (err) {
      console.warn('close socket proxy failed:', err)
    }

    const server = this.httpServer
    if (server == null) {
      await this.stopSessionRecording()
      return
    }
    this.httpServer = null

    try {
      this.pushService.closeWebSocketServer()
    } catch (err) {
      console.warn('close push server failed:', err)
    }

    // 重启/退出时不能因 keep-alive 连接或超时被 reject，否则后续 start() 直接失败
    await new Promise<void>((resolve) => {
      let settled = false
      let timer: NodeJS.Timeout
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }

      timer = setTimeout(() => {
        console.warn(`http server close timeout(${timeout}ms), force close connections`)
        ;(server as any).closeAllConnections?.()
        done()
      }, timeout)
      timer.unref()

      server.close((err) => {
        if (err) console.warn('http server close error:', err)
        else console.log('http server closed')
        done()
      })
      ;(server as any).closeIdleConnections?.()
    })

    // 连接已关，视为不再有新记录；把队列尽力写完，超时由服务内部兜底
    await this.stopSessionRecording()
  }

  /** 退出/重启时停掉会话落盘：内部带 2s flush 上限，失败只告警不阻塞 */
  private async stopSessionRecording(): Promise<void> {
    try {
      await this.sessionRecordService.shutdown()
    } catch (err) {
      console.warn('session storage shutdown failed:', err)
    }
  }

  private initHttpApp() {
    this.httpApp = http2express(express)

    if (!IS_DEV) {
      // 压缩会把 SSE 事件攒在缓冲区里，事件流必须绕过
      this.httpApp.use(compression({
        filter: (req, res) => {
          const contentType = String(res.getHeader('Content-Type') ?? '')
          if (contentType.includes('text/event-stream')) return false
          return (compression as any).filter(req, res)
        },
      }))
    }

    this.httpApp.use((_req, resp, next) => {
      resp.header('Cross-Origin-Opener-Policy', 'same-origin')
      resp.header('Cross-Origin-Resource-Policy', 'cross-origin')
      next()
    })

    this.httpApp.use(express.static(path.resolve(__dirname, '../web')))
    this.httpApp.use(cors(this.corsOpt))

    // 埋点客户端可能直接连代理端口而不经过 /_proxy；归类路径读设置里的「埋点请求地址」，
    // 目标仍由 x-mock-host 决定，正文由 ProxyService 自行读取
    this.httpApp.use((req: Request, resp: Response, next: any) => {
      if (!this.proxyService.isStatRequest(req)) {
        next()
        return
      }
      // 异步链路里的异常交回 Express 错误处理，避免成为未处理的 Promise rejection
      void this.proxyService.handleStatRequest(req, resp).catch(next)
    })

    const formParser = express.urlencoded({ limit: '50mb', extended: true, parameterLimit: 50000 })
    const textJsonParser = express.text({ type: 'application/json', limit: '50mb' })
    const jsonParser = express.json({ limit: '50mb' })

    // parser 只作用于 /_appmock 子树；appmock 路由表已写完整路径，故挂在根上
    this.httpApp.use(API_URL.AppMock, formParser, textJsonParser, jsonParser)
    this.httpApp.use(this.appmockRouter.router)
    // 代理不能经过任何 body parser：需保留原始字节与 Content-Encoding，由 ProxyService 自行读取请求流
    this.httpApp.use(API_URL.Proxy, this.proxyRouter.router)
    this.httpApp.use(API_URL.CorsMediaProxy, this.proxyCorsMedia)

    this.httpApp.use((err: Error, _req: Request, resp: Response, _next: any) => {
      resp.status(HttpStatusCode.InternalServerError).json({
        code: 9000,
        msg: err.message || 'Internal Server Error',
      })
    })
  }

  private async startHttpServer() {
    let HTTP: any
    const baseDir = IS_DEV ? path.join(__dirname, '../../') : path.join(__dirname, './')
    if (this.commonService.serverConfig.protocol == 'https') {
      HTTP = await import('http2')
      const key = fs.readFileSync(baseDir + 'cert/server.key')
      const cert = fs.readFileSync(baseDir + 'cert/server.crt')
      const opt = { key, cert, allowHTTP1: true }
      this.httpServer = HTTP.createSecureServer(opt, this.httpApp)
    } else {
      HTTP = await import('http')
      this.httpServer = HTTP.createServer(this.httpApp)
    }
    const server = this.httpServer
    // 两个分支都已赋值，这里只做类型收窄兜底
    if (server == null) return
    this.pushService.bindServer(server)
    this.socketProxyService.bindServer(server)

    server.addListener('close', () => {
      console.log('close http server')
    })

    server.addListener('error', (e: any) => {
      if (e.code === 'EADDRINUSE') {
        console.error(`port[${this.commonService.serverConfig.port}] ${e.code}`)
        const config = this.commonService.serverConfig
        config.portValid = false
        this.commonService.saveServerConfig(config)
        this.httpServer?.close()
        this.httpServer = null
      }
    })

    await new Promise<void>((resolve, reject) => {
      const onListenError = (err: Error) => {
        this.httpServer = null
        reject(err)
      }
      server.listen(this.commonService.serverConfig.port, () => {
        this.httpServer?.removeListener('error', onListenError)
        console.log(`    http server bootstrap[${this.commonService.serverConfig.port}]`)
        const config = this.commonService.serverConfig
        config.portValid = true
        this.commonService.saveServerConfig(config)
        resolve()
      })
      // 启动失败必须复位实例，否则下一次 start() 会以为服务仍在运行
      server.once('error', onListenError)
    })
  }

  private async proxyCorsMedia(req: Request, resp: Response) {
    try {
      // 该入口只服务媒体预览：限定读方法与 http/https 目标，避免被当成任意方法、任意协议的开放代理
      if (!['GET', 'HEAD'].includes(req.method)) {
        resp.status(HttpStatusCode.BadRequest).send('corsMediaProxy only supports GET/HEAD')
        return
      }
      const target = String(req.query['target'] ?? '')
      if (!/^https?:\/\//i.test(target)) {
        resp.status(HttpStatusCode.BadRequest).send('target must be an http(s) URL')
        return
      }
      let headers: Record<string, string> = {}
      // 透传范围请求，音视频才能边下边播、拖动进度
      if (req.headers.range) headers['range'] = req.headers.range as string
      if (req.headers['if-range']) headers['if-range'] = req.headers['if-range'] as string

      let proxyResp = await axios({
        url: target,
        method: req.method as Method,
        headers,
        responseType: 'stream',
        // 连不上或迟迟不回响应头时释放连接，避免预览请求无限挂起
        timeout: 30_000,
        // 原样透传字节，避免与转发的 content-encoding/content-length 不一致
        decompress: false
      })

      Object.keys(proxyResp.headers).forEach(it => {
        // 传输层头由本服务重新生成，直接转发会出错
        if (['transfer-encoding', 'connection', 'keep-alive'].includes(it)) return
        resp.setHeader(it, proxyResp.headers[it])
      })
      resp.status(proxyResp.status)

      let upstream: any = proxyResp.data
      upstream.on('error', () => {
        if (resp.headersSent) resp.end()
        else resp.status(HttpStatusCode.InternalServerError).end()
      })
      // 关闭预览时停止下载
      resp.on('close', () => upstream.destroy())
      upstream.pipe(resp)
    } catch (err) {
      let data = (err as any)?.response?.data
      if (data?.destroy) data.destroy()
      resp.status(HttpStatusCode.InternalServerError)
      resp.send((err as Error)?.message ?? err)
    }
  }

}
