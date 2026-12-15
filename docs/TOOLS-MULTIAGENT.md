# 工具约束与多智能体（C 阶段设计，v0.1）

> 目标：让模型在**可控、可审计、可回滚**的范围里使用工具，并把单 agent 扩展成
> 「规划 / 执行 / 审查」多角色。本文只写设计与验收门；实现按 C1→C3 推进。

## 0. 运行边界（2026-11-13 订正，先读这一节）

本文第 1–5 节是 **C 阶段的设计稿**（「控制点（设计）」「验收门」），不是已实现能力清单；
后半部分是逐次实测记录。把设计稿当成现状，是这份文档最容易造成的误读。当前真实口径：

| 能力 | 现状 | 证据 |
| --- | --- | --- |
| 白名单外工具调用 | **事后检测和停止**：每轮结束扫 `tool/call`，命中即该轮 `verdict=fail` + 写 `state.halted`（`reason=tool-not-allowed`）并停机；越界调用**已经发生**，副作用不回滚 | `main.rs:855` 调 `policy::violations`，`main.rs:1042` 写 `halted`；`policy.rs` |
| 调用前拒绝 | **未实现**（依赖上游沙箱 / 审批能力）；`engine/harness/src/dsh.rs::pre_call_policy()` 恒定返回 `Unsupported`，就是为了让「没有」在代码里可查 | `dsh.rs` 顶部注释与该钩子 |
| 能力移除（`patch disabled`） | 本机 DSH 构建上**未生效**：工具仍可见、可调用；保留备用，**不能当防线** | 本文「工具白名单」一节 2026-11-10 实测 |
| 网络隔离 | **未做（依赖上游沙箱能力）**；DSH `workspace-write` 只约束文件**写**范围，不隔离读、进程或网络 | 本文第 1 节 |
| 沙箱保证 | **不提供**；上面任何一条都不构成隔离保证 | —— |

补充边界：

- 上游沙箱 / 审批能力不可用时，调用方必须**明确拒绝声称具备隔离保证**：不得对外
  声称网络已断开、禁网是默认行为、调用前拒绝已落地或隔离已经完备，也不要把轮末
  判负包装成「已经拦住了」。`pre_call_policy()` 返回 `Unsupported` 就要按「没有隔离保证」处理，
  **不得**当成放行。
- 对不可信任务，隔离由**运行环境**提供，不由 harness 提供：使用隔离工作区
  （独立目录，乃至独立机器 / 容器 / 一次性 VM）+ 受限运行环境（OS 级沙箱、最小权限
  凭据、按需断网）。轮末判负是事后止损，挡不住已经发生的外泄。
- 相关口径见 `docs/REMAINING.md` B3 / B4、`docs/ACCEPTANCE-2026-11-11.md`「已知限制」、
  `docs/FIX-CONTRACT-2026-11-13.md` F2。

## 1. 现状（事实）

> 下表是 2026-11-13 的实际能力；「审计 / 验收」等行说的是 harness 自己的检查，
> 不等于对 DSH 子进程的工具调用做了拦截。先读第 0 节。

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| 文件/命令工具 | DSH 会话提供；harness 只负责提示词与验收 | `engine/harness/src/dsh.rs`（仅 stdio JSON-RPC 客户端，不在调用路径上） |
| 文件写范围 | 每单独立工作区；DSH `workspace-write` 文件策略；`approval=never`。**只约束写范围，不隔离读/进程/网络，不构成沙箱保证** | 运行时配置 |
| 工具白名单 | 白名单外调用 → 轮末判负 + 立即停机；**不是调用前拒绝**，越界调用已发生 | `policy.rs`、`main.rs` |
| 进程处置 | `taskkill /T /F` 杀进程树；取消后写 `cancelled` | `server.rs::cancel_run` |
| 审计 | `events.jsonl` + 每轮 `executor.jsonl`（原始流） | run 目录 |
| 验收 | artifact / command / provenance / check 四类，harness 亲自执行 | `accept.rs`、`artifacts.rs`、`verifiers.rs` |
| 网络 | **网络隔离未做（依赖上游沙箱能力）**；模型是否可经命令访问外网，取决于运行环境，harness 不提供禁网保证 | 未实现 |
| 多 agent | **没有**；一单一个执行者（C3 流水线见后文，是编排不是沙箱） | —— |

## 2. 风险与对应控制点（**设计稿，未逐项实现**）

> 本节「控制点」与「验收」列是 C 阶段想达到的目标，不是现状。已实现的是
> 「工具白名单 = 事后判负 + 停机」（见第 0 节 / 后文实测）；其余依赖上游沙箱
> 能力的条目一律**未实现**，不得据此声称具备隔离保证。

| 风险 | 场景 | 控制点（设计） | 验收（设计目标） |
| --- | --- | --- | --- |
| 越界写 | 工具写到工作区外 | 工作区根只读挂载 + 沙箱写白名单（现状仅 `workspace-write` 写范围） | 越界写入必须失败并留证据 |
| 命令注入 | 模型拼 shell 删除/下载 | 命令白名单 + 危险命令二次确认（`approval`）（现状：`approval=never`，白名单外调用**事后判负 + 停机**） | 黑名单命令拒绝率 100%（**未实现调用前拒绝，不可当作已达成**） |
| 数据外泄 | 把工作区内容发到外网 | 设计目标：按 run 禁网并记录域名（**网络隔离未做，依赖上游沙箱能力；当前没有禁网**） | 「禁网 run 的外连尝试 = 0」是**未做（依赖上游）**的目标，当前不能拿来验收 |
| 长任务失控 | 跑几小时不收敛 | 轮次/ token / 墙钟三重预算 + checkpoint | 超预算必 halted |
| 多 agent 冲突 | 两个 agent 改同一文件 | 各自独立 worktree；合并走 review gate | 冲突合并必须拒绝或人工裁决 |

