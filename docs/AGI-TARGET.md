# 云章 / harness 的 AGI 目标蓝图（v0.1）

> 这份文档把「AGI 平台可行性报告」翻译成**云章与 harness 具体要做的事**：
> 我们不训练模型，做的是报告里说的 **执行层 / 评估层 / 控制层**——让任何模型（包括未来的
> AGI 候选）在一个可执行、可评估、可审计、可回滚的环境里工作。目标不是「造 AGI」，
> 而是「造能安全承载、度量并改进 AGI 候选的工作台」。

## 0. 当前实现矩阵（2026-11-08）

| 层 | 能力 | 状态 | 怎么验证 |
| --- | --- | --- | --- |
| 执行层 | 下单/轮次/验收/handoff/回滚/取消/续跑/队列 | ✅ | `cargo test`（harness 58 项）+ 任务页 |
| 执行层 | 会话语义（continued/fresh）、SSE 事件流 | ✅ | `/api/events`、详情事件流 |
| 评估层 | acceptance（artifact/command）、diagnose、report.html | ✅ | `/api/run` 的 evidence |
| 评估层 | scorecard（完成率/轮数/耗时/首轮/修复/token） | ✅ | `/api/scorecard`（含 median/p90） |
| 评估层 | 套件（basic-v1/arc-mini-v1/debug-v2/tricky-v1/v2/ARC 导入） | ✅ | `/api/benchmarks`、`/api/benchmark` |
| 评估层 | 人类基线（套件级 + 按类别） | ✅ | `/api/report?label=bench:*` |
| 评估层 | 排行榜（套件/类别/模型/模型×类别） | ✅ | `/api/leaderboard` |
| 评估层 | 报告导出（Markdown + JSON） | ✅ | `/api/report`、`&format=json` |
| 控制层 | 沙箱写、进程树处置、预算（轮数+token）、解武装 | ✅ | cancel/token 实测 |
| 控制层 | 账本只增不删、体检、证据链 | ✅ | `diagnose`、`/api/run` |
| 控制层 | 模型记录与按模型对比 | ✅ | `state.run_config`、leaderboard.models |
| 控制层 | 单轮内实时熔断 | ❌ 未做（SDK 只在轮末给 usage） | 风险台账 R5 |
| 数据/训练 | 训练、GPU 集群、数据管道 | ⛔ 明确不做（不在范围内） | —— |

**一句话**：执行/评估/控制三层里，能做且已做的都做了；不做训练；单轮内实时熔断受 SDK 限制，明确记为残余风险。
## 1. 定位与边界

| 报告里的概念 | 云章/harness 对应物 | 现状 |
| --- | --- | --- |
| 执行层（模型执行 / 工具调用） | DSH 会话 + harness 的 `run` 循环（任务、轮次、验收命令、workspace.diff） | ✅ 已有：下单、轮次、验收、handoff、回滚 |
| 评估层（自动测试 / 结果验证） | 每轮 acceptance（artifact/command）、diagnose 体检、报告、每轮 diff | ✅ 已有；**指标聚合（scorecard）本轮补** |
| 控制层（权限 / 隔离 / 监控 / 回滚） | Windows 沙箱（workspace-write）、approval=never、进程树 kill、Job Object、halted 解武装、账本只增不删 | ✅ 大部分已有；治理台账本轮补文档 |
| 数据管道 / 训练流水线 | **不在范围内**：云章不训练模型、不管理 GPU 集群 | 明确不做 |

边界：云章不承诺「达到 AGI」，也不提供训练/推理集群；它提供的是**评测与治理外壳**。

**2026-11-09 补充约束：本机没有 GPU。** 因此不做本地训练/微调/大模型推理；模型能力全部经外部 API
（DSH 网关）提供，阶段 D（训练基础设施）只在外部云/租用算力下才考虑。
GPU/TPU、数据管道、模型训练属于外部基础设施，接进来只通过「模型提供方」与「任务工作区」。

## 2. 指标体系：报告里的七个维度，云章现在能测什么

| 维度 | 报告要求 | 云章当前的度量 | 缺口 / 下一步 |
| --- | --- | --- | --- |
| 通用性 | 多领域任务平均得分 | 按任务类型（模板分类）统计通过率 | 需要 benchmark suite（P2） |
| 推理能力 | ARC-AGI 等抽象推理得分 | 只能测「任务通过/失败、轮数、耗时」 | 需要接入 ARC-AGI 题目集（P3，外部数据） |
| 知识与常识 | 常识 QA 正确率 | 通过具体任务的 acceptance 间接测 | 需要标准题目集 |
| 语言能力 | 图灵测试 / 语言测试 | 多轮对话不在此 harness 的强项 | 不做（不在范围内） |
| 学习效率 | 少样本学习表现 | **轮数**（第几轮通过）≈ 试错效率 | 加「首轮通过率」「平均修复轮数」 |
| 适应性 | 动态环境成功率 | 失败后下一轮能否修好（fail→pass 路径） | 加「恢复率」指标 |
| 资源效率 | 计算/能耗成本 | 每轮耗时、总耗时；token 已按 run/类别聚合（来自 executor usage） | 费用单价（不做假精确） |

## 3. 分阶段计划与验收

### P0（已完成，2026-11-08）
- 执行层：下单 → 轮次 → 验收 → handoff → 账本；回滚、解武装、取消/续跑、队列。
- 评估层 v0：每轮 acceptance + `diagnose` + report.html + 每轮 `workspace.diff`。
- 控制层：workspace 沙箱、进程树处置、账本只增不删、SSE 实时事件。

### P1（本轮）：评估层 v0.1 —— 指标聚合
- harness 新接口 `GET /api/scorecard`：从所有 run 的 `state.json` 汇总
  - 总数、完成/失败/阻塞/预算用尽/已取消、解武装数
  - 完成率（按已结束单计算）、平均轮数、平均耗时（各轮 `seconds` 求和）、总耗时
  - 按工作区计数（Top N）
- 云章任务页显示一行「评估概览」：总数 / 完成率 / 平均轮数 / 平均耗时 / 解武装 / 取消
- 验收：接口单测（合成 run 数据）+ UI 实机显示 + 数字与 `diagnose`/报告一致

### P2：benchmark suite（2026-11-08 已落地 v1）
- `harness/benchmarks/basic-v1.json`：6 个**自包含**短任务（通用 2 / 代码 2 / 数据 1 / 文档 1），
  每条正文带 acceptance；不依赖工作区原有内容。
- `GET /api/benchmarks` 列套件；`POST /api/benchmark {"suite":"basic-v1"}` 把整套串行入队，
  每个 run 打标签 `bench:basic-v1` / `category:<类>` / `task:<id>`。
- `GET /api/scorecard?label=bench:basic-v1` 只看这套的指标；`/api/runs?label=` 同名过滤。
- 云章任务页「评估」按钮：选套件 → 运行 → 列表自动按 `bench:<id>` 标签过滤，评分行显示这套的指标。
- 验收：harness 单测（套件加载/未知套件/标签入队/按标签聚合）+ 真跑一遍 basic-v1：
  **6/6 complete，完成率 100%，平均 1.17 轮 / 29.1 秒，首轮通过 5、修复后通过 1**。

### P75：hard-v1 清洁重跑 + hard-v4 达到目标难度（2026-11-09）
- hard-v1 修复引号后重跑 6 单：**全部首轮通过**（累计 firstPass 11/12，唯一旧失败是引号 bug 造成的假失败）。
  结论：hard-v1 对 flash 太简单，不能再当「难」套件。
- 新增 hard-v4（2 题）：
  - `regex-mini`：实现 `.` `*` `^` `$` 的迷你匹配器（非法 `*` 抛异常）；
  - `grapheme-reverse`：按字素簇反转（组合符/ZWJ 家庭 emoji/国旗/肤色修饰）。
- 首跑（无记忆）：2/2 完成，**firstPass 1/2（50%）**，正是目标区间；grapheme 第一轮失败、第二轮修复通过。
- 真实 run 同时验证：每单自动 checkpoint（1–2 轮）、工具调用画像（7/10 次）。

### P93：C3 流水线编排骨架（2026-11-09）
- 新增 `pipeline.rs`：流水线是 DAG，节点有角色（planner/executor/reviewer）或闸门
  （gate: merge/review），`depends_on` 声明依赖。能力：
  - spec 校验：id 唯一、依赖存在、无自依赖、无环、gate 类型合法、merge gate 直连 executor ≥2；
  - 拓扑层级（同层可并行）+ 稳定拓扑序；
  - 状态机：依赖全 passed → ready；任一依赖 failed/blocked → **blocked 传播**；
  - `ready(passed, failed)` 是确定性的，审查者只读重算即可复现。
- 新增 `GET /api/pipeline`（示例 spec）与 `POST /api/pipeline`（校验 + 返回 order/levels/ready/errors）；
  非法 spec 返回 400。`scripts/pipeline.ps1` 支持内置示例 / `-SpecFile` / `-SpecJson`。
- 实测（HTTP + 脚本）：
  - 初始 ready=`plan`；plan 通过后 ready=`exec-a,exec-b`（两个 executor 同层并行）；
  - exec-a 失败后 ready 只剩 `exec-b`，`merge`/`review` 被 blocked；
  - 环 → 400 / 脚本 exit 1。
- 单测 6 项（topo/levels、ready 推进、失败阻塞、只读复现、非法 spec、JSON 往返）；**96 项全绿**。
- **边界**：不启动 DSH 会话、不调用 /api/merge、不自动生成 worktree；这是编排骨架，
  真正的「自动跑起来」仍需调用方串起 `start_run --role` + `merge-gate` + 审查。REMAINING B1 仍留该项。

### P92：C3 合并 gate（离线实现）（2026-11-09）### P92：C3 合并 gate（离线实现）（2026-11-09）
- 新增 `merge.rs`：`plan_merge(base, agents)` 按「谁碰了哪个文件」判定——
  同一路径被 ≥2 个 agent 改动/删除 → **冲突，拒绝合并**（保守，不做自动三方合并）；
  只被 1 个 agent 改动/删除 → 采纳；无人碰 → 保留 base。
  内容比较复用 fingerprint（FNV-1a），计划是确定性的，审查者只读重算即可复现。
- `apply_merge` 有冲突时返回 Err **且不写目标目录**；目标非空也拒绝覆盖。
- 新增 `POST /api/merge`：`{base,dest,agents:[{name,dir}],apply}` → 计划或 409。
- 新增 `scripts/merge-gate.ps1`（`-AgentDir` 用逗号分隔串；`pwsh -File` 下 `[string[]]` 只收 1 个元素的坑已绕开；
  body 用 UTF8 字节数组避开反斜杠转义）。
- 实测（临时目录 + HTTP）：
  - 改不同文件：预览 OK / apply 后 `a.txt=a1`、`b.txt=b`；
  - 改同一文件：**409 冲突，目标目录未写入**；
  - 审查者重算计划两次结果完全一致。
- 单测 5 项（disjoint / conflict / delete / reviewer 复现 / 路由级）；**90 项全绿**。
- 边界：这是「合并 gate」不是「自动编排」；planner→executor→reviewer 流水线、独立 worktree 自动生成、
  冲突后的自动仲裁仍未做（REMAINING.md B1）。

