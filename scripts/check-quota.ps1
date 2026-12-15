# 探测模型配额是否恢复：跑一个极小任务（写 hello.txt），不烧额度也不需要人工。
# 退出码 0 = 配额可用；2 = QUOTA 未恢复；1 = 其它失败。
param(
    [string]$Exe = (Join-Path (Split-Path -Parent $PSScriptRoot) 'target\release\harness-rs.exe')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $Exe)) { throw "找不到引擎：$Exe" }
# 每次用唯一目录：run_key 由完整路径算 DSH session id，复用同一路径会撞
# `session "run-xxx" already exists`（main.rs 里记过的坑）。
$base = Join-Path $env:TEMP ("harness-quota-probe-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
Remove-Item $base -Recurse -Force -ErrorAction SilentlyContinue
$ws = Join-Path $base 'ws'
New-Item -ItemType Directory -Force $ws | Out-Null
$task = Join-Path $base 'task.md'
[System.IO.File]::WriteAllText($task, @'
# probe

在当前工作区创建 `hello.txt`，内容 `hello`。

```yaml acceptance
- id: f
  kind: artifact
  path: hello.txt
  min_bytes: 1
```
'@, (New-Object System.Text.UTF8Encoding($false)))
$run = Join-Path $base 'run'
& $Exe init --task $task --workspace $ws --run $run --max-rounds 1 2>&1 | Out-Null
if (-not (Test-Path (Join-Path $run 'state.json'))) { throw "init 失败" }
$p = Start-Process -FilePath $Exe -ArgumentList @('run', '--run', $run, '--max-tokens', '1500') -WindowStyle Hidden -PassThru -Wait
$state = Get-Content (Join-Path $run 'state.json') -Raw | ConvertFrom-Json
$ex = Join-Path $run 'rounds\round_1\executor.jsonl'
$quota = $false
if (Test-Path $ex) { $quota = (Get-Content $ex -Raw).Contains('QUOTA') }
if ($quota -or $state.outcome -eq 'budget-limited') {
    Write-Output "配额未恢复：QUOTA / Insufficient Balance（outcome=$($state.outcome)）"
    exit 2
}
if ($state.outcome -eq 'complete') {
    Write-Output "配额可用：探针单 complete（1 轮）"
    Remove-Item $base -Recurse -Force -ErrorAction SilentlyContinue
    exit 0
}
Write-Output "未知状态：outcome=$($state.outcome)"
Remove-Item $base -Recurse -Force -ErrorAction SilentlyContinue
exit 1