## 3. 分阶段实现

### C1：工具审计与白名单（1–2 周，不需要 GPU）

1. 从 `executor.jsonl` 解析工具调用（命令、文件写），汇总成 `tools.json`：
   `{run, round, tool, target, ok, seconds}`。
2. 新增 `GET /api/tools?label=...` 返回工具使用画像（按 run/工具/目标计数）。
3. 任务可选 `allowed_tools` 字段；不在白名单的调用在验收阶段判 fail（先审计，不阻断）。
   后续落地见后文「工具白名单」：**判负 + 停机是事后检测和停止，不是调用前拒绝**。
4. 验收门：同一任务重复跑，工具调用可复现；白名单外调用能被指出。

### C2：长程任务与 checkpoint（2–4 周）

1. 单 run 支持多阶段验收（`stages`），每阶段独立 acceptance。
2. 阶段间写 checkpoint（工作区 diff + 阶段结论），失败可从阶段重入。
3. 超时/预算按阶段累计，报告展示阶段耗时。
4. 验收门：8 小时任务可断点续跑；重入后不重复已完成阶段。

### C3：多 agent（1–3 个月）

角色：**规划者**（拆任务，不写代码）、**执行者**（写代码）、**审查者**（只读 + 验收）。
- 每个角色独立 DSH 会话与 worktree；
- 合并由审查者 gate：`pass` 才写入主工作区；
- 所有消息与决策进账本，报告可回放。

验收门：
- 两 agent 并行改不同文件 → 合并成功；
- 改同一文件 → 冲突被拒绝并留证据；
- 审查者能只读复现执行者的证据。

## 4. 明确不做

- 不做通用「任意工具市场」：工具集按任务声明，避免权限爆炸。
- 不做网络代理/抓取；**当前也没有禁网**：网络隔离依赖上游沙箱能力、目前未实现，
  需要隔离时按第 0 节用隔离工作区 + 受限运行环境，不要声称 harness 已禁网。
- 不把多 agent 当默认：单 agent 仍是基线，多 agent 只在长任务启用。

## 5. 与现有代码的衔接

- `server.rs`：新增 `/api/tools`；`start_run` 读取 `allowed_tools`/`stages`。
- `accept.rs`：阶段验收复用现有 artifact/command 逻辑；`provenance`（产物来源）与
  `check`（可注册验收器）分别在 `artifacts.rs` / `verifiers.rs`，见《产物输入清单 + `kind: provenance`
  + 可注册验收器（2026-11-13）》。
- `dsh.rs`：会话启动时传入 per-run patch（`--patch`）与 checkpoint 目录；它只是
  stdio JSON-RPC 客户端，**不做调用前拦截**，见第 0 节与 `pre_call_policy()`。
- `policy.rs` / `main.rs`：工具白名单的实际落点 —— 轮末 `policy::violations` 判负 +
  写 `state.halted` 停机（事后检测和停止）。
- `prompt.rs`：规划/审查角色用不同提示词模板；执行者保持现有格式。

---

## C3 落地：流水线真跑（2026-11-10）

之前 `pipeline.rs` 只算拓扑、不跑；现在补上了运行时 + 接口：

| 接口 | 作用 |
| --- | --- |
| `POST /api/pipeline/run` | 建流水线，启动根节点；`{spec, model?, gateway?, provider?}` |
| `GET /api/pipeline/status?id=` | 节点状态、已通过/失败、当前 ready |

语义：

- spec 沿用 `pipeline.rs`：`nodes[{id, role 或 gate, depends_on, worktree, goal, acceptance}]`
- 每个节点一条**真 run**，工作区 `<runs_root>/../pipeline/<id>/<node>`
- 判定：`outcome == complete` 且**最后一轮 verdict == pass** 才算过
- 依赖全过 → 子节点自动入队；任一依赖失败/阻塞 → 下游 `blocked`（不再启动）
- `acceptance` 按节点给（YAML 片段）；不给就默认要求 `pipeline/<node>.md`（交接产物），
  保证每个节点都有可核验的产物，而不是「模型说做完了」
- 状态落盘 `<runs_root>/pipelines/<id>.json`
- 模型覆盖可整条流水线共用（`model`/`gateway`/`provider` 透传给每个节点）

实测（2026-11-10）：

```
两节点链 plan → impl（workbuddy/hy4free）
[5s]  plan -> running
[10s] plan -> passed
[10s] impl -> running      ← 自动解锁
[40s] impl -> passed

交接文件：
  pipeline/<id>/plan/pipeline/plan.md   409 B
  pipeline/<id>/impl/pipeline/impl.md   780 B
```

脚本：`scripts/pipeline-run.ps1`（提交 + 可选 `-WaitSeconds` 轮询）。
`scripts/pipeline.ps1` 保留为「只算拓扑」的静态检查。

### 任务页的流水线视图（2026-11-10）

任务页顶部加了「运行 / 流水线」切换：

- 列表来自 `GET /api/pipelines`（内存实时状态优先，进程重启后回落到 `<runs>/pipelines/*.json`）
- 每条显示 `已通过/总数`、工作区、每个节点的状态胶囊（等待/运行中/通过/失败/阻塞）
- 「新建流水线」用 JSON spec 直接建；可填模型覆盖与网关（整条流水线共用）
- 每 5 秒刷新；推进仍由 harness 在每单结束时完成，界面只读

实测（UI 建 → 自动推进）：

```
demo  3 节点
[5s]  plan -> running
[10s] plan -> passed
[10s] impl -> running
[30s] impl -> passed / review -> running
[65s] review -> passed
交接文件：plan.md 335B · impl.md 889B · review.md 2691B
```