### P91：配额恢复包（剩余工作清单 + 探测/重跑脚本）（2026-11-09）### P91：配额恢复包（剩余工作清单 + 探测/重跑脚本）（2026-11-09）
- 新增 `scripts/check-quota.ps1`：跑极小探针单，exit 0=可用 / 2=QUOTA / 1=其它。
  修了一个坑：复用同一临时路径会导致 DSH `session "run-xxx" already exists` → blocked；
  改为每次随机唯一目录。实测当前返回 **exit 2（QUOTA）**。
- 新增 `scripts/rerun-after-quota.ps1`：先探测配额，exit≠0 直接停止（不制造无效数据）；
  可用时按序重跑 3 个 ARC 套件 → 重生成校准快照 → 跑验收审计。实测在 QUOTA 下正确拦截。
- 新增 `docs/REMAINING.md`：剩余工作分 A（只等配额，含验收门与 token 预算）、
  B（离线可做：C3 编排/顺序门/硬拦截/网络隔离）、C（明确不做）、D（口径残留）、
  E（配额恢复后开跑命令）、F（完成度估计 80% 工程 / 60% 验证）。
- README 增加两个脚本与 REMAINING 链接；`check-doc-links` 19 个文件全有效。
- 85 项测试全绿。

### P90：离线收尾——快照数据存疑标记 + 安装包刷新（2026-11-09）### P90：离线收尾——快照数据存疑标记 + 安装包刷新（2026-11-09）
- `calibration.ps1` 现在按套件读 `/api/acceptance-audit?label=`：有可疑 complete 的套件在判定后加
  「·数据存疑」，并写明「不能当有效成绩、需重跑」。
- 实测快照（18 套件）：`arc-eval-v2-c` → 「偏难·数据存疑」（形状漏洞 + QUOTA），
  `basic-v1` → 「太简单·数据存疑」（历史 `|` 元字符单）。hard-\* 合计 64 单、firstPass 49（77%）。
- 重新出包（MSI 8.12 MiB / NSIS 5.28 MiB）并安装：18 套件、审计 API 在线
  （scanned=164、suspectComplete=2）、`verify-api` 10/10。
- 安装包 = 最新引擎（含验收审计、ARC 2D 修复、18 套件）+ 最新 UI。
- 配额仍耗尽；3 个 ARC 套件与被标「数据存疑」的历史单待重跑。

### P89：验收定义审计（离线，订正历史成绩）（2026-11-09）### P89：验收定义审计（离线，订正历史成绩）（2026-11-09）
- 新增 `GET /api/acceptance-audit?label=`：扫描历史 run 落盘的 `state.acceptance`（只读，不执行命令），
  找出 ① cmd 元字符 ② `Get-FileHash` ③ ARC 期望网格不是二维数组（配逐格比较命令会把形状错的答案判过）。
  返回 `scanned / suspectComplete / rows`（含 run、outcome、问题列表）。
- 新增 `scripts/acceptance-audit.ps1`；`b64_decode` 与测试辅助编码都用 std 手写，不引第三方 crate。
- 真实账本实测：扫描 164 单，5 单有问题，其中 **2 单 `complete` 结论可疑**：
  - `run-1794116602015003`：csv-summary 的 `|` 元字符（历史已修）；
  - `run-1794208728944006`：ARC 展平期望（正是 P88 那个形状漏洞，已修但历史单仍留着）。
  另外 3 单是 budget-limited（QUOTA / Get-FileHash 历史单），不影响完成率结论。
- 用途：验收定义改了之后，用它决定哪些历史成绩要重跑，而不是整批都信或整批都扔。
- 85 项测试全绿。

### P88：ARC 大网格样本 + 抓到并修复验收漏洞 + 配额再次耗尽（2026-11-09）### P88：ARC 大网格样本 + 抓到并修复验收漏洞 + 配额再次耗尽（2026-11-09）
- 生成 `arc-eval-v2-c`（网格 ≤900 格，3 题）并跑真实模型：
  1/3 完成、firstPass 1/3。但**另外两单是 QUOTA（Insufficient Balance）**，不是能力失败；
  探针单也变 `budget-limited`，说明**配额再次耗尽**。
- 复查上一轮「全对」时抓到真 bug：导入脚本把期望**展平成一维数组**存进验收命令，
  于是形状错的答案（如 27x1 而非 9x3）能通过。已修：
  - 期望改成**二维网格** JSON（base64）；
  - 验收改为「先比行数 → 每行列数 → 逐格数值」；
  - `scripts/verify-arc-shape.ps1` 实测：错形状 exit=1、正确 exit=0；
  - `check-suites.ps1` 对 `arc-*` 套件强制检查 base64 是二维数组、命令含逐格比较。
- 三个 ARC 套件全部重新生成；`check-suites` fail=0（18 套件）。
- 导入脚本网络兜底：树页面 504 时用本地已知 id，单文件 raw 失败时用 jsdelivr，均带重试。
- **数据订正**：P87 里「6 份答案与官方源精确一致」的结论对「形状」无效（当时验收放过形状）；
  数值相同但形状可能不同，那批结果不能当 ARC 得分，只当管线自检。修复后需重跑才有有效成绩。
- 84 项测试全绿。

### P87：A3 起步——ARC-AGI-2 官方题集导入（2026-11-09）### P87：A3 起步——ARC-AGI-2 官方题集导入（2026-11-09）
- 官方数据确认可访问（raw.githubusercontent.com `arcprize/ARC-AGI-2`）；评价集 120 题。
- 新增 `scripts/import-arc-official.ps1`：抓评价题 id → 过滤网格大小 → 生成单个套件
  （示例 + 测试输入 + 精确网格验收）；默认只取小网格，避免题面过长。
- 两组样本实测（flash）：
  - `arc-eval-v2`（≤120 格，3 题）：**3/3 完成、firstPass 3/3**，中位 197s，token 975k；
  - `arc-eval-v2-b`（≤400 格，3 题）：**3/3 完成、firstPass 3/3**，中位 94s，token 1.06M。
- 发现并修复验收过松：原来只比较展平序列，可能放过错误形状；现改为**先比形状再逐格比数值**。
  复查 6 份答案：形状与数值**全部与官方源文件精确一致**。
- 边界：这是过滤后的小网格子集，不是完整 360 题协议，不能对外宣称「ARC-AGI-2 得分」。
- 安装包尚未包含这两个套件（下次打包一起）。

### P86：安装包刷新（15 套件，含 hard-v8）（2026-11-09）### P86：安装包刷新（15 套件，含 hard-v8）（2026-11-09）
- 重新出包（MSI 8.11 MiB / NSIS 5.28 MiB）并安装。
- 安装目录 15 个套件，`/api/benchmarks` 15 套件、hard-v8 可加载；`verify-api` 10/10。
- 安装包 = 最新引擎 + 最新 UI（首轮通过率/难度判定）+ 15 套件。

### P85：hard-v8 记忆 A/B（n=5）（2026-11-09）### P85：hard-v8 记忆 A/B（n=5）（2026-11-09）
- 基线（无记忆，P84）：**3/5（60%）**，expr 与 cron 首轮失败。
- 注入同一条「历史失败经验」（expr 优先级/右结合、cron 日周取或，不含答案）后重跑：
  **5/5（100%）全部首轮通过**，包括 expr 与 cron。
- 累计 hard-v8：10 单，firstPass 8/10（80%）。
- 与 P76（n=2）、P81（n=3）方向一致；这次 n=5，是目前最强的方向性证据。
- 诚实边界：仍是同一套题 + 方向性提示，不是统计显著性的普遍能力提升；实验后已清除记忆。
- 成本：本批 5 单 token ~5M（累计套件 7.9M）。

### P84：hard-v8——单套 firstPass 60%（2026-11-09）### P84：hard-v8——单套 firstPass 60%（2026-11-09）
- hard-v8 = hard-v7 三题 + 词频 Top-3 + 迷你 JSON Schema 校验（5 题）。
- 实测：**5/5 完成，firstPass 3/5（60%）**，落在目标区间：
  - expr-eval：首轮失败、二轮修复；
  - cron-next：首轮失败、二轮修复；
  - bool-expr / word-freq / schema-lite：首轮通过。
- 两道中等题按设计一次通过，正好把单套从 33% 拉到 60%，同时保留两个稳定失败点。
- 生成脚本的引号问题已修（`ConvertFrom-Json '...'` 用单引号），`check-suites` fail=0。
- 校准快照重生成，含 hard-v8。

### P83：UI 显示套件首轮通过率与难度判定（2026-11-09）### P83：UI 显示套件首轮通过率与难度判定（2026-11-09）
- 评估弹窗的套件行从「上次 X/Y · 中位 · token」扩展为
  「上次 X/Y · **首轮 N%（太简单/可接受/偏难）** · 中位 · token」；
  样本 <3 显示「首轮 x/y（样本不足）」，不假装有结论。
- 判定阈值与报告/校准快照一致：≥90% 太简单，<40% 偏难，其余可接受。
- 重新出包并安装，UIA 实测弹窗文本：
  `上次 15/15 · 首轮 100%（太简单）…`、`上次 1/1 · 首轮 1/1（样本不足）…`、
  `上次 12/12 · 首轮 83%（可接受）…`。`verify-api` 10/10。
- 前端 `npm run build` 通过；84 项 Rust 测试不变。

### P82：校准快照自动生成（2026-11-09）### P82：校准快照自动生成（2026-11-09）
- 新增 `scripts/calibration.ps1`：从 `/api/benchmarks` 生成 `docs/CALIBRATION.md`（套件/题数/已结束/
  首轮通过/通过率/中位/token/判定 + hard-* 合计），不调用模型。
- 实测快照（14 套件）：hard-* 合计已结束 54、首轮通过 41（**76%**）；hard-v7 67%、hard-v5/6 80%、
  hard-v4 75%、hard-v3 33%（历史含 QUOTA 与验收 bug，仅供参考）。
- 快照里注明「历史 QUOTA/验收 bug 的 run 仍在分母」，避免把基础设施问题读成能力问题。
- 84 项测试全绿。

### P81：记忆 A/B 在稳定失败点上的第二次实验（2026-11-09）### P81：记忆 A/B 在稳定失败点上的第二次实验（2026-11-09）
- 对象：hard-v7 三题（expr / cron / bool），这是目前最稳定的失败点。
- A 组（无记忆，上一轮）：expr 首轮失败、cron 首轮失败、bool 通过 → **1/3**。
- B 组（注入「历史失败经验」：幂右结合/一元负号优先级、cron 日周取或；不含答案）：
  **三题全部首轮通过 → 3/3**。
- 累计 hard-v7：6 单，firstPass 4/6（67%）。
- 诚实说明：n=3、记忆含方向性提示，仍属「链路有效」证据，不是统计显著的普遍提升；
  但这已经比第一次（n=2、含具体规则）更接近可用结论。
- 成本记录：B 组 3 单耗时 p90 582s、token 10.0M（模型在表达式/时间边界上调用很多）；
  大样本 A/B 前要先算预算。
- 实验后已清除记忆，默认不注入。

### P80：安装包刷新（14 套件）（2026-11-09）### P80：安装包刷新（14 套件）（2026-11-09）
- 重新出包（MSI 8.10 MiB / NSIS 5.27 MiB）并安装。
- 安装目录 `engine/harness/benchmarks` 含 **14 个套件**（含 hard-v1..v7、hard-v3b），
  `/api/benchmarks` 14 套件、hard-v7 可加载、`verify-api` 10/10。
- 安装包现在是「最新引擎 + 全部套件」的完整状态，不再落后于仓库。

