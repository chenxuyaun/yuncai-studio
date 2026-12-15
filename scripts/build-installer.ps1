# Build YunZhang Windows release: main app + installer -> dist/yunzhang-install/
# Usage: powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "== build main app (release) =="
cargo build --release -p yuncai-desktop
if ($LASTEXITCODE -ne 0) { throw "main app build failed" }

Write-Host "== build installer (release) =="
cargo build --release -p yuncai-installer
if ($LASTEXITCODE -ne 0) { throw "installer build failed" }

$OutDir = Join-Path $Root "dist/yunzhang-install"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Copy-Item (Join-Path $Root "target/release/yuncai-desktop.exe") $OutDir -Force
Copy-Item (Join-Path $Root "target/release/yuncai-installer.exe") $OutDir -Force
Copy-Item (Join-Path $Root "README.md") $OutDir -Force

Write-Host ""
Write-Host "OK: $OutDir"
Write-Host "Ship the folder; users run yuncai-installer.exe to install."
