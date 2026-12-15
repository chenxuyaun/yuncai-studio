# JEV_PROTOCOL · 三层混合 JEV 决策引擎、多维审核与靶向修复协议（P0 冻结版）

> **文档状态**：P0 待审冻结规格（v1.0.0）  
> **目标模块**：`crates/yz-story-video` + 复用 `engine/harness/src/jev.rs` & `apps/studio/src-tauri/src/jev.rs`  
> **跨模块关联**：与 `STORY_SCHEMA.md`、`ASSET_SCHEMA.md`、`HOOK_EVENT_SPEC.md` 共享 ID 与事务边界

---

## 1. 核心定位与三层混合架构

在云章 Story-to-Video OS 中，**JEV（Judge-Evaluate-Validate + TypeSafe SystemOne JEV）** 是所有关键生产节点的**判断与质量闸门中枢**，它不替代底层确定性验收，也不凭空编造通过状态。

### 1.1 三层分层执行模型（越底越硬、越快、越省钱）

| 层级 | 执行器 | 典型耗时 | 职责范围 | 离线/异常降级口径 |
| --- | --- | --- | --- | --- |
| **L1 · 确定性硬规则引擎** | `crates/yz-story-video` 纯 Rust 校验器 | `< 5 ms` | Schema 完整性、外键与 CAS 存在性、资产版本/故事时刻状态一致性、角色认知剧透拦截、Provider 能力边界、前序 Commit Barrier 校验、媒体文件魔数与实测时长校验 | **永不跳过、永不降级**；L1 出现 `blocker` 级问题直接判 `FAIL` |
| **L2 · 快速结构化判断门** | 云章已接入的 **TypeSafe SystemOne JEV**（`engine/harness/src/jev.rs`，`Noul / Choice / Score` 并行问答，密钥存于 `YunZhang/Jev`） | `70–500 ms` | 资产选型合理性、镜头间连续性风险评级、是否需要升级 L3 视觉深审、失败根因初判与重跑分档建议 | 未配 Key / 关闭 / 超时 / 429/5xx 重试耗尽 → **确定性回退**（`source = "fallback"`，保守标记 `escalateToL3 = true`、如实记录原因，**绝不冒充真实通过**，也绝不卡死生产） |
| **L3 · 深度语义与多模态核验** | 用户已配置的对话 LLM / 视觉理解模型（VLM） | `2–12 s` | 仅在关键转折镜头、首镜定调、L2 判定高风险、或人工要求深度审核时触发：核查首帧人物像不像参考图、道具位置/手势对不对、视频动作是否漂移或静止卡死 | 若当前环境无视觉模型能力 → 明确记录 `l3_skipped_reason = "no_vision_model"` 并交由**人工审阅确认**，禁止静默假装视觉已验收 |

> **云章铁律继承（来自 `engine/harness/src/jev.rs`）**：L2 TypeSafe JEV 只提供结构化风险信号、分流建议与置信度，**不得绕过 L1 硬规则或擅自篡改最终 `verdict`**。

---

## 2. 七大决策节点（Decision Stages）

JEV 在 01–11 生产主流程中挂载在 7 个明确节点，每个节点都有固定的输入契约、检查域与默认触发层：

