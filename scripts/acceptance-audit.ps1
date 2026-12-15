# 审计 run 的验收定义（只读，不调用模型），标出结论不可信的单。
#
# 口径（2026-11-13 起）：账本只增不删，扫「该 label 的全部历史 run」会让早已修好的老问题
# 永远挂在报告上（重跑清不掉——见 docs/REMAINING.md A2）。所以默认只看 `-Since` 之后
# **记录**的 run（`state.created_at`，本地时间前缀比较）；要看全部历史用 `-AllHistory`。
# 被口径排除的 run 数量会分原因打出来，换了口径不能悄悄把样本缩小。
param(
    [string]$Label = '',
    # 本地时间前缀；默认 2026-11-12 = 2D 网格 / cmd 元字符 / Get-FileHash 三项验收定义修复之后
    [string]$Since = '2026-11-12T00:00:00',
    # 只审同一份二进制产出的 run；取值可用响应里的 currentEngine（16 位十六进制）
    [string]$Engine = '',
    # 回到旧口径：扫全部历史（复查老问题用，不用于日常快照）
    [switch]$AllHistory,
    [string]$BaseUrl = 'http://127.0.0.1:8791'
)
$ErrorActionPreference = 'Stop'
$q = @()
if ($Label) { $q += "label=$([uri]::EscapeDataString($Label))" }
if (-not $AllHistory) { $q += "since=$([uri]::EscapeDataString($Since))" }
if ($Engine) { $q += "engine=$([uri]::EscapeDataString($Engine))" }
$url = "$BaseUrl/api/acceptance-audit"
if ($q.Count -gt 0) { $url += '?' + ($q -join '&') }
$body = Invoke-RestMethod $url -TimeoutSec 60

$scope = if ($AllHistory) { '全部历史（旧口径）' } else { "since=$Since 之后" }
if ($Engine) { $scope += "，engine=$Engine" }
if ($Label) { $scope += "，label=$Label" }
"口径：$scope"
"扫描 $($body.scanned) 单；有问题的验收 $($body.rows.Count) 单；其中结论为 complete 的可疑单 $($body.suspectComplete) 单。"
$skipped = $body.skipped
if ($skipped) {
    "被口径排除：since 之前 $($skipped.beforeSince) 单，无 created_at $($skipped.noCreatedAt) 单，label 不符 $($skipped.label) 单，engine 不符 $($skipped.engine) 单。"
}
if ($body.scanned -eq 0) {
    "⚠ 一单都没扫到：确认 -BaseUrl 指向的账本里真有 run，或 -Since 是不是切得太晚（当前口径 $scope）。"
}
if (-not $AllHistory) { "（要看这些历史单本身：加 -AllHistory；它们仍留在统计分母里，见 docs/REMAINING.md A2）" }
if ($body.rows.Count -eq 0) { "没有发现可疑验收定义。"; exit 0 }
""
foreach ($r in $body.rows) {
    $flag = if ($r.outcome -eq 'complete') { '【可疑 complete】' } else { '' }
    # Invoke-RestMethod 会把 ISO 时间转成 [datetime]，统一回 ISO 形状，别交给机器区域设置
    $when = if ($r.createdAt -is [datetime]) {
        $r.createdAt.ToString('yyyy-MM-dd HH:mm:ss')
    } elseif ($r.createdAt) {
        [string]$r.createdAt
    } else {
        '(无 created_at)'
    }
    "$flag$($r.run) ($($r.outcome)，记录于 $when)"
    foreach ($p in $r.problems) { "    - $p" }
}
