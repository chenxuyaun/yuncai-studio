# 剩余工作清单（2026-11-14 更新；2026-11-17 / 2026-12-02 / 2026-12-07 收口索引）

> **2026-12-07 工程收口与发版批（提交 `e6ee970d` → `9a7f18b6`）**：
> - **工作区收口**：清理误建零散文件 `rm`/`]`，将外部参考仓（`fixslop/`、`rea-toon/`、`rea-video/`、`apps/dread-archive/`、`_video_review/`、`deliverables/`）写入 `.gitignore`，将 194 个未提交改动按 4 个语义化提交干净入库。
> - **根治 Muse 视频服务线程栈溢出**：`http_bridge.rs` 请求工作线程与 `lib.rs` 后台任务线程统一显式配置 `8 MiB` 栈大小，并抽离 `#[inline(never)]` 的 `dispatch_submit_muse_video` / `dispatch_poll_muse_video` 分发辅助函数，新增 `http_worker_stack_size_is_at_least_8_mib` 单测。
> - **视频体检二期离线导出（B7）**：新增 `video_checkup::export_redraw_job`（Tauri/HTTP 命令 `video_checkup_export_redraw`）与前端「导出重画任务包（0 费用）」按钮，纯离线写出 `job.json` + 提示词草稿，绝不自动调用付费模型；新增往返单测通过。
> - **全量测试基线全绿**：Rust `yuncai-studio` lib **313 passed / 0 failed**（8 ignored）、`harness-rs` **179 passed / 0 failed**、`yz-kernel` **68 passed / 0 failed**；前端 Vitest **44 文件 / 315 passed / 0 failed**；`tsc -b && vite build` 0 错误。
> - **Release 打包 OOM 解决并产出最新 Windows 双格式安装包**：`Cargo.toml` `[profile.release]` 调整为 `opt-level = "s"` / `lto = false` / `codegen-units = 16` / `strip = true` 并配合 `CARGO_BUILD_JOBS=2`，全程零 OOM 成功产出：
>   - `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe`（55.72 MiB，`SHA256: C0B1A5B529590D6872D4F543D9FD20B961B7BF8BF5121B656010587536D742EC`）
>   - `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi`（61.16 MiB，`SHA256: DC985A90F5680AE10C4C87D0408D62113939255588B80E95FEA743DE5A8F68EE`）
> - **生产构建浏览器无报错验证**：在本地生产预览服务（`http://localhost:14210/`）验证主壳、`/workspace`、`/agent-os`、`/settings` 全部 **0 未捕获 JS 异常**。
> - **剩余非代码阻塞项**：仅余 A 段等模型配额评测（A1/A3/A4/A5）与 B3/B4/B5 上游 OS/SDK 沙箱能力项。

