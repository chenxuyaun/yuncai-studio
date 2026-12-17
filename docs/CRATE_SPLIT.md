# 云章后端按领域拆分 Crate 设计方案（CRATE_SPLIT）

> **状态**：设计草案（仅方案，待另开分支实施）
> **代码基线**：`refactor/dialogue-agent-split`（`a606940c`）
> **前置已完成**：`yz-kernel` 已通过 `egui` feature 解耦 `eframe`；`harness-rs` 已通过 `http` feature 解耦 HTTP 传输；`yuncai-studio` 已恢复 Release `opt-level = "s"` + `codegen-units = 64`。

---

## 1. 现状和问题

### 1.1 单体 Crate 规模

当前工作空间有 10 个 Cargo 成员（根 [Cargo.toml](../Cargo.toml)），但核心业务逻辑高度集中在 `apps/studio/src-tauri`（`yuncai-studio`）单个 crate 中：

- **模块与代码体量**：`apps/studio/src-tauri/src/` 共 **47 个顶层模块、95,581 行 Rust 代码**，前 15 大模块如下：

| 顶层模块 | 行数 | 文件数 | 职责概要 |
| --- | ---: | ---: | --- |
| `dialogue_agent` | 26,597 | 31 | 对话智能体编排、43 写工具、7 只读工具、多步流水线、审批/对账 |
| `nle` | 7,716 | 8 | 多轨视频剪辑滤镜图、素材扫描、音乐库、渲染与自检 |
| `story_video_service` | 6,741 | 1 | Story-to-Video OS 服务层（封装 `yz-story-video` + 27 个 Tauri 命令） |
| `lib` | 5,361 | 1 | `AppState`、401 个命令汇总的 `generate_handler![]` 与桌面壳初始化 |
| `saios_store` | 4,780 | 1 | 对话/小说/漫画/角色/视频/音乐/知识/AgentOS 持久化读写 |
| `dsh_bridge` | 4,241 | 1 | 模型路由、多模态阻塞/流式对话、DSH SDK、Skill 与 MCP 策略 |
| `creator_assets` | 3,098 | 1 | 创作者素材库、选题库、热点、微信文章与本地归档 |
| `browser_engine` | 3,091 | 1 | 内置/CDP 浏览器引擎与自动化控制 |
| `autocut` | 2,823 | 1 | 静音/切点检测与自动剪辑工作台 |
| `dialogue_media` | 2,784 | 1 | 对话内出图/改图调度、幂等与结果同步 |
| `http_bridge` | 2,496 | 1 | 本地 HTTP 服务、`dispatch_rpc`（290 路由）与静态资产代理 |
| `dialogue_video` | 2,410 | 1 | 对话内视频生成调度与同步 |
| `dialogue_novel` | 2,407 | 1 | 对话内小说辅助写作与模板 |
| `video_tools` | 2,215 | 1 | FFmpeg 滤镜拼装、ASS 字幕与双轨合成工具 |
| `video_checkup` | 2,154 | 1 | 成片质量体检（黑场、静帧、响度、重绘导出） |

### 1.2 实测依赖环（Tarjan SCC 强连通分量）

基于 `apps/studio/src-tauri/src/` 非测试代码的 `crate::<mod>` 引用扫描，目前存在**两个真实的循环依赖团**（均为 4 模块）：

1. **环团 A（核心存储与智能体环）**：`dialogue_agent ↔ saios_store ↔ dsh_bridge ↔ novel_db`
   - `saios_store.rs:3290` → `dialogue_agent::tool_registry()`：仅 1 处，在 `agent_bot_set_dialogue_tools` 中校验 Bot 工具白名单名称。
   - `saios_store.rs:14, 3824` → `dsh_bridge::{saios_dir, read_json_or, write_json_atomic, McpPoliciesSnapshot}`：读取底层路径/JSON 读写原语与 MCP 禁用策略快照。
   - `novel_db.rs:34` → `dsh_bridge::saios_dir(root)`：仅 1 处，拼装 `saios/novels.db` 路径。
   - `novel_db.rs:8` → `saios_store::{NovelBook, NovelChapter, NovelRevision, ...}`：复用小说 DTO 结构。
   - `saios_store.rs:861–1206` → `novel_db::{ensure_and_list, save_book, delete_book, ...}`：10 处持久化转发。
   - `dsh_bridge.rs:2931–3017` → `saios_store::{agent_bot_profile, bot_allows_workflow, agent_os_gate, agent_bot_allows_dsh_tool, agent_os_audit_disabled_tools}`：5 处 Bot 权限与监督闸门检查。
   - `dialogue_agent` → `dsh_bridge` + `saios_store`：调用模型接口与各工作室存储。

