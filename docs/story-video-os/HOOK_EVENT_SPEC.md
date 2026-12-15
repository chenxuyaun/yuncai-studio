# HOOK_EVENT_SPEC · 四态生命周期、Story Commit Barrier、事务型 Outbox 与增量失效规范（P0 冻结版）

> **文档状态**：P0 待审冻结规格（v1.0.0）  
> **目标模块**：`crates/yz-story-video` + 复用 `engine/harness` 检查点与 `dialogue_media.rs` 幂等对账语义  
> **跨模块关联**：与 `STORY_SCHEMA.md`、`ASSET_SCHEMA.md`、`JEV_PROTOCOL.md` 共享同一 SQLite 事务边界

---

## 1. 核心不变量（Design Invariants）

1. **生成成功 ≠ 事实已提交**：模型返回一张图片或一段 MP4，只代表进入 `generated`；绝不允许在生成刚返回、尚未完成观测与审核时就篡改全局资产状态、角色认知或线索进度。
2. **业务写库与事件发布同事务原子提交（Transactional Outbox）**：在单机 SQLite WAL 中，业务表更新（如 `takes`/`shots`/`asset_story_states`）与 `domain_events` + `event_outbox` 写入必须位于**同一个 `BEGIN IMMEDIATE ... COMMIT` 事务**里，从根源消灭“状态改了但 Hook 漏触发”或“Hook 发了但库没落盘”的双写分裂。
3. **Hook 消费严格幂等（At-Least-Once + Idempotent Consumer）**：每个 Hook 消费者按 `(event_id, hook_name)` 记录去重表 `hook_executions`；进程崩溃重启后重放未完成 Outbox 条目不会造成资产状态重复累加、重复标脏或重复扣费。
4. **并行草稿允许，权威提交串行（Speculative Parallelism + Serial Story Commit Barrier）**：同场景下互无强状态依赖的镜头允许并发生成候选 `Take` 提速，但写入全局叙事真相（`Committed`）必须严格按集内镜头序受 **Story Commit Barrier** 约束，防止后镜先提交污染前镜因果。
5. **外部付费任务诚实对账**：复用云章 `dialogue_media.rs` / `dialogue_video.rs` / `job_store.rs` 的重启恢复铁律——进程崩溃时已提交外部但结果未知的 Take 标记为 `reconcile_pending`，先查上游真实状态，绝不盲目二次扣费。

---

## 2. 产物四态生命周期状态机

每个生产产物（尤其是 `Take` 与关联 `Shot`）严格沿以下状态推进，禁止越级跳转：

```text
                ┌────────────────────────────────────────────────────┐
                ▼                                                    │ (靶向修复：创建新 Take)
[planned] ──▶ [generated] ──▶ [observed] ──▶ [reviewed] ──▶ [committed]
                 │               │               │               │
                 ▼               ▼               ▼               ▼
         [failed /         [failed /       [rejected /        [stale]
      reconcile_pending]  corrupt_media]  repair_required]  (上游变更标脏)
```

| 状态 | 进入条件（严格定义） | 允许执行的动作 | 是否影响全局故事/资产真相？ |
| --- | --- | --- | --- |
| **`generated`** | 外部/本地模型产出产物，完成文件流式下载并落盘至 CAS（已拿到 `cas_sha256`） | 触发观察器（Media Probe + 抽首/中/尾帧） | **否**（仅候选态） |
| **`observed`** | 已完成确定性媒体观测：校验魔数（PNG/JPEG/MP4 `ftyp`）、读取真实分辨率/FPS/时长/音频轨、对视频抽取首/中/尾帧写入 CAS 并计算帧差指标 | 触发 JEV（L1 + L2 + 按需 L3）评审 | **否**（已有客观证据） |
| **`reviewed`** | JEV 产出完整 `JevReport`（`verdict ∈ {PASS, PASS_WITH_WARNINGS}`）；或 `HUMAN_REVIEW_REQUIRED` 经作者明确点选通过 | 进入 **Story Commit Barrier** 检查，准备提交 | **否**（待提交态） |
| **`committed`** | 通过 `COMMIT_GATE`（含前序 Barrier 校验与必要审批），在单个 SQLite 事务中设为 `Shot.active_take_id` 并写入 `shot.committed` Outbox 事件 | 由事务后 Hook 投影更新资产时间态、叙事图谱、线索状态，并解锁下一镜提交 | **是**（权威事实） |
| **`stale`** | 原先 `committed` 或 `planned` 的镜头，因上游 `AssetVersion` / `AssetStoryState` / 前序 `Shot` 状态变化被依赖图 Hook 标脏 | 展示精确失效原因，允许一键增量重算受影响镜头 | 保留旧成片可预览，但**禁止直接用于最终定版导出** |

