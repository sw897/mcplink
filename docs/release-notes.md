# mcplink 0.4.0 · Preview / 预览版

## 后台启动 / Background startup

- **Windows 和 macOS** 使用 `--background` 启动时，mcplink 先显示托盘或菜单栏图标。首次打开主窗口时才创建 WebView。正常前台启动仍会直接打开主窗口。
- **再次打开**时复用已隐藏的窗口，保留当前页面和未提交的输入。关闭主窗口后，共享服务继续运行。

- **On Windows and macOS**, starting mcplink with `--background` shows the tray or menu bar icon and defers WebView creation until you first open the main window. A normal foreground launch still opens the window immediately.
- **Reopening** the hidden window restores the current page and unsaved input. Sharing continues while the window is hidden.

## 依赖更新 / Dependency updates

升级 `cookie` 至 0.18.3、`serde_json` 至 1.0.157，修复本次源码审计报告的四项漏洞。

Updated `cookie` to 0.18.3 and `serde_json` to 1.0.157 to address four vulnerabilities reported by the source audit.

## 升级与下载 / Upgrade and downloads

在 0.3.3 的「软件更新」中勾选「包含预览版」，检查并下载 0.4.0。确认安装前请停止占用程序的 MCP 连接，核对待同步的独立 CLI。升级后重新加载 Agent 入口。数据语义版本 **5** 和管理 API **24** 保持不变。

In 0.3.3, include previews in Software updates, check for updates and download 0.4.0. Close active MCP connections and review the standalone CLI paths before confirming installation. Reload Agent entries afterwards. Data semantics **5** and management API **24** are unchanged.

**macOS 0.3.3 → 0.4.0** 公开预览包使用 ad-hoc 签名。需要持续使用已保存凭据的用户请暂缓升级。实测中，旧桌面可能因钥匙串拒绝访问而无法停止后台。此时可用原版 CLI 执行 `mcplink gateway stop`，再回到更新面板重试。即使安装完成、配置和钥匙串条目仍在，新版后台也可能无法访问原凭据，导致 MCP 服务不可用。请勿删除原数据或放宽钥匙串权限。使用固定助手时请沿用匹配证书的本机签名部署。

**macOS 0.3.3 → 0.4.0** If you depend on saved credentials, defer this ad-hoc preview update. When Keychain access prevents the old desktop from stopping the backend, run `mcplink gateway stop` with the original CLI and retry in Software updates. Even after installation, the new backend may be unable to access existing Keychain items, leaving MCP unavailable. Keep the data and Keychain permissions intact. Pinned helpers require a local build signed with the matching certificate.

预览构建支持 macOS Apple Silicon 和 Windows x64。macOS 预览包使用临时签名，未经公证。Windows 预览包未签名。平台清单记录源码提交和签名状态。下载后按平台 SHA-256 校验值核对。

Preview builds support macOS Apple Silicon and Windows x64. The macOS preview is ad-hoc signed and has not been notarized. Windows preview packages are unsigned. Platform manifests record the source revision and signing status. Verify downloads against the platform SHA-256 checksums.

[README](https://github.com/sw897/mcplink/blob/v0.4.0/README.md) · [CLI](https://github.com/sw897/mcplink/blob/v0.4.0/docs/agent-cli.md) · [HTTP API](https://github.com/sw897/mcplink/blob/v0.4.0/docs/http-api.md) · [兼容矩阵 / Compatibility](https://github.com/sw897/mcplink/blob/v0.4.0/docs/agent-discovery.md) · [发布流程 / Release process](https://github.com/sw897/mcplink/blob/v0.4.0/docs/release.md)

## 补发的签名更新 / Signed updater addendum

已用原始 Tauri 公钥核验两个平台的 0.4.0 版本绑定签名。Windows 复用原 NSIS 安装包，macOS 更新归档来自原 App ZIP。原始构建清单和 SHA256SUMS 记录首次发布时的状态，以下校验值补充本次新增文件。系统签名状态未变。

Both version-bound updater signatures were verified against the original trust root. The Windows payload is the original NSIS installer. The macOS archive was repacked from the original App ZIP. Original manifests and checksums describe the initial build. These additional SHA-256 checksums cover the five later attachments. OS signing is unchanged.

[Source 2b463a2](https://github.com/sw897/mcplink/commit/2b463a24441f6556db0b342bd49fecee49431cc8) · [Build 49715035245](https://github.com/sw897/mcplink/actions/runs/49715035245)

```text
4380f4eaaf59fe54e1d610b42fed9c749ab0e90ff9b3b6ecab17f2cdeab4f86f  macos-updater.json
10bc7576fb4b2517784ea2bf21df8a7bbd915fd1a1068f0405620c0639986bc8  mcplink_0.4.0_x64-setup.exe.sig
11b6b92f4abec139305c10f3f7ec7f5f8fd3e5140354ec5e9d6682bc37b57eb2  mcplink_update_0.4.0_aarch64.app.tar.gz
f20243757e1a242f3498bec2ddd5642deff83eed6bb5f73c2aa233e5982f696c  mcplink_update_0.4.0_aarch64.app.tar.gz.sig
0ff45818d913490d8da34ad505a97d995e61f2f2f62cca170becb6a3f73fc461  windows-updater.json
```