### 阶段顺序门（2026-11-10）

套件里的 `stages` 之前是「分组验收、最后统一判」；现在按阶段顺序执行：

- `accept::run_staged`：不带 stage 的当「基础验收」先跑，其余按首次出现顺序；
- 某一组有失败 → 后面的组全部标 `skipped`（`ok=false`、`skipped=true`，
  `reason` 写明被哪一阶段挡住），证据里保留 `path/min_bytes/cmd`，界面能显示具体检查项；
- 每轮结束发 `stages/closed` 事件：`[{stage, total, passed, ok, skipped}]`；
- 任务页每轮的详情里显示阶段胶囊：`stage-1 ✓ · stage-2 ✗ · stage-3 · 跳过`。

实测（stage-2 故意缺文件）：

```
基础 ok · stage-1 ok · stage-2 ✗（自己失败，不是跳过）· stage-3 ⏭ 跳过
verdict=fail → outcome=budget-limited
```

### 工具白名单（`allowed_tools`）从「只审计」变成「事后判负并停机」（2026-11-10）

任务/套件可以声明 `allowed_tools`。之前它只落进 state 供审计，现在有实际后果 ——
但**后果是事后的**：越界调用发生之后才判负、才停机，不是调用前拒绝。

| 层 | 做法 | 结果 |
| --- | --- | --- |
| 事后检测 + 判负 | 每轮结束扫本轮 `tool/call` 事件，出现在白名单外 → 该轮 verdict 直接 fail（调用已发生，副作用不回滚） | ✅ 实测 |
| 事后立即停机 | 越界后写 `halted.reason = tool-not-allowed`，不再跑后续轮 | ✅ 实测（`max_rounds=3` 只跑了 1 轮） |
| 能力移除（预防） | 生成 per-run patch，把 `tool-pwsh` / `tool-bash` / `tool-jobs` 标 `disabled: true` 传给 DSH | ⚠️ 本机 DSH 构建上**未生效**（工具仍可调用），保留备用，不能当防线 |

事件：每轮一条 `policy/checked`（allowed、hits），越界再加 `tool/policy_violation` 与 `run/halted`。

实测：

```
allowed=["read","write"]，任务要求用 shell 写 out.txt
  policy/checked  hits=1
  tool/policy_violation  pwsh×1
  round 1 verdict=fail
  run/halted  reason=tool-not-allowed
  outcome=failed，rounds=1（预算 3 轮也只跑了 1 轮）

allowed=["read","write","pwsh"] 同一任务
  policy/checked hits=0 → verdict=pass → complete
```

结论：**越界会立刻停，但那是轮末的「事后检测和停止」；工具本身仍可见、越界调用
已经执行完。`调用前拒绝` 未实现，依赖上游沙箱 / 审批能力（`dsh.rs::pre_call_policy()`
如实返回 `Unsupported`）；网络隔离同样**未做（依赖上游）**。后果与建议：

- 越界调用的副作用（写文件、发请求）**不会回滚**，判负只能止损、不能撤销；
- 上游能力不可用时，必须**明确拒绝声称具备隔离保证**，不把这一层包装成沙箱；
- 不可信任务请用**隔离工作区 + 受限运行环境**（见第 0 节），别指望轮末判负挡外泄。

### 失败自动修复轮（2026-11-10）

节点失败不再直接停：会自动派一轮「修复」，修好了原节点算通过、下游继续。

- spec 开关：`repair: {max_attempts: 1}`（默认 1 次）；`repair: false` 关闭
- 修复节点 id：`<原节点>-r<第几次>`，工作区独立
- 修复正文 = 原目标 + 上一轮失败证据（哪条验收没过、命令退出码、输出尾巴）+ **原节点的验收**
- 原节点在修复期间状态是 `repairing`；修复通过 → 原节点 `passed` → 解锁下游；
  修不好且次数用尽 → 原节点 `failed` → 下游 `blocked`
- `ready` 只返回真正还在等的节点（修复中的原节点不会重复启动）

状态机有 5 个单测覆盖：修复启动、修复通过后续跑、次数用尽阻塞、关闭修复快速失败、正常链路。

实测（live）：节点用一条永远失败的 `command` 验收 → 原节点 fail → 自动派 `one-r1`，
子 run 正常建目录并带着失败证据跑起来（`task.md` 里能看到「修复轮：one 第 1 次没通过」+ 证据）。

已知待办：修复轮的**完成→续跑**这一段只在单测里验证过，live 跑通的只有「派出去」；
本次 live 的 DS H 子进程跑得很慢（5 分钟以上未收尾），没有等到最终 verdict。

### 流水线对账与重启回放（2026-11-11）

修两个「看起来卡死」的真问题：

1. **状态查询读磁盘**：`GET /api/pipeline/status` 会先 `ensure_loaded`——
   服务重启后内存为空时，按 `<runs>/pipelines/<id>.json` 把节点状态补回内存。
   之前查老流水线直接 404，界面只能看到列表、点不进状态。
2. **对账收尾**：节点状态还是 `running/repairing` 但 run 目录里的 `state.json`
   已经有 `outcome` 时（子进程被杀、服务重启、advance 没跑到），
   查询状态时自动补记——该判失败就判失败、该派修复轮就派修复轮。

实测（本次踩到的真实场景）：

```
修复轮子进程被杀 → 状态一直是 one=repairing, one-r1=running
重启 harness 后再查状态：
  one=failed，one-r1=failed
```

单测：`reconcile_picks_up_finished_run`、`status_falls_back_to_disk_snapshot`
（另外把流水线测试改成串行，避免共享注册表互相清状态）。

### 修复轮全链路实测通过（2026-11-11 08:00）

上一轮没跑完的「修复通过 → 原节点算过 → 下游续跑」这次跑完了：

