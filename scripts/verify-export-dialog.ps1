# 只验证「导出/导入按钮确实会拉起系统文件对话框」，然后关掉对话框。
# 真正的保存/导入内容在 2026-11-08 已手工实测（见 docs/VERIFY-RESULT.md）。
param([switch]$Force)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Dlg2 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
}
"@
$h = [Dlg2]::GetForegroundWindow(); $fgPid = 0
[Dlg2]::GetWindowThreadProcessId($h, [ref]$fgPid) | Out-Null
$fg = (Get-Process -Id $fgPid -ErrorAction SilentlyContinue).ProcessName
if (-not $Force -and $fg -match "VALORANT") { "前台是 $fg，拒绝（确认空闲再加 -Force）"; exit 2 }
$proc = Get-Process yuncai-studio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { throw "云章没在运行" }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
function Find-Button($name) {
    $cond = New-Object System.Windows.Automation.AndCondition(
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)),
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}
function Invoke-Button($name) {
    $b = Find-Button $name
    if (-not $b) { throw "找不到按钮：$name" }
    $p = $null
    if (-not $b.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { throw "按钮不可 Invoke：$name" }
    $p.Invoke()
}
function Find-Dialog([string]$titlePart, [int]$seconds = 10) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        $script:hit = $null
        $cb = [Dlg2+EnumProc]{ param($w,$l)
            if ([Dlg2]::IsWindowVisible($w)) {
                $sb = New-Object System.Text.StringBuilder 256; [Dlg2]::GetWindowText($w,$sb,256) | Out-Null
                $cn = New-Object System.Text.StringBuilder 256; [Dlg2]::GetClassName($w,$cn,256) | Out-Null
                if ($cn.ToString() -eq '#32770' -and $sb.ToString() -like "*$titlePart*") { $script:hit = $w; return $false }
            }
            return $true
        }
        [Dlg2]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
        if ($script:hit) { return [IntPtr]$script:hit }
        Start-Sleep -Milliseconds 300
    }
    return [IntPtr]::Zero
}
$fail = 0
Invoke-Button "评估" | Out-Null
Start-Sleep -Milliseconds 800
try { Invoke-Button "导出 JSON" } catch { "  [FAIL] 导出 JSON 按钮不可用"; $fail++ }
$dlg = Find-Dialog "另存为"
if ($dlg -ne [IntPtr]::Zero) { "  [ok]   导出 JSON 拉起另存为对话框"; [Dlg2]::PostMessage($dlg, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; Start-Sleep -Milliseconds 500 }
else { "  [FAIL] 导出 JSON 没有拉起另存为对话框"; $fail++ }
try { Invoke-Button "导入 ARC JSON" } catch { "  [FAIL] 导入 ARC JSON 按钮不可用"; $fail++ }
$dlg = Find-Dialog "打开"
if ($dlg -ne [IntPtr]::Zero) { "  [ok]   导入 ARC JSON 拉起打开对话框"; [Dlg2]::PostMessage($dlg, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; Start-Sleep -Milliseconds 500 }
else { "  [FAIL] 导入 ARC JSON 没有拉起打开对话框"; $fail++ }
$close = (Find-Button "×")
if ($close) { $p=$null; $close.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$p) | Out-Null; $p.Invoke() }
"结果：fail=$fail"
exit $(if ($fail -eq 0) { 0 } else { 1 })
