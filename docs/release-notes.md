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

请手动下载安装 0.4.0。本次预览版未提供应用内更新所需的签名更新包。从 0.3.3 升级时，数据语义版本仍为 **5**，管理 API 仍为 **24**。先退出旧后台，再一起升级桌面、独立 CLI 和 Bridge。

Download and install 0.4.0 manually. This preview does not include signed in-app update packages. Data semantics **5** and management API **24** are unchanged from 0.3.3. Stop the previous backend before upgrading the desktop, standalone CLI and Bridge together.

预览构建支持 macOS Apple Silicon 和 Windows x64。macOS 预览包使用临时签名，未经公证。Windows 预览包未签名。平台清单记录源码提交和签名状态。下载后按平台 SHA-256 校验值核对。

Preview builds support macOS Apple Silicon and Windows x64. The macOS preview is ad-hoc signed and has not been notarized. Windows preview packages are unsigned. Platform manifests record the source revision and signing status. Verify downloads against the platform SHA-256 checksums.

[README](https://github.com/sw897/mcplink/blob/v0.4.0/README.md) · [CLI](https://github.com/sw897/mcplink/blob/v0.4.0/docs/agent-cli.md) · [HTTP API](https://github.com/sw897/mcplink/blob/v0.4.0/docs/http-api.md) · [兼容矩阵 / Compatibility](https://github.com/sw897/mcplink/blob/v0.4.0/docs/agent-discovery.md) · [发布流程 / Release process](https://github.com/sw897/mcplink/blob/v0.4.0/docs/release.md)
