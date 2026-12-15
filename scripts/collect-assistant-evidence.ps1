# 收集助理 M1 的真机证据（只读，除了写一份 Markdown 报告）
#
# 用途：你按 docs/verify/CHECKLIST-assistant-m1.md 自己点完一遍后，跑这个脚本，
# 它会把你机器上真实留下的痕迹（安装版时间、会话快照、审计账本、任务账本、导出文件）
# 汇总成一份报告，我据此把 ACCEPTANCE 的「真实上游」列填实——不需要我抢你的前台。
#
# 用法：
#   pwsh -File scripts\collect-assistant-evidence.ps1 -ExportPath "C:\Users\你\Desktop\云章短片.mp4"
# 参数都可省：不给 -ExportPath 就只收集账本类证据。

param(
  [string]$ExportPath = "",
  [string]$OutDir = "",
  [int]$AuditTail = 12
)

$ErrorActionPreference = "Stop"
$dataRoot = Join-Path $env:LOCALAPPDATA "云章"
$assistant = Join-Path $dataRoot "assistant"
$installDir = Join-Path $env:LOCALAPPDATA "云章工作室"
$stamp = Get-Date -Format "yyyy-MM-dd-HHmm"
# 默认写到数据目录（不进仓库：里面有你本机路径），需要时可以把路径发给我。
if (-not $OutDir) { $OutDir = Join-Path $assistant "evidence" }
$report = Join-Path $OutDir ("ASSISTANT-EVIDENCE-" + $stamp + ".md")

$lines = New-Object System.Collections.Generic.List[string]
function Add-Line([string]$text) { $lines.Add($text) | Out-Null }

Add-Line "# 助理 M1 真机证据（$stamp）"
Add-Line ""
Add-Line "> 本文件由 ``scripts/collect-assistant-evidence.ps1`` 只读收集生成；不修改任何账本。"
Add-Line ""

