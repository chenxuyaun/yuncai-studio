# 阶段 0 核查报告：云章创作助理现状（2026-11-13）

> 只读核查，基于 `HEAD dc605061`（工作树 clean）。文档与代码不一致处按代码为准并标注。
> 结论先行：**M1 的骨架（计划/状态机/执行器/审计/面板/语音后端）已落地并有测试**，
> 但**还缺「任务为中心」的三块关键契约**：候选选择（禁止静默挑片）、plan/task 身份与持久化、
> 风险分级与验证状态机。下面按 P0/P1/P2 列，并给出最小迁移方案。

## 1. 真实调用链（代码核实）

| 面 | 入口 | 链路 |
| --- | --- | --- |
| 启动 | `apps/studio/src/main.tsx` → `App.tsx` | `StudioJobTrackerProvider`（应用级 tracker） + 页面按 `?module=` 挂载；`AssistantPanel` 在 App 根部挂载（不随页面卸载） |
| 创作台出图 | `StudioPage` → `api-jobs.submitJob` | Rust `submit_job` 落 job（内存+`jobs-ledger.json`）→ `poll_jobs` / `query_jobs` 对账；`studio-job-tracker.service` 应用级轮询 |
| 强约束出图 | `bridge_generate` | Rust 从凭据管理器取令牌 → 媒体桥 `/v1/images/generations` → 资产目录 + SQLite 历史 |
| 画布 | `CanvasPage` → `use-canvas-workspace` | 节点/连线/分组/自动布局；`canvasStore` 落 `<dataDir>`；助理通过 `canvas-bridge` 注册真实 action |
| 视频 | `render_video` | 本地 ffmpeg（图片序列 + 转场 + 片头尾 + 字幕 + 配乐）；AI 文生视频走媒体桥另一条路 |
| Harness | `engine-api.service`（桌面走 `invoke engine_*`） | 内置引擎；`/api/runs`、`/api/pipeline/run`；每条 run 仍可能子进程执行 |
| 语音 | `voice.rs` | `voice_transcribe`（multipart）/`voice_speak`（JSON）；kind=speech；密钥只在 Rust |
| 对话（新） | `chat.rs` | `/chat/completions`，供模型版意图；失败回落规则 |
| 审计 | `assistant/audit.ts` | `<dataDir>/assistant/audit.jsonl`，追加式、坏行跳过 |

## 2. 助理已完成 / 未完成（有测试背书）

**已完成**：技能 dry-run 计划（5+导出）、会话 reducer（确认/暂停/取消/失败）、执行器（出图/改图/
合成/导出/画布/Harness 只读）、应用级 runtime（单例+订阅、取消竞态已修）、审计（内存+JSONL）、
面板（计划/确认/暂停取消/审计历史）、语音采集/转写/朗读（真机未验）、规则+模型意图、
画布桥、面板浏览器 E2E（假依赖）。

**未完成**：见下 P0/P1。

## 3. 问题清单

### P0（会直接造成错误行为或误导）

| # | 问题 | 位置 | 影响 |
| --- | --- | --- | --- |
| P0-1 | **静默挑片**：`runVideo` 用 `outputs.slice(0, pick)` 直接把前 N 张当用户选择 | `lib/assistant/executors.ts`（`clipsFromStep` 分支） | 违反「挑三张需用户挑选或明确规则」；用户没见过的图会进片 |
| P0-2 | **计划没有身份**：`Plan` 只有 items，无 `planId/taskId/version/createdAt` | `lib/assistant/types.ts` | 审计与恢复无法按任务关联；重启后不可恢复 |
| P0-3 | **不持久化任务**：runtime 只在内存，重启即丢计划/进度 | `lib/assistant/runtime.ts` | 违反「重启后先查询再恢复」；用户不敢把活交给它 |
| P0-4 | **状态机缺关键态**：无 `transcribing / verifying / clarification / cancelling / cancelled / recoverable` | `lib/assistant/session.ts` | 无法如实表达"正在核验/正在取消/可恢复" |

### P1

| # | 问题 | 位置 |
| --- | --- | --- |
| P1-1 | 技能契约缺 version/schema/前置条件/成功判据/幂等键/取消行为 | `lib/assistant/skills.ts`、`executors.ts` |
| P1-2 | 审计条目无 `sessionId/taskId`，仅有 `stepId` | `lib/assistant/session.ts` |
| P1-3 | 执行后不做产物存在性校验（只信 job `resultPath` 非空） | `executors.ts` |
| P1-4 | 费用/耗时只写「未知」，没有可估算项 | `skills.ts` 的 affects 文案 |
| P1-5 | Harness run 未代跑（有意），但技能表仍列「运行」 | `skills.ts`、`ASSISTANT-M1.md` 已注明 |
| P1-6 | 麦克风真机未验证（文档已如实标注） | `voice-port.ts` |
| P1-7 | 面板无候选选择 UI / 产物预览 | `assistant-panel.component.tsx` |
| P1-8 | 导出前只校验路径为绝对路径，未检查目录存在/权限/同名冲突 | `executors.ts`、`skills.ts` |