2. **环团 B（对话多模态与 HTTP 桥接环）**：`dialogue_media ↔ dialogue_video ↔ dialogue_novel ↔ http_bridge`
   - `dialogue_media.rs:1091` → `http_bridge::is_safe_asset_path(root, p)`：仅 1 处纯路径安全校验，导致整个 `http_bridge` 卷入循环。
   - `dialogue_media.rs:2321` → `dialogue_video::sync_dialogue_videos(...)`：同步媒体结果时拉起视频任务同步。
   - `dialogue_video.rs:19, 1486, 1974` → `dialogue_media::{..., sync_dialogue_media}`：反向复用媒体同步与辅助函数。
   - `dialogue_novel.rs:18` → `dialogue_media::{...}`：复用媒体辅助函数。
   - `http_bridge.rs` → `dialogue_media` / `dialogue_novel` / `dialogue_video`：RPC 路由入口调用三者。

### 1.3 `tauri` 与 Windows API 泄漏范围

- **非测试代码直接引用 `tauri::` 的模块（14 个）**：
  `autocut`、`browser_engine`、`chat`、`desktop_agent`、`engine`、`hot_topics`、`jev`、`lib`、`local_motion`、`nle`、`provider`、`story_video_service`、`video_checkup`、`voice`。
  主要原因有二：部分领域模块内直接定义了 `#[tauri::command]`（如 `story_video_service.rs` 含 27 个命令），以及进度推送直接持有 `tauri::AppHandle` / `tauri::Emitter`。
- **非测试代码直接引用 Windows API（`windows` / `windows_sys` / `webview2_com`）的模块（7 个）**：
  `browser_engine`、`desktop_agent`、`dsh_bridge`、`harness`、`nle`、`video_tools`、`voice`（另 `store_lock.rs` 与 `local_update.rs` 含 `#[cfg(windows)]` 分支）。

### 1.4 引发的工程痛点

1. **编译耗时与内存峰值高**：改 `dialogue_agent` 或 `nle` 的任意一行，都会触发 95.6k 行的 `yuncai-studio` 重新编译与重新链接；Windows Release 构建需 `codegen-units = 64`、`CARGO_BUILD_JOBS = 1` 且要求 ≥ 32 GB 虚拟内存（单包编译约 8m 58s）。
2. **无法在 Linux runner 上编译检查纯领域代码**：`yuncai-studio` 强绑定 `tauri` 与 Windows 依赖，所有 Rust CI 只能挤在较慢且内存受限（16 GB）的 `windows-latest` runner 上执行。
3. **测试隔离度差**：哪怕只测 `dialogue_agent` 78 条单测，也要重新编译整包 `yuncai_studio_lib`（含 Tauri 宏、WebView2、浏览器引擎与 NLE）。

---

## 2. 目标设计

### 2.1 硬性边界约束

1. **领域 crate 严禁依赖 `tauri`**（`tauri`、`tauri-plugin-*`、`webview2-com` 仅允许出现在 `apps/studio/src-tauri` 薄外壳中）。
2. **严格有向无环图（DAG）**：Crate 间严禁循环依赖；跨层反向能力一律通过 `yz-core` 中的 Trait 或事件回调注入（如 `ProgressSink`、`ToolCatalog`、`AssetPathGuard`）。
3. **平台相关逻辑下沉并加 `#[cfg(windows)]` 隔离**：纯领域 crate（`yz-core`、`yz-store`、`yz-providers`、`yz-media`、`yz-nle`、`yz-dsh`、`yz-agent`、`yz-api`）必须能在 `ubuntu-latest` 上通过 `cargo check --lib`。

### 2.2 目标 Crate 拓扑（8 个新领域 Crate + 3 个既有内核 Crate + 1 个 Tauri 薄外壳）

