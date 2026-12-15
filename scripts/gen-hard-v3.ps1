$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'engine\harness\benchmarks\hard-v2.json'
$out = Join-Path $root 'engine\harness\benchmarks\hard-v3.json'
$j = Get-Content $src -Raw | ConvertFrom-Json -Depth 20
$j.id = 'hard-v3'
$j.name = '难度校准套件 v3'
$j.description = '前 3 题继承 hard-v2；新增表达式求值（优先级/右结合/一元负号）、二进制记录解析（小端）、时间窗聚合（边界）。目标首轮通过率 40–70%。'

# 只保留 3 道基础题，避免太长
$keep = @('csv-currency', 'pager-1based', 'money-halfup')
$j.tasks = @($j.tasks | Where-Object { $keep -contains $_.id })

$tasks = @()

# --- 表达式求值 ---
$exprTests = @'
. .\eval.ps1
if ((Invoke-Expr '2+2*2') -ne 6) { Write-Error 't1'; exit 1 }
if ((Invoke-Expr '(2+3)*4') -ne 20) { Write-Error 't2'; exit 1 }
if ((Invoke-Expr '2^3') -ne 8) { Write-Error 't3'; exit 1 }
'ok'
'@
$tasks += @{
  id = 'expr-eval'; category = '代码'; title = '实现带优先级的小表达式求值器'; human_minutes = 15
  setup = @(@{ path = 'tests.ps1'; content = $exprTests })
  body = @'
# 实现带优先级的小表达式求值器

创建 `eval.ps1`，导出函数 `Invoke-Expr($s)`，对整数表达式求值并返回数字（int 或 decimal 均可）。

语法（必须全部支持）：
- 整数、空白；
- `+ - * / %`，其中 `* / %` 同级、左结合；
- `^` 幂，**右结合**，优先级高于 `* / %`；
- 括号；
- 一元负号：紧跟在运算符或开头时使用；`-2^2` 必须等于 `-4`（即先算 `2^2` 再取负），
  但 `2^-1` 必须合法（等于 0.5）；
- 非法输入抛异常即可，不需要返回值。

`tests.ps1` 是可见测试（`powershell -File tests.ps1` 应通过）。

```yaml acceptance
- id: tests
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -File tests.ps1
  expect_exit: 0
- id: file
  kind: artifact
  path: eval.ps1
  min_bytes: 10
```
'@
  hidden = @(
    @{ id = 'unary'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\eval.ps1; if ((Invoke-Expr ''-2^2'') -ne -4) { exit 1 }'; expect_exit = 0 },
    @{ id = 'right-assoc'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\eval.ps1; if ((Invoke-Expr ''2^3^2'') -ne 512) { exit 1 }'; expect_exit = 0 },
    @{ id = 'neg-exponent'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\eval.ps1; if ((Invoke-Expr ''2^-1'') -ne 0.5) { exit 1 }'; expect_exit = 0 }
  )
}

# --- 二进制记录 ---
$rec = New-Object System.Collections.Generic.List[byte]
$rec.AddRange([byte[]](0x59,0x4E,0x43,0x31))   # YNC1
$rec.AddRange([BitConverter]::GetBytes([uint16]3))
foreach ($pair in @(@('alpha',10),@('beta',-3),@('gamma',7))) {
    $name = [Text.Encoding]::UTF8.GetBytes($pair[0])
    $rec.Add([byte]$name.Length)
    $rec.AddRange($name)
    $rec.AddRange([BitConverter]::GetBytes([int32]$pair[1]))
}
$b64 = [Convert]::ToBase64String($rec.ToArray())
$tasks += @{
  id = 'binary-records'; category = '数据'; title = '解析自定义二进制记录'; human_minutes = 12
  setup = @(@{ path = 'data.b64'; content = $b64 })
  body = @'
# 解析自定义二进制记录

`data.b64` 是二进制文件的 Base64。二进制格式（全部小端）：

- 4 字节魔数：ASCII `YNC1`；
- 2 字节无符号整数 `count`；
- 重复 `count` 次记录：
  - 1 字节无符号 `len`；
  - `len` 字节 UTF-8 字符串 `name`；
  - 4 字节有符号整数 `value`。

解析后输出 `result.json`：
`{"count":3,"sum":14,"names":["alpha","beta","gamma"]}`（names 按字符串升序）。

```yaml acceptance
- id: out
  kind: artifact
  path: result.json
  min_bytes: 10
- id: count
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw result.json); if($j.count -ne 3){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{ id = 'exact'; kind = 'command'; cmd = 'powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw result.json); if($j.sum -ne 14){exit 1}; if(($j.names -join '','') -ne ''alpha,beta,gamma''){exit 1}'; expect_exit = 0 })
}

# --- 时间窗聚合 ---
$log = @'
2026-11-09T10:00:00 50 /a
2026-11-09T10:00:05 120 /b
2026-11-09T10:00:59 101 /c
2026-11-09T10:01:00 100 /d
2026-11-09T10:01:30 200 /e
2026-11-09T10:02:00 999 /f
'@
$tasks += @{
  id = 'time-window'; category = '数据'; title = '按分钟统计慢请求'; human_minutes = 10
  setup = @(@{ path = 'access.log'; content = $log })
  body = @'
# 按分钟统计慢请求

`access.log` 每行：`ISO时间 耗时毫秒 路径`。

统计 **10:00 与 10:01 两个整分钟**内、耗时 **严格大于 100ms** 的请求数，输出 `stats.json`：
`{"10:00":2,"10:01":1}`。

注意边界：耗时正好 100 不算；秒数到 59 属于当前分钟；下一分钟整点不属于上一分钟。

```yaml acceptance
- id: out
  kind: artifact
  path: stats.json
  min_bytes: 2
- id: first
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw stats.json); if($j.'10:00' -ne 2){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{ id = 'exact'; kind = 'command'; cmd = 'powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw stats.json); if($j.'10:01' -ne 1){exit 1}; if($j.PSObject.Properties.Name.Count -ne 2){exit 1}'; expect_exit = 0 })
}

$j.tasks = @($j.tasks) + $tasks
$json = $j | ConvertTo-Json -Depth 12
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'


