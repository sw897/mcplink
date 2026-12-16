param([Parameter(Mandatory=$true)][int]$DesktopProcess,
      [Parameter(Mandatory=$true)][string]$DesktopPath,
      [ValidateSet('Normal','Upgrade','Current','Reopen')][string]$Phase='Normal',
      [string]$Standalone)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class McplinkWindow {
  private delegate bool WindowCallback(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, WindowCallback callback, IntPtr data);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool repaint);
  public static string ClassName(IntPtr hwnd) {
    var name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString();
  }
  public static IntPtr[] Hosts(uint owner) {
    var hosts = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
      uint process;
      GetWindowThreadProcessId(hwnd, out process);
      if (process == owner) {
        var name = ClassName(hwnd);
        if (name == "Tauri Window" || name == "Tao Window") {
          hosts.Add(hwnd);
        }
      }
      return true;
    }, IntPtr.Zero);
    return hosts.ToArray();
  }
  public static IntPtr[] Candidates(IntPtr host, uint owner) {
    var windows = new List<IntPtr>();
    uint process;
    if (host == IntPtr.Zero || GetWindowThreadProcessId(host, out process) == 0 || process != owner) {
      return windows.ToArray();
    }
    windows.Add(host);
    EnumChildWindows(host, delegate(IntPtr child, IntPtr data) {
      windows.Add(child);
      return true;
    }, IntPtr.Zero);
    return windows.ToArray();
  }
}
'@
$script:handle = [IntPtr]::Zero
$script:providerHandle = [IntPtr]::Zero
function Window-State {
    $counts = @{}
    $providers = @()
    foreach ($hwnd in [McplinkWindow]::Candidates($script:handle, $DesktopProcess)) {
        $name = [McplinkWindow]::ClassName($hwnd)
        if ($name -notin @('Tauri Window', 'Tao Window', 'WRY_WEBVIEW', 'Chrome_WidgetWin_0', 'Chrome_WidgetWin_1', 'Chrome_RenderWidgetHostHWND', '#32770', 'Static', 'Button')) { $name = 'other' }
        if (-not $counts.ContainsKey($name)) { $counts[$name] = 0 }
        $counts[$name]++
        try {
            $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
            $buttons = 0
            $entry = ''
            foreach ($node in $nodes) {
                if ($node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) { $buttons++ }
                if ($node.Current.Name -eq '统一入口') { $entry = $node.Current.ControlType.ProgrammaticName }
            }
            $providers += @{class=$name; elements=$nodes.Count; buttons=$buttons; entryType=$entry}
        } catch { $providers += @{class=$name; unavailable=$true} }
    }
    Write-Output ('NATIVE_HWND ' + ($counts | ConvertTo-Json -Compress))
    Write-Output ('NATIVE_PROVIDERS ' + (ConvertTo-Json -InputObject @($providers) -Compress -Depth 4))
}
function Web-Document([IntPtr]$WindowHandle) {
    # A stitched provider can include the native title bar's "关闭" button.
    # Invoke only controls inside the WebView document.
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
    $document = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Document)
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Subtree, $document)
}
function Content-Root {
    # wry's top-level HWND may not stitch its child WebView2 provider into UIA.
    # Scope the real native content HWND through the owned host's child chain.
    $candidates = [McplinkWindow]::Candidates($script:handle, $DesktopProcess)
    if ($script:providerHandle -ne [IntPtr]::Zero -and $script:providerHandle -in $candidates) {
        return Web-Document $script:providerHandle
    }
    $script:providerHandle = [IntPtr]::Zero
    foreach ($content in $candidates) {
        try {
            $root = Web-Document $content
            if (-not $root) { continue }
            $name = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '统一入口')
            $found = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $name)
            if ($found -and $found.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                $script:providerHandle = $content
                return $root
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            # Read-only discovery can race a renderer's native HWND creation.
        } catch [System.Runtime.InteropServices.COMException] {
            # A host/container HWND may not supply an accessibility provider.
        }
    }
}
trap {
    Window-State
    Write-Output ('NATIVE_VISIBLE ' + [McplinkWindow]::IsWindowVisible($script:handle))
    Write-Output ('NATIVE_ERROR ' + $_.Exception.GetType().Name + ' at ' + $_.InvocationInfo.ScriptLineNumber)
    exit 1
}
function Wait-Until([scriptblock]$Condition, [string]$Description) {
    $deadline = [DateTime]::UtcNow.AddSeconds($(if ($Phase -eq 'Normal') {35} else {120}))
    do {
        $value = & $Condition
        if ($value) { return $value }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($Phase -ne 'Normal') {
        $nodes = (Content-Root).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $text = ($nodes | ForEach-Object { $_.Current.Name }) -join ''
        foreach ($word in @('确认升级','独立 CLI','未识别','重试安装','确认安装并重启','安装并重新启动','校验','GitHub 暂时','连接','失败','超时','安装未完成','无需更新')) {
            if ($text.Contains($word)) { Write-Host ('NATIVE_STEP visible ' + $word) }
        }
    }
    throw "Native desktop did not reach state: $Description"
}
function Find-Button([string]$Name) {
    $root = Content-Root
    if (-not $root) { return $null }
    $condition = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $Name)),
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}
function Click-Button([string]$Name) {
    Write-Output ('NATIVE_ACTION ' + $Name)
    $element = Wait-Until {
        $button = Find-Button $Name
        if ($button -and $button.Current.IsOffscreen -and $Phase -eq 'Upgrade') {
            $button.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView()
        }
        if ($button -and $button.Current.IsEnabled -and -not $button.Current.IsOffscreen) { $button }
    } $Name
    $pattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
    if ($Phase -ne 'Normal') { Write-Output ('NATIVE_STEP invoked ' + $Name) }
}
function Wait-Text([string]$Text) {
    Write-Output ('NATIVE_EXPECT ' + $Text)
    Wait-Until {
        $root = Content-Root
        if (-not $root) { return $false }
        $nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $names = foreach ($node in $nodes) { $node.Current.Name }
        if ($Phase -eq 'Normal') { return (($names -join ' ') -replace '\s+', ' ').Contains($Text) }
        $visibleText = ($names -join '') -replace '\s+', ''
        return $visibleText.Contains(($Text -replace '\s+', ''))
    } $Text | Out-Null
}
if ($Phase -in @('Normal','Reopen')) {
Write-Output 'NATIVE_STEP lazy-start'
$background = Start-Process -WindowStyle Hidden -FilePath $DesktopPath -ArgumentList '--background' -PassThru
try {
    if (-not $background.WaitForExit(15000) -or $background.ExitCode -ne 0) { throw 'Background handoff failed' }
} finally {
    if (-not $background.HasExited) { $background.Kill() }
}
if ([McplinkWindow]::Hosts($DesktopProcess).Length -ne 0 -or (Test-Path -LiteralPath $env:WEBVIEW2_USER_DATA_FOLDER)) {
    throw 'Background startup created a main window or WebView profile'
}
$launches = @()
try {
    foreach ($i in 1..2) { $launches += Start-Process -WindowStyle Hidden -FilePath $DesktopPath -PassThru }
    foreach ($launch in $launches) {
        if (-not $launch.WaitForExit(15000) -or $launch.ExitCode -ne 0) { throw 'First open handoff failed' }
    }
} finally {
    foreach ($launch in $launches) { if (-not $launch.HasExited) { $launch.Kill() } }
}
}
Write-Output 'NATIVE_STEP window'
$script:handle = Wait-Until {
    Get-Process -Id $DesktopProcess -ErrorAction Stop | Out-Null
    # Startup can expose other top-level windows before the Tauri host exists.
    $windows = [McplinkWindow]::Hosts($DesktopProcess)
    if ($windows.Length -gt 1) { throw 'Concurrent open created multiple main windows' }
    if ($windows.Length -eq 1 -and [McplinkWindow]::IsWindowVisible($windows[0])) { $windows[0] }
} 'visible owned Tauri window (interactive Windows desktop required)'
[McplinkWindow]::MoveWindow($script:handle, 0, 0, 1000, 740, $true) | Out-Null
[McplinkWindow]::SetForegroundWindow($script:handle) | Out-Null
Write-Output 'NATIVE_STEP provider'
Window-State
Wait-Until { Content-Root } 'owned WebView2 native accessibility provider' | Out-Null
if ([McplinkWindow]::Hosts($DesktopProcess).Length -ne 1 -or -not (Test-Path -LiteralPath $env:WEBVIEW2_USER_DATA_FOLDER)) {
    throw 'Expected one main window using the isolated WebView profile'
}
if ($Phase -eq 'Reopen') { Write-Output 'PASS first window'; exit 0 }
if ($Phase -in @('Upgrade','Current')) {
    Click-Button '软件更新'
    $version = if ($Phase -eq 'Upgrade') { 'v0.3.3' } else { 'v0.4.0' }
    Wait-Text $version
    $previewCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::CheckBox)
    Write-Output 'NATIVE_STEP preview'
    Wait-Text '包含预览版'
    $toggle = Wait-Until {
        $root = Content-Root
        if (-not $root) { return $null }
        $boxes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $previewCondition)
        foreach ($box in $boxes) {
            if ($box.Current.Name.Trim() -eq '包含预览版') { return $box }
        }
        if ($boxes.Count -eq 1 -and -not $boxes[0].Current.IsOffscreen) { return $boxes[0] }
    } 'preview checkbox'
    $pattern = $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ($pattern.Current.ToggleState -eq 'Off') { $pattern.Toggle() }
    Wait-Until { $pattern.Current.ToggleState -eq 'On' } 'preview' | Out-Null
    Click-Button '检查更新'
    if ($Phase -eq 'Current') {
        Wait-Text '当前版本无需更新'
        exit 0
    }
    Wait-Text '发现新版本 v0.4.0'
    Click-Button '下载更新包'
    Write-Output 'NATIVE_STEP download'
    Wait-Text '更新包已通过签名、版本和 SHA-256 校验'
    Click-Button '安装并重新启动'
    Wait-Text '确认升级至'
    Wait-Until { Find-Button '确认安装并重启' } 'confirmation panel' | Out-Null
    Write-Output 'NATIVE_STEP cli-discovery'
    $listing = Wait-Until {
        $nodes = (Content-Root).FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
        $labels = ($nodes | ForEach-Object { $_.Current.Name }) -join ''
        if ($labels.Contains('未识别到可自动同步')) { return 'not-recognized' }
        if ($labels.IndexOf($Standalone, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return 'matched' }
        if ($labels.Contains('以下独立 CLI')) { return 'listed' }
    } 'CLI confirmation'
    Write-Output ('NATIVE_STEP cli-' + $listing)
    Click-Button '确认安装并重启'
    exit 0
}
Write-Output 'NATIVE_STEP navigation'
Click-Button '统一入口'
Wait-Until { Find-Button '创建统一入口' } 'entry navigation' | Out-Null
Click-Button '创建统一入口'
Wait-Until { Find-Button '保存入口' } 'native WebView modal' | Out-Null
Click-Button '取消'
Wait-Until { -not (Find-Button '保存入口') } 'modal closed' | Out-Null
Write-Output 'PASS native Tauri window, navigation and modal cancellation'
Write-Output 'NATIVE_STEP software-updates'
Click-Button '软件更新'
Wait-Text '当前版本'
Wait-Text 'Windows x64'
Wait-Text '检查新版本，选择合适的时间升级'
Wait-Until { Find-Button '检查更新' } 'software updater ready without a network check' | Out-Null
Click-Button '关闭'
Write-Output 'PASS native software update panel opens without automatic download'
Write-Output 'NATIVE_STEP http-probe'
Click-Button 'MCP 服务'
Click-Button 'Windows API 验收 详情'
Click-Button '运行探测'
Wait-Text 'POST /echo/{id}'
Click-Button '取消'
Click-Button 'Windows API 验收 详情'
Click-Button '运行探测'
Wait-Text 'POST /echo/{id}'
Click-Button '确认并运行一次'
Wait-Text '真实探测调用已通过。'
Click-Button '关闭'
Write-Output 'PASS native HTTP API probe confirmation and actual fixture call'
Write-Output 'NATIVE_STEP background'
Click-Button '后台运行'
Click-Button '暂停共享'
Wait-Until { Find-Button '恢复共享' } 'pause persisted through native RPC' | Out-Null
Click-Button '恢复共享'
Wait-Until { Find-Button '暂停共享' } 'resume persisted through native RPC' | Out-Null
Write-Output 'PASS native pause and resume controls'
Write-Output 'NATIVE_STEP tray-reopen'
if (-not [McplinkWindow]::PostMessage($script:handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Cannot close owned window' }
Wait-Until { -not [McplinkWindow]::IsWindowVisible($script:handle) } 'window hidden to tray' | Out-Null
if ((Get-Process -Id $DesktopProcess).HasExited) { throw 'Closing the window exited the desktop process' }
$reopen = Start-Process -WindowStyle Hidden -FilePath $DesktopPath -PassThru
try {
    Wait-Until { [McplinkWindow]::IsWindowVisible($script:handle) } 'single-instance reopen' | Out-Null
    if (-not $reopen.WaitForExit(15000) -or $reopen.ExitCode -ne 0) { throw 'Second desktop instance did not hand off cleanly' }
} finally {
    if (-not $reopen.HasExited) { $reopen.Kill() }
}
Wait-Until { Find-Button '暂停共享' } 'restored native window' | Out-Null
Write-Output 'PASS close-to-tray and single-instance window reopening'
