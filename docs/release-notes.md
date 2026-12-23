# mcplink 0.4.1 · Preview / 预览版

## 动态工具发现 / Opt-in dynamic tool discovery

- **按需动态工具发现**：统一入口新增「动态工具发现」开关（默认保持完整工具清单）。开启后，`tools/list` 仅暴露 `list_services`、`search_tools`、`describe_tool`、`call_tool` 四个固定工具，按需检索和查看参数，减少多服务接入时的初始上下文占用。
- **权限与调用契约**：动态模式沿用原有服务和入口工具白名单/黑名单、参数校验和契约摘要（`contract`），资源、提示词及工具 CLI 用法不变。

- **Opt-in dynamic tool discovery**: Unified gateways now support an optional **Dynamic tool discovery** mode (full tool listing remains the default). When enabled, `tools/list` exposes only four fixed tools (`list_services`, `search_tools`, `describe_tool`, `call_tool`) so agents load schemas on demand instead of upfront.
- **Policy and contracts**: Dynamic mode enforces the same service/entry tool policies, schema validation, and contract digests (`contract`), while keeping resources, prompts, and CLI workflows unchanged.

## Bridge 协议兼容与元数据隔离 / Bridge protocol compatibility

- **双协议握手兼容**：`mcplink bridge` 反序列化上游响应时为缺失或为 `null` 的 `resultType` 补齐默认值 `"complete"`，兼容 MCP `2026-07-28`（`server/discover`）客户端，同时保留旧协议（`2025-11-25` 及更早版本）无 `resultType` 的线缆响应。
- **逐跳元数据隔离**：Bridge 转发请求前过滤 `io.modelcontextprotocol/protocolVersion`、`clientInfo`、`clientCapabilities`、`logLevel` 及 `progressToken` 等逐跳字段，避免把下游客户端的协议上下文透传给旧协议上游，同时保留自定义及业务 `_meta`。

- **Dual-handshake compatibility**: `mcplink bridge` fills missing or `null` `resultType` fields with `"complete"` before deserializing `rmcp` results so MCP `2026-07-28` (`server/discover`) clients work cleanly while legacy peers (`2025-11-25` and earlier) keep their historical wire shape without `resultType`.
- **Hop-by-hop metadata isolation**: Bridge strips `io.modelcontextprotocol/*` lifecycle metadata and downstream `progressToken` before forwarding requests upstream, while preserving custom and application `_meta`.

## 升级与下载 / Upgrade and downloads

数据语义版本 **5** 和管理 API **24** 保持不变。0.4.1 初始预览构建尚未附带签名更新包，请手动安装。升级前请停止占用程序的 MCP 连接，升级后重新加载 Agent 入口。

Data semantics **5** and management API **24** are unchanged. Install the initial 0.4.1 preview build manually until signed updater assets are attached. Close active MCP connections before upgrading and reload Agent entries afterwards.

**macOS 预览包**使用 ad-hoc 签名、未经公证；依赖已保存钥匙串凭据的用户请暂缓覆盖升级，新版可能无法访问既有钥匙串条目。使用固定助手时请沿用匹配证书的本机签名部署。**Windows 预览包**未签名。平台清单记录源码提交和签名状态，下载后按平台 SHA-256 校验值核对。

**macOS preview builds** are ad-hoc signed and not notarized; defer overwriting an existing installation if you rely on saved Keychain credentials, as the new build may lose access to existing items. Pinned helpers require a local build signed with the matching certificate. **Windows preview packages** are unsigned. Platform manifests record the source revision and signing status. Verify downloads against the platform SHA-256 checksums.

[README](https://github.com/sw897/mcplink/blob/v0.4.1/README.md) · [CLI](https://github.com/sw897/mcplink/blob/v0.4.1/docs/agent-cli.md) · [HTTP API](https://github.com/sw897/mcplink/blob/v0.4.1/docs/http-api.md) · [兼容矩阵 / Compatibility](https://github.com/sw897/mcplink/blob/v0.4.1/docs/agent-discovery.md) · [发布流程 / Release process](https://github.com/sw897/mcplink/blob/v0.4.1/docs/release.md)