### P79：hard-v7——首次低于 40% firstPass（2026-11-09）### P79：hard-v7——首次低于 40% firstPass（2026-11-09）
- hard-v7（expr + bool-expr + cron-next）实测：**3/3 完成，firstPass 1/3（33%）**，偏难。
  - expr-eval：首轮失败、二轮修复（稳定复现）；
  - cron-next：首轮失败、二轮修复——**日/周的「或」语义**（两个都受限时任一匹配）踩中；
  - bool-expr：首轮通过（NOT/AND/OR 优先级说明足够清楚）。
- 四套难度套件合计：hard-v4 1/2 + v5 4/5 + v6 4/5 + v7 1/3 = **10/15（67%）**，
  落在 40–70% 目标区间的上沿。
- 说明：hard-v7 单套 33% 低于目标，但「组合口径」67% 可用；下一步是补 1–2 道中等题平衡，
  或按套件分别报告而不是追求单套都进区间。
- 84 项测试全绿。

### P78：hard-v6 结果——难度集中在表达式求值（2026-11-09）### P78：hard-v6 结果——难度集中在表达式求值（2026-11-09）
- hard-v6（expr/grapheme + stack-vm + interval-merge + topo-lex）实测：
  **5/5 完成，firstPass 4/5（80%）**；唯一首轮失败仍是 **expr-eval**（第二轮修复）。
  stack-vm（跳转指令）、interval-merge（闭区间相切）、topo-lex（字典序 + 环检测）都首轮通过。
- 三套难度套件合计：hard-v4 1/2 + hard-v5 4/5 + hard-v6 4/5 = **9/12（75%）**。
- 规律：**规则说清楚、结构独立的题，模型一次就能做对**；能稳定触发首轮失败的是
  「优先级 + 一元负号 + 右结合」这类表达式/解析器题。要压到 40–70%，需要更多 expr 类题，
  或换官方/真实仓库基准（A3）。
- 84 项测试全绿。

### P77：hard-v5（5 题）与难度稳定性（2026-11-09）### P77：hard-v5（5 题）与难度稳定性（2026-11-09）
- 新增 hard-v5：hard-v4 两题 + expr-eval + bitpack（位打包）+ deep-merge（深合并/null 删除）。
- 实测（1 批 5 单，flash）：
  - 5/5 完成，**firstPass 4/5（80%）**；唯一首轮失败是 **expr-eval**（54 次工具调用，第二轮修复通过）。
  - bitpack/deep-merge 首轮通过（题面足够明确时模型能一次做对）；
  - grapheme-reverse 本批首轮通过（上一批首轮失败）——说明单题难度有方差，n=2 不能定论。
- 真实 run 仍验证：每单 1–2 个 checkpoint、工具画像 3–54 次。
- 结论：hard-v5 偏「可接受上限」（80%），要压到 40–70% 需要更多 expr 级别的题，或对同一套件重复取样。
- 84 项测试全绿。

### P76：记忆注入的第一次 A/B（2026-11-09）### P76：记忆注入的第一次 A/B（2026-11-09）
- 同一 hard-v4 套件，写入定向记忆（ZWJ/国旗/组合符容易漏，先切字素簇再反转）后重跑：
  **2/2 首轮通过**（无记忆批次 1/2）。
- 诚实说明：n=2，且记忆里带了具体规则提示（相当于人类经验），只能证明「注入→行为改变」这条链路有效，
  不能证明记忆普遍提升；要扩到多题/多轮才有统计意义。
- 记忆实验后已清除（`/api/memory` DELETE），默认不注入。

### P74：配额恢复 + 修复验收引号 bug + 真实 run 验证 C 能力（2026-11-09）### P74：配额恢复 + 修复验收引号 bug + 真实 run 验证 C 能力（2026-11-09）
- **配额恢复**：探针单（写 hello.txt）`complete`、1 轮、无 QUOTA，说明模型账户已可用。
- 修了两个验收命令 bug（都是生成脚本里把单引号写成了双单引号）：
  - `time-window`：`$j.''10:00''` → `$j.'10:00'`（之前三轮都因解析错误判 fail，其实 stats.json 是对的）；
  - `money-halfup`：`Round-Money ''2.675''` → `'2.675'`（双引号会被当成字符串内容带进参数）。
  同步修了 hard-v1/v2/v3/v3b 与生成脚本；`check-suites` 不再误报（`-join ''` 是合法的）。
- 重跑 `hard-v3b`（只含 binary-records + time-window）：两单都 `complete`、**首轮通过**；
  该批 firstPass 2/2（累计 3/4，因为旧的 QUOTA 单还在分母里，报告已单列基础设施错误）。
- 真实 run 验证了 C 阶段能力：
  - 自动检查点：两单各有 1 轮 checkpoint；
  - 工具审计：`pwsh=10/read=2/write=2`（14 次）与 `pwsh=7/read=2/working_directory=1`（10 次）。
- 84 项测试全绿。

### P73：安装包刷新（含角色与阶段前缀）（2026-11-09）### P73：安装包刷新（含角色与阶段前缀）（2026-11-09）
- 重新出包（MSI 8.09 MiB / NSIS 5.27 MiB）并安装。
- 安装后的引擎实测：`prompt --run --role reviewer` 输出含「角色：审查者」（926 字符）、
  9 个套件、`verify-api` 10/10。
- 当前安装包已包含：角色提示词、阶段归因、记忆读写、检查点、工具审计/白名单、轨迹、难度校准、
  基础设施错误单列。

### P72：C3 角色骨架（2026-11-09）### P72：C3 角色骨架（2026-11-09）
- 单 run 可声明角色：CLI `--role planner|executor|reviewer`（或 `POST /api/start {role}`）；
  落 `state.role` + 事件 `run/role`，`/api/run` 返回 `role`。
- 提示词按角色加段：规划者（只拆分不改文件）/ 审查者（只读给结论）/ 执行者（实现并自测）。
  默认不传 role 时行为与原来完全一致。
- 语义边界：这是**角色骨架**——不等于自动多 agent 编排，也没有合并 gate；独立 worktree、
  三角色流水线留到 C3 实现（需真实 run 验证）。
- 实测：`prompt --run --role reviewer` 含「角色：审查者」，默认无角色段。
- 84 项测试全绿。

### P71：报告里的阶段归因（2026-11-09）### P71：报告里的阶段归因（2026-11-09）
- 失败验收明细现在带 `[stage]` 前缀（仅当证据有 stage），例如 `[s1] a · bad`；便于按阶段看失败。
- 单测 `report_prefixes_failed_acceptance_with_stage`；82 项全绿。
- 注：这是纯报告改动，安装包引擎逻辑已包含 stages 数据模型；报告前缀要下次打包才进安装包。

### P70：安装包刷新（含记忆/阶段/检查点）（2026-11-09）### P70：安装包刷新（含记忆/阶段/检查点）（2026-11-09）
- 重新出包（MSI 8.09 MiB / NSIS 5.27 MiB）并安装。
- 安装后的引擎实测：9 套件、`/api/memory`（exists=false）、`/api/checkpoints`（临时 run 1 轮）、
  `/api/tools`、`/api/insights`、`/api/trace` 均可用；`verify-api` 10/10。
- 当前安装包已包含：工具审计/白名单、轮次检查点、阶段分组验收、记忆读写、轨迹导出、难度校准、
  基础设施错误单列。

### P69：B 记忆条目编辑接口（2026-11-09）### P69：B 记忆条目编辑接口（2026-11-09）
- 新增 `GET/POST/DELETE /api/memory`：
  - GET 返回 `{path, exists, bytes, content}`；
  - POST `{content}` 原子写入（临时文件 + rename）；
  - DELETE 清除。
- 路径与提示词注入一致：`HARNESS_MEMORY_FILE` 或 `%LOCALAPPDATA%\harness\memory.md`；
  写完下一轮 prompt 就会带上「历史经验」。
- 新增 `scripts/memory.ps1`（`-Set` / `-Clear` / 无参查看）。
- 实测：GET exists=false → POST 57 字节 → `prompt --run` 里出现该内容 → DELETE exists=false。
- 81 项测试全绿。

### P68：C2 阶段分组验收（数据模型）（2026-11-09）### P68：C2 阶段分组验收（数据模型）（2026-11-09）
- 套件任务可声明 `stages: [{id, acceptance: [...]}]`：这些验收合并进 run 的 hidden acceptance，
  并带 `stage` 标记（模型看不到）；证据里原样带出 `stage`，便于按阶段归因。
- **语义诚实说明**：当前是「分组验收、最终统一执行」，不是「阶段间顺序门」；顺序门需要 run 循环
  按阶段推进，等有配额再做真实实验再定。
- `check-suites.ps1` 增加 stages 校验（id 唯一、验收 id 必填、命令元字符）。
- 单测：`run_all_preserves_stage_marker`、`benchmark_stages_merge_into_acceptance_with_stage_marker`；
  80 项全绿。

### P67：检查点列表 API + 安装包刷新（2026-11-09）### P67：检查点列表 API + 安装包刷新（2026-11-09）
- 新增 `GET /api/checkpoints?dir=<run>`：列出有 `checkpoint/manifest.json` 的轮次
  （round/files/bytes/truncated）；实测临时 run 返回 1 轮。
- 重新出包（MSI 8.09 MiB / NSIS 5.27 MiB）并安装：安装后的引擎已含
  `/api/tools`、`/api/checkpoints`、`allowed_tools`、轮次检查点；实测 9 套件、checkpoints=1、tools=3、
  `verify-api` 10/10。
- 78 项测试全绿。

### P66：C2 轮次检查点 + 手动恢复（2026-11-09）### P66：C2 轮次检查点 + 手动恢复（2026-11-09）
- 新增 `checkpoint.rs`：每轮结束给工作区做**有上限的快照**（200 文件 / 5 MiB），写
  `rounds/round_N/checkpoint/` 与 `manifest.json`（files/bytes/skipped/truncated）；
  `HARNESS_CHECKPOINT=0` 可关；事件 `round/checkpoint`。
- 新增 CLI：
  - `harness-rs snapshot --workspace <dir> --out <dir>`
  - `harness-rs restore --run <dir> [--round N] [--apply]`（默认只预览；`--apply` 才写）
- 恢复语义：快照文件覆盖回去；工作区多出来的文件挪到 `rounds/round_N/restored_discarded/`；
  `manifest.json` 不会写回工作区（实测踩到并修复）。
- 实测（临时 run）：snapshot 1 文件 → 改 a.txt、加 new.txt → restore：
  `恢复 1 个文件，挪走 1 个`，a.txt 回到 v1，manifest 不泄漏。
- 77 项测试全绿。自动每轮快照从下一次真实 run 开始生效（本机暂无可验证的模型配额）。

### P65：C1 白名单（审计不阻断）（2026-11-09）### P65：C1 白名单（审计不阻断）（2026-11-09）
- 套件任务可声明 `allowed_tools: ["pwsh","read",...]`：经 `run_benchmark` → `start_run` 落到
  `state.allowed_tools` 并写 `run/allowed_tools` 事件；**不写进 task.md**（模型看不到）。
- `GET /api/tools?dir=` 返回 `allowed`、`violationCount`、`violations`（不在白名单的调用）。
- 设计上先审计不阻断：等有足够真实数据再决定哪些工具必须硬拦。
- 实测：无白名单的 run → allowed=0、violations=0；单测覆盖声明落盘与越界调用。
- 74 项测试全绿。

