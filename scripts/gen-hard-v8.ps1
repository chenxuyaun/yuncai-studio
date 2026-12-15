$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$v7 = Get-Content (Join-Path $root 'engine\harness\benchmarks\hard-v7.json') -Raw | ConvertFrom-Json
$tasks = @($v7.tasks)

# --- 词频 ---
$text = "the quick brown fox jumps over the lazy dog the fox"
$freqExpected = '[{"word":"fox","count":2},{"word":"the","count":2},{"word":"brown","count":1}]'
$freqB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($freqExpected))
$tasks += @{
  id = 'word-freq'; category = '数据'; title = '词频 Top-3（并列按字母序）'; human_minutes = 10
  setup = @(@{ path = 'text.txt'; content = $text })
  body = @'
# 词频 Top-3（并列按字母序）

读 `text.txt`，统计单词（只按**字母**切分，统一转小写），输出 `freq.json`：

- 取出现次数最多的 3 个词；
- 次数相同按单词**字母升序**；
- 每项是 `{"word": "...", "count": N}` 的数组。

```yaml acceptance
- id: out
  kind: artifact
  path: freq.json
  min_bytes: 2
- id: shape
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw freq.json); if($j.Count -ne 3){exit 1}; if($j[0].count -ne 2){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'exact'; kind = 'command'
    cmd = ('powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw freq.json); $b64=''' + $freqB64 + '''; $want=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))); for($i=0;$i -lt 3;$i++){ if($j[$i].word -ne $want[$i].word -or [int]$j[$i].count -ne [int]$want[$i].count){exit 1} }')
    expect_exit = 0
  })
}

# --- 迷你 schema 校验 ---
$data = '{"name":"x","age":3}'
$schema = '{"type":"object","required":["name","age"],"properties":{"name":{"type":"string"},"age":{"type":"integer"}}}'
$tasks += @{
  id = 'schema-lite'; category = '代码'; title = '迷你 JSON Schema 校验'; human_minutes = 20
  setup = @(
    @{ path = 'data.json'; content = $data },
    @{ path = 'schema.json'; content = $schema }
  )
  body = @'
# 迷你 JSON Schema 校验

创建 `schema.ps1`，导出 `Test-Schema($data, $schema)`，返回**错误字符串数组**（无错误返回空数组）。

支持：
- `type`: `object` / `array` / `string` / `integer` / `number` / `boolean` / `null`；
- `required`: 字符串数组（对象必填键）；
- `properties`: 对象，递归校验每个键（只校验出现的键）；
- 其它关键字忽略。

错误格式（精确）：
- 类型不符：`"<path>: expected <type>"`，根路径用 `$`，子路径如 `$.age`；
- 缺必填：`"<path>: required"`，例如 `$.name`。

用 `data.json` 与 `schema.json` 跑一次，结果应为空数组；把结果写 `errors.json`。

```yaml acceptance
- id: out
  kind: artifact
  path: errors.json
  min_bytes: 2
- id: empty
  kind: command
  cmd: powershell -NoProfile -Command $j=ConvertFrom-Json (Get-Content -Raw errors.json); if($j.Count -ne 0){exit 1}
  expect_exit: 0
- id: fn
  kind: command
  cmd: powershell -NoProfile -ExecutionPolicy Bypass -Command . .\schema.ps1; $e=Test-Schema (ConvertFrom-Json '{"age":"x"}') (ConvertFrom-Json '{"type":"object","properties":{"age":{"type":"integer"}}}'); if($e.Count -ne 1){exit 1}; if($e[0] -ne '$.age: expected integer'){exit 1}
  expect_exit: 0
```
'@
  hidden = @(@{
    id = 'required'; kind = 'command'
    cmd = 'powershell -NoProfile -ExecutionPolicy Bypass -Command . .\schema.ps1; $e=Test-Schema (ConvertFrom-Json ''{}'') (ConvertFrom-Json ''{"type":"object","required":["name"]}''); if($e.Count -ne 1){exit 1}; if($e[0] -ne ''$.name: required''){exit 1}'
    expect_exit = 0
  })
}

$suite = [ordered]@{
  id = 'hard-v8'
  name = '难度套件 v8（expr/cron + 词频/schema）'
  description = 'hard-v7 三题 + 两道中等题；目标把单套 firstPass 从 33% 拉到 50–70%。'
  max_rounds = 3
  human_note = 'human_minutes 为作者自测。'
  tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 12
$out = Join-Path $root 'engine\harness\benchmarks\hard-v8.json'
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "written bytes=$((Get-Item $out).Length)"
$null = Get-Content $out -Raw | ConvertFrom-Json
Write-Output 'json=ok'