### P2

- 会话 reducer 的 `speak` 事件会改 phase，语音播报与执行态耦合（应只更新 reply）。
- `real-deps` 的 Harness 只读只返回条数，没有 run 摘要。
- 文档：`ASSISTANT-M1.md` 与 `ACCEPTANCE-assistant-m1.md` 数字需与本报告一起同步。

## 4. 目标架构与最小迁移（不改现有业务）

```
AssistantPanel (UI)
   ↓ dispatch / subscribe
AssistantRuntime (应用级单例；会话+任务+选择门+审计)
   ↓ 校验后的 PlanItem
SkillRegistry (契约: version/schema/risk/preconditions/success/idempotency)
   ↓
Executors (适配现有: submit_job/query_jobs、render_video、canvas-bridge、engine api、save_as)
   ↓
Rust 可信侧 (voice/chat/媒体桥/凭据) + 现有业务状态（tracker、job ledger、canvas store）
```

**最小迁移顺序**（不重写现有队列/历史）：
1. **P0-1 选择门**：executor 不再自动切片；runtime 在「依赖上一步产物的步骤」前进入
   `selecting`，由面板选择后继续；executor 缺选择即失败（可测）。
2. **P0-2/P0-3 任务身份与持久化**：Plan 增加 `planId/taskId/version/createdAt`；
   会话快照写 `<dataDir>/assistant/session.json`（原子写、失败降级、重启读取后按 job ID 对账）。
3. **P0-4 状态机补齐**：加 `transcribing/verifying/clarification/cancelling/cancelled/recoverable`，
   先只由真实事件驱动（不造假态）。
4. **P1**：技能契约字段 + 审计 sessionId/taskId + 产物存在性校验 + 导出目录/冲突检查。
5. **Phase 3**：面板候选选择/产物预览；语音真机验证。
6. **Phase 4**：主线 E2E（假语音/假图片服务），再记录需真实凭据的项。

> 本轮起按该顺序实施，每步附验证；不宣称未验证项通过。

## 5. 实施进度（追加式记录）