### P64：C1 工具审计落地（2026-11-09）### P64：C1 工具审计落地（2026-11-09）
- 新增 `GET /api/tools`：从 `rounds/*/executor.jsonl` 提取 `tool/call`，支持 `?dir=`（单 run）与
  `?label=`（聚合，limit 默认 200）；返回 `byTool` 计数与调用明细（round/turn/step/name/detail）。
- 新增 `scripts/tools-audit.ps1` 打印画像。
- 实测（expr-eval run）：78 次调用，`pwsh=69 / edit=4 / write=2 / read=2 / glob=1`；
  这解释了该单 443s 的耗时——大量 PowerShell 试错，而非模型「不会」。
- C1 已完成审计部分；白名单（`allowed_tools`）与阻断留到下一步。
- 73 项测试全绿。

### P62：安装包刷新（含记忆/轨迹/失败模式）（2026-11-09）### P62：安装包刷新（含记忆/轨迹/失败模式）（2026-11-09）
- 重新出包（MSI 8.06 MiB / NSIS 5.25 MiB），安装 exit=0。
- 安装后的引擎实测：`prompt --run` 可打印提示词（869 字符）、9 个套件、
  `/api/insights` 有数据、`/api/trace?label=bench:hard-v1` 6 条、报告含难度校准与基础设施错误。
- `verify-api` 10/10；应用启动后自动拉起安装目录引擎。
- 说明：这次安装包没有包含 Windows 侧的 `check-suites/insights/build-memory` 脚本（它们在仓库
  `scripts/` 下，不打包）；引擎与套件数据是完整的。

### P63：C 阶段设计文档（2026-11-09）
- 新增 `docs/TOOLS-MULTIAGENT.md`：现状、风险（越界写/注入/外泄/长任务/多 agent 冲突）、
  C1 工具审计与白名单、C2 长程 checkpoint、C3 规划/执行/审查三角色与合并 gate，含验收门。
- C1 可以先做、不需要 GPU：`/api/tools` 从 `executor.jsonl` 汇总工具调用画像。

### P61：记忆注入骨架（B 的第一步）（2026-11-09）### P61：记忆注入骨架（B 的第一步）（2026-11-09）
- 提示词构建支持可选「历史经验」段（上限 2000 字符），来源：
  `HARNESS_MEMORY_FILE` 或 `%LOCALAPPDATA%\harness\memory.md`；文件不存在/为空时行为与原来**完全一致**。
- 新增 `harness-rs prompt --run <dir>`：打印某一轮会发给执行者的提示词，不调用模型，用来检查注入。
- 新增 `scripts/build-memory.ps1`：从 `/api/insights` 生成 `memory.md`（失败模式 → 自然语言条目）。
- 实测：
  - 有 memory 文件 → prompt 含「历史经验」且含 `money-halfup` 模式；删除文件后 → 不含。
  - 生成的文件含 5 条模式；验证后已删除，默认行为保持关闭。
- 这是 B 的骨架；「注入后是否提升」的 A/B 需要配额，恢复后用 hard-v3 做对照。
- 72 项测试全绿。

### P60：失败模式库（B 的离线记忆）（2026-11-09）### P60：失败模式库（B 的离线记忆）（2026-11-09）
- 新增 `GET /api/insights?limit=N`：按 套件 × 任务 × 验收项 聚合失败次数、最近 run/轮次、证据样本；
  **基础设施错误（QUOTA 等）的 run 自动跳过**，避免把配额问题当模型弱点。
- 新增 `scripts/insights.ps1` 打印表格。
- 实测（当前账本）：
  - `hard-v2/report-bytes/sha ×3`：这是之前 `Get-FileHash` 验收 bug 的历史记录（已修）；
  - `money-halfup/pos` 在 hard-v1/v2/v3 各 1 次：真实的首轮陷阱；
  - `basic-v1/csv-summary/summary-rows ×1`：早期已修问题。
- 这是 B（记忆/学习闭环）的「失败模式库」；下一步可把它注入提示词做对照实验（需配额）。
- 70 项测试全绿。

### P59：轨迹导出（阶段 B 的数据出口）（2026-11-09）### P59：轨迹导出（阶段 B 的数据出口）（2026-11-09）
- 新增 `GET /api/trace`：
  - `?dir=<run>` 返回单条轨迹；
  - `?label=bench:x&format=jsonl` 返回多条，一行一个 JSON；
  - 字段固定：`schema=harness-trace-v1`、run_id、goal、labels、outcome、run_config、tokens、
    duration_seconds、rounds（n/verdict/seconds/evidence）。
- 新增 `scripts/export-trace.ps1`：从运行中的 harness 导出 JSONL，`-Label` 或 `-Dir` 二选一。
- 实测：`bench:hard-v1` 导出 6 条，首条 `run-1794194346350000`、1 轮、complete。
- 这是 B（记忆/学习闭环）的**数据出口**：训练不在本机做（无 GPU），但轨迹可以稳定导出
  给外部微调/分析；69 项测试全绿。

### P58：套件静态检查 + 安装包带 9 套件（2026-11-09）### P58：套件静态检查 + 安装包带 9 套件（2026-11-09）
- 新增 `scripts/check-suites.ps1`（离线，不调用模型）：检查 JSON 合法性、suite/task id 唯一、
  body 的 acceptance 块、验收命令的 cmd 元字符（`| & > <`）、setup 路径越界，并对
  `Get-FileHash`、`python` 依赖给出警告。实测：fail=0，warn=6（python 依赖）。
- 并入 `health-check.ps1`「附加」步骤；README 增加入口。
- 重新出包并安装：安装目录 `engine/harness/benchmarks` 现在含 **9 个套件**（含 hard-v1/v2/v3）；
  启动后 `/api/benchmarks` 9 套件、报告含「基础设施错误」段、`verify-api` 10/10。
- 配额仍未恢复：真实模型评测继续暂停（R12）。

### P57：基础设施错误单列（2026-11-09）### P57：基础设施错误单列（2026-11-09）
- 报告新增「## 基础设施错误（模型侧，供参考）」：扫描 `rounds/*/executor.jsonl` 的
  `QUOTA / TRANSPORT / AUTH / RATE_LIMIT`，列出 run、错误码、结论。
- 这样 hard-v3 里被配额打断的 run（budget-limited）与真正跑完的 run（complete）不会再混淆；
  实测列出 4 单，其中 1 单 complete（错误后恢复）。
- 单测：`evaluation_report_lists_infra_failures`；67 项全绿。

### P56：A2 中途遇到配额耗尽（2026-11-09）### P56：A2 中途遇到配额耗尽（2026-11-09）
- hard-v3 跑到最后两题时，模型返回 `QUOTA / Insufficient Balance`：`executor.jsonl` 里三轮都是
  `turn/end {code: QUOTA}`，每轮 1 秒内结束。工作区里只有 setup 文件，没有 `result.json/stats.json`。
- 因此 **hard-v3 的 binary-records、time-window 两单是基础设施失败，不是能力失败**：
  outcome=budget-limited（三轮都被判 fail），不能算进模型通过率。
- 有效数据：expr-eval 首轮失败、第二轮通过（真陷阱生效）；money-halfup 首轮失败、第二轮通过；
  pager/csv 首轮通过。hard-v1 首轮 5/6；hard-v2 修好验收后 6/6（偏简单）。
- 处理：暂停需要真实模型调用的评测，等配额恢复；期间做不需要模型的工作（验收脚本、报告口径、测试）。
- 待办（配额恢复后）：重跑 hard-v3 的两道题；把 hard-v3 的 firstPass 校准到 40–70%。

### P55：A2 扩题与难度校准（2026-11-09）### P55：A2 扩题与难度校准（2026-11-09）
- 新增三套刻意设置第一轮陷阱的套件（每套 6 题，max_rounds=3）：
  - `hard-v1`：金融 half-up 舍入 / 1-based 分页 / 日志根因 / 兼容重命名 / 精确字节。
    实测：6/6 完成，**firstPass 5/6（83%）**，p90 443s，token 2.65M；唯一首轮失败是货币舍入。
  - `hard-v2`：CSV 加负数与多区域、日志要求 `timeout_ms≥5000` 与两处证据、重命名加第三个动态引用、
    报告加 sha256 自检。**发现验收脚本 bug**：harness 里的 `powershell` 没有 `Get-FileHash`
    （旧版 Windows PowerShell），sha 检查永远失败；改用 `[Security.Cryptography.SHA256]` 后通过。
    修复后重跑 6/6 全首轮通过 → 对 flash 来说这套仍太简单（累计 firstPass 10/12）。
  - `hard-v3`：在 hard-v2 基础上加 3 道更硬的题——表达式求值（优先级/右结合/一元负号 `-2^2=-4`）、
    二进制记录解析（小端、UTF-8 名字）、按分钟时间窗聚合（边界 100ms/59s）。首轮 expr 已失败，
    其余在跑；用于把 firstPass 压到 40–70%。
- 教训：难度的瓶颈不是「题面复杂」，而是「模型一次就做对」；后续按 firstPass 迭代，不一次堆满。
- 所有套件可用 `pwsh -File scripts\run-suite.ps1 -Suite hard-vN -Repeat 1` 复跑。

### P54：A1 难度校准（2026-11-09，阶段 A 第一步）### P54：A1 难度校准（2026-11-09，阶段 A 第一步）
- `/api/benchmarks` 的套件 stats 增加 `firstPass` / `recovered`；报告新增「## 套件难度校准」：
  已结束、通过率、首轮通过率、判定（样本不足 / 太简单 / 可接受 / 偏难）。
- 阈值：样本 ≥3 才算；首轮通过率 ≥90% 判「太简单」，<40% 判「偏难」。
- 实测（2026-11-09 账本）：arc-mini/basic/debug/tricky-v1/tricky-v2 全部 100% 首轮 →
  全部标「太简单」；arc-sample 只有 1 单 → 样本不足。这证明当前套件不足以支撑能力结论，
  A2 要扩题并提高难度（目标首轮通过率 40–70%）。
- 单测：`evaluation_report_flags_too_easy_suite`（3 单首轮全过 → 报告出现「太简单」）。

### P53：删除旧独立 harness 仓库（2026-11-09）### P53：删除旧独立 harness 仓库（2026-11-09）
- 删除前确认：没有进程从旧目录运行；8791 是 `engine/harness/harness-rs.exe`，8402 代理脚本也在
  `target/release/engine/harness/scripts/probe/proxy_usage.py`。
- 删除 `D:\software\code\ideas\harness`（2,045 个文件 / 366 MB）。
- 同步收尾：
  - `run-suite.ps1`、`verify-ui.ps1`、`start-harness.ps1` 全部指向仓库 `target/release/harness-rs.exe`，
    cwd 用 `engine/harness`；
  - `harness.rs` 删掉硬编码 `D:\...\harness` 兜底（现在只认 env/配置/exe 同目录/engine/harness）；
  - `HARNESS-INTEGRATION.md`、`RISK-REGISTER.md`、README 与引擎 README 的命令路径全部改成合并后的。
- 重新出包并安装（NSIS exit=0）：任务页自动拉起引擎，`/api/benchmarks` 6 套件、`/api/templates` 15 条，
  `verify-api` 10/10；`verify-ui -UiOnly` 5 项 UIA 全过。

