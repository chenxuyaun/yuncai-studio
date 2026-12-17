# 持久化存储收敛到 SQLite WAL + Schema Migration 设计方案（STORAGE_SQLITE）

> **状态**：设计草案（仅方案，待另开分支实施）
> **代码基线**：`refactor/dialogue-agent-split`（`a606940c`）
> **设计底线**：老用户数据 **0 丢失**、崩溃可自愈、跨进程安全、每步可回退。

---

## 1. 现状和问题

### 1.1 现有落盘文件全量清单（代码实测）

对 `apps/studio/src-tauri/src/`、`crates/yz-kernel/src/`、`crates/yz-story-video/src/` 与 `engine/harness/src/` 的全部非测试代码扫描结果如下：

#### A. 现有 4 个独立 SQLite 数据库

| 数据库路径 | 读写模块 | 表结构 | WAL / `busy_timeout` / 外键 | 并发锁机制 |
| --- | --- | --- | --- | --- |
| `<root>/history.sqlite3` | `yz_kernel::HistoryDb`（写/读）、`dialogue_agent/context.rs:138`（另开连接只读） | 1 表：`history` | **无 WAL、无 `busy_timeout`、无外键** | `AppState.history: Mutex<HistoryDb>`（但 `dialogue_agent` 绕过该锁另开连接） |
| `<root>/design_studio.sqlite` | `design_db.rs`（被 `lib.rs`、`saios_store`、`dialogue_agent`、`story_video_service` 调用） | 9 表：`design_projects`、`design_documents`、`design_assets`、`design_asset_refs`、`design_versions`、`asset_collections`、`kernel_memories`、`kernel_runs`、`project_work_links` | `WAL` + `foreign_keys=ON`，**无 `busy_timeout`** | 无进程内互斥锁，每次调用 `Connection::open` 现开现关 |
| `<root>/saios/novels.db` | `novel_db.rs`（经 `saios_store.rs` 转发，含从 `saios/novels.json` 的首次自动迁移） | 4 表：`novel_meta`、`novel_books`、`novel_chapters`、`novel_user_words` | `WAL` + `foreign_keys=ON`，**无 `busy_timeout`** | 无进程内互斥锁，每次调用 `Connection::open` |
| `<root>/saios/story_video.sqlite` | `yz-story-video::schema.rs`（经 `story_video_service.rs` 调用） | 28 业务表（剧集/分镜/NKG/资产/经验/Outbox 等） | `WAL` + `foreign_keys=ON` + **`busy_timeout(5s)`** | 依赖 SQLite WAL + 5s busy_timeout |

#### B. 现有业务 JSON / JSONL 文件（按目录分类，共 30+ 个持久化单元）

