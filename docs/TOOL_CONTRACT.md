# 云章统一工具契约与 MCP 边界适配设计（TOOL_CONTRACT）

> 状态：设计草案（阶段 G，仅文档，未改代码）  
> 基线分支：`refactor/dialogue-agent-split`（已完成阶段 0007–0009、D、E1）  
> 关联文档：[CRATE_SPLIT.md](./CRATE_SPLIT.md)、[COMMAND_TABLE.md](./COMMAND_TABLE.md)、[STORAGE_SQLITE.md](./STORAGE_SQLITE.md)

---

## 1. 现状和问题

当前仓库中存在**两套彼此割裂的工具体系**，均位于 `apps/studio/src-tauri/src/`，尚未抽象出统一的运行时契约与外部协议边界。

### 1.1 现状盘点（基于当前代码核实）

#### 体系 A：对话智能体工具（`dialogue_agent/`）

| 维度 | 当前实现 | 代码位置 |
|---|---|---|
| 声明清单（唯一事实源） | `tool_registry.json`（`include_str!` + `OnceLock<Vec<ToolSpec>>`），共 **51** 个工具 | `dialogue_agent/registry.rs:10-27`、`tool_registry.json` |
| 执行器分类 | `ToolExecutor`：`Readonly`（**7** 个）、`Write`（**43** 个）、`Handoff`（**1** 个：`handoff_to_bot`） | `dialogue_agent/types.rs:75-141` |
| 审批与可取消标注 | `requiresApproval: true` **43** 个、`false` **8** 个；`cancellable: true` **44** 个、`false` **7** 个 | `tool_registry.json` |
| 只读分发 | `READONLY_HANDLERS` 静态函数表（7 项），签名 `fn(&Path, &Value, &str) -> Result<(Value, Vec<DialogueCitation>), String>` | `dialogue_agent/readonly_tools.rs:1013-1065` |
| 写工具分发 | `WRITE_HANDLERS` 静态函数表（43 项，覆盖 10 个子模块），签名 `fn(Option<&crate::AppState>, &Path, &DialogueApprovalTicket) -> Result<WriteToolOutcome, String>` | `dialogue_agent/write_tools.rs:272-389` |
| 一致性守卫 | `catalog_tests` 校验 `tool_registry()`、`WRITE_HANDLERS`、`READONLY_HANDLERS`、`SKIP_WORK_VERSION_CHECK` 对齐 | `dialogue_agent/write_tools.rs:430-540` |
| 参数校验 | `validate_tool_args` 拒绝未声明字段，校验必填项、字符串长度/枚举、非负整数边界 | `dialogue_agent/registry.rs:29-115` |
| 票据构建（Preview） | 分散在 8 处直接构造 `DialogueApprovalTicket`（`mod.rs:2341`、`pipelines.rs:1331,2425`、`run_lifecycle.rs:1254`、`send_prepared/{character_card,cross_studio,execute_task,project_memory}.rs`） | `dialogue_agent/` 多文件 |
| 幂等与对账 | 请求台账 `dialogue_idempotency.json`（7 天 TTL）、运行与票据 `dialogue_runs.json`、4 处手工 `ensure_no_external_job`、`run_lifecycle.rs` 中的 `reconcile_task_saved` / `dialogue_reconcile_runs_with_app` / `dialogue_cancel_run_with_app` | `types.rs:368-442`、`write_tools.rs:125-136`、`run_lifecycle.rs:101-1210` |
| Bot 权限过滤 | `saios_store::agent_bot_allows_dialogue_tool` 在意图规划与执行入口双重校验 | `saios_store.rs:3323`、`readonly_tools.rs:643,1882`、`write_tools.rs:400` |

#### 体系 B：DSH 工作区工具与 MCP 治理（`dsh_bridge.rs` + `saios_store.rs`）

