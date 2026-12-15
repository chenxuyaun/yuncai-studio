# STORY_SCHEMA · 故事结构、叙事知识图谱与影视描述层规格（P0 冻结版）

> **文档状态**：P0 待审冻结规格（v1.0.0）  
> **目标模块**：`crates/yz-story-video`（Rust 2024 + `rusqlite` WAL）与 `apps/studio` TypeScript 契约  
> **数据落盘**：`<data_root>/saios/story_video.sqlite`（WAL 模式，`PRAGMA foreign_keys = ON`）；大媒体文件复用 `<data_root>/assets/cas/<sha256>`  
> **跨模块关联**：与 `docs/story-video-os/ASSET_SCHEMA.md`、`JEV_PROTOCOL.md`、`HOOK_EVENT_SPEC.md` 共享同一 ID 规范与事务边界

---

## 1. 核心不变量（Design Invariants）

1. **故事是唯一叙事事实源（Single Source of Narrative Truth）**：禁止仅靠上游自然语言 Prompt 链式拼接驱动下游镜头；每个镜头生成前必须从结构化故事表 + 叙事图谱 + 资产时间态读取权威状态。
2. **层级严格正交**：自然语言小说段落不得直接等同于视频镜头；必须经 `Story → Episode → Sequence → Scene → Beat → Shot → Take` 7 层结构逐级编译。
3. **镜头具备显式状态边界**：每个 `Shot` 必须声明 `start_state_ref`（镜头开始时的世界快照/状态断言）与 `end_state_delta`（镜头结束时预期产生的世界状态变更），并在 `Committed` 阶段经 Hook 写入时间线（见 `HOOK_EVENT_SPEC.md`）。
4. **首帧与运动提示词强制分离**：`Shot` 产出的 `StoryFilm DSL` 编译为三条独立提示词：`visual_prompt`（首帧静态画面）、`motion_prompt`（首帧之后的主体与摄影机运动）、`audio_prompt`（对白/音效/配乐线索），严禁混写。
5. **时间线有序且可回溯**：故事内逻辑时间（`story_clock`）与现实创建时间（`created_at` 毫秒时间戳）严格分离；支持闪回、插叙、双线并行，但不破坏因果时间序查询。
6. **兼容云章项目/作品索引**：每个 `Story` 对应云章 `project_work_links` 中的 `workKey = "story-video:<story_id>"`，挂载到 `project_id`，不破坏既有 `novels.db` 与 `design_studio.sqlite`。

---

## 2. 全局 ID、命名与时间约定（4 份规格统一）

| 实体 | ID 前缀 | 示例 | 说明 |
| --- | --- | --- | --- |
| 云章项目 | `prj_` | `prj_01j...` | 复用现有 `design_projects.id` 或新项目 ID |
| 故事（剧集根） | `sty_` | `sty_01j...` | Story-to-Video 顶层作品 |
| 单集 | `ep_` | `ep_001` | 同一 `story_id` 内按 `episode_no` 排序 |
| 场次组 / 段落组 | `seq_` | `seq_001` | 一集内的起承转合大段 |
| 场景 | `sc_` | `sc_001` | 同一时间/空间内的连续戏剧单元 |
| 剧情节拍 | `bt_` | `bt_001` | 具有单一戏剧目的的最小叙事动作 |
| 镜头 | `sh_` | `sh_001` | 视频生成执行单元（对应首帧 + 运动） |
| 拍摄版本（抽卡） | `tk_` | `tk_01j...` | 同一 `shot_id` 下的具体一次生成尝试 |
| 剧本段落 | `par_` | `par_001` | 结构化剧本段落（衔接原著与节拍） |
| 叙事图谱实体 | `ent_` | `ent_char_001` | 关联 `ASSET_SCHEMA` 的 `asset_id` |
| 叙事图谱事件 | `nev_` | `nev_001` | 故事内发生的历史事实节点 |
| 线索 / 伏笔 | `clu_` | `clu_001` | 埋设 → 强化 → 回收全生命周期追踪 |
| 反转节点 | `tws_` | `tws_001` | 关键反转及其前置条件集合 |

