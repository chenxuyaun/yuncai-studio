# 云章 Creation ADE 基础底座架构规范（ADE Foundation Spec）

> 状态：✅ Phase 1–6（全部 8 大 Creation ADE 核心支柱）已落地并通过 Vitest TDD + 独立桌面端构建
> 定位：把云章从「单页大组件 AI 抽卡工具」升级为「内容创作领域的 Agentic Development Environment（Creation ADE）」，系统性吸收开源顶流 ADE（Orca / Zed ACP / T3 Code / Vibe Kanban / Paradev / Traycer / Emdash / Paseo / Warp）的 8 大核心工程模式。

---

## Problem Statement

当前云章短视频创作流在真实实操中暴露出 4 个结构性瓶颈：

1. **状态与 UI 强耦合**：创作核心状态散落在 2400+ 行的单页 React 组件里，缺少统一的领域契约与显式状态机，导致自动保存死循环、草稿互相覆盖、恢复状态不完整。
2. **缺少 Plan / Build 闸门**：用户点击生成后，系统黑盒跑完一整套流程，没有在「查证事实 → 完整定稿 → 景别蓝图」处停下来让创作者审校拍板；去 AI 味改写也看不到改前/改后对比（Diff），导致跑偏后白白浪费出图和渲染时间。
3. **能力引擎硬编码**：联网查证、撰稿、160 去 AI 味、出图、配音、视频渲染各自写死在页面或零散函数里，没有 BYOS（自带模型/本地服务）可插拔槽位，无法在 0 成本路线与付费高精度路线之间平滑切换。
4. **单线作业无看板视图**：「03 作品资产」目前只是静态历史卡片列表，无法像 Vibe Kanban 那样直观看到每条选题处于哪个阶段（待采编 / 待审稿 / 制作中 / 待发版），难以并行推进多条内容。

---

## Solution

将云章「选题 → 采编 → 资产 → 发布」统一收敛到一套 **Creation ADE 基础底座** 之上：

1. **底座 ① · 统一领域契约与状态机（`CreationTask`）**：所有页面共享同一份领域对象与合法状态流转规则，彻底剥离 UI 副作用。
2. **底座 ② · Plan / Build 强分离 + 文案去 AI 味 Diff 审校**：把「规划定稿（Plan）」与「资产生产（Build）」拆成两道清晰闸门，提供改前/改后高亮 Diff 对比，只有用户确认定稿后才解锁批量出图与后续制作。
3. **底座 ③ · BYOS 可插拔能力槽位（Provider Registry）**：用统一契约封装 5 个可替换槽位（`Search` / `Writer` / `Deslop` / `Media` / `VoiceAlign`），保留 0 成本默认实现并预留高精度扩展接口。
4. **底座 ④ · Creation Kanban 创作看板**：把「03 作品资产」升级为按阶段分列的创作看板，支持多选题并行流转、一眼识别卡点与一键回到对应阶段继续处理。

---

## User Stories

1. 作为创作者，我希望每条选题都有明确的生命周期阶段（待采编、待审稿、制作中、待发布、已发布），这样我随时知道哪条内容卡在哪一步，不会在草稿堆里迷路。
2. 作为创作者，我希望打开空白工作台时不会自动生成一堆空白演示草稿，这样我的作品列表始终干净且只包含我真正动过的项目。
3. 作为创作者，我希望在进入批量出图之前，系统先停在「Plan 审校闸门」，展示查证到的真实事实、宏观立意和完整口播正文，这样我可以先修正跑偏的观点，绝不白烧出图时间。
4. 作为创作者，我希望看到「大模型原稿」与「160 去 AI 味精修稿」的逐句 Diff 对比（标出删掉了哪些 AI 套话、改写了哪些句子），这样我能 3 秒判断改写质量并决定采用、微调还是撤回。
5. 作为创作者，我希望在批准定稿后，系统再严格按定稿正文拆解具备宏观景别弧线（航拍远景 / 城市全景 / 环境群像 / 意象空镜 / 人物近景）的分镜蓝图，这样画面不再全是单调大头照。
6. 作为创作者，我希望可以单独替换任意一个能力槽位（例如把去 AI 味槽位指向 160 服务器、本地模型或内置规则，或后续把语音槽位升级为带精准句级时间戳的对齐引擎），而不需要改动工作台主流程。
7. 作为创作者，我希望「03 作品资产」提供看板视图（按状态分列）和列表视图切换，这样我可以一次从「01 选题发现」挑 3–5 个热点加入待采编列，并行推进生产。
8. 作为创作者，我希望点击看板上任意一张任务卡片的「继续处理」，能直接恢复该任务的全部上下文（查证事实、原稿与精修稿、分镜图、成片预览），且刷新或重启客户端后不丢失任何已完成产物。
9. 作为创作者，我希望在任一网络槽位超时或离线时（如联网检索或 160 服务暂不可达），系统明确告知降级到了哪个备用槽位，而不是无限转圈卡死。
10. 作为创作者，我希望能够对同一条任务保留历史改稿与重绘版本，随时回退到更满意的一版。

