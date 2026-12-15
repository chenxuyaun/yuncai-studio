# 截「云章」窗口。
#
# 两种方式：
#   -Window       用 PrintWindow(PW_RENDERFULLCONTENT) 直接渲染窗口内容。
#                 不抢焦点、不怕被别的窗口挡住 —— 这台机器上用户正在用桌面，
#                 截屏抢焦点会打断人家（前一版就截到过别的窗口）。
#   （默认）      整屏截取，仅用于对照桌面环境。
#
# 用法：pwsh -File scripts/capture-window.ps1 -Out docs/screenshots/x.png -Window
param(
    [Parameter(Mandatory = $true)][string]$Out,
    [switch]$Window,
    [string]$Process = "yuncai-desktop"
)

Add-Type -AssemblyName System.Drawing
# 只做 P/Invoke：Bitmap/Graphics 在 PowerShell 里造（pwsh 7 的 Add-Type 默认不引用 System.Drawing.Common）
Add-Type @"
using System;
using System.Runtime.InteropServices;

public class WinCap {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RC r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    public struct RC { public int L, T, R, B; }
}
"@
[WinCap]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
Start-Sleep -Milliseconds 150

$proc = Get-Process $Process -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $proc) { throw "process $Process not running" }

function New-Bitmap([int]$w, [int]$h) {
    New-Object System.Drawing.Bitmap $w, $h
}

if ($Window) {
    $rc = New-Object WinCap+RC
    [WinCap]::GetWindowRect($proc.MainWindowHandle, [ref]$rc) | Out-Null
    $w = [Math]::Max(1, $rc.R - $rc.L)
    $h = [Math]::Max(1, $rc.B - $rc.T)
    $bmp = New-Bitmap $w $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    # PW_RENDERFULLCONTENT (0x2)：让 DWM 把窗口内容渲染出来，GPU 合成的窗口也有效
    $ok = [WinCap]::PrintWindow($proc.MainWindowHandle, $hdc, 2)
    $g.ReleaseHdc($hdc)
    $g.Dispose()
    if (-not $ok) { throw "PrintWindow failed" }
    $src = "printwindow"
} else {
    $w = [WinCap]::GetSystemMetrics(78)
    $h = [WinCap]::GetSystemMetrics(79)
    $bmp = New-Bitmap $w $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size)
    $g.Dispose()
    $src = "screen"
}

$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$full = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) $Out))
$bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
"{0}: {1}x{2} -> {3}" -f $src, $bmp.Width, $bmp.Height, $full
$bmp.Dispose()
