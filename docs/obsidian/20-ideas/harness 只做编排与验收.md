---
type: idea
status: sparking
area: harness
effort: M
value: 高
created: 2026-11-12
tags:
  - 架构
  - 能力边界
related:
  - "[[CAD AI 设计的底层自研边界]]"
---

## 一句话

harness 该做「编排 + 验收 + 修复」，不该亲自搬运；确定性步骤要走确定性节点，不要绕 LLM。

## 现在哪里难受

用户的原话是「harness 是干啥的」——**这个问题本身就是证据**：`docs/AGI-TARGET.md` 里三层定位写得很清楚，但说不成一句话。说明它现在是「给评测用的基建」，还没有一个用户能直接感知的用途。

具体场景（用户提的）：10 个 10s 片段 → 拼成一条完整视频。

现在的 pipeline 已经能表达 DAG（`nodes[{id, role, depends_on, goal}]`），验收能跑 `command` / `artifact`，理论上跑得通。但实操上有三个具体卡点：

1. **每个节点都必须是 AI。** `collab-presets.ts` 里 role 只有 `planner / executor / reviewer`。于是「调 10 次视频 API」这种纯搬运也要 LLM 逐轮决策——token 全烧在「确认上一步做完了」这种毫无判断价值的动作上。
2. **没有确定性节点类型。** 想在 DAG 里插一步「无条件跑 ffmpeg 拼接」，现在只能包装成一个 executor 节点，让模型去写那行命令。它会写对，但不该由它写：这步没有歧义，没有歧义的地方引入模型就是引入抖动和成本。
3. **验收只有两种原语。** `accept.rs` 支持 `command`（`cmd /C`，按进程树超时杀）和 `artifact`（文件存在 + `min_bytes`）。视频要验的「时长 / 分辨率 / 音轨数 / 帧率一致」全靠手写 ffprobe 命令塞进 `command`——能跑，但每个模板都要重写一遍，没法复用。

## 草稿

### harness 现在实际是什么（读代码确认，2026-11-12）

| 维度 | 现状 | 出处 |
| --- | --- | --- |
| 任务单 | `{ goal, nodes[{id, role, depends_on, goal}], max_rounds, acceptance[] }` | `collab-presets.ts`、`harnessDraft.ts` |
| 执行单元 | 一个 node = 一个 AI 角色，在沙箱 workspace 里干活 | `engine/harness/src/` |
| 验收 | `command`（超时按进程树杀）/ `artifact`（存在 + 字节数） | `accept.rs` |
| 轮次 | 失败进 `repairing`，重试到 `max_rounds` | `pipeline` 视图状态 |
| 治理 | 账本只增不删、workspace.diff 每轮、回滚、取消（进程树 kill）、队列 | `AGI-TARGET.md` 实现矩阵 |
| 调度 | 好的部分已经在：`ready / passed / failed / blocked` 依赖求解 | `harness-pipeline.service.ts` |

**结论：harness 是一个「有明确对错的任务」的执行与审计外壳。** 它的强项不是"能调工具"，是"能判定成没成、失败了能退回去重来"。

### 视频拼接该切成三层

```
① 确定性层（DAG + 能力调用，不过模型）
   生成片段 ×N（调视频 API）→ ffmpeg 拼接 → 抽帧
        ↓
② 判断层（模型介入，只在需要判断的地方）
   哪条不合格要重生成 / 跨片角色是否一致 / 总时长不够补哪个镜头
        ↓
③ 验收层（command，机器判定，不商量）
   ffprobe 时长 = 10×N ±ε、分辨率一致、音轨存在、片段数 == 分镜数
```

现在缺的是**一个节点类型**：`role: deterministic`（或 `node.type: capability`）——直接跑命令/调能力，不过模型，失败按重试策略（次数 + 退避）而不是走 `repairing` 轮次。加上它，上面 ① 层才成立。

### 为什么这事比看上去重要

它决定了 harness 是「媒体流水线」还是「通用执行层」。

如果为了视频去加 `video-generate` / `video-concat` 这种领域节点，harness 就开始长出领域知识，最后变成又慢又难懂的 Zapier。反过来，只加「确定性节点」+「领域验收器」两个通用扩展点，视频、CAD、数据处理都能长在外面。

## 代价与风险

- 工作量估算：**M**（几天）。加确定性节点 + 把验收器抽成可注册的类型，不动核心 run 循环。
- 会动到：`engine/harness/src/accept.rs`（验收器注册）、pipeline 调度（新节点类型不参与 `repairing`）、`components/harness/harness-pipelines.component.tsx`（模板可视）、`collab-presets.ts`（role 枚举）。
- 最坏情况：变成万能编排器，每个场景塞一套模板，配置成本超过手写脚本的收益。**反制：如果一个流程能写成 20 行脚本跑通，就不该进 harness。** harness 的准入门槛是「需要判断 + 需要审计」，缺一条都不要进来。
- 隐性成本转移：确定性节点一加，验收责任从「AI 说做完了」变成「命令说通过了」。这是好事（可审计），但意味着模板必须由懂 ffmpeg / 懂领域的人写，不能指望用户自己写——这是产品化的真实门槛。

## 最小验证

一天，不用改代码：

- [ ] 手写一份 pipeline spec：3 个节点（生成片段 A / 生成片段 B / 拼接），验收写 `ffprobe` 命令，跑 2 个 10s 片段。只观察两件事：**总 token 消耗**（判断"绕 LLM 有多贵"）、**某片段不合格时能否只重生成那一个**（判断"修复粒度够不够细"）。
- [ ] 跑完再回答一个问题：这条流程如果写成 20 行 bash，会不会更省事？会 → 说明它不该进 harness，这条 idea 就此打住。

## 去向

- [ ] 值得做 → 在 `30-requirements` 建需求（「确定性节点 + 可注册验收器」），本笔记改 `status: promoted`
- [ ] 先放着 → 触发条件：出现第二个想用 harness 跑的场景时再看（一个场景不值得改架构）
- [ ] 不做 → 原因：