---

## Implementation Decisions

### 1. 领域契约与状态机（底座 ①）

引入独立的领域模块 `creator-ade/contracts` 与 `creator-ade/task-machine`（纯 TypeScript，零 React/DOM 依赖，可在 Vitest 下毫秒级全覆盖测试）：

```ts
export type CreationStage =
  | "backlog"          // 待采编（刚从选题雷达加入）
  | "planning"         // 正在查证/撰稿/去AI味
  | "review_script"    // 【人工闸门 1】待审文稿（可看事实+Diff+手改，批准后解锁 Build）
  | "producing"        // Build 阶段（拆镜/出图/配音/合成）
  | "review_media"     // 【人工闸门 2】待审画面与成品
  | "ready_to_publish" // 待发版（已归档成品，准备进浏览器填表）
  | "published";       // 已发布复盘
```

- **合法状态流转由纯函数 `transitionTaskStage(task, nextStage)` 守卫**：例如未通过 `review_script` 定稿批准（`scriptApprovedAt` 为空）时，不允许直接进入 `ready_to_publish`；支持从 `producing` / `review_media` 安全退回 `review_script` 修改文章。
- **向下兼容旧草稿**：通过纯函数 `migrateLegacyDraftToTask(draft)` 把现有 `creator-flow-drafts.json` 自动映射为 `CreationTask`（已有成片 → `ready_to_publish`；已有分镜图 → `review_media`；仅有分镜文案 → `review_script`），零数据丢失。

### 2. Plan / Build 强分离与去 AI 味 Diff 引擎（底座 ②）

- 引入纯函数模块 `creator-ade/text-diff`：按中文分句/词块计算「原稿（`rawArticle`）」与「精修稿（`desloppedArticle`）」的增删改片段（`equal | removed | added`），同时统计被清除的 AI 套话命中数，供 UI 渲染简洁直观的左右/行内 Diff 审校卡。
- **Plan 闸门交互**：
  - 按钮明确拆分为 **「① 采编并生成审校稿（Plan）」**（查证 → 写原稿 → 160 去 AI 味 → 停在审校卡展示 Diff）与 **「② 批准定稿并拆镜（Build）」**（锁定正文 → 生成宏观景别分镜 → 解锁批量出图）。
  - 保留「一键全自动」快捷选项给熟练用户，但默认走 Plan → 审校 → Build 闸门。

### 3. BYOS 可插拔能力槽位（底座 ③）

引入 `creator-ade/provider-registry`，将 5 类能力抽象为统一接口与健康状态：

| 槽位 | 接口职责 | 当前默认实现（0 成本） | 后续可扩展实现 |
|---|---|---|---|
| `search` | 联网事实查证 | `web_search_creator`（头条 + 360 + Bing CN，8s 硬超时） | 本地知识库 / 垂直行业源 |
| `writer` | 宏观立意与口播撰稿 | 模型中心已配对话模型 | 任意 BYOS OpenAI 兼容模型 |
| `deslop` | 去 AI 味精修 | `172.168.10.160:18760`（Ollama / 未来切 `ronghua`）→ 降级内置规则 | 本地 GGUF / 自定义微调服务 |
| `media` | 分镜出图 / 可选动态 | 0 成本高清杂志动态图文（景别解绑） | Seedance 首尾帧 / 硅基 Wan2.2 / ComfyUI |
| `voiceAlign` | 口播配音与精准字幕对时 | 现有 TTS（暂记为估算对时） | **Phase 2**：Edge-TTS WordBoundary / FunASR 句级时间戳 |

### 4. Creation Kanban 创作看板（底座 ④）

- 在「03 作品资产」顶部新增 **「看板视图（Kanban）/ 卡片视图」** 切换（默认看板视图，按 4 个核心列分组：`待采编` / `待审稿` / `制作中` / `待发布 & 已发布`）。
- 每张卡片展示：阶段徽章、查证资料数、已出图进度、预计时长、最近更新时间，支持一键推进阶段或点击「进入该阶段继续处理」。
- 「01 选题发现」新增 **「加入待采编看板」** 按钮，允许一次批量收集多条热点而不必立刻打断当前创作。

