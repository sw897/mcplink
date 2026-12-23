# mcplink

[![CI](https://github.com/sw897/mcplink/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sw897/mcplink/actions/workflows/ci.yml)
[![MIT License / MIT 许可](https://img.shields.io/badge/license-MIT-green)](LICENSE)

mcplink 是一个桌面 / CLI 工具，可以把多个 MCP Server 或 HTTP API 转为一个 Agent MCP 入口，还可以把 MCP 转为 CLI，提供给不支持 MCP 接入的 Agent。支持统一维护服务和认证，实现统一接入、单服务接入和 CLI 共享认证。

A desktop and CLI tool that turns MCP servers or HTTP APIs into one Agent MCP entry, and turns MCP into a CLI for agents without MCP support.

免费、MIT 开源，全本机管理功能，无需注册账号。上游服务仍保留各自的认证与访问要求。当前公开发布为 **[0.4.1 预览版](https://github.com/sw897/mcplink/releases/tag/v0.4.1)**。

[下载](#install-and-build) · [快速上手](#quick-start) · [动态工具发现](#dynamic-tool-discovery) · [HTTP API 转 MCP](#http-api-to-mcp) · [CLI 指南](docs/agent-cli.md) · [项目文档](docs/README.md)

<a id="core-capabilities"></a>

## 核心能力

| 能力 | 使用方式 |
| --- | --- |
| 统一 MCP 接入 | 每个 Agent 配置一个 `mcplink` 入口，使用所选服务的工具、资源和提示词。支持命名空间、每入口工具范围、分页和清单刷新通知。 |
| [动态工具发现](#dynamic-tool-discovery) | 统一入口只列出 4 个工具。Agent 按需搜索业务工具、查看参数并调用，新增服务无需扩充初始工具清单。 |
| MCP 转 CLI | 把 MCP 转为可在终端、脚本和自动化里直接调用的命令，提供给不支持 MCP 接入的 Agent。支持 JSON stdin、Schema 校验、结构化结果和契约检查，并共享认证。 |
| HTTP API 转 MCP | 用声明式工具参数和 HTTP 请求/结果映射注册 Webservice，经同一个 MCP 入口和 CLI 使用，不必另写 MCP Server。 |

```mermaid
flowchart LR
    Agent["AI Agent"] -->|"一个 MCP 入口"| Gateway["mcplink"]
    Terminal["终端、脚本"] -->|"工具 CLI"| Gateway
    Gateway --> MCP["MCP Server"]
    Gateway --> Adapter["HTTP API Adapter"]
    Adapter --> API["HTTP API"]
```

<a id="install-and-build"></a>

## 安装

下载 **[0.4.1 预览版](https://github.com/sw897/mcplink/releases/tag/v0.4.1)**，支持 macOS Apple Silicon 和 Windows x64。Release 提供安装包、独立 CLI、SHA-256 校验值和公开构建清单。

| 平台 | 安装方式 |
| --- | --- |
| macOS Apple Silicon | 打开 DMG 或 App ZIP，将 `mcplink.app` 复制到 `/Applications`。 |
| Windows x64 | 运行 NSIS 安装包；也可使用独立 CLI ZIP。 |
| 独立 CLI | 使用对应平台的 CLI 归档；或在源码目录运行 `cargo install --path crates/mcplink-core --locked`，并把 Cargo 的可执行目录加入 PATH。 |

将应用与 CLI 保留在固定路径。桌面提供「软件更新」：按需从 GitHub Releases 检查、下载签名更新包，确认后安装并重启后台，自动同步可识别的独立 CLI。其余 CLI 需手动更新。0.4.1 初始预览尚未附签名更新包，请手动安装。**依赖已保存凭据的 macOS 用户请暂缓升级**，ad-hoc 签名的新版可能无法读取原钥匙串条目。操作与边界见[软件更新 / Software updates](docs/updates.md)。

The desktop includes on-demand GitHub Release updates with signed packages, explicit install confirmation and synchronization of recognized standalone CLIs. Install 0.4.1 manually until signed updater assets are attached. On macOS, defer this ad-hoc preview update if you rely on saved credentials; the new build may lose access to existing Keychain items.

当前源码的 management API 为 25，使用经过双向认证的本机加密会话，数据语义版本沿用 5。升级前请用旧版本退出后台，再一起升级桌面、CLI 和 Bridge。原生配置指向独立 CLI 时，也需要更新该 CLI。

macOS 预览包为 **ad-hoc 签名、未公证**，Windows 包 **未签名**。本版本不宣称正式发布者签名或系统信任；实际状态和源码提交见平台构建清单，下载后按平台 SHA256SUMS 核对。Intel Mac 和 Linux 暂无已验收的安装包。兼容性、签名和校验详见[发布说明](docs/release-notes.md)与[发布指南](docs/release.md)。成功的 [CI 构建](https://github.com/sw897/mcplink/actions/workflows/ci.yml)也提供 `packages-*` 工件。

[代码签名政策](CODE_SIGNING.md) · [隐私说明](PRIVACY.md) · [卸载与数据保留](docs/uninstall.md)。SignPath 开源 Windows 签名正在申请准备中；获批并完成验证前，上述预览包签名状态不变。

从源码开发与打包见[从源码构建](#build-from-source)。

<a id="quick-start"></a>

## 快速上手

以下步骤对应当前源码构建的桌面版。已发布的 0.4.1 预览包界面有所不同。

1. 打开「MCP 服务」，点击「添加 MCP」。可填写远程地址或本地命令，也可粘贴单个服务的基础 JSON 或 TOML 配置。粘贴只填表，请单独填写认证信息。
2. 核对内容后保存并检查。本地命令会在检查时执行，请先确认程序和参数可信。检查失败时，从首页「需处理的服务」查看原因和处理建议。
3. 点击「添加到助手」，选择已有统一入口或创建一个。核对开放的服务、工具和受影响的助手，再保存。已有助手共用这个入口，修改范围会同时影响它们。
4. 首次接入时选择助手，预览并应用配置。已有入口可从「统一入口」添加到其他助手。独立入口和原生直连放在「高级方式」中。
5. 在「工具中心」选择入口，搜索业务工具并查看参数。回到助手重载 MCP，实际调用一次只读工具，确认助手已加载配置并能访问服务。

对于 HTTP API，「查看工具」只读取本地定义。「运行探测」须单独确认后才发出真实请求，可能产生费用或副作用。

入口工具范围和工具 CLI 都可按搜索结果批量选择或取消，并保留搜索范围之外的选择；「清空全部选择」单独作用于全部工具。

之后在 mcplink 中调整服务选择，不必更换助手侧的入口。支持实时刷新的客户端会收到清单变更通知，其他客户端需要重载 MCP。也可使用「通知助手刷新」或 `mcplink gateway refresh ENTRY_ID`。

<a id="dynamic-tool-discovery"></a>

## 动态工具发现

当前源码的桌面版新建统一入口时默认勾选「按需加载工具」，编辑已有入口会保留原模式。取消勾选即可恢复完整清单。0.4.1 预览包的对应开关名为「动态工具发现」，需手动开启。保存后请让助手刷新 MCP。

首页分别显示入口工具数和上次检查发现的业务工具数。例如，入口显示 4 个工具，仍能通过搜索使用数百个业务工具。工具数降幅只比较清单长度，不能据此推算 Token 用量。

开启后，统一入口的 `tools/list` 只返回以下 4 个工具，无需预先加载所有业务工具的参数定义。未选择服务或所有成员的工具范围均设为空时，入口返回空清单。

| 工具 | Agent 如何使用 |
| --- | --- |
| `list_services` | 查看已选服务及其标识，无需访问上游。 |
| `search_tools` | 按关键词搜索工具摘要，也可限定到一个服务。 |
| `describe_tool` | 查看单个工具的参数结构，取得调用所需的 `contract`。 |
| `call_tool` | 提交工具全名、`contract` 和参数。mcplink 核对权限与参数后再调用。 |

**新增服务时**，先在 mcplink 中添加服务并完成认证，再编辑原统一入口，勾选该服务并保存。无需给 Agent 另配入口。若同一服务还保留了独立入口，Agent 会额外看到该入口的工具。

**审批时**，请核对 `call_tool` 的目标工具和实际参数，避免对它一律自动批准。需要按工具名分别审批的客户端可保留完整清单。两种模式都遵守服务和入口的工具范围，资源、提示词及工具 CLI 的用法不变。

动态发现缩小的是初始工具清单。实际上下文用量取决于客户端的加载方式、搜索结果和调用返回内容。CLI 配置与分页参数见[动态工具发现指南](docs/agent-cli.md#动态工具发现)。

<a id="supported-agents"></a>

## 支持的 Agent

Codex、Hermes、Claude Code、OpenCode、ZCode、DeepSeek Harness、OpenClaw、Kimi Code、WorkBuddy、千问办公 (QwenWork)、Antigravity、Pi Agent、豆包工作 (Doubao Work)。

各客户端的配置作用域、支持操作和接入要求见 [Agent 兼容矩阵](docs/agent-discovery.md)。项目或 profile 来源需显式添加；插件和系统托管等来源保留原有权限。

<a id="agent-integration-and-authentication"></a>

## 入口、认证与配置

| 方式 | 连接与认证 |
| --- | --- |
| 统一入口 | 一个名为 `mcplink` 的条目提供所选服务，引用各成员原有的托管连接。工具、提示词和资源 URI 使用稳定命名空间。 |
| 单服务入口 | 一个 Bridge 提供一项托管服务，并保留上游名称。 |
| 工具 CLI | 直接调用或生成命令，与统一接入、单服务接入共享认证，供终端、脚本和不支持 MCP 接入的 Agent 使用，不必打开桌面或配置原生 MCP 客户端。 |
| 原生直连（可选） | Agent 自行连接上游并维护认证。普通 HTTP API 不能导出为原生 MCP 地址，须经 mcplink Adapter 以共享方式接入。 |

托管认证只在同一本机 mcplink 数据目录中，对同一服务连接、账号和授权范围复用。上游允许时会刷新 Token 或 OAuth grant；撤销或无法续期时需要重新认证。工具 CLI 引用这些连接，不另建账号。

共享配置保存本地程序入口和连接引用，上游凭据留在系统凭据库。直连配置包含完整地址、凭据和启动参数，应用前须核对保存与共享范围。

配置变更支持预览、并发修改检查、备份和逐条恢复。迁移到统一入口时，只有明确选择替换，才会移除成员服务已有的共享条目。移动程序后，须从新路径重新生成共享入口。

<a id="mcp-to-cli"></a>

## MCP 转 CLI

将下面的占位符换成已有托管连接 ID 和实际工具名：

```sh
mcplink connections tools CONNECTION_ID --tool TOOL_NAME
mcplink call CONNECTION_ID TOOL_NAME --stdin
mcplink cli generate CONNECTION_ID --name notes --output ./notes-cli --tool TOOL_NAME
mcplink cli check ./notes-cli/notes.mcplink.json
```

通过 stdin 传入工具参数 JSON。生成的命令清单不含凭据，调用时复用托管认证，并依赖本机 mcplink 运行时。也可在服务或统一入口中打开「工具 CLI」，查看参数、生成命令、检查契约，或明确执行一次调用。

契约检查区分工具变化、移除或范围排除，以及授权、通信或发现故障导致的未能核验；聚合入口按成员归因，健康工具仍可核验。检查会摘要已保存参数的变化，不把完整旧 Schema 写入清单，也不执行工具。输入格式、退出码和重新绑定见 [CLI 指南](docs/agent-cli.md)。

<a id="http-api-to-mcp"></a>

## HTTP API 转 MCP

注册基础 URL 和声明式 `httpApi` 工具定义，将路径、query、JSON 请求体和结果字段映射为 MCP 工具。

源码仓库提供两个无需 Key 的示例。[安装包和独立 CLI 归档不包含这些文件](https://github.com/sw897/mcplink/releases/tag/v0.4.1)；请在克隆的源码目录中运行，或从 [`examples/http-api/`](examples/http-api/) 取用定义：

```sh
mcplink connections save --stdin < examples/http-api/quickchart.json
mcplink connections save --stdin < examples/http-api/open-meteo.json
mcplink connections tools CONNECTION_ID
mcplink connections probe CONNECTION_ID
```

连接 ID 使用保存命令的返回值。QuickChart 将图表 JSON 渲染为 PNG，Open-Meteo 返回天气 JSON。例如：

```sh
mcplink call OPEN_METEO_CONNECTION_ID get_weather --stdin <<'JSON'
{"latitude":31.23,"longitude":121.47,"timezone":"Asia/Shanghai"}
JSON
```

把两项服务加入同一个统一入口，即可由每个 Agent 的一个 MCP 条目调用，也可直接经 CLI 使用。

`connections tools` 只检查本地定义，不访问上游；`verification.upstream: not_checked` 表示尚未核验，不是网络错误。示例中显式配置的 probe 由 `connections probe` 执行，会发出一次真实 API 请求，可能产生费用或副作用；先核对探测操作再执行。桌面「查看工具」和取消探测不会发请求，「运行探测」需要单独确认。打开确认之后、请求发出之前，若定义或凭据已变化，桌面会拒绝该次确认，须重新查看后再确认。超时或结果不明时先核对，不要自动重试。

Adapter 支持 JSON、UTF-8 文本、PNG/JPEG/WebP 图片字节和映射后的 Base64 图片结果；图片作为 MCP 图片内容返回。凭据使用托管请求头。普通 HTTP API 不做 MCP OAuth 发现，也不能导出为原生 MCP 直连地址。

支持显式操作定义，以及离线导入 OpenAPI 3.0/3.1/3.2、Swagger 2.0 的 JSON/YAML 文件。导入默认不选操作；审阅地址、工具与认证后再保存。通用响应条件和凭据回显过滤在 Adapter 中执行，业务分页与结果解释留给 Skill。暂不支持 multipart 上传或异步任务。公共服务保留各自的限额与条款；Open-Meteo 免费入口限非商业用途。定义方式、映射规则和限制见 [HTTP Adapter 指南](docs/http-api.md)。

<a id="management-cli-and-skill"></a>

## 管理 CLI 与 Skill

Agent 和脚本可以在无界面的情况下管理 mcplink。先以安装版本的 JSON 命令契约和实际连接状态为准，不要假设命令或 ID：

```sh
mcplink schema
mcplink status
```

桌面、管理 CLI 和内置 Skill 共用连接、凭据、配置预览与恢复操作。Skill 随 CLI 一并提供，可用 `mcplink skill show` 查看，或用 `mcplink skill install --agent AGENT` 安装到 Codex、Hermes、Claude Code 或 OpenCode。macOS 菜单栏和 Windows 托盘支持登录启动、暂停状态保存和退出控制。命令与管理流程见 [CLI 指南](docs/agent-cli.md)，Agent 侧约定见 [Skill](skills/mcplink/SKILL.md)。

<a id="data-and-authorization"></a>

## 数据、认证与边界

连接元数据和配置历史保存在本机，托管凭据使用系统凭据库。配置备份可能包含原生文件中已有的明文凭据，应按原文件的敏感程度保管。mcplink 不提供云同步，也不要求 mcplink 账号。卸载与保留范围见[卸载指南](docs/uninstall.md)。

MCP 服务支持 STDIO、Streamable HTTP 以及普通的 tools、resources、prompts 请求。HTTP API 成员通过 Adapter 提供工具。认证与工具行为遵循上游契约，范围和容量限制见[支持范围](docs/compatibility.md)。问题报告请使用合成数据；安全问题按 [SECURITY.md](SECURITY.md) 报告。

<a id="build-from-source"></a>

## 从源码构建

桌面采用 Tauri 2、React、TypeScript 和 Rust。请安装 [.node-version](.node-version) 固定的 Node.js 22 LTS（最低 22.12.0）、[rust-toolchain.toml](rust-toolchain.toml) 中的工具链、Python 3.11+，以及 [Tauri 平台构建工具](https://v2.tauri.app/start/prerequisites/)。macOS 需要 Xcode Command Line Tools，Windows 需要 MSVC 构建工具和 WebView2。

```sh
git clone https://github.com/sw897/mcplink.git
cd mcplink
npm ci
npm run desktop
```

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 检查类型并构建前端。 |
| `npm run check` | 检查 Rust 格式并运行静态分析。 |
| `npm run deploy:macos -- --record artifacts/e2e/local-install` | 以本机长期签名身份构建并安装，保留配置与凭据；Agent 重载与授权持久性须继续按 [macOS 验收流程](docs/macos-background.md)完成。 |
| `npm run release:macos` | 构建并校验 macOS DMG、App ZIP 和 CLI 归档。 |
| `npm run release:windows` | 构建并校验 Windows NSIS 安装包和 CLI ZIP。 |

候选产物位于 `artifacts/releases/<版本>/<时间>/`，bundle 产物位于 `target/release/bundle/`。干净构建、签名和公开分发见[发布指南](docs/release.md)。本地验证入口见 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [端到端测试说明](tests/e2e/README.md)。

<a id="documentation-and-contributing"></a>

## 文档与参与

- [产品定位](docs/product.md) · [文档索引](docs/README.md) · [Agent 接入](docs/agent-discovery.md) · [CLI 指南](docs/agent-cli.md)
- [HTTP API Adapter 指南](docs/http-api.md) · [架构](docs/architecture.md) · [配置适配](docs/agent-adapters.md) · [兼容范围](docs/compatibility.md)
- [发布指南](docs/release.md) · [路线图](ROADMAP.md) · [参与开发](CONTRIBUTING.md) · [问题反馈](https://github.com/sw897/mcplink/issues)

<a id="license"></a>

## 许可

[MIT](LICENSE)。再分发时保留 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)，依赖及许可说明见 [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)。
