# 导出 harness 轨迹（JSONL）给外部分析/训练用；不调用模型。
param(
    [string]$Label = '',
    [string]$Dir = '',
    [string]$Out = 'traces.jsonl',
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
if (-not $Label -and -not $Dir) { throw '需要 -Label（如 bench:hard-v1）或 -Dir（单个 run 目录）' }
if ($Dir) {
    $uri = "$BaseUrl/api/trace?dir=$([uri]::EscapeDataString($Dir))"
    $trace = Invoke-RestMethod $uri -TimeoutSec 30
    $lines = @($trace | ConvertTo-Json -Depth 20 -Compress)
} else {
    $uri = "$BaseUrl/api/trace?label=$([uri]::EscapeDataString($Label))&format=jsonl"
    $body = (Invoke-WebRequest $uri -UseBasicParsing -TimeoutSec 60).Content
    $lines = @($body -split "`n" | Where-Object { $_.Trim() })
}
if ($lines.Count -eq 0) { throw "没有导出任何轨迹（label=$Label dir=$Dir）" }
$path = if ([System.IO.Path]::IsPathRooted($Out)) { $Out } else { Join-Path (Get-Location) $Out }
[System.IO.File]::WriteAllLines($path, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "已导出 $($lines.Count) 条轨迹 -> $Out"