- **JSON 序列化**：对外 RPC / TypeScript 使用 `camelCase`（Rust `#[serde(rename_all = "camelCase")]`），SQLite 列名与 Rust 字段使用 `snake_case`。
- **物理时间戳**：统一 UTC Unix 毫秒（`INTEGER`），字段名 `created_at`、`updated_at`。
- **故事内逻辑时间（`StoryClock`）**：由结构化顺序键 `(day_index: i32, phase: String, order_index: i32)` 表达，例如 `day_index = 1, phase = "NIGHT", order_index = 20`，同时保存人类可读标签 `display_time = "DAY_001_NIGHT"`。**所有时间约束查询一律按 `(day_index, order_index)` 比较，不按字符串字典序比较。**

---

## 3. 七层叙事结构定义

```text
Story (全剧/短篇改编根对象)
 └─ Episode (单集，含单集大纲与目标时长)
     └─ Sequence (场次组/戏剧幕，含节奏与情绪弧线)
         └─ Scene (场景：固定时空坐标 + 出场角色 + 环境基调)
             └─ Beat (剧情节拍：单一戏剧目的 + 状态变化声明)
                 └─ Shot (镜头：StoryFilm DSL + 资产绑定 + 首帧/运动/音频提示词)
                     └─ Take (一次实际渲染尝试：候选首帧/视频 + Provider 参数 + JEV 评审记录)
```

### 3.1 Story 与 Story Bible（故事圣经）

`Story` 是剧集级根对象，保存改编配置与当前权威 `StoryBible` 版本（`bible_version: i64`）。

```json
{
  "storyId": "sty_golden_ring_01",
  "projectId": "prj_demo_01",
  "title": "旧书房的银戒",
  "sourceNovelWorkKey": "novel:book_001",
  "adaptationPolicy": {
    "genre": "悬疑/奇幻",
    "visualStyleSummary": "写实电影质感，暖钨丝室内光与雨夜冷蓝窗影对比",
    "aspectRatio": "16:9",
    "targetEpisodeCount": 1,
    "targetEpisodeDurationSec": 60,
    "adaptationFreedom": "faithful_visual",
    "language": "zh-CN"
  },
  "bibleVersion": 1,
  "status": "active",
  "createdAt": 1764200000000,
  "updatedAt": 1764200000000
}
```

`StoryBible` 必须包含 11 个标准分区（允许空数组，不得缺键；任何修改必须递增 `bible_version` 并生成 `story_bible_revisions` 快照）：

| 分区字段 | 类型 | 核心约束 |
| --- | --- | --- |
| `story_overview` | Object | `logline`, `theme`, `tone`, `world_setting`, `target_audience` |
| `main_plot` | Object | `inciting_incident`, `rising_action`, `climax`, `resolution`, `central_conflict` |
| `subplots` | `Vec<SubplotSpec>` | `subplot_id`, `title`, `involved_entities`, `arc_summary`, `intersects_main_at` |
| `character_bible` | `Vec<CharacterProfile>` | `entity_id`, `asset_id?`, `name`, `aliases`, `role_tier`, `personality`, `arc_start`, `arc_end`, `visual_anchors`, `voice_profile` |
| `faction_bible` | `Vec<FactionProfile>` | `entity_id`, `asset_id?`, `name`, `ideology`, `visual_emblems`, `territory`, `default_stance` |
| `world_rules` | `Vec<WorldRuleSpec>` | `rule_id`, `category`, `statement`, `hard_constraints[]`, `violation_examples[]` |
| `timeline_anchors` | `Vec<TimelineAnchor>` | `anchor_id`, `story_clock`, `display_time`, `summary`, `episode_no` |
| `relationships` | `Vec<InitialRelation>` | `source_entity_id`, `target_entity_id`, `relation_type`, `sentiment`, `secret_from[]` |
| `clue_registry` | `Vec<ClueRecord>` | `clue_id`, `prop_or_entity_id?`, `description`, `planted_in`, `payoff_in`, `status` (`planned`/`planted`/`reinforced`/`revealed`/`broken`) |
| `twist_registry` | `Vec<TwistRecord>` | `twist_id`, `summary`, `required_clue_ids[]`, `forbidden_early_reveal_before`, `reveal_shot_id?` |
| `ending_spec` | Object | `ending_summary`, `emotional_payoff`, `required_callbacks[]` |

### 3.2 Episode / Sequence / Scene / ScriptParagraph / Beat

