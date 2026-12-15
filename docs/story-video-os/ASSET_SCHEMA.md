# ASSET_SCHEMA · 全局资产库、时间态状态机、Reference Pack 与模型能力矩阵（P0 冻结版）

> **文档状态**：P0 待审冻结规格（v1.0.0）  
> **目标模块**：`crates/yz-story-video`（SQLite WAL + 复用 `design_db.rs` SHA-256 CAS）  
> **跨模块关联**：与 `STORY_SCHEMA.md`、`JEV_PROTOCOL.md`、`HOOK_EVENT_SPEC.md` 共享 ID 与事务边界

---

## 1. 核心不变量（Design Invariants）

1. **身份（Identity）与故事时刻状态（Story-Time State）严格分离**：
   - `Asset`（身份）定义“**这是谁 / 这是什么**”（面容骨架、瞳色、房间建筑结构、戒指材质与花纹）；
   - `AssetVersion`（版本）定义“**设计师迭代出的视觉稿修订**”（v1 初稿 → v2 调整发型 → v3 定稿）；
   - `AssetStoryState`（故事时刻状态）定义“**在某个故事时间点它长什么样、处于什么状态**”（风衣干燥 vs 雨淋湿透右袖撕裂；台灯完好 vs 倾倒熄灭；银戒在桌面 vs 戴在林砚左手食指）。
2. **所有视觉资产必须内容寻址（CAS）且引用受保护**：图片/视频/音频实体文件统一复用云章 `<data_root>/assets/cas/<sha256>`（与 `apps/studio/src-tauri/src/design_db.rs` 一致），由 `asset_cas_refs` 计数，引用计数归零前严禁物理删除。
3. **Reference Pack 是镜头生成的唯一参考输入合同**：生图/生视频调用严禁临时拼散乱本地路径；必须先冻结一份不可变 `ReferencePack`（记录具体 `asset_version_id`、`state_version_id`、参考槽位优先级与 SHA-256 哈希），以确保可复现与增量重算。
4. **Provider 能力显式声明，严禁静默降级**：火山方舟 Seedance、硅基流动 Wan2.2-14B、Muse、SCNet、ComfyUI 的最大参考图数、支持时长、分辨率、首尾帧、原生音频能力全部登记在 `ProviderCapability` 注册表；超出能力上限时必须明确走裁剪策略或提示切换，禁止静默丢弃参考图却假装支持。

---

## 2. 六大资产家族与作用域

| 家族 (`asset_family`) | 典型内容 | 必选视觉槽位（Visual Slots） | 典型 Story-Time State 字段 |
| --- | --- | --- | --- |
| `character` | 主角、配角、反派 | `front_sheet`（正面半身/全身）、`side_back_sheet`（三视图）、`expression_sheet`（可选）、`voice_sample`（可选） | `outfit`, `injuries`, `wetness_dirt`, `held_props[]`, `worn_props[]`, `emotion_baseline`, `alive_status`, `location_id` |
| `location` | 书房、雨夜街道、大厅 | `establishing_wide`（全景建立）、`interior_angles[]`（多角度参考）、`lighting_variants[]`（昼/夜/停电） | `time_of_day`, `weather`, `lighting_state`, `damage_state`, `key_props_placement{}` |
| `prop` | 银戒、密钥、信件、武器 | `hero_closeup`（特写定妆）、`scale_reference`（比例参考） | `owner_entity_id`, `location_ref`, `condition`（完好/破损/激活）, `visibility`（隐藏/暴露/销毁） |
| `faction` | 组织、阵营、家族 | `emblem_crest`（徽章）、`palette_uniform`（制服与配色） | `public_stance`, `power_level`, `controlled_locations[]`, `relations_map{}` |
| `style` | 全局电影影调、色彩圣经 | `color_script`（色板参考）、`style_anchor_frame`（定调样图） | `lens_language`, `color_palette`, `film_grain_level`, `forbidden_styles[]` |
| `audio` | 角色声线、主题配乐、环境底噪 | `voice_ref_clip` / `bgm_stem` / `ambience_loop` | `volume_db`, `tempo_bpm`, `mood_tag` |

- **作用域（`scope`）**：默认 `story`（当前故事隔离）；用户显式提升后可标记为 `project`（项目共享）或 `library`（跨项目复用，引用时必须做不可变快照拷贝，避免改旧剧把新剧改坏）。

---

## 3. 核心数据结构（Identity / Version / Story-Time State）

