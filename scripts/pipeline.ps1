# C3 流水线编排（只读）：校验 spec、算拓扑层级与当前可启动节点。
# 不调用模型；真正的 DSH 会话/合并执行留给调用方。
# 用法：
#   pwsh -File scripts/pipeline.ps1                 # 用内置示例 spec
#   pwsh -File scripts/pipeline.ps1 -SpecFile x.json
#   pwsh -File scripts/pipeline.ps1 -SpecJson '{"nodes":[...],"passed":[],"failed":[]}'
param(
    [string]$SpecFile = '',
    [string]$SpecJson = '',
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
if ($SpecFile) {
    $spec = Get-Content $SpecFile -Raw | ConvertFrom-Json
} elseif ($SpecJson) {
    $spec = $SpecJson | ConvertFrom-Json
} else {
    $spec = Invoke-RestMethod "$BaseUrl/api/pipeline" -TimeoutSec 15
    Write-Output "使用内置示例 spec（GET /api/pipeline）。"
}
$bytes = [Text.Encoding]::UTF8.GetBytes(($spec | ConvertTo-Json -Depth 10 -Compress))
try {
    $r = Invoke-RestMethod "$BaseUrl/api/pipeline" -Method Post -ContentType 'application/json' -Body $bytes -TimeoutSec 20
} catch {
    $body = $_.ErrorDetails.Message
    if ($body) { $r = $body | ConvertFrom-Json } else { throw }
}
if ($r.errors.Count -gt 0) {
    Write-Output "spec 有问题："
    $r.errors | ForEach-Object { "  - $_" }
    exit 1
}
Write-Output "流水线 $($r.id)：$($r.order.Count) 节点，$($r.levels.Count) 层"
$i = 0
foreach ($lv in $r.levels) { $i++; "  层 $i：$($lv -join ', ')" }
Write-Output "拓扑序：$($r.order -join ' > ')"
Write-Output "当前可启动：$($r.ready -join ', ')"