# 1. 安装版
Add-Line "## 1. 安装版"
$exe = Join-Path $installDir "yuncai-studio.exe"
if (Test-Path $exe) {
  $info = Get-Item $exe
  Add-Line ("- 路径：``" + $info.FullName + "``")
  Add-Line ("- 大小：" + $info.Length + " B")
  Add-Line ("- 写入时间：" + $info.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss"))
} else {
  Add-Line "- **没找到安装版**（期望 ``$exe``）"
}
Add-Line ""

# 2. 会话快照
Add-Line "## 2. 会话快照（assistant\session.json）"
$session = Join-Path $assistant "session.json"
if (Test-Path $session) {
  $raw = Get-Content $session -Raw -Encoding UTF8
  Add-Line ("- 大小：" + (Get-Item $session).Length + " B，写入 " + (Get-Item $session).LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss"))
  try {
    $snap = $raw | ConvertFrom-Json
    Add-Line ("- version：" + $snap.version)
    Add-Line ("- phase：" + $snap.phase)
    Add-Line ("- planId：" + $snap.plan.planId + " / taskId：" + $snap.plan.taskId + " / plan.version：" + $snap.plan.version)
    Add-Line ("- 步骤数：" + @($snap.plan.items).Count + "；产物条数：" + @($snap.artifacts).Count)
    foreach ($a in @($snap.artifacts)) {
      Add-Line ("  - " + $a.stepId + " → " + (($a.paths) -join "、"))
    }
    if ($snap.submittedJobs) {
      foreach ($p in $snap.submittedJobs.PSObject.Properties) {
        Add-Line ("- 提交记录 " + $p.Name + "：" + @($p.Value).Count + " 个 jobId")
      }
    }
  } catch {
    Add-Line "- **快照解析失败**（可能是旧版本格式或被截断）：$($_.Exception.Message)"
  }
} else {
  Add-Line "- 没有 session.json（说明还没在真机跑过任务）"
}
Add-Line ""

# 3. 审计账本
Add-Line "## 3. 审计账本（assistant\audit.jsonl）"
$audit = Join-Path $assistant "audit.jsonl"
if (Test-Path $audit) {
  $all = Get-Content $audit -Encoding UTF8
  Add-Line ("- 共 " + $all.Count + " 行，" + (Get-Item $audit).Length + " B")
  $secretHits = @($all | Select-String -Pattern "\bsk-[A-Za-z0-9_-]{20,}|api[_-]?key\s*[:=]\s*\S{8,}|Bearer\s+\S{20,}" -CaseSensitive:$false)
  Add-Line ("- 疑似密钥命中：" + $secretHits.Count + "（阈值已调高：``task-xxxx`` 这类 ID 里的 sk- 不算；有命中就必须停下来人工核对）")
  Add-Line ""
  Add-Line "最后 $AuditTail 行："
  Add-Line '```'
  foreach ($line in ($all | Select-Object -Last $AuditTail)) { Add-Line $line }
  Add-Line '```'
} else {
  Add-Line "- 没有 audit.jsonl"
}
Add-Line ""

# 4. 任务账本
Add-Line "## 4. 任务账本（jobs-ledger.json）"
$ledger = Join-Path $dataRoot "jobs-ledger.json"
if (Test-Path $ledger) {
  try {
    $jobs = Get-Content $ledger -Raw -Encoding UTF8 | ConvertFrom-Json
    $list = @($jobs)
    Add-Line ("- 条目数：" + $list.Count)
    $group = $list | Group-Object { $_.status } | Sort-Object Name
    foreach ($g in $group) { Add-Line ("  - " + $g.Name + "：" + $g.Count + " 条") }
    $recent = $list | Sort-Object { $_.updatedAt } -Descending | Select-Object -First 6
    Add-Line "- 最近 6 条："
    foreach ($j in $recent) {
      Add-Line ("  - " + $j.id + " | " + $j.status + " | " + $j.resultPath)
    }
  } catch {
    Add-Line "- **账本解析失败**：$($_.Exception.Message)"
  }
} else {
  Add-Line "- 没有 jobs-ledger.json"
}
Add-Line ""

# 5. 导出文件
Add-Line "## 5. 导出文件"
if ($ExportPath) {
  if (Test-Path -LiteralPath $ExportPath) {
    $f = Get-Item -LiteralPath $ExportPath
    Add-Line ("- 存在：``" + $f.FullName + "``")
    Add-Line ("- 大小：" + $f.Length + " B；写入 " + $f.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss"))
    if ($f.Length -lt 1024) { Add-Line "- ⚠ 小于 1 KB：可能是失败的半成品，要人工播放确认" }
  } else {
    Add-Line ("- **找不到**：``" + $ExportPath + "``")
  }
} else {
  Add-Line "- 没提供 -ExportPath（没检查成片）"
}
Add-Line ""

Add-Line "## 6. 还要人工回答的"
Add-Line "- 面板里是否显示过「完成：产物已核验存在。」或「完成（但产物核验没跑成：…）」？"
Add-Line "- 说「导出到桌面」时，计划第 3 步路径是否是真实桌面路径（而不是提示「桌面目录不可用」）？"
Add-Line "- 麦克风按钮录音结束后，Windows 的麦克风指示器是否熄灭（本轮修的就是这个）？"

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $report) | Out-Null
$lines -join [Environment]::NewLine | Set-Content -Path $report -Encoding UTF8
Write-Output ("报告已写入：" + $report)

# 终端上再给三行摘要，省得你打开文件才知道大概情况
$exeInfo = if (Test-Path $exe) { (Get-Item $exe).LastWriteTime.ToString("MM-dd HH:mm") } else { "未安装" }
$phase = if (Test-Path $session) {
  try { ($raw = Get-Content $session -Raw -Encoding UTF8 | ConvertFrom-Json).phase } catch { "解析失败" }
} else { "无快照" }
$secretCount = if (Test-Path $audit) { @(Get-Content $audit -Encoding UTF8 | Select-String -Pattern "\bsk-[A-Za-z0-9_-]{20,}|api[_-]?key\s*[:=]\s*\S{8,}|Bearer\s+\S{20,}" -CaseSensitive:$false).Count } else { 0 }
$exportState = if (-not $ExportPath) { "未检查" } elseif (Test-Path -LiteralPath $ExportPath) { ("存在 " + (Get-Item -LiteralPath $ExportPath).Length + " B") } else { "找不到" }
Write-Output ("  安装版写入时间：" + $exeInfo)
Write-Output ("  快照 phase：" + $phase + "；审计疑似密钥：" + $secretCount + "；导出文件：" + $exportState)