### P52：引擎合并进云章仓库（2026-11-09）### P52：引擎合并进云章仓库（2026-11-09）
- 用户选择方案 C：`harness-rs` 从独立仓库 `D:\software\code\ideas\harness\rust` 合并进本仓库
  `engine/harness/`，并成为 Cargo workspace 成员；`benchmarks/`、`templates/`、`scripts/probe/`
  （模型补丁 + 网关代理）一起搬入。
- 路径解析改成双布局兼容：
  - 引擎：`resolve_repo_dir` 同时找 `<ancestor>/<name>` 与 `<ancestor>/engine/harness/<name>`，
    支持 `HARNESS_TEMPLATES_DIR` / `HARNESS_BENCHMARKS_DIR`；模型补丁改为运行时定位
    （`HARNESS_PATCH` → exe 往上找 `engine/harness/scripts/probe/...` → crate 内兜底）。
  - 云章：`resolve_backend` 优先「exe 同目录 → `engine/harness/` → `resources/...` → 旧仓库」；
    `resolve_dir` 优先 repo/安装目录里的 `engine/harness`；不再强制要求 `webui.py`。
- 安装包（`bundle.resources`）现在自带引擎与数据，MSI 解包实测：
  `yuncai-studio.exe` + `engine/harness/{harness-rs.exe,benchmarks×6,templates×5,scripts/probe×2}`。
- 清洁安装验证：临时改名 `target/release/harness-rs.exe` 后启动云章，任务页自动拉起
  `engine/harness/harness-rs.exe`，`/api/benchmarks` 6 套件、`/api/templates` 15 条；
  再跑 `tricky-v2` 两单（真实模型）4/4 通过、firstPass 4、中位 15.3s。
- 构建入口：仓库根 `cargo build --release -p harness-rs`；安装包构建会先自动构建引擎
  （`beforeBuildCommand`）。
- 旧目录 `D:\software\code\ideas\harness` 已在合并验证通过后删除（2026-11-09，P53）。

### P51：带 label 的「按模型（该套件）」报告（2026-11-09 已落地 v1）### P51：带 label 的「按模型（该套件）」报告（2026-11-09 已落地 v1）
- 之前「按模型」只在全局报告；带 `bench:` 标签时看不到套件内部的模型对比。
- 现在 `GET /api/report?label=bench:<id>` 额外输出「## 按模型（该套件）」：模型 / 通过 / 通过率 /
  平均轮数 / 平均 / 中位 / p90 / token，只统计该套件的 run。
- 实测 arc-mini-v1：`(未记录)` 5/5（旧 run）、flash 5/5（中位 11.5s / p90 115.1s / 1.13M token）、
  pro 5/5（中位 11.1s / p90 139.3s / 450k token）。
- 单测：两个模型 + 另一套件的同模型 run，验证只统计本套件；全局报告不出现该标题。

### P50：补验 3 个盲区（2026-11-09）### P50：补验 3 个盲区（2026-11-09）
- 用户回到桌面后补验，全部通过：
  1. **模型覆盖的过滤效果**：写入 flash 后 chips 89 单/94%/1.1 轮 → 24 单/100%/1.0 轮，清空恢复。
  2. **导出 md / csv**：md 9,556 B（总览/按类别/按模型/最慢/失败分布齐全）；csv 6,123 B、86 行、
     表头正确（此前只实测过 JSON）。
  3. **导入 ARC 目录**：`import-dir/` → 「已导入 1 个套件」，套件行路径更新（此前只实测单文件）。
- 至此 `docs/VERIFY-RESULT.md` 的 7 项 UI 全部有实测证据；P24/P29/P40 等条目里的「待装机验证」
  已由本项关闭。
- 顺手加了 `scripts/start-harness.ps1`：从云章仓库根启动 harness（用户之前直接敲
  `harness-rs.exe` 报 command not found，因为 exe 在 harness 仓库的 target 下）。

### P49：验收 7/7 完成 + 对话框脚本定型（2026-11-08）### P49：验收 7/7 完成 + 对话框脚本定型（2026-11-08）
- 用户回到桌面时实测：导出 JSON → 另存为 → 保存成功（`ui-verify.json` 28,624 B，
  scorecard.total=89 / runs=85 / failures=5 / snapshots=8）；导入 `sample.json` →
  「已导入 arc-sample-v1（1 道题）」。验收矩阵 7/7。
- `verify-export-dialog.ps1` 收敛为「对话框能拉起并关闭」的稳定检查（UIA + EnumWindows；
  不再尝试自动填路径——系统保存框对绝对路径会报「路径不存在」，实测后放弃）。
- 真实保存/导入内容以手工实测为准；下次重验时人工点一次即可。

### P48：verify-ui 增加 UIA 自动检查（2026-11-08 已实测）### P48：verify-ui 增加 UIA 自动检查（2026-11-08 已实测）
- `verify-ui.ps1` 新增 `-UiOnly`：不装包、不启动，只跑接口冒烟 + UIA 检查。
- UIA 检查 5 项（已全过）：任务页可打开、评估弹窗可打开、导出/导入/模型覆盖按钮齐全、
  套件最近成绩可见、评分历史可见。全程不抢焦点。
- 用法：`pwsh -File scripts/verify-ui.ps1 -UiOnly`（游戏前台也安全，因为纯 UIA invoke）。

### P47：导出/导入对话框验收脚本（2026-11-08 已写，仅门禁实测）### P47：导出/导入对话框验收脚本（2026-11-08 已写，仅门禁实测）
- `scripts/verify-export-dialog.ps1`：UIA 打开评估弹窗 → 点「导出 JSON」→ 等「另存为」→
  ValuePattern 填路径 → 点保存 → 校验文件存在且含 `scorecard`；可选 `-ImportArc <path>` 再走一次「打开」对话框。
- 已实测：游戏前台时拒绝（exit 2）。真正的对话框路径要在你空闲时跑，不冒充已验证。
- 这一步补的正是验收矩阵里剩下的 2 项（导出/导入实际落盘）。

### P46：UI 验证（UIA 驱动，不抢焦点）（2026-11-08）### P46：UI 验证（UIA 驱动，不抢焦点）（2026-11-08）
- 用 UI Automation 在后台窗口上 Invoke，验证了真实界面（用户还在对局，全程未把云章切到前台）：
  - 任务页：89 个任务 / 完成 80 / 有问题 6；chips「完成率 94% · 平均 1.1 轮 · 平均 1m24s ·
    首轮通过 75 · 修复后通过 5 · token 6.5M · 解武装 3 · 已取消 2」；按类别行（通用 8/8、代码 12/12、
    数据 5/5、文档 2/2、推理 21/21）。
  - 评估弹窗：`导出评估报告 / 导出 JSON / 导出 CSV / 导入 ARC JSON / 导入 ARC 目录 / 模型覆盖` 全部存在；
    套件行显示「上次 X/Y · 中位 Zs · Ntk」（arc-mini 15/15、basic 12/12、debug 12/12、
    tricky-v1 6/6、tricky-v2 2/2、arc-sample 1/1）。
  - 点「记录当前评分」→ 提示「已记录：完成率 94% · 平均 1m24s · token 6.5M」，历史多一条
    `全局 · 18:23:51`。
  - 「模型覆盖」用 ValuePattern 写入 `deepseek-official/deepseek-flash` 生效，验证后清空。
- 证据截图：`docs/verify/ui-task-page-20261108.png`、`docs/verify/ui-eval-dialog-20261108.png`
  （capture-window 的 PrintWindow，不抢焦点）。
- **未验证**：导出/导入的实际文件对话框（会抢焦点、可能遮住对局），只验证了按钮存在；
  这部分等用户空闲时点一遍或保持「未验证」。
- 收尾：弹窗已关闭、模型覆盖已清空，应用停在任务页。

### P45：blocked 修复的端到端验证（2026-11-08）### P45：blocked 修复的端到端验证（2026-11-08）
- 故意用不存在的模型 id（`deepseek-v4-flash`）跑 tricky-v2 两单：
  `finish_running` 现在把两个立即退出的子进程记成 `blocked`（而不是空壳），
  scorecard 实测 `total=4 finished=4 complete=2 blocked=2`。
- 验证完删除这两条「故意失败」的 run，tricky-v2 恢复 2/2（不让测试数据污染套件统计）。
- 脚本顺手修了：`run-suite.ps1` 未跑完时改为 `exit 1`（之前超时也返回 0，会误导）。

### P44：真实账本上的跨模型对比 + 空壳 run 修复（2026-11-08）### P44：真实账本上的跨模型对比 + 空壳 run 修复（2026-11-08）
- 在装好的 harness（8791）上用同一套 arc-mini-v1 各跑 5 单：
  | 模型 | 通过 | firstPass | 中位 | p90 | token |
  | --- | --- | --- | --- | --- | --- |
  | deepseek-official/deepseek-flash | 5/5 | 5 | 11.5s | 115.1s | 1,133,684 |
  | deepseek-official/deepseek-v4-pro | 5/5 | 5 | 11.1s | 139.3s | 450,568 |
- 结论修正：同套件下 pro 的中位并不慢（11.1 vs 11.5s），token 反而少一半；
  p90 的差距（139 vs 115s）说明尾部才是差异所在。之前「pro 慢」是单样本长尾造成的。
- 顺手修了两个真问题：
  1. `model` 写错（`deepseek-v4-flash` 不存在，正确的是 `deepseek-official/deepseek-flash`）
     会让子进程初始化失败并立即退出，服务端却没留下 outcome —— 账本里出现 5 个「空壳 run」。
     已在 `finish_running` 修复：子进程非零退出且 state 无 outcome 时记 `blocked` + halted 原因 + `run/child_failed` 事件；
     单测覆盖。
  2. 清掉了那 5 个空壳 run（无 rounds/executor、无 outcome），arc-mini 恢复为 15 单全部结束。
- harness 测试 64 项全绿。

### P43：装好的 harness 端到端跑真模型（2026-11-08 实测）### P43：装好的 harness 端到端跑真模型（2026-11-08 实测）
- 通过 App 正在用的 8791（新版）跑 `tricky-v1`（3 单）：
  `run-suite.ps1 -Suite tricky-v1 -BaseUrl http://127.0.0.1:8791`
- 结果：6/6 complete（含历史 3 单）、passRate 100%、firstPass 6、中位 13.8s、p90 15.9s、430,806 token。
- 这一步证明：新 App + 新 harness + 真实网关模型 + 真实账本 全链路可用，不只是接口活着。
- 仍未做：UI 点击（用户对局中，前台 VALORANT，不抢焦点）。

### P42：装机完成 + 新 harness 10/10（2026-11-08）### P42：装机完成 + 新 harness 10/10（2026-11-08）
- 用户确认后执行 `verify-ui.ps1 -Force`：NSIS 静默安装 **exit=0**。
- 首次冒烟 5 项失败，根因不是包：**14:42 起的旧 harness 进程仍占着 8791**，新 App 连的是旧接口。
- 处理：停掉旧进程 → 重启 App（App 没有自动拉起 harness）→ 手动起新版
  `harness-rs.exe serve --port 8791` → `verify-api` **10/10 全过**（health/runs/scorecard 含 median+model/
  leaderboard/benchmarks stats/report md+csv+json/templates）。
- 脚本已修：`verify-ui.ps1` 先清掉 8791 的监听进程，起不来时兜底启动新版 harness。
- UI 点击仍未做：用户正在对局（VALORANT 前台），不抢焦点；等离开对局再点 7 项。

