# F8：独立 staging target 构建引擎，再安全地放进 bundle 期望的 resources 路径。
#
# 背景：`npx tauri build` 的 beforeBuildCommand 原来直接
#   cargo build --release -p harness-rs  →  target\release\harness-rs.exe
# 若用户常驻的 8795 服务正在执行该 exe，Windows 不允许覆写运行中的映象
# （os error 5），打包必然失败；此前只能人工改名让位，容易误操作运行环境。
#
# 本脚本把引擎 release 构建放进独立 staging 目录（绝不碰 target\release），
# 再把产物复制到 target\release\harness-rs.exe：
#   - 目标未占用 → 正常复制；
#   - 目标被运行中的 8795 占用 → 复制到 harness-rs.exe.pending 并明确报错，
#     绝不改名、绝不杀进程；等 8795 停止后重跑脚本（或手动让位）即可。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/build-release-staging.ps1
#   powershell ... -SkipCopy          # 只做 staging 构建，不复制
#   powershell ... -SkipStagingBuild  # 跳过 cargo 构建，只复制已有产物
#
# 之后正常打包：cd apps/studio; npx tauri build
# （tauri.conf.json 的 resources 仍指向 ../../../target/release/harness-rs.exe，
#  beforeBuildCommand 已改为只跑 npm run build，引擎 exe 由本脚本负责产出。）

param(
    [switch]$SkipCopy,
    [switch]$SkipStagingBuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$StagingTarget = Join-Path $Root ".build-target\release-staging"
$StagedExe = Join-Path $StagingTarget "release\harness-rs.exe"
$DestExe = Join-Path $Root "target\release\harness-rs.exe"

if (-not $SkipStagingBuild) {
    Write-Host "== staging build (CARGO_TARGET_DIR=$StagingTarget) =="
    $env:CARGO_TARGET_DIR = $StagingTarget
    cargo build --release -p harness-rs
    if ($LASTEXITCODE -ne 0) { throw "staging 引擎构建失败" }
    if (-not (Test-Path $StagedExe)) { throw "staging 产物缺失：$StagedExe" }
    Write-Host "staged: $StagedExe ($((Get-Item $StagedExe).Length) bytes)"
}

if ($SkipCopy) {
    Write-Host "SkipCopy：跳过复制，staging 产物留在 $StagingTarget"
    exit 0
}

if (-not (Test-Path $StagedExe)) {
    throw "staging 产物不存在（先用无 -SkipStagingBuild 跑一次）：$StagedExe"
}

# 目标目录要存在（Tauri bundle 的 resources 解析路径）。
$destDir = Split-Path -Parent $DestExe
New-Item -ItemType Directory -Force -Path $destDir | Out-Null

# 清掉上次复制失败留下的 .pending（原写法引用了未定义的 $PendingExe，
# 在 $ErrorActionPreference=Stop 下空参绑定直接中止脚本，导致复制步骤从未执行）。
Remove-Item (Join-Path $StagingTarget "harness-rs.exe.pending") -Force -ErrorAction SilentlyContinue
try {
    Copy-Item $StagedExe $DestExe -Force
    Write-Host "OK: 已把 staged 引擎复制到 $DestExe ($((Get-Item $DestExe).Length) bytes)"
} catch {
    # 目标复制失败：可能是 8795 正在执行旧 exe（Windows 不许覆写运行中的映象），
    # 也可能是当前 shell 无权写 target\release（沙箱/ACL）。两种情况都不覆盖、
    # 不改名、不杀进程 —— 把产物放到 staging 目录旁的 .pending（必然可写），
    # 并给出明确下一步。
    $StagedPending = Join-Path $StagingTarget "harness-rs.exe.pending"
    Remove-Item $StagedPending -Force -ErrorAction SilentlyContinue
    Copy-Item $StagedExe $StagedPending -Force
    Write-Host ""
    Write-Host "复制到 $DestExe 失败：$($_.Exception.Message)"
    Write-Host "staged 引擎已放到：$StagedPending"
    Write-Host "可能的两种原因与下一步（都不要杀用户服务）："
    Write-Host "  1) 8795 常驻服务正执行旧 exe：停掉该服务（或确认后人工把旧 exe 改名让位，Windows 允许）后重跑本脚本；"
    Write-Host "  2) 当前 shell 无权写 target\release（沙箱/权限边界）：在完全权限的终端重跑本脚本。"
    Write-Host ""
    throw "复制失败：staged 产物在 $StagedPending"
}
