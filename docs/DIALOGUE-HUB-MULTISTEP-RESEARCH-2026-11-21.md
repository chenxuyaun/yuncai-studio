# 对话中枢第二阶段：多步骤创作任务调研（2026-11-21）

任务：用户选中项目和已有脚本的视频工程，发一句「读一下这个视频现有的脚本，拆成六个镜头，找出前后不连贯的地方，修订后给我预览。我确认以后另存为一个新版本。」系统实际执行读取→拆镜→检查→修订→复检→预览→确认写入→重开核验。

## 1. 公开资料结论（应该怎么做 / 如何做 / 如何做好）

**应该怎么做**

- 长流程要「保存中间状态 + 在副作用前停下等人确认」，用户看到的是步骤与当前动作，而不是一个长转圈；暂停点要能恢复，恢复时从最后一个完成的步骤继续（LangGraph interrupts 文档；agent-workflow-sdk 的 `ctx.interrupt(payload)` + checkpoint）。
- 确认必须绑定「要写入的那一版内容」：人确认的预览与最终写入必须一致；预览变化就要求重新确认（agent-workflow-sdk 的 checkpoint revision；Temporal 的 approval signal 只认匹配的 approval_ref）。
- 对创作结果要有代码可验证的检查（数量/顺序/必填/引用），模型只做无法机械判断的连续性判断，问题要落到具体镜头与依据（创作工作流的质检环节）。

**如何做**

- 状态用一个权威账本：每步结果写进同一个运行记录，恢复读它；不要为同一运行再维护第二套可独立推进的账本（Temporal 的 durable workflow state；AWS durable functions 的 checkpoint 语义）。
- 幂等：写入前先查「同一结果是否已经产生」，用稳定的 result id / approval_ref；重复确认、回执丢失、进程中断后重启都先对账再写（Temporal 的 idempotent activity receipt dedup；mctl 设计里的 `approval_ref` 与 `_superseded_refs`）。
- 超时/非法输出/重试：每步有明确状态和有限重试，不要让整条运行变成黑盒（agent-workflow-sdk 的 RunTimeout + 保留最后 checkpoint）。

**如何做好**

- 暂停点「预览」要持久化，关闭窗口/重启后仍能拿到同一份预览；停止要在步骤边界生效，已完成的部分保留。
- 写入后用真实存储重读核验，再显示「已保存」；归档失败要如实展示并可重试，沿用同一结果 id。
- 版本依据不能只用秒级时间戳：同一秒内编辑会撞版本，需要内容哈希。

## 2. 参考来源

- LangChain：Interrupts（checkpointer + `Command(resume=...)`，可暂停、检查点、恢复）
  https://docs.langchain.com/oss/python/langgraph/interrupts
- LangChain 博客：human-in-the-loop with interrupt（暂停半个图、检查点、人工编辑后从新检查点恢复）
  https://www.langchain.com/blog/making-it-easier-to-build-human-in-the-loop-agents-with-interrupt
- agent-workflow-sdk：`ctx.interrupt(payload)`、checkpoint revision、`app.resume(thread, value=...)`
  https://pypi.org/project/agent-workflow-sdk/0.6.2/
- Temporal 样例：human approval workflow 用 signal 批准、idempotent activity receipt dedup
  https://pypi.org/project/temporal-algenta/
- Temporal 提交：durable signal、迟到的 approval 被忽略、memory audit trail
  https://github.com/studiomeyer-io/temporal-memory-workflows/commit/4f922681dfd8356f8216075eef4d3bb32885a8bd
- mctl 设计：approval_ref 匹配 + superseded 列表 + `idempotency_key(intent, attempt)`
  https://github.com/mctlhq/mctl-gitops/blob/6115780786e536917442a72adbe5e52dcf3866a6/platform-gitops/agents-state/mctl-agents/proposals/issue-701-fix-devloop-reinvestigate-must-supersede/design.md
- AWS durable functions：checkpoint LLM 结果、挂起等人工、恢复不重复付费
  https://builder.aws.com/content/3CtxUEjict5O0EFgAiBi7bRF6g4/orchestrating-agentic-workflows-with-aws-lambda-durable-functions