```
节点 one     outcome=budget-limited verdict=fail  fix ok=False bytes=0   108s
  → 自动派 one-r1
节点 one-r1  outcome=complete       verdict=pass  fix ok=True  bytes=5   661s
  → 原节点 one 判 passed
节点 two     自动启动（依赖 one）    verdict=pass  handoff 522 字节       59s

工作区：one/fix.txt 不存在 → one-r1/fix.txt 5 字节 → two/pipeline/two.md 522 字节
```

验收设计（确定性失败→修复成功）：`artifact fix.txt min_bytes 1`，
第一轮提示「不要创建 fix.txt（验收文件）」→ 必然失败；修复轮拿到证据后补文件 → 通过。

另外新增**节点耗时**：`status` 的每个节点带 `elapsedSeconds`
（跑着按 `started_at` 实时算，结束后按各轮 seconds 求和），
界面胶囊显示 `12s / 3m05s`，运行超过 5 分钟标琥珀色描边提示「可能卡住」。

## 流水线实测：视频拼接（2026-11-12）

拿最小真实场景验「流水线到底能不能承活」：**生成片段 A → 生成片段 B → 拼接**。
spec 在 `scripts/experiments/vid-stitch.json`（3 个 executor 节点，验收用 `artifact` 字节数）。

### 先踩到一个真 bug：请求体的模型覆盖被静默忽略

`scripts/pipeline-run.ps1 -Model X` 与本文档上面写的都是
`POST /api/pipeline/run {spec, model?, gateway?, provider?}`，但 `server.rs` 里只读
**spec 内部**的这三个字段（注释却写着「也可以由 /run 的请求体给」）。后果：整条流水线偷偷用默认模型
`deepseek-official/deepseek-flash`（那个账号没余额），每个节点 **2 秒 `QUOTA` 挂掉**，
现象看起来像「流水线跑不通」。已修：`merge_pipeline_overrides()` 把请求体顶层覆盖并进 spec，
另有单测 `pipeline_body_overrides_reach_the_spec`。

### 修完之后的实测

```
[23:06:19] clip-a → running   [23:06:39] clip-a → passed   20s
[23:06:19] clip-b → running   [23:06:54] clip-b → passed   13s
[23:06:54] stitch → running   [23:07:19] stitch → passed   28s
```

| 节点 | 轮数 | token | 产物 |
| --- | --- | --- | --- |
| clip-a | 1 | 105,222 | `clip-a/clips/a.mp4` 42.6KB |
| clip-b | 1 | 104,398 | `clip-b/clips/b.mp4` 10.5KB |
| stitch | 1 | 199,134 | `stitch/out.mp4` 45.2KB **＋它自己又造的 `stitch/clips/a.mp4`、`b.mp4`** |

**合计 ~409k token，换来 3 条 ffmpeg 命令。**

### 修完之后的对比：产物交接落地（2026-11-13 07:4x）

改动：① `worktree` 真的生效 —— **同名 worktree 的节点共享一个工作区**；
② `gate: merge` 变成**不跑 run 的汇合点**（`pipeline_run::pass_gate`）。
spec：`scripts/experiments/vid-stitch-shared.json`（4 节点）。

```
[07:48:31] clip-a → running
[07:48:57] clip-a → passed   28s
[07:49:12] clip-b → passed   13s
[07:49:12] merge  → passed    0s   ← 没有 run（status.dir 为空）
[07:49:37] stitch → passed   22s
```

工作区（**只有一份片段**，上一版 stitch 里那两份重造的没有了）：

```
wt-clips/clips/a.mp4   36.4KB  07:48:44   ← clip-a 写的
wt-clips/clips/b.mp4   10.8KB  07:49:02   ← clip-b 写的
wt-clips/out.mp4       46.5KB  07:49:22   ← stitch 写的（拼接发生在两段写完之后，且没重写它们）
wt-clips/pipeline/*.md                     ← 各节点交接文件
```

| | 改动前 | 改动后 |
| --- | --- | --- |
| 节点数 / 有没有跑 run | 3（全跑） | 4（合并门 0 秒、**不跑 run**） |
| stitch 看得到上游产物吗 | ❌ 看不到，自己重造两份 | ✅ 直接读共享目录 |
| token（executor 口径） | 408,754 | **384,978**（−6%） |

**结论**：交接通道打通（`worktree` 同名共享 + 合并门不跑 run），验收盲区也消了一个
（拼接用的确实是上游那两个文件）。但 token 只降 6% —— 因为三个节点**仍然各自让模型写 ffmpeg 命令**。
这正是 `role: deterministic` 的价值上限：把「写一条无歧义命令」从模型手里拿走，
剩下的那点 token 才是真正需要判断的部分。

> 还没做的：验收仍然看不出「out.mp4 是不是由这两段拼的」。要治本得让合并门/确定性节点
> 顺手写一份**输入清单（路径 + sha256 + 时长）**，下游验收比它 —— 这是 `role: deterministic` 的下一小步。
>
> **这一条已经做掉了（2026-11-13）**，见下一节《产物输入清单 + `kind: provenance` + 可注册验收器》。

### 真正的缺口不是「缺 deterministic 角色」，是**节点之间没有产物交接**

> **历史状态（2026-11-12 当时的实现）**：下面这份目录快照与四条缺口，是当时用来解释
> 「为什么 409k token 只换来 3 条 ffmpeg 命令」的现场记录。四条后来都已修：`worktree` 同名共享、
> 合并门不跑 run、`role: deterministic`、以及「验收看不出 out.mp4 是不是由这两段拼的」→
> `kind: provenance`（见本文后面《产物输入清单 + `kind: provenance` + 可注册验收器（2026-11-13）》）。
> 保留这段是为了留住当时的实测数字与判断过程，**不代表现在的实现**；别照着它去找 bug。

