# AppApiProxy

![AppApiProxy](./icons/icon.png)

> 本地 HTTP(S)/WebSocket 代理与 Mock 工作台，用于接口联调、数据伪造、请求观测和问题定位，让前端、移动端与测试开发在接口尚未完成时也能并行推进。
>
> AppApiProxy 是原 [app-mock-desktop](https://github.com/maskerliu/app-mock-desktop) 的继任项目，旧工程已停止维护。

[下载最新版本](https://github.com/maskerliu/app-api-proxy/releases) · [使用说明](./docs/使用说明.md) · [PDF 版](./docs/使用说明.pdf)

## 功能概览

| 能力 | 当前支持 |
| --- | --- |
| HTTP(S) 代理 | 代理服务兼容 HTTP/1.1 与 HTTP/2 接入，保留原始 Path/Query，提供请求列表、响应预览、搜索与媒体预览。 |
| Mock 工作台 | 将请求保存为 Mock 场景，支持 Method + Host + Path 匹配、Query/Header 条件、忽略运算符、Path 参数化、多变体、延迟、命中解释与未命中诊断。 |
| 匹配稳定性 | 提供优先级、动态参数归一、稳定性分析与参数化还原，减少规则随流量变化失效。 |
| 规则交换 | JSON 规则包导入/导出、导入预览、冲突策略、批量启用与敏感请求头默认脱敏；导入的规则默认不自动启用。 |
| 备份与共享 | 本机备份目录、只读订阅地址、WebDAV 云备份三种通道；恢复只写入场景，不删除本地内容。 |
| 多客户端联调 | 二维码注册、UID 隔离、按客户端设置延迟与 Mock 开关。 |
| WebSocket | 握手与帧观测、方向/类型过滤、关闭码与错误码。 |
| 接入与诊断 | 四步接入向导、DNS → TCP → TLS → HTTP 链路诊断、脱敏诊断报告。 |
| 桌面体验 | 明暗主题、字号缩放、中英文、托盘、单实例、增量/全量更新；另提供 Web 构建。 |

## 界面预览

以下为主要页面截图，界面细节以当前安装包为准。

| 请求代理 | 数据预览 |
| --- | --- |
| ![请求代理](./images/ui-proxy-list.png) | ![数据预览](./images/ui-preview.png) |

| Mock 规则管理 | 设置 |
| --- | --- |
| ![Mock 规则管理](./images/ui-mock-rule-mgr.png) | ![设置](./images/ui-settings.png) |

## 快速开始

### 下载安装

从 [Releases](https://github.com/maskerliu/app-api-proxy/releases) 下载对应平台：

- Windows x64：NSIS 安装包
- macOS：universal `.dmg` / `.zip`
- Linux：`.AppImage`

首次启动会进入接入向导，可据此完成代理协议、端口和客户端连接检查。

### 源码运行

仓库使用 Yarn 4.12.0：

```bash
yarn
yarn dev
```

开发页面默认访问 `http://localhost:9080`；本地代理服务默认监听 `http://127.0.0.1:8884`，端口与协议可在设置中修改。

## 代理接入

将原请求地址改为：

```text
{代理协议}://{代理IP}:{端口}/_proxy{原始Path}{原始Query}
```

并添加请求头：

```http
x-mock-host: https://api.example.com
x-mock-uid: <在线客户端 UID>
```

`x-mock-host` 填写原始接口的协议与域名，`x-mock-uid` 填写界面中在线客户端的 UID。例如：

```bash
curl 'http://127.0.0.1:8884/_proxy/users?page=1' \
  -H 'x-mock-host: https://api.example.com' \
  -H 'x-mock-uid: <在线客户端 UID>'
```

使用 HTTPS 代理时需要安装并信任本地证书；真机与电脑应处于同一网络。完整接入示例和常见问题见 [使用说明](./docs/使用说明.md)。

## Mock 工作流

1. 客户端通过代理发出请求，在请求列表中查看请求与响应。
2. 将请求保存为 Mock 场景，按需调整匹配条件、响应内容、变体和延迟。
3. 启用规则后再次发起请求；未命中时使用命中解释或未命中诊断定位条件差异。
4. 需要协作时导出规则包，或通过“备份与共享”备份、恢复全部场景。

匹配以 Method + Host + Path 为基础，Query/Header 通过统一条件表补充；Query 的“忽略”是条件表中的运算符，Header 不支持忽略语义。Path 支持精确、前缀、Glob 和正则，也可将动态片段参数化后还原为可读规则。

## 规则包、备份与共享

### 规则包

Mock 规则管理页右上角“更多”菜单提供规则导入与导出：

- 导入前预览条目、冲突和默认值补齐情况，可选择冲突策略与是否批量启用。
- 导出时选择场景范围，敏感请求头默认脱敏，变体和来源信息随包保留。
- 规则包是 JSON 交换格式，用于在开发、测试和协作成员之间传递 Mock 数据。

### 备份与共享

“备份与共享”同样位于 Mock 规则管理页右上角“更多”菜单，默认关闭，仅桌面版提供。

| 通道 | 用途 |
| --- | --- |
| 本机备份 | 将全部场景备份到本机目录，便于归档和迁移。 |
| 订阅 | 通过只读地址共享备份内容，不提供写回能力。 |
| 云备份（WebDAV） | 将备份写入 WebDAV 网盘，支持测试连接、预统计、备份和恢复；已在坚果云免费版验证通过。 |

恢复前可查看场景清单并选择需要恢复的内容；恢复不会删除本地场景。WebDAV 会探测端点能力并分级处理（原子 / 半原子 / 非原子），未知能力按非原子策略执行，中断时可能需要重新备份。这条通道已在坚果云免费版验证通过（2026-11-30，半原子通道），配置步骤与能力等级的读法见[使用说明](./docs/使用说明.md)的「备份与共享」一节；其他网盘尚未验证，兼容性以实际测试结果为准。

## 数据与隐私

- Mock 规则与本地数据使用本机存储；云共享默认关闭，只有主动启用并执行备份时才会写入所选通道。
- WebDAV 口令通过 Electron `safeStorage` 使用系统密钥链加密，密文位于 `userData/mock_share/credential.enc`，不写入 `local.config.json`，也不进入备份包。
- 系统密钥链不可用时，口令只在当前进程内保留、不落盘；更换机器、系统用户或密钥链后需要重新输入。
- 规则包导出默认对 Authorization、Cookie 等敏感请求头脱敏，也可明确关闭；脱敏不清洗正文等业务数据。备份通道始终脱敏，恢复操作不会删除本地内容。

## 开发

技术栈：Electron + Vue 3 + Vant 4 + Pinia + TypeScript + webpack 5；主进程使用 Express、PouchDB、SockJS 与 `ws`。

| 命令 | 用途 |
| --- | --- |
| `yarn dev` | 启动开发环境与热更新。 |
| `yarn build` | 构建桌面应用生产产物。 |
| `yarn build:web` | 构建 Web 版产物。 |
| `yarn test` | 运行测试。 |
| `yarn check:strict` | 运行严格检查。 |
| `yarn pkg` | 生成各平台安装包。 |
| `yarn ws-lab` | 启动 WebSocket 联调测试服务。 |

## 当前边界

- Mock 暂不支持按请求 Body 匹配。
- 请求记录仅在内存中保留最近 40 条。
- 单条响应在界面中最多展示 1 MB；Mock 响应体上限为 2 MB。
- 单个场景最多 20 个变体；单规则 5,000 条记录时提示拆分，10,000 条时拒绝启用。
- 云共享仅桌面版可用；WebDAV 已在坚果云免费版验证通过，其他网盘尚未验证，能力因服务商而异，未知端点按非原子策略执行。

## 文档

- [使用说明](./docs/使用说明.md) · [PDF 版](./docs/使用说明.pdf)
- [WebSocket 代理产品功能规划](./docs/WebSocket代理产品功能规划.md)
- [Mock 数据云共享 PRD](./docs/PRD-v1.3-Mock数据云共享.md)
- [历史任务与经验沉淀](./docs/历史任务与经验沉淀.md)
- [更多文档](./docs/)
