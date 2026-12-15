# 对话中枢第四轮：生图结果回填与画布选区交接（2026-11-22）

> 目标：补上第三轮遗留的「异步结果回填」与「画布选区按钮」。
> 证据：`.tmp/round4-acceptance-result.json`、脚本 `.tmp/round4-acceptance.mjs` / `.tmp/round4-prepare.mjs`。

## 1. 实现内容

- **待回填绑定**：提交局部重绘、单格出图、角色图像时，后端把 `jobId → {kind, projectId, workKey, targetId, baseHash, outputType}` 写入 `saios/pending_image_jobs.json`。跨重启仍在。
- **真实 job 对账**：新增 `crate::job_by_id_of`，内存表优先、回落到持久账本（`jobs-ledger.json`），因此重启后仍能按真实 job ID 找到任务。
- **回填工具**：
  - `apply_design_image_result`：任务必须「完成」→ 校验图层哈希 → 结果图片导入 CAS → 替换目标图层 `assetId` + 记录 `aiSource.jobId` → 生成版本快照；其他图层逐项比对未变。
  - `apply_comic_panel_result`：校验漫画基线 → 只改目标格的 `imagePath`；其他格对白/提示词/图片逐项比对未变。
  - `apply_character_image_result`：头像/三视图挂回角色卡并比对其他设定未变；全身插画生成可编辑图像工程（记录源角色与设定版本）。
- **幂等**：同一 job 已回填时直接返回既有产物，不重复入库；失败/取消/仍在排队的任务拒绝回填并如实说明。
- **对话入口**：`image_result_apply` 意图；项目内只有一个待回填任务时直接选它，多个时列出任务 ID 让用户指定。
- **画布选区按钮**：设计工作室选中图片图层后，右栏新增「框选蒙版并交给对话」——复用既有 `CanvasMaskEditor`（白色重绘/黑色保留），保存蒙版后调用 `saios_dialogue_bind_selection`，自动定位/新建对话会话并跳转；回到对话说「只修改蒙版里这一块」即可生成审批。

## 2. 无界面验收

### 2.1 API 端到端（设计图层回填）

| 步骤 | 结果 |
| --- | --- |
| 准备真实任务账本 | `job-r4-0001`，状态「完成」，结果文件存在 |
| 设计工程 | 一个保留形状 + 一个图片图层；模拟画布选区回传拿到 `layerHash`，写入待回填绑定 |
| 对话「把生成结果回填」 | `intent=image_result_apply`、`awaiting_approval`；票据显示任务 ID 与目标图层 |
| 确认执行 | `artifact_verified`；图层 `assetId` 已变、`aiSource.jobId=job-r4-0001`、保留形状 `fill` 仍为 `#112233`、待回填绑定已清除 |

### 2.2 Rust 单测（确定性账本 + 隔离数据）

- `design_result_backfill_imports_asset_and_keeps_other_layers`：回填、版本快照、其他图层不变、同 job 二次回填幂等。
- `comic_panel_backfill_keeps_other_panels_and_rejects_stale_baseline`：只改目标格；基线过期返回「版本冲突」。
- `character_avatar_backfill_keeps_other_fields`：头像挂回，名称/服装等其他设定不变。
- 全部：`cargo test -p yuncai-studio --lib` → **191 passed / 0 failed / 8 ignored**；对话相关 **41 passed**。

## 3. 仍缺 / 未验

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 自动轮询回填 | 未实现 | 目前由用户说「把生成结果回填」触发；没有后台轮询任务完成后自动回填 |
| 真实图像服务 | 未验 | 本轮用真实任务账本 + 本地结果文件模拟「上游完成」，未调用真实付费图像 API |
| 多任务选择 | 已实现但未 API 验 | 多待回填任务时列 ID；验收环境只造了单任务 |
| 失败/取消任务回填 | 单测级 | `image_job_result` 对「失败/已取消/未完成」返回明确错误；未跑真实 worker 失败链路 |
| 前端类型检查 | 被既有 WIP 阻塞 | 本轮新增的 ImageStudioPage 选区按钮无 TS 报错；`tsc` 失败来自工作树里未完成的 toolkit 文件（`HANDDRAW_*` 导入名、未使用变量、`workshop-catalog` 重复导入），未改动用户这些改动 |
| 窗口点验 | 未验 | 等「可以控制电脑」；选区按钮只做类型检查，未实际点击 |

## 4. 复现

```powershell
$env:CARGO_TARGET_DIR='D:\software\code\ideas\yuncai\target-review'
cargo test -p yuncai-studio --lib

if (Test-Path .tmp\round4-data) { Remove-Item .tmp\round4-data -Recurse -Force }
New-Item -ItemType Directory .tmp\round4-data
$env:YC_FFMPEG='C:\...\ffmpeg.exe'
node .tmp\round4-prepare.mjs
$env:YZ_DATA_DIR='D:\software\code\ideas\yuncai\.tmp\round4-data'
$env:YC_SAIOS_PORT='8800'
target-review\debug\saios_server.exe
node .tmp\round4-acceptance.mjs
```