---

## Testing Decisions

遵循「只测外部行为与高层接缝（Seam），不测 React 内部实现细节」原则：

1. **接缝 1 · 任务状态机与旧草稿迁移（`task-machine.test.ts`）**：
   - 验证合法/非法状态流转守卫、退回改稿、定稿批准标记、`migrateLegacyDraftToTask` 对各类真实历史草稿的确定性映射，以及空白未改动演示草稿被过滤不入库。
2. **接缝 2 · 中文去 AI 味 Diff 引擎（`text-diff.test.ts`）**：
   - 验证中文长句在删掉 AI 套话（如「的背后是」「情绪出口」「建议收藏」）后，能稳定输出准确的 `removed` / `added` / `equal` 片段与套话清除计数，且拼接 `equal + added` 严格还原新稿。
3. **接缝 3 · BYOS Provider 槽位降级（`provider-registry.test.ts`）**：
   - 验证主槽位超时或抛错时，注册表确定性切到备用槽位并如实返回降级原因，绝不静默卡死或吞错。
4. **接缝 4 · Kanban 分列与状态筛选（`kanban-model.test.ts`）**：
   - 验证多条 `CreationTask` 按 4 列正确分组、按更新时间排序、以及批量从选题加入 `backlog` 列的行为。

沿用仓库现有 Vitest 单测体系（参考 `apps/studio/src/redesign/creator-flow/creator-flow.test.ts`）。

---

## Out of Scope

为保证地基先搭稳、不发散范围，本阶段**明确不做**：

1. **视频生成与音画精确对齐修复**（Seedance 首尾帧接入、Edge-TTS WordBoundary / FunASR 句级时间戳对齐）：已登记在 `voiceAlign` 与 `media` 槽位契约中，留待基础底座验收完成后作为 Phase 2 独立专项落地。
2. **远程多端同步 / 手机端 App**（T3 Code / Happy 风格）：当前聚焦 Windows 桌面端单机 + 内网 160 服务闭环。
3. **全自动平台发布（绕过人工确认）**：继续严格遵守「安全第一」红线，发版前强制人工核对。

---

## Further Notes

- 实施节奏分 2 个独立可验收里程碑：
- **Milestone 1（底座 ① + 底座 ②）**：`contracts` + `task-machine` + `text-diff` + 创作工坊 Plan/Build 闸门与 Diff 审校面板（✅ 已落地）。
- **Milestone 2（底座 ③ + 底座 ④）**：`provider-registry` BYOS 槽位抽象 + 「03 作品资产」Creation Kanban 看板 + 「01 选题发现」一键入看板（✅ 已落地）。
- **Phase 2–4（精确对时 + BYOS 热配 + 批量采编 + 复盘闭环）**：逐镜 TTS + `ffprobe` 0ms 音画精确对时、BYOS 160 地址热配、看板选题池批量采编（支持停止与异常隔离）与发布后真实数据复盘汇总（✅ 已落地）。
- **Phase 5–6（底座 ⑤–⑧：补齐开源 ADE 其余 4 大核心支柱）**：
  - **⑤ 版本快照与一键回滚（Checkpoints）**（借鉴 T3 Code / Warp / Paradev）：`checkpoint-store.ts`，在采编/去 AI 味/定稿拆镜/手动保存/回滚前自动留档，支持零风险一键回滚。
  - **⑥ 结构化执行轨迹（Trace Timeline）**（借鉴 Zed ACP / T3 Code / Paseo）：`trace-log.ts` + `AdeWorkspaceToolbar.tsx`，记录每次查证/撰稿/去 AI 味/拆镜的真实槽位、耗时与降级原因。
  - **⑦ 频道人设宪法（`CREATOR_RULES`）**（借鉴 Traycer `AGENTS.md` / Paradev Workspace Rules）：`channel-rules.ts`，3 套内置频道模板 + 自定义受众/口吻/开头纪律/禁用词，自动注入撰稿与合规扫描。
  - **⑧ 实时 4 维自动质检（Script Critic）**（借鉴 Traycer Agent Peer-Review / Vibe Kanban Inline Review）：`script-critic.ts`，零额外 API 成本，从「3 秒钩子 / 去 AI 味 / 事实密度 / 合规安全」实时打分并给出改稿建议。
