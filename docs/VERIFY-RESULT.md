# 验收结果（初验 2026-11-08 · 补验 2026-11-09）

安装：NSIS 静默 exit=0；新 harness 接口 **10/10**；真实模型端到端跑通。2026-11-09 引擎已合并进仓库（`engine/harness`），安装包自带引擎；清洁安装（仅 `engine/harness/harness-rs.exe`）验证通过。
UI：**7/7 全部实测**（2026-11-09 补验了 md/csv 导出、ARC 目录导入、模型覆盖的过滤效果）。

## 接口（verify-api.ps1）

| 项 | 结果 |
| --- | --- |
| health / runs / scorecard(median+model) / leaderboard / benchmarks(stats) | ✅ |
| report markdown / csv / json | ✅ |
| templates 15 条 | ✅ |

证据：`verify-api` 10/10 通过（8791，装好的 harness）。

## UI（7 项）

| # | 项 | 状态 | 证据 |
| --- | --- | --- | --- |
| 1 | 任务页 + 评分 chips + 按类别 | ✅ | `docs/verify/ui-task-page-20261108.png`（89 任务、94%、1m24s、token 6.5M、分类行） |
| 2 | 评估弹窗 5 个按钮 + 模型覆盖 | ✅ | `docs/verify/ui-eval-dialog-20261108.png` |
| 3 | 套件最近成绩（上次 X/Y·中位·token） | ✅ | 同上（arc-mini 15/15、basic 12/12、debug 12/12、tricky-v1 6/6、tricky-v2 2/2） |
| 4 | 记录当前评分 | ✅ | 提示「已记录：完成率 94% · 平均 1m24s · token 6.5M」；历史新增 `全局 · 18:23:51` |
| 5 | 模型覆盖生效（过滤效果） | ✅ | 写入 `deepseek-official/deepseek-flash` 后 chips 从 **89 单 / 94% / 1.1 轮** 变为 **24 单 / 100% / 1.0 轮**；清空后恢复 89/94%/1.1 |
| 6 | 导出（md/json/csv）实际保存 | ✅ | md：`ui-verify.md` 9,556 B，含总览/按类别/按模型/最慢/失败分布；csv：`ui-verify.csv` 6,123 B、86 行、表头 `run,task,outcome,rounds,seconds,tokens,model`；json：28,624 B，`scorecard.total=89 / runs=85 / failures=5 / snapshots=8` |
| 7 | 导入 ARC（单文件/目录）实际导入 | ✅ | 单文件：`sample.json` → 「已导入 arc-sample-v1（1 道题）」；目录：`import-dir/` → 「**已导入 1 个套件**」，套件行路径更新为目录内文件 |

## 真实数据

- arc-mini-v1：15/15；flash 5/5 中位 11.5s，pro 5/5 中位 11.1s（token 450k vs 1.13M）
- basic-v1：12/12；debug-v2：12/12；tricky-v1：6/6；tricky-v2：2/2
- 人类基线：arc-mini 0.06×、basic 0.08×、debug 0.09×、tricky-v1 0.10×

## 结论

执行/评估/控制三层与 7 项 UI **全部实测通过**；没有待点的验收项。
后续若要重验：`verify-api.ps1`（10 项接口）+ `verify-ui.ps1 -UiOnly`（5 项 UIA）+ 手工点导出/导入各一次即可。

