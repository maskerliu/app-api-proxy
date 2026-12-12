import { DEFAULT_STAT_REQUEST_URL, DEFAULT_STAT_RULE_SERVER, DEFAULT_UPDATE_SERVER } from '@shared/base.models'
import type { LocalServerConfig } from '@shared/base.models'
import type { Diagnostic } from '@shared/diagnostic.models'
import { normalizeMockShareConfig } from '@shared/mock.share'
import { app } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { inject, injectable } from 'inversify'
import path from 'path'
import 'reflect-metadata'
import { IOC_TYPES, USER_DATA_DIR } from '../constants'
import { getLocalIPs, localIPsSignature, resolveServerIp } from '../misc/utils'
import { DiagnosticService } from './diagnostic.service'
import { MockService } from './mock.service'
import { ProxyService } from './proxy.service'
import { PushService } from './push.service'

export const DEFAULT_PORT = 8884
const DEFAULT_PROTOCOL = 'http'

@injectable()
export class CommonService {

  private _serverConfig: LocalServerConfig
  private networkSignature: string

  get serverConfig() {
    return this._serverConfig
  }

  set serverConfig(config: LocalServerConfig) {
    this._serverConfig = config
  }

  @inject(IOC_TYPES.ProxyService)
  private proxyService: ProxyService
  @inject(IOC_TYPES.PushService)
  private pushService: PushService
  @inject(IOC_TYPES.MocksService)
  private mockService: MockService
  @inject(IOC_TYPES.DiagnosticService)
  private diagnosticService: DiagnosticService

  constructor() {
    const filePath = path.join(USER_DATA_DIR, 'local.config.json')
    const config = this.readLocalConfig(filePath)
    const ips = getLocalIPs()
    this.networkSignature = localIPsSignature(ips)
    // 已保存的 IP 仅在当前网卡列表中仍存在时沿用；换网络后回到第一块可用网卡
    this.serverConfig = {
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      updateServer: config.updateServer ?? DEFAULT_UPDATE_SERVER,
      apiDefineServer: config.apiDefineServer,
      statRequestUrl: config.statRequestUrl ?? DEFAULT_STAT_REQUEST_URL,
      statRuleServer: config.statRuleServer ?? DEFAULT_STAT_RULE_SERVER,
      status: config.status,
      protocol: config.protocol ? config.protocol : DEFAULT_PROTOCOL,
      ip: resolveServerIp(config.ip, ips),
      port: config.port ? Number(config.port) : DEFAULT_PORT,
      portValid: config.portValid,
      domain: config.domain,
      ips,
      onboarded: config.onboarded === true,
      mockShare: normalizeMockShareConfig(config.mockShare),
    }
  }

  private readLocalConfig(filePath: string): any {
    let fallback: any = {}
    try {
      fallback = JSON.parse(process.env.BUILD_CONFIG ?? '{}')
    } catch (err) {
      console.error('BUILD_CONFIG 解析失败，使用空配置', err)
    }

    try {
      if (!existsSync(filePath)) writeFileSync(filePath, JSON.stringify(fallback), 'utf-8')
      const raw = readFileSync(filePath, 'utf-8').trim()
      return raw.length > 0 ? JSON.parse(raw) : fallback
    } catch (err) {
      // 配置损坏时不能让应用启动失败：备份坏文件后回退默认配置
      console.error('读取 local.config.json 失败，回退默认配置', err)
      try { renameSync(filePath, `${filePath}.bad`) } catch { /* ignore */ }
      try { writeFileSync(filePath, JSON.stringify(fallback), 'utf-8') } catch (e) { console.error(e) }
      return fallback
    }
  }

  getServerConfig(): LocalServerConfig {
    return this._serverConfig
  }

  getHealth(): Diagnostic.HealthInfo {
    const clients = this.pushService.getAllPushClients()
    const viewers = clients.filter(it => it.kind === 'viewer').length
    return {
      ok: true,
      version: this.serverConfig.appVersion,
      protocol: this.serverConfig.protocol,
      ip: this.serverConfig.ip ?? '',
      port: this.serverConfig.port ?? DEFAULT_PORT,
      uptimeSec: this.diagnosticService.uptimeSec,
      clients: {
        viewers,
        devices: clients.length - viewers,
      },
      activeMockRules: this.mockService.getActiveMockCount(),
      recentRequests: this.diagnosticService.recentRequests(),
      unknownUidRequests: this.diagnosticService.unknownUidRequests(),
      errors: this.diagnosticService.recentErrors(),
    }
  }

  public registerDevice(ownerUid: string, username?: string) {
    return this.pushService.registerDevice(ownerUid, username)
  }

  saveServerConfig(config: LocalServerConfig) {
    const port = Number.parseInt(String(config.port ?? ''))
    const validPort = Number.isInteger(port) && port > 0 && port < 65536
    this.serverConfig.updateServer = config.updateServer
    this.serverConfig.apiDefineServer = config.apiDefineServer
    this.serverConfig.statRequestUrl = config.statRequestUrl
    this.proxyService.setStatRequestUrl(this.serverConfig.statRequestUrl)
    this.serverConfig.statRuleServer = config.statRuleServer
    this.proxyService.setStatRuleServer(this.serverConfig.statRuleServer)
    this.serverConfig.status = config.status
    this.serverConfig.domain = config.domain
    this.serverConfig.port = validPort ? port : DEFAULT_PORT
    this.serverConfig.portValid = config.portValid as boolean
    // 渲染层可能拿着刷新前的快照来保存，失效地址不能借保存再写回去
    this.serverConfig.ip = resolveServerIp(config.ip ?? this.serverConfig.ip, this.serverConfig.ips ?? [])
    this.serverConfig.protocol = config.protocol ?? this.serverConfig.protocol
    this.serverConfig.onboarded = config.onboarded ?? this.serverConfig.onboarded
    this.serverConfig.mockShare = normalizeMockShareConfig(config.mockShare)
    this.persist()
  }

  /**
   * 网卡变化后刷新地址快照，没有变化返回 null。
   * 监听套接字不绑 host，换 IP 不会让服务失效，这里只负责把展示地址与注册地址跟上。
   */
  refreshNetworkAddresses(): LocalServerConfig | null {
    const ips = getLocalIPs()
    const signature = localIPsSignature(ips)
    if (signature === this.networkSignature) return null
    this.networkSignature = signature
    this.serverConfig.ips = ips
    this.serverConfig.ip = resolveServerIp(this.serverConfig.ip, ips)
    try {
      this.persist()
    } catch (err) {
      // 内存里的地址已经跟上，落盘失败只记日志，不能让轮询中断
      console.error('保存网卡变化后的配置失败', err)
    }
    return this.serverConfig
  }

  private persist() {
    const filePath = path.join(USER_DATA_DIR, 'local.config.json')
    try {
      writeFileSync(filePath, JSON.stringify(this.serverConfig), 'utf-8')
    } catch (err) {
      throw new Error(`保存配置失败: ${err instanceof Error ? err.message : err}`)
    }
  }
}