### 3.1 `Asset`（身份层）

```json
{
  "assetId": "ast_char_lin",
  "storyId": "sty_golden_ring_01",
  "projectId": "prj_demo_01",
  "entityId": "ent_char_lin",
  "assetFamily": "character",
  "scope": "story",
  "name": "林砚",
  "aliases": ["林先生", "砚哥"],
  "canonicalSpec": {
    "identityLockPrompt": "28岁东亚男性，偏瘦清俊轮廓，黑色微乱短发，深褐色沉静眼眸，左眉尾有一道极细旧疤",
    "immutableTraits": ["男性", "28岁", "黑短发", "左眉尾细疤"],
    "forbiddenDrift": ["金发", "络腮胡", "儿童化", "动漫二次元画风"]
  },
  "activeVersionId": "asv_lin_v2",
  "lockStatus": "locked",
  "createdAt": 1764200000000,
  "updatedAt": 1764200100000
}
```

### 3.2 `AssetVersion`（设计版本层）

每次修改角色定妆图、三视图或核心提示词都会生成新 `AssetVersion`（不可变），并触发依赖图失效检查：

```json
{
  "versionId": "asv_lin_v2",
  "assetId": "ast_char_lin",
  "versionNo": 2,
  "parentVersionId": "asv_lin_v1",
  "approvalStatus": "approved",
  "visualSlots": [
    {
      "slot": "front_sheet",
      "casSha256": "a1b2c3...",
      "width": 1024,
      "height": 1536,
      "generatorModel": "doubao-seedream-4-5-251128",
      "promptSnapshot": "..."
    },
    {
      "slot": "side_back_sheet",
      "casSha256": "d4e5f6...",
      "width": 1536,
      "height": 1024,
      "generatorModel": "doubao-seedream-4-5-251128",
      "promptSnapshot": "..."
    }
  ],
  "specDeltaNote": "微调深灰长风衣领口质感，锁定正面与三视图一致性",
  "createdAt": 1764200100000
}
```

### 3.3 `AssetStoryState`（故事时刻状态层）

记录某资产在故事逻辑时间轴上的状态切片；**只有 `commit_status = 'committed'` 的状态对后续镜头权威生效**：

```json
{
  "stateId": "ass_su_ep1_s5",
  "assetId": "ast_char_su",
  "storyId": "sty_golden_ring_01",
  "baseVersionId": "asv_su_v1",
  "validFromClock": { "dayIndex": 1, "phase": "NIGHT", "orderIndex": 50, "displayTime": "DAY_001_NIGHT" },
  "validToClock": null,
  "causedByShotId": "sh_005",
  "causedByEventId": "nev_005_su_breaks_in",
  "statePayload": {
    "outfit": "深色湿透长外套，右袖口撕裂约8厘米",
    "injuries": ["右前臂浅划伤渗血"],
    "wetness": "heavy_rain_soaked",
    "heldProps": [],
    "wornProps": [],
    "locationAssetId": "ast_loc_study"
  },
  "stateVisualOverrideCasSha256": "9f8e7d...",
  "commitStatus": "committed",
  "createdAt": 1764200500000
}
```

---

## 4. Reference Pack（镜头参考包协议）

每个 `Shot` 在生成首帧图片或视频前，由 **Reference Pack Assembler** 根据 `StoryFilmDsl` + 当前 `story_clock` + 目标模型槽位预算，编译并冻结一份不可变 `ReferencePack`：

### 4.1 槽位优先级排序（当模型参考图数量受限时严格按优先级裁剪）

| 优先级 | 槽位角色 (`role`) | 来源 | 不可裁剪性 |
| --- | --- | --- | --- |
| **P0（最高）** | `first_frame` | 当前镜头已审核通过的首帧（仅视频阶段） | 视频 I2V 必选 |
| **P1** | `hero_character_identity` | 本镜主表演角色的 `AssetVersion` 正面/三视图（或带当前 `stateVisualOverride` 的状态图） | 主角出镜必选 |
| **P2** | `hero_prop_or_secondary_char` | 关键交互道具（如银戒）或第二出场角色 | 若槽位不足，转为文本锚定 + 记录 `degraded_slots[]` |
| **P3** | `location_anchor` | 当前场景对应时段/灯光状态图（如停电后的书房） | 场景切镜首镜必选 |
| **P4** | `prev_shot_tail_frame` | 上一镜 `end_frame_cas_sha256`（仅同场景连续接戏时启用） | 接戏镜头高优 |
| **P5** | `style_anchor` | 剧集全局 `style` 资产的 `style_anchor_frame` | 若槽位耗尽，降级为 `style_prompt` 文本约束 |