- **`Episode`**：`episode_id`, `story_id`, `episode_no`, `title`, `synopsis`, `target_duration_sec`, `hook_ending`, `status`（`draft | outlined | scripted | storyboarded | producing | completed`）。
- **`Sequence`**：`sequence_id`, `episode_id`, `sort_order`, `title`, `dramatic_arc`（如 `setup / confrontation / turn / cliffhanger`）, `pacing_target`（`slow | medium | fast`）。
- **`Scene`**：`scene_id`, `sequence_id`, `episode_id`, `sort_order`, `title`, `location_asset_id`, `story_clock`, `display_time`, `weather`, `time_of_day`, `lighting_mood`, `present_character_ids[]`, `scene_goal`, `scene_outcome`。
- **`ScriptParagraph`**（衔接小说原著与镜头拆解的中间事实层）：
  ```json
  {
    "paragraphId": "par_001",
    "sceneId": "sc_001",
    "sortOrder": 1,
    "storyClock": { "dayIndex": 1, "phase": "NIGHT", "orderIndex": 10, "displayTime": "DAY_001_NIGHT" },
    "locationAssetId": "ast_loc_study",
    "characterAssetIds": ["ast_char_lin", "ast_char_su"],
    "dramaticPurpose": "主角首次发现失踪银戒，建立悬疑钩子",
    "actionText": "林砚推开半掩的旧木门，台灯冷暖光线下看到桌心静静放着一枚刻纹银戒。",
    "dialogueLines": [
      { "speakerAssetId": "ast_char_lin", "text": "这枚戒指……怎么会在他书桌上？", "emotion": "警觉", "delivery": "压低声音" }
    ],
    "emotion": "疑惑与警觉",
    "plotThreads": ["main"],
    "clueRefs": ["clu_ring_01"],
    "expectedStateChanges": [
      { "entityId": "ent_prop_ring", "field": "visibility", "fromValue": "hidden", "toValue": "discovered_on_desk" }
    ]
  }
  ```
- **`Beat`**：`beat_id`, `scene_id`, `paragraph_id?`, `sort_order`, `beat_type`（`discovery | dialogue | action | reaction | reveal | transition`）, `dramatic_purpose`, `emotional_shift`（`from → to`）, `required_clue_ids[]`, `expected_state_changes[]`。

---

## 4. Shot 与 StoryFilm DSL（结构化影视描述层）

`Shot` 是视频生产的最小调度与验收单元。`StoryFilm DSL` 将导演意图固化为结构化 JSON，作为 Prompt Compiler 与 JEV 的共同输入。

### 4.1 Shot 核心字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `shot_id` | `TEXT PK` | 是 | 全局唯一镜头 ID |
| `story_id` / `episode_id` / `scene_id` / `beat_id` | `TEXT FK` | 是 | 所属上级层级 |
| `sort_order` | `INTEGER` | 是 | 集内播放顺序（全局唯一单调序 `episode_shot_order`） |
| `story_clock` | JSON | 是 | 镜头所属故事时间点 |
| `shot_purpose` | `TEXT` | 是 | 本镜头单一叙事任务（如“特写交代戒指刻纹并让主角戴上”） |
| `duration_sec` | `REAL` | 是 | 目标时长（如 `5.0`，受 Provider 能力表裁剪） |
| `film_dsl` | JSON (`StoryFilmDsl`) | 是 | 结构化摄影、构图、表演、光影、音效、前后状态描述 |
| `reference_pack_id` | `TEXT?` | 否 | 绑定的资产参考包 ID（见 `ASSET_SCHEMA.md`） |
| `compiled_prompts` | JSON (`CompiledShotPrompts`) | 否 | 编译器生成的视觉/运动/音频三提示词 + 源版本指纹 |
| `lifecycle_state` | `TEXT` | 是 | `draft | planned | generated | observed | reviewed | committed | stale` |
| `active_take_id` | `TEXT?` | 否 | 当前选中并推进到下一镜的 `Take` ID |
| `stale_reason` | `TEXT?` | 否 | 若为 `stale`，记录上游变更原因（见 `HOOK_EVENT_SPEC.md`） |

### 4.2 `StoryFilmDsl` 结构定义

