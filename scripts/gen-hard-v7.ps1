$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$v6 = Get-Content (Join-Path $root 'engine\harness\benchmarks\hard-v6.json') -Raw | ConvertFrom-Json
$tasks = @(@($v6.tasks | Where-Object { $_.id -eq 'expr-eval' })[0])

# --- 布尔表达式 ---
$boolTests = @'
. .\bool.ps1
if ((Invoke-BoolExpr 'true AND false') -ne $false) { Write-Error 't1'; exit 1 }
if ((Invoke-BoolExpr 'NOT false') -ne $true) { Write-Error 't2'; exit 1 }
if ((Invoke-BoolExpr '(true OR false) AND true') -ne $true) { Write-Error 't3'; exit 1 }
'ok'
'@
$tasks += @{
  id = 'bool-expr'; category = '代码'; title = '布尔表达式求值（优先级 NOT/AND/OR）'; human_minutes = 20
  setup = @(@{ path = 'tests.ps1'; content = $boolTests })
  body = @'
# 布尔表达式求值（优先级 NOT/AND/OR）

创建 `bool.ps1`，导出 `Invoke-BoolExpr($s)`，返回 `$true` / `$false`。

支持：
- 字面量 `true` / `false`（小写）；
- 运算符 `NOT`、`AND`、`OR`（大写）；
- 括号；
- 空白忽略。

优先级：`NOT` > `AND` > `OR`；`AND`/`OR` 左结合；`NOT` 作用于紧跟的主表达式（可以是括号）。
非法输入抛异常。

`tests.ps1` 是可见测试（`powershell -File tests.ps1` 应通过）。

```yaml acceptance
- id: tests
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -File tests.ps1
  expect_exit: 0
- id: file
  kind: artifact
  path: bool.ps1
  min_bytes: 10
```
'@
  hidden = @(
    @{ id = 'precedence'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\bool.ps1; if ((Invoke-BoolExpr ''true OR false AND false'') -ne $true) { exit 1 }; if ((Invoke-BoolExpr ''NOT true OR true'') -ne $true) { exit 1 }'; expect_exit = 0 },
    @{ id = 'not-paren'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\bool.ps1; if ((Invoke-BoolExpr ''NOT (true OR false) AND true'') -ne $false) { exit 1 }; if ((Invoke-BoolExpr ''NOT NOT true'') -ne $true) { exit 1 }'; expect_exit = 0 }
  )
}

# --- cron 解析 ---
$cronExpected = '["2026-01-01 12:00","2026-01-05 12:00","2026-01-12 12:00","2026-01-19 12:00","2026-01-26 12:00"]'
$cronB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($cronExpected))
$tasks += @{
  id = 'cron-next'; category = '代码'; title = '解析 5 段 cron 并求接下来 5 次'; human_minutes = 30
  setup = @()
  body = @'
# 解析 5 段 cron 并求接下来 5 次

创建 `cron.ps1`，导出 `Get-NextRuns($expr, $from, $count)`，返回字符串数组，格式 `yyyy-MM-dd HH:mm`。

支持 5 段：`分 时 日 月 周`，每段可以是：
- `*`；
- 数字、范围 `a-b`、步长 `*/n` 或 `a-b/n`、逗号列表 `a,b`；
- 周：0/7=周日，1=周一 … 6=周六。

语义：
- 日与周**都受限**时，按标准 cron 取**或**（任一匹配即可）；只有一个受限时按那个；
- 从 `$from` 的下一分钟开始找；
- 结果按时间升序。

```yaml acceptance
- id: file
  kind: artifact
  path: cron.ps1
  min_bytes: 10
- id: visible
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -Command . .\cron.ps1; $r=Get-NextRuns ''*/15 * * * *'' ([datetime]''2026-01-01 00:07'') 3; if($r.Count -ne 3){exit 1}; if($r[0] -ne ''2026-01-01 00:15''){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'or-rule'; kind = 'command'
    cmd = ('powershell -NoProfile -ExecutionPolicy Bypass -Command . .\cron.ps1; $r=Get-NextRuns ''0 12 1 * 1'' ([datetime]''2026-01-01 00:00'') 5; $b64=''' + $cronB64 + '''; $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))); if($r.Count -ne 5){exit 1}; for($i=0;$i -lt 5;$i++){ if($r[$i] -ne $want[$i]){exit 1} }')
    expect_exit = 0
  })
}

$suite = [ordered]@{
  id = 'hard-v7'
  name = '难度套件 v7（表达式/布尔/cron）'
  description = 'expr + 布尔优先级 + cron（日/周 OR 语义）；目标 firstPass 40–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
$out = Join-Path $root 'engine\harness\benchmarks\hard-v7.json'
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'
