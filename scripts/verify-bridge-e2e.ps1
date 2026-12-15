# 端到端验证「真实 HTTP 链路」：本地假桥 + 真实应用进程。
#
# 验的是什么：提交 → BridgeProvider 发 HTTP（带 X-Bridge-Token 与 size）→ 收 b64 →
# 解码 → 写资产 → 写 SQLite 历史 → 界面显示。**不是真实图像模型**，
# 假桥画的是程序生成的条纹图；它证明的是链路，不是模型质量。
#
# 用法：pwsh -File scripts/verify-bridge-e2e.ps1
# 退出码：0 = 通过；1 = 失败（会打印原因）
param(
    [int]$Port = 8794,
    [string]$Token = "e2e-token",
    [string]$Prompt = "端到端验证：现代东方庭院",
    [int]$WaitSeconds = 25
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$dataDir = Join-Path ([System.IO.Path]::GetTempPath()) ("yz-e2e-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$bridgeLog = Join-Path $dataDir "bridge.log"
$bridgeErr = Join-Path $dataDir "bridge.err"

function Fail([string]$message) {
    Write-Host "FAIL: $message" -ForegroundColor Red
    Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
    Get-Process python -ErrorAction SilentlyContinue |
        Where-Object { $_.StartTime -gt $startTime } | Stop-Process -Force
    Remove-Item -Recurse -Force $dataDir -ErrorAction SilentlyContinue
    exit 1
}

$startTime = Get-Date
Write-Host "1/5 启动本地假桥 (port=$Port)"
$bridge = Start-Process -FilePath "python" `
    -ArgumentList @("scripts/fake-bridge.py", "--token", $Token, "--port", $Port) `
    -RedirectStandardOutput $bridgeLog -RedirectStandardError $bridgeErr `
    -PassThru -WindowStyle Hidden

$healthy = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    try {
        $response = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2
        if ($response.ok) { $healthy = $true; break }
    } catch { }
}
if (-not $healthy) { Fail "假桥没有起来，见 $bridgeErr" }
Write-Host "    桥已就绪"

Write-Host "2/5 构建应用"
& cargo build -p yuncai-desktop 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Fail "cargo build 失败" }

Write-Host "3/5 用真实 provider 路径跑一次生成"
Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
$env:PC_BRIDGE_URL = "http://127.0.0.1:$Port"
$env:PC_BRIDGE_TOKEN = $Token
$env:YZ_DATA_DIR = $dataDir
Start-Process -FilePath "target\debug\yuncai-desktop.exe" `
    -ArgumentList @("--generate", $Prompt) -WorkingDirectory $repo | Out-Null

Write-Host "4/5 等待资产落盘（最多 ${WaitSeconds}s）"
$assets = Join-Path $dataDir "assets"
$asset = $null
for ($i = 0; $i -lt ($WaitSeconds * 4); $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-Path $assets) {
        $asset = Get-ChildItem $assets -Filter "gen-*.png" -ErrorAction SilentlyContinue |
            Select-Object -First 1
        if ($asset) { break }
    }
}
if (-not $asset) { Fail "没有生成资产；桥日志：$(Get-Content $bridgeLog -Raw -ErrorAction SilentlyContinue)" }

Write-Host "5/5 校验结果"
$dbPath = Join-Path $dataDir "history.sqlite3"
if (-not (Test-Path $dbPath)) { Fail "没有写历史库" }
$dbSize = (Get-Item $dbPath).Length

# 落盘的必须是一张能解码的真 PNG（不是空文件 / 不是错误的文本）
$bytes = [System.IO.File]::ReadAllBytes($asset.FullName)
if ($bytes.Length -lt 100) { Fail "资产太小：$($bytes.Length) 字节" }
$magic = $bytes[0..7] -join ","
if ($magic -ne "137,80,78,71,13,10,26,10") { Fail "资产不是 PNG：$magic" }

$log = Get-Content $bridgeLog -Raw
if ($log -notmatch "200 /v1/images/generations") { Fail "桥没有收到生成请求：$log" }
if ($log -notmatch "size=1536x1024") { Fail "请求里没有带上 size：$log" }

Get-Process yuncai-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process python -ErrorAction SilentlyContinue |
    Where-Object { $_.StartTime -gt $startTime } | Stop-Process -Force
Remove-Item Env:\PC_BRIDGE_URL, Env:\PC_BRIDGE_TOKEN, Env:\YZ_DATA_DIR -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "PASS 真实 HTTP 链路跑通（假桥，非真实模型）" -ForegroundColor Green
Write-Host "  资产:   $($asset.Name)  $([math]::Round($asset.Length/1KB)) KB"
Write-Host "  历史库: $dbSize 字节"
Write-Host "  桥日志: $log".Trim()
Write-Host "  数据目录: $dataDir"
exit 0
