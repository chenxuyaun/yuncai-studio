# 只读检查：README 与 docs/*.md 里的本地相对链接是否都存在。
param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = "Stop"
$files = @(Join-Path $Root "README.md") + (Get-ChildItem (Join-Path $Root "docs") -Filter *.md -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$broken = @()
# 「源码定位引用」不是链接：形如 [展示](D:/repo/apps/.../StudioPage.tsx:102) 或相对路径带 :行号。
# 它是文档里给人看的"去看这一行"，不是要跳转的 Markdown 文件；Test-Path 会误报。
# 只在结尾是 `:<数字>` 时跳过，避免把正常文件名里的冒号当锚点。
$sourceRefs = 0
foreach ($f in $files) {
    if (-not (Test-Path $f)) { continue }
    $text = Get-Content $f -Raw
    foreach ($m in [regex]::Matches($text, '\]\(([^)#]+?)(?:#[^)]*)?\)')) {
        $target = $m.Groups[1].Value
        if ($target -match '^(https?:|mailto:|#)') { continue }
        if ($target -match ':\d+$') { $sourceRefs += 1; continue }
        $base = Split-Path -Parent $f
        $path = if ([System.IO.Path]::IsPathRooted($target)) { $target } else { Join-Path $base $target }
        if (-not (Test-Path $path)) { $broken += "$([System.IO.Path]::GetFileName($f)) -> $target" }
    }
}
if ($broken.Count -eq 0) { "结果：本地链接全部有效（$($files.Count) 个文件；另有 $sourceRefs 处源码行号定位，已按非链接跳过）"; exit 0 }
"失效链接："
$broken | Select-Object -Unique | ForEach-Object { "  $_" }
exit 1