- ai-dev-flow：每步人工确认、可中断可恢复、可审计
  https://pypi.org/project/ai-dev-flow/

## 3. 本地盘点

| 能力 | 现状 | 能否复用 |
| --- | --- | --- |
| 运行账本 | `dialogue_runs.json`（`DialogueRunRecord`）已有 run/status/checkpoints/artifacts/audit/ticket 指针 | 复用并扩展 `task` 字段作为唯一权威 |
| 审批 | `apr-*` 票据、args digest、`base_version`、单次消费 `pending→consumed/denied`、`TICKET_CONSUMED` 409 | 复用；`base_version` 改为内容哈希，票据绑定预览哈希与结果 id |
| 流式进度 | `saios_dialogue_stream_start/poll/stop`，stage/delta 事件 | 复用；每步一个 stage，任务卡由 run.task 渲染 |
| 幂等 | 发送接收台账 + `idempotencyKey`；票据单次消费 | 复用；结果 id 由 run 派生，写入前查同 id 内容 |
| 项目/作品归属 | `project_work_link_set`、`scoped_works_for_project`、`saios_video_project_save/list` | 复用；新工程写入后补 link |
| 视频工程 | `VideoProjectRecord{id,title,scriptText,shots,clips,updatedAt}`，无版本字段 | 扩展 `sourceProjectId/sourceWorkKey`；版本用内容哈希，不依赖秒级 `updatedAt` |
| Harness | `engine/harness` 有 checkpoint/restore/resume，但面向 harness-rs 的补丁流水线与工作区快照，运行在独立 runs 目录、由 harness-rs.exe 子进程执行 | 不接入：本任务是对话内创作任务，接入会造成两套账本；只借鉴「每步落盘、从首未完成步恢复」的设计 |
| DSH 参考 | `explame/deepseek-harness` 的会话输入机与 Host 交接：先确认接收再清草稿，运行状态由 Host 持有 | 借鉴「宿主是权威、客户端只渲染」；不引入其会话存储 |

**缺口**：运行记录没有逐步输出；没有任务级暂停/恢复/取消接口；没有预览哈希与源内容哈希；没有派生工程与来源关联；没有任务卡 UI；假上游没有拆镜/检查的确定性输出。

## 4. 采用方案

- **执行机制**：扩展现有 `dialogue_agent` 运行线程（不接 harness-rs）。新增 intent `script_pipeline`（仅当用户明确要求多个依赖步骤且绑定项目/作品/脚本非空），以串行步骤运行，每步结果写入 `run.task.steps[i].output`。
- **权威状态**：`DialogueRunRecord.task`（步骤、预览、检查、修订轮次、源哈希、结果工程 id）。run.status 仍用现有枚举 + 新增 `awaiting_confirmation`、`needs_attention`、`artifact_saved`（写入后核验前）、`artifact_verified`。
- **暂停点**：预览完成后生成票据（`save_script_revision`），票据 args 含 `previewHash`、`sourceHash`、`resultWorkId`；`base_version = sourceHash`；确认时重新计算并比对，不一致要求重新生成预览。
- **写入**：确认后派生新视频工程（稳定 id 由 run 派生），`scriptText = 预览的可读分镜稿`、`shots = 六镜结构`，补 `sourceProjectId/sourceWorkKey`；重读核验内容哈希；补作品归档；失败保留 `reconcile_pending` + 同 id 重试。
- **恢复**：`saios_dialogue_task_resume(runId)` 从首个未完成步骤继续；已暂停则返回预览；已保存返回产物。停止走 `stream_stop` + `task_cancel`，不写作品。
- **UI**：对话消息下的任务卡（目标、步骤、当前动作/耗时、预览、按钮），数据来自 run.task；刷新/重启后由 runs 列表恢复。

## 5. 验证方法

