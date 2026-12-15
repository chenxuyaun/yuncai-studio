# 无 UI 跑评估套件：起临时 harness → 入队 → 轮询 → 打印评分 → 清理。
param(
    [string]$Suite = "basic-v1",
    [int]$Repeat = 1,
    [string]$Model = "",
    [int]$Port = 8797,
    [string]$RunsDir = (Join-Path $env:LOCALAPPDATA "harness\runs"),
    [string]$BaseUrl = ""
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $repo "target\release\harness-rs.exe"
if (-not (Test-Path $exe)) { throw "找不到 $exe；先在仓库根跑 cargo build --release -p harness-rs" }
$exe = (Resolve-Path $exe).Path
$engineDir = Join-Path $repo "engine\harness"
$started = $null
if (-not $BaseUrl) {
    if (-not (Test-Path $RunsDir)) { throw "runs 目录不存在：$RunsDir" }
    $started = Start-Process -FilePath $exe -ArgumentList @("serve", "--port", "$Port", "--runs", $RunsDir) -WorkingDirectory $engineDir -WindowStyle Hidden -PassThru
    $BaseUrl = "http://127.0.0.1:$Port"
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -InformationLevel Quiet) { break }
    }
}
try {
    $label = "bench:$Suite"
    $before = Invoke-RestMethod "$BaseUrl/api/scorecard?label=$([uri]::EscapeDataString($label))" -TimeoutSec 10
    $body = @{ suite = $Suite; repeat = $Repeat }
    if ($Model.Trim()) { $body.model = $Model.Trim() }
    $queued = Invoke-RestMethod "$BaseUrl/api/benchmark" -Method Post -ContentType "application/json" -Body ($body | ConvertTo-Json) -TimeoutSec 20
    "入队 $($queued.count) 单（$label，repeat=$Repeat$([string]::IsNullOrWhiteSpace($Model) ? '' : "，model=$Model")）"
    $target = $before.finished + $queued.count
    for ($i = 0; $i -lt 120; $i++) {
        Start-Sleep -Seconds 5
        $s = Invoke-RestMethod "$BaseUrl/api/scorecard?label=$([uri]::EscapeDataString($label))" -TimeoutSec 10
        if ($s.finished -ge $target) { break }
    }
    $s = Invoke-RestMethod "$BaseUrl/api/scorecard?label=$([uri]::EscapeDataString($label))" -TimeoutSec 10
    "完成：$($s.complete)/$($s.finished) · 通过率 $([math]::Round($s.passRate * 100))% · firstPass $($s.firstPass) · 中位 $([math]::Round($s.medianSeconds,1))s · p90 $([math]::Round($s.p90Seconds,1))s · token $($s.tokensTotal)"
    if ($s.finished -lt $target) {
        "未完成：只结束 $($s.finished)/$target（其余可能仍在跑或用错了模型 id）"
        exit 1
    }
    exit 0
} finally {
    if ($started) { Stop-Process -Id $started.Id -Force -ErrorAction SilentlyContinue }
}