| 维度 | 当前实现 | 代码位置 |
|---|---|---|
| DSH 工具清单 | `dsh_tool_registry(root)` 每次拉起 `harness_rs::dsh::Runtime::start_guarded`（`initialize` 超时 20s），从运行时事件中筛选硬编码白名单 4 个工具（`read`、`read_image`、`write`、`edit`） | `dsh_bridge.rs:3128-3164` |
| MCP 策略与观测 | `saios/mcp-policies.json`（`McpPolicyFile { disabled_tools: BTreeSet<String> }`），通过 `with_json_lock` 读写；`mcp_governance_state` 聚合 DSH 的 `tool-normalizer-summary.json` / `tool-normalizer-events.jsonl` 与引擎审计数据 | `dsh_bridge.rs:3187-3394`、`saios_store.rs:3823-3824` |
| 风险分类 | `classify_tool(name)` 靠工具名子串硬匹配（`pwsh`/`write`/`web`/`memory`/`agent`/默认 `read`）估算风险等级 | `dsh_bridge.rs:3197-3222` |
| MCP 协议栈 | 全 workspace 检索 `rmcp` / `modelcontextprotocol` 为 **0 处**：当前并无真正的 MCP Server 或 MCP Client 实现 | 全仓库 `Cargo.toml` |

### 1.2 核心问题

1. **Preview（预览构票）与 Execute（落盘执行）物理割裂**：
   - 生成审批卡片（`diff_preview`、`target_summary`、`args_payload`、`base_version`、`estimated_cost`）的逻辑散落在 `send_prepared/`、`pipelines.rs`、`mod.rs`、`run_lifecycle.rs` 共 8 处，与 `write_tools/*.rs` 执行体完全分离。
   - 每新增一个写工具必须同步修改至少 4 个位置（`tool_registry.json`、某 `send_prepared/*.rs`、`write_tools/*.rs`、`WRITE_HANDLERS`，有时还要改 `SKIP_WORK_VERSION_CHECK`），预览文案、参数键名、成本估算极易与执行期漂移。

2. **副作用分级过粗，策略靠硬编码列表补丁维持**：
   - `ToolSpec` 只有布尔型的 `read_only` / `requires_approval` / `cancellable`，而 `cost_hint` 是非结构化自由文本——51 个工具中竟有 **23 种不同中文描述**（如 `"免费 / 本地工程写入"`、`"本地写入（需用户确认）"`、`"按生图模型配额计费 / 异步 Worker 任务"` 等）。
   - `write_tools.rs:257-269` 不得不维护一个 11 项硬编码例外列表 `SKIP_WORK_VERSION_CHECK` 来跳过整部作品 `updatedAt` 版本校验；4 个计费生图工具（`generate_character_image`、`generate_comic_panel_image`、`edit_design_image_region`、`submit_image_generation_task`）则各自在函数体内手工调用 `ensure_no_external_job(root, ticket)?`。

3. **对账与取消逻辑耦合到具体工作室存储**：
   - `run_lifecycle.rs::dialogue_reconcile_runs_with_app`（995–1210 行）直接读取 `AppState` 的 `query_jobs_of`、`jobs-ledger.json`、`design_db::list_kernel_runs` 和 `harness_run_dir`；`reconcile_task_saved`（101–334 行）硬编码识别 `novel_chapter_review` 与脚本六镜任务。
   - 每增加一类异步外部任务（例如视频云端渲染、音乐外部生成、远端 MCP 长耗时调用），都要继续膨胀中心 `if / else if` 分支。

4. **`Option<&crate::AppState>` 桌面壳类型侵入工具签名**：
   - 43 个 `WRITE_HANDLERS` 全部被迫接收 `Option<&crate::AppState>`，但实际只有 4 个异步出图工具通过 `AppState` 向后台 Worker 提交任务。这直接阻止 `dialogue_agent` 抽离为不依赖 `tauri` 的 `yz-agent` 领域 crate（见 [CRATE_SPLIT.md](./CRATE_SPLIT.md)）。

5. **外部生态与 DSH 游离于统一工具契约之外**：
   - 外部 Agent（Claude Code、Cursor、Codex 等）无法通过标准 MCP 协议安全访问云章的 51 个创作能力；云章也无法挂载第三方 MCP Server 并复用自身的审批、幂等与审计基础设施。
   - DSH 工具清单依赖冷启子进程探测且仅做名字白名单，MCP 治理面板靠子串猜测风险而非读取强类型副作用声明。

