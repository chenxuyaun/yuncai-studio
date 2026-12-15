# 生成左侧导航的三枚模块图标（白色线条 + 透明底，由 nav_item 的 tint 上色）。
#
# 为什么是脚本而不是手摆的图：这三枚现在是设计稿阶段的占位图标，
# 美术终稿到位后**替换同名文件即可**，不用改代码（路径是 assets/modules/<id>/nav-icon.png）。
# 以 96×96 绘制再降到 24×24，靠降采样得到平滑边缘（直接画 24×24 会有锯齿）。
param(
    [string]$Root = "assets/modules"
)

Add-Type -AssemblyName System.Drawing

$size = 96
$final = 24
$stroke = 7.0

function New-Canvas {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)
    return @($bmp, $g)
}

function Save-Icon($bmp, $path) {
    $small = New-Object System.Drawing.Bitmap $final, $final
    $gs = [System.Drawing.Graphics]::FromImage($small)
    $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $gs.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $gs.DrawImage($bmp, 0, 0, $final, $final)
    $gs.Dispose()
    if (-not (Test-Path $path)) { New-Item -ItemType Directory -Force -Path (Split-Path $path) | Out-Null }
    $small.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $small.Dispose()
    $bmp.Dispose()
    "wrote $path"
}

# ── 生成：画框 + 山形 + 太阳（图片图标） ────────────────────────────────
$c = New-Canvas; $bmp = $c[0]; $g = $c[1]
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), $stroke
$pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$rect = New-Object System.Drawing.RectangleF 14, 20, 68, 58
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 10.0
$path.AddArc($rect.X, $rect.Y, $r, $r, 180, 90)
$path.AddArc($rect.Right - $r, $rect.Y, $r, $r, 270, 90)
$path.AddArc($rect.Right - $r, $rect.Bottom - $r, $r, $r, 0, 90)
$path.AddArc($rect.X, $rect.Bottom - $r, $r, $r, 90, 90)
$path.CloseFigure()
$g.DrawPath($pen, $path)
$g.FillEllipse([System.Drawing.Brushes]::White, 60, 33, 11, 11)
$mountain = New-Object System.Drawing.Drawing2D.GraphicsPath
$mountain.AddLine(20, 70, 40, 48)
$mountain.AddLine(42, 50, 56, 68)
$g.DrawPath($pen, $mountain)
$pen.Dispose()
Save-Icon $bmp (Join-Path $Root "generate/nav-icon.png")

# ── 修改：铅笔 ──────────────────────────────────────────────────────────
$c = New-Canvas; $bmp = $c[0]; $g = $c[1]
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), $stroke
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
# 笔杆：两条平行斜线，从右上到左下
$g.DrawLine($pen, 26, 70, 66, 30)
$g.DrawLine($pen, 34, 78, 74, 38)
# 笔杆两端
$g.DrawLine($pen, 66, 30, 74, 38)
# 笔尖
$g.DrawLine($pen, 26, 70, 34, 78)
$g.DrawLine($pen, 26, 70, 22, 82)
$g.DrawLine($pen, 22, 82, 34, 78)
$pen.Dispose()
Save-Icon $bmp (Join-Path $Root "edit/nav-icon.png")

# ── 历史：时钟 ──────────────────────────────────────────────────────────
$c = New-Canvas; $bmp = $c[0]; $g = $c[1]
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), $stroke
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawEllipse($pen, 14, 14, 68, 68)
$g.DrawLine($pen, 48, 48, 48, 30)   # 分针朝上
$g.DrawLine($pen, 48, 48, 62, 56)   # 时针朝右下
$pen.Dispose()
Save-Icon $bmp (Join-Path $Root "history/nav-icon.png")
