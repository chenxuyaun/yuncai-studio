# 配额恢复后一键重跑：先探测，再按序重跑 ARC 三套件，最后重生成快照 + 审计。
# 不调用模型做「判断」——只调用 check-quota 的极小探针；额度不够就直接退出。
param(
    [string]$BaseUrl = 'http://127.0.0.1:8791',
    [switch]$SkipProbe
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not $SkipProbe) {
    & (Join-Path $PSScriptRoot 'check-quota.ps1')
    if ($LASTEXITCODE -eq 2) {
        Write-Output '配额未恢复，未做任何重跑。'
        exit 2
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Output "配额探测异常（exit=$LASTEXITCODE），为避免制造无效数据，停止。"
        exit 1
    }
}

$suites = @('arc-eval-v2', 'arc-eval-v2-b', 'arc-eval-v2-c')
foreach ($s in $suites) {
    Write-Output "=== 重跑 $s ==="
    & (Join-Path $PSScriptRoot 'run-suite.ps1') -Suite $s -Repeat 1 -BaseUrl $BaseUrl
    if ($LASTEXITCODE -ne 0) {
        Write-Output "$s 未完全结束（exit=$LASTEXITCODE），继续下一套但结果需人工复核。"
    }
}
Write-Output '=== 重生成校准快照 ==='
& (Join-Path $PSScriptRoot 'calibration.ps1') -BaseUrl $BaseUrl
Write-Output '=== 验收定义审计 ==='
& (Join-Path $PSScriptRoot 'acceptance-audit.ps1') -BaseUrl $BaseUrl
Write-Output '完成。请检查 docs/CALIBRATION.md 里「数据存疑」是否消失。'
