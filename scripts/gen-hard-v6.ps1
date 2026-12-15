$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$v5 = Get-Content (Join-Path $root 'engine\harness\benchmarks\hard-v5.json') -Raw | ConvertFrom-Json
$tasks = @($v5.tasks | Where-Object { $_.id -in @('expr-eval', 'grapheme-reverse') })

# --- 栈式虚拟机 ---
$prog = '{"code":[{"op":"PUSH","value":2},{"op":"PUSH","value":3},{"op":"ADD"},{"op":"DUP"},{"op":"MUL"},{"op":"HALT"}]}'
$tasks += @{
  id = 'stack-vm'; category = '代码'; title = '实现栈式虚拟机（含跳转）'; human_minutes = 25
  setup = @(@{ path = 'program.json'; content = $prog })
  body = @'
# 实现栈式虚拟机（含跳转）

创建 `vm.ps1`，导出 `Invoke-VM($program)`；`$program` 是 `Program` 对象（含 `code` 数组），
返回**执行结束时的栈**（数组）。

指令（每条是 `{op, ...}`）：
- `PUSH value`：压入整数；
- `ADD` / `SUB` / `MUL`：弹出 b、a，压入 `a op b`（注意顺序）；
- `DUP`：复制栈顶；
- `SWAP`：交换栈顶两个；
- `DEC`：栈顶减 1；
- `JMP n`：跳到下标 n（0 基）；
- `JNZ n`：弹出栈顶，非 0 则跳到 n；
- `HALT`：结束。

其它规则：指令数超过 10000 步视为死循环，抛异常；栈空时执行二元指令也抛异常。

可见样例 `program.json` 的结果应为 `[30]`（2+3=5，DUP，MUL）。

```yaml acceptance
- id: file
  kind: artifact
  path: vm.ps1
  min_bytes: 10
- id: sample
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -Command . .\vm.ps1; $p=ConvertFrom-Json (Get-Content -Raw program.json); $r=Invoke-VM $p; if(($r -join ',') -ne '30'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'loop'; kind = 'command'
    cmd = ('powershell -NoProfile -ExecutionPolicy Bypass -Command . .\vm.ps1; $p=ConvertFrom-Json ''{"code":[{"op":"PUSH","value":5},{"op":"PUSH","value":1},{"op":"JNZ","n":4},{"op":"HALT"},{"op":"PUSH","value":0},{"op":"HALT"}]}''; $r=Invoke-VM $p; if(($r -join '','') -ne ''0''){exit 1}')
    expect_exit = 0
  })
}

# --- 区间合并 ---
$intervals = '[[1,3],[2,6],[8,10],[15,18],[18,20]]'
$merged = '[[1,6],[8,10],[15,20]]'
$tasks += @{
  id = 'interval-merge'; category = '数据'; title = '合并闭区间（含相切）'; human_minutes = 12
  setup = @(@{ path = 'intervals.json'; content = $intervals })
  body = @'
# 合并闭区间（含相切）

读 `intervals.json`（数组，每项 `[start, end]`，闭区间），按 start 升序合并所有重叠**或相切**的区间，
输出 `merged.json`（数组，按 start 升序）。

- 相切算重叠：`[1,2]` 与 `[2,3]` 合并为 `[1,3]`；
- 被包含的区间并入外层；
- 输入可能无序。

```yaml acceptance
- id: out
  kind: artifact
  path: merged.json
  min_bytes: 2
- id: shape
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw merged.json); if($j.Count -ne 3){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'exact'; kind = 'command'
    cmd = ('powershell -NoProfile -Command $b64=''' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($merged)) + '''; $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))); $got=ConvertFrom-Json (Get-Content -Raw merged.json); if($got.Count -ne $want.Count){exit 1}; for($i=0;$i -lt $want.Count;$i++){ if([int]$got[$i][0] -ne [int]$want[$i][0] -or [int]$got[$i][1] -ne [int]$want[$i][1]){exit 1} }')
    expect_exit = 0
  })
}

# --- 字典序拓扑排序 ---
$graph = '{"nodes":["d","a","b","c"],"edges":[["a","b"],["a","c"],["b","d"],["c","d"]]}'
$order = '["a","b","c","d"]'
$tasks += @{
  id = 'topo-lex'; category = '代码'; title = '字典序拓扑排序（含环检测）'; human_minutes = 20
  setup = @(@{ path = 'graph.json'; content = $graph })
  body = @'
# 字典序拓扑排序（含环检测）

创建 `topo.ps1`，导出 `Invoke-Topo($graph)`；读 `graph.json`（`{nodes, edges}`，边 `[from, to]` 表示 from 必须先于 to），输出 `order.json`
（数组）。要求：

- 每次从**当前入度为 0** 的节点中选**字典序最小**的；
- 有环时抛异常（不要输出假顺序）。

```yaml acceptance
- id: out
  kind: artifact
  path: order.json
  min_bytes: 2
- id: first
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw order.json); if($j[0] -ne 'a'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(
    @{ id = 'exact'; kind = 'command'; cmd = ('powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw order.json); $b64=''' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($order)) + '''; $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))); if(($j -join '','') -ne ($want -join '','')){exit 1}'); expect_exit = 0 },
    @{ id = 'cycle'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\topo.ps1; $g=ConvertFrom-Json ''{"nodes":["a","b"],"edges":[["a","b"],["b","a"]]}''; try { $null = Invoke-Topo $g; exit 1 } catch { exit 0 }'; expect_exit = 0 }
  )
}

$suite = [ordered]@{
  id = 'hard-v6'
  name = '难度套件 v6'
  description = 'expr/grapheme + 栈式 VM + 区间合并 + 字典序拓扑；目标 firstPass 40–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
$out = Join-Path $root 'engine\harness\benchmarks\hard-v6.json'
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'


