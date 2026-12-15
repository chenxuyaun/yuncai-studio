# 只读校验 MSI 载荷：管理安装到临时目录 → 检查主程序版本 → 清理。
param(
    [string]$Msi = (Join-Path (Split-Path -Parent $PSScriptRoot) "target\release\bundle\msi\云章工作室_0.1.0_x64_zh-CN.msi")
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Msi)) { throw "MSI 不存在：$Msi" }
$tmp = Join-Path $env:TEMP ("yuncai-msi-check-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
    $p = Start-Process msiexec.exe -ArgumentList @('/a', $Msi, '/qn', "TARGETDIR=$tmp") -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "msiexec 退出码 $($p.ExitCode)" }
    $exe = Get-ChildItem $tmp -Recurse -File -Filter 'yuncai-studio.exe' | Select-Object -First 1
    if (-not $exe) { throw "载荷里没有 yuncai-studio.exe" }
    $vi = (Get-Item $exe.FullName).VersionInfo
    "MSI: $([System.IO.Path]::GetFileName($Msi))"
    "payload: $($exe.FullName) ($($exe.Length) bytes)"
    "version: $($vi.ProductName) $($vi.ProductVersion) / file $($vi.FileVersion)"
    if ($vi.ProductVersion -notlike '0.1.0*') { throw "版本不符：$($vi.ProductVersion)" }
    "结果：通过"
    exit 0
} finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