---

## 2. 目标设计

### 2.1 分层架构总览

```text
+--------------------+    +--------------------+    +--------------------+
| 对话智能体编排器    |    | Tauri / HTTP RPC   |    | 外部 MCP Client    |
| (dialogue_agent)   |    | (COMMAND_TABLE)    |    | (Claude/Cursor 等) |
+---------+----------+    +---------+----------+    +---------+----------+
          |                         |                         |
          |                         |               +---------v----------+
          |                         |               | McpServerAdapter   |
          |                         |               | (rmcp, feature=mcp)|
          +------------+------------+---------------+--------------------+
                       |
                       v
          +--------------------------------------------------+
          |              ToolRuntime（唯一执行门禁）           |
          |  1. 注册表 + Bot/MCP 策略拦截                     |
          |  2. Schema 强校验（拒未声明字段）                  |
          |  3. 幂等键查询 / 预占位 / 防重提交                 |
          |  4. Preview 构票 + 单次作用域审批签发/原子消费     |
          |  5. 乐观锁校验（按 SideEffect.lock 驱动）          |
          |  6. Execute + 写后 reopenable 自动核验             |
          |  7. 统一审计 + 路由 reconcile / cancel             |
          +--------+-------------------+-------------------+
                   |                   |                   |
                   v                   v                   v
        +------------------+ +------------------+ +------------------+
        | 内置领域 Tool     | | DshWorkspaceTool | | RemoteMcpTool    |
        | (51 个创作工具)   | | (read/write/edit)| | (rmcp Client)    |
        +------------------+ +------------------+ +------------------+
                   |
                   v
        +--------------------------------------------------+
        | 抽象端口：StoragePort + ExternalJobPort           |
        | （桌面壳由 AppState 注入；测试/无头用内存 stub）   |
        +--------------------------------------------------+
```

### 2.2 核心契约：`SideEffect` 与 `Tool` Trait

契约类型定义在无 `tauri` 依赖的 `yz-core`（或前期放在 `dialogue_agent/contract.rs` 过渡）：

```rust
/// 乐观锁策略：取代硬编码 `SKIP_WORK_VERSION_CHECK` 数组。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LockStrategy {
    /// 校验整部作品的 `version_token`（默认写工具行为）
    WorkVersion,
    /// 工具自行在 preview/execute 中用对象级内容哈希（如章节 hash + 正史 hash）校验
    ContentHash,
    /// 新建作品、跨作品生成或记忆增删，无需前置版本基线
    None,
}

/// 强类型副作用分级：决定审批、幂等、锁、取消、对账与 MCP 暴露策略。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SideEffect {
    /// 纯只读探测：免审批、无锁、无幂等写账本（7 个只读工具）
    ReadOnly,
    /// 本地新建草稿/记忆/跨媒介派生：单次审批、LockStrategy::None
    LocalCreate,
    /// 本地修改既有作品：单次审批、按 lock 执行前置与执行期双重冲突检查
    LocalMutate { lock: LockStrategy },
    /// 本地重计算导出（FFmpeg 渲染 / WAV 导出 / PNG 导出）：单次审批、可取消
    LocalCompute { cancellable: bool },
    /// 外部计费或异步 Worker 任务（4 个出图工具、未来视频/音频云生成）：
    /// 强制单次审批 + 强幂等拦截（防重复扣费）+ 必须实现 reconcile()
    ExternalPaid {
        cost_tier: CostTier,
        cancellable: bool,
    },
    /// 单跳 Bot 委派（handoff_to_bot）：受 max_depth=1 与 Bot 白名单约束，不进审批票据流
    DelegatedHandoff { max_depth: u8 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CostTier {
    Low,    // 文本模型轻量调用
    Medium, // 单次出图 / 局部重绘
    High,   // 视频生成 / 批量多图
}
```

#### 51 个现有工具到 `SideEffect` 的映射核查

