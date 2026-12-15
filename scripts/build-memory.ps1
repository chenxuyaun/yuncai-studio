# 从失败模式库生成 memory.md（B 的离线记忆）；不调用模型。
# 生成后，harness 的下一轮提示词会自动带上「历史经验」（默认读 %LOCALAPPDATA%\harness\memory.md）。
param(
    [int]$Top = 10,
    [string]$Out = (Join-Path $env:LOCALAPPDATA 'harness\memory.md'),
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
$body = Invoke-RestMethod "$BaseUrl/api/insights?limit=$Top" -TimeoutSec 30
$lines = @(
    '# harness 历史失败模式（自动生成，供下一轮提示词参考）',
    '',
    "生成时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')；来源：/api/insights；条数：$($body.count)",
    ''
)
if ($body.count -eq 0) {
    $lines += '- （当前没有失败模式）'
} else {
    foreach ($p in $body.patterns) {
        $sample = ($p.sample -replace "`r?`n", ' ').Trim()
        if ($sample.Length -gt 120) { $sample = $sample.Substring(0, 120) + '…' }
        $lines += "- $($p.suite) / $($p.task)：验收「$($p.acceptance)」失败 $($p.count) 次；最近证据：$sample"
    }
}
$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
[System.IO.File]::WriteAllLines($Out, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "已写入 $Out（$($body.count) 条模式）"
