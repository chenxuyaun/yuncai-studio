# 商店/发布用截图：拍**真实界面**，统一letterbox 到 1280×800。
#
# 为什么不是程序化画：`gen_store_shots.rs` 那种手工绘制的“截图”和真实界面对不上，
# 上架时容易露馅。这里直接启动应用、切到目标页、截窗口，再等比缩放进 1280×800 的画布。
#
# 用法：pwsh -File scripts/capture-store-shots.ps1
# 产出：docs/appstore-windows/screenshot-{generate,edit,history}.png
param(
    [string]$OutDir = "docs/appstore-windows",
    [int]$Width = 1280,
    [int]$Height = 800
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class StoreCap {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RC r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    public struct RC { public int L, T, R, B; }
}
"@
[StoreCap]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
& cargo build -p yuncai-desktop 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw "cargo build 失败" }

# 数据目录隔离：不碰真实历史
$dataDir = Join-Path ([System.IO.Path]::GetTempPath()) ("yz-shots-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$env:YZ_DATA_DIR = $dataDir

function Capture-Window {
    param([IntPtr]$Handle)
    $rect = New-Object StoreCap+RC
    [StoreCap]::GetWindowRect($Handle, [ref]$rect) | Out-Null
    $w = [Math]::Max(1, $rect.R - $rect.L)
    $h = [Math]::Max(1, $rect.B - $rect.T)
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    [StoreCap]::PrintWindow($Handle, $hdc, 2) | Out-Null
    $g.ReleaseHdc($hdc)
    $g.Dispose()
    # PrintWindow 会把 DWM 的窗口阴影一起渲染成不透明黑边 —— 裁掉这一圈，
    # 否则商店图上会出现难看的黑框。
    $inset = 10
    $cropRect = New-Object System.Drawing.Rectangle $inset, $inset, ($w - $inset * 2), ($h - $inset * 2)
    return $bmp.Clone($cropRect, $bmp.PixelFormat)
}

function Save-Letterboxed {
    param([System.Drawing.Bitmap]$Source, [string]$Path)
    $canvas = New-Object System.Drawing.Bitmap $Width, $Height
    $g = [System.Drawing.Graphics]::FromImage($canvas)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    # 暖纸灰底 #E6E3DC，和界面同色，避免出现黑边。
    # ⚠️ 必须用 4 参数重载：`FromArgb(230,227,220)` 命中的是 (alpha,red,green)，蓝=0，会画成深色。
    $g.Clear([System.Drawing.Color]::FromArgb(255, 230, 227, 220))
    $scale = [Math]::Min($Width / $Source.Width, $Height / $Source.Height)
    $dw = [int]($Source.Width * $scale)
    $dh = [int]($Source.Height * $scale)
    $dx = [int](($Width - $dw) / 2)
    $dy = [int](($Height - $dh) / 2)
    $g.DrawImage($Source, $dx, $dy, $dw, $dh)
    $g.Dispose()
    $full = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) $Path))
    $canvas.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
    $canvas.Dispose()
    Write-Host "  -> $full"
}

foreach ($module in @("generate", "edit", "history")) {
    Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Milliseconds 400
    Start-Process -FilePath "target\debug\yuncai-desktop.exe" `
        -ArgumentList @("--module", $module) -WorkingDirectory $repo | Out-Null
    Start-Sleep -Seconds 6
    $proc = Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { throw "应用没有启动（$module）" }
    $shot = Capture-Window -Handle $proc.MainWindowHandle
    Write-Host "captured $module ($($shot.Width)x$($shot.Height))"
    Save-Letterboxed -Source $shot -Path (Join-Path $OutDir "screenshot-$module.png")
    $shot.Dispose()
    Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
}

Remove-Item Env:\YZ_DATA_DIR -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $dataDir -ErrorAction SilentlyContinue
Write-Host "done"