```json
{
  "dslVersion": 1,
  "cast": [
    {
      "assetId": "ast_char_lin",
      "stateVersionId": "ass_lin_ep1_s1",
      "screenPosition": "center-left",
      "action": "右手缓慢伸向木桌中央，指尖触碰并拾起银戒",
      "performance": "微皱眉，呼吸放缓，眼神盯住戒面刻纹",
      "emotion": "震惊后迅速克制",
      "eyeline": "down_right_to_desk"
    }
  ],
  "location": {
    "assetId": "ast_loc_study",
    "stateVersionId": "ass_study_rain_night",
    "viewAngle": "interior_desk_medium"
  },
  "props": [
    {
      "assetId": "ast_prop_ring",
      "stateVersionId": "ass_ring_on_desk",
      "prominence": "hero_focus",
      "interaction": "picked_up_by:ast_char_lin"
    }
  ],
  "camera": {
    "framing": "medium_close_up",
    "angle": "slightly_high",
    "lensMm": 50,
    "composition": "三分法前景虚化台灯边沿，银戒位于右中视觉焦点",
    "motion": "slow_push_in",
    "motionSpeed": "slow",
    "continuityAxis": "keep_left_to_right_180_rule"
  },
  "lighting": {
    "keyLight": "暖黄老式黄铜台灯自左侧 45 度打亮桌面与手部",
    "fillAndRim": "窗外雨夜冷蓝微光勾勒人物右肩轮廓",
    "atmosphere": "微尘浮光，低饱和悬疑影调"
  },
  "audio": {
    "dialogue": [
      { "speakerAssetId": "ast_char_lin", "text": "原来它一直在这里。", "emotion": "低沉", "startOffsetSec": 1.2 }
    ],
    "sfx": ["雨滴轻敲玻璃", "金属戒指离开木桌的轻响"],
    "ambience": "深夜老宅静音底噪",
    "musicCue": "低频大提琴悬疑长音渐入"
  },
  "startStateAssertions": [
    { "entityId": "ent_char_lin", "predicate": "holding", "value": "none" },
    { "entityId": "ent_prop_ring", "predicate": "location", "value": "desk_center" }
  ],
  "endStateDeltas": [
    { "entityId": "ent_char_lin", "predicate": "holding", "fromValue": "none", "toValue": "ent_prop_ring" },
    { "entityId": "ent_prop_ring", "predicate": "location", "fromValue": "desk_center", "toValue": "held_by:ent_char_lin" },
    { "entityId": "ent_char_lin", "predicate": "knows", "fromValue": null, "toValue": "clu_ring_01" }
  ],
  "transitionOut": {
    "type": "cut_on_action",
    "nextShotContinuityHint": "下一镜切特写，林砚右手拇指摩挲银戒内侧刻字"
  }
}
```

### 4.3 `CompiledShotPrompts`（三提示词分离）

```json
{
  "compilerVersion": "prompt-compiler-v1",
  "inputHash": "sha256:...",
  "visualPrompt": {
    "positive": "电影中近景，50mm镜头，略俯拍。年轻男子林砚（参考图1身份锁定：黑色短发、深灰风衣）站在老旧木书桌左前方，目光凝视桌面。桌面中央放着一枚复古雕花银戒（参考图2），左手自然垂落，右手尚未触碰桌面。左侧黄铜台灯暖光照明，右侧窗外雨夜冷蓝反光，写实电影质感。",
    "negative": "多人重影、手部畸形、银戒已戴在手上、现代霓虹背景、卡通画风、文字水印"
  },
  "motionPrompt": {
    "positive": "摄影机缓慢平稳向前推进。林砚右手平稳伸向桌面中央，手指稳健捏起银戒并微微抬起端详，眉头轻锁，窗外雨滴光影在墙面轻微晃动，其余室内家具与灯光保持绝对稳定。",
    "negative": "人物脸部漂移、戒指变形消失、整幅画面抖动缩放、背景家具瞬移"
  },
  "audioPrompt": {
    "voiceoverOrDialogue": "林砚（低沉克制）：原来它一直在这里。",
    "sfxDirective": "细微雨打窗玻璃声，第2秒指尖拾起金属戒指的轻微摩擦声",
    "musicDirective": "极低音量大提琴悬疑持续音"
  }
}
```

### 4.4 `Take`（镜头生成尝试实体）

同一 `Shot` 可有多次生成尝试（`take_no = 1, 2, 3...`），**永不覆盖历史 Take**，确保可对比、可回滚、可复盘：
- `take_id`, `shot_id`, `take_no`
- `stage`: `keyframe | video | audio_mux`
- `provider_id`, `protocol`, `model_id`, `provider_params_json`, `seed?`
- `upstream_job_id?`, `idempotency_key`
- `keyframe_cas_sha256?`, `video_cas_sha256?`, `end_frame_cas_sha256?`, `audio_cas_sha256?`
- `lifecycle_state`: `generated | observed | reviewed | committed | rejected | superseded | failed | reconcile_pending`
- `observation_json?`（Observed 阶段写入的实测视频分辨率/时长/帧率/首尾帧抽帧哈希/视觉观察摘要）
- `jev_report_id?`（关联 `JEV_PROTOCOL.md`）

