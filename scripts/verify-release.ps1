# Verify YunZhang release artifacts: tests + builds + installer folder contents.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/verify-release.ps1
# Exits nonzero on any failed step.

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "== cargo test --workspace =="
cargo test --workspace
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "== build main app (release) =="
cargo build --release -p yuncai-desktop
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "== build installer (release) =="
cargo build --release -p yuncai-installer
if ($LASTEXITCODE -ne 0) { exit 1 }

$InstallDir = Join-Path $Root "dist/yunzhang-install"
$DesktopExe = Join-Path $InstallDir "yuncai-desktop.exe"
$InstallerExe = Join-Path $InstallDir "yuncai-installer.exe"

if (-not (Test-Path $DesktopExe)) {
    Write-Error "missing $DesktopExe"
    exit 1
}
if (-not (Test-Path $InstallerExe)) {
    Write-Error "missing $InstallerExe"
    exit 1
}

Write-Host ""
Write-Host "OK: release artifacts verified in $InstallDir"