| `SideEffect` 分级 | 数量 | 典型现有工具（均来自 `tool_registry.json`） | 取代的旧硬编码 |
|---|---:|---|---|
| `ReadOnly` | 7 | `locate_work_object`, `search_project_materials`, `inspect_work_summary`, `list_project_characters_assets`, `check_task_status`, `verify_work_reopenable`, `list_project_memory` | `ToolExecutor::Readonly` |
| `LocalCreate` | 10 | `create_character_card`, `confirm_project_memory`, `forget_project_memory`, `create_comic_from_novel`, `create_comic_from_character`, `create_video_from_image`, `create_design_from_image`, `create_video_from_character`, `create_drawing_from_image`, `apply_completed_image_results` | `SKIP_WORK_VERSION_CHECK` 中 10 项 |
| `LocalMutate { ContentHash }` | 1 | `save_novel_revision` | `SKIP_WORK_VERSION_CHECK` 第 11 项 |
| `LocalMutate { WorkVersion }` | 22 | `save_script_revision`, `continue_novel_chapter`, `rewrite_novel_selection`, `update_comic_panel`, `add_design_shape_node`, `update_video_shots`, `update_music_section` 等 | 默认版本校验分支 |
| `LocalCompute { cancellable: true }` | 6 | `export_comic_pages`, `export_design_png`, `render_drawing_animation`, `render_video_project`, `create_autocut_project`, `export_music_wav`（含 `create_local_motion_project` 归入此类或 `LocalCreate`，迁移前按实现逐项确认） | 自由文本 `costHint` 中的本地 ffmpeg/音频/渲染 |
| `ExternalPaid { Medium, true }` | 4 | `generate_character_image`, `generate_comic_panel_image`, `edit_design_image_region`, `submit_image_generation_task` | 4 处手工 `ensure_no_external_job` + 集中对账 |
| `DelegatedHandoff { max_depth: 1 }` | 1 | `handoff_to_bot` | `ToolExecutor::Handoff` + `handoff_depth == 0` |

#### `Tool` Trait 定义

```rust
pub trait Tool: Send + Sync {
    /// 静态元信息（与 tool_registry.json / MCP schema 一一对应）。
    fn spec(&self) -> &ToolSpec;

    /// 强类型副作用分级（默认可从 spec 推导，亦可覆写）。
    fn side_effect(&self) -> SideEffect;

    /// 只读预演：读取当前作品状态、生成 diff_preview / target_summary / base_version / cost 估算。
    /// 严禁任何落盘写入或外部计费请求；ReadOnly 工具可直接返回轻量 Preview。
    fn preview(&self, ctx: &ToolContext<'_>, args: &Value) -> Result<ToolPreview, ToolError>;

    /// 正式执行：仅在 ToolRuntime 完成权限、Schema、幂等、审批与版本校验后调用。
    /// `ApprovedCall` 是仅由 ToolRuntime 构造的凭证类型，编译期防止绕过审批直调。
    fn execute(&self, ctx: &ToolContext<'_>, call: ApprovedCall<'_>) -> Result<ToolOutcome, ToolError>;

    /// 异步外部任务状态对账（进程重启 / 手动对账 / 取消后调用）。
    /// 同步本地工具使用默认实现（NotApplicable）；ExternalPaid 工具必须实现。
    fn reconcile(
        &self,
        _ctx: &ToolContext<'_>,
        _run: &ExternalRunRef,
    ) -> Result<ReconcileOutcome, ToolError> {
        Ok(ReconcileOutcome::NotApplicable)
    }

    /// 异步外部任务取消钩子（cancellable == true 的长任务实现）。
    fn cancel(
        &self,
        _ctx: &ToolContext<'_>,
        _run: &ExternalRunRef,
    ) -> Result<CancelOutcome, ToolError> {
        Ok(CancelOutcome::Unsupported)
    }
}
```

> 关键设计亮点：**`ApprovedCall<'_>` 的字段与构造器设为 `ToolRuntime` 模块私有**。这意味着任何业务模块、RPC 处理器或 MCP 适配器都无法凭空构造 `ApprovedCall` 去直接调用 `tool.execute(...)`，从类型系统层面堵死绕过审批与幂等检查的可能。

### 2.3 抽象端口（解除 `AppState` 依赖）

用最小端口 trait 取代 `Option<&crate::AppState>`：

