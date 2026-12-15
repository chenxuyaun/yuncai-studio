# 对话中枢第三轮集中接入：C/E/G 无界面验收（2026-11-22）

> 隔离数据目录（`.tmp/round3-data`）+ 真实 Rust 服务 + 对话 API + 本机 ffmpeg 文字渲染。
> 第四轮已补齐本文遗留的「结果回填」，见 [第四轮验收](./DIALOGUE-HUB-ACCEPTANCE-ROUND4-2026-11-22.md)。
> 证据：`.tmp/round3-acceptance-result.json`，脚本 `.tmp/round3-acceptance.mjs`；
> 样例产物：`.tmp/round3-data/design-exports/*.png`、`.tmp/round3-data/comic-exports/*.png`。

## 1. 本轮完成与证据

| 模块 | 用户怎么说 | 实际执行 | 无界面结果 |
| --- | --- | --- | --- |
| C 设计导出 | 把这张海报导出为 PNG | 绑定设计工程版本（docHash）→ 审批票据 → `export_design_png`：图片/形状图层用 image crate 合成，文字图层用本机 ffmpeg drawtext（微软雅黑）叠加，核验 PNG 尺寸 | `artifact_verified`；产出 400×300 PNG（9098 字节），红块与「雨夜城头」均正确渲染；工程仍可重开 |
| C 蒙版局部重绘 | 只修改蒙版里这一块 | 先 `saios_dialogue_bind_selection` 回传画布选区（工程/图层/蒙版/提示词）→ 对话预览「图层、源图尺寸、白色=重绘、25% 区域」→ 审批 → `edit_design_image_region` 校验图层哈希/蒙版尺寸/白黑语义后提交生图队列 | `task_created`，返回真实 job id；其他图层不动；工程与源图版本记录在票据参数里 |
| E 漫画分页导出 | 把前两页导出为图片 | 解析「前两页」→ 审批票据（页码/每页 4 格/含对白）→ `export_comic_pages` 合成 1200×1600 页面 PNG，缺图格用占位并标注 | `artifact_verified`；第 1 页 PNG 37532 字节，1200×1600；四格占位、对白与页码均正确 |
| E 单格重绘 | 重画第 2 页第 1 格，其他格保持原样 | 分页+格序换算为真实 panel.index=5 → 审批票据 → `generate_comic_panel_image` 绑定 comic/panel/comicHash 提交生图任务 | `task_created`，真实 job id；漫画仍 6 格、0 格被改，其他格未动 |
| G 角色头像 | 为当前角色生成头像 | 绑定角色卡与设定版本 → 审批票据（1:1）→ `generate_character_image` 提交生图任务 | `task_created`，真实 job id；角色卡 `avatarPath` 仍为空，源设定未被覆盖 |
| G 三视图 | 做这个角色的正侧背三视图 | 同一工具，`outputType=turnaround`，16:9；提示词按本地参考 `character-turnaround-sheets` 的「front / three-quarter / side / back full body + 白底」锁定 profile | `task_created`，真实 job id；角色卡三视图路径仍为空 |
| G 角色插画 | 用这张角色卡做一张全身插画 | `outputType=illustration`，3:4，带角色设定与风格；有头像时作为参考图 | `task_created`，真实 job id；角色卡设定未变 |

## 2. 复用与实现要点

- **C 导出**：设计工程 `docJson` 已是事实源（canvas/children）；图片图层通过 `design_db::get_asset` 解析 CAS 路径，形状支持 rect/ellipse/line，文字用 ffmpeg drawtext（逐行 textfile，避免换行被渲染成缺字方框）。导出文件落 `<data>/design-exports/`，文件名带版本哈希。
- **C 蒙版**：选区由画布回传（`dialogue_bind_selection`），服务端只接受数据目录内的蒙版；校验尺寸与源图一致、白色占比在 (0,1) 之间；写工具再次校验图层哈希与蒙版尺寸，防确认前改动。
- **E 分页**：本地漫画没有页模型，按「每页 4 格、`panel.index` 1-based」确定性分页；页面尺寸 1200×1600，格序按真实 index 排布，对白用文字叠加。
- **G 角色**：沿用角色卡 `CharacterCard`（id/设定/头像/三视图/风格），提交前校验卡版本；三视图提示词复用 `explame/character-turnaround-sheets` 的 profile 思路；不同项目的同名角色由 `scoped_works_for_project` 隔离。

## 3. 仍缺 / 未验

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 生图结果回填 | 未实现 | C 蒙版、E 单格、G 角色目前只到「真实 job id 入队」；任务完成后自动回填图层/分格/角色资产尚未接（需要按 job id 轮询 + 结果确认 + 版本校验） |
| 真实图像服务 | 未验 | 本轮未配置图像渠道，任务只入队，上游生成与资产落盘未验；安装版未打包 |
| 真实窗口 | 未验 | 等用户明确「可以控制电脑」后集中点验；选区回传目前只有 RPC，画布上的「导出选区」按钮尚未接 |
| 文字渲染环境 | 条件依赖 | 依赖本机 ffmpeg 与 Windows 中文字体（msyh/ simhei/ simsun）；缺 ffmpeg 时导出会返回明确错误，不会产出半成品 |
| 旋转/裁剪/混合模式 | 简化 | 导出暂不支持图层旋转、crop 与 blendMode，按轴对齐和正常混合渲染；文档已记录 |
| vitest | 环境阻塞 | DSH 沙箱下 `spawn EPERM`，与上轮一致 |

## 4. 复现

```powershell
$env:CARGO_TARGET_DIR='D:\software\code\ideas\yuncai\target-review'
cargo test -p yuncai-studio --lib dialogue_agent::tests   # 38 passed
cargo build -p yuncai-studio --bin saios_server

$env:YZ_DATA_DIR='D:\software\code\ideas\yuncai\.tmp\round3-data'
$env:YC_SAIOS_PORT='8799'
target-review\debug\saios_server.exe
$env:YC_FFMPEG='C:\...\ffmpeg.exe'
node .tmp\round3-acceptance.mjs
```