```mermaid
flowchart TD
    shell["yuncai-studio (Tauri 薄外壳)"]
    api["yz-api (统一命令表 + HTTP 桥)"]
    agent["yz-agent (dialogue_agent + dialogue_media/video/novel)"]
    dsh["yz-dsh (dsh_bridge + engine + harness 适配)"]
    nle["yz-nle (nle + autocut + local_motion + video_checkup + story_video_service)"]
    media["yz-media (video_tools + drawing_anim + image_tools + lapian_analyze + comfy)"]
    providers["yz-providers (models + provider + provider_mode + muse/scnet/bridge_video + voice + chat)"]
    store["yz-store (saios_store + design_db + novel_db + job_store + store_lock + creator_assets)"]
    core["yz-core (纯 DTO + 原子 JSON 读写 + 路径安全 + 工具契约 Trait + 事件 Trait)"]
    kernel["yz-kernel (既有)"]
    sv["yz-story-video (既有)"]
    hrs["harness-rs (既有)"]

    shell --> api
    api --> agent
    api --> dsh
    api --> nle
    api --> media
    api --> providers
    api --> store
    agent --> dsh
    agent --> nle
    agent --> media
    agent --> providers
    agent --> store
    nle --> media
    nle --> providers
    nle --> store
    nle --> sv
    dsh --> providers
    dsh --> store
    dsh --> hrs
    media --> providers
    media --> store
    providers --> core
    providers --> kernel
    store --> core
    store --> kernel
    core --> kernel
```

### 2.3 全部 47 个现有模块的归属映射

| 目标 Crate | 迁入模块 | 关键去耦改动 |
| --- | --- | --- |
| `yz-core` | `file_grants`、`store_lock`、`executor_lease`、`exports`、`resources`、从 `dsh_bridge` 抽出的 `saios_dir / read_json_or / write_json_atomic / McpPoliciesSnapshot`、从 `http_bridge` 抽出的 `is_safe_asset_path`、从 `saios_store` 抽出的纯 DTO（`NovelBook` 等）、从 `dialogue_agent` 抽出的 `ToolSpec / ToolExecutor / tool_registry.json` | 无外部运行时依赖，纯数据结构 + 文件/锁/路径安全原语 + `ProgressSink` / `JobQueuePort` Trait |
| `yz-store` | `saios_store`、`design_db`、`novel_db`、`job_store`、`creator_assets`、`local_prompts`、`image_inspirations`、`hot_topics` | 依赖 `yz-core` + `yz-kernel`；`hot_topics` 移除直接 `tauri` 调用 |
| `yz-providers` | `models`、`provider`、`provider_mode`、`muse_video`、`scnet_video`、`bridge_video`、`voice`、`chat`、`jev`、`comfy` | 依赖 `yz-core` + `yz-store`（仅凭据/设置）；`provider`/`chat`/`voice`/`jev` 去掉 `tauri::State` 耦合，改为接收 `&UserData` / `&Path` |
| `yz-media` | `video_tools`、`drawing_anim`、`image_tools`、`lapian_analyze` | 纯 FFmpeg/图像管线，不依赖 `tauri`；Windows `CREATE_NO_WINDOW` 保留 `#[cfg(windows)]` |
| `yz-nle` | `nle/*`、`autocut`、`local_motion`、`video_checkup`、`story_video_service` | 将 `story_video_service` 的 27 个 `#[tauri::command]` 包装层留在 `yz-api`/`yuncai-studio`，纯服务逻辑进入 `yz-nle`；进度事件改走 `ProgressSink` Trait |
| `yz-dsh` | `dsh_bridge`、`engine`、`harness` | 依赖 `harness-rs` + `yz-providers` + `yz-store`；事件发送改走 `EventSink` Trait，不再直接引用 `tauri::AppHandle` |
| `yz-agent` | `dialogue_agent/*`、`dialogue_media`、`dialogue_video`、`dialogue_novel` | 将 `dialogue_media` 与 `dialogue_video` 的公共同步逻辑拆出为 `media_sync.rs`，彻底消除模块间互调；出图队列通过 `yz-core::JobQueuePort` 注入，不再直接传 `Option<&crate::AppState>` |
| `yz-api` | `http_bridge` + 统一命令分发器（见 [COMMAND_TABLE.md](COMMAND_TABLE.md)） | 聚合各领域 crate，对外暴露与传输层无关的 `CommandContext` + `dispatch(method, args)`；HTTP 桥直接复用 |
| `yuncai-studio`（薄外壳） | `lib.rs`、`main.rs`、`bin.rs`、`close_guard`、`local_update`、`browser_engine`、`desktop_agent` | 仅负责 Tauri 窗口生命周期、原生文件对话框、桌面无障碍/WebView2 桥接、Tauri 事件桥与命令转发（预计从 95.6k 行降至 ~6k 行） |

