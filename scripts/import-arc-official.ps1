# 从 ARC-AGI-2 官方仓库抓题，生成一个本地评估套件（不调用模型）。
# 只取网格较小的题（避免题面过长），默认 3 道评价题。
# 网络不稳：树页面失败时用本地 id 兜底，单文件用 raw + jsdelivr 双通道重试。
param(
    [ValidateSet('evaluation', 'training')]
    [string]$Split = 'evaluation',
    [int]$Count = 3,
    [int]$MaxCells = 200,
    [string]$SuiteId = 'arc-eval-v2',
    [string]$Repo = 'arcprize/ARC-AGI-2'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bench = Join-Path $root 'engine\harness\benchmarks'

$treeUrl = "https://github.com/$Repo/tree/main/data/$Split"
$ids = @()
$page = $null
for ($p = 1; $p -le 3 -and -not $page; $p++) {
    try { $page = Invoke-WebRequest $treeUrl -UseBasicParsing -TimeoutSec 25 }
    catch { if ($p -lt 3) { Start-Sleep -Seconds 2 } }
}
if ($page) {
    $ids = [regex]::Matches($page.Content, '"name":"([0-9a-f]{8})\.json"') |
        ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique
}
if ($ids.Count -eq 0) {
    $ids = @('0934a4d8','135a2760','136b0064','13e47133','142ca369','16de56c4','20270e3b','28a6681f','d35bdbdc')
    Write-Output "树页面不可用，使用本地 id 兜底（$($ids.Count) 题）"
}
Write-Output "候选 $($ids.Count) 题，筛选网格 ≤ $MaxCells 格……"

$chosen = @()
foreach ($id in $ids) {
    if ($chosen.Count -ge $Count) { break }
    $url = "https://raw.githubusercontent.com/$Repo/main/data/$Split/$id.json"
    $cdn = "https://cdn.jsdelivr.net/gh/$Repo@main/data/$Split/$id.json"
    $doc = $null
    for ($attempt = 1; $attempt -le 3 -and -not $doc; $attempt++) {
        try { $doc = Invoke-RestMethod $url -TimeoutSec 20 }
        catch {
            try { $doc = Invoke-RestMethod $cdn -TimeoutSec 20 } catch { $doc = $null }
        }
        if (-not $doc -and $attempt -lt 3) { Start-Sleep -Seconds (2 * $attempt) }
    }
    if (-not $doc -or -not $doc.train -or $doc.train.Count -lt 1) { continue }
    if (-not $doc.test -or $doc.test.Count -lt 1) { continue }
    if (-not (@($doc.test)[0].output)) { continue }
    $cells = 0
    foreach ($pair in @($doc.train) + @($doc.test)) {
        if (-not $pair.input) { $cells = [int]::MaxValue; break }
        $c = ($pair.input | ForEach-Object { $_.Count } | Measure-Object -Sum).Sum
        $cells = [Math]::Max($cells, $c)
        if ($pair.output) {
            $c = ($pair.output | ForEach-Object { $_.Count } | Measure-Object -Sum).Sum
            $cells = [Math]::Max($cells, $c)
        }
    }
    if ($cells -le 0 -or $cells -gt $MaxCells) { continue }
    $chosen += [pscustomobject]@{ Id = $id; Doc = $doc }
}

if ($chosen.Count -lt $Count) { throw "只找到 $($chosen.Count) 道符合条件的题（需要 $Count）" }

$tasks = @()
$index = 0
foreach ($item in $chosen) {
    $index++
    $doc = $item.Doc
    $test = @($doc.test)[0]
    # 期望是**二维**网格（不能展平，否则形状错的答案会蒙混过关）。
    $expectedJson = $test.output | ConvertTo-Json -Compress -Depth 10
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($expectedJson))
    $lines = @(
        "# ARC-AGI-2 评价题 $($item.Id)（#${index}）",
        '',
        '先从示例里归纳规则，再对测试输入给出输出。',
        ''
    )
    $ex = 0
    foreach ($pair in @($doc.train)) {
        $ex++
        $lines += "示例 $ex 输入：``$($pair.input | ConvertTo-Json -Compress -Depth 10)``"
        $lines += ''
        $lines += "示例 $ex 输出：``$($pair.output | ConvertTo-Json -Compress -Depth 10)``"
        $lines += ''
    }
    $lines += "测试输入：``$($test.input | ConvertTo-Json -Compress -Depth 10)``"
    $lines += ''
    $lines += '把输出网格写进 `answer.json`（JSON 数组的数组，只写结果）。'
    $lines += ''
    # 逐格比较：先验形状（行数/每行列数），再比数值。
    $cmd = 'powershell -NoProfile -Command $a=ConvertFrom-Json (Get-Content -Raw answer.json); $e=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(''' + $b64 + '''))); if($a.Count -ne $e.Count){exit 1}; for($r=0;$r -lt $e.Count;$r++){ if($a[$r].Count -ne $e[$r].Count){exit 1}; for($c=0;$c -lt $e[$r].Count;$c++){ if([int]$a[$r][$c] -ne [int]$e[$r][$c]){exit 1} } }'
    $body = ($lines -join "`n") + "`n`n" + @"
``````yaml acceptance
- id: answer
  kind: artifact
  path: answer.json
  min_bytes: 5
- id: grid
  kind: command
  cmd: $cmd
  expect_exit: 0
``````
"@
    $tasks += [ordered]@{
        id = "o$index-$($item.Id)"
        category = '推理'
        title = "ARC-AGI-2 评价 $($item.Id)"
        body = $body
    }
}

$suite = [ordered]@{
    id = $SuiteId
    name = "ARC-AGI-2 官方评价样本（$($chosen.Count) 题）"
    description = "从 $Repo data/$Split 抓取的 $($chosen.Count) 道题（网格 ≤ $MaxCells 格）；外部数据，非完整 360 题协议。"
    source = $treeUrl
    max_rounds = 3
    human_note = '官方未给单题人类用时；不编造人类基线。'
    tasks = $tasks
}
$json = $suite | ConvertTo-Json -Depth 16
$path = Join-Path $bench "$SuiteId.json"
[System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "已写入 $path（$($tasks.Count) 题）"
