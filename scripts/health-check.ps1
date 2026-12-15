#requires -Version 7.0
<#
云章自检脚本（只读）：看一眼这套系统现在是不是齐的。

用法：
  pwsh -File scripts/health-check.ps1
  pwsh -File scripts/health-check.ps1 -Strict   # 有硬性失败时退出码 1

检查项：
  1. 仓库里的 release 二进制与安装包是否在
  2. 媒体桥 8792 /health（队列由设置面板「检测」看积压）
  3. harness 8791 /api/health
  4. 模型网关代理 8402 / 真实网关 8326 是否在听
  5. git 有没有未提交改动

令牌不会被读取或打印；本脚本不修改任何文件。
#>
[CmdletBinding()]
param([switch]$Strict)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$fail = 0
$warn = 0

function Ok($msg) { Write-Host "  [ok]   $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "  [warn] $msg" -ForegroundColor Yellow; $script:warn++ }
function Bad($msg) { Write-Host "  [fail] $msg" -ForegroundColor Red; $script:fail++ }

function Test-Port([int]$port) {
  try {
    $client = [System.Net.Sockets.TcpClient]::new()
    $task = $client.ConnectAsync('127.0.0.1', $port)
    $done = $task.Wait(600)
    $client.Close()
    return $done -and $task.IsCompletedSuccessfully
  } catch { return $false }
}

function Get-Json([string]$url, [int]$timeoutSec = 3) {
  try {
    return Invoke-RestMethod -Uri $url -TimeoutSec $timeoutSec
  } catch { return $null }
}

Write-Host "云章自检  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Cyan
Write-Host "仓库：$root"

Write-Host "`n[1/5] 构建产物"
$exe = Join-Path $root 'target\release\yuncai-studio.exe'
if (Test-Path $exe) {
  $size = [math]::Round((Get-Item $exe).Length / 1MB, 2)
  Ok "release 主程序 $size MB"
} else {
  Bad "缺 target\release\yuncai-studio.exe（先跑 npx tauri build）"
}
$bundles = Get-ChildItem (Join-Path $root 'target\release\bundle') -Recurse -Include '*.msi', '*.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\bundle\\' }
if ($bundles) {
  foreach ($b in $bundles) { Ok "安装包 $($b.Name) ($([math]::Round($b.Length/1MB,2)) MB)" }
} else {
  Warn "还没有安装包（target\release\bundle 为空）"
}
$installed = Join-Path $env:LOCALAPPDATA '云章工作室\yuncai-studio.exe'
if (Test-Path $installed) { Ok "已安装到 $installed" } else { Warn "还没安装（运行 bundle 里的 setup.exe）" }

Write-Host "`n[2/5] 媒体桥 8792"
if (Test-Port 8792) {
  $health = Get-Json 'http://127.0.0.1:8792/health'
  if ($health -and $health.ok) {
    Ok "媒体桥在线（service=$($health.service)）"
    $jobs = Get-Json 'http://127.0.0.1:8792/api/jobs'
    if ($jobs -and $jobs.jobs) {
      $pending = @($jobs.jobs | Where-Object { $_.status -eq 'pending' }).Count
      if ($pending -gt 0) {
        Warn "有 $pending 个任务排队：Muse worker 可能离线（去开 muse 机器）"
      } else {
        Ok "队列空闲"
      }
    } else {
      Warn "读不到任务列表（/api/jobs 需要令牌；设置面板「检测」看得更准）"
    }
  } else {
    Warn "8792 在听，但 /health 不 ok"
  }
} else {
  Bad "媒体桥没起（python pc-bridge_2.py）"
}

Write-Host "`n[3/5] harness 8791"
if (Test-Port 8791) {
  $h = Get-Json 'http://127.0.0.1:8791/api/health'
  if ($h -and $h.ok) { Ok "harness 在线（$($h.service) $($h.version)）" }
  else {
    $runs = Get-Json 'http://127.0.0.1:8791/api/runs'
    if ($runs) { Ok "harness 在线（/api/runs 可用，共 $(@($runs.runs).Count) 个 run）" }
    else { Warn "8791 在听，但读不到接口" }
  }
  $r = Get-Json 'http://127.0.0.1:8791/api/runs'
  if ($r -and $r.queue) {
    $q = @($r.queue).Count
    if ($q -gt 0) { Warn "harness 队列里有 $q 个排队任务" }
  }
} else {
  Warn "harness 没在跑（打开云章「任务」页会自动拉起）"
}

Write-Host "`n[4/5] 模型网关"
if (Test-Port 8402) { Ok "8402 代理在线" } else { Warn "8402 代理没起（云章打开任务页会自动拉起）" }
if (Test-Port 8326) { Ok "8326 DSH 网关在线" } else { Warn "8326 DSH 网关没起：harness 下单会 TRANSPORT" }

Write-Host "`n[5/5] 工作区"
$dirty = @(git -C $root status --porcelain 2>$null)
if ($LASTEXITCODE -ne 0) {
  Warn "不是 git 仓库（或 git 不可用）"
} elseif ($dirty.Count -eq 0) {
  Ok "git 工作区干净"
} else {
  Warn "有 $($dirty.Count) 个未提交改动"
}

Write-Host "`n[附加] 套件静态检查"
& (Join-Path $PSScriptRoot "check-suites.ps1") | Out-Null
if ($LASTEXITCODE -eq 0) { Ok "评估套件静态检查通过" } else { Bad "评估套件静态检查有失败项" }

Write-Host "`n[附加] 文档链接"
& (Join-Path $PSScriptRoot "check-doc-links.ps1") | Out-Null
if ($LASTEXITCODE -eq 0) { Ok "README/docs 本地链接有效" } else { Warn "有失效的本地文档链接" }

Write-Host "`n结果：fail=$fail warn=$warn" -ForegroundColor Cyan
if ($Strict -and $fail -gt 0) { exit 1 }
exit 0