```rust
pub trait ExternalJobPort: Send + Sync {
    fn submit_image_job(&self, req: ImageJobSubmitReq) -> Result<String, String>;
    fn query_jobs(&self, job_ids: &[String]) -> Result<Vec<ExternalJobSnapshot>, String>;
    fn cancel_job(&self, job_id: &str) -> Result<(), String>;
}

pub struct ToolContext<'a> {
    pub data_root: &'a Path,
    pub jobs: Option<&'a dyn ExternalJobPort>,
    pub caller: CallerIdentity,
    pub project_id: Option<&'a str>,
    pub work_key: Option<&'a str>,
}
```

- 桌面运行时：`AppState` 实现 `ExternalJobPort`（薄包装现有 `submit_image_job_of` / `query_jobs_of` / `cancel_job_of`）。
- 无头 HTTP 服务 / 单元测试 / 独立 `yz-agent` crate：传入 `None` 或确定性 `StubJobPort`，完全不引入 `tauri`。

### 2.4 统一运行时 `ToolRuntime`

`ToolRuntime` 接管目前分散在 `readonly_tools.rs`、`write_tools.rs`、`send_prepared/*.rs` 和 `run_lifecycle.rs` 中的所有横切门禁：

1. **工具解析与策略门禁**：
   - 先查注册表，再查 `mcp-policies.json` 的 `disabled_tools`（统一覆盖内置工具、DSH 工具与远端 MCP 工具），再按 `CallerIdentity` 检查 Bot 工具白名单（`agent_bot_allows_dialogue_tool`）或 MCP 客户端作用域。
2. **输入 Schema 强校验**：
   - 统一执行 `validate_tool_args(tool.spec(), args)`（零未声明字段注入），并扩展支持 `boolean` / `array` / `object` 子 schema 校验（当前只校验 `string` 和 `integer`）。
3. **统一幂等保护**：
   - **请求级幂等**：保留 7 天 TTL 请求台账（`thread_id + idempotency_key -> run_id`），迁移到 SQLite 后落入 `tool_idempotency` 表并用 `UNIQUE` 约束消除并发竞态。
   - **副作用级幂等**：凡 `SideEffect::ExternalPaid`，运行时在调用 `execute()` 前检查该 `run_id` / `ticket_id` 是否已绑定 `external_job_id` 或处于 `submitting` 状态，替代 4 处手工 `ensure_no_external_job`，并将原先的「提交后回写失败告警」收口到同一状态机。
4. **统一 Preview 与单次作用域票据**：
   - `ToolRuntime::prepare(ctx, tool_name, args)` 调用 `tool.preview(ctx, args)`，由运行时统一填充 `ticket_id`、`args_digest = canonical_digest(args)`、`created_at`、`expires_at`、`status = "pending"` 并持久化，消除 8 处手写 `DialogueApprovalTicket { ... }` 样板。
5. **原子审批消费与乐观锁双检**：
   - `ToolRuntime::approve_and_execute(ctx, ticket_id, decision)` 在锁/事务内完成：票据未过期校验 → `pending -> consumed` 原子跃迁（防双击重放）→ 若 `SideEffect::LocalMutate { lock: WorkVersion }` 则自动核验 `current_work_version == ticket.base_version` → 签发 `ApprovedCall` 调用 `tool.execute(...)`。
6. **写后自动可重开核验**：
   - `ToolOutcome` 携带 `reopen_target: Option<ReopenTarget>`，运行时统一调用 `verify_work_reopenable_impl` 构造 `DialogueArtifactRef`（`saved = true, reopenable = true`），取代 36 处工具尾部重复调用 `reopened_outcome`。
7. **统一对账与取消分发**：
   - `ToolRuntime::reconcile_run(ctx, run)` 按 `run.tool_name`（或 `ticket.tool_name`）找到对应 `Tool` 并调用 `tool.reconcile(ctx, &ext_ref)`；取消时若 `SideEffect` 为异步可取消任务则进入 `cancel_requested` 并调用 `tool.cancel(...)`，之后自动触发一次 `reconcile`。

### 2.5 MCP 边界适配层（基于官方 Rust SDK `rmcp`）

