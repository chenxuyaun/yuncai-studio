# 离线检查评估套件：不调用模型，只验证 JSON/验收命令/setup 路径的静态问题。
param(
    [string]$Dir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'engine\harness\benchmarks')
)
$ErrorActionPreference = 'Stop'
$fail = 0
$warn = 0
function Bad([string]$m) { Write-Host "  [fail] $m" -ForegroundColor Red; $script:fail++ }
function Warn([string]$m) { Write-Host "  [warn] $m" -ForegroundColor Yellow; $script:warn++ }
function Ok([string]$m) { Write-Host "  [ok]   $m" -ForegroundColor Green }

if (-not (Test-Path $Dir)) { throw "benchmarks 目录不存在：$Dir" }
$files = Get-ChildItem $Dir -Filter *.json | Sort-Object Name
$suiteIds = @{}
$taskIds = @{}
foreach ($file in $files) {
    $name = $file.Name
    try { $j = Get-Content $file.FullName -Raw | ConvertFrom-Json } catch { Bad "$name 不是合法 JSON：$($_.Exception.Message)"; continue }
    if (-not $j.id) { Bad "$name 缺 id"; continue }
    if ($suiteIds.ContainsKey($j.id)) { Bad "$name suite id 重复：$($j.id)" } else { $suiteIds[$j.id] = $name }
    if (-not $j.tasks -or $j.tasks.Count -eq 0) { Bad "$name 没有 tasks"; continue }
    $suiteOk = $true
    foreach ($t in $j.tasks) {
        if (-not $t.id) { Bad "$name 有任务缺 id"; $suiteOk = $false; continue }
        $key = "$($j.id)/$($t.id)"
        if ($taskIds.ContainsKey($key)) { Bad "任务 id 重复：$key" } else { $taskIds[$key] = $true }
        if (-not $t.body) { Bad "$key 缺 body"; $suiteOk = $false; continue }
        if ($t.body -notmatch '```yaml\s+acceptance') { Warn "$key body 里没有 yaml acceptance 块（只用 hidden？）" }
        # 解析 body 里的 cmd:
        $cmds = @()
        foreach ($line in ($t.body -split "`n")) {
            if ($line -match '^\s*cmd:\s*(.+)$') { $cmds += $Matches[1].Trim() }
        }
        if ($t.hidden) { foreach ($h in $t.hidden) { if ($h.cmd) { $cmds += $h.cmd } } }
        if ($t.stages) {
            $stageIds = @{}
            foreach ($st in $t.stages) {
                if (-not $st.id) { Bad "$key stage 缺 id" }
                elseif ($stageIds.ContainsKey($st.id)) { Bad "$key stage id 重复：$($st.id)" } else { $stageIds[$st.id] = $true }
                foreach ($a in @($st.acceptance)) {
                    if (-not $a.id) { Bad "$key stage $($st.id) 的验收缺 id" }
                    if ($a.cmd) { $cmds += $a.cmd }
                }
            }
        }
        # ARC 导入套件（suite id 以 arc- 开头）：期望网格必须编码在验收命令里，且必须是二维数组。
        if ($j.id -like 'arc-*') {
            foreach ($c in $cmds) {
                $m = [regex]::Match($c, 'FromBase64String\(''([A-Za-z0-9+/=]+)''\)')
                if ($m.Success) {
                    try {
                        $decoded = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($m.Groups[1].Value))
                        $v = $decoded | ConvertFrom-Json
                        $is2d = $v.Count -gt 0 -and $v[0] -is [System.Array]
                        if (-not $is2d) { Bad "$key ARC 期望网格不是二维数组（会把形状错的答案判过）：$decoded" }
                    } catch { Warn "$key ARC base64 解码失败" }
                }
                if ($c -match 'FromBase64String' -and $c -notmatch '\$a\[\$r\]\[\$c\]') {
                    Warn "$key ARC 验收命令没有逐格比较"
                }
            }
        }        if ($cmds.Count -eq 0) { Warn "$key 没有任何 command 验收（只有 artifact？）" }
        foreach ($c in $cmds) {
            if ($c -match '[|&<>]') { Bad "$key 验收命令含有 cmd 元字符（| & > <）：$c" }
            if ($c -match 'Get-FileHash') { Warn "$key 用了 Get-FileHash：harness 的 powershell 是旧版，可能不存在" }
            if ($c -match '\bpython\b') { Warn "$key 依赖 python：确认 PATH 里有可用解释器" }
        }
        if ($t.setup) {
            foreach ($s in $t.setup) {
                if (-not $s.path) { Bad "$key setup 缺 path"; continue }
                if ($s.path -match '\.\.' -or $s.path -match '^[/\\]' -or $s.path -match '^[A-Za-z]:') { Bad "$key setup 路径越界：$($s.path)" }
            }
        }
        if ($t.human_minutes -and $t.human_minutes -le 0) { Warn "$key human_minutes 不是正数" }
    }
    if ($suiteOk) { Ok "$name（$($j.tasks.Count) 题）" }
}
Write-Host "`n结果：fail=$fail warn=$warn suites=$($files.Count)"
if ($fail -gt 0) { exit 1 }
exit 0





