# 从云章仓库根启动 harness（引擎已合并到本仓库：engine/harness）。
param([int]$Port = 8791)
$rootDir = Split-Path -Parent $PSScriptRoot
$candidates = @(
    (Join-Path $rootDir "target\release\harness-rs.exe"),
    (Join-Path $rootDir "engine\harness\target\release\harness-rs.exe")
)
$exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { throw "找不到 harness-rs.exe；先在本仓库根跑 cargo build --release -p harness-rs" }
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { "8791 已经在跑（无需重复启动）"; exit 0 }
Start-Process -FilePath $exe -ArgumentList @("serve", "--port", "$Port") -WorkingDirectory (Join-Path $rootDir "engine\harness") -WindowStyle Hidden | Out-Null
for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Milliseconds 500; if (Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -InformationLevel Quiet) { "harness 已启动：http://127.0.0.1:$Port（$exe）"; exit 0 } }
"启动超时"; exit 1
