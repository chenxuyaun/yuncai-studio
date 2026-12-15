# 2026-11-13 F1–F10 治理轮：分块暂存脚本（不提交，只 git add）。
#
# 背景：工作区同时存在两个来源的改动 —— 本轮 AgentTeams 修复（F1–F10）与
# 另一并行会话（job_store / studio-job-tracker / api-bridge 等）。两者在
# lib.rs / App.tsx / crates provider.rs 三个文件里是【同文件混合】的，
# 无法按文件拆分；其余文件可按归属整文件暂存。
#
# 用法：
#   pwsh -File scripts/stage-fix-round-2026-11-13.ps1 -DryRun          # 只列清单
#   pwsh -File scripts/stage-fix-round-2026-11-13.ps1                  # 暂存本轮纯文件
#   pwsh -File scripts/stage-fix-round-2026-11-13.ps1 -IncludeMixed    # 连同三个混合文件一起暂存（需与外部会话协调）
#
# 建议的 commit message（提交时自拟提交人，按仓库惯例写清口径）：
#   fix(engine,studio): F1-F10 边界治理 —— serve 默认令牌+CORS 白名单、请求头上限、
#   事件日志有界分页+SSE 尾窗、账本增量索引+评分历史倒读、非回环强制 HTTPS、
#   Tauri 授权句柄+asset scope 收窄、staging 打包、文档口径对齐、server.rs 有界抽取+前端 lazy
#   （验收：docs/ACCEPTANCE-2026-11-13-fixes.md；契约：docs/FIX-CONTRACT-2026-11-13.md）

param(
    [switch]$DryRun,
    [switch]$IncludeMixed
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

# 本轮修复独有的文件（外部会话未触碰，可整文件暂存）。
$RoundFiles = @(
    # engine：F1/F7/F5b/F6/F10b + F2
    "engine/harness/src/server.rs",
    "engine/harness/src/server_events.rs",
    "engine/harness/src/server_ledger.rs",
    "engine/harness/src/main.rs",
    "engine/harness/src/lib.rs",
    "engine/harness/src/dsh.rs",
    # studio-rust：F3 侧 + F4/F8
    "apps/studio/src-tauri/src/models.rs",
    "apps/studio/src-tauri/tauri.conf.json",
    # 前端：F5f + F1 的 verify.mjs 一行（App.tsx 属混合文件，见下）
    "apps/studio/src/components/run-logs/logs-events.model.ts",
    "apps/studio/src/components/run-logs/use-run-logs.hook.ts",
    "apps/studio/scripts/verify.mjs",
    # 文档：F9 + 验收记录 + 契约 + 本轮新增脚本
    "docs/REMAINING.md",
    "docs/INDEX.md",
    "docs/REGRESSION.md",
    "docs/INSTALLER.md",
    "docs/TOOLS-MULTIAGENT.md",
    "docs/ACCEPTANCE-2026-11-13-fixes.md",
    "docs/FIX-CONTRACT-2026-11-13.md",
    "scripts/build-release-staging.ps1",
    "scripts/stage-fix-round-2026-11-13.ps1"
)

$MixedFiles = @(
    "apps/studio/src-tauri/src/lib.rs",      # 外部 job_store/JobView + 本轮 F4 授权句柄
    "apps/studio/src/App.tsx",               # 外部 StudioJobTracker/pendingVideoRefs + 本轮 React.lazy
    "crates/yz-kernel/src/provider.rs",      # 外部 supports_cancel_running + 本轮 F3 守卫接线
    "apps/studio/scripts/regression.mjs"     # 本轮日志断言；外部若也改过需人工核对 hunks
)

Write-Host "== 本轮修复：纯文件（$($RoundFiles.Count) 个）=="
foreach ($f in $RoundFiles) {
    if ($DryRun) { Write-Host "  [dry] git add -- $f" }
    else {
        git add -- $f
        if ($LASTEXITCODE -ne 0) { throw "git add 失败：$f" }
        Write-Host "  [staged] $f"
    }
}

Write-Host ""
Write-Host "== 混合文件（本轮 + 外部会话同文件，git add -p 人工分块或 -IncludeMixed 整体暂存）=="
foreach ($f in $MixedFiles) {
    if ($IncludeMixed) {
        if ($DryRun) { Write-Host "  [dry] git add -- $f" }
        else {
            git add -- $f
            Write-Host "  [staged-mixed] $f"
        }
    } else {
        Write-Host "  [skip-mixed] $f"
    }
}

Write-Host ""
if ($DryRun) {
    Write-Host "DryRun 完成：未改动 git index。去掉 -DryRun 执行暂存；提交仍需你手动执行。"
} else {
    Write-Host "暂存完成。核对：git diff --cached --stat"
    Write-Host "提醒：不要把外部会话的文件（job_store.rs / studio-job-tracker* / api-bridge.ts /"
    Write-Host "asset-ref.ts / video-draft.ts / lapian/store.ts / regression-hooks|mock-api.mjs /"
    Write-Host "history.rs / docs/verify/ACCEPTANCE-2026-11-13.md 等）混进本次提交，除非已协调归属。"
    Write-Host "本轮未执行任何 commit；提交动作留给维护者。"
}