### P41：前端静态预览校验（2026-11-08 部分完成）### P41：前端静态预览校验（2026-11-08 部分完成）
- 用 `vite preview` 起 dist，HTTP 验证：首页 200、`/assets/index-*.js` 200（516,878 B）、
  CSS 200（49,852 B），说明打包产物可被正常加载。
- 尝试 headless Edge/Chrome 截图做渲染验证：两者都 **exit 13**（本环境 headless 不可用），
  所以「渲染/点击」仍未验证，不冒充通过。
- 结论：bundle 层面（字符串 + 资源加载）已验；渲染与交互必须在真实 WebView2（装机后）验。

### P40：UI 导出 CSV（2026-11-08 已落地，待装机验证）### P40：UI 导出 CSV（2026-11-08 已落地，待装机验证）
- 「评估」弹窗新增「导出 CSV」按钮：走 `/api/report?label=&format=csv`，存为 `.csv`
  （每单 run/task/outcome/rounds/seconds/tokens/model）。
- 安装包已重出：NSIS 4,969,447 B（16:42:47）、MSI 7,675,904 B（16:42:29）；
  bundle 516,878 B，检索到「导出 CSV」「导出 JSON」「模型覆盖」「导入 ARC 目录」。
- MSI 载荷复验通过：yuncai-studio.exe 15,226,368 B，版本 云章工作室 0.1.0。
- UI 点击仍待装机验证（前台在游戏）。

### P39：CSV 报告（2026-11-08 已落地 v1）### P39：CSV 报告（2026-11-08 已落地 v1）
- `GET /api/report?label=&format=csv`：每单一行（run/task/outcome/rounds/seconds/tokens/model），
  字段一律加引号、内部引号翻倍，直接喂表格软件。
- 实测 `bench:tricky-v1&format=csv`：4 行（表头 + 3 单），时间与 token 与 scorecard 一致。
- 三种格式各有用途：Markdown 给人读、JSON 给程序、CSV 给表格。

### P38：报告 slow 参数（2026-11-08 已落地 v1）### P38：报告 slow 参数（2026-11-08 已落地 v1）
- `GET /api/report?slow=N` 控制「最慢的 N 单」行数（1..20，默认 5，越界自动夹紧）。
- 实测 `bench:basic-v1&slow=2`：只列 2 行，首行仍是 csv-summary（122.7s / 2 轮 /
  `summary-rows (第 1 轮)`）。
- 单测：3 单按耗时排序、slow=2 → 2 行；slow=99 → 夹到 20。

### P37：无 UI 跑套件脚本（2026-11-08 已落地 v1）### P37：无 UI 跑套件脚本（2026-11-08 已落地 v1）
- `scripts/run-suite.ps1`：起临时 harness → 入队套件（可 repeat / model）→ 轮询 → 打印
  完成/通过率/firstPass/中位/p90/token → 清理。
- 实测（临时 runs，tricky-v1）：入队 3 单 → 3/3、100%、firstPass 3、中位 14.2s、p90 14.8s、211,448 token。
- 用途：不开应用也能复跑评估；和 UI 里的「运行」走同一套 `/api/benchmark` 接口。

### P36：MSI 载荷校验脚本（2026-11-08 已落地 v1）### P36：MSI 载荷校验脚本（2026-11-08 已落地 v1）
- `scripts/verify-msi-payload.ps1`：`msiexec /a` 管理安装到临时目录 → 校验主程序存在与版本 → 清理。
  不安装、不改注册表、不建快捷方式。
- 实测：载荷 `yuncai-studio.exe` 15,226,368 B，版本 云章工作室 0.1.0 / file 0.1.0 → 通过。
- 用途：每次重出包后先验「包里装的是不是这一版」，再谈装机；与 bundle 字符串检查（P35）、
  接口冒烟（P25）、装机点验（P30）组成四步闭环。

### P35：产物静态校验（2026-11-08）### P35：产物静态校验（2026-11-08）
- 在 `apps/studio/dist/assets` 的最终 bundle（约 516 KB）里检索到全部新 UI 字符串：
  「导出 JSON」「模型覆盖」「导入 ARC 目录」「上次 」「中位」「导出评估报告」「记录当前评分」。
- 安装包时间戳与体积：NSIS `云章工作室_0.1.0_x64-setup.exe` 4,965,429 B（16:20:50）、
  MSI `云章工作室_0.1.0_x64_zh-CN.msi` 7,671,808 B（16:20:32）。
- 这说明「打包产物里确实有这些功能」，不等于「点通了」；运行期点击仍待装机验证。
- 方法可复用：升级后先 grep bundle 字符串，再跑 verify-api，最后点 UI——三步都过才算闭环。

### P34：clippy 清零（2026-11-08）### P34：clippy 清零（2026-11-08）
- harness `cargo clippy --release` 现在 0 warning：修了 `split_once`、`body.len()`、
  `is_some` 后 `unwrap`、`map` 返回 `()`、复杂类型别名（`RunRow`）、`load_templates` 的 type_complexity；
  两个暂未使用的工具函数（`notify`/`changed_paths`）加 `#[allow(dead_code)]` 并注明保留原因。
- `cargo test` 仍 61 项全绿；release 二进制已重建。

### P33：tricky-v2 进入真实账本（2026-11-08 实测）### P33：tricky-v2 进入真实账本（2026-11-08 实测）
- 之前 tricky-v2（隐藏验收：精确字节）只在临时 runs 跑过，`/api/benchmarks` 里 stats 为 none；
  现在在真实账本跑了一轮：**2/2 complete、firstPass=2、median 9.8s、118,530 token**，套件列表不再是空成绩。
- 顺带验证：隐藏验收（`acceptance_extra`）在真实账本下仍按精确字节判定，两次都首轮通过。
- 现在五个套件在真实账本里都有成绩：basic-v1 / arc-mini-v1 / debug-v2 / tricky-v1 / tricky-v2。

### P32：套件 × 失败验收（2026-11-08 已落地 v1）### P32：套件 × 失败验收（2026-11-08 已落地 v1）
- 全局报告增加「套件 × 失败验收」：把失败 run 的 `bench:` 标签和失败验收 id 交叉计数，
  直接看出「哪个套件的哪条验收在坑」。
- 真实全局账本目前没有带套件标签的失败 run（旧失败是手动单，无标签），所以该段按条件不显示；
  行为由单测覆盖：failed run（bench:csv + summary-rows）→ `| csv | summary-rows | 1 |`。
- 和 P31 的关系：P31 是全局按验收项，P32 是再按套件拆，定位更细。

### P31：报告「失败分布（按验收项）」（2026-11-08 已落地 v1）### P31：报告「失败分布（按验收项）」（2026-11-08 已落地 v1）
- 报告新增失败分布：把未通过验收按「验收项 id」计数（取失败明细的第一个词），
  用来判断「是模型不行，还是某条验收总在坑人」。
- 实测真实全局报告：出现 `meta 1`、`never 1` 等计数；旧 run 没有明细时显示
  「无失败验收明细（最后一轮结论：…）」，不伪造原因。
- 单测：一条 failed run（grid exit=1 · lines mismatch）→ 分布表 `| grid | 1 |`。

### P30：装机验收脚本 verify-ui.ps1（2026-11-08 已写，仅门禁实测）### P30：装机验收脚本 verify-ui.ps1（2026-11-08 已写，仅门禁实测）
- `scripts/verify-ui.ps1`：前台是 VALORANT 时默认拒绝（exit 2）；确认空闲加 `-Force`。
- 它做：静默装 NSIS → 启动云章 → 等 8791 → 跑 `verify-api.ps1` → 打印「UI 点验清单」
  （模型覆盖、导出 md/json、导入 ARC、套件最近成绩、记录评分）。
- 已实测：门禁（游戏前台 → exit 2）。装包/启动/点验清单部分要在你空闲时跑，不冒充已验证。
- 价值：装机这一步从「手动记步骤」变成一条命令，接口冒烟自动跑，UI 只留 6 个点击项。

### P29：评估弹窗「模型覆盖」与「导出 JSON」（2026-11-08 已落地，待装机验证）### P29：评估弹窗「模型覆盖」与「导出 JSON」（2026-11-08 已落地，待装机验证）
- 评估弹窗新增「模型覆盖」输入：填了就随套件运行把 `model` 传给 harness，并按该模型过滤评分
  （`/api/scorecard?label=&model=`）；留空行为不变。
- 新增「导出 JSON」按钮：走 `/api/report?...&format=json`，保存为 .json（与 Markdown 导出并列）。
- 说明：旧 run 没有 `run_config`，不会被模型过滤算进来——弹窗里已写明。
- 安装包已重出，**UI 待装机验证**（前台仍在游戏）。

### P28：稳定性复跑 debug-v2 ×2（2026-11-08 实测）### P28：稳定性复跑 debug-v2 ×2（2026-11-08 实测）
- 用 `repeat=2` 在真实账本上把 debug-v2 跑了两遍（新增 8 单，共 12 单），并快照
  `bench:debug-v2`（note=稳定性 repeat=2）。
- 结果：12/12 complete、passRate 100%、**firstPass=12、recovered=0**；
  avg 18.7s / median 14.0s / p90 41.5s。
- 对比复跑前（4 单）：median 10.4s / p90 14.2s——复跑批整体偏慢，p90 明显上升；
  首轮通过率没有下降（没有出现「第二次反而失败」）。
- 结论：这套题对当前模型稳定；复跑的价值在于把 p90 拉出来，说明单次 4 单的 p90 不可靠。
### P27：scorecard 按模型过滤（2026-11-08 已落地 v1）
- `GET /api/scorecard?label=&model=`：`model` 对 `provider / model` 做大小写不敏感子串匹配。
  这样能看「某套件 + 某模型」这一格，而不是只能看全局或排行榜。
- 实测真实 basic-v1：全部 12 单；`model=deepseek-flash` → 6 单（复测那批，中位 20.1s）；
  `model=deepseek-v4-pro` → 0 单（真实账本里没有 pro）。
- `scripts/verify-api.ps1` 增加这一项检查（9 项）。
- 边界：旧 run 没有 `run_config`，不会被任何 model 命中（不猜）。

### P26：机器可读的 JSON 报告（2026-11-08 已落地 v1）### P26：机器可读的 JSON 报告（2026-11-08 已落地 v1）
- `GET /api/report?label=...&format=json`：返回 `{label, generated_at, scorecard, runs[], failures[], snapshots[], benchmarks_dir}`，
  每单含 run/task/outcome/rounds/seconds/tokens/model；失败含未通过验收（id/exit/output）。
- 实测 `bench:basic-v1`：total=12、runs=12、failures=0、snapshots=2。
- 用途：外部看板/脚本不必解析 Markdown；`verify-api.ps1` 已加这项检查。
### P25：评估层接口冒烟脚本（2026-11-08 已落地 v1）
- `scripts/verify-api.ps1`：只读检查 health / runs(total,running_pid) / scorecard(median,p90) /
  leaderboard(categories,models) / benchmarks(stats) / report(总览+人类基线或按类别) / templates(15 条)。
- 实测：对 8796 新 harness **7/7 通过**；对 8791 旧 harness 会按预期报缺接口（等重启后应全过）。
- 用途：以后每次升级 harness 后，先跑它再谈 UI，避免把「接口没上线」误判成「功能坏了」。
### P24：套件列表带最近成绩（2026-11-08 已落地，待装机验证）
- `GET /api/benchmarks` 的每个套件增加 `stats`（来自真实 runs 的 bench:<id> 标签）：total / finished /
  complete / passRate / avg / median / p90 / tokensTotal / lastTs。