```
pipeline/vid-stitch-1/
  clip-a/clips/a.mp4      42.60 KB
  clip-b/clips/b.mp4      10.50 KB
  stitch/clips/a.mp4      42.60 KB   ← 与上游字节数完全相同：它自己重造的
  stitch/clips/b.mp4      10.50 KB
  stitch/out.mp4          45.20 KB
```

- 节点工作区是 `<workspace_root>/<pipeline>/<node>`（`server.rs::pipeline_node_workspace`），**互相看不见**；
- `worktree` 字段在 `pipeline.rs` 里解析了，但 runner **从没用过**（死字段）；
- `gate: merge` 解析成 `NodeKind::MergeGate`，但 `pipeline_run.rs` 里**没有任何处理**；
- 验收只有 `artifact`（字节数）与 `command`（退出码），**看不出拼接用的是不是上游那两个文件** ——
  所以 stitch「通过」了，而它拼的其实是自己重造的副本。放到真实业务里等于：
  **上游改过的版本根本进不了成片**。

所以顺序应该是：**先做产物交接（worktree 落地 / 实现 merge gate / 或共享工作区），再谈 `role: deterministic`**。
两件都做完，这条链才够得着「20 行 bash 能跑通的不该进 harness」那条准入线 ——
现在它花了 409k token 去写 3 条 ffmpeg 命令，其中一个节点还在做重复劳动。

> 第二个验证（CAD：FreeCAD Python API 做法兰，10 次看一次成功率）**没做**：
> 需要先装 FreeCAD，且它验的是「语义层」命题，与上面这条流水线结论独立。

## `role: deterministic`：把「写一条无歧义命令」从模型手里拿走（2026-11-13）

上一节留下的那句话（「拼接节点仍然让模型写 ffmpeg 命令」）现在有了直接答案：给节点声明
`role: deterministic` + `cmd`，引擎自己跑，**不建 run、不进修复轮、0 token**。

spec 形状（`scripts/experiments/vid-stitch-deterministic.json` 是完整例子）：

```json
{
  "id": "vid-stitch-det",
  "deterministic_retries": 1,
  "nodes": [
    {"id": "clip-a", "role": "deterministic", "worktree": "clips",
     "cmd": "ffmpeg -f lavfi -i testsrc=... -y clips/a.mp4",
     "acceptance": "- id: a-file\n  kind: artifact\n  path: clips/a.mp4\n  min_bytes: 5000\n"},
    {"id": "merge", "kind": "gate", "gate": "merge", "depends_on": ["clip-a", "clip-b"]},
    {"id": "stitch", "role": "deterministic", "worktree": "clips", "depends_on": ["merge"],
     "cmd": "ffmpeg -i clips/a.mp4 -i clips/b.mp4 -filter_complex ... -y out.mp4"}
  ]
}
```

### 执行口径（`server.rs::run_deterministic_node`）

| 项 | 口径 |
| --- | --- |
| 跑在哪 | 节点工作区；**同名 `worktree` 共享目录**（上游产物直接看得见，不用重造） |
| 怎么跑 | `cmd /C`（`accept::run_command`，超时按进程树杀） |
| 判定 | 退出码 == 0 **且** 该节点 `acceptance` 全过 |
| 失败重试 | `spec.deterministic_retries`（默认 1，0 = 不重试），每次退避 1s，**不进模型修复轮** |
| 证据 | `<workspace>/pipeline/<node>.log`：命令 + 尝试次数 + 退出码 + 耗时 + 验收统计 + 输出尾巴 |
| 没有 run 目录 | 没有模型参与就没有轮次可记；日志就是它留在磁盘上的证据（结果里回 `log` 路径） |

`acceptance` 两种写法都认：带 ` ```yaml acceptance ` 围栏，或**直接写 YAML 片段**（解析失败会把片段再包一层围栏重试一次）。
这条兜底是必要的 —— 手写 spec 时几乎没人会记得写围栏。

**解析不出来必须响亮地失败**：返回 `passed: false` + `error: "acceptance 解析失败：…"`，
**不许**静默当成「0 项验收」只看退出码。静默的后果是「命令跑通了就算过」，那是在骗自己
（上一节 `stitch` 通过而其实拼的是自己重造的副本，就是同一类盲区）。
单测：`server::tests::deterministic_node_fails_loudly_on_bad_acceptance`（拿真实会踩到的写法
`artifacts:` 把条目挂在键下面，断言它失败且错误里带「acceptance 解析失败」）。

### 实测：4 节点全确定性流水线

`pwsh -NoProfile -File scripts\pipeline-run.ps1 -SpecFile scripts\experiments\vid-stitch-deterministic.json -WaitSeconds 300`

```
流水线 vid-stitch-det
  工作区根：D:\software\code\ideas\yuncai\.build-target\pipeline\vid-stitch-det
  → clip-a  已入队
  → clip-b  已入队
  → merge  已入队
  → stitch  已入队
  [11:02:40] clip-a → passed
  [11:02:40] clip-b → passed
  [11:02:40] merge → passed
  [11:02:40] stitch → passed
