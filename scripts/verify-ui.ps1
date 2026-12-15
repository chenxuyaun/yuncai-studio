# 装新包 + 启动 + 接口冒烟 + 打印 UI 点验清单。
# 默认在前台是游戏时拒绝执行；确认空闲后加 -Force。
param(
    [switch]$Force,
    [switch]$SkipInstall,
    [switch]$UiOnly
)
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FGUI { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid); }
"@
$h = [FGUI]::GetForegroundWindow()
$fgPid = 0
[FGUI]::GetWindowThreadProcessId($h, [ref]$fgPid) | Out-Null
$fg = (Get-Process -Id $fgPid -ErrorAction SilentlyContinue).ProcessName
if ($UiOnly) {
    # 只做 UI/接口检查：不装包、不启动
    $ok = $true
} elseif (-not $Force -and $fg -match "VALORANT") {
    "前台是 $fg，已拒绝（确认空闲后加 -Force）"
    exit 2
}
if ($UiOnly) { $SkipInstall = $true }

$root = Split-Path -Parent $PSScriptRoot
$setup = Join-Path $root "target\release\bundle\nsis\云章工作室_0.1.0_x64-setup.exe"
$exe = Join-Path $root "target\release\yuncai-studio.exe"
if (-not (Test-Path $setup)) { throw "安装包不存在：$setup" }

if (-not $SkipInstall) {
    "关闭旧进程…"
    Get-Process yuncai-studio -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
    # 旧 harness 可能作为孤儿进程继续占着 8791，导致新 App 误连旧版接口。
    $listener = Get-NetTCPConnection -LocalPort 8791 -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
        $pid8791 = $listener.OwningProcess
        "8791 仍被占用（pid=$pid8791），先停掉它…"
        Stop-Process -Id $pid8791 -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    "安装（静默）…"
    $p = Start-Process -FilePath $setup -ArgumentList "/S" -Wait -PassThru
    "安装退出码：$($p.ExitCode)"
}

if (-not $UiOnly) {
"启动云章…"
Start-Process -FilePath $exe | Out-Null
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-NetConnection -ComputerName 127.0.0.1 -Port 8791 -InformationLevel Quiet) { $ok = $true; break }
}
if (-not $ok) {
    "8791 未起来：尝试直接起新版 harness…"
    $harness = Join-Path $root "target\release\harness-rs.exe"
    if (Test-Path $harness) {
        Start-Process -FilePath $harness -ArgumentList @("serve", "--port", "8791") -WorkingDirectory (Join-Path $root "engine\harness") -WindowStyle Hidden | Out-Null
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 500
            if (Test-NetConnection -ComputerName 127.0.0.1 -Port 8791 -InformationLevel Quiet) { $ok = $true; break }
        }
    }
    if (-not $ok) { "8791 仍未起来"; exit 1 }
}
}

"接口冒烟："
& (Join-Path $PSScriptRoot "verify-api.ps1") -BaseUrl "http://127.0.0.1:8791"
$apiExit = $LASTEXITCODE

# ---- UI 自动检查（UIA，不抢焦点）----
$uiFail = 0
function UiCheck([string]$name, [scriptblock]$test) {
    try {
        if (& $test) { "  [ok]   $name" } else { "  [FAIL] $name"; $script:uiFail++ }
    } catch { "  [FAIL] $name ($($_.Exception.Message))"; $script:uiFail++ }
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$app = Get-Process yuncai-studio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($app) {
    $uiRoot = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    function UiNames { $uiRoot.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Where-Object { $_ } }
    function UiInvoke([string]$n) {
        $cond = New-Object System.Windows.Automation.AndCondition(
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $n)),
            (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
        $el = $uiRoot.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        if (-not $el) { return $false }
        $p = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return $true }
        return $false
    }
    UiCheck "任务页可打开" { UiInvoke "任务" | Out-Null; Start-Sleep -Milliseconds 800; (UiNames) -contains "评估" }
    UiCheck "评估弹窗可打开" { UiInvoke "评估" | Out-Null; Start-Sleep -Milliseconds 800; (UiNames) -contains "评估套件" }
    UiCheck "导出/导入/模型覆盖按钮齐全" {
        $names = UiNames
        (@("导出评估报告","导出 JSON","导出 CSV","导入 ARC JSON","导入 ARC 目录","模型覆盖") | Where-Object { $names -notcontains $_ }).Count -eq 0
    }
    UiCheck "套件最近成绩可见" { (UiNames) -match '上次 \d+/\d+' | Select-Object -First 1 }
    UiCheck "评分历史可见" { (UiNames) -contains "评分历史" }
    UiInvoke "×" | Out-Null
} else {
    "  [warn] 云章没开，跳过 UI 检查"
}

@"
UI 点验清单（在已打开的云章里）：
  1. 左侧「任务」→ 顶部「评估」→ 勾/选 arc-mini-v1
  2. 弹窗应有：模型覆盖输入、导出评估报告、导出 JSON、导入 ARC JSON、导入 ARC 目录
  3. 套件行应显示「上次 X/Y · 中位 Zs · token N」
  4. 点「记录当前评分」→ 历史列表出现新快照
  5. 点「导出评估报告」→ 存 md → 应有「报告已保存：…」
  6. 点「导出 JSON」→ 存 json → 应可解析出 scorecard/runs
  7. 点「导出 CSV」→ 存 csv → 首行 run,task,outcome,rounds,seconds,tokens,model
  8. 点「导入 ARC JSON」→ 选一个 ARC 文件 → 套件列表 +1
截图：pwsh -File scripts/capture-window.ps1
"@
exit ([Math]::Max($apiExit, $uiFail))