| 节点枚举 (`stage`) | 触发时机 | 核心评估域 | 启用层级 | 阻塞语义 |
| --- | --- | --- | --- | --- |
| `STORY_BIBLE_AUDIT` | Story Bible / 大纲生成或修改后 | `narrative` | L1 + L2（可选 L3） | 缺失核心角色/伏笔冲突时阻塞进入剧本 |
| `SCRIPT_BEAT_AUDIT` | 剧本段落与节拍拆解完成 | `narrative` | L1 + L2 | 角色认知剧透、时间线倒挂、未声明 `expected_state_changes` 时阻塞 |
| `SHOT_ASSET_ROUTING` | 每个 Shot 组装 `ReferencePack` 前 | `narrative` + `visual` | L1 + L2 | 校验是否选对**当前故事时刻**的 `AssetStoryState`（如湿衣/持戒状态），防选错旧版本 |
| `PROMPT_COMPILE_AUDIT` | `StoryFilmDsl` 编译出三提示词后、调用付费模型前 | `cinematic` + `production` | L1 + L2 | 检查首帧与运动提示词是否混写、是否违反 Provider 槽位/时长/画幅上限、是否含违禁漂移词 |
| `KEYFRAME_REVIEW` | 镜头首帧图片生成并 `Observed` 后 | `visual` + `cinematic` | L1 + L2 + L3（按需/关键镜） | 检查人物脸/服装/道具位置是否符合 `startStateAssertions` 与参考图 |
| `VIDEO_TAKE_REVIEW` | 视频 Take 下载并 `Observed`（抽首/中/尾帧+元信息）后 | `visual` + `cinematic` + `narrative` + `production` | L1 + L2 + L3（按需/高危镜） | 检查有效运动幅度（拒绝死图/微抖假动画）、身份漂移、道具凭空消失/变形、`endStateDeltas` 是否达成 |
| `COMMIT_GATE` | Take 准备从 `reviewed` 推进为 `committed` 前 | 全 4 域 + Commit Barrier | L1（强门禁）+ 人工确认（高影响时） | 验证前序 Shot 已 Commit、所有 blocker 已清零、状态增量无冲突后方允许提交 |

---

## 3. 四大评估域（Evaluation Domains）与标准问题码

每个评估发现（`JevFinding`）必须归属四大域之一，并使用稳定 `code` 供靶向修复路由器消费：

| 评估域 (`domain`) | 代表检查项与标准 `code` |
| --- | --- |
| `narrative`（叙事一致） | `NAR_EPISTEMIC_LEAK`（角色说出未知情报）、`NAR_TIMELINE_ORDER_CONFLICT`（时间线冲突）、`NAR_CLUE_UNPLANTED`（未埋先收）、`NAR_STATE_ASSERTION_MISMATCH`（起止状态与上一镜不衔接） |
| `visual`（视觉一致） | `VIS_CHAR_IDENTITY_DRIFT`（人脸/发型/体型漂移）、`VIS_OUTFIT_STATE_MISMATCH`（服装/伤痕/干湿态不符）、`VIS_PROP_MISSING_OR_MORPHS`（关键道具消失或变形）、`VIS_LIGHTING_LOCATION_JUMP`（无剧情原因的场景/灯光跳变） |
| `cinematic`（影视语言） | `CIN_AXIS_180_VIOLATION`（越轴导致视线错乱）、`CIN_PROMPT_MIXED_MOTION_IN_STILL`（首帧词混入大段过程动作）、`CIN_STATIC_OR_WEAK_MOTION`（成片几乎静止/未完成动作）、`CIN_FRAMING_MISMATCH`（景别与构图偏离 DSL） |
| `production`（生产合规） | `PRD_ASSET_VERSION_UNAPPROVED`（引用未批准资产版本）、`PRD_PROVIDER_CAPABILITY_EXCEEDED`（超出模型时长/参考图槽位上限）、`PRD_MEDIA_FILE_CORRUPT`（下载文件魔数/码率/时长异常）、`PRD_COMMIT_BARRIER_BLOCKED`（前序镜头未提交） |

---

## 4. 标准化协议信封（Request / Report / Evidence / Finding）

### 4.1 评审报告 `JevReport`（JSON 契约）