- 云章「评估」弹窗每行显示「上次 X/Y · 中位 Zs · token N」，没跑过显示「还没有跑过」。
- 实测真实 runs：arc-mini 5/5（中位 5.1s）、basic-v1 12/12（14.0s）、debug-v2 4/4、tricky-v1 3/3；
  tricky-v2 显示 none（它只在临时 runs 里跑过，不串数据）。
- UI 待装机验证；后端与数据已实测。
### P23：慢单带原因（2026-11-08 已落地 v1）
- 「最慢的 5 单」增加「未通过的验收」列：先看最终失败原因，若 run 最终通过但中间有失败轮，
  则标出那一轮未通过的 acceptance（如 `summary-rows (第 1 轮)`）。
- 顺手修了一个 id 读取 bug：state 里的 evidence 用 `acceptance_id` 而不是 `id`，之前显示成「?」。
- 实测 basic-v1：最慢单 csv-summary（122.7s，2 轮）现在显示 `summary-rows (第 1 轮)`，
  和 P22 的根因（cmd 管道拆坏验收）对得上。
- 单测：一条 2 轮 run（第 1 轮 grid 失败、第 2 轮过）→ 慢单行包含 `grid (第 1 轮)`。
### P22：验收命令的 cmd 元字符 bug（2026-11-08 已修复并复测）
- **根因**：basic-v1 `csv-summary` 的验收命令含 `|`，而 harness 用 `cmd /C` 执行——
  cmd.exe 先把 `|` 当管道拆开，实际跑的不是我们写的 PowerShell。首轮 exit=255，判 fail；
  第 2 轮模型在工作区造了个 `ConvertFrom-Json.cmd` 垫片，正好被 cmd 的管道右侧调用到，
  于是「碰巧通过」——这就是之前 122.7s 长尾与 0.08× 偏差的真正来源。
- 修复：命令改成 `$j=ConvertFrom-Json (Get-Content -Raw ...)`（无管道）；
  测试新增守卫：templates/benchmarks 的每条 acceptance `cmd` 不得含 `| & > <`。
- 复测 basic-v1（修完后，6 单）：**6/6 首轮通过**，avg 12.3s / median 10.7s / **p90 22.5s**，
  `recovered=0`；csv 工作区只剩 data.csv 与 summary.json，**不再有 ConvertFrom-Json.cmd**。
- 对比修复前：avg 29.1s / median 10.8s / p90 122.7s / firstPass 5 / recovered 1。
- 真实账本复测（同一 runs 目录再跑 6 单，共 12 单）：complete 12/12，firstPass 11、recovered 1
  （那条 recovered 是修复前的旧 csv-summary），avg 24.8s / median 14.0s / **p90 30.8s**（修复前 122.7s）；
  已存快照 `bench:basic-v1`（note=验收命令修复后复测）。
### P21：报告「最慢的 5 单」+ 数据类长尾复盘（2026-11-08 已落地 v1）
- 报告新增「最慢的 5 单」段：run、任务、结论、轮数、耗时、token（按单 run 总耗时降序）。
- 用它对 basic-v1 的长尾做了复盘：`run-1794116602015003`（csv-summary）耗时 122.7s、2 轮：
  - 第 1 轮 9.9s：`csv` 与 `summary` 两个 artifact 都通过，但 `summary-rows` 验收命令 **exit=255**（PowerShell 解析/内容问题），判 fail；
  - 第 2 轮 112.8s：通过，但工作区多出一个 `ConvertFrom-Json.cmd`（406 B）——模型为了跑通命令自己造了辅助脚本。
- 这条长尾不是 harness 慢，而是「一次验收失败 + 第二轮 113s 的排查/兜底」；它正好解释了数据类
  机器/人类 0.68× 与套件级 0.08× 的差别。`ConvertFrom-Json.cmd` 这种残留文件是评测环境该观察的副作用。
### P20：ARC 目录导入 UI（2026-11-08 已落地，待装机验证）
- 「评估」弹窗新增「导入 ARC 目录」：选目录 → `POST /api/benchmarks/import-arc-dir` → 刷新套件列表，
  成功显示「已导入 N 个套件（M 个文件失败）」。
- 后端目录导入此前已在 8796 临时服务验证（两好一坏 → count=2 / errors=1）；这次补的是 UI 入口。
- 安装包已重出，但**尚未安装重启**（前台在游戏），所以「点按钮」这一步仍待验证——不冒充已点通。
### P19：按类别的人类基线（2026-11-08 已落地 v1）
- 报告在「人类基线」之后增加「按类别的人类基线」：每个 category 的人类分钟、人类平均/题、
  机器中位/题、机器/人类比（人类分钟按该类标注题数均摊）。
- 实测 basic-v1：代码 4 min/120s vs 8.1s（0.07×）、数据 3 min/180s vs 122.7s（**0.68×**）、
  文档 3 min/180s vs 12.6s（0.07×）、通用 4 min/120s vs 11.6s（0.10×）。
- 数据类是唯一接近人类耗时的类别（长尾任务），这正是按类别拆分才看得见的差别。
- 样本：`docs/verify/eval-report-human-categories.md`。
### P18：给三个套件补人类基线（2026-11-08 已落地 v1）
- 给 basic-v1（6 题，共 14 分钟）、debug-v2（4 题，共 8 分钟）、tricky-v1（3 题，共 7 分钟）
  补了 `human_minutes`（作者自测，`human_note` 已注明非标准化基线）。
- 三套件的报告都能出「人类基线」段，实测机器/人类中位比：
  | 套件 | 人类总用时 | 人类平均/题 | 机器中位/题 | 机器/人类 |
  | --- | --- | --- | --- | --- |
  | basic-v1 | 14 min | 140.0s | 10.8s | 0.08× |
  | debug-v2 | 8 min | 120.0s | 10.4s | 0.09× |
  | tricky-v1 | 7 min | 140.0s | 13.8s | 0.10× |
- 这些是「作者自测 vs 机器中位」的耗时比，不是智力等价；题太简单，0.1× 不代表强 10 倍。
### P17：人类基线对比（2026-11-08 已落地 v1）
- 套件 JSON 里已有的 `human_minutes`（作者自测）现在会进入报告：`GET /api/report?label=bench:<id>`
  输出「人类基线」段 —— 标注题数、人类总用时、人类平均每题、机器中位每题、机器/人类比。
- 实测 arc-mini-v1：5 题标注共 7 分钟（人类平均 84s/题），机器中位 5.1s/题 → **0.06×**。
- 明确写进报告：人类用时是作者自测，不是标准化人类基线；机器用时是账本中位数。
- 边界：没有 `human_minutes` 的套件（如 basic-v1 部分任务）不会显示该段，不编造基线。
### P16：模型 × 类别交叉表（2026-11-08 已落地 v1）
- `GET /api/leaderboard` 增加 `modelCategories`：按「模型 × category」聚合（通过率/轮数/中位耗时/token）。
- 全局报告增加「模型 × 类别」表（最多 24 行），用于跨模型、跨领域的横向对比。
- 实测（arc-mini-v1，每模型 5 题，标签 bench:arc-mini-v1）：
  | 模型 | 类别 | 通过 | 中位耗时 | token |
  | --- | --- | --- | --- | --- |
  | deepseek-flash | 推理 | 5/5 | 5.5s | 262,256 |
  | deepseek-v4-pro | 推理 | 5/5 | 19.1s | 607,118 |
  这是同一批题的交叉行，不是「谁更强」的结论（样本 5 题）。
### P15：分位数指标（2026-11-08 已落地 v1）
- scorecard / 排行榜 / 按类别 / 按模型都加了 `medianSeconds` 与 `p90Seconds`（nearest-rank）。
  原因：P14 的跨模型对比里，pro 的均值被一次 264.6s 长尾拉到 65.2s，中位数只有约 19s。
- 报告「总览 / 按类别 / 按模型」都显示中位耗时；basic-v1 实测 avg 29.1s / median 10.8s / p90 122.7s，
  长尾一眼可见。
- 文档里旧结论已改口：不再说「pro 慢 9 倍」，而是「中位约 3–4 倍 + 一次分钟级长尾」。
- 边界：p90 在 n<10 时接近最大值（nearest-rank），样本少时别过度解读。
### P12：记录模型 + 按模型聚合（2026-11-08 已落地 v1）
- run 循环把**实际使用的** `provider / model / gateway` 写进 `state.run_config`（不是配置里的默认值就算；
  是这一单真正传给 runtime 的配置），`/api/runs` 与 `/api/run` 都会返回。
- `GET /api/leaderboard` 增加 `models`：按 `provider / model` 聚合（旧 run 归「(未记录)」）。
- 实测：新 run 的 `state.run_config` 正确落盘；benchmark run（arc-sample-v1）在
  leaderboard 里归到 `probe-openai / deepseek-official/deepseek-flash = 1/1`。
- **按单覆盖模型**：`POST /api/start {"provider","model","gateway"?}` 会透传给子进程
  （`--provider/--model/--gateway`），先落 `state.run_config`，子进程再用实际配置写一遍。
- 全局报告新增「按模型」段（数据来自 leaderboard.models；只统计评估 run）。
- 实测：覆盖 provider/model 后 run 正常完成并记录 `probe-openai / deepseek-official/deepseek-flash`；
  benchmark run 后报告出现「按模型」表（1/1，11.3s，71,130 token）。
- 边界：模型必须被网关支持；不支持的模型会在 run 里失败（不会伪造成功）。
- **跨模型对比已跑通**：`POST /api/benchmark {"suite","model"}` 整套件换模型。
  provider 补丁（`scripts/probe/patch-r5-approval.yml`）里补了 `deepseek-official/deepseek-v4-pro`。
  实测同一题（arc-sample-v1 第 1 题）：
  | 模型 | 通过 | 轮数 | 耗时 | token |
  | --- | --- | --- | --- | --- |
  | deepseek-flash | 1/1 | 1 | 7.0s | 51,854 |
  | deepseek-v4-pro | 1/1 | 1 | 14.6s | 56,330 |
  两边都过；pro 慢约 2 倍、token 略多——**单题样本，不能当模型优劣结论**。
- **5 题对比（arc-mini-v1，每模型 5 单）**：flash 5/5，平均 7.5s，262,256 token；
  pro 5/5，平均 65.2s，607,118 token。但 pro 的均值被一个 **264.6 秒**的长尾拉高：
  其余 4 单 10.8–20.4s（中位数约 19s）。所以「pro 慢 9 倍」是失真的说法，准确说法是
  「同一套题 pro 的中位耗时约为 flash 的 3–4 倍，且有一次 4 分钟级长尾」。

### P11：稳定性重复跑 + 跨套件类别（2026-11-08 已落地 v1）
- `POST /api/benchmark {"suite":"x","repeat":2}`：同一套件串行入队两遍，标签带 `repeat:1/2`，
  队列上限按 `tasks × repeat ≤ 8` 检查；用来做稳定性回归（同题连跑，比较快照）。
- `GET /api/leaderboard` 增加 `categories`：跨套件按 `category:<类>` 聚合。实测真实 runs：
  代码 5/5、推理 8/8、数据 2/2（平均 1.5 轮）、文档 1/1、通用 3/3，token 分别 426k/757k/740k/88k/210k。
