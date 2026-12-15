# 查看工具调用画像（C1 审计），不调用模型。
param(
    [string]$Label = '',
    [string]$Dir = '',
    [int]$Limit = 15,
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
if (-not $Label -and -not $Dir) { throw '需要 -Label 或 -Dir' }
if ($Dir) {
    $body = Invoke-RestMethod "$BaseUrl/api/tools?dir=$([uri]::EscapeDataString($Dir))" -TimeoutSec 30
} else {
    $body = Invoke-RestMethod "$BaseUrl/api/tools?label=$([uri]::EscapeDataString($Label))&limit=$Limit" -TimeoutSec 30
}
"调用总数：$($body.count)"
"按工具：" + (($body.byTool.PSObject.Properties | Sort-Object Value -Descending | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ', ')
""
$body.calls | Select-Object -First $Limit | ForEach-Object {
    $d = $_.detail
    if ($d.Length -gt 70) { $d = $d.Substring(0, 70) + '…' }
    "{0,-6} {1,-6} {2}" -f $_.round, $_.name, $d
}