---

## 3. Story Commit Barrier（故事提交屏障）

为防止长剧情中状态错乱，`Shot N` 尝试从 `reviewed` 进入 `committed` 时，必须在 SQLite `BEGIN IMMEDIATE` 事务内通过以下 4 条硬屏障检查（任一不满足则拒绝提交并返回结构化 `PRD_COMMIT_BARRIER_BLOCKED`）：

1. **序位屏障（Order Barrier）**：在同一 `episode_id` 内，所有 `episode_shot_order < N` 且声明了对同一实体/道具/场景有 `end_state_deltas` 的前序镜头必须已处于 `committed` 状态（若启用严格模式 `strict_serial_commit = true`，默认开启，则要求 `N - 1` 必须已 `committed`）。
2. **版本屏障（Freshness Barrier）**：当前 `Take` 所绑定的 `ReferencePack` 引用的所有 `AssetVersion` 与前序 `AssetStoryState` 仍为当前最新有效版本（未被中途修改导致 `stale`）。
3. **证据屏障（Evidence Barrier）**：当前 `Take` 必须拥有 `observation_json` 与最新一版无未解 `blocker` 的 `JevReport`（或作者显式签名的覆盖确认记录 `human_override_reason`）。
4. **状态无冲突屏障（Delta Consistency Barrier）**：本镜 `end_state_deltas` 的 `fromValue` 与当前时刻图谱/资产表里的权威值一致（例如本镜宣称“把银戒从桌面拿起”，则提交瞬间银戒权威状态必须确实在桌面，而不能已被前镜销毁）。

> **并发提速与屏障的配合**：用户批跑 12 个镜头时，引擎可以同时并发生成 Shot 1、2、3 的候选首帧（若它们无尾帧强接戏依赖），但当 Shot 3 比 Shot 2 先完成评审时，Shot 3 会安全停留在 `reviewed (waiting_commit_barrier: sh_002)`，待 Shot 2 `committed` 并跑完状态 Hook 后自动唤醒 Shot 3 的 `COMMIT_GATE` 检查！

---

## 4. 领域事件目录（Domain Event Catalog）

所有事件采用 `<aggregate>.<action>.v1` 命名，统一带 `event_id`（`evt_...`）、`story_id`、`aggregate_kind`、`aggregate_id`、`causation_id`（触发源事件/运行 ID）、`correlation_id`（所属一次创作 Run ID）、`idempotency_key`、`payload_json`、`occurred_at`。