```json
{
  "reportId": "jev_01j9x...",
  "storyId": "sty_golden_ring_01",
  "episodeId": "ep_001",
  "shotId": "sh_004",
  "takeId": "tk_004_v1",
  "stage": "VIDEO_TAKE_REVIEW",
  "verdict": "REPAIR_REQUIRED",
  "overallScore": 0.58,
  "domainScores": {
    "narrative": 0.90,
    "visual": 0.62,
    "cinematic": 0.35,
    "production": 1.00
  },
  "tierTrace": {
    "l1": { "status": "passed", "latencyMs": 2, "rulesEvaluated": 14 },
    "l2": {
      "status": "ok",
      "source": "typesafe_jev",
      "model": "jev-1.14",
      "latencyMs": 310,
      "answers": {
        "motion_completed": { "kind": "noul", "value": 0.24, "confidence": 0.52 },
        "escalate_l3": { "kind": "choice", "value": "yes", "confidence": 0.86 }
      }
    },
    "l3": {
      "status": "ok",
      "model": "vision-reviewer",
      "latencyMs": 4200,
      "inspectedFrames": ["first", "middle", "last"]
    }
  },
  "findings": [
    {
      "findingId": "fnd_01",
      "domain": "cinematic",
      "severity": "blocker",
      "code": "CIN_STATIC_OR_WEAK_MOTION",
      "summary": "尾帧显示林砚手部仍停留在桌沿，未完成拾起银戒动作（endStateDelta 未达成）",
      "evidence": [
        { "kind": "frame_diff_metric", "value": "mean_l1_delta=0.012 (< 0.03 threshold)" },
        { "kind": "frame_cas", "frameRole": "last", "casSha256": "e9f8..." }
      ],
      "rootCauseLayer": "motion_prompt_or_provider",
      "suggestedRepairAction": "RECOMPILE_MOTION_PROMPT"
    }
  ],
  "repairPlan": {
    "action": "RECOMPILE_MOTION_PROMPT",
    "targetEntityId": "sh_004",
    "preserveKeyframe": true,
    "patchHints": [
      "强化手部轨迹与动作起止：明确从桌面左侧伸手捏起银戒并抬高至胸前",
      "若连续 2 次同一引擎动作仍弱，建议切换 Seedance 高运动档位"
    ],
    "maxAutoRetries": 2,
    "requiresHumanApproval": false
  },
  "createdAt": 1764201200000
}
```

### 4.2 合法 `verdict` 枚举（与 `HOOK_EVENT_SPEC.md` 联动）

- `PASS`：无 `blocker`，可进入人工确认或直接满足 `COMMIT_GATE` 自动提交条件（按项目监督模式策略）。
- `PASS_WITH_WARNINGS`：无 `blocker`，存在 `warn` 项，允许提交并在界面显著标出提示。
- `REPAIR_REQUIRED`：存在可定位根因的 `blocker`，由靶向修复路由器给出最小修复动作。
- `HUMAN_REVIEW_REQUIRED`：L3 不可用、多次自动重试超限、或触及高影响正史修改（如修改已确认 Story Bible / 角色核心外观），交由作者决策。
- `BLOCKED`：违反不可自动绕过的硬约束（如前序 Shot 未 Commit、Provider 未配置密钥、CAS 文件缺失）。

---

## 5. 靶向修复路由表（Targeted Repair Router）

借鉴 `Better Call CineCrew` 思路：**绝不因为视频动作有问题就把整集或已经画好的首帧推倒重来**，按根因最小化修复：

| 问题根因 / `code` | 路由修复动作 (`RepairAction`) | 保留哪些已有产物？ |
| --- | --- | --- |
| `NAR_EPISTEMIC_LEAK` / `NAR_TIMELINE_ORDER_CONFLICT` | `PATCH_STORY_OR_BEAT`（回退剧本/节拍层修正，标脏受影响镜头） | 保留无关镜头与资产 |
| `VIS_OUTFIT_STATE_MISMATCH` / `PRD_ASSET_VERSION_UNAPPROVED` | `REBIND_REFERENCE_PACK`（切到正确 `AssetStoryState` / `AssetVersion` 后仅重生成该镜） | 保留 Story Bible / 剧本 / 其他镜头 |
| `CIN_PROMPT_MIXED_MOTION_IN_STILL` / 首帧构图或人物错位 | `RECOMPILE_VISUAL_PROMPT` → `REGEN_KEYFRAME` | 保留资产版本与上游镜头 |
| `CIN_STATIC_OR_WEAK_MOTION` / 尾帧未达成 `endStateDeltas` | `RECOMPILE_MOTION_PROMPT` → `REGEN_VIDEO_TAKE`（`preserveKeyframe = true`） | **直接复用已通过的首帧**，只重跑视频 Take |
| 同一模型连续 2 次 `VIS_PROP_MISSING_OR_MORPHS` 或动作塌陷 | `SWITCH_PROVIDER_OR_SEED`（在已配置模型池中建议/切换另一视频模型，如 Wan2.2 ↔ Seedance） | 保留首帧与 DSL |
| 重试次数达到 `maxAutoRetries`（默认 2 次）或需改资产身份 | `HUMAN_ESCALATION`（暂停自动扣费，向用户展示首/中/尾帧对比与 3 个明确操作选项） | 冻结当前所有历史 Take 供对比选择 |

