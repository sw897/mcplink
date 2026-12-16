import AppKit
import ApplicationServices

// Only inspect the PID of the isolated, installed release.
let args = CommandLine.arguments
let pid = pid_t(args[1])!
let app = AXUIElementCreateApplication(pid)
let phase = args[2]
func fail(_ message: String) -> Never { print(message); exit(1) }
guard AXIsProcessTrusted() else { fail("BLOCKED macOS Accessibility permission") }
func read(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return value
}
func elements(_ node: AXUIElement, _ depth: Int = 0) -> [AXUIElement] {
    if depth > 36 { return [] }
    let children = read(node, "AXChildren") as? [AXUIElement] ?? []
    return [node] + children.flatMap { elements($0, depth + 1) }
}
func wait(_ text: String, role: String? = nil) -> AXUIElement {
    let end = Date().addingTimeInterval(120)
    repeat {
        var fragments = [String]()
        for window in read(app, "AXWindows") as? [AXUIElement] ?? [] {
            for element in elements(window) {
                if let role, read(element, "AXRole") as? String != role { continue }
                for key in ["AXTitle","AXDescription","AXValue"] {
                    if let value = read(element, key) as? String {
                        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                        if role == nil ? trimmed.contains(text) : trimmed == text { return element }
                        if role == nil && key == "AXValue" { fragments.append(trimmed) }
                    }
                }
            }
        }
        if role == nil && fragments.joined().contains(text) { return app }
        Thread.sleep(forTimeInterval: 0.3)
    } while Date() < end
    fail("Timeout waiting for " + (text.hasPrefix("/") ? "CLI path" : text))
}
func click(_ text: String) {
    let button = wait(text, role: "AXButton")
    guard AXUIElementPerformAction(button, "AXPress" as CFString) == .success else { fail("AXPress failed") }
    print("Pressed " + text)
}
if phase == "Reopen" {
    guard (read(app, "AXWindows") as? [AXUIElement] ?? []).isEmpty else { fail("Unexpected window") }
    let open = Process()
    open.executableURL = URL(fileURLWithPath: args[4])
    try open.run()
    _ = wait("软件更新", role: "AXButton")
    exit(0)
}
if phase == "Inspect" {
    let status = (read(app, "AXWindows") as? [AXUIElement] ?? []).flatMap { elements($0) }
        .compactMap { read($0, "AXValue") as? String }.joined()
    for text in ["升级前未能清理", "系统凭据库", "访问未获允许", "已变化", "固定助手", "未安装", "无法", "升级状态", "安装未完成", "安装任务异常", "正在清理", "校验失败", "不兼容", "等待", "退出", "连接", "未能", "恢复", "确认升级"] where status.contains(text) {
        print("CHECK " + text)
    }
    exit(0)
}
if phase == "Retry" {
    click("重试安装")
    _ = wait("确认升级至")
    _ = wait(args[3])
    click("确认安装并重启")
    exit(0)
}
click("软件更新")
_ = wait("当前版本")
_ = wait(phase == "Current" ? "0.4.0" : "0.3.3")
let preview = wait("包含预览版", role: "AXCheckBox")
if read(preview, "AXValue") as? Int == 0 {
    AXUIElementPerformAction(preview, "AXPress" as CFString)
    Thread.sleep(forTimeInterval: 0.5)
}
guard read(preview, "AXValue") as? Int == 1 else { fail("Preview disabled") }
click("检查更新")
if phase == "Current" {
    _ = wait("当前版本无需更新")
    exit(0)
}
_ = wait("发现新版本")
_ = wait("0.4.0")
click("下载更新包")
_ = wait("更新包已通过签名、版本和 SHA-256 校验")
click("安装并重新启动")
_ = wait("确认升级至")
_ = wait(args[3])
click("确认安装并重启")
