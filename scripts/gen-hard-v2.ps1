$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'engine\harness\benchmarks\hard-v1.json'
$out = Join-Path $root 'engine\harness\benchmarks\hard-v2.json'
$j = Get-Content $src -Raw | ConvertFrom-Json -Depth 20

$j.id = 'hard-v2'
$j.name = '难度校准套件 v2'
$j.description = 'hard-v1 的加强版：CSV 负数/多区域、日志要求超时配置与证据、重命名加第三个动态引用、报告加 sha256 自检。目标首轮通过率 40–70%。'

foreach ($t in $j.tasks) {
    switch ($t.id) {
        'csv-currency' {
            $t.setup[0].content = @'
region;amount
north;"1.005"
south;"(2.50)"
north;"0.995"
east;"1,234.56"
west;"-1.005"
west;"2"
'@
            $t.hidden[0].cmd = 'powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw out.json); if($j.north -ne ''2.01'' -or $j.south -ne ''-2.50'' -or $j.east -ne ''1234.56'' -or $j.west -ne ''0.99''){exit 1}'
            $t.body = $t.body.Replace('- 再按 region 求和；', '- 再按 region 求和（每个 region 都可能有多行，正负混合）；')
        }
        'log-pool' {
            $t.body = $t.body.Replace('1. 修改 `config.yaml`，把连接池大小调到至少 8（保留其它配置）；', '1. 修改 `config.yaml`：连接池大小至少 8，**超时至少 5000ms**（保留其它配置）；')
            $t.body = $t.body.Replace('并引用日志里的关键行。', '并在诊断里引用日志里的 `pool ready size=1` 与 `acquire timeout after 3000ms` 两处证据。')
            $t.hidden[0].cmd = 'powershell -NoProfile -Command $t=(Get-Content -Raw diagnosis.md).ToLower(); if($t -notmatch ''pool''){exit 1}; if($t -notmatch ''exhaust''){exit 1}; if($t -notmatch ''acquire''){exit 1}; if($t -notmatch ''size=1''){exit 1}; if($t -notmatch ''3000ms''){exit 1}; $c=Get-Content -Raw config.yaml; if($c -notmatch ''timeout_ms:\s*([0-9]+)''){exit 1}; if([int]$Matches[1] -lt 5000){exit 1}'
        }
        'rename-alias' {
            $t.setup += @{ path = 'lib\c.ps1'; content = @'
. .\lib\a.ps1
function Use-C($x) {
    $name = 'old' + '_name'
    return & $name $x
}
'@ }
            $t.body = $t.body.Replace('- `main.ps1` 用字符串拼出来的 `old_name` **不能改**，所以要保留一个兼容别名（`Set-Alias` 或包装函数），', '- `main.ps1` 和 `lib/c.ps1` 用字符串拼出来的 `old_name` **不能改**，所以要保留一个兼容别名（`Set-Alias` 或包装函数），')
            $t.hidden += @{ id = 'dynamic-c'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\lib\c.ps1; if ((Use-C 3) -ne 4) { exit 1 }'; expect_exit = 0 }
        }
        'report-bytes' {
            $t.body = $t.body.Replace('- 文件必须以一个换行结尾（最后两个字节是 `0A 0A`，因为空行 + 结尾换行）。', "- 文件必须以一个换行结尾（最后两个字节是 ``0A 0A``，因为空行 + 结尾换行）。`n- 另外创建 ``docs/report.sha256``：内容是 ``report.md`` 的 SHA-256（小写十六进制，后面跟一个换行）。")
            $t.hidden += @{ id = 'sha'; kind = 'command'; cmd = 'powershell -NoProfile -Command $want=(Get-FileHash -Algorithm SHA256 docs\report.md).Hash.ToLower(); $got=(Get-Content -Raw docs\report.sha256).Trim().ToLower(); if($want -ne $got){exit 1}'; expect_exit = 0 }
        }
    }
}

$json = $j | ConvertTo-Json -Depth 12
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'