> **防无限烧钱护栏**：每个 `(shot_id, stage)` 默认最大自动重试次数 `max_auto_retries = 2`；超过上限一律转 `HUMAN_REVIEW_REQUIRED`，绝不死循环调用付费视频 API。

---

## 6. L2 TypeSafe SystemOne JEV 题目模板设计

沿用 `engine/harness/src/jev.rs` 的低延迟并行问答能力（每次请求 state 文本 ≤ 2000 字符，严禁把整本小说塞进去），针对影视节点预定义紧凑问题包：

- **节点 `SHOT_ASSET_ROUTING`**：
  - `q_state_match` (`noul`)：当前选中的角色/道具状态是否匹配本镜 `startStateAssertions`？
  - `q_missing_ref` (`choice`: `none | character | prop | location`)：是否遗漏关键视觉参考槽位？
- **节点 `PROMPT_COMPILE_AUDIT`**：
  - `q_still_pure` (`noul`)：`visualPrompt` 是否纯粹描述静态首帧而未混入跨时刻结果？
  - `q_motion_clear` (`noul`)：`motionPrompt` 是否清晰描述从起始态到结束态的单一连续动作？
- **节点 `VIDEO_TAKE_REVIEW`**（喂入 L1 实测帧差指标 + 视觉观察摘要，不传大字节）：
  - `q_escalate_vlm` (`choice`: `no | yes`)：是否存在高连续性风险需要触发 L3 视觉模型深审？
  - `q_repair_layer` (`choice`: `none | reference_pack | visual_prompt | motion_prompt | switch_provider | human`)：最可能的最小修复层？

---

## 7. 生产经验记忆（Production Experience Memory）

严格遵循 `ARCHITECTURE-INVENTORY-2026.md` §8.8（**不把单次成功推断直接当作长期真理**）：
- 只有当某次失败 → 修复 → 最终被作者**明确采纳并 Committed**后，系统生成一条**候选经验**（`status = 'candidate'`）；
- 经作者确认后升级为 `confirmed`，按 `(provider_protocol, model_id, shot_type / scene_mood)` 索引，仅作为 Prompt Compiler 的可控提示词建议；支持用户查看来源、编辑、禁用或一键遗忘。

---

## 8. SQLite 权威表结构（`story_video.sqlite` — JEV 与经验记忆域）

```sql
CREATE TABLE IF NOT EXISTS jev_reports (
  report_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT,
  shot_id TEXT,
  take_id TEXT,
  stage TEXT NOT NULL,
  verdict TEXT NOT NULL,
  overall_score REAL NOT NULL,
  domain_scores_json TEXT NOT NULL,
  tier_trace_json TEXT NOT NULL,
  findings_json TEXT NOT NULL,
  repair_plan_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS production_experiences (
  experience_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'story',
  story_id TEXT,
  provider_protocol TEXT NOT NULL,
  model_id TEXT NOT NULL,
  category TEXT NOT NULL,
  pattern_summary TEXT NOT NULL,
  recommended_rule_json TEXT NOT NULL,
  source_report_id TEXT REFERENCES jev_reports(report_id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jev_reports_shot_stage ON jev_reports(shot_id, stage, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jev_reports_take ON jev_reports(take_id);
CREATE INDEX IF NOT EXISTS idx_prod_exp_lookup ON production_experiences(provider_protocol, model_id, status);
```
