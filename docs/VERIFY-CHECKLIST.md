# 装机验收清单（2026-11-08）

装完新包后，按这张表逐项打勾；每项都给出「预期」，不符合就记下来。

## 0. 装包前（只读）

```powershell
pwsh -File scripts/verify-msi-payload.ps1      # 预期：云章工作室 0.1.0，通过
pwsh -File scripts/verify-api.ps1 -BaseUrl http://127.0.0.1:8791   # 旧进程会报缺接口，正常
```

## 1. 安装并启动

```powershell
pwsh -File scripts/verify-ui.ps1 -Force
```

- 脚本会静默装 NSIS、启动云章、等 8791、跑接口冒烟（预期 **10/10**，含 CSV 形状检查）
- 若 8791 起不来：看 `%LOCALAPPDATA%\云章\logs` 或任务页的报错

## 2. UI 点验（7 项）

| # | 操作 | 预期 |
| --- | --- | --- |
| 1 | 左侧「任务」→ 顶部「评估」 | 弹窗出现；套件行显示「上次 X/Y · 中位 Zs · token N」 |
| 2 | 「模型覆盖」填 `deepseek-official/deepseek-v4-flash` | 输入框保留；下方提示旧 run 不参与过滤 |
| 3 | 点「记录当前评分」 | 历史列表新增一条；不报错 |
| 4 | 点「导出评估报告」→ 选路径 | 提示「报告已保存：…」；文件里有「## 总览」「## 人类基线」 |
| 5 | 点「导出 JSON」→ 选路径 | 文件能被 `ConvertFrom-Json` 解析，含 scorecard/runs/failures |
| 6 | 点「导出 CSV」→ 选路径 | 首行是 `run,task,outcome,rounds,seconds,tokens,model`，每单一行 |
| 7 | 点「导入 ARC JSON」→ 选一个 ARC 文件 | 提示「已导入 N 个套件」；列表 +1 |

## 3. 截图留证

```powershell
pwsh -File scripts/capture-window.ps1
```

建议截：任务页（含评分 chips）、评估弹窗、报告保存成功提示、导入成功提示。

## 4. 失败时怎么报

记录：哪一项、屏幕提示原文、8791 是否在、`%LOCALAPPDATA%\harness\runs` 里最新 run 的 `state.json`。
不要只说「不行」——把上面三样贴上，问题基本能定位。

