$ErrorActionPreference = 'Stop'
$root = 'D:\software\code\ideas\yuncai'
$ws = Join-Path $env:TEMP 'arc-shape-verify'
Remove-Item $ws -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $ws | Out-Null
$j = Get-Content (Join-Path $root 'engine\harness\benchmarks\arc-eval-v2.json') -Raw | ConvertFrom-Json
$t = $j.tasks[0]
$cmd = ''
foreach ($line in ($t.body -split "`n")) {
    if ($line -match '^\s*cmd:\s*(.+)$') { $cmd = $Matches[1].Trim(); break }
}
Write-Output "cmd_len=$($cmd.Length)"
$re = [regex]::Match($cmd, "FromBase64String\('([A-Za-z0-9+/=]+)'\)")
$b64 = $re.Groups[1].Value
$expectedJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
$v = $expectedJson | ConvertFrom-Json
Write-Output "expected_shape=$($v.Count)x$($v[0].Count) is2d=$($v[0] -is [System.Array])"
Push-Location $ws
$flat = @()
foreach ($row in $v) { foreach ($x in $row) { $flat += [int]$x } }
[System.IO.File]::WriteAllText((Join-Path $ws 'answer.json'), ('[' + ($flat -join ',') + ']'))
cmd /C $cmd | Out-Null
Write-Output "wrong_shape_exit=$LASTEXITCODE (expect 1)"
[System.IO.File]::WriteAllText((Join-Path $ws 'answer.json'), ($v | ConvertTo-Json -Compress -Depth 10))
cmd /C $cmd | Out-Null
Write-Output "correct_exit=$LASTEXITCODE (expect 0)"
Pop-Location
