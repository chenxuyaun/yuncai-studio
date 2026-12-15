# 从真实账本生成校准快照（Markdown），不调用模型。
#
# 审计口径（2026-11-13 起）：默认只审 -Since 之后**记录**的 run。
# 背景：账本只增不删，而审计原来扫该 label 的全部历史 run —— 早已修好的老问题会永远挂在
# 快照上（重跑清不掉，见 docs/REMAINING.md A2）。被排除的历史可疑 run 单独列在文末，
# 既不再拖累「数据存疑」判定，也不假装它们不存在。
param(
    [string]$Out = 'docs\CALIBRATION.md',
    [string]$BaseUrl = 'http://127.0.0.1:8791',
    # 本地时间前缀；默认 2026-11-12 = 2D 网格 / cmd 元字符 / Get-FileHash 三项验收定义修复之后
    [string]$Since = '2026-11-12T00:00:00',
    # 回到旧口径（扫全部历史），只用于复查老问题
    [switch]$AllHistory
)
$ErrorActionPreference = 'Stop'
$b = Invoke-RestMethod "$BaseUrl/api/benchmarks" -TimeoutSec 20
if (-not $b.suites -or @($b.suites).Count -eq 0) {
    # 空快照看起来「没问题」，其实什么都没测到 —— 响亮失败，别让人拿它当结论
    throw "没读到任何评估套件（benchmarks_dir=$($b.benchmarks_dir)）。确认 -BaseUrl 指向的 harness 能找到 engine/harness/benchmarks。"
}

# 单个套件的审计；$Since 为空 = 全部历史
function Get-Audit([string]$suite, [string]$since) {
    $url = "$BaseUrl/api/acceptance-audit?label=$([uri]::EscapeDataString("bench:$suite"))"
    if ($since) { $url += "&since=$([uri]::EscapeDataString($since))" }
    return Invoke-RestMethod $url -TimeoutSec 60
}

$rows = @()
$historyRows = @()
foreach ($s in $b.suites) {
    $st = $s.stats
    $finished = if ($st) { [int]$st.finished } else { 0 }
    $complete = if ($st) { [int]$st.complete } else { 0 }
    $first = if ($st) { [int]$st.firstPass } else { 0 }
    $median = if ($st) { [double]$st.medianSeconds } else { 0 }
    $tokens = if ($st) { [long]$st.tokensTotal } else { 0 }
    if ($finished -lt 3) {
        $verdict = '样本不足'
        $firstRate = 0
    } else {
        $rate = $first / $finished
        $firstRate = [math]::Round($rate * 100)
        if ($rate -ge 0.9) { $verdict = '太简单' }
        elseif ($rate -lt 0.4) { $verdict = '偏难' }
        else { $verdict = '可接受' }
    }

    # 当前口径：只有它决定「数据存疑」
    $current = Get-Audit $s.id $(if ($AllHistory) { '' } else { $Since })
    $suspect = [int]$current.suspectComplete
    if ($suspect -gt 0) { $verdict = "$verdict·数据存疑" }

    # 历史口径：只用来列出被排除的单（-AllHistory 时不重复查）
    $excluded = @()
    if (-not $AllHistory) {
        $all = Get-Audit $s.id ''
        $currentRuns = @($current.rows | ForEach-Object { $_.run })
        $excluded = @($all.rows | Where-Object { $currentRuns -notcontains $_.run })
        foreach ($r in $excluded) {
            # Invoke-RestMethod 会把 ISO 时间转成 [datetime]，这里统一回 ISO 形状，别交给机器区域设置
            $created = if ($r.createdAt -is [datetime]) {
                $r.createdAt.ToString('yyyy-MM-dd HH:mm:ss')
            } elseif ($r.createdAt) {
                [string]$r.createdAt
            } else {
                '(无 created_at)'
            }
            $historyRows += [pscustomobject]@{
                Suite = $s.id
                Created = $created
                Run = $r.run
                Outcome = $r.outcome
                # 单元格里的 `|` 会切断 Markdown 表格（cmd 元字符那条正好带一个）
                Problems = ($r.problems -join '；').Replace('|', '\|')
            }
        }
    }

    $rows += [pscustomobject]@{
        Suite = $s.id
        Tasks = $s.tasks
        Finished = $finished
        Complete = $complete
        FirstPass = $first
        PassRate = if ($finished) { [math]::Round($complete / $finished * 100) } else { 0 }
        FirstRate = $firstRate
        Median = [math]::Round($median, 1)
        Tokens = $tokens
        Verdict = $verdict
        HistorySuspect = @($excluded).Count
    }
}