全部结束：clip-a=passed，clip-b=passed，merge=passed，stitch=passed
```

| | 视频拼接（模型版，上一节） | 全确定性版 |
| --- | --- | --- |
| 节点 / run 数 | 4 / 4 | 4 / **0**（合并门也不跑 run） |
| token | 384,978 | **0** |
| 耗时 | 约 2 分钟（等模型） | **约 1 秒**（4 条 ffmpeg） |
| 产物 | 三份片段 | `wt-clips/clips/a.mp4` 43.6KB、`clips/b.mp4` 11.1KB、`out.mp4` 53.3KB（`ffprobe` 20.000s = 两段各 10s） |
| 证据 | run 目录 | `wt-clips/pipeline/{clip-a,clip-b,stitch}.log` |

结论：一条能写成无歧义命令的流水线，**不该让模型参与**。模型的活是「决定拼什么、验收看什么」，
不是「再抄一遍 ffmpeg 参数」。`role: deterministic` 的边界也就清楚了：命令可以提前写死、
判定能落到退出码/字节数/输出比较上 → deterministic；需要判断、需要看内容 → 还是交回模型。

### 踩到的真 bug：pending 队列没去重 → 节点被派了两次

第一次跑完就看出响应不对：`POST /api/pipeline/run` 的 `started` 有 **7 条**（`a,b,b,merge,merge,stitch,stitch`），
比节点数多 3 条。而且多出来的不是「同一结果 push 两遍」，是**命令与合并门真的又跑了一遍** ——
把去重临时去掉再跑一次，追加计数文件直接写着 `a,b,b,s,s`：

```
started.count=7 : a,b,b,m,m,s,s
ran.txt: a / b / b / s / s      ← b 与 s 的命令各执行了两次
```

（为什么从响应上看着像「同一个对象」：`seconds` 只保留两位小数，同一条 ffmpeg 跑两遍常常落在
同一个值上；而节点日志是**覆盖写**，所以从磁盘上也看不出跑了两遍。只有 `started` 的重复暴露了它。）

根因在「解锁」与「派出」之间：

1. `pipeline_run::unlock_downstream` 的判定是「**状态还是 `pending`** 且依赖全过」；
2. 它返回的节点**状态当场不变** —— 模型节点要等 `start_run` 回来 `bind_dir` 才落 `running`，
   合并门/确定性节点要等跑完才落 `passed`；
3. 于是「已经排进 `pending`、但状态还没动」的节点，会被**同一次推进里后续的每一次 unlock 再返回一遍**；
4. `pipeline_enqueue` 老老实实把每次解锁到的节点追加进 `pending`，没有按 node id 去重 → 重派。

修法（两处，都很小）：

- `server::pipeline_enqueue` 加 `dispatched: HashSet<String>`：同一个节点在**一次推进里只派一次**（根因修复，
  所有调用方都受益：`/run`、`/rerun`、run 结束后的 `advance_pipeline`、状态对账）；
- `pipeline_run::unlock_downstream` 的文档写清这条契约：**它只给「该派出去」的节点，不改状态，调用方必须去重**。

单测 `server::tests::deterministic_pipeline_dispatches_each_node_exactly_once` 锁死三件事：
`started` 的节点序列正好是 `[clip-a, clip-b, merge, stitch]`、追加计数文件正好 3 行
（`a,b,stitch`，命令各跑一次）、四个节点全 `passed` 且 `ready` 为空。
另外：`pipeline_run` 的注册表是**全局**的，`reset_for_tests()` 会清空整张表，
所以碰注册表的测试都先抢 `pipeline_run::test_serial_lock()`（否则并行跑时节点会凭空消失，
看起来像「没派下游」——这个坑在写这条用例时真踩到了一次）。

### 怎么跑 / 怎么验

```powershell
$env:CARGO_TARGET_DIR='<仓库>\.build-target'
cargo build -p harness-rs
# 建议把 runs 指到仓库内：流水线工作区 = <runs 的父目录>\pipeline\<流水线 id>\
.build-target\debug\harness-rs.exe serve --port 8796 --runs <仓库>\.build-target\harness-runs
pwsh -NoProfile -File scripts\pipeline-run.ps1 -SpecFile scripts\experiments\vid-stitch-deterministic.json -WaitSeconds 300 -BaseUrl http://127.0.0.1:8796
cargo test -p harness-rs --lib
```

> 本机注意（与代码无关）：沙箱下 Rust 测试进程写不了系统 `%TEMP%`（`Os code 5 拒绝访问`，
> 87 条测试会假失败）。跑测试前把 `TEMP`/`TMP` 指到仓库内目录即可，例如
> `$env:TEMP='<仓库>\.build-target\tmp'; $env:TMP=$env:TEMP` —— 同一套用例随即 146 passed / 0 failed。

## 产物输入清单 + `kind: provenance` + 可注册验收器（2026-11-13）

补的就是这一节前面那句自己写下的盲区：**「验收看不出 out.mp4 是不是由这两段拼的」**。
以前 `stitch` 通过验收只说明「有个 `out.mp4`、字节数够」—— 上游交付的 `a.mp4` 就算被人换掉，
它照样通过。现在链条变成三件事：

1. 节点跑完时，harness 自己写一份**产物输入清单**（路径 + sha256 + 字节数，视频再带 ffprobe 时长）；
2. 下游 acceptance 用 `kind: provenance` 声明「我的输出必须由这些上游输入拼成」，harness 拿
   **上游清单里记的 sha256** 与**现在磁盘上的字节**比；
3. `ffprobe` 一类检查不再每个模板手抄一遍，改成 acceptance `kind: check` + 一张**可注册验收器表**。

### 1. 输入清单：`<worktree>/pipeline/<node>.inputs.json`

写在节点自己的工作区里（和 `<node>.log` 放一起），三处触发：

| 节点类型 | 什么时候写 | 说明 |
| --- | --- | --- |
| 合并门 `gate: merge` | 通过**之前** | 门是产物的汇合点；写不出清单/声明了却缺输入 → **门直接判失败**，下游 blocked |
| 确定性节点 `role: deterministic` | `cmd` 执行**之前** | 记的是「它消费时上游交付的那批字节」；声明了却缺输入 → **连命令都不跑**，直接判负 |
| 模型节点（executor/reviewer） | run 收工且通过时 | 只在 spec 真声明了 `inputs`/`outputs` 时写（否则每条流水线都多一个空文件） |

格式（`schema` 字段以后改格式要换版本号）：

```json
{
  "schema": "yuncai.pipeline.inputs/v1",
  "pipeline": "vid-stitch-prov",
  "node": "stitch",
  "writtenAt": "2026-11-13T11:22:11",
  "workspace": "…\\.build-target\\pipeline\\vid-stitch-prov\\wt-clips",
  "outputs": ["out.mp4"],
  "inputs": [
    {"path": "clips/a.mp4", "producer": "clip-a", "bytes": 43607,
     "sha256": "a840717cfbef3b311805e6b44a01db8abcbcd1ff1bd4ebf2c2b58e9f3af64afd", "duration": 10.0},
    {"path": "clips/b.mp4", "producer": "clip-b", "bytes": 11065,
     "sha256": "c79abdb0e4409dfd424cd850b0ba7644ed4861c2e60367e71ba53c486b06d469", "duration": 10.0}
  ],
  "missing": []
}
```

`inputs` / `outputs` 是节点上的**新 spec 字段**，两种写法都认（JSON 数组或逗号分隔字符串；路径分隔符统一成 `/`）：

```json
{"id": "clip-a", "role": "deterministic", "worktree": "clips",
 "outputs": ["clips/a.mp4"], "cmd": "ffmpeg … -y clips/a.mp4"},
{"id": "merge", "kind": "gate", "gate": "merge", "worktree": "clips", "depends_on": ["clip-a", "clip-b"]},
{"id": "stitch", "role": "deterministic", "worktree": "clips", "depends_on": ["merge"],
 "outputs": ["out.mp4"], "cmd": "ffmpeg … -y out.mp4"}