MCP 适配层作为独立模块（未来归入 `yz-api` 或独立 `yz-mcp` crate），受 Cargo feature `mcp` 控制，默认编译关闭以零成本保持桌面端最小体积，按需开启。

#### 2.5.1 入站适配：将云章工具暴露为 MCP Server

- **传输模式**：
  - `stdio` 模式（供 Claude Code、Cursor、Codex 等本机宿主以子进程拉起，无需端口）；
  - 可选 `Streamable HTTP` 模式（仅绑定 `127.0.0.1`，强制校验 `X-Yuncai-Token`，复用 `vite.config.ts` / `http_bridge.rs` 现有令牌机制）。
- **工具投影（`tools/list`）**：
  - 由 `ToolRuntime` 动态生成 `rmcp::model::Tool` 列表，**跳过** `mcp-policies.json` 中禁用的工具以及 `DelegatedHandoff` 工具（除非显式开启）。
  - 自动填充 MCP 2025-03-26 `ToolAnnotations`：
    - `ReadOnly` → `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`
    - `LocalCreate` / `LocalMutate` / `LocalCompute` → `readOnlyHint: false, destructiveHint: false, openWorldHint: false`
    - `ExternalPaid` → `readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true`
- **调用安全协议（`tools/call` — 严禁绕过审批）**：
  - `SideEffect::ReadOnly`：直接经 `ToolRuntime::invoke_readonly` 执行，返回 JSON 文本与引用列表。
  - `SideEffect::LocalCreate | LocalMutate | LocalCompute | ExternalPaid`：
    - **默认两阶段安全流**：外部 MCP 客户端首次调用仅执行 `ToolRuntime::prepare(...)`，返回结构化 `awaiting_approval` 结果（含 `ticketId`、`diffPreview`、`estimatedCost`、`expiresAt`），同时通过桌面端事件推送审批卡片；用户在云章界面确认后（或客户端在用户已批准的审批流中携带一次性 `approvalTicketId` 再次调用 `yuncai_confirm_ticket` / MCP `elicitation` 确认），`ToolRuntime` 才放行 `execute()`。
    - 严禁提供「全局免审批开关」给外部未授信 MCP 客户端；仅允许在项目级显式白名单下对无费用 `LocalCreate` 草稿配置会话级授权（默认关闭）。

#### 2.5.2 出站适配：将外部 MCP Server 接入 `ToolRuntime`

- 新增 `McpServerRegistry`（配置落盘于 `saios/mcp-servers.json`，后续迁入 SQLite），记录外部 MCP Server 的 `server_id`、启动方式（`stdio` 命令白名单 / HTTPS URL）、超时与默认权限策略。
- 使用 `rmcp` 客户端连接外部 Server，将其 `tools/list` 包装为 `RemoteMcpTool`（实现 `Tool` trait）：
  - 工具命名空间固定为 `mcp::<server_id>::<remote_tool_name>`，绝不与 51 个内置工具重名。
  - 副作用分级：默认按 `SideEffect::ExternalPaid { cost_tier: CostTier::Low, cancellable: false }` 处理（必须经用户审批）；仅当远端 `ToolAnnotations.readOnlyHint == Some(true)` **且**本地 `mcp-policies.json` 显式信任该 Server 只读标注时，才降级为 `SideEffect::ReadOnly`。
  - 所有调用自动接入 `ToolRuntime` 审计日志与 `tool-normalizer` 统计，彻底取代 `dsh_bridge.rs::classify_tool` 的字符串猜测逻辑。
- DSH 现有 4 个工作区工具（`read`, `read_image`, `write`, `edit`）同样封装为 `DshWorkspaceTool`，直接用静态声明而非冷启 20 秒子进程查注册表，并纳入同一套 `SideEffect`（`read`/`read_image` 为 `ReadOnly`，`write`/`edit` 为 `LocalMutate { WorkVersion }`）。

---

## 3. 分阶段迁移步骤（每一步都能单独回退）