$hard = @($rows | Where-Object { $_.Suite -like 'hard-*' -and $_.Finished -ge 3 })
$hardFinished = ($hard | Measure-Object -Property Finished -Sum).Sum
$hardFirst = ($hard | Measure-Object -Property FirstPass -Sum).Sum
$lines = @(
    '# 校准快照（自动生成）',
    '',
    "生成时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')；来源：$BaseUrl/api/benchmarks；统计口径见 docs/EVAL-METHOD.md，审计口径见本文「读法」与 docs/REMAINING.md A2。",
    ''
)
if ($AllHistory) {
    $lines += '审计口径：**全部历史（旧口径）**——会把早已修好的老问题也算进来，只用于复查，不用于判断当前质量。'
} else {
    $lines += "审计口径：只审 **$Since 之后记录**的 run（按 ``state.created_at`` 切；账本只增不删）。被排除的历史可疑 run 列在文末「历史存疑」，不再拖累「数据存疑」判定，但仍留在统计分母里。"
}
$lines += @(
    '',
    '| 套件 | 题数 | 已结束 | 完成 | 首轮通过 | 通过率 | 首轮通过率 | 中位耗时 | token | 判定 | 历史存疑 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
)
foreach ($r in $rows) {
    $hist = if ($AllHistory) { '-' } elseif ($r.HistorySuspect -gt 0) { "$($r.HistorySuspect) 单（见文末）" } else { '-' }
    $lines += "| $($r.Suite) | $($r.Tasks) | $($r.Finished) | $($r.Complete) | $($r.FirstPass) | $($r.PassRate)% | $($r.FirstRate)% | $($r.Median)s | $($r.Tokens) | $($r.Verdict) | $hist |"
}
$lines += ''
if ($hardFinished -gt 0) {
    $rate = [math]::Round($hardFirst / $hardFinished * 100)
    $lines += "**hard-* 合计**：已结束 $hardFinished，首轮通过 $hardFirst（$rate%）。"
} else {
    $lines += '**hard-* 合计**：暂无足够样本。'
}

if (-not $AllHistory) {
    $lines += @('', '## 历史存疑（已排除出「数据存疑」判定）', '')
    if ($historyRows.Count -eq 0) {
        $lines += '无：该口径下没有因为「太老」而被排除的可疑单。'
    } else {
        $lines += @(
            "这些 run 记录于 $Since 之前，验收定义里的漏洞（cmd 元字符 / Get-FileHash / 展平网格）后来已修；保留在表里只为了对账，别当成当前引擎的问题：",
            '',
            '| 套件 | 记录时间 | run | 结论 | 问题 |',
            '| --- | --- | --- | --- | --- |'
        )
        foreach ($h in $historyRows) {
            $lines += "| $($h.Suite) | $($h.Created) | $($h.Run) | $($h.Outcome) | $($h.Problems) |"
        }
    }
}

$lines += @(
    '',
    '## 读法',
    '',
    '- 「太简单」= 首轮通过率 ≥90%，测不出修复/鲁棒性；',
    '- 「可接受」= 首轮通过率 40–89%；',
    '- 「偏难」= <40%，需看失败证据，可能是题有问题；',
    '- 样本 <3 不下结论；',
    '- 「数据存疑」= **当前口径**（上面那行 since）的审计在该套件里找到可疑 complete（形状漏洞/cmd 元字符等），该套件的通过率不能当有效成绩，要先修验收定义再重跑；',
    '- 「历史存疑」列 = 该套件在 since 之前记录的可疑 run 数量，明细在上一节；它们不再影响「数据存疑」判定；',
    '- 通过率/首轮/耗时/token 仍是**全账本累计**口径：历史 run 依然在分母里（账本只增不删）。想要干净分母只能另起 label 重跑（如 `bench-clean:*`）与历史分开统计 —— 那要花配额，所以这里选的是「审计按时间切 + 历史单显式列出」；',
    '- 历史上有 QUOTA/验收 bug 的 run（见 report 的「基础设施错误」段）仍留在分母里，hard-v3/hard-v1 早期数字仅供参考；',
    '- 口径可调：`-Since <本地时间前缀>` 换切点；`-AllHistory` 回到旧的「扫全部历史」口径（只用于复查老问题）。'
)
$dir = Split-Path -Parent $Out
if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
[System.IO.File]::WriteAllLines($Out, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "已写入 $Out（$($rows.Count) 套件，历史存疑 $($historyRows.Count) 单）"