```

**不声明 `inputs` 时靠依赖推断**：取直接依赖的 `outputs`；依赖是**合并门**（它自己没有产物）就
透传门解析出来的输入。所以 `stitch` 的输入自然就是 `merge` 上游那两段，不用再抄一遍路径 ——
上面的清单就是这么来的。没声明 `outputs` 的普通节点**不猜**（猜出来的清单比没有清单更危险）。

`missing` 非空是**响亮信号**，不是装饰：门会因此判失败、确定性节点会拒绝开跑。
清单里写着「这个输入不在」却继续通过，等于把盲区又糊回去。

### 2. `kind: provenance`：下游必须证明自己用的是上游那两个文件

```yaml
- id: from-upstream
  kind: provenance
  from: pipeline/merge.inputs.json          # 上游清单（逗号分隔多个；省略则扫 pipeline/*.inputs.json）
  require: clips/a.mp4,clips/b.mp4          # 本节点输出必须由这些输入拼成
  own: pipeline/stitch.inputs.json          # 可选：本节点自己的清单也要与上游一致
```

判定口径（三种情况都各给一条证据）：

1. 上游清单里**没有** `require` 的某个路径 → 判负（「没有任何上游节点声明产出过它」）；
2. 多份清单对同一路径记了**不同的 sha256** → 判负（上游分支各造了一份同名产物，下游用哪份都说不清）；
3. 现在磁盘上的 sha256 与上游清单**不符** → 判负（**上游产物被改过就落这一条**）。

`own` 是可选的一层：本节点执行前自己记的哈希也得等于上游声明的哈希 ——
证明「我消费的就是我验的」，而不是拿一个事后才改的数字交差。

### 3. 实测：正向能过，改上游一个字节就炸

两条 spec（都是全确定性，0 token、约 2 秒）：

* `scripts/experiments/vid-stitch-provenance.json`（4 节点：`clip-a` / `clip-b` → `merge` → `stitch`）
* `scripts/experiments/vid-stitch-provenance-tamper.json`（5 节点：多一个 `tamper`，在 `merge` 之后
  给 `clips/a.mp4` **末尾追加一个 0x00 字节**）

**正向**（`POST /api/pipeline/run` 的 `started` 原样摘录）：

```
merge  → passed  （写下 merge.inputs.json：a.mp4 43607B/10.0s、b.mp4 11065B/10.0s）
stitch → passed
  from-upstream（provenance）ok
    clips/a.mp4  expected = actual = a840717c…  match=true
    clips/b.mp4  expected = actual = c79abdb0…  match=true
  out-duration（check: duration）ok   duration=20.0  expect=20  tol=0.5  delta=0.0
```

`out.mp4` 53278 B、`ffprobe` 20.0s（= 两段各 10s），`wt-clips/pipeline/` 下 4 份清单 + 3 份日志都在。

**反向**：`tamper` 用 `del /q pad.bin & fsutil file createnew pad.bin 1 & copy /b clips\a.mp4+pad.bin …`
追加 1 个字节（43607 → 43608）。上游 `merge.inputs.json` 是**追加之前**写的，所以：

```
tamper → passed
  a-byte-changed（check: changed）ok   recorded=a840717c…  actual=f2bf0a01…
stitch → failed
  from-upstream（provenance）未通过
    clips/a.mp4  expected = a840717c…  actual = f2bf0a01…  match=false
    clips/b.mp4  expected = c79abdb0…  actual = c79abdb0…  match=true   ← 没被改的那条不跟着背锅
  原因：clips/a.mp4 的 sha256 与上游清单不符：上游 a840717c…，现在 f2bf0a01…