---

## 5. 三层叙事知识图谱（Narrative Knowledge Graph）

为防止长篇/多镜剧情出现**人物关系突变、死人复活、伏笔提前剧透、角色说出自己不知道的秘密**，图谱拆为三层，全部落在本地 SQLite 表中并支持时间切片查询（`AS OF story_clock`）：

1. **实体图谱（Entity & Temporal Relation Graph）**
   - 节点表 `nkg_entities`：`entity_id`, `story_id`, `entity_type`（`character | location | prop | faction | concept`）, `name`, `asset_id?`, `canonical_summary`。
   - 时态关系边表 `nkg_relations`：`relation_id`, `story_id`, `source_entity_id`, `target_entity_id`, `relation_type`（`ally | enemy | owns | located_at | member_of | loves | suspects`）, `valid_from_clock`, `valid_to_clock?`（NULL 表示持续至今）, `caused_by_event_id`, `confidence`, `status`（`active | ended | superseded`）。
2. **事件因果图谱（Event Causal Graph）**
   - 事件表 `nkg_events`：`event_id`, `story_id`, `episode_id`, `scene_id?`, `shot_id?`, `story_clock`, `event_type`, `summary`, `actor_entity_ids_json`, `affected_entity_ids_json`, `state_deltas_json`, `commit_status`（`planned | committed | rolled_back`）。
   - 因果边表 `nkg_event_edges`：`from_event_id`, `to_event_id`, `edge_type`（`causes | enables | blocks | reveals | contradicts`）。
3. **角色认知图谱（Character Epistemic / Knowledge State Graph）**
   - 认知表 `nkg_character_knowledge`：`knowledge_id`, `story_id`, `character_entity_id`, `fact_or_clue_id`, `epistemic_state`（`unaware | suspects | knows | believes_false`）, `believed_value?`, `valid_from_clock`, `valid_to_clock?`, `learned_in_shot_id?`。
   - **硬规则示例**：若 `Shot #4` 对白中林砚说出 `clu_traitor_identity`，但 `AS OF Shot #4` 的认知图谱显示林砚对该线索为 `unaware`，L1 JEV 直接拦截，防止提前剧透。

---

## 6. SQLite 权威表结构（`story_video.sqlite` — Story 域）