| 阶段 | 目标与改动范围 | 兼容性保证 | 单独回退方式 |
|---|---|---|---|
| **T0：引入契约类型与 `ExternalJobPort`** | 在 `dialogue_agent/contract.rs` 新增 `SideEffect`、`LockStrategy`、`ToolPreview`、`ToolOutcome`、`ApprovedCall`、`ExternalJobPort`、`Tool` trait；`AppState` 实现 `ExternalJobPort`。不改现有分发路径。 | 纯增量代码，0 行为变化。 | `git revert` 单提交即可，零残留。 |
| **T1：`tool_registry.json` 补齐强类型 `sideEffect`** | 为 51 个工具补齐 `sideEffect` 字段（保留原 `readOnly` / `requiresApproval` / `costHint` 供前端兼容），在 `catalog_tests` 中断言 `sideEffect` 与 `executor`、`SKIP_WORK_VERSION_CHECK`、4 个计费工具严格一致。 | 仅增 JSON 字段 + serde 反序列化兼容，前端无感知。 | 回退 `tool_registry.json` 与 `types.rs` 即可。 |
| **T2：搭建 `ToolRuntime` 并先迁 7 个只读工具** | 实现 `ToolRuntime`（策略检查 + Schema 校验 + 审计），将 `READONLY_HANDLERS` 7 个工具包装为 `Tool` 实现并切流到 `ToolRuntime::invoke_readonly`；旧 `execute_readonly_tool` 退化为薄转发。 | 报错文案、引用结构、Bot 白名单行为与原版逐字一致；75+ `dialogue_agent` 测试全绿。 | 将 `execute_readonly_tool` 转发切回原 `READONLY_HANDLERS`。 |
| **T3：按工作室分批迁移 43 个写工具（每批 1–2 个子模块）** | 按 `write_tools/` 的 10 个子模块逐批将 `preview`（从 `send_prepared/*` 抽出）与 `execute`（去掉 `Option<&AppState>` 改用 `ToolContext.jobs`）收敛进各 `Tool` struct；收口 `SKIP_WORK_VERSION_CHECK` 与 4 处 `ensure_no_external_job` 到 `ToolRuntime`；`ExternalPaid` 4 个工具实现 `reconcile` / `cancel`。 | 迁移期间 `ToolRuntime` 支持查新表后回退旧 `WRITE_HANDLERS`，可逐个工具灰度；所有审批文案、落盘 JSON、版本冲突错误逐字不变。 | 每个子模块单独提交，任一子模块异常只需 revert 该提交并回退到 `WRITE_HANDLERS`。 |
| **T4：收编 `run_lifecycle` 对账与 DSH 4 工具** | `dialogue_reconcile_runs_with_app` 与 `dialogue_cancel_run_with_app` 改由 `ToolRuntime::reconcile_run` / `cancel_run` 路由；封装 `DshWorkspaceTool` 接入 `ToolRuntime`，保留 `dsh_tool_registry` 返回字段兼容。 | 存量 `dialogue_runs.json` 记录按 `ticket.tool_name` 自动路由，历史记录无 `tool_name` 时走 legacy fallback。 | 开关切回 `run_lifecycle.rs` 旧对账分支；`dsh_tool_registry` 独立回退。 |
| **T5：引入 `rmcp` 边界适配层（feature `mcp`）** | 在 `Cargo.toml` 添加可选依赖 `rmcp`（仅 `mcp` feature 启用）；实现入站 `McpServerAdapter`（`stdio` 优先，两阶段审批防绕过）与出站 `RemoteMcpTool`；MCP 治理页优先展示强类型 `SideEffect`，无注册时再回退 `classify_tool`。 | 默认构建不启用 `mcp` feature，安装包体积与启动耗时零变化；启用后需用户显式开启。 | 关闭 `mcp` feature 或 revert T5 提交，不影响核心创作功能。 |

---

## 4. 风险和回滚方案

