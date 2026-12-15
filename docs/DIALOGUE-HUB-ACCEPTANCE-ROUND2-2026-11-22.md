# 对话中枢第二轮集中接入：无界面验收记录（2026-11-22）

> 只跑无界面链路：隔离数据目录 + 真实 Rust 服务 + 对话 API，无真实模型、无桌面窗口。
> 证据文件：`.tmp/round2-acceptance-result.json`（A/D/F/H）、`.tmp/round2-b-acceptance-result.json`（B）；
> 脚本 `.tmp/round2-acceptance.mjs`、`.tmp/round2-b-acceptance.mjs`，确定性上游 `.tmp/round2-chat-upstream.mjs`。

## 1. 本轮完成与证据

| 模块 | 用户怎么说 | 实际执行 | 无界面结果 |
| --- | --- | --- | --- |
| A 对象定位 | 打开这本书第 2 章的修订稿 | `locate_work_object` 只读：项目 → 书 → 第 2 章 → 最新/唯一修订稿；返回稳定 ID、人话路径、版本基线、可点击引用 | `intent=locate_object`；定位到 `rev-b-51011`，父章 `ch-b-51011`，引用含 `objectKind/objectId/objectParentId` |
| A 目标失效 | 打开这本书第 9 章 | 同上；显式章序号不存在时直接报错并列出实际章 | `reply_only`：「第 9 章不存在；这本书共 2 章（…）」 |
| A 跨项目隔离 | 在项目 B 打开这本书第 2 章 | 只在绑定项目内解析作品 | `reply_only`：「当前项目还没有关联作品」，不跨项目读取 |
| B 小说续写 | 接着第 2 章写一段，先给我看 | 解析目标书/章 → 带正史与章节末尾 → 模型生成 `addedText` → 审批票据（追加位置 + 新增正文）→ `continue_novel_chapter` 追加并把原文存为版本 | 审批前 `awaiting_approval`；确认后 `artifact_verified`，章节正文末尾出现新段，续写前原文成为 1 条版本记录，第 1 章未变 |
| B 选区改写 | 把第 2 章第 2 段改得更紧凑 | 解析章 + 段序号 → 绑定段落原文与正文基线 → 模型生成 `rewrittenText` → 审批票据（原文/改后对照）→ `rewrite_novel_selection` 只替换该段 | 确认后 `artifact_verified`，第 2 段被替换，第 1/3 段与续写段原样保留，改写前原文成为版本记录 |
| B 段落歧义 | 把第 2 章这一段改得更紧凑 | 本章多段且未说明第几段 | `reply_only`，追问「共 4 段，请说明要改第几段」，不创建审批 |
| B 大纲 | 给这本书新建一章大纲 | 解析书籍与已有章节 → 模型生成 `title/outline/beats` → 审批票据 → `create_novel_outline_draft` 新增章节 | 确认后 `artifact_verified`，章节数 +1，新章正文为空、大纲与 3 条节拍正确，已有章节正文未变 |
| D 视频镜头 | 把第 3 镜调到第 1 镜后面，并将时长设为 4 秒 | 识别为镜头级写入 → 审批票据（基线与预览）→ `update_video_shots` 移动 + 改时长，写入后重读 | 审批前 `awaiting_approval`，预览含顺序与 9.0→10.0 秒；确认后 `artifact_verified`，顺序 `shot-a,shot-c,shot-b`，时长 `3,4,3`，未编辑镜头不变 |
| F 音乐段落 | 把副歌前两小节改得更轻快，其他段保留 | 识别为段落级写入 → 审批票据 → `update_music_section` 只替换第 3–4 小节音符 | 审批前 `awaiting_approval`，预览含新旧音符与「BPM 100 不变」；确认后 `artifact_verified`，BPM 100，前 8 个音符未变，副歌变为 `[67,69,71,72,74,76,78,79]`，段落标注保留 |
| H 素材检索 | 找这个项目最近的小说，只看已归档的 | `search_project_materials` 加 `mediums/archivedOnly/limit/cursor/sort/sinceDays/untilDays`；中文二字片段补召回；稳定排序与分页 | `intent=project_query`，只返回小说媒介的已归档作品；空筛选返回 0 命中与 `nextFilters`，不伪造引用 |

## 2. 仍缺 / 未验

| 项 | 状态 | 说明 |
| --- | --- | --- |
| B 小说大纲/续写/选区改写 | 已接（API 验证） | 工具、意图路由、审批与写后重读已通；窗口编辑与「选中第二段」的编辑器选区联动未验 |
| C 图片蒙版/局部重绘/PNG 导出 | 已接（第三轮） | 见 [第三轮验收](./DIALOGUE-HUB-ACCEPTANCE-ROUND3-2026-11-22.md)：导出与蒙版入队已验，结果回填未实现 |
| E 漫画单格生成/分页图片导出 | 已接（第三轮） | 见第三轮：分页 PNG 与单格任务已验，结果回填未实现 |
| G 角色头像/三视图/角色→图像 | 已接（第三轮） | 见第三轮：三类任务入队已验，产物回挂未实现 |
| 真实窗口 | 未验 | 按用户要求，等明确「可以控制电脑」后再做桌面/浏览器点验 |
| 真实付费模型/图像服务 | 未验 | 本轮只用本地规则路由与确定性数据，未调用外部付费服务 |
| 前端交互 | 仅类型检查 | 新增引用字段与章/镜/格/图层深链已过 `tsc --noEmit`；未做窗口点击验证 |
| vitest | 环境阻塞 | `pnpm exec vitest run` 在 DSH 沙箱下 `spawn EPERM`（vite 需要子进程取真实路径），非代码失败 |
| 单个既有 comfy 测试 | 偶发失败 | `comfy::tests::submit_prompt_posts_to_comfy_and_reads_prompt_id` 因本地测试服务提前断开（os error 10054），与对话改动无关 |

## 3. 复现命令

```powershell
# Rust 单元测试（对话相关 34 项；全库 183 passed / 1 个既有 comfy 测试环境失败）
$env:CARGO_TARGET_DIR='D:\software\code\ideas\yuncai\target-review'
cargo test -p yuncai-studio --lib

# A/D/F/H：隔离数据 + 真服务 + 对话 API（无模型供应商时走本地规则路由）
$env:YZ_DATA_DIR='D:\software\code\ideas\yuncai\.tmp\round2-data'
$env:YC_SAIOS_PORT='8797'
target-review\debug\saios_server.exe
node .tmp\round2-acceptance.mjs

# B：确定性对话上游 + 真服务
node .tmp\round2-chat-upstream.mjs
$env:YZ_DATA_DIR='D:\software\code\ideas\yuncai\.tmp\round2-b-data'
$env:YC_SAIOS_PORT='8798'
target-review\debug\saios_server.exe
node .tmp\round2-b-acceptance.mjs
```

## 4. 代码位置

- `apps/studio/src-tauri/src/dialogue_agent.rs`：`locate_work_object`、`continue_novel_chapter`、`rewrite_novel_selection`、`create_novel_outline_draft`、`update_video_shots`、`update_music_section`、`search_project_materials` 扩展、意图路由与单测。
- `apps/studio/src-tauri/src/saios_store.rs`：`MusicSection` 与 `MusicTrack.sections`（旧数据兼容，缺省为空）。
- `apps/studio/src/saios/pages/dialogue/DialogueMessageCards.tsx`：引用按对象深链。
- `apps/studio/src/saios/pages/SaiosNovelPage.tsx`、`SaiosVideoPage.tsx`、`SaiosComicPage.tsx`、`features/image-studio/pages/ImageStudioPage.tsx`：章/镜/格/图层定位与高亮。