### 2.4 两大环团的精确断环方案

1. **断环团 A（`dialogue_agent ↔ saios_store ↔ dsh_bridge ↔ novel_db`）**：
   - 将 `ToolSpec`、`ToolExecutor` 与内嵌 `tool_registry.json` 移入 `yz-core::tool_catalog` → 断开 `saios_store → dialogue_agent`（仅 1 行）。
   - 将 `saios_dir`、`read_json_or`、`write_json_atomic`、`McpPoliciesSnapshot` 移入 `yz-core::fs_store` → 断开 `saios_store → dsh_bridge` 与 `novel_db → dsh_bridge`。
   - 将 `NovelBook` / `NovelChapter` 等 10 个小说结构体移入 `yz-core::novel_types` → 断开 `novel_db → saios_store`，变为单向 `saios_store → novel_db → yz-core`。
   - 断环后严格满足：`yz-core ← yz-store ← yz-dsh ← yz-agent`。

2. **断环团 B（`dialogue_media ↔ dialogue_video ↔ dialogue_novel ↔ http_bridge`）**：
   - 将 `is_safe_asset_path` 移入 `yz-core::path_guard` → 立即断开 `dialogue_media → http_bridge`（仅 1 行），将 `http_bridge` 从环中剥离。
   - 在 `yz-agent` 内新建 `media_shared.rs` 放置 `dialogue_media` / `dialogue_video` / `dialogue_novel` 共享的消息拼装与任务查询工具，并将“图片 + 视频联合同步”上提到 `media_sync.rs`（调用 `dialogue_media::sync_images` + `dialogue_video::sync_videos`），彻底消除 `dialogue_media ↔ dialogue_video` 互调。

---

## 3. 分阶段迁移步骤（每一步均可单独回退）

每一步都是一个独立分支 / PR，保留原路径的 `pub use yz_xxx::*;` 过渡重导出，确保单步改动面可控且随时可 `git revert`：

- **步骤 S0（仓内先断环，不新建 Crate）**
  - 在 `apps/studio/src-tauri/src/` 内新建内部模块 `core_fs.rs`、`core_types.rs` 与 `media_sync.rs`，按 2.4 节完成环团 A、B 的仓内断环。
  - 用静态脚本验证 `apps/studio/src-tauri/src/` 非测试代码 SCC 数量为 **0**。
  - *回退方式*：单次 `git revert`，零 Cargo.toml 变更。

- **步骤 S1（抽出 `crates/yz-core`）**
  - 新建 `crates/yz-core`，迁入 `store_lock`、`file_grants`、`executor_lease`、`exports`、原子 JSON 读写、路径安全校验、纯 DTO 与 `tool_registry.json` + `ToolSpec`。
  - 在 `yuncai-studio` 中保留 `pub use yz_core::...;` 兼容重导出。
  - *回退方式*：删除 `crates/yz-core` 并回退重导出提交。

- **步骤 S2（抽出 `crates/yz-store`）**
  - 新建 `crates/yz-store`，迁入 `saios_store`、`design_db`、`novel_db`、`job_store`、`creator_assets`、`local_prompts`、`image_inspirations`、`hot_topics`。
  - 将 `hot_topics` 的 `#[tauri::command]` 留在 `lib.rs`。
  - *回退方式*：单 PR 回退；磁盘文件格式与路径完全不变。

- **步骤 S3（抽出 `crates/yz-providers` 与 `crates/yz-media`）**
  - 迁入模型服务客户端（`models`、`provider`、`muse_video`、`scnet_video`、`bridge_video`、`voice`、`chat`、`jev`、`comfy`）与音视频工具（`video_tools`、`drawing_anim`、`image_tools`、`lapian_analyze`）。
  - 所有 `#[tauri::command]` 包装留在 `lib.rs`，内部函数改为接收 `&Path` / `&UserData`。
  - *回退方式*：按 crate 单独回退。

