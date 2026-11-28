import { Container } from 'inversify'
import { IOC_TYPES } from './constants'
import { MockRepo } from './repository/mock.repo'
import { AppMockRouter, ProxyRouter } from './router'
import { MockCache } from './service/mock.cache'
import { MockPackService } from './service/mock.pack.service'
import { MockShareService } from './service/mock.share.service'
import { MockShareCredentialStore } from './service/mock.share.credential'
import { MockMigrationRunner } from './service/mock.migration.runner'
import {
  CommonService, DiagnosticService, MockService, ProxyService, PushService, SocketProxyService,
} from './service'

const bizContainer = new Container({ defaultScope: 'Singleton' })
bizContainer.bind<AppMockRouter>(IOC_TYPES.AppMockRouter).to(AppMockRouter)
bizContainer.bind<ProxyRouter>(IOC_TYPES.ProxyRouter).to(ProxyRouter)
bizContainer.bind<CommonService>(IOC_TYPES.CommonService).to(CommonService)
bizContainer.bind<MockService>(IOC_TYPES.MocksService).to(MockService)
bizContainer.bind<PushService>(IOC_TYPES.PushService).to(PushService)
bizContainer.bind<ProxyService>(IOC_TYPES.ProxyService).to(ProxyService)
bizContainer.bind<SocketProxyService>(IOC_TYPES.SocketProxyService).to(SocketProxyService)
bizContainer.bind<DiagnosticService>(IOC_TYPES.DiagnosticService).to(DiagnosticService)
bizContainer.bind<MockRepo>(IOC_TYPES.MockRepo).to(MockRepo)
bizContainer.bind<MockCache>(IOC_TYPES.MockCache).to(MockCache)
bizContainer.bind<MockPackService>(IOC_TYPES.MockPackService).to(MockPackService)
bizContainer.bind<MockShareService>(IOC_TYPES.MockShareService).to(MockShareService)
// 单例是这条分支的前提：密钥链不可用时凭据只活在内存里，每次调用换新实例等于点一次备份就要重输一次口令
bizContainer.bind<MockShareCredentialStore>(IOC_TYPES.MockShareCredentialStore).to(MockShareCredentialStore)
bizContainer.bind<MockMigrationRunner>(IOC_TYPES.MockMigration).to(MockMigrationRunner)

export { bizContainer }