| 项 | 状态 | 证据 |
| --- | --- | --- |
| P0-1 静默挑片 | ✅ 已修 | executor 缺 `selections` 即失败；runtime 进 `selecting` 等 `choose`；面板候选缩略图；node 3 条断言 |
| P0-2 计划身份 | ✅ 已补 | `planId/taskId/version/createdAt`；审计带 `sessionId/taskId` |
| P0-3 任务持久化 | ✅ 已补 | `<dataDir>/assistant/session.json`（带版本，坏数据拒绝）；启动 `activate()` 读回；**执行中中断→recoverable，不自动重跑**；node 5 条断言 |
| P0-4 状态机补齐 | ◐ 部分 | 已加 `transcribing/verifying/selecting/clarification/cancelling/cancelled/recoverable`；`understanding` 尚未使用（thinking 代用） |
| P1-1 技能契约字段 | ✅ 已补 | `SKILL_CONTRACTS`：version / requiredArgs / preconditions / successCriteria / idempotent / retryable / cancelable；node 2 条断言 |
| P1-3 产物存在性校验 | ✅ 已补 | Rust `path_exists` 只读命令；出图/合成后核验文件，缺失即失败；node 断言正反两例 |
| P1-8 导出目录/冲突检查 | ✅ 已补 | 目录不存在拒绝；**同名冲突单步确认**（不落盘、不并进计划级授权）；拒绝覆盖保留已完成产物 |
| 主线验收 #4「指定时长与标题」 | ✅ 已满足 | 复用 `video-title-card` 画片头卡并计入总时长；无能力时如实失败 |
| 失败恢复（验收 #11） | ✅ 已补 | 可重试技能失败→`recoverable`，只重跑失败步骤；出图类拒绝自动重跑；产物按步骤记录并可打开核对 |
| 阶段 4 主线 E2E | ✅ 已补 | 浏览器假服务 6 条：拒绝不执行、取消不续跑、失败重试不重复下单、重启读回计划、审计无密钥 |
| 4.3「用户可改计划参数」 | ✅ 已补 | `updatePlanArgs` 纯函数（合并→重校验→版本+1）；面板张数/秒数/标题/导出路径输入；执行中禁止改 |
| 阶段 5 独立审查 | ◐ 首轮完成 | 已修：审计并发写会丢条目（串行化 + 断言）、改导出路径后旧 conflict 未清（清空 + 断言）。文档同步已完成（README/USER-GUIDE/RISK-REGISTER）；**真机麦克风仍未验证** |
| 4.2「引用必须显式」 | ✅ 已补 | 面板「换参考图」走 `updatePlanArgs({sourceImage})`；清空即报缺图；不靠上下文猜 |
| 第七节 可解释偏好 | ✅ 已补 | `preferences.json`（秒数/张数/导出目录；版本号、越界夹紧、坏数据拒绝、可清空）；只补未指定字段 |
| §5F「重启后先查现存 job 再决定恢复」 | ✅ 已补（2026-11-14） | 快照带 `submittedJobs`（提交即记，可选字段旧快照兼容）；`activate()` 按 ID 查真实状态：完成→等确认从下一步继续（不重复下单）/运行中→引导跟踪/失败→带原因/查不到→保守对账；node 7 条断言 |
| P0-4 收尾：`understanding` 闲置 | ✅ 已补（2026-11-14） | 文字/语音入口 `sendText` 先 dispatch understanding（transcript+审计 heard；面板「你说」行生效）；理解不了/没选图/没选导出→clarification 直说；node 4 条断言 |
| 执行中拒绝新计划覆盖 | ✅ 已补（2026-11-14） | `planCreativeShort/plan` 在 executing/verifying/paused/cancelling/selecting 返回 null/忽略；面板入口同步拦截；node 1 条断言 |
| 阶段 5 第二轮审查（重启对账诚实性） | ✅ 已修（2026-11-14） | ①「完成」但产物路径不全 → 不再误标完成（如实 recoverable，与 resumeTracking 同口径）；② 新计划先清 jobIds 再 dispatch（旧任务 jobId 不污染新任务对账、快照落盘即干净）；node 2 条断言。审查范围：安全/一致性/重复执行/取消语义/误导性状态 |
| 真机麦克风（WebView2） | ✅ 实测（2026-11-14 10:58） | 权限框→允许→录音→「结束」；未配语音服务时降级 UI（保留录音/重试/改用文字）实测正确；自检状态更新为「已授权（可录音）」 |
| 语音服务未配置提前提示 | ✅ 已补（2026-11-14） | 面板只读查询模型中心，无 speech 服务时显示「语音服务：未配置（转写/朗读会失败）」；真机 11:52 确认 |
| 取消语义诚实化 | ✅ 已补（2026-11-14） | 执行中取消先进 `cancelling`，当前步收尾后 `cancelled`；node 1 条断言 |
| 取消/新任务覆盖旧快照 | ✅ 已修（2026-11-14） | `RESUMABLE_PHASES` 增 idle/cancelled；空闲也写快照（plan=null）覆盖旧计划；node 2 条断言 |
| 产物缩略图 | ✅ 已补（2026-11-14） | png/jpg/webp 显示缩略图 + 步骤标记；浏览器断言 2 张图 |
| 真命令 payload 漂移（合成） | ✅ 已修（2026-11-14） | `VideoPlan.music` 缺 `serde(default)` → 助手无配乐 payload 会被拒；补默认值 + Rust 单测用真实形状断言 |
| 真命令白名单（导出） | ✅ 已修（2026-11-14） | `check_write_path` 不放行 mp4/webm/mov → 导出到桌面/另存为视频会被拒；补白名单 + 断言（exe 仍拒） |
| 继续跟踪（jobId 对账） | ✅ 已补（2026-11-14） | 完成→接管产物继续；运行中/失败/查不到如实说；node 断言 submit 不增 |
| 执行中切换页面 | ✅ E2E（2026-11-14） | 切画布再回创作台：面板保留、phase=selecting、挑完 done、submit=1 |
| 形象 8 态状态驱动 | ✅ 已补（2026-11-14） | `avatarMood` 映射 + 面板表情/呼吸点；node + 浏览器断言 |
| 偏好来源与保存时间 | ✅ 已补（2026-11-14） | 面板显示「来源：你在面板里保存的默认值 · 上次保存 …」 |
| 对账部分产物 | ✅ 已修（2026-11-14） | 完成但产物路径不齐→不标完成；新计划清旧 jobId；node 断言 |
| 阶段 5 第三轮审查（本轮：取消/冲突/失败文案/隐私/误导态） | ✅ 已修（2026-11-14） | ①取消中断出图轮询并尽力取消未完成 job（避免排队任务继续烧额度）；②冲突三路：覆盖 / **换个位置…**（走改计划通道、版本 +1、失败可回滚）/ 取消；③提交出图报错→提示先对账；④合成/导出失败说明残留（半成品不自动删、目标可能已写一部分）；⑤审计遮挡个人目录 + 原文 80 字；⑥录音 120 秒上限；⑦`activate` 只恢复一次；⑧坏快照清洗；⑨收尾核验让 `verifying` 真实发生（三态诚实）；⑩审计/快照写失败上屏。node 248 / verify 351 |
| 冲突未决时用计划编辑器改路径 | ✅ 设计已覆盖（2026-11-14 复核） | `plan-updated` 会清掉 conflict 并回 awaiting-confirm，导出步重新做存在性检查；已有断言「改导出路径后旧冲突失效」。**不加额外护栏**（会破坏该设计） |