| 事件名 (`event_type`) | 发出时机 | 典型订阅 Hook |
| --- | --- | --- |
| `story.bible_committed.v1` | Story Bible 新版本经确认保存 | 实体图谱同步 Hook、线索注册表初始化 Hook、下游变更标脏 Hook |
| `asset.version_activated.v1` | 某资产切换或批准新 `AssetVersion` | 依赖图增量标脏 Hook（仅标脏消费该资产的 `ReferencePack` 与 `Shot`） |
| `asset.state_committed.v1` | 资产故事时刻状态正式提交 | 后续镜头资产状态校验 Hook |
| `shot.planned.v1` | `StoryFilmDsl` 与 `ReferencePack` 冻结完成 | 依赖边写入 Hook（登记 `asset_dependencies`） |
| `take.generated.v1` | 图像或视频 Take 落盘 CAS | 媒体观测 Hook（自动执行 Probe + 抽首/中/尾帧） |
| `take.observed.v1` | 媒体观测完成并写回 `observation_json` | JEV 自动评审调度 Hook |
| `jev.reviewed.v1` | JEV 报告落盘 | 靶向修复路由 Hook / 人工审批通知 Hook / 自动触发 `COMMIT_GATE` Hook |
| `shot.committed.v1` | **核心提交事件**：某镜头通过 Commit Barrier 正式提交 | ① 资产时间态投影 Hook<br>② 叙事图谱（实体关系/事件因果/角色认知）投影 Hook<br>③ 伏笔/反转进度更新 Hook<br>④ 唤醒等待 Barrier 的后续镜头 Hook<br>⑤ 生产经验候选提取 Hook（若该镜经历过修复→采纳） |
| `shot.rolled_back.v1` | 作者回退某镜的已提交状态或替换 `active_take_id` | 状态快照回滚 Hook + 仅沿状态消费链标脏受影响下游镜头 Hook |
| `downstream.marked_stale.v1` | 依赖图计算出受影响对象并标记 `stale` | 前端增量重算提示推送 + 导出门禁锁定 |
| `episode.exported.v1` | FFmpeg 拼接/混音/字幕导出成片并校验可播放 | 云章作品索引 `project_work_links` 刷新 + CAS 引用登记 |

---

## 5. 事务型 Outbox 与幂等 Hook 执行协议

### 5.1 原子写入流程（Rust + SQLite）

```text
BEGIN IMMEDIATE;
  1. 执行状态校验与业务表写入（如 UPDATE shots SET lifecycle_state='committed', active_take_id=?）
  2. INSERT INTO domain_events (...)
  3. INSERT INTO event_outbox (outbox_id, event_id, status='pending', available_at=now, attempts=0)
COMMIT;
```

### 5.2 Outbox 派发器与消费幂等规则

- **单机进程内轻量 Worker**（由 `yz-story-video` 启动，随 Tauri / `saios_server` 生命周期运行，无需 Redis/Celery）：
  1. 以租约方式认领 `status = 'pending'` 且 `available_at <= now` 的 Outbox 记录（按 `seq_no ASC` 保证同故事内严格有序）；
  2. 根据事件类型查找已注册的确定性 Hook 列表；
  3. 对每个 Hook，在事务内检查 `hook_executions(event_id, hook_name)`：
     - 若已为 `succeeded` → **直接幂等跳过**；
     - 否则执行 Hook 投影逻辑，并在同一事务中写入 `hook_executions(status = 'succeeded')`；
  4. 所有订阅 Hook 均成功后，将 `event_outbox.status` 置为 `dispatched`；
  5. 若某 Hook 失败：记录 `last_error`，指数退避重试（最多 5 次）；耗尽后落入 `dead_letter` 并向前端显式告警（**永不静默丢弃事件**），支持修复后按 `event_id` 一键重放。

### 5.3 核心内置 Hooks 行为契约

1. **`StateProjectionHook`（监听 `shot.committed.v1`）**：
   - 读取本镜 `end_state_deltas` 与实测尾帧 `end_frame_cas_sha256`；
   - 关闭相关资产上一条 `asset_story_states` 的 `valid_to_clock`（设为本镜时间），插入新的 `commit_status = 'committed'` 状态记录；
   - 将相关 `nkg_events` 从 `planned` 更新为 `committed`。
2. **`ClueAndEpistemicHook`（监听 `shot.committed.v1`）**：
   - 按本镜声明更新 `clues.status`（`planned → planted → reinforced → revealed`）；
   - 按 `knows / suspects / believes_false` 增量写入 `nkg_character_knowledge`，为后续镜头防剧透提供权威依据。
