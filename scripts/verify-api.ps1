# 只读冒烟：检查 harness 的新接口是否都活着（不写任何数据）。
param(
    [string]$BaseUrl = "http://127.0.0.1:8791",
    [string]$Label = "bench:arc-mini-v1"
)
$ErrorActionPreference = "Stop"
$fail = 0
function Check($name, $url, $test) {
    try {
        $resp = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 10
        $ok = $resp.StatusCode -eq 200 -and (& $test $resp.Content)
        if ($ok) { "  [ok]   $name" } else { "  [FAIL] $name (status=$($resp.StatusCode))"; $script:fail++ }
    } catch {
        "  [FAIL] $name ($($_.Exception.Message))"
        $script:fail++
    }
}
Check "health" "$BaseUrl/api/health" { param($c) ($c | ConvertFrom-Json).ok -eq $true }
Check "runs 有 running_pid/total" "$BaseUrl/api/runs?limit=1" { param($c) $j = $c | ConvertFrom-Json; ($j.PSObject.Properties.Name -contains 'running_pid') -and ($j.PSObject.Properties.Name -contains 'total') }
Check "scorecard 有 median/p90" "$BaseUrl/api/scorecard" { param($c) $j = $c | ConvertFrom-Json; $null -ne $j.medianSeconds -and $null -ne $j.p90Seconds }
Check "scorecard 可按模型过滤" "$BaseUrl/api/scorecard?model=deepseek-flash" { param($c) $j = $c | ConvertFrom-Json; $null -ne $j.total }
Check "leaderboard 有 categories/models" "$BaseUrl/api/leaderboard" { param($c) $j = $c | ConvertFrom-Json; $null -ne $j.categories -and $null -ne $j.models }
Check "benchmarks 有 stats" "$BaseUrl/api/benchmarks" { param($c) $j = $c | ConvertFrom-Json; $null -ne $j.suites -and $j.suites.Count -gt 0 }
Check "report 有总览/人类基线或按类别" "$BaseUrl/api/report?label=$([uri]::EscapeDataString($Label))" { param($c) $c -match '## 总览' -and ($c -match '## 人[类]基线' -or $c -match '## 按类别') }
Check "report csv 形状" "$BaseUrl/api/report?format=csv&label=$([uri]::EscapeDataString($Label))" { param($c) ($c -split "`n")[0].Trim() -eq "run,task,outcome,rounds,seconds,tokens,model" }
Check "report json 形状" "$BaseUrl/api/report?format=json&label=$([uri]::EscapeDataString($Label))" { param($c) $j = $c | ConvertFrom-Json; $null -ne $j.scorecard.total -and $null -ne $j.runs }
Check "templates 15 条" "$BaseUrl/api/templates" { param($c) ($c | ConvertFrom-Json).templates.Count -ge 15 }
if ($fail -eq 0) { "结果：全部通过"; exit 0 } else { "结果：$fail 项失败"; exit 1 }




