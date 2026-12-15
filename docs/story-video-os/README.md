# 云章 Story-to-Video OS · P0 工程规格总览

> **定位**：基于云章本地桌面架构（Tauri 2 + Rust 2024 + 单机 SQLite WAL + `engine/harness` + TypeSafe SystemOne JEV + React 19）的小说转视频智能影视生产系统规范。  
> **实施铁律**：规格先行、底座统一、绝不造第二套任务账本、绝不静默降级或伪造通过状态。

---

## 一、四份 P0 冻结规格索引

| 规格文档 | 职责边界 | 核心产出 |
| --- | --- | --- |
| [STORY_SCHEMA.md](./STORY_SCHEMA.md) | 故事事实源、7 层结构（`Story → Episode → Sequence → Scene → Beat → Shot → Take`）、`StoryFilmDsl`、三提示词分离、三层叙事知识图谱（实体/事件/角色认知）、12 镜头黄金验收夹具 | Story / NKG 表结构（15 张表）与逻辑时钟 `StoryClock` 规范 |
| [ASSET_SCHEMA.md](./ASSET_SCHEMA.md) | 六大资产家族、**身份（Identity）× 版本（Version）× 故事时刻状态（Story-Time State）** 三层分离、冻结 `ReferencePack` 槽位预算、依赖图 `STALE` 传播、多模型 Provider Capability Matrix（含火山方舟 Seedance + 硅基流动 Wan2.2-14B） | Asset / ReferencePack / Dependency / CAS 引用表（6 张表）与 Rust Provider Trait |
| [JEV_PROTOCOL.md](./JEV_PROTOCOL.md) | **三层混合 JEV 引擎**（L1 Rust 硬规则 + L2 TypeSafe SystemOne JEV + L3 按需多模态深审）、7 大决策节点、4 大评估域与标准错误码、**靶向修复路由器**（防全集重跑与烧钱护栏）、受控生产经验记忆 | `jev_reports` / `production_experiences`（2 张表）与 L2 紧凑问答模板 |
| [HOOK_EVENT_SPEC.md](./HOOK_EVENT_SPEC.md) | **四态产物生命周期**（`generated → observed → reviewed → committed`）、**Story Commit Barrier**（4 条硬屏障）、同事务 SQLite **Transactional Outbox**、幂等 Hook 消费、回滚与跨重启诚实对账 | `domain_events` / `event_outbox` / `hook_executions` / `workflow_runs` / `paid_call_idempotency`（5 张表） |

---

## 二、跨规格统一约束速查

- **唯一本地数据库**：`<data_root>/saios/story_video.sqlite`（SQLite WAL + `PRAGMA foreign_keys = ON`，共 28 张规范化业务表与 14 个索引，单事务 ACID）。
- **唯一二进制素材存储**：复用 `<data_root>/assets/cas/<sha256>`（与 `apps/studio/src-tauri/src/design_db.rs` 一致），由 `asset_cas_refs` 保护引用计数。
- **密钥零落盘**：所有模型与 JEV 密钥只存 Windows 凭据管理器（`YunZhang/Model/<id>`、`YunZhang/Jev`），绝不进入 SQLite、Outbox、日志或前端返回值。
- **项目归属桥接**：每个 `Story` 以 `workKey = "story-video:<story_id>"` 接入云章 `project_work_links`，在 `作品` 与 `对话` 之间无损跳转与重开。
- **Rust 内核落点**：新建 workspace crate `crates/yz-story-video`，作为唯一领域真理源供 `apps/studio/src-tauri` 与 `saios_server` 调用。

---

## 三、规格审批后的 P0 代码实施清单（待确认后开工）

1. 在根 `Cargo.toml` 接入 `crates/yz-story-video`，完成 28 张表 SQLite 迁移初始化与全部核心 Rust struct / enum / validator。
2. 实现四态状态机、Story Commit Barrier、Transactional Outbox + 5 个内置幂等 Hook，以及 L1 确定性 JEV 规则引擎（覆盖全部单元测试）。
3. 落地 **火山方舟 Seedance**（`POST /api/v3/contents/generations/tasks`）与 **硅基流动 Wan2.2-14B**（`POST /v1/video/submit`）Provider 适配器并接入现有模型中心与对话视频通道（使用本机已有 Key）。
4. 固化 `fixtures/golden_12_shots.json` 12 镜头悬疑短剧夹具，跑通无界面集成测试（跨镜状态传递、角色防剧透拦截、Commit Barrier 阻塞与唤醒、资产升级触发精确 `STALE` 扩散、崩溃重启 Outbox 幂等重放）。