### 4.2 `ReferencePack` 冻结结构

```json
{
  "packId": "rfp_sh004_v1",
  "shotId": "sh_004",
  "stage": "keyframe",
  "targetProviderId": "volcengine_ark",
  "targetModelId": "doubao-seedream-4-5-251128",
  "maxSlotsBudget": 4,
  "packHash": "sha256:...",
  "items": [
    {
      "slotIndex": 1,
      "role": "hero_character_identity",
      "assetId": "ast_char_lin",
      "assetVersionId": "asv_lin_v2",
      "stateId": "ass_lin_ep1_s1",
      "casSha256": "a1b2c3...",
      "weight": 1.0,
      "promptAlias": "图1（林砚）"
    },
    {
      "slotIndex": 2,
      "role": "hero_prop_or_secondary_char",
      "assetId": "ast_prop_ring",
      "assetVersionId": "asv_ring_v1",
      "stateId": "ass_ring_on_desk",
      "casSha256": "b7c8d9...",
      "weight": 0.9,
      "promptAlias": "图2（雕花银戒）"
    },
    {
      "slotIndex": 3,
      "role": "location_anchor",
      "assetId": "ast_loc_study",
      "assetVersionId": "asv_study_v1",
      "stateId": "ass_study_rain_night",
      "casSha256": "c1d2e3...",
      "weight": 0.8,
      "promptAlias": "图3（雨夜旧书房）"
    }
  ],
  "degradedSlots": [
    { "role": "style_anchor", "reason": "slot_budget_reserved", "fallback": "injected_into_visual_prompt" }
  ],
  "createdAt": 1764200600000
}
```

---

## 5. 依赖图与增量失效（Dependency Graph & `STALE`）

任何资产更新都不得“全集盲目重跑”。系统维护有向依赖表 `asset_dependencies`：

```text
AssetVersion (asv_ring_v2) ──▶ ReferencePack (rfp_sh003, rfp_sh004, rfp_sh011, rfp_sh012)
                                  └──▶ Shot (sh_003, sh_004, sh_011, sh_012) → 标记 lifecycle_state = 'stale'
                                                                                (sh_001, sh_002, sh_005..sh_010 保持 committed 不重跑!)
```

- **依赖边类型**：`uses_asset_version`、`uses_asset_state`、`inherits_prev_tail_frame`、`derived_from_keyframe`、`included_in_export`。
- **强失效 vs 弱提示**：
  - 修改 `AssetVersion` 激活版本或 `AssetStoryState` 视觉状态 → 下游直接依赖该资产的未锁定镜头标记 `stale`（若用户手动 `pin_locked = true` 则标记 `stale_pinned`，提示用户决定是否重跑）。
  - 修改 `Shot N` 且其 `end_state_deltas` 发生结构性变化 → 仅沿事件因果图与资产状态链向后续真正消费该状态的镜头传播 `stale`。

---

## 6. Provider Capability Matrix（云章多模型能力适配规格）

所有图像/视频供应商密钥继续严格保存在 Windows 凭据管理器（`YunZhang/Model/<id>`，见 `apps/studio/src-tauri/src/models.rs`），`crates/yz-story-video` 定义统一 `MediaProviderCapability` 能力契约，彻底消除硬编码协议分叉：