- **步骤 S4（抽出 `crates/yz-nle`）**
  - 迁入 `nle/*`、`autocut`、`local_motion`、`video_checkup` 与 `story_video_service` 的纯业务实现；进度推送改走 `yz_core::ProgressSink`。
  - `story_video_service.rs` 内的 27 个 `#[tauri::command]` 包装先留在 `yuncai-studio` 转发，待 `COMMAND_TABLE` 阶段一并收口。
  - *回退方式*：单 PR 回退。

- **步骤 S5（抽出 `crates/yz-dsh` 与 `crates/yz-agent`）**
  - 先迁 `yz-dsh`（`dsh_bridge`、`engine`、`harness`），再迁 `yz-agent`（`dialogue_agent/*`、`dialogue_media`、`dialogue_video`、`dialogue_novel`）。
  - 用 `yz_core::JobQueuePort` 替换 `dialogue_agent` 中对 `Option<&crate::AppState>` 的直接引用。
  - *回退方式*：分别按 crate 回退。

- **步骤 S6（抽出 `crates/yz-api`，`yuncai-studio` 收口为薄外壳）**
  - 与 [COMMAND_TABLE.md](COMMAND_TABLE.md) 联动，迁入 `http_bridge` 与统一命令表；在 CI 增加 `cargo tree` 守卫禁止任何 `yz-*` 依赖 `tauri`，并在 `ubuntu-latest` 上启用领域 crate 的 `cargo check`。
  - *回退方式*：保留原 `lib.rs` Tauri 入口，按批次切换转发。

---

## 4. 风险和回滚方案

| 风险项 | 具体表现 | 缓解与回滚措施 |
| --- | --- | --- |
| **孤儿规则（Orphan Rule）受阻** | 跨 crate 后无法为外部类型实现外部 trait，或 `serde` 定制逻辑分散 | 所有共享持久化 DTO 统一落在 `yz-core`；序列化逻辑跟类型定义走，避免跨 crate 孤儿 `impl`。 |
| **全局 `store_mutex()` 拆裂导致竞态** | 若 `saios_store` 和 `dialogue_agent` 各自建了一把 `Mutex`，进程内并发写同一 JSON 会失锁 | 唯一全局锁 `store_mutex()` 和 `FileLock` 统一定义在 `yz-core`，所有 crate 共享同一静态锁实例。 |
| **`AppState` 反向耦合** | `dialogue_agent/write_tools` 与 `dialogue_media` 当前直接引用 `crate::AppState` 提交生图任务 | 在 `yz-core` 定义最小 Trait `ImageJobPort`（`submit_job` / `job_result` / `cancel_job`），`yuncai-studio` 为 `AppState` 实现该 Trait；未完成前不迁移 `dialogue_agent`。 |
| **Windows 专属代码破坏 Linux `cargo check`** | `nle`、`video_tools`、`voice`、`dsh_bridge`、`harness` 含 `CREATE_NO_WINDOW` 等 Win32 常量 | 统一用 `yz_core::process::hide_window(&mut cmd)`（内部 `#[cfg(windows)]` 封装），领域 crate 不再直接依赖 `windows-sys`。 |
| **回滚策略** | 任意步骤若导致编译/测试/打包回归 | 每个步骤对应 1 个独立 PR 且不改数据格式，直接 `git revert <merge-commit>` 即可无损回到上一稳定态。 |

---

## 5. 验收标准

1. **依赖守卫（CI 自动校验）**：
   - `cargo tree -p yz-core -p yz-store -p yz-providers -p yz-media -p yz-nle -p yz-dsh -p yz-agent -p yz-api -e normal --prefix none` 输出中**不得出现 `tauri`、`eframe`、`egui`、`webview2-com`**。
   - `apps/studio/src-tauri/src/` 及各领域 crate 静态模块依赖图 SCC 环数 = **0**。
2. **跨平台编译**：
   - 8 个领域 crate 在 `ubuntu-latest` 上 `cargo check --lib` 全部 **0 warning** 通过。
3. **测试与行为不变**：
   - 全量单元测试数 ≥ 616（只增不减），0 failed；原 `dialogue_agent` 78 条单测迁入 `yz-agent` 后可独立在 < 15 秒内编译并跑完。
4. **Release 构建收益**：
   - 仅改动 `yz-agent` / `yz-nle` 时增量重建时间较当前单包（8m 58s）显著下降；`yuncai-studio` 薄外壳代码量降至 < 10,000 行；MSI / NSIS 安装包体积不劣化且桌面冒烟全通过。
