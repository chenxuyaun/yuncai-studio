# C3 流水线执行：按依赖自动推进（真跑）。
#
# 和 pipeline.ps1 的区别：那个只算拓扑、不跑；这个会真的入队并等待。
# 每个节点是一条独立 run，工作区 <runs>/../pipeline/<id>/<node>，
# 节点完成时按 run 的 outcome + 最后一轮 verdict 判定通过/失败，
# 依赖全过才启动下游；任一依赖失败 → 下游 blocked。
#
# 用法：
#   pwsh -File scripts/pipeline-run.ps1 -SpecFile spec.json -Model workbuddy/hy4free -Gateway http://127.0.0.1:8402/v1
#   pwsh -File scripts/pipeline-run.ps1 -SpecJson '{"id":"p1","nodes":[{"id":"one","role":"planner"}]}' -Wait
param(
    [string]$SpecFile = '',
    [string]$SpecJson = '',
    [string]$Model = '',
    [string]$Gateway = '',
    [string]$Provider = '',
    [string]$BaseUrl = 'http://127.0.0.1:8795',
    # 0 = 提交后立刻返回；>0 = 最多等这么多秒
    [int]$WaitSeconds = 0
)
$ErrorActionPreference = 'Stop'

if ($SpecFile) {
    $spec = Get-Content $SpecFile -Raw | ConvertFrom-Json
} elseif ($SpecJson) {
    $spec = $SpecJson | ConvertFrom-Json
} else {
    throw '需要 -SpecFile 或 -SpecJson（可用 scripts/pipeline.ps1 看 spec 形状）'
}

$payload = @{ spec = $spec }
if ($Model) { $payload.model = $Model }
if ($Gateway) { $payload.gateway = $Gateway }
if ($Provider) { $payload.provider = $Provider }

$bytes = [Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Depth 12 -Compress))
try {
    $run = Invoke-RestMethod "$BaseUrl/api/pipeline/run" -Method Post -ContentType 'application/json' -Body $bytes -TimeoutSec 30
} catch {
    $detail = $_.ErrorDetails.Message
    if ($detail) { throw "启动失败：$detail" }
    throw
}

$id = $run.id
Write-Output "流水线 $id"
Write-Output "  工作区根：$($run.workspace_root)"
foreach ($item in $run.started) {
    if ($item.error) { Write-Output "  ✗ $($item.node)：$($item.error)" }
    else { Write-Output "  → $($item.node)  已入队" }
}

if ($WaitSeconds -le 0) {
    Write-Output "（未等待；用 GET $BaseUrl/api/pipeline/status?id=$id 查进度）"
    return
}

$deadline = (Get-Date).AddSeconds($WaitSeconds)
$last = @{}
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $state = Invoke-RestMethod "$BaseUrl/api/pipeline/status?id=$id" -TimeoutSec 20
    foreach ($node in $state.nodes) {
        if ($last[$node.id] -ne $node.status) {
            $last[$node.id] = $node.status
            $stamp = (Get-Date).ToString('HH:mm:ss')
            Write-Output "  [$stamp] $($node.id) → $($node.status)"
        }
    }
    $terminal = @($state.nodes | Where-Object { $_.status -in @('passed', 'failed', 'blocked') })
    if ($terminal.Count -eq $state.nodes.Count) {
        Write-Output "全部结束：$((($state.nodes | ForEach-Object { "$($_.id)=$($_.status)" }) -join '，'))"
        return
    }
}
Write-Output "等待超时（$WaitSeconds 秒）。用 GET $BaseUrl/api/pipeline/status?id=$id 继续看。"