```

这一次 `out.mp4` **照样被 ffmpeg 拼出来了**（53278 B，退出码 0）—— 旧口径（`artifact` 字节数）
会放过它，新口径把它按住。这就是这个功能存在的全部理由。

> **踩到的坑：反向测试会「空转通过」。** 第一次写 `tamper` 用的是
> `powershell -NoProfile -Command "$b=[IO.File]::ReadAllBytes('clips/a.mp4');…"`，
> `cmd /C` 把引号吃掉后 PowerShell 只把命令**回显**了一遍（日志尾巴里能看到
> `=[IO.File]::ReadAllBytes('clips/a.mp4');…`），退出码 0、一个字节都没改 ——
> `stitch` 的 provenance 当然照样过，整条反向测试等于没跑。改成 cmd 原生的
> `fsutil file createnew` + `copy /b` 之后，**还要能证明「我真的改了」**，于是有了
> `check: changed`（现在的哈希必须与清单里记的不同）。`changed` 不是玩具：任何
> 「这一步应该改变产物」的验收都应该能被自己的证据打脸，而不是靠人看一眼日志。

### 4. 可注册验收器：`kind: check` + `verifiers` 表

```yaml
- id: out-duration
  kind: check
  check: duration          # 验收器名字
  path: out.mp4
  expect: 20               # 秒
  tol: 0.5                 # 可选，默认 0.5
```

内置三个：

| 名字 | 检查 | 字段 |
| --- | --- | --- |
| `duration` | ffprobe `format=duration` 与期望值比，容差内算过 | `path`、`expect`（秒）、`tol`（默认 0.5） |
| `sha256` | 文件哈希等于期望（十六进制大小写不敏感） | `path`、`expect` |
| `changed` | 文件**现在的**哈希必须与清单里记的不同（「这一步确实改过它」） | `path`、`manifest`（可选，省略则扫 `pipeline/*.inputs.json`） |

**怎么注册新的**（`engine/harness/src/verifiers.rs`）：写一个
`fn(&Path, &Value) -> Value`，返回里带 `ok`，其余字段原样并进 evidence：

```rust
fn audio_loudness(workspace: &Path, item: &Value) -> Value {
    // …自己跑检查（拿得到整条 acceptance 条目，随便读字段）
    json!({"ok": true, "verifier": "loudness", "integrated_lufs": -16.2})
}
accept::verifiers::register_verifier("loudness", audio_loudness);
```

自定义的**优先于**内置表（可以覆盖）；名字认不出时判负并列出已注册的名字 ——
不认识的检查静默当通过，比没有检查更糟。单测
`verifiers::tests::custom_verifier_is_registerable_and_runs` 钉的就是「注册这件事真的能跑」，
不是「switch 里多写了一个分支」。

为什么值得把 ffprobe 收进代码：以前每个模板都抄一遍
`ffprobe -v error -show_entries format=duration -of csv=p=0 out.mp4`，抄错一个参数就变成
「命令退出码 0、其实输出是空的」，而 `kind: command` 只看退出码 —— 又是一条静默放行。
现在 spec 只声明**要什么**（20 秒 ± 0.5），怎么查在代码里统一改。

### 5. 怎么跑 / 怎么验

```powershell
$env:CARGO_TARGET_DIR='<仓库>\.build-target'
$env:TEMP='<仓库>\.build-target\tmp'; $env:TMP=$env:TEMP
cargo build -p harness-rs
.build-target\debug\harness-rs.exe serve --port 8796 --runs <仓库>\.build-target\harness-runs

# 正向（4 节点，stitch 的 provenance 应当 ok）
pwsh -NoProfile -File scripts\pipeline-run.ps1 -SpecFile scripts\experiments\vid-stitch-provenance.json -WaitSeconds 60 -BaseUrl http://127.0.0.1:8796
# 反向（5 节点，tamper 改上游一个字节 → stitch 必须 failed）
pwsh -NoProfile -File scripts\pipeline-run.ps1 -SpecFile scripts\experiments\vid-stitch-provenance-tamper.json -WaitSeconds 60 -BaseUrl http://127.0.0.1:8796

cargo test -p harness-rs --lib        # 167 passed / 0 failed（本次新增 21 条）
```

新增的 21 条单测（146 → 167）：

| 模块 | 用例 |
| --- | --- |
| `sha256` | `matches_published_vectors`（FIPS 公开向量 + 跨块 1e6 字符）、`incremental_matches_one_shot` |
| `artifacts` | 合并门透传、显式 `inputs` 优先、不猜未声明节点、清单字段、**改一字节就判负**、上游没声明过、两份清单互相矛盾 |
| `verifiers` | 内置 `sha256`、**`changed` 没改就不许过**、认不出的名字、自定义验收器可注册、缺字段要响亮 |
| `accept` | `check` 走注册表 + 细节并进 evidence、`provenance` 分发到 artifacts |
| `state` | 新 kind 能过 YAML 子集解析器（缺 `require`/`check` 要拒） |
| `server` | 全确定性流水线：**上游被改一字节 → 下游验收失败**；合并门声明了缺输入 → 门失败、下游 blocked；确定性节点缺输入时拒绝开跑；模型节点只在声明了 inputs/outputs 时写清单 |

### 6. 边界（别把话说大）

* `provenance` 证明的是「下游验的字节 == 上游清单记下的字节」，**不是**「ffmpeg 真的读了那两个文件」。
  要证明后者，要么让命令可复现（重跑比输出哈希），要么看输出的可检属性 ——
  本次 `stitch` 还带了一条 `check: duration`（20.0s = 输入 10s + 10s），这是**浅**证据：
  它能抓「只拼了一段」，抓不住「拼了别的同样 20 秒的片子」。
* 清单是**时点快照**。下游如果覆写自己的输入，之后再用 `provenance` 就会判负 —— 这是故意的：
  字节变了就说不清「输出是不是由这批字节拼的」。
* `duration` 依赖本机 `ffprobe` 在 PATH 上；没有就判负并说清原因（不静默返回 0）。
* 模型节点写清单是**尽力而为**：写失败只在服务日志里喊一声，不会把已通过的节点翻成失败
  （下游的 `provenance` 会在需要的时候强硬判负）。


