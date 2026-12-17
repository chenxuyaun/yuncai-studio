# 统一命令表设计方案（COMMAND_TABLE）

> **状态**：设计草案（仅方案，待另开分支实施）
> **代码基线**：`refactor/dialogue-agent-split`（`a606940c`）
> **关联文档**：[CRATE_SPLIT.md](CRATE_SPLIT.md)（`yz-api` 边界）、[docs/perf/RELEASE_BUILD.md](perf/RELEASE_BUILD.md)（`lib.rs::run` 宏展开对 LLVM 内存的影响）

---

## 1. 现状和问题

### 1.1 两套平行路由表的精确盘点

对当前代码（`apps/studio/src-tauri/src/`）做静态扫描，实测数据如下：

- **`#[tauri::command]` 命令总数**：**401 条**，分布在 **14 个文件**，全部注册在 [lib.rs:4484](../apps/studio/src-tauri/src/lib.rs#L4484) 的 `tauri::generate_handler![...]` 中（无未注册命令，无重复名）：

| 文件 | `#[tauri::command]` 数 | 领域 |
| --- | ---: | --- |
| `apps/studio/src-tauri/src/lib.rs` | 249 | 基础应用、设置、模型中心、文件/授权、saiOS 工作台、对话中枢、DSH/AgentOS |
| `apps/studio/src-tauri/src/engine.rs` | 39 | 嵌入式 `harness-rs` 引擎管理与评测 |
| `apps/studio/src-tauri/src/browser_engine.rs` | 27 | 内置/CDP 浏览器引擎自动化 |
| `apps/studio/src-tauri/src/story_video_service.rs` | 27 | Story-to-Video OS 服务（剧集/分镜/NKG/资产/经验） |
| `apps/studio/src-tauri/src/nle/mod.rs` | 15 | 多轨 NLE 剪辑、扫描与渲染 |
| `apps/studio/src-tauri/src/desktop_agent.rs` | 10 | Windows 桌面操控（键鼠/窗口/截图） |
| `apps/studio/src-tauri/src/video_checkup.rs` | 9 | 成片质检与重绘导出 |
| `apps/studio/src-tauri/src/autocut.rs` | 8 | 自动剪辑工作台 |
| `apps/studio/src-tauri/src/provider.rs` | 7 | 图片/视频供应商配置与探测 |
| `apps/studio/src-tauri/src/chat.rs` | 3 | 对话与画质审评 |
| `apps/studio/src-tauri/src/jev.rs` | 3 | JEV 配置与诊断 |
| `apps/studio/src-tauri/src/voice.rs` | 2 | TTS/ASR 语音服务 |
| `apps/studio/src-tauri/src/hot_topics.rs` | 1 | 热点采集 |
| `apps/studio/src-tauri/src/local_motion.rs` | 1 | 局部动效渲染 |
| **合计** | **401** | **100% 对应 `generate_handler![]`（401 条）** |

- **`http_bridge::dispatch_rpc` 路由总数**（[http_bridge.rs:733](../apps/studio/src-tauri/src/http_bridge.rs#L733)，函数本体 1,588 行）：**290 条**（全部唯一）。
- **重合与差集**：
  - **两者重合**：**290 条**（即 `dispatch_rpc` 的 290 条 100% 都是 Tauri 命令的重复包装，主要集中在 `saios_*` 92、`story_*` 27、`engine_*` 22、`design_*` 15、`dsh_*` 10、`save_*` 9、`video_*` 9、`autocut_*` 8、`kernel_*` 6 等）。
  - **仅在 Tauri `generate_handler!` 中（111 条）**：`browser_*`（25）、`engine_*`（17，含流式/桌面专用）、`nle_*`（11）、`desktop_*`（10）、`saios_*`（7，含流式事件推送）、`auth_*`（4）、`resource_*`（3）、`request_save_grant` / `request_open_grant`（原生弹窗）、`gateway_*` / `harness_*` 等。
  - **仅在 HTTP `dispatch_rpc` 中**：**0 条**。

### 1.2 参数超过 12 个的命令清单

扫描全部 401 个 `#[tauri::command]` 函数签名，**超过 12 个参数（即触发 `clippy.toml` 当前阈值 `too-many-arguments-threshold = 12`）的命令共 2 条**（目前均已标注 `#[expect(clippy::too_many_arguments, ...)]`）：

| 命令名 | 参数数 | 位置 | 现状说明 |
| --- | ---: | --- | --- |
| `story_video_update_shot` | **14** | [story_video_service.rs:5662](../apps/studio/src-tauri/src/story_video_service.rs#L5662) | `state` + 13 个扁平字段，函数体内第 5678 行已立即装配为 `UpdateShotArgs` 结构体 |
| `saios_dialogue_stream_start` | **13** | [lib.rs:3316](../apps/studio/src-tauri/src/lib.rs#L3316) | `app`、`state` + 11 个流式发送参数（`thread_id / content / model / provider_id / skill_id / clear_skill / use_knowledge / project_id / work_key / attached_images / idempotency_key`） |

> 附：次高档（9–11 参数）命令共 8 条，后续统一转结构体入参时可一并收敛：`saios_dialogue_agent_send`（11）、`saios_dialogue_regenerate`（11，当前有 `#[allow]`）、`story_video_experience_create`（11）、`save_model_provider`（10）、`kernel_memory_upsert`（9）、`saios_novel_ai_assist`（9）、`story_video_create_from_novel`（9）、`story_video_nkg_upsert_knowledge`（9）。

### 1.3 现有双轨机制的问题

1. **双写漂移**：新增或改动任意可经浏览器访问的命令，都要在 `#[tauri::command]`、`generate_handler![]` 和 `http_bridge::dispatch_rpc` 三处同步维护参数名（camelCase）、类型校验与错误格式；`http_bridge.rs` 里大量手写 `str_arg / opt_str_arg / u32_arg` 极易漏字段。
2. **LLVM 编译膨胀**：`tauri::generate_handler![401 项]` 宏在 `lib.rs::run` 中展开为一个 401 分支的巨型 `match` + 401 份反序列化胶水；`http_bridge::dispatch_rpc` 则是另一份 1,588 行的 290 分支巨型 `match`。两者正是阶段 C 刻意暂留的两大剩余 IR 热点。
3. **跨层权限口径分散**：例如 `gate_planner()` 在 `engine.rs` 和 `http_bridge.rs:727` 重复实现；桌面专用命令与 HTTP 允许命令的边界仅靠“有没有写进 `dispatch_rpc`”隐式表达，缺乏声明式传输策略。

---

## 2. 目标设计

### 2.1 统一命令表抽象（落在 `yz-api`）

将命令元数据、参数反序列化与执行统一收口到一张静态 `name → CommandSpec` 分发表，Tauri 与 HTTP 桥退化为两个极薄的传输适配器：

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportScope {
    /// 允许桌面 Tauri IPC 与本地 HTTP 桥双通道调用（对应现有 290 条重合命令）
    Both,
    /// 仅允许桌面 Tauri IPC（需原生弹窗、WebView2、键鼠操控或事件流）
    DesktopOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExecKind {
    /// 快速同步/本地磁盘操作：在 spawn_blocking 或当前工作线程执行
    Blocking,
    /// 原生异步操作（如 HTTP 上游请求 / 异步流）
    Async,
}

pub struct CommandCtx<'a> {
    pub data_root: &'a Path,
    pub app: &'a AppRuntime,              // 不依赖 tauri，封装队列/历史/租约等端口
    pub events: Option<&'a dyn EventSink>, // 桌面端注入 Tauri Emitter，HTTP 端注入 SSE
    pub desktop: Option<&'a dyn DesktopPort>, // 原生文件框/窗口能力，HTTP 端为 None
}

pub type CommandHandler = fn(&CommandCtx<'_>, Value) -> Result<Value, String>;

pub struct CommandEntry {
    pub name: &'static str,
    pub domain: &'static str,         // "saios" | "story" | "nle" | "design" | ...
    pub transport: TransportScope,
    pub exec: ExecKind,
    pub handler: CommandHandler,      // 均为 #[inline(never)]，避免 LLVM 合并巨型函数
}
```

### 2.2 按领域分片注册 + 统一查表分发

不再把 401 条塞进一个 1,600 行 `match`，而是拆成按领域组织的静态切片表（`commands/saios.rs`、`commands/story.rs`、`commands/nle.rs`、`commands/design.rs`、`commands/dsh.rs`、`commands/engine.rs`、`commands/media.rs`、`commands/desktop.rs`），在启动时通过 `OnceLock<HashMap<&'static str, &'static CommandEntry>>` 构建 $O(1)$ 索引并做唯一性校验：

- **强类型参数反序列化辅助**：每条命令统一使用一个 `#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct XxxArgs { ... }`，经 `fn typed<A, R, F>(f: F)` 包装器自动反序列化 `Value → A` 并序列化 `R → Value`，彻底消除 `http_bridge.rs` 里 1,500 行手写 `str_arg / opt_str_arg`，同时也自然根治 `story_video_update_shot`（14 参）和 `saios_dialogue_stream_start`（13 参）的 `too_many_arguments` 问题。
- **Tauri 侧薄适配器**（`apps/studio/src-tauri/src/lib.rs`）：
  - 新增统一入口命令 `#[tauri::command] async fn yz_rpc(app, state, method: String, args: Value) -> Result<Value, String>`，按 `ExecKind` 自动调度至 `tauri::async_runtime::spawn_blocking` 或异步执行器。
  - 现有 401 个 `#[tauri::command]` 按领域分批退场；最终 `generate_handler![]` 从 401 条收敛到 ~10 条（`yz_rpc` + 少数强绑定 `tauri::Window` / 原生对话框的桌面命令）。
- **HTTP 侧薄适配器**（`http_bridge.rs`）：
  - `dispatch_rpc` 缩减为约 15 行：查表 → 校验 `entry.transport == TransportScope::Both`（拒绝 `DesktopOnly` 返回 `403 FORBIDDEN::...`）→ 调用 `(entry.handler)(&ctx, args)`。
- **前端 `saiosRpc` 统一切换**（[saios-api.ts:100](../apps/studio/src/saios/saios-api.ts#L100)）：
  - 前端所有走 `saiosRpc(method, args)` 的调用，桌面端只需在 `saiosRpc` 内部改为 `invoke("yz_rpc", { method, args: args ?? {} })` 即可全量切入统一命令表；仍直接调用 `@tauri-apps/api/core::invoke` 的老代码在过渡期通过保留旧命令名或统一收归 `saiosRpc` 渐进切换。

### 2.3 一致性契约测试（`command_table_tests`）

类似 `dialogue_agent/write_tools.rs` 的 `catalog_tests`，增加编译期/单元测试守护：
1. 命令名全局唯一，无重复登记；
2. 每条 `CommandEntry.name` 的命名符合 `<domain>_*` 或白名单规范；
3. `DesktopOnly` 命令经 HTTP `dispatch_rpc` 调用必然返回明确拒绝错误；
4. 迁移期间，每条已迁入统一表的命令与旧入口做输入/输出契约对照测试。

---

## 3. 分阶段迁移步骤（每一步均可单独回退）

- **步骤 C0（盘点前端直调 `invoke` 清单并引入 `yz_rpc` 骨架）**
  - 扫描 `apps/studio/src/` 中所有绕过 `saiosRpc` 直接调用 `invoke(...)` 的位置，建立迁移清单。
  - 在后端新建 `command_table/` 目录（`mod.rs` + `CommandEntry` + `OnceLock<HashMap>`）并在 `lib.rs` 注册单一 `yz_rpc` 命令（初始表为空，零影响）。
  - *回退方式*：删去 `command_table/` 与 `yz_rpc` 注册。

- **步骤 C1（先收口 2 个 >12 参命令 + 高频领域试点：`story_video` 27 条）**
  - 为 `story_video_update_shot`（14 参）和 `saios_dialogue_stream_start`（13 参）定义 `#[serde(rename_all = "camelCase")]` 请求结构体并接入 `command_table`（同时保留原 `#[tauri::command]` 兼容层），去除两处 `#[expect(clippy::too_many_arguments)]`。
  - 将 `story_video_service` 全部 27 条命令迁入 `command_table/story.rs`，`http_bridge::dispatch_rpc` 中对应 27 个分支改为转发 `command_table::dispatch`。
  - *回退方式*：单域 PR `git revert`，旧 `#[tauri::command]` 不动。

- **步骤 C2（按领域分 5 批迁移剩余 263 条重合路由，`dispatch_rpc` 清零）**
  - 批次 1：`saios_*`（92 条）+ `dialogue_*`
  - 批次 2：`design_*`（15 条）+ `kernel_*`（6 条）+ `drawing_*`（4 条）
  - 批次 3：`engine_*`（22 条）+ `dsh_*`（10 条）
  - 批次 4：`video_*` / `autocut_*` / `nle_*` / `comfy_*` / `local_motion_*`
  - 批次 5：基础设置 / 模型中心 / 导出 / 搜索 / 微信文章等剩余重合路由
  - 每迁完一批，立刻删掉 `http_bridge::dispatch_rpc` 中对应分支并跑全量单测 + 无界面 HTTP RPC 集成测试。全部迁完后 `dispatch_rpc` 从 1,588 行降至 < 30 行。
  - *回退方式*：每批独立提交，可逐批回退。

- **步骤 C3（前端全量切换至 `yz_rpc`）**
  - 把 `apps/studio/src/` 中残留的直接 `invoke(...)` 收归 `saiosRpc`，在 `saiosRpc` 中通过特性开关（先按已迁移域白名单、验收后全量）改调 `invoke("yz_rpc", { method, args })`。
  - *回退方式*：`saiosRpc` 切回 `invoke(method, args)`（1 行改动），期间旧 `generate_handler![]` 尚未删除。

- **步骤 C4（迁入 111 条 `DesktopOnly` 命令并收缩 `generate_handler![]`）**
  - 将 111 条仅桌面端命令以 `TransportScope::DesktopOnly` 登记入表（需 `tauri::AppHandle` / 原生对话框的经 `DesktopPort` 适配）。
  - 桌面端真实窗口冒烟全通过后，删去 `lib.rs` 及 13 个业务文件中的冗余 `#[tauri::command]` 包装，`generate_handler![]` 从 401 条降至 ≤ 10 条。
  - *回退方式*：保留迁移前 tag；删包装单独作为一个 commit，可单独 revert。

---

## 4. 风险和回滚方案

| 风险项 | 具体表现 | 缓解与回滚措施 |
| --- | --- | --- |
| **参数名大小写差异（snake_case vs camelCase）** | Tauri v2 `#[tauri::command]` 默认把 Rust `snake_case` 参数映射为前端 `camelCase`（例如 `thread_id` → `threadId`），而 `http_bridge` 手写解析曾存在少量别名兼容 | 统一使用 `#[serde(rename_all = "camelCase")]`；凡 `http_bridge` 曾接受双写别名的字段，在过渡结构体上显式加 `#[serde(alias = "...")]`，并用旧/新反序列化对照单测覆盖。 |
| **前端直接调用 `invoke("xxx")` 漏改** | 若在 C4 删除旧 `#[tauri::command]` 前存在绕过 `saiosRpc` 的直调，会触发 Tauri `Command xxx not found` | C0 先全仓 grep `invoke(` 建立清单，并在 C3 加 oxlint 规则禁止 `saios-api.ts` 之外直接 import `@tauri-apps/api/core::invoke`。 |
| **阻塞命令卡住 Tauri 主线程** | 同步 `#[tauri::command]` 在 Tauri 中直接运行在主线程，而异步命令运行在 Tokio 池；统一进 `yz_rpc` 若全用同步会卡 UI | `CommandEntry.exec` 显式区分 `Blocking`（经 `spawn_blocking` 执行，与当前 `story_video_service` 一致）与 `Async`，所有 IO/FFmpeg/LLM 命令默认 `Blocking`。 |
| **HTTP 暴露了不该暴露的桌面命令** | 统一查表若漏判 `transport`，外部本地进程可能经 HTTP 调用 `desktop_*` 或原生文件框 | `http_bridge` 入口硬校验 `entry.transport == TransportScope::Both`；单测遍历全部 `DesktopOnly` 命令断言 HTTP 调用必被拒。 |

---

## 5. 验收标准

1. **单一事实源**：`http_bridge::dispatch_rpc` 行数降至 **< 50 行**（原 1,588 行）；`lib.rs` 中 `tauri::generate_handler![]` 注册数从 **401 条降至 ≤ 10 条**。
2. **消除超长参数豁免**：`story_video_update_shot`（14 参）和 `saios_dialogue_stream_start`（13 参）均改为结构体入参，两处 `#[expect(clippy::too_many_arguments)]` 全部移除，且 `cargo clippy ... -- -D warnings` 0 报错。
3. **传输隔离测试通过**：自动化测试验证全部 290 条 `Both` 命令在 Tauri IPC 与 HTTP RPC 下返回结构一致；全部 `DesktopOnly` 命令经 HTTP 调用均被拒绝。
4. **编译收益可量化**：重新采集 `docs/perf/llvm-lines` 对比，`lib.rs::run` 与 `http_bridge::dispatch_rpc` 不再进入 `llvm-lines` 前 10；全量单测数只增不减，桌面端安装版冒烟测试全流程通过。