3. **`DependencyStaleHook`（监听 `asset.version_activated.v1`、`shot.rolled_back.v1`、`story.bible_committed.v1`）**：
   - 在 `asset_dependencies` 上做有向 BFS 遍历，找到所有受影响的 `ReferencePack`、`Shot` 和 `Episode` 导出记录；
   - 仅将受影响且未 `pin_locked` 的镜头标为 `lifecycle_state = 'stale'`，并写入精准 `stale_reason`（如 `"资产「雕花银戒」已更新至 v2"`）；未受影响镜头保持 `committed`。
4. **`BarrierWakeupHook`（监听 `shot.committed.v1`）**：
   - 检查同集下一顺位镜头是否正处于 `reviewed` 且阻塞原因为等待本镜；若是，自动触发其 `COMMIT_GATE` 评估。
5. **`CasRefIntegrityHook`（监听 `take.generated.v1`、`asset.version_activated.v1`、`episode.exported.v1`）**：
   - 同步维护 `asset_cas_refs` 引用表，保障共享 CAS 素材在仍有任意历史 Take、资产版本或作品引用时永不被 GC 误删。

---

## 6. 回滚、时间旅行与跨重启对账

- **单镜换 Take（Rollback & Re-commit）**：
  - 允许用户在 `Shot #3` 已有 `Take #1 (committed)` 时，选择 `Take #2` 重新提交；
  - 系统先撤销 `Shot #3` 由 `Take #1` 写入的状态投影（标记 `rolled_back`，保留审计历史），再提交 `Take #2`；
  - 若 `Take #2` 的 `end_state_deltas` 与 `Take #1` 一致且不接尾帧，则后续镜头**仅做轻量视觉衔接提醒、不必强制全重跑**；若状态变化或依赖尾帧，则精准标脏受影响的后续镜头。
- **跨重启恢复（对齐云章 `dialogue_video.rs` / `job_store.rs`）**：
  - 启动时扫描两类未完成记录：
    1. `event_outbox.status IN ('pending', 'processing')` → 自动重新派发，靠 `hook_executions` 幂等收敛；
    2. `takes.lifecycle_state = 'reconcile_pending'` 或存在 `upstream_job_id` 但未终态的 Take → 按提交时锁定的 `(provider_id, protocol, model_id, provider_base_url)` 主动向原上游查单：已成功则立即流式补下进入 `generated → observed`；上游明确失败则记 `failed`；上游不可达则保持 `reconcile_pending` 并允许手动重试对账，绝不重下单。

---

## 7. SQLite 权威表结构（`story_video.sqlite` — Event / Outbox / Hook / Run 域）

```sql
CREATE TABLE IF NOT EXISTS domain_events (
  seq_no INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  story_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_kind TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  causation_id TEXT,
  correlation_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_outbox (
  outbox_id TEXT PRIMARY KEY,
  seq_no INTEGER NOT NULL UNIQUE REFERENCES domain_events(seq_no) ON DELETE CASCADE,
  event_id TEXT NOT NULL UNIQUE REFERENCES domain_events(event_id) ON DELETE CASCADE,
  story_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  locked_until INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hook_executions (
  event_id TEXT NOT NULL REFERENCES domain_events(event_id) ON DELETE CASCADE,
  hook_name TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  result_json TEXT,
  error_message TEXT,
  executed_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, hook_name)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT,
  harness_run_id TEXT,
  goal_summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  checkpoint_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS paid_call_idempotency (
  scoped_key TEXT PRIMARY KEY,
  story_id TEXT NOT NULL,
  shot_id TEXT,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  pid INTEGER NOT NULL,
  upstream_job_id TEXT,
  take_id TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_poll ON event_outbox(status, available_at, seq_no);
CREATE INDEX IF NOT EXISTS idx_events_story_seq ON domain_events(story_id, seq_no);
CREATE INDEX IF NOT EXISTS idx_runs_story_status ON workflow_runs(story_id, status);
```

> **与 Harness 的关系声明**：`workflow_runs.harness_run_id` 显式引用 `engine/harness` 的执行账本 ID，供前端在现有任务/审批体系内查看与恢复，不与 Harness 产生双头真理冲突。