- Rust 单测：步骤推进/恢复、六镜结构校验、预览哈希、内容哈希版本、票据绑定、幂等。
- 确定性上游：扩展现有 `fake-chat-upstream.mjs` 返回六镜 JSON / 检查 JSON（含可修订、全通过、修订后仍失败三种夹具）。
- Web E2E：A/B 同名工程、成功链路、拒绝、停止、中断恢复、重复确认、源脚本并发修改。
- 真实模型：桌面走一次完整链路；发布版不验。


## 6. 落地结果（与选型的对应关系）

- **单账本**：任务状态写在 `DialogueRunRecord.task`（`dialogue_runs.json`），每个步骤的 `output`、状态与时间戳都在里面；恢复只读这一份，没有再建任务表。
- **暂停点**：预览完成后统一走现有 `DialogueApprovalTicket`，`argsDigest` 之外再绑 `previewHash`、`sourceHash`、`resultHash`、`resultWorkId`；`base_version` 用源工程内容哈希，不是秒级 `updatedAt`。
- **写入**：新增写工具 `save_script_revision`，在项目下派生新的视频工程（稳定 id 由 run 派生），写 `shots`（补齐视频工作室可识别的 VideoShot 字段）与可读六镜脚本，补 `sourceProjectId/sourceWorkKey/sourceHash`；写入后按字段逐项重读比对，不靠 JSON 序列化哈希判定相等。
- **恢复/对账**：`saios_dialogue_task_resume` 先查「同一结果 id 是否已存在且内容一致」，再决定推进或补齐；归档缺失只补 link、不重写作品。`saios_dialogue_task_cancel` 作废待确认票据，保证不写入。
- **UI**：任务卡从 run 读取步骤、预览与状态；按钮 停止任务 / 继续任务 / 保存为新版本 / 打开作品；预览里的六镜可展开。
- **失败重试上限**：拆镜/检查各最多 2 次模型尝试；自动修订最多 1 轮；失败保留已完成步骤，可从任务卡继续。
- **验收钩子**：`YC_TEST_FAIL_AFTER_WRITE`、`YC_TEST_FAIL_ARCHIVE` 仅在 debug 构建生效，用来确定性复现「写后记账失败」「归档失败」。


## 8. 中断识别与续跑去重（2026-11-21 第二轮）

### 8.1 问题

验收第 7.3 节验证的是「杀后端后直接调 API `task_resume`」。用户路径不同：在桌面/网页发起任务，执行者进程结束，重开同一会话时任务记录还写着 `running`，任务卡就继续显示「正在执行」，只给「停止任务」——没有恢复入口。

### 8.2 公开资料结论

