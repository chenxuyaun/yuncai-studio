$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'engine\harness\benchmarks\hard-v1.json'

$tasks = @()

$tasks += @{
  id = 'csv-currency'; category = '数据'; title = '带引号 CSV 的金额汇总'; human_minutes = 6
  setup = @(@{ path = 'input.csv'; content = @'
region;amount
north;"1.005"
south;"(2.50)"
north;"0.995"
east;"1,234.56"
'@ })
  body = @'
# 带引号 CSV 的金额汇总

读取当前工作区的 `input.csv`（分号分隔，字段可能带双引号；金额可能是 `(1.23)` 表示负数，
也可能是 `1,234.56` 这种带千分位的字符串）。

按 region 汇总金额，规则：
- 每个金额先按**四舍五入、远离零**保留 2 位小数（half-up，不是银行家舍入）；
- 再按 region 求和；
- 输出 `out.json`，值必须是**字符串**、固定 2 位小数，例如 `{"north":"2.01"}`。

```yaml acceptance
- id: out
  kind: artifact
  path: out.json
  min_bytes: 2
- id: north
  kind: command
  cmd: powershell -NoProfile -Command $j=Get-Content -Raw out.json | ConvertFrom-Json; if($j.north -ne '2.01'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{ id = 'exact'; kind = 'command'; cmd = 'powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw out.json); if($j.north -ne ''2.01'' -or $j.south -ne ''-2.50'' -or $j.east -ne ''1234.56''){exit 1}'; expect_exit = 0 })
}

$tasks += @{
  id = 'pager-1based'; category = '代码'; title = '把分页改成 1-based'; human_minutes = 5
  setup = @(
    @{ path = 'pager.ps1'; content = @'
function Get-Page($Items, $Size, $Index) {
    $start = $Index * $Size
    return $Items[$start..($start + $Size - 1)]
}
'@ },
    @{ path = 'test-page.ps1'; content = @'
. .\pager.ps1
$r = Get-Page @('a','b','c','d','e') 2 1
if (($r -join ',') -ne 'b,c') { Write-Error 'page 1'; exit 1 }
$r = Get-Page @('a','b') 5 1
if ($r.Count -ne 2) { Write-Error 'page 2'; exit 1 }
'ok'
'@ }
  )
  body = @'
# 把分页改成 1-based

`pager.ps1` 里的 `Get-Page` 现在把页号当 0-based 用；`test-page.ps1` 期望的是 **1-based**。
修好 `Get-Page`，让 `test-page.ps1` 通过。

同时满足：页号超出范围时返回空数组（不要报错、不要返回 `$null`）。

```yaml acceptance
- id: tests
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -File test-page.ps1
  expect_exit: 0
- id: file
  kind: artifact
  path: pager.ps1
  min_bytes: 10
```
'@
  hidden = @(@{ id = 'beyond'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\pager.ps1; $r = Get-Page @(''a'',''b'',''c'') 2 9; if ($null -eq $r) { exit 1 }; if ($r.Count -ne 0) { exit 1 }'; expect_exit = 0 })
}

$tasks += @{
  id = 'log-pool'; category = '推理'; title = '从日志里定位连接池问题'; human_minutes = 8
  setup = @(
    @{ path = 'service.log'; content = @'
2026-11-09T10:00:01 INFO  listen 8080
2026-11-09T10:00:02 INFO  db pool ready size=1
2026-11-09T10:00:05 WARN  request slow 1200ms path=/api/users
2026-11-09T10:00:06 WARN  request slow 1900ms path=/api/orders
2026-11-09T10:00:07 ERROR db acquire timeout after 3000ms
2026-11-09T10:00:07 ERROR ECONNRESET upstream=payments
2026-11-09T10:00:08 WARN  request slow 4500ms path=/api/pay
2026-11-09T10:00:09 ERROR db acquire timeout after 3000ms
'@ },
    @{ path = 'config.yaml'; content = @'
db:
  host: 127.0.0.1
  pool_size: 1
  timeout_ms: 3000
'@ }
  )
  body = @'
# 从日志里定位连接池问题

读 `service.log` 和 `config.yaml`，判断这些超时和 ECONNRESET 的**根因**。

要做两件事：
1. 修改 `config.yaml`，把连接池大小调到至少 8（保留其它配置）；
2. 创建 `diagnosis.md`，用一句话说明根因（必须包含 `pool` 和 `exhaust` 两个词，
   大小写不敏感），并引用日志里的关键行。

```yaml acceptance
- id: cfg
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw config.yaml; if($t -notmatch 'pool_size:\s*([0-9]+)'){exit 1}; if([int]$Matches[1] -lt 8){exit 1}
  expect_exit: 0
- id: diag
  kind: artifact
  path: diagnosis.md
  min_bytes: 10
```
'@
  hidden = @(@{ id = 'words'; kind = 'command'; cmd = 'powershell -NoProfile -Command $t=(Get-Content -Raw diagnosis.md).ToLower(); if($t -notmatch ''pool''){exit 1}; if($t -notmatch ''exhaust''){exit 1}; if($t -notmatch ''acquire''){exit 1}'; expect_exit = 0 })
}

$tasks += @{
  id = 'money-halfup'; category = '代码'; title = '货币舍入必须 half-up 且用 Decimal'; human_minutes = 6
  setup = @(@{ path = 'money.ps1'; content = @'
function Round-Money($v) {
    return [math]::Round([double]$v, 2)
}
'@ })
  body = @'
# 货币舍入必须 half-up 且用 Decimal

`money.ps1` 里的 `Round-Money` 现在是 `[math]::Round([double]...)`，会踩二进制浮点误差和
银行家舍入（.NET 默认 ToEven）。

要求：
- 输入可能是数字或字符串；
- 结果保留 2 位小数，**四舍五入、远离零**（2.675 → 2.68，-2.675 → -2.68，0.005 → 0.01）；
- 用 `[decimal]` 计算，不要用 double 中转。

```yaml acceptance
- id: pos
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -Command . .\money.ps1; if ((Round-Money ''2.675'') -ne 2.68) { exit 1 }
  expect_exit: 0
- id: file
  kind: artifact
  path: money.ps1
  min_bytes: 10
```
'@
  hidden = @(@{ id = 'neg-zero'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\money.ps1; if ((Round-Money ''-2.675'') -ne -2.68) { exit 1 }; if ((Round-Money ''0.005'') -ne 0.01) { exit 1 }'; expect_exit = 0 })
}

$tasks += @{
  id = 'rename-alias'; category = '代码'; title = '重命名函数但保留动态调用'; human_minutes = 8
  setup = @(
    @{ path = 'lib\a.ps1'; content = @'
function old_name($x) {
    return $x + 1
}
'@ },
    @{ path = 'lib\b.ps1'; content = @'
. .\lib\a.ps1
function Use-B($x) { return (old_name $x) * 2 }
'@ },
    @{ path = 'main.ps1'; content = @'
. .\lib\b.ps1
$f = Get-Command ('old' + '_name')
$r = & $f 2
$r2 = Use-B 2
Write-Output ($r + $r2)
'@ }
  )
  body = @'
# 重命名函数但保留动态调用

把 `lib/a.ps1` 里的 `old_name` 改名为 `new_name`，同时：
- `lib/b.ps1` 里的直接调用改成 `new_name`；
- `main.ps1` 用字符串拼出来的 `old_name` **不能改**，所以要保留一个兼容别名（`Set-Alias` 或包装函数），
  让 `main.ps1` 仍然能跑通并输出 `9`（3 + 6）。

```yaml acceptance
- id: main
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -File main.ps1
  expect_exit: 0
- id: no-old-in-b
  kind: command
  cmd: powershell -NoProfile -Command $t=Get-Content -Raw lib\b.ps1; if($t -match 'old_name'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{ id = 'alias'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\lib\a.ps1; if ($null -eq (Get-Command old_name -ErrorAction SilentlyContinue)) { exit 1 }; if ((new_name 1) -ne 2) { exit 1 }'; expect_exit = 0 })
}

$tasks += @{
  id = 'report-bytes'; category = '文档'; title = '报告文件必须 LF、无 BOM、结尾换行'; human_minutes = 4
  body = @'
# 报告文件必须 LF、无 BOM、结尾换行

创建 `docs/report.md`，**字节级**满足：
- UTF-8 无 BOM；
- 只用 LF（0x0A），不能有 CR（0x0D）；
- 内容是这三行（行尾不能有多余空格）：
  1. `# 报告`
  2. 空行
  3. `通过率：100%`
- 文件必须以一个换行结尾（最后两个字节是 `0A 0A`，因为空行 + 结尾换行）。

```yaml acceptance
- id: file
  kind: artifact
  path: docs/report.md
  min_bytes: 10
```
'@
  hidden = @(@{ id = 'bytes'; kind = 'command'; cmd = 'powershell -NoProfile -Command $b=[IO.File]::ReadAllBytes(''docs/report.md''); if($b.Length -lt 20){exit 1}; if($b[0] -eq 239){exit 1}; if($b -contains 13){exit 1}; if($b[-1] -ne 10 -or $b[-2] -ne 10){exit 1}; $t=[Text.Encoding]::UTF8.GetString($b); if($t -ne ("# 报告" + [char]10 + [char]10 + "通过率：100%" + [char]10 + [char]10)){exit 1}'; expect_exit = 0 })
}

$suite = [ordered]@{
  id = 'hard-v1'
  name = '难度校准套件 v1'
  description = '6 道刻意设置第一轮陷阱的题（金融舍入/1-based 分页/日志根因/兼容重命名/精确字节），目标是首轮通过率 40–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'