- 实测 repeat：`arc-sample-v1` ×2 → 2/2 complete，firstPass=2，标签 repeat:1/2 正确。

### P10：套件排行榜 + 失败证据（2026-11-08 已落地 v1）
- `GET /api/leaderboard`：所有 `bench:*` 标签一行（total/finished/complete/通过率/平均轮数/耗时/token）。
  实测真实 runs：arc-mini 5/5、arc-sample 1/1、basic-v1 6/6（1.17 轮）、debug-v2 4/4、tricky-v1 3/3。
- 报告新增「失败任务」段：从最后一轮**真实 evidence** 取未通过的验收（id、exit、输出尾巴 120 字），
  不再只有一句「失败」。全局报告实测 4631 字节，含失败段。
- 失败段只列**已结束**的失败/阻塞/取消单；未结束（崩溃尾巴）不进失败段，交给 diagnose。
  没有失败验收证据时用「最后一轮结论」兜底，不伪造明细。
- 边界：排行榜按标签聚合，同一套件重复跑会合并计数（趋势看快照）。

### P9：评估报告导出（2026-11-08 已落地 v1）
- `GET /api/report?label=` 生成 Markdown 评估报告：总览（完成率/平均轮数/耗时/token/首轮/修复）、
  按类别表、任务明细（run/任务/结论/轮数/耗时/token）、最近 5 条历史快照；数字与 scorecard 同口径。
- 云章「评估」弹窗「导出评估报告」：取报告文本 → 选保存路径（Rust `write_text` 落盘）。
- 实测（临时 8796，只读真实 runs）：`bench:debug-v2` 报告 200 / 1055 字节，首行与总览正确；
  `bench:tricky-v2`（跑在临时 runs 里）在真实 runs 中为 0 条——如实反映数据源不同。
- 边界：报告是 Markdown 文本；没有图表、没有跨套件汇总（单 label）。

### P8：隐藏验收 + 刁钻套件（2026-11-08 已落地 v1）
- 套件任务可带 `hidden`: `[{id,kind,cmd,expect_exit}]`：harness 在入队前把这些条目并进
  `state.acceptance`，**不写进 task.md**（模型看不到），照常执行并由 harness 判定。
  用于测「规格里没明说、但应当满足」的检查，而不是把测试当提示词喂给模型。
- `tricky-v1`：编码/行尾（UTF-8 无 BOM + CRLF）、恰好 64 字节、找 n² mod 1000 = 144。
- `tricky-v2`：两道简单题 + 隐藏精确字节检查（`hello` 必须恰好 5 字节、`a=1/b=2` 不得多行尾）。
- 实测：tricky-v1 **3/3 首轮通过，firstPass=3 recovered=0**；tricky-v2 **2/2 首轮通过**。
  即：这些「坑」没有骗到模型——它写文件是精确字节（DSH write 不带多余换行），会主动验证。
- 结论：多轮修复路径真实存在（此前 failfix 系列实测过 2 轮），但要触发它，需要更开放/更含糊的
  任务或对抗性约束，而不是靠简单的编码花招；`firstPass/recovered` 两个指标已经在 scorecard 里可用。

### P7：ARC 导入器（2026-11-08 已落地 v1）
- `POST /api/benchmarks/import-arc {"path","suite"?,"force"?}`：把 ARC 格式 JSON
  （`{"train":[{"input","output"}…],"test":[…]}`）转成 `benchmarks/<suite>.json`：
  训练示例写进题面（文本网格），每道 test 题一条任务，验收命令逐格比较展平后的输出。
  最多 8 道 test（队列上限）；重名默认拒绝，`force:true` 才覆盖。
- 云章「评估」弹窗新增「导入 ARC JSON」按钮（选文件 → 写入套件 → 立即出现在列表）。
- 官方数据**不内置**：由用户自行提供（下载/授权自行负责），导入器只做格式转换与评分，
  不编造人类基线（`human_note` 明确说明）。
- 实测：用合成的 `sample.json`（2 个训练示例 + 1 道测试，规则=颜色取反）导入为 `arc-sample-v1`，
  经 `POST /api/benchmark` 跑出 **1/1 complete，1 轮，51,444 token**——模型确实从示例里推出了取反规则
  （验收是逐格比较，不是「看起来像」）。
- 批量导入：`POST /api/benchmarks/import-arc-dir {"dir","prefix"?,"force"?}` 扫目录下所有
  `*.json`，每个文件一个套件；坏文件只记 `errors`，不影响其它文件；实测两个文件 →
  `arc-alpha-v1` / `arc-beta-v1`（各 1 题）。
- 云章 UI：评估弹窗的「导入 ARC JSON」按钮会打开系统文件选择器（已实测弹出）；完整点选流程没有在
  用户打游戏时强行抢焦点，所以 UI 到接口的这一段按代码审查 + API 实测记录，不冒充已手动点通。
- 边界：文本网格、单轮评分；不是 ARC-AGI-2 官方评测协议（无多模态、无 360 题集）。

### P6：多步排查套件 debug-v2（2026-11-08 已落地 v1）
- 套件任务可以声明 `setup`: `[{path, content}]`，harness 在启动 run 前把文件写进工作区
  （拒绝 `..` 与绝对路径）；这才让「修好一个已经失败的测试」成为可复现题目。
- `benchmarks/debug-v2.json`：4 道题 —— 修加法测试（并检查测试文件未被改）、修非法 JSON 配置
  （并检查 name/version 仍在）、修 slugify、读日志定位异常（异常类型/文件行号/根因）。
- 反作弊是**内容守卫**（测试文件必须仍含断言、config 必须仍是 demo/2），不是哈希锁。
- 实测：4/4 complete，100%，平均 1 轮，token 378,504；已快照为 `bench:debug-v2` 基线。
- 坦白：这套还是被一次过——它区分「会执行」和「会做简单排查」，但还不足以压出多轮修复；
  下一版需要更模糊的规格或互相冲突的约束，才可能触发第 2 轮。

### P5：ARC 风格迷你通道（2026-11-08 已落地 v1）
- `benchmarks/arc-mini-v1.json`：**5 道自作者的 3×3 网格题**（复制 / 1↔2 互换 / 顺时针旋转 /
  中心补 5 / 数 1 的个数），每道题正文里带输入网格 + 规则 + 验收命令。
- 评分方式：agent 写 `answer.json`（JSON 行数组），验收用 PowerShell 展平后逐格比较——
  证据是真实执行，不是「看起来像」。
- 人类基线：每题 `human_minutes`（作者自测 1–2 分钟），`human_note` 明确写了
  **不是 ARC-AGI 官方人类基线**。
- 实测：5/5 complete，通过率 100%，平均 1 轮，token 525,704（含缓存读）；已快照为
  `bench:arc-mini-v1` 基线。
- 边界（写清楚，不夸大）：不是官方 ARC-AGI-2 数据集（没有 1000 训练 / 360 评测题），
  没有多模态输入，题面是文本网格；它验证的是「网格题导入 → 本地评分 → 趋势」这条通道。

### P4：token 熔断（2026-11-08 已落地 v1）
- `POST /api/start` 增加 `max_tokens`（整单 input+output 上限，0=不限），落 `state.budget`。
- run 循环在**轮次边界**检查：超了写 `halted={"reason":"token budget exceeded","tokens","cap","round"}`，
  发 `budget/tokens_exceeded` 事件，停止后续轮次（不打断正在跑的那一轮，避免半轮账）。
- 云章详情显示「已解武装：token budget exceeded（token 5.5k / 上限 100，第 1 轮）」。
- 实测：cap=100 的必失败任务，第 1 轮用 5546 token 后 halted；outcome=failed，轮次只有 1。
- 缺：单轮实时熔断（目前最坏情况 = 一轮的消耗）。

### P3.5：趋势与基线（2026-11-08 已落地 v1）
- `POST /api/scorecard/snapshot {"label"?,"note"?}`：把当前评分**追加**到
  `runs/scorecard-history.jsonl`（不覆盖旧基线）。
- `GET /api/scorecard/history?label=&limit=`：读历史；云章「评估」弹窗里点「记录当前评分」，
  列表直接和上一条比耗时（↑/↓），token 也随条目显示。
- 单测：两次快照 + 全局快照的追加、按标签过滤、limit 取最后 N 条。

### P3：成本与治理（2026-11-08 已落地 v1）
- **token 口径**：扫 `rounds/*/executor.jsonl` 里 provider 返回的 `usage` 块（input/output/total），
  scorecard 增加 `tokensIn/Out/Total`，按类别也给 token；没有 usage 的旧 run 记 0（不估造）。
- **按类别**：`category:<类>` 标签聚合成 `categories[]`（通过率/平均轮数/平均耗时/首轮通过/token），
  云章评分行显示「按类别 通用 2/2 · 100% · 12k tk …」。
- **费用**：暂不换算成钱——网关单价随渠道变，故意不做假精确；scorecard 只给 token 原值。
- **风险台账**：`docs/RISK-REGISTER.md`，10 条风险各自绑定控制点、检查命令与残余风险。
- 缺：历史趋势（每次覆盖，无基线）；单轮 token 熔断；成本单价。

## 4. 风险与治理（对应报告第 7 节）

| 风险 | 具体表现 | 云章已有的控制 | 还缺什么 |
| --- | --- | --- | --- |
| 技术：不可解释 | 只知成败不知原因 | 每轮验收证据（命令/退出码/输出尾巴）、workspace.diff、handoff | 决策链可视化（事件流已有，可加时间线导出） |
| 技术：越权/失控 | 模型改到工作区外 | workspace 沙箱（只约束写）、进程树 kill、取消/停止 | 只读约束不覆盖读；跨机器读未隔离（报告成文） |
| 伦理：偏见/隐私 | 数据与输出 | 令牌不进任务文本（提示词写明不打印）、凭据管理器存储 | 输出审核策略（外部） |
| 安全：错用 | 任意命令执行 | approval=never 的设计选择（本地个人环境）、任务可审计 | 白名单/二次确认（企业版再做） |
| 监管 | 生成内容合规 | 应用不收集遥测、密钥不落盘 | 合规审查（外部） |
| 社会 | 不适用（工具，不代替人） | —— | —— |

## 5. 资源估算（与报告对齐的务实版）

| 规模 | 用途 | 算力/存储 | 说明 |
| --- | --- | --- | --- |
| 单机原型（当前） | 执行/评估/控制外壳 | 1 台开发机 + 本地模型网关 | 0 GPU 训练；模型调用按量 |
| 小团队（~10 人） | 接 3–5 个模型、跑评测套件 | 1–4 台 GPU 服务器或云按量；**数十到百 TB 数据只读引用** | 训练不在本项目 |
| 中型（~50 人） | 多模型 + 标准 benchmark + 数据管道 | 百卡级、百 TB 级（外部） | 需要独立的数据/训练平台 |

结论同报告：先用小规模把「执行→评估→治理」闭环跑实，再扩模型与套件；训练/算力不是本项目的前置条件。

## 6. 下一步（按优先级）

1. P1 落地：scorecard 接口 + 任务页概览（本轮）。
2. 定义 6–10 个评测任务（代码/数据/文档/通用各 2 个），加「首轮通过率」「修复轮数」。
3. 接入 token/费用（网关日志解析），加「成本/通过」。
4. 把风险台账拆成 `docs/RISK-REGISTER.md`，每条绑定一个可验收控制点。





































































