- **必须有一个「执行者是否还活着」的信号**，不能靠界面多久没更新推断。Temporal 用 Activity Heartbeat + HeartbeatTimeout 检测 Worker 崩溃/卡死，并强调 HeartbeatTimeout 要短于执行超时（[Temporal 文档](https://docs.temporal.io/develop/ruby/activities/timeouts)、[Long-Running Activity](https://github.com/temporalio/documentation/blob/701f76fa4b997dcb23f8f9f3290d27ec4c8e3474/docs/design-patterns/long-running-activity.mdx)）。
- **租约/所有权是另一种实现**：持久执行运行时用 `lease_owner + status=running` 判断谁在跑，心跳失联后由清理器回收，写入时校验租约，失效就停（[persistent-agent-runtime 设计](https://github.com/shenjianan97/persistent-agent-runtime/blob/237b32d6b232232de61f3e4a14362377eccf534b/docs/design/PHASE1_DURABLE_EXECUTION.md)）。
- **恢复入口要做 CAS/原子抢占**：并发恢复用 compare-and-swap 守卫，避免两个请求同时推进同一运行（[Archon #1830](https://github.com/coleam00/Archon/pull/1830)）。
- **孤儿扫描要先登记 in-flight**，否则刚启动的运行会被误判为孤儿（[grain orchestrator](https://pkg.go.dev/github.com/ai-on-gke/grain/pkg/orchestrator)）。对应到我们：任务开始/续跑先登记执行者，再写/推进步骤，避免「刚启动就显示已中断」。

### 8.3 云章选型

- 云章桌面端与 `saios_server` 都是**单进程执行**。用一个进程内的执行者登记表就足以回答「现在有没有执行者」，比引入心跳文件/租约轻。
- 磁盘上的 `run.task.status` 仍是唯一权威；`interrupted` 是**读时视图**：`running` 且执行者不在 → `interrupted`，不把 running 改写成 interrupted 落盘，避免恢复后状态歧义。
- 续跑在 `dialogue_task_resume` 里先原子登记执行者（`TaskExecutorGuard::begin`），成功才起线程；第二个请求直接返回 `alreadyRunning`。`resume_script_pipeline` 接收预留的执行者，避免重复登记。
- 页面切回会话时从后端刷新线程/运行，不再用本地旧消息列表推断「没有回复」；当线程存在可继续的任务运行时，`上一条提问没有留下回复` 不再出现。
- 断点续跑补了「修订完成、复检中断」分支：只补复检，不重新修订、不改已完成步骤时间。

### 8.4 局限

- 跨进程（桌面端和 HTTP 后端同时打开同一份数据）执行者登记表彼此不可见；这需要心跳/租约文件，本轮未做，已在验收记录里列为未验证。
- 没有心跳超时：进程活着但线程永久卡住时仍显示运行中；这是「宁可不说中断」的保守选择。


## 9. 镜头数参数化（2026-11-21 第三轮）

### 9.1 公开资料

- **恢复必须带上运行参数**：一份针对 checkpoint/interrupt/resume 的机器可检查契约把「恢复」定义为从持久状态继续，并强调已完成步骤的结果、参数要在恢复时保持一致（[Resume Means Resume](https://arxivlens.com/paperview/details/resume-means-resume-a-machine-checked-conformance-contract-for-checkpoint-interrupt-and-resume-semantics-in-workflow-persistence-layers-3456-f91c795d)）。
- **结构化输出不能只靠 schema**：多家提供方的数组约束支持有限（往往只有 minItems 0/1），超出部分的 item 数要在解码后自己校验（[provider reference](https://raw.githubusercontent.com/ericrisco/rsc-harness/refs/heads/main/skills/structured-extraction/references/providers.md)）。
- **旧记录兼容靠版本标记/默认值**：durable-workflow 的版本管理说明默认值只补缺失参数、每个变更点记录版本标记，重放时复用已提交值（[Versioning](https://github.com/durable-workflow/durable-workflow.github.io/blob/23446c73b0173a392a5c53bbfce06da1a5d25072/docs/features/versioning.md)）；Temporal 的 `workflow.Version` 同样用于安全改变工作流定义（[API](https://pkg.go.dev/go.temporal.io/sdk/workflow#Version)）。

### 9.2 云章选型

- 数量作为**任务参数**持久化在 `DialogueTask.shotCount`，所有步骤只读这一份；不把数量塞进每个步骤的 output 里各自推进。
- 旧记录用 serde 默认值 `6` 兼容（字段缺失 = 历史六镜）；旧审批票据没有 `shotCount` 时按 6 兼容。
- 模型输出、连续性问题索引、保存写入都由后端按目标数量校验；模型只给内容，数量以任务参数为准。
- 支持范围 2–12：1 镜不构成拆镜；12 镜仍是单次任务可完成的规模（拆/检/修/复检各一次模型调用），与视频工作室任意条分镜轨道兼容。
- 提示词与 token 预算按数量缩放：8 镜在 2400 token 下被截断，实测后改为 `1200 + 320×N`，12 镜约 5040 token。


## 10. 小说单章一致性审校（2026-11-21 第四轮）

### 10.1 公开资料与可迁移做法

- **分类与证据**：ConStory-Bench 把长文一致性问题分成 5 类 19 个子类，其中 characterization 覆盖记忆矛盾、知识冲突、能力波动、被遗忘的能力；timeline & plot 覆盖绝对时间矛盾、时长错误、因果违背、被放弃的支线。配套的 ConStory-Checker 要求每条判断给出可核对的原文证据（[README](https://github.com/Picrew/ConStory-Bench)、[ACL 论文](https://aclanthology.org/2026.findings-acl.410/)）。
- **修订方法**：先诊断层级再决定改法，要求不改变章节主任务，避免给人物贴标签或整章重写（[webnovel-handbook 修订流程](https://github.com/miserylee/webnovel-handbook/blob/main/docs/feedback-revision/33-revision-rewrite-version-workflow.md)）。
- **版本与人工确认**：审查者提出修改、形成带标记的版本、作者接受后才合入，是文档协作的成熟做法（相关专利/协作编辑流程）；本项目直接映射到「预览 → 作者确认 → 章节版本记录」。

### 10.2 云章选型

- 不引入 ConStory-Bench 代码（许可、数据格式、Python 运行环境与接入成本都不划算），只采用它的**分类维度**和「判断必须带原文证据」的原则。
- 审校只使用已确认正史：状态空或 `confirmed` 的人物/时间线/世界规则；`pending`（待确认）和 `deprecated`（已废弃）不能作为确凿冲突依据。旧数据里空状态按历史语义视为已确认。
- 模型输出 `conflicts[]`，每条必须给 `excerpt`（本章原文，且只出现一次）和 `canonIds`（已确认条目 id）；应用校验引用真实存在、属于本章/本书，再分 `confirmed / needs_author / insufficient`。只有 `confirmed` 驱动自动修订。
- 修订只接受 `before`（本章唯一原文）→ `after` 的局部替换，代码检查不重叠后应用；不做整章重写，保留叙事视角与无关内容。
- 保存写入现有 `NovelRevision` 版本记录，**不改当前正文**；审批票据绑定目标书章、章节内容哈希和正史哈希，保存时再次校验，处理同秒编辑。
- 运行状态、步骤、恢复、票据、对账沿用视频任务的机制，仅新增 `kind=novel_chapter_review` 与小说专用保存工具。


## 11. 批量接入共用机制（2026-11-21 第五轮）

### 11.1 公开资料

- **类型化工具注册表**：工具名 → JSON Schema → handler 的注册表，调度前只校验一次、执行时信任同一份契约（[Tool Registry with Schema Validation](https://github.com/rohitg00/ai-engineering-from-scratch/blob/8afa245ebc2e8861480edf8c4911a2b6d9769688/phases/19-capstone-projects/21-tool-registry-schema-validation/docs/en.md)）。
- **人工审批绑定到具体调用**：审批必须对应同一个人、同一份规范化参数；任何参数变化都使旧审批失效；一次审批只执行一次（[HITL authorization patterns](https://securityboulevard.com/2026/08/human-in-the-loop-authorization-patterns-for-autonomous-agents/)、[Mastra HITL tools](https://github.com/mastra-ai/mastra/blob/33eaa293e28aa8cd86ad68e1eaf44b4929be818d/packages/core/src/tools/hitl.md)）。
- **幂等与审计**：写调用带幂等键，审批账本区分只读/已执行/已缓存结果，执行后分配审计事件（[tool-calling-agent 示例](https://github.com/alexcao11/ai-llm-automation-systems/blob/c3a750c498c4e88256f76c2f6c8f3f3348727b76/code-samples/tool-calling-agent/README.md)）。

### 11.2 云章现状与决定

- 云章已有同类机制：`tool_registry()` 的显式白名单 + JSON Schema 校验、`canonical_digest` 绑定参数、`DialogueApprovalTicket` 单次消费、幂等键台账、写后重读核验与对账。
- 批量接入不再引入第三方 agent/工具框架：各模块只需补一个 ToolSpec + `execute_write_tool` 分支 + 领域存储校验/重开，不重复实现审批与恢复。
- 每接入一个动作，必须同时具备：真实入口可调用、执行状态真实、产物在领域存储可重读、失败/并发/重复有对账路径。无界面阶段用隔离数据 + 确定性上游验证「发起 → 审批 → 存储重读」。
- 功能盘点与逐项状态见 [DIALOGUE-HUB-INTEGRATION-INVENTORY-2026-11-21.md](./DIALOGUE-HUB-INTEGRATION-INVENTORY-2026-11-21.md)。