> 完整表结构由 `crates/yz-story-video` 初始化并带 `schema_migrations` 版本表。本节列出 Story 与 NKG 域核心表：

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS stories (
  story_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_novel_work_key TEXT,
  adaptation_policy_json TEXT NOT NULL,
  bible_version INTEGER NOT NULL DEFAULT 1,
  bible_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS story_bible_revisions (
  revision_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  bible_version INTEGER NOT NULL,
  bible_json TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(story_id, bible_version)
);

CREATE TABLE IF NOT EXISTS episodes (
  episode_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_no INTEGER NOT NULL,
  title TEXT NOT NULL,
  synopsis TEXT NOT NULL,
  target_duration_sec INTEGER NOT NULL,
  hook_ending TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(story_id, episode_no)
);

CREATE TABLE IF NOT EXISTS sequences (
  sequence_id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  dramatic_arc TEXT NOT NULL,
  pacing_target TEXT NOT NULL DEFAULT 'medium'
);

CREATE TABLE IF NOT EXISTS scenes (
  scene_id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences(sequence_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  location_asset_id TEXT,
  day_index INTEGER NOT NULL DEFAULT 1,
  clock_order INTEGER NOT NULL DEFAULT 0,
  display_time TEXT NOT NULL,
  scene_meta_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS script_paragraphs (
  paragraph_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS beats (
  beat_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  paragraph_id TEXT REFERENCES script_paragraphs(paragraph_id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL,
  beat_type TEXT NOT NULL,
  dramatic_purpose TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shots (
  shot_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  beat_id TEXT NOT NULL REFERENCES beats(beat_id) ON DELETE CASCADE,
  episode_shot_order INTEGER NOT NULL,
  day_index INTEGER NOT NULL DEFAULT 1,
  clock_order INTEGER NOT NULL DEFAULT 0,
  display_time TEXT NOT NULL,
  shot_purpose TEXT NOT NULL,
  duration_sec REAL NOT NULL,
  film_dsl_json TEXT NOT NULL,
  reference_pack_id TEXT,
  compiled_prompts_json TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'draft',
  active_take_id TEXT,
  stale_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(episode_id, episode_shot_order)
);

CREATE TABLE IF NOT EXISTS takes (
  take_id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(shot_id) ON DELETE CASCADE,
  take_no INTEGER NOT NULL,
  stage TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  model_id TEXT NOT NULL,
  provider_params_json TEXT NOT NULL,
  upstream_job_id TEXT,
  idempotency_key TEXT NOT NULL,
  keyframe_cas_sha256 TEXT,
  video_cas_sha256 TEXT,
  end_frame_cas_sha256 TEXT,
  audio_cas_sha256 TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'generated',
  observation_json TEXT,
  jev_report_id TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(shot_id, stage, take_no)
);

CREATE TABLE IF NOT EXISTS clues (
  clue_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  entity_id TEXT,
  description TEXT NOT NULL,
  planted_shot_id TEXT,
  payoff_shot_id TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  metadata_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_entities (
  entity_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  name TEXT NOT NULL,
  asset_id TEXT,
  canonical_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_relations (
  relation_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  source_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  target_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  caused_by_event_id TEXT,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_events (
  event_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL,
  scene_id TEXT,
  shot_id TEXT,
  day_index INTEGER NOT NULL,
  clock_order INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  commit_status TEXT NOT NULL DEFAULT 'planned',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_event_edges (
  from_event_id TEXT NOT NULL REFERENCES nkg_events(event_id) ON DELETE CASCADE,
  to_event_id TEXT NOT NULL REFERENCES nkg_events(event_id) ON DELETE CASCADE,
  edge_type TEXT NOT NULL,
  PRIMARY KEY (from_event_id, to_event_id, edge_type)
);

CREATE TABLE IF NOT EXISTS nkg_character_knowledge (
  knowledge_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  character_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  fact_or_clue_id TEXT NOT NULL,
  epistemic_state TEXT NOT NULL,
  believed_value TEXT,
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  learned_in_shot_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_shots_episode_order ON shots(episode_id, episode_shot_order);
CREATE INDEX IF NOT EXISTS idx_takes_shot_stage ON takes(shot_id, stage, take_no);
CREATE INDEX IF NOT EXISTS idx_nkg_rel_time ON nkg_relations(story_id, source_entity_id, valid_from_day, valid_from_order);
CREATE INDEX IF NOT EXISTS idx_nkg_know_time ON nkg_character_knowledge(story_id, character_entity_id, valid_from_day, valid_from_order);
```

---

## 7. P0 黄金验收剧本夹具（12-Shot Golden Fixture）

为保证 P0–P4 每次开发都用同一把尺子验证（而非纯色占位夹具），P0 阶段在 `crates/yz-story-video/fixtures/golden_12_shots.json` 固化一套 **60 秒 / 12 镜头**标准悬疑短剧夹具《雨夜旧书房的银戒》，强制覆盖 5 类连续性高危测试点：

| 镜头段 | 叙事内容 | 刻意埋设的工程验证点 |
| --- | --- | --- |
| Shot 1–2 | 雨夜窗外建立镜 → 林砚推门进旧书房（风衣干燥、双手空） | 场景光影锚定 + `start_state: holding=none` |
| Shot 3–4 | 桌面银戒特写 → 林砚右手拾起银戒并戴在左手食指 | **跨镜道具状态转移**（桌面 → 手持 → 佩戴）+ Clue `clu_ring_01` 变 `planted` |
| Shot 5–6 | 推门声响，苏离浑身湿透闯入，右袖撕裂渗血 | **角色 Story-Time State 变更**（干燥外套 → 雨淋撕裂袖口） |
| Shot 7–8 | 两人对峙：苏离不知林砚已拿到银戒（隐藏在袖口内） | **角色认知不对称检查**（苏离 `unaware`，林砚 `knows`） |
| Shot 9–10 | 停电瞬间打斗，台灯倾倒熄灭，书桌划痕新增 | **场景状态变更**（暖光 → 应急冷月光 + 倾倒台灯道具状态） |
| Shot 11–12 | 闪电照亮林砚食指银戒反光，苏离瞳孔骤缩认出家徽，反转留钩 | **伏笔回收**（`clu_ring_01` → `revealed`）+ **修改 Shot 3 银戒造型触发下游 `STALE` 扩散测试** |
