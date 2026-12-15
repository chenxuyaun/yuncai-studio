# C3 合并 gate：计算多 agent 合并计划（可选 apply 写入），不调用模型。
# 用法：pwsh -File scripts/merge-gate.ps1 -Base <dir> -Dest <dir> -AgentDir "<a1>,<a2>"
# 注：pwsh -File 下 [string[]] 命令行参数只收到一个元素，所以用逗号分隔字符串再 split。
param(
    [Parameter(Mandatory = $true)][string]$Base,
    [Parameter(Mandatory = $true)][string]$Dest,
    [Parameter(Mandatory = $true)][string]$AgentDir,
    [switch]$Apply,
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
$dirs = @($AgentDir -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($dirs.Count -lt 2) { throw "至少需要 2 个 agent 目录，当前 $($dirs.Count)" }
$list = New-Object 'System.Collections.Generic.List[object]'
$i = 0
foreach ($d in $dirs) {
    $i++
    $list.Add([pscustomobject]@{ name = "exec$i"; dir = $d })
}
$body = @{
    base = $Base
    dest = $Dest
    agents = $list.ToArray()
    apply = [bool]$Apply
} | ConvertTo-Json -Depth 5 -Compress
# 显式 UTF8 字节数组：避开 Invoke-RestMethod 对反斜杠路径的转义坑。
$bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
try {
    $r = Invoke-RestMethod "$BaseUrl/api/merge" -Method Post -ContentType 'application/json' -Body $bytes -TimeoutSec 30
    if ($r.error) {
        Write-Output "错误：$($r.error)"
        if ($r.plan -and -not $r.plan.ok) { Write-Output "冲突：$($r.plan.conflicts.Count) 处（目标目录未写入）"; exit 3 }
        exit 1
    }
    if ($r.ok) {
        Write-Output "合并计划 OK：改动 $($r.decisions.Count) 个文件，未变 $($r.unchanged) 个。"
        if ($Apply) { Write-Output "已写入 $($r.dest)（applied=$($r.applied)）" }
        else { Write-Output "预览模式；加 -Apply 才写。" }
    } else {
        Write-Output "冲突：$($r.conflicts.Count) 处"
    }
    $r | ConvertTo-Json -Depth 6
} catch {
    $code = [int]$_.Exception.Response.StatusCode
    if ($code -eq 409) {
        Write-Output "409 冲突：拒绝合并（目标目录未写入）。"
        exit 3
    }
    throw
}
