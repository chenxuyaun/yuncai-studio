# 评估报告快照 · 2026-11-08

由真实账本（`%LOCALAPPDATA%\harness\runs`）生成，供离线阅读；重新生成：

```powershell
$exe = "D:\software\code\ideas\harness\rust\target\release\harness-rs.exe"
Start-Process $exe -ArgumentList @("serve","--port","8796","--runs","$env:LOCALAPPDATA\harness\runs")
Invoke-WebRequest "http://127.0.0.1:8796/api/report" -OutFile global.md
Invoke-WebRequest "http://127.0.0.1:8796/api/report?format=json" -OutFile global.json
```

| 文件 | 内容 |
| --- | --- |
| `global.md` | 全局：总览、按类别、按模型、模型×类别、任务明细、最慢 5 单、失败分布、历史快照 |
| `global.json` | 机器可读版（scorecard / runs / failures / snapshots） |
| `basic-v1.md` | 6 题通用套件：人类基线、按类别人类基线、任务明细 |
| `arc-mini-v1.md` | ARC 风格 5 题：人类基线（0.06×） |
| `debug-v2.md` | 排查套件（含 repeat=2） |
| `tricky-v1.md` / `tricky-v2.md` | 刁钻套件（含隐藏验收） |

注意：人类用时是套件作者自测（`human_minutes`），不是标准化人类基线；全局报告里的「按模型」只统计有 `run_config` 的新 run。