| 风险 | 触发场景与影响 | 防护措施与回滚方案 |
|---|---|---|
| **审批报错文案或 diff 预览漂移** | 将 `send_prepared/*` 的构票逻辑迁入 `Tool::preview` 时，误改提示文案、字段名或错误前缀（19 种参数前缀），破坏前端卡片展示或单测断言 | 迁移前补齐黄金快照测试（对标阶段 C0/E2 做法），对比迁移前后 `DialogueApprovalTicket` 序列化 JSON；发现差异立即 revert 对应子模块提交 |
| **双轨过渡期遗漏工具或重复登记** | T3 分批迁移期间，某工具同时存在于新 `ToolRuntime` 与旧 `WRITE_HANDLERS`，或两侧漏登 | 在 `catalog_tests` 中强制断言：`new_tools ∪ legacy_write_handlers == registered(Write)` 且 `new_tools ∩ legacy_write_handlers == ∅`，编译测试期即时拦住 |
| **异步外部任务对账回归导致重复生图扣费** | 4 个 `ExternalPaid` 工具切换为 `Tool::reconcile` 后，未能识别旧版 `dialogue_runs.json`（无 `tool_name` 或旧状态名 `reconcile_pending`） | 保留旧记录兜底路由（仅在 `tool_name` 缺失时回落 `jobs-ledger.json`）；补齐「提交成功→落盘崩溃→重启对账→再次点击不重提」端到端回归测试；异常时直接 revert T4 |
| **外部 MCP 客户端绕过审批直接修改用户作品或消耗配额** | 恶意或失控的外部 Agent 直接调用写工具 `tools/call` | `ApprovedCall` 类型系统隔离 + 入站 `McpServerAdapter` 对非 `ReadOnly` 工具强制走两阶段预览/审批，且默认关闭 MCP Server、仅监听回环或 `stdio`；上线前须通过「未审批写调用必返回 `awaiting_approval` 且零落盘」自动化测试 |
| **`rmcp` 版本演进或编译膨胀** | MCP 规范和 `rmcp` 生态仍在快速迭代，可能引入大量 `tokio`/网络依赖拖慢主包编译 | `rmcp` 严格隔离在独立 crate（或 `feature = "mcp"`，默认关闭），锁死 minor 版本并纳入 `cargo-deny` 审计；若不兼容可独立冻结或卸载 feature，零影响桌面主程序 |

---

## 5. 验收标准

1. **契约全覆盖**：
   - `tool_registry.json` 中 51 个工具全部携带强类型 `sideEffect`；`SKIP_WORK_VERSION_CHECK` 硬编码数组与 4 处手工 `ensure_no_external_job` 彻底删除，完全由 `ToolRuntime` 依据 `SideEffect` 驱动。
   - `WRITE_HANDLERS` 与 `READONLY_HANDLERS` 全部收敛为 `Tool` trait 注册表，`catalog_tests` 持续 100% 校验「注册表 ↔ `ToolRuntime` ↔ `SideEffect`」三方一致。
2. **彻底解耦桌面态**：
   - `dialogue_agent` 下零 `crate::AppState` 引用（`rg "AppState" apps/studio/src-tauri/src/dialogue_agent/` 返回 0 匹配），所有外部任务操作经 `ExternalJobPort` 注入，可在无 `tauri` 环境下跑通全量测试。
3. **审批与幂等不可绕过**：
   - 单元测试验证：所有非 `ReadOnly` / 非 `DelegatedHandoff` 工具未持有 `ToolRuntime` 签发的 `ApprovedCall` 无法编译执行；重复消费同一 `ticket_id` 返回幂等/已消费错误；4 个 `ExternalPaid` 工具在已绑定 `external_job_id` 时被运行时拦截。
4. **MCP 边界安全达标（开启 `mcp` feature 时）**：
   - `tools/list` 准确导出 50 个工具（排除 `handoff_to_bot` 及 `mcp-policies.json` 禁用项），`ToolAnnotations` 与 `SideEffect` 一致；
   - 入站 `tools/call` 调用只读工具返回正确数据，调用写/计费工具未审批时仅生成 `pending` 票据、磁盘作品零变动；
   - 出站 `RemoteMcpTool` 受 `mcp-policies.json` 开关与审批流管控，禁用后调用立即被 `ToolRuntime` 拒绝。
5. **零回归**：
   - 全量 Rust 测试（当前 616 passed / 11 ignored，加上新增契约与 MCP 测试只增不减）、`cargo clippy ... -- -D warnings` 0 警告、桌面端对话审批与生图对账冒烟测试全部通过。