| Provider 协议 (`protocol`) | 代表模型 | 介质 | 输入模态支持 | 时长 / 分辨率 | 异步与取消协议 | 云章现状 |
| --- | --- | --- | --- | --- | --- | --- |
| `volcengine_seedream` | `doubao-seedream-4-5-251128` | Image | T2I + 多参考图（I2I/参考融合） | 多画幅 `16:9 / 9:16 / 1:1 / 3:2` | 同步返回 + 本地 CAS 落盘 | **已有 Key & 适配器**（复用 `VolcengineProvider`） |
| `volcengine_seedance` | `doubao-seedance-*`（模型 ID 可配置） | Video | `text`, `first_frame`, `last_frame`, `reference_image`（多图参考）, 可选原生 `generate_audio` | 按所选模型能力（典型 5s/10s，720p/1080p） | `POST /api/v3/contents/generations/tasks` → `GET /{id}` → `DELETE /{id}` | **P0 新增适配器**（复用本机已有 Ark Key） |
| `siliconflow_wan` | `Wan-AI/Wan2.2-I2V-A14B`, `Wan-AI/Wan2.2-T2V-A14B` | Video | `text`, `first_frame`（单首帧高稳 I2V） | 5s，480p / 720p | `POST /v1/video/submit` → `POST /v1/video/status`（无上游取消时诚实标 `unsupported`） | **P0 新增适配器**（复用本机已有硅基流动 Key） |
| `muse_video` | `muse-video` / 配置模型 ID | Video | `first_frame` + prompt | 5s / 6s / 8s / 10s | 复用 `muse_video.rs` | **已有实现**（已修 model ID 透传） |
| `scnet_bridge` | `wan2.2-ti2v-5b` / `cosmos3-nano` / `svd-xt` | Video | 本地/远端桥接实验通道 | 2s–5s | 复用 `scnet_video.rs` | **已有实现**（降级/实验兜底） |
| `comfyui_local` | 本地工作流模板 | Image/Video | ControlNet / IP-Adapter / 局部重绘 | 自定义 | 复用 `comfy.rs` | **可选本地扩展**（未启动诚实报错） |

### 6.1 统一 Provider Adapter Trait（Rust 抽象）

```rust
pub struct VideoProviderCapabilities {
    pub protocol: String,
    pub supports_t2v: bool,
    pub supports_first_frame: bool,
    pub supports_last_frame: bool,
    pub max_reference_images: usize,
    pub supports_native_audio: bool,
    pub supported_durations_sec: Vec<u32>,
    pub supported_ratios: Vec<String>,
    pub supports_cancel: bool,
    pub download_url_ttl_hint_sec: Option<u64>,
}
```

- **下载防过期铁律**：商业视频 URL（如 Ark 24h、SiliconFlow 短时链接）在轮询命中 `succeeded` 时**立即流式下载并校验魔数（`ftyp`/MP4）落盘到 CAS**，下载失败时状态记为 `download_failed` 允许断点重下而不重扣费（沿用 `dialogue_video.rs` 已有口径）。

---

## 7. SQLite 权威表结构（`story_video.sqlite` — Asset 域）

```sql
CREATE TABLE IF NOT EXISTS assets (
  asset_id TEXT PRIMARY KEY,
  story_id TEXT REFERENCES stories(story_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  entity_id TEXT,
  asset_family TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'story',
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  canonical_spec_json TEXT NOT NULL,
  active_version_id TEXT,
  lock_status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_versions (
  version_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  parent_version_id TEXT,
  approval_status TEXT NOT NULL DEFAULT 'candidate',
  visual_slots_json TEXT NOT NULL,
  spec_delta_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(asset_id, version_no)
);

CREATE TABLE IF NOT EXISTS asset_story_states (
  state_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  base_version_id TEXT NOT NULL REFERENCES asset_versions(version_id),
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  caused_by_shot_id TEXT,
  caused_by_event_id TEXT,
  state_payload_json TEXT NOT NULL,
  state_visual_override_cas_sha256 TEXT,
  commit_status TEXT NOT NULL DEFAULT 'planned',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reference_packs (
  pack_id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(shot_id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  target_provider_id TEXT NOT NULL,
  target_model_id TEXT NOT NULL,
  max_slots_budget INTEGER NOT NULL,
  pack_hash TEXT NOT NULL,
  items_json TEXT NOT NULL,
  degraded_slots_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_dependencies (
  dependency_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  upstream_kind TEXT NOT NULL,
  upstream_id TEXT NOT NULL,
  downstream_kind TEXT NOT NULL,
  downstream_id TEXT NOT NULL,
  dependency_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type)
);

CREATE TABLE IF NOT EXISTS asset_cas_refs (
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  cas_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_kind, owner_id, cas_sha256)
);

CREATE INDEX IF NOT EXISTS idx_assets_story_family ON assets(story_id, asset_family);
CREATE INDEX IF NOT EXISTS idx_asset_states_time ON asset_story_states(asset_id, valid_from_day, valid_from_order, commit_status);
CREATE INDEX IF NOT EXISTS idx_asset_deps_upstream ON asset_dependencies(upstream_kind, upstream_id);
CREATE INDEX IF NOT EXISTS idx_asset_deps_downstream ON asset_dependencies(downstream_kind, downstream_id);
```
