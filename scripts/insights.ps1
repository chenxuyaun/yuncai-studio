# 打印失败模式库（套件 × 任务 × 验收），不调用模型。
param(
    [int]$Limit = 20,
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
$body = Invoke-RestMethod "$BaseUrl/api/insights?limit=$Limit" -TimeoutSec 30
if ($body.count -eq 0) { "没有失败模式（或全部 run 都通过）"; exit 0 }
"{0,-14} {1,-24} {2,-12} {3,5}  {4}" -f '套件', '任务', '验收项', '次数', '最近证据'
foreach ($p in $body.patterns) {
    $sample = ($p.sample -replace "`r?`n", ' ')
    if ($sample.Length -gt 40) { $sample = $sample.Substring(0, 40) + '…' }
    "{0,-14} {1,-24} {2,-12} {3,5}  {4}" -f $p.suite, $p.task, $p.acceptance, $p.count, $sample
}
