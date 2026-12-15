$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'engine\harness\benchmarks\hard-v4.json'

$tasks = @()

# --- 迷你正则 ---
$tests = @'
. .\regex.ps1
if (-not (Test-MiniRegex '^a.*b$' 'axxxb')) { Write-Error 't1'; exit 1 }
if (Test-MiniRegex '^a.*b$' 'ac') { Write-Error 't2'; exit 1 }
if (-not (Test-MiniRegex 'a*' '')) { Write-Error 't3'; exit 1 }
'ok'
'@
$tasks += @{
  id = 'regex-mini'; category = '代码'; title = '实现迷你正则匹配器'; human_minutes = 20
  setup = @(@{ path = 'tests.ps1'; content = $tests })
  body = @'
# 实现迷你正则匹配器

创建 `regex.ps1`，导出 `Test-MiniRegex($pattern, $text)`，返回 `$true` / `$false`。

只支持这些语法（其它字符按字面量）：
- `.` 匹配任意单个字符；
- `*` 表示**前一个元素**重复 0 次或多次；
- `^` 只在开头表示锚定开始；`$` 只在结尾表示锚定结束；
- 不支持转义、分组、或 `|`。

`*` 出现在开头（没有前一个元素）属于非法模式，抛异常即可。

`tests.ps1` 是可见测试（`powershell -File tests.ps1` 应通过）。

```yaml acceptance
- id: tests
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -File tests.ps1
  expect_exit: 0
- id: file
  kind: artifact
  path: regex.ps1
  min_bytes: 10
```
'@
  hidden = @(
    @{ id = 'anchored'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\regex.ps1; if (-not (Test-MiniRegex ''^a.*b$'' ''ab'')) { exit 1 }; if (Test-MiniRegex ''^a.*b$'' ''xab'') { exit 1 }'; expect_exit = 0 },
    @{ id = 'star-empty'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\regex.ps1; if (-not (Test-MiniRegex ''^$'' '''')) { exit 1 }; if (-not (Test-MiniRegex ''a*'' ''aaa'')) { exit 1 }; if (Test-MiniRegex ''a*'' ''b'') { exit 1 }'; expect_exit = 0 },
    @{ id = 'dot'; kind = 'command'; cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\regex.ps1; if (-not (Test-MiniRegex ''^.$'' ''x'')) { exit 1 }; if (Test-MiniRegex ''^.$'' ''xy'') { exit 1 }'; expect_exit = 0 }
  )
}

# --- 字素反转 ---
$inputJson = '["ab","a👨‍👩‍👧‍👦b","🇨🇳x","e' + [char]0x0301 + 'x","👍🏽ok"]'
$expectedJson = '["ba","b👨‍👩‍👧‍👦a","x🇨🇳","xe' + [char]0x0301 + '","ko👍🏽"]'
$tasks += @{
  id = 'grapheme-reverse'; category = '代码'; title = '按字素簇反转字符串'; human_minutes = 25
  setup = @(@{ path = 'input.json'; content = $inputJson })
  body = @'
# 按字素簇反转字符串

读取 `input.json`（字符串数组），按**字素簇（grapheme cluster）**反转每个字符串，输出 `out.json`（数组，顺序与输入一致）。

规则：
- 普通字符各自一簇；
- 组合附加符号跟随基字符（例如 `e` + U+0301 算一簇）；
- ZWJ 连接的家庭 emoji（👨‍👩‍👧‍👦）算一簇；
- 区域指示符对（国旗，如 🇨🇳）算一簇；
- 肤色修饰符跟随基 emoji（👍🏽 算一簇）。

例如：`"a👨‍👩‍👧‍👦b"` → `"b👨‍👩‍👧‍👦a"`，`"🇨🇳x"` → `"x🇨🇳"`。

```yaml acceptance
- id: out
  kind: artifact
  path: out.json
  min_bytes: 2
- id: first
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw out.json); if($j[0] -ne 'ba'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'exact'; kind = 'command'
    cmd = ('powershell -NoProfile -Command $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(''' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($expectedJson)) + '''))); $got=ConvertFrom-Json (Get-Content -Raw out.json); if($got.Count -ne $want.Count){exit 1}; for($i=0;$i -lt $want.Count;$i++){ if($got[$i] -ne $want[$i]){exit 1} }')
    expect_exit = 0
  })
}

$suite = [ordered]@{
  id = 'hard-v4'
  name = '难度套件 v4（正则/字素）'
  description = '两道理应首轮失败的题：迷你正则匹配器、按字素簇反转（ZWJ/国旗/组合符）。目标 firstPass 40–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'

