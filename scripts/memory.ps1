# 查看/编辑 harness 记忆文件（B），不调用模型。
param(
    [string]$Set = '',
    [switch]$Clear,
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
if ($Clear) {
    $r = Invoke-RestMethod "$BaseUrl/api/memory" -Method Delete -TimeoutSec 15
    "已清除：$($r.path)（exists=$($r.exists)）"
    exit 0
}
if ($Set) {
    $body = @{ content = $Set } | ConvertTo-Json
    $r = Invoke-RestMethod "$BaseUrl/api/memory" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 15
    "已写入：$($r.path)（$($r.bytes) 字节）"
    exit 0
}
$r = Invoke-RestMethod "$BaseUrl/api/memory" -TimeoutSec 15
"路径：$($r.path)"
"存在：$($r.exists)（$($r.bytes) 字节）"
if ($r.exists) { ""; $r.content }
