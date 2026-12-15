# Build YunZhang portable package: main app + README -> dist/yunzhang-portable.zip
# Usage: powershell -ExecutionPolicy Bypass -File scripts/build-portable.ps1

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "== build main app (release) =="
cargo build --release -p yuncai-desktop
if ($LASTEXITCODE -ne 0) { throw "main app build failed" }

$ZipPath = Join-Path $Root "dist/yunzhang-portable.zip"
$ExePath = Join-Path $Root "target/release/yuncai-desktop.exe"
$ReadmePath = Join-Path $Root "README.md"

if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
Compress-Archive -LiteralPath $ExePath, $ReadmePath -DestinationPath $ZipPath -CompressionLevel Optimal

Write-Host ""
Write-Host "OK: $ZipPath"
