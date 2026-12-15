$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$v4 = Get-Content (Join-Path $root 'engine\harness\benchmarks\hard-v4.json') -Raw | ConvertFrom-Json
$v3 = Get-Content (Join-Path $root 'engine\harness\benchmarks\hard-v3.json') -Raw | ConvertFrom-Json
$tasks = @()
$tasks += @($v4.tasks | Where-Object { $_.id -in @('regex-mini', 'grapheme-reverse') })
$tasks += @(@($v3.tasks | Where-Object { $_.id -eq 'expr-eval' })[0])

# --- bitpack ---
$valuesJson = '[{"value":5,"bits":3},{"value":31,"bits":5},{"value":200,"bits":8}]'
$expectedHex = 'bfc8'
$tasks += @{
  id = 'bitpack'; category = '数据'; title = '按位打包整数（小端位序）'; human_minutes = 15
  setup = @(@{ path = 'values.json'; content = $valuesJson })
  body = @'
# 按位打包整数（小端位序）

读取 `values.json`（数组，每项 `{value, bits}`），把每个整数按**高位在前**（二进制写法从左到右）写入连续比特流，
每 8 位组成一个字节，最后一个字节不足 8 位时右侧补 0。

把结果写成 `packed.hex`：**小写十六进制、每字节两位、无分隔**。

示例：`5`(3 位) → 101；`31`(5 位) → 11111；拼起来是 `10111111` → 第一个字节 `0xBF`；
例如 `values.json` 的 5(101) + 31(11111) 拼成 `10111111` = `0xBF`，再接 200(11001000) = `0xC8`，结果 `bfc8`。

```yaml acceptance
- id: out
  kind: artifact
  path: packed.hex
  min_bytes: 2
- id: hex
  kind: command
  cmd: powershell -NoProfile -Command $t=(Get-Content -Raw packed.hex).Trim(); if($t -notmatch '^[0-9a-f]+$'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'exact'; kind = 'command'
    cmd = ('powershell -NoProfile -Command $t=(Get-Content -Raw packed.hex).Trim(); if($t -ne ''' + $expectedHex + '''){exit 1}')
    expect_exit = 0
  })
}

# --- deep merge ---
$baseJson = '{"a":1,"b":{"x":1,"y":2},"c":[1,2],"d":"keep","e":null}'
$patchJson = '{"b":{"y":3,"z":4},"c":[9],"e":{"k":1},"f":"new"}'
$mergedJson = '{"a":1,"b":{"x":1,"y":3,"z":4},"c":[9],"d":"keep","e":{"k":1},"f":"new"}'
$tasks += @{
  id = 'deep-merge'; category = '数据'; title = '实现深合并（数组替换/null 删除）'; human_minutes = 15
  setup = @(
    @{ path = 'base.json'; content = $baseJson },
    @{ path = 'patch.json'; content = $patchJson }
  )
  body = @'
# 实现深合并（数组替换 / null 删除）

读 `base.json` 与 `patch.json`，按规则合并后写 `merged.json`：

- 两边都是对象 → 递归合并；
- patch 的值是 `null` → **删除** base 里的同名键；
- patch 是数组 → **整体替换**（不合并元素）；
- 其它标量 → 替换。

输出必须是合法 JSON；键顺序不重要。

```yaml acceptance
- id: out
  kind: artifact
  path: merged.json
  min_bytes: 2
- id: shape
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw merged.json); if($j.b.y -ne 3){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'exact'; kind = 'command'
    cmd = ('powershell -NoProfile -Command $b64=''' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($mergedJson)) + '''; $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))); $got=ConvertFrom-Json (Get-Content -Raw merged.json); if($got.b.x -ne 1){exit 1}; if($got.b.z -ne 4){exit 1}; if($got.c.Count -ne 1 -or $got.c[0] -ne 9){exit 1}; if($got.e.k -ne 1){exit 1}; if($got.f -ne "new"){exit 1}; if($null -ne $got.PSObject.Properties["d"] -and $got.d -ne "keep"){exit 1}')
    expect_exit = 0
  })
}

$suite = [ordered]@{
  id = 'hard-v5'
  name = '难度套件 v5'
  description = 'hard-v4 两题 + 表达式求值 + 位打包 + 深合并；目标是稳定 firstPass 40–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
$out = Join-Path $root 'engine\harness\benchmarks\hard-v5.json'
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'