> **2026-12-02 补记（全面审查 P1/P2/P3 收口批）**：
> - `provider_mode.rs`：`provider-mode.json` 损坏或不可读时安全锁定为 `mock`（仅首次缺失 `NotFound` 保持默认 `auto`）；
> - `read_document` 与 `submit_job_of`：无 `request_open_grant` 句柄时拒绝读取受控数据目录外文档，`submit_job_of` 的 `source_image` / `source_images` / `mask_image` 统一经 `check_read_source_path` 校验；
> - `lib.rs`：worker 历史库连接失败不再 `.ok()` 静默吞掉而是写入 `history_note` 上浮；`list_history_of` / `search_history_of` 分页 `limit` 限制在 `1..=200`；`ratio_dimensions` `long_edge` 夹紧在 `256..=4096` 并防溢出；
> - `index.css`：全局 `@media (prefers-reduced-motion: reduce)` 与 `[data-reduce-motion="true"]` 统一覆盖 `.animate-spin` / `.animate-pulse` / `.animate-bounce`；
> - **已由用户完成**：仓库根目录 `pc-token.txt` 已移出工作区（`Test-Path` 为 `False`）；`dialogue_agent.rs`（26k 行）/ `lib.rs`（5.4k 行）/ `SaiosDialoguePage.tsx`（3.2k 行）模块化拆分建议在释放系统虚拟内存后另批推进。
> - **2026-12-02 Bot DSH 权限**：每 Bot DSH 文件工具 allowlist、调用前 guard、Tauri/HTTP API 与 Agent OS 编辑器已实现；隔离 runtime/API、Rust 与前端构建通过。真实窗口、真实 provider/媒体及安装版验证状态见 [动态 Bot 路由 P3 记录](DYNAMIC-AGENT-ROUTING-RESEARCH-2026-11-30.md#p3bot-的-dsh-文件工具权限2026-12-02)；OS 级沙箱仍是后续工作。
> - **2026-12-02 路径回归**：`file_grants::canonical_prefix` 不再把缺失路径缩成最近存在的父目录；2 项新增路径测试与文档读路径测试通过，Chat-first API 10/10、视频缺口 API 5/5 通过。真实 Muse 视频 smoke 曾触发服务线程栈溢出，release 打包因内存不足未产出新安装包，详见上方 P3 验收记录。

> **2026-11-17 补记（独立于本页 A–H 段的另一把尺子）**：当天另做了一轮
> 「代码审查 + 设计参考」整改，覆盖打开路径命令注入、文件读授权、费用演练闸、
> SQLite 降级、任务队列背压、资产原子写、视频取消/进度/流式下载、底部导航、
> 主题 token、动效降级、`?module=` 白名单、文档基线等 20 项。完整状态表、改动清单与
> **剩余风险**见 [REVIEW-2026-11-17](REVIEW-2026-11-17.md)。
> 那轮整改**未运行任何测试/构建**（按要求），本页 A–H 段的数字仍是 11-13 的旧基线，
> 两者不互相覆盖；`cargo build` / `npm run build` 的结果才是当前代码的真实验证状态。
>
> 状态以 `git log -1` + 本文为准。工程回归基线来自 **2026-11-13 t8 verifier 全量验收**
> （[ACCEPTANCE-2026-11-13](ACCEPTANCE-2026-11-13.md) / [REGRESSION](REGRESSION.md)）：
> `cargo test -p harness-rs --lib` **168 passed / 0 failed**；
> `cargo test -p yuncai-studio --lib` **59 passed / 5 ignored**（`--ignored` 5 passed）；
> 前端 `npm run verify` **画布 82 条 PASS + 页面回归 81 项全过**（取代 11-11 旧稿的过期项数）；
> `npx tsc -b` 与 `npm run build` 均 exit 0，结论「能交付」。安装包已含流水线/修复轮/耗时。
> 详见 [INDEX](INDEX.md) 看文档地图。
>
> **2026-11-13 工作流收口批（H 段）另有一组更新基线**：`cargo test -p yz-kernel --lib`
> **62 passed / 0 failed**、`cargo test -p yuncai-studio --lib` **72 passed / 0 failed / 5 ignored**
> （备用 target + 深 TMP）；node 侧回归套件（含五路径 + t16/t18 跟踪器回归）**75 项 71 PASS /
> 0 FAIL / 4 环境 SKIP**；lint 0 errors、`tsc --noEmit` exit 0。**浏览器全量 E2E 与 ffmpeg
> 造片链本沙箱不可跑（piped-stdio spawn EPERM），需普通终端 `npm run verify` 补全**——
> node 侧 PASS ≠ 浏览器 E2E，见 `docs/verify/ACCEPTANCE-2026-11-13.md`（工作流收口批记录，随该批次另行入库）。
>
> **更新日期 ≠ 能力验证状态**：2026-11-13 只表示本页把数字与计数口径对齐到 t8 验收，
> 不表示 ARC 套件 / 记忆 A/B 等能力验证有新成绩；那部分仍压在 A 段等配额，见 F 段。
>
> **模型配额**：免费通道 `workbuddy/hy4free` 可用，但速度不稳（实测单轮 1–11 分钟）；
> 官方通道仍要配额（`scripts/check-quota.ps1`）。

> **2026-11-16 当前基线（拟人助理 M1 + M2 进行中）**：`cargo test --workspace` 全绿（studio lib **93 passed / 0 failed / 5 ignored**、kernel **67**、harness 177）；
> node 侧断言 **296 项全过**；`npm run build && npm run verify` **412 项全过**；lint 0 errors / tsc 0。
> 真机：麦克风采集/收起即停录音已实测（托盘图标由用户人眼确认：录音亮、收起灭）；本机真实语音（SAPI 合成/识别）已验（ACCEPTANCE §2.11）；
> **真实出图/合成/导出/标题卡均已跑通**；挑选态恢复与「挑选阶段取消」已复点；选图 20MB 预检真机通过（§2.10）。
> **M2-4 多参考图**：kernel 多源（A）+ 助手层多选（B）已落地并装包；界面/计划真机通过（§2.12），执行链零费用验证通过（§2.16：假上游记录到 2 张按序发出），
> 执行层只拿到「真实上游接受 2 图数组、1/4 完成」的部分证据（§2.12.1，且那次是未授权的意外调用）——
> **剩余 3 张与完整 4/4 证据等额度授权**。
> **真实云厂商语音已打通**（2026-11-16，用户自配硅基流动：转写 SenseVoiceSmall、朗读 CosyVoice2）：见 ACCEPTANCE §2.13 / §2.15；本机 SAPI 层见 §2.11。
> 安装版 **2026-11-16 11:59:02**。详见 [ACCEPTANCE-assistant-m1](verify/ACCEPTANCE-assistant-m1.md)。

## A. 只等配额（不用写代码，优先做；5 条：A1–A5，其中 A2 已完成）

| # | 事项 | 命令 / 位置 | 验收门 | 预算（token，估） |
| --- | --- | --- | --- | --- |
| A1 | 重跑 3 个 ARC 套件（修复 2D 验收后） | `pwsh -File scripts/run-suite.ps1 -Suite arc-eval-v2 -Repeat 1` 等三个 | 每套 3/3 完成；`answer.json` 与官方源**形状+数值精确一致**（用 `scripts/verify-arc-shape.ps1` 的思路复核） | ~3M |

> **A1 重跑记录（2026-11-12 21:0x，走 magpie 通道）**：形状门 ✅ 通过（`scripts/verify-arc-shape.ps1`：
> 精确 5×10 形状 exit 0、拍平成一维 exit 1）；a/b 两套 100%，c 套没跑满 —— 一条 run 的
> `events.jsonl` 写着 `session/prompt 超过 900s 没有等到 turn/end（收到 103 个通知）` 判 `blocked`，
> 是**模型太慢撞上单轮 900 秒预算**，不是答错也不是代码问题。账本只增不删，所以是累计口径：
>
> | 套件 | 已结束/完成 | 通过率 | 首轮通过 | 中位 | p90 | token |
> | --- | --- | --- | --- | --- | --- | --- |
> | arc-eval-v2 | 4/4 | 100% | 4 | 160.5s | 596.4s | 995,742 |
> | arc-eval-v2-b | 5/5 | 100% | 5 | 112.0s | 357.6s | 1,196,798 |
> | arc-eval-v2-c | 4/8 | 50% | 2 | 307.0s | 1118.9s | 4,199,872 |
>
> 要继续把 c 跑满：换更快的通道（`workbuddy/glm-5.3-flash` 之类），或把 prompt 预算调大再跑。
| A2 | 「数据存疑」消解 | ✅ **2026-11-13 完成（改口径，不重跑）**：`/api/acceptance-audit` 新增 `since`/`engine`，`scripts/calibration.ps1` 默认按 `since=2026-11-12T00:00:00` 判定「数据存疑」；历史可疑单单独列在快照文末，`-AllHistory` 可回旧口径。取舍见下面「A2 结论 II」 | `docs/CALIBRATION.md` 里 basic-v1 / arc-eval-v2-c 两行不再带「数据存疑」，历史单有明确去向 | 0（改口径，不耗配额） |

> **A2 结论（2026-11-12 22:2x，两套都重跑过了）：重跑清不掉「数据存疑」，这条验收门本身要改。**
> 验收审计（`/api/acceptance-audit`）扫的是该标签的**全部历史 run**，而账本只增不删，
> 所以老 run 的问题会一直挂在快照上：
>
> | 套件 | 审计指向的 run | 问题 |
> | --- | --- | --- |
> | basic-v1 | `run-1794116602015003`（历史） | `summary-rows: cmd 元字符 '|'（cmd /C 会先拆）` |
> | arc-eval-v2-c | `run-1794208728944006`（历史） | `grid: 期望网格不是二维数组（形状错的答案会蒙混过关）` |
>
> 这两个漏洞**本身已经修好**：`scripts/verify-arc-shape.ps1` 实测精确 5×10 形状 exit 0、拍平成一维 exit 1；
> basic-v1 本轮新跑 6 单 **100% 通过**（中位 13.9s），arc-eval-v2-c 本轮也跑了（4/8，含一条 900s 超时的 blocked）。
>
> 要让快照干净，得改**口径**而不是重跑：① 审计只扫「修复之后」的 run（按时间或引擎版本切）；
> ② 干净重跑单独给一个 label（如 `bench-clean:*`）与历史分开统计。
> 另：basic-v1 是 6 题 × repeat 2 = 12 单，超过队列上限 8，`repeat=2` 会被直接拒
> （`suite has 6 tasks × repeat 2; harness queue cap is 8 — split it`），要用 `repeat=1` 跑两遍。

> **A2 结论 II（2026-11-13）：口径改完了，两条路各走一步都验过。**
> 「数据存疑」不再是死结 —— 它现在回答的是**当前引擎**的问题，历史单有明确去处：
>
> | 项 | 旧口径（`-AllHistory`） | 新口径（默认） |
> | --- | --- | --- |
> | `/api/acceptance-audit` | 扫该 label 的全部历史 run | 只扫 `created_at >= since` 的 run（默认 `2026-11-12T00:00:00`） |
> | 全账本结果 | 扫 238 单，可疑 complete 2 单 + 可疑 non-complete 3 单 | 扫 28 单，**可疑 0 单** |
> | CALIBRATION.md 的 basic-v1 | `太简单·数据存疑` | `太简单`，`历史存疑 1 单（见文末）` |
> | CALIBRATION.md 的 arc-eval-v2-c | `偏难·数据存疑` | `偏难`，`历史存疑 3 单（见文末）` |
>
> 落地的东西：
>
> - 后端：`GET /api/acceptance-audit` 新增 `since`（本地时间前缀，`2026-11-12` 也认）与 `engine`
>   （`state.code.harness_rs` 指纹，响应里的 `currentEngine` 可原样回传）；被口径排除的 run
>   按原因计数（`skipped.beforeSince/noCreatedAt/label/engine`）—— **换口径不能悄悄缩小样本**，
>   没有 `created_at` 的 run 在时间口径下被排除而不是混进来。`Engine::acceptance_audit_scoped` 同步暴露。
> - 脚本：`scripts/acceptance-audit.ps1` 默认打当前口径（`-AllHistory` 回旧口径）；
>   `scripts/calibration.ps1` 按当前口径判「数据存疑」，把被排除的历史可疑单列进快照的
>   「历史存疑」表（含记录时间 / run / 结论 / 问题），`-Since` 可换切点。
> - 快照：`docs/CALIBRATION.md` 增加「历史存疑」列与文末明细；「读法」写清
>   「数据存疑 = 当前口径」「统计仍是全账本累计」。
>
> **取舍（为什么是 ① 按时间切，而不是 ② 另起 `bench-clean:*` label）**：
>
> - ① 离线可复核、不耗配额，且完全不动「账本只增不删」这条设计；历史单不是被删掉，
>   而是被**标注成历史** —— 想复查随时 `-AllHistory` 或 `-Since <更早>`。
> - ② 能让**统计分母**也干净（通过率/首轮/耗时/token 现在是全账本累计，历史 run 仍在分母里），
>   但要真跑一遍所有套件（~1M token 起），而且会多出一套 label 的统计口径要维护；
>   所以在配额恢复前不做。真要做的时候照这个形状：跑套件时加 `bench-clean:<suite>` label，
>   `calibration.ps1` 再加一个 `-LabelPrefix` 即可（本轮没落，避免半成品口径）。
> - 两个都没覆盖的东西照旧：QUOTA/超时造成的 `blocked` 仍在分母里（见 D 段），
>   审计只审「验收定义会不会放过错答案」，不审「这次 run 该不该算」。 
> - 顺带修了 `rerun-after-quota.ps1` 调这两个脚本时没传 `-BaseUrl` 的问题（换端口会读到旧服务）。

| A3 | 大样本记忆 A/B | hard-v8 ×3（无记忆）+ ×3（有记忆），用 `scripts/memory.ps1` / `build-memory.ps1` | 报告 firstPass 差异；n≥3×2 才谈方向性结论 | ~30M |
| A4 | 完整 ARC-AGI-2 评价集（当前只是 9 道小样本） | `scripts/import-arc-official.ps1 -Count 120`（需放开队列上限 8 或分批） | 严格协议：两尝试、精确形状匹配；对外才可以说「ARC-AGI-2 得分」 | 大（>50M） |
| A5 | 阶段顺序门 / 多 agent 流水线真实 run 验证 | `docs/TOOLS-MULTIAGENT.md` C2/C3 | 长任务按阶段推进、冲突合并被拒、审查者只读复现 | ~5M |

## B. 还能离线继续做（不依赖配额；6 条：B1–B6）

| # | 事项 | 说明 | 验收门 |
| --- | --- | --- | --- |
| B1 | C3 自动编排 | ✅ **2026-11-10 完成**：`POST /api/pipeline/run` + `GET /api/pipeline/status`，按依赖真推进（两节点链实测 plan→impl 自动解锁并双双 passed）；详见 `docs/TOOLS-MULTIAGENT.md`（含失败自动修复轮：默认 1 次，`repair:false` 可关） | 改不同文件合并 ✅；改同一文件被拒 ✅；DAG 编排/失败阻塞 ✅；端到端自动跑 ✅ |
| B2 | 阶段**顺序门** | ✅ **2026-11-10 完成**：`accept::run_staged` 按 stage 顺序验收，前一阶段失败后后续标 `skipped`；`stages/closed` 事件 + 任务页阶段胶囊 | 第一段未过不进入第二段 ✅ |
| B3 | 工具白名单：事后判负并停机 | ⚠️ **部分完成（2026-11-10，口径 2026-11-13 订正）**：白名单外工具调用 → **事后检测和停止** —— 轮末扫 `tool/call` 命中即该轮 `verdict=fail` + 立即停机（`state.halted.reason=tool-not-allowed`，实测预算 3 轮只跑 1 轮）。越界调用**已经发生**，副作用不回滚；这不是调用前拒绝，也不构成沙箱保证。原因：调用前拒绝依赖上游沙箱 / 审批能力、harness 未接入，per-run patch 的 `disabled` 在本机 DSH 构建上未生效（工具仍可见、可调用），`dsh.rs::pre_call_policy()` 如实返回 `Unsupported`。后果：只能事后止损，挡不住已发生的外泄；不可信任务须用隔离工作区 + 受限运行环境，上游不可用时必须明确拒绝声称具备隔离保证。见 `TOOLS-MULTIAGENT.md` 第 0 节 | 越界后不再继续 ✅（事后停机）；**调用前拒绝 ❌**（未实现，依赖上游） |
| B4 | 网络隔离 / 容器沙箱 | **未做（依赖上游）**：网络隔离依赖上游沙箱能力，harness 当前未实现；DSH `workspace-write` 只约束文件写范围，不隔离读、进程或网络。原因：缺上游 OS 级沙箱 / 断网能力，harness 只在自己的 run 目录与任务工作区创建文件。后果：模型能否经命令访问外网取决于运行环境，本层不提供禁网保证、「禁网 run 的外连尝试 = 0」不能当现状；上游不可用时应明确拒绝声称具备隔离保证。不可信任务用隔离工作区（独立目录 / 容器 / 一次性 VM）+ 受限运行环境（OS 级沙箱、最小权限凭据、按需断网）。见 `TOOLS-MULTIAGENT.md` 第 0 节 | 「禁网 run 外连尝试 = 0」是**未做（依赖上游）**的目标，当前不能拿来验收 |
| B5 | 单轮内实时熔断 | 未做（R5：SDK 只在轮末给 usage） | 需上游支持流式 usage |
| B6 | 视频合成 | ✅ **2026-11-12 完成（本地）**：图片序列 + 推拉 + 转场（硬切/淡入淡出/滑动/上滑/推近）+ 片头片尾卡 + 每镜头字幕 + 铺满/完整 + 配乐（音量 0–150%、结尾淡出），ffmpeg 本地渲染 mp4，0 元不联网；成片可播放/另存/定位/删除；**AI 文生视频经本地媒体桥接入**（提示词 → 用户自己的 worker，异步轮询 + 自动落盘；桥这版只收提示词，无图生视频） | 桌面实测 2 张 / 3 秒与滑动 5.4 秒成片；Rust 12 项单测 + 1 项真跑 ffmpeg（ignored，含配乐音量支路） |

### B7. 视频技术体检（2026-11-30）

- ✅ 已交付：剧集工作台第 4 个 tab「体检」；解码错误/黑帧/冻帧/重复帧/响度检测；免费响度归一与剪坏段；报告 + 复检；**当前镜头 / 全部镜头 / 整集成片**三种范围；**聚合各镜头已有 JEV 内容质检报告**（不新增模型调用）；**对缺报告且有视频 take 的镜头可一键补跑 L1+L2+L3**（按钮明确提示可能产生模型费用）；**对话命令面板「给剧集做体检」直达**；无界面 API 验收 5/5（[ACCEPTANCE-video-checkup](verify/ACCEPTANCE-video-checkup.md)）。
- 待做（第二期）：付费局部重画任务导出（只导出裁剪片段 + `job.json`/提示词，不自动调用；需先有内容级帧级定位）、真实窗口点验。
- 许可：设计参考 fixslop（CC BY-NC-ND 4.0），未复制代码/文案；未引入其依赖。

## C. 设计上明确不做（不是欠账；3 条）

- 本地训练 / 微调 / 大模型推理 —— 无 GPU（R11）
- 通用工具市场、默认联网、默认多 agent
- 删除历史 run —— 账本只增不删；有问题用 `/api/acceptance-audit` 标注

## D. 口径上的残留（要一直记得；4 条观察，不是待办）

- 历史分母里仍混有 QUOTA / 旧验收 bug 的 run（只增账本，不物理剔除）；**验收审计**从 2026-11-13
  起按时间切（默认 `since=2026-11-12T00:00:00`），「数据存疑」只反映当前口径，历史可疑 run
  在 `docs/CALIBRATION.md` 的「历史存疑」段逐条列出；报告仍用「基础设施错误」段标注 QUOTA。
- 统计（通过率/首轮/耗时/token）**仍是全账本累计**口径，历史 run 还在分母里；要干净分母得另起
  `bench-clean:*` label 重跑（见 A2 结论 II 的取舍）。
- 三个 ARC 套件是**过滤后的小网格子集**，不是完整 360 题协议；P87「6/6 全对」对形状无效，已在 P88 订正。
- 记忆 A/B 是方向性证据（n=2/3/5），不是统计显著结论。

## E. 配额恢复后怎么开跑（1 套命令，非独立待办）

```powershell
cd D:\software\code\ideas\yuncai
pwsh -File scripts\check-quota.ps1        # exit 0 才继续
pwsh -File scripts\run-suite.ps1 -Suite arc-eval-v2   -Repeat 1
pwsh -File scripts\run-suite.ps1 -Suite arc-eval-v2-b -Repeat 1
pwsh -File scripts\run-suite.ps1 -Suite arc-eval-v2-c -Repeat 1
pwsh -File scripts\calibration.ps1        # 重新生成快照（默认按 since=2026-11-12 之后审计）
pwsh -File scripts\acceptance-audit.ps1   # 复查可疑验收定义（-AllHistory 回旧口径全历史）
```

或一条命令：`pwsh -File scripts/rerun-after-quota.ps1`（自动探测、按序重跑、重生成快照）。

## F. 完成度与计数口径（2026-11-13 对齐）

### F.1 两个百分比，别混着读

| 维度 | 估计 | 依据 / 边界 |
| --- | --- | --- |
| **工程进度**（代码 / 治理闭环 / 装机） | **约 80%** | 2026-11-13 t8 verifier 六条验收门全 exit 0，结论「**能交付**」（见 [ACCEPTANCE-2026-11-13](ACCEPTANCE-2026-11-13.md)）。工程判断，非测量值；**不因本页更新日期而提高**。 |
| **能力验证**（有效成绩收口） | **约 60%** | 仍是 11-12 之前的成绩口径：ARC 3 套件、记忆 A/B、完整 ARC-AGI-2 都还压在 A 段等配额。11-13 只更新了文档数字与口径，**没有新的有效成绩**。 |

**B1（C3 编排）已于 2026-11-10 完成**（B 段 ✅），t8 又用独立进程重跑确定性流水线
复核（`started` 无重复、0 run / 0 token），不再列为缺口。**F1–F10 治理轮已于 2026-11-13
17:24 提交 `e0dee553` 并闭环**（逐条证据见 `ACCEPTANCE-2026-11-13-fixes.md`；F4/F6/F8/F10
为「有界闭环」，剩余边界写在该文 ③「遗留观察」）。当前工程缺口只剩 ① 本页 B3/B4/B5 三个
依赖上游能力的条目，② F4 剩余边界（write_text 接入 / 前端调用点迁移）与更大规模拆分等后续项。
都不是「系统跑不起来」。

### F.2 三把尺子分开算（「约 10 项」指哪一把）

| 口径 | 数量 | 说明 |
| --- | --- | --- |
| 上一批交付功能点 | **t1–t8 共 7 个功能点** | 2026-11-13 分功能点并行开发那批（t8 是 verifier 本身） |
| 2026-11-13 静态审查治理项 | **10 条 finding**（F1–F10；P1 2 / P2 7 / P3 1） | 用户概括的「**约 10 项**」指这一把尺子，见 [FIX-CONTRACT-2026-11-13](FIX-CONTRACT-2026-11-13.md) 第 5 节 |
| 本页 A–D 段清单 | **18 条**（A 5 + B 6 + C 3 + D 4） | E 是 1 套开跑命令、G 是 2026-11-09 的历史收尾记录，都不算条目 |

三把尺子**互不混算**：7 个功能点是上批交付，10 条是本轮治理，18 条是本页清单现状。

### F.3 四类统计（各注计数范围，互不重叠）

**范围 ①：本页 A–D 段共 18 条**（按表格行 / 项目符号逐条数；A2 ✅ 完成；B3「部分完成」按
剩余部分归入上游阻塞；C 段第 2 个项目符号含 3 个子项仍按 1 条计）

| 类别 | 条数 | 具体条目 |
| --- | --- | --- |
| 可写代码项（未完成、可离线写） | **0** | B 段能离线写的 B1 / B2 / B6 均已完成；剩下的 B3 / B4 / B5 都卡在上游能力 |
| 等配额项 | **4** | A1（3 个 ARC 套件重跑）、A3（记忆 A/B）、A4（完整 ARC-AGI-2）、A5（流水线真实 run 验证） |
| 上游阻塞项 | **3** | B3 剩余「调用前拒绝」、B4（网络隔离 / 容器沙箱）、B5（单轮内实时熔断，需流式 usage） |
| 设计上不做项 | **3** | C 段 3 个项目符号（本地训练 / 通用工具市场等 / 删除历史 run） |
| 口径观察（不是待办，单列避免混算） | **4** | D 段 4 条 |
| 已完成（不欠账，单列） | **4** | A2、B1、B2、B6 |

合计 0 + 4 + 3 + 3 + 4 + 4 = **18 条**，与 F.2 第三行对得上。真正还欠的待办 =
等配额 4 + 上游阻塞 3 = **7 条**；C 段 3 条明确不做、D 段 4 条长期口径提醒，都不算待办。

**范围 ②：2026-11-13 静态审查 F1–F10 共 10 节**（按分节数，不是按改动文件数；裁定见契约）

> **状态（2026-11-13 17:24 起）：10 节全部闭环**，提交 `e0dee553` + `d87209e0`；逐条证据与
> 「有界闭环 / 待验」口径见 `ACCEPTANCE-2026-11-13-fixes.md`。下表保留当时的分类便于回溯。

| 类别 | 条数 | 具体条目 |
| --- | --- | --- |
| 可写代码 / 脚本项（**已完成**） | **8** | F1（serve 令牌 + CORS）、F3（非回环 HTTPS）、F4（Tauri 授权句柄，有界）、F5（日志分页）、F6（账本索引）、F7（请求时限）、F8（staging 打包）、F10（后端 / 前端有界拆分） |
| 等配额项 | **0** | 这一批全是本地代码 / 文档 / 脚本，不耗模型配额 |
| 上游阻塞项 | **1** | F2 的「调用前拒绝」依赖上游沙箱 / 审批能力；本轮能交付的是如实表述与返回 `Unsupported` 的钩子（口径不变） |
| 设计上不做项 | **0** | 无 |
| 纯文档口径项（非代码，单列） | **1** | F9（本节） |

合计 8 + 0 + 1 + 0 + 1 = **10 节，全部已闭环**；其中仍受上游限制的是 F2 的「调用前拒绝」
这一能力项（不是新的代码欠账）。F4 剩余边界（write_text 接入 / 前端调用点迁移）、F6 主计算
切索引与更大规模拆分，列为后续增强项，见 fixes 验收文档 ③。
外部阻塞（配额、上游实时 usage、图生视频能力、明确不做的本地训练）不计入代码缺陷，见 A / C / D 段。



---

## G. 无限画布（2026-11-09 收尾）

**已完成**：画布/节点/连线/分组/自动布局/撤销重做/属性面板/搜索/小地图/预览/
多画布+缩略图/导出 JSON 与 PNG/从历史加图/导入 harness 轨迹/导出 harness 任务/画布内出图入口 + 桥状态灯。
验证：无头 UI 测试 **51 项全过**；交付说明见 `docs/CANVAS-DELIVERY.md`。

**真实出图**：✅ 2026-11-10 端到端验证通过（画布生成 → 858KB WebP → 写入图片节点并自动连线）。前置条件：本机 Tailscale 连接正常，`muse` 节点 active。
worker 上线后 `pwsh -File scripts/check-bridge.ps1` 应 exit 0，再点一次「生成图片」即可收尾。

## H. 云章工作流收口批（2026-11-13，team yuncai-workflow-closure）

> 目标：把现有页面连成稳定工作流，而非新增页面。验收记录：
> `docs/verify/ACCEPTANCE-2026-11-13.md`（t11，未入库）。
> 本段计数独立于 A–D 段（那 18 条是上一批口径），也独立于 F1–F10 治理项。

### H.1 已交付（P1/P2 七项，均经独立审查）

| # | 事项 | 状态 | 交付 / 审查 |
| --- | --- | --- | --- |
| P1① | 创作台任务监控提升到应用级：切页不中断、超时/重启按 job ID 对账、区分「停止跟踪」与「已结束」、防重复下单 | ✅ 完成 | t1（Rust 持久账本 + query_jobs + 能力探测）/ t6（应用级跟踪）/ t16+t18（修复）；审查 t8/t17 pass |
| P1② | 拉片项目级持久化（源视频/镜头/SRT/复核/用户修改），切页不恢复成演示数据 | ✅ 完成 | t2（`<dataDir>/lapian/project.json`，单活动项目；多项目切换 UI 未做，验收允许等价） |
| P1③ | 「交给 Harness 出图」令牌留 Rust/yz-kernel 可信侧（Windows 凭据管理器），绝不进入 task/模型上下文/事件日志 | ✅ 完成 | t5（bridge_generate + 订单改写）/ t14（模板库 6 条正文 + 回归锁全覆盖）；审查 t7/t15 pass。传输守卫（非回环强制 HTTPS）已接线到全部请求点 |
| P2④ | Harness 交接完整参数与引用图 + provenance + 结果回收，共享素材引用 | ✅ 完成 | t9（StudioHandoff / asset-ref / copyHandoffInputs / inputs/provenance.json / 一键回收到资产库与画布） |
| P2⑤ | 视频草稿持久化 + 资产库/画布素材入口 | ✅ 完成 | t3（`<dataDir>/video/draft.json`，clips 只存路径引用）/ t10（资产选择器 + 画布「加入视频」） |
| P2⑥ | 运行中取消（provider 支持时）/ 继续跟踪 / 诚实费用与数量提示 | ✅ 完成 | t1（job_capabilities，cancelRunning 当前恒 false）/ t6（继续跟踪 + 费用提示上限 4 不报假价 + 取消如实显隐） |
| P2⑦ | 协作设置消除「能点但不生效」 | ✅ 完成 | t4（选项 a：未连接协作服务时只读禁用，不再假装可交互；真实委派走协作模式模板的 harness 流水线） |

### H.2 验收状态（如实区分）

- **浏览器全量 E2E：✅ 2026-11-13 21:1x 已补跑，`npm run verify` 189 项 189 PASS / 0 FAIL，
  exit 0（画布交互通过 + 页面回归通过）**。覆盖：画布交互、页面回归（任务/协作/日志真实渲染）、
  P3 拉片 17 条（编辑/排序/滚轮锚定，含长数据前提断言）。前提：`harness-rs` 8795 在跑——
  verifier 会自起，但**旧 `harness-rs.exe` 不认 `--allow-unauthenticated-loopback`**，
  需 `cargo build -p harness-rs --release` 重建（本次已重建 `target\release\harness-rs.exe` 21:15）。
- **node 侧（沙箱内可跑）**：五路径服务/store 层断言 + t16/t18 跟踪器回归 + P3 字段/排序/锚定，
  100 项 **96 PASS / 0 FAIL / 4 SKIP**（ffmpeg 环境限制）；cargo kernel 62 过；
  `cargo test -p yuncai-studio --lib` 72 过 / 5 ignored；lint 0 errors；`tsc --noEmit` exit 0。
- **ffmpeg 造片/取帧链：✅ 2026-11-13 21:24 已跑通**（`YC_LAPIAN_TEST_VIDEO` 指真实录屏，
  `cargo test -p yuncai-studio --lib -- --ignored` → **5 passed / 0 failed**：两段拼接、自定义转场
  时长+片头卡、生成片分析、真实录屏分析、ark 编辑实测）。此前 4 项 SKIP 全部关闭。
- **装机链路（2026-11-13 21:29）**：NSIS 安装包按用户级静默安装成功并实测启动
  （`%LOCALAPPDATA%\云章工作室\yuncai-studio.exe` 18,477,056 B，内置 harness-rs 为 21:15 新版，
  开始菜单快捷方式已建，拉片页实测「点字段可编辑 / 滚轮缩放」在位）；MSI 载荷校验通过
  （`scripts/verify-msi-payload.ps1` exit 0，exe 18,477,056 B / 0.1.0），但 **MSI 默认 per-machine，
  静默安装返回 1925（需要管理员/UAC）**——要装 MSI 请双击并允许提权。

### H.3 P3 暂缓项（明确不做 ≠ 欠账；恢复条件写清）

| 项 | 暂缓原因 | 恢复条件 |
| --- | --- | --- |
| 画布布局美化 / 分包 | 用户优先级：先稳定工作流，视觉与工程拆分不阻塞功能 | P1/P2 全量验收（含浏览器 E2E）通过后，按用户指示恢复 |
| 单文件 HTML 导出 | 同上；PRD §11.1 形态未定，避免半成品（拉片表头排序 / 滚轮缩放 / 可编辑字段已于 H.5 完成） | 同上；需先确认 PRD §11.1 形态 |
| 多智能体并发提升 | 当前串行队列已满足真实流水线；并发涉及配额与冲突合并复杂度 | 有真实并发需求与配额保障后评估（见 TOOLS-MULTIAGENT） |

### H.4 下一步入口

1. ~~普通终端跑 `npm run verify` 补全浏览器 E2E~~ ✅ 已完成（189/189 PASS，见 H.2）。
2. ~~本批改动尚未提交~~ ✅ 已提交 3 批、工作树 clean：
   `feat(kernel,studio)` 后端账本/可信出图/守卫、`feat(studio)` P1/P2 工作流收口、
   `feat(lapian)` P3 拉片 + 回归与文档。
3. ~~装机链路~~ ✅ NSIS 用户级安装已实测启动；MSI 需 UAC（载荷已校验）。
4. 等配额项（A1/A3/A4/A5）不变；B3/B4/B5 仍卡上游能力。
5. 可选清理（非阻塞）：volc 多余 mut（provider.rs）、lapian_analyze.rs unused PathBuf 两条既有 trivial 警告。

### H.5 P3 拉片体验增强批（2026-11-13，team yuncai-lapian-p3）> 目标：在 H 批 t2（拉片项目级持久化）之上补拉片三项体验；验收记录见
> `docs/verify/ACCEPTANCE-lapian-p3.md`，边界说明见 [LAPIAN](LAPIAN.md) 第六/七节。

| # | 事项 | 状态 | 交付 / 审查 |
| --- | --- | --- | --- |
| P3① | 拉片可编辑字段：镜头/分析六维/extra 就地编辑，来源 auto→reviewed（灰字→黑字），复用 t2 防抖持久化 | ✅ 完成 | t1（字段来源模型 + 4 个 action + 镜头卡编辑 + 缝）；审查 t5/t7/t9 闭环 |
| P3② | 拉片表头排序：asc/desc/无三态 + 指示器，场分组内排序，空值恒末尾、稳定、导出仍按原镜序 | ✅ 完成 | t3（derive 纯函数 + 表头按钮） |
| P3③ | 时间线滚轮缩放：非 passive wheel、clamp 4..240、与 +/- 同口径、向光标锚定（修复横向滚动后漂移） | ✅ 完成 | t2（滚轮）/ t6（锚定公式 + `lapian-timeline.anchor.ts`）/ t8（断言自造长数据前提） |

- **回归**：node 侧 100 项 96 PASS / 0 FAIL / 4 环境 SKIP；浏览器段 §8.8 共 17 条
  （16 + 1 条独立前提断言），已随 `npm run verify` 在无沙箱限制下实跑（见 H.2 更新）。
- **仍未做**：单文件 HTML 导出（形态待 PRD §11.1 确认）；已明确不做源码产物直读。

## H.6 拟人助理 M1（2026-11-13，云章内创作助理第一版）

> 范围：[ASSISTANT-M1](ASSISTANT-M1.md)；验收：[ACCEPTANCE-assistant-m1](verify/ACCEPTANCE-assistant-m1.md)。
> 计数独立于 A–D 段与 F1–F10。

**已交付（工程侧完成）**：语音链路（STT/TTS 走 Rust 可信侧）、5 技能 + 导出的 dry-run 计划、
会话状态机（确认/暂停/取消/失败/可恢复）与审计 JSONL（sessionId/taskId、并发写串行）、
技能执行器（出图/改图/合成含标题卡/导出/画布 / Harness 只读）、产物真实存在核验、
应用级运行时与悬浮面板、规则版 + 模型版意图入口（失败回落规则）、
**候选选择门**（没挑候选拒绝合成）、**任务快照恢复**（执行中断降级 recoverable，不自动重跑）、
**失败步骤重试**（只跑失败步；出图类拒绝自动重跑）、**导出同名冲突单步确认**、
**计划参数可改**（张数/秒数/标题/路径/换参考图，版本 +1）、**可解释偏好与形象配置**、
**重启对账**（快照记已提交 jobId；重启按 ID 查真实状态：完成→等确认从下一步继续不重复下单 /
运行中→引导继续跟踪 / 失败→带原因 / 查不到→保守对账）、
**理解中与澄清态**（文字与语音入口真实进会话：transcript + 审计记用户原话；
理解不了直说并停在 clarification，不猜默认值往下跑）、**执行中拒绝新计划覆盖**、
面板浏览器 E2E（假依赖，不耗额度）、MSI/NSIS 打包与安装。

**验证**：`cargo test -p yuncai-studio --lib` 86/0/5、`--ignored` 5/0、
页面回归 316/316（`npm run verify` 画布 + 回归全过）、lint 0、tsc 0；
安装包 2026-11-13 23:23 重新打包并静默安装（`yuncai-studio.exe` 18,631,680 B）。

**未完成（如实）**：① 真机麦克风**采集已实测可用**（2026-11-14 10:58：权限框→允许→录音→「结束」），
但转写因未配置语音服务而失败（界面如实降级并提供重试/改用文字）——~~真实转写与朗读需配置语音服务后复验~~ **2026-11-16 已打通**（§2.13 转写 / §2.15 朗读）；
② 真实出图已跑通（13:47 生成 4 张）；**真实合成/导出也已跑通**（19:18–19:34 主线：合成 15.000 s → 导出桌面；
20:05 含标题卡再跑一次）；~~仍未验证的只有真实语音转写/朗读（未配语音服务）~~ **已于 2026-11-16 打通**（§2.13/§2.15）；
③ Harness run 有意不代跑；④ 计划编辑仅字段级；**参数级流程模板已支持**（M2-6：存/应用/删，见 ASSISTANT-M1 §8），流程形状（换步骤序列）仍不做；
⑤ Windows UI Automation 明确不在 M1（B3/B4 仍未完成）。
（原⑤「恢复后不重建对账」已于 2026-11-14 完成：快照记 jobId、重启按 ID 对账。）















