| 文件路径 | 主要读写模块 | 锁机制 | 写盘方式 |
| --- | --- | --- | --- |
| `<root>/workspace/projects.json` | `dialogue_agent/context.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/dialogues.json` | `saios_store.rs`、`dialogue_agent/*`、`dialogue_media.rs`、`dialogue_video.rs`、`dialogue_novel.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/characters.json` | `saios_store.rs`、`dialogue_agent/*` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/comics.json` | `saios_store.rs`、`dialogue_agent/*` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/video_projects.json` | `saios_store.rs`、`dialogue_agent/*` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/music.json` | `saios_store.rs`、`dialogue_agent/*` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/knowledge.json`（+ `saios/knowledge/*.md`） | `saios_store.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/daily_roundtable.json` | `saios_store.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/agent-os.json` | `saios_store.rs`、`dsh_bridge.rs`（读） | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/novels.json`（历史遗留迁入源） | `saios_store.rs`、`novel_db.rs` | `store_mutex` + `FileLock` | 仅迁移期读取 |
| `<root>/saios/dialogue_runs.json` | `dialogue_agent/run_lifecycle.rs`、`send_prepared.rs`、`pipelines.rs`、`write_tools.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/dialogue_idempotency.json` | `dialogue_agent/mod.rs`、`run_lifecycle.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/dialogue_selections.json` | `dialogue_agent/mod.rs`、`write_tools/novel.rs` | `store_mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/pending_image_jobs.json` | `dialogue_agent/mod.rs`、`write_tools/*` | 局部 `Mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/media-idempotency.json` | `dialogue_media.rs` | 局部 `Mutex` + `FileLock` | 原子临时文件+rename |
| `<root>/saios/dialogue-video-jobs.json` | `dialogue_video.rs` | 局部 `Mutex` + `FileLock` | 原子临时文件+rename |
| `<root>/saios/novel-templates.json` | `dialogue_novel.rs` | 局部 `Mutex` + `FileLock` | 原子临时文件+rename |
| `<root>/saios/model-router.json` | `dsh_bridge.rs` | 局部 `Mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/skills-state.json` | `dsh_bridge.rs` | 局部 `Mutex` + `FileLock` | `write_json_atomic` |
| `<root>/saios/mcp-policies.json` | `dsh_bridge.rs`（写/读）、`saios_store.rs:3824`（只读） | `FileLock`（`with_json_lock`） | `write_json_atomic` |
| `<root>/saios/tool-normalizer-summary.json` / `tool-normalizer-events.jsonl` | `dsh_bridge.rs` | 局部 `Mutex` | `fs::write` / 追加写 |
| `<root>/saios/nle-video-jobs.json` | `nle/video_jobs.rs` | **无锁** | 原子临时文件+rename |
| `<root>/saios/local-update-state.json` | `local_update.rs` + 外部 NSIS/PowerShell 脚本 | **无锁** | `fs::write` |
| `<root>/saios/creator-assets-config.json`、`wechat-articles.json`、`creations.json` 及 `creator-assets/{topic_library,lowfans,image_board,hotspots}.json` | `creator_assets.rs` | `store_mutex` / 局部 `Mutex`（**无 `FileLock`**） | 原子写 / `fs::write` |
| `<root>/jobs-ledger.json` | `job_store.rs`（`AppState.job_store`）、`dialogue_agent/mod.rs:3762` 与 `run_lifecycle.rs:1025`（另行直读/直开） | `AppState.job_store: Mutex`（**无 `FileLock`**） | 原子写；损坏改名 `.corrupt` |
| `<root>/settings.json` | `yz_kernel::settings.rs`、`dialogue_video.rs:425`（读） | **无锁** | **`fs::write`（非原子）** |
| `<root>/model-providers.json` | `models.rs`、`image_inspirations.rs:395`（读） | 局部 `Mutex`（**无 `FileLock`**） | 原子写 |
| `<root>/provider-mode.json` | `provider_mode.rs` | **无锁** | 原子写 |
| `<root>/jev.json` | `jev.rs` | **无锁** | `fs::write` |
| `<root>/local-prompts.json` | `local_prompts.rs` | 局部 `Mutex`（**无 `FileLock`**） | 原子写 |
| `<root>/image-inspirations.json` | `image_inspirations.rs` | 局部 `Mutex`（**无 `FileLock`**） | `fs::write` |
| `<root>/drawing-anim/index.json` + `<id>.json` | `drawing_anim.rs` | **无锁** | 原子写 / `fs::write` |
| `<root>/video-checkup/index.json` + `<job_id>/job.json` | `video_checkup.rs` | 局部 `Mutex` + `FileLock` | 原子写 |

> **边界说明（不纳入本次收敛的外部/独立账本）**：`engine/harness` 自己的运行目录（`%LOCALAPPDATA%\harness\runs/<id>/{state.json,events.jsonl,executor.jsonl,audit.json,report.json,manifest.json}`、`ledger-index.json`、`scorecard-history.jsonl`）与 `<root>/yuncai-harness-gateway.jsonl` 为 append-only 事件/独立进程账本；Windows 凭据管理器中的 API Key 绝不落 SQLite。

### 1.2 核心痛点

1. **跨文件无事务一致性**：创建作品并归档到项目时，需要先后写 `comics.json`（JSON + `FileLock`）与 `design_studio.sqlite::project_work_links`（SQLite 无锁协调），中途崩溃必然留下“作品已写但未归档”的半态（目前各 write_tool 里写满了对账补偿代码）。
2. **锁机制不统一且存在漏锁**：
   - `history.sqlite3` 未开 WAL 也未设 `busy_timeout`，当 `AppState` 写历史同时 `dialogue_agent/context.rs` 另开连接读时可能触发 `SQLITE_BUSY`。
   - `design_studio.sqlite` 与 `novels.db` 开启了 WAL 但未设 `busy_timeout`（默认 0ms），高并发写竞争时立即报 `database is locked`。
   - `settings.json`、`jev.json`、`nle-video-jobs.json`、`drawing-anim/index.json` 缺少跨进程锁，桌面端与独立 `http_bridge` 并发写时可能互相覆盖。
3. **全量反序列化性能劣化**：每次查单个漫画/视频/对话，都要把整份 `dialogues.json` / `video_projects.json` / `dialogue_runs.json` 全量读入反序列化再写回，随着历史对话增多（MB 级）写入延迟线性上升。
4. **4 个 SQLite 库缺少统一 Schema Migration 机制**：目前 4 个库各自用 `CREATE TABLE IF NOT EXISTS` 硬编码初始化，无法演进字段（如加列、建索引、做数据回填），也缺少统一的 `user_version` / `schema_migrations` 审计。

---

## 2. 目标设计

### 2.1 收敛目标：单库统一（`yuncai.sqlite`）还是双库分层？

结合实体生命周期与体积特征，设计为 **1 个核心业务主库 + 保留极少量引导/只读配置文件**：

- **核心主库 `<root>/yuncai.sqlite`**（由 `yz-store` 唯一拥有连接管理与迁移）：
  - 收敛对象：
    1. 原 4 个 SQLite 库中的核心表：`history`（原 `history.sqlite3`）、`design_* / kernel_* / project_work_links`（原 `design_studio.sqlite`）、`novel_*`（原 `saios/novels.db`）；`story_video.sqlite`（28 张高度自治的专业领域表）可保持同规范 WAL + 统一迁移框架，作为独立库或最后阶段合库（避免早期牵动 `yz-story-video` 独立单测）。
    2. 全部高频读写、强事务一致性的业务 JSON：`workspace/projects.json`、`dialogues.json`、`characters.json`、`comics.json`、`video_projects.json`、`music.json`、`knowledge.json`、`daily_roundtable.json`、`agent-os.json`、`dialogue_runs.json`、`dialogue_idempotency.json`、`dialogue_selections.json`、`pending_image_jobs.json`、`media-idempotency.json`、`dialogue-video-jobs.json`、`novel-templates.json`、`jobs-ledger.json`、`nle-video-jobs.json`、`creator_assets` 业务表、`drawing-anim` 索引、`video-checkup` 索引。
- **刻意保留为小 JSON 的引导/外部互操作文件（不强塞 SQLite）**：
  - `<root>/settings.json`、`provider-mode.json`、`model-providers.json`、`jev.json`、`saios/local-update-state.json`（需在打开数据库之前读取、或由 NSIS/PowerShell 外部脚本写入、或供用户打开目录手工排查）；统一补齐 `FileLock` + 原子写。
  - `<root>/saios/knowledge/*.md` 与 CAS 二进制资产文件继续保留在文件系统，SQLite 仅存元数据与 SHA-256/相对路径索引。

### 2.2 统一 SQLite 连接配置与并发契约

在 `yz-store::db` 中提供唯一连接工厂 `open_studio_db(root: &Path)`，所有业务查询强制复用：

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;         -- WAL 下兼顾崩溃持久性与写入吞吐；关键财务/审批表可按需 FULL
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;          -- 5 秒等待，消除并发 SQLITE_BUSY 瞬时失败
PRAGMA temp_store = MEMORY;
PRAGMA wal_autocheckpoint = 1000;    -- 防止 -wal 文件无限膨胀
```

- **连接管理**：进程内采用 `ConnectionPool`（1 个写连接受 `Mutex<Connection>` 串行化 + `BEGIN IMMEDIATE` 事务，避免多线程同时升级读锁死锁；读路径可用独立只读连接 `SQLITE_OPEN_READ_ONLY` 实现读写真并发）。
- **跨进程互斥**：桌面端与独立 `saios-server` 共享 `yuncai.sqlite`，借助 SQLite 原生 WAL + `BEGIN IMMEDIATE` + `busy_timeout(5000)`，逐步淘汰业务表上的 `store_mutex` + `<file>.lock`。

### 2.3 Schema Migration 框架

在 `yuncai.sqlite` 内建立迁移元数据表：

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
    version      INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    checksum     TEXT NOT NULL,     -- 迁移 SQL 的 SHA-256，防止已发布迁移被篡改
    applied_at   INTEGER NOT NULL
);
```

- 迁移脚本以有序数组 `MIGRATIONS: &[Migration]` 内嵌编译（`0001_init_core.sql`、`0002_projects_and_works.sql`、`0003_dialogue_and_runs.sql`、`0004_jobs_and_idempotency.sql`、`0005_design_novel_history_merge.sql` ...）。
- 每次启动在 `BEGIN IMMEDIATE` 事务内执行尚未应用的迁移；若检测到库版本高于当前二进制版本（用户降级安装），**拒绝静默破坏**，明确返回可读错误并提示使用高版本或从备份恢复。

### 2.4 老用户零丢失迁移机制（核心设计）

迁移流水线对每一批从旧 JSON / 旧 SQLite 迁入 `yuncai.sqlite` 的数据严格执行 **5 阶段协议**（状态记录在 `migration_journal` 表）：

```mermaid
flowchart LR
    B["1. 预检与全量备份<br/>空间>=3x + SHA256清单"] --> M["2. 事务导入<br/>BEGIN IMMEDIATE 幂等写入"]
    M --> V["3. 完整性与摘要校验<br/>行数 + 主键集 + 字段哈希"]
    V --> S["4. 影子读 Dual-Read<br/>旧读/新读并跑比对 0 差异"]
    S --> C["5. 切为主读 + 旧文件改名 .migrated.bak<br/>保留 2 个版本周期"]
    M -.失败.-> R["自动回滚事务 + 维持旧读路径"]
    V -.校验不通过.-> R
    S -.发现差异.-> R
```

1. **阶段 1 — 迁移前备份**：
   - 检查磁盘剩余空间 ≥ 待迁移文件总大小 × 3；不足则中止迁移并保持旧存储运行。
   - 复制全部待迁移 JSON 与旧 `.sqlite`（含 `-wal` / `-shm`，先对旧库执行 `PRAGMA wal_checkpoint(TRUNCATE)`）到 `<root>/backups/pre-sqlite-v<N>-<ts>/`，生成 `manifest.sha256` 校验清单。
2. **阶段 2 — 幂等事务导入**：
   - 单个领域在 `BEGIN IMMEDIATE` 内一次性 `INSERT OR IGNORE / REPLACE`；导入前先获取旧 JSON 的 `FileLock`，阻止迁移期间外部写入。
   - 若旧 JSON 文件损坏（解析失败），遵循现行诚实原则：保留 `.corrupt` 原件并记录告警，绝不静默丢数据。
3. **阶段 3 — 迁移后逐项校验**：
   - 运行 `PRAGMA integrity_check` 与 `PRAGMA foreign_key_check`。
   - 逐表比对：记录总数、全量主键集合、关键内容字段规范化哈希（例如 `novel_books` 章节总字数 + 正文哈希、`dialogues` 消息条数 + 最后消息哈希、`dialogue_runs` 全部待审批票据 ID）。任意一项不一致即判迁移失败。
4. **阶段 4 — 影子读（Shadow Read）与双写过渡**：
   - 单个领域迁入后，首个版本默认处于 `DualWriteShadowRead` 模式：写操作同时落 SQLite 与旧 JSON（或 SQLite 主写 + 异步镜像）；读操作同时读旧/新两套并调用 `diff_canonical(old, new)`，差异写诊断日志并上报告警计数器（不中断用户，默认返回旧源保证零行为偏差）。
   - 内部验收与灰度期连续 0 差异后，切换为 `SqlitePrimary`（仅写 SQLite，旧文件不再更新）。
5. **阶段 5 — 归档与快速回退**：
   - 切换为 `SqlitePrimary` 后，不删除旧文件，而是改名为 `<name>.migrated.bak` 至少保留 2 个发布周期。
   - 若线上发现严重问题，用户可通过设置/环境变量 `YZ_STORAGE_BACKEND=legacy`（或启动恢复工具）一键切回旧 JSON 备份，且回退工具提供 `export_sqlite_to_json` 将迁移后新增数据反向导出，做到双向零丢失。

---

## 3. 分阶段迁移步骤（每一步均可单独回退）

- **步骤 D0（止血加固：补齐现有 4 个 SQLite 库与无锁 JSON 的并发安全）**
  - 为 `history.sqlite3` 开启 WAL + `busy_timeout(5000)`；为 `design_studio.sqlite` 与 `novels.db` 补齐 `busy_timeout(5000)`。
  - 为 `settings.json`、`nle-video-jobs.json`、`drawing-anim/index.json` 补齐 `FileLock` + 原子写。
  - *回退方式*：单 PR 回退，零 schema 变化。

- **步骤 D1（落地 `yuncai.sqlite` 与 `schema_migrations` 基础设施 + 崩溃注入测试框架）**
  - 新建 `yz-store::db`、`migration_runner`、备份与校验工具，以及故障注入测试夹具（不切换任何业务读写）。
  - *回退方式*：删除新增模块，对老用户磁盘零影响。

- **步骤 D2（首批迁移：事务冲突最严重的域 — `projects` + `dialogue_runs` + `dialogue_idempotency` + `pending_image_jobs` + `jobs-ledger`）**
  - 解决审批票据、运行状态、幂等账本与作品归档跨文件不一致的核心痛点；开启影子读验收后切主读。
  - *回退方式*：`YZ_STORAGE_BACKEND=legacy` 或回退开关提交。

- **步骤 D3（第二批迁移：核心创作工作室 JSON — `dialogues`、`characters`、`comics`、`video_projects`、`music`、`knowledge`、`agent-os`）**
  - 按工作室逐表开启影子读 → 校验 → 切主读；写入 `comics` + `project_work_links` 合并为单一 SQLite 事务，彻底消灭“已写盘未归档”中间态。
  - *回退方式*：每张表独立特性开关，按表回退。

- **步骤 D4（第三批迁移：合并 `history.sqlite3`、`design_studio.sqlite`、`novels.db` 到 `yuncai.sqlite`）**
  - 通过 `ATTACH DATABASE` 在单事务内无损搬表并校验行数与哈希；原 3 个 `.sqlite` 改名 `.migrated.bak`。
  - *回退方式*：改名恢复旧库 + 回退连接路径。

- **步骤 D5（收尾：清理 `store_mutex` / `FileLock` 业务表调用与旧 JSON 影子代码）**
  - 稳定运行 2 个版本后移除旧双写逻辑，仅对保留的引导小 JSON 保留原子写。

---

## 4. 风险和回滚方案

### 4.1 主要风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| **Windows 文件句柄占用导致备份或改名失败** | 杀毒软件/旧连接占用 `.sqlite` 或 `.json` 时 `rename` 返回 `os error 5/32` | 备份采用只读拷贝（对 SQLite 用 `rusqlite::backup::Backup` 在线热备）；`rename` 复用指数退避重试，失败立即中止迁移保留原状。 |
| **WAL 文件过大或遗漏 `-wal` 备份** | 用户手工复制 `.sqlite` 时漏拷 `-wal` 导致丢最新数据 | 启动/退出与备份前均显式执行 `PRAGMA wal_checkpoint(TRUNCATE)`；导出/备份功能统一打包主库。 |
| **影子读性能开销** | `dialogues.json` 较大时每次双读翻倍 IO | 影子读仅在测试/验收与显式灰度开关启用，且对单次读取设耗时观测；验证通过后立即切入 `SqlitePrimary`。 |
| **版本降级打开新库** | 老安装包不认识新 schema 列导致反序列化或 SQL 报错 | `schema_migrations` 启动检查 `db_version > app_max_version` 直接报错拒绝启动，并指引使用备份目录恢复。 |

### 4.2 崩溃注入测试矩阵（迁移上线前必过）

在 `yz-store` 单元测试中引入受 `#[cfg(test)]` 控制的 `FailPoint` 钩子，逐一模拟 5 类崩溃场景并断言零数据丢失：

1. **备份阶段中断**：写完一半备份文件时注入故障 → 下次启动检测 `manifest.sha256` 缺失，清理半残备份目录并完整重跑，原 JSON 毫发无损。
2. **迁移事务中途崩溃**：导入 `comics` 第 5 条后直接丢弃连接/模拟断电 → SQLite 自动回滚整个 `BEGIN IMMEDIATE` 事务，`migration_journal` 无完成标记，重启后可幂等重跑并 100% 成功。
3. **写完但未 checkpoint 崩溃**：写入 WAL 后模拟进程强杀（不执行 `Drop`）→ 重启打开 `yuncai.sqlite` 自动重放 WAL，`PRAGMA integrity_check == "ok"` 且最后一条已提交数据完整可读。
4. **旧 JSON 半截/损坏**：输入截断的 `dialogues.json` 或非法 UTF-8 → 迁移拒绝静默清空，将原件保留为 `.corrupt`，返回明确错误码并保持其余正常文件可迁移。
5. **双进程并发启动迁移**：两个进程同时调用 `migrate_if_needed` → 通过 `BEGIN IMMEDIATE` 串行化，进程 B 等待 `busy_timeout` 后看到 `schema_migrations` 已存在对应版本直接跳过，不重复写入也不报错。

---

## 5. 验收标准

1. **零数据丢失实测**：构造包含全部 30+ 业务 JSON 与 3 个旧 SQLite 库的真实体量用户数据目录（含中文/特殊字符、多版本修订稿、待审批票据与历史成图），执行全量迁移后行数、主键、字段哈希校验 **100% 一致**。
2. **崩溃注入测试全绿**：上述 5 类 `FailPoint` 崩溃注入测试与双进程并发压力测试（50 并发读写 + 审批）全部 0 失败、0 `SQLITE_BUSY`、0 数据丢失。
3. **跨实体事务原子性**：作品写入与 `project_work_links` 归档在单一事务内提交，注入故障后不再出现“已落盘未归档”的孤儿状态。
4. **性能指标**：对话发送与审批单次写盘延迟在 1,000 条历史消息规模下保持 < 20 ms（不再随全量历史线性膨胀）。
5. **回退演练通过**：从 `SqlitePrimary` 切回 `legacy` 及反向导出新增数据端到端演练通过。
