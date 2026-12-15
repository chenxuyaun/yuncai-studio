# 文档地图（现行 vs 历史）

> 先看这一页：哪些是**现在的规矩**，哪些是**当时的过程记录**。
> 最后更新：2026-11-17（新增 [REVIEW-2026-11-17](REVIEW-2026-11-17.md)：代码/设计复核与整改记录；此前 2026-11-14 的助理 M1 文档入口：ASSISTANT-M1 / REVIEW-assistant-stage0 / ACCEPTANCE-assistant-m1 / HANDOFF-assistant-m1；
> 最近一次实测（2026-11-17）：`node scripts/regression.mjs --node-only` **314 项**、`npm run verify` **432 项**、`cargo test -p yuncai-studio --lib` **96 通过 / 5 忽略**。
> **注意**：2026-11-17 的安全/稳定性整改（见 [REVIEW-2026-11-17](REVIEW-2026-11-17.md)）之后尚未重跑任何套件，数字以实际输出为准。
> node 侧验收见 `docs/verify/ACCEPTANCE-2026-11-13.md`（工作流收口批记录，随该批次另行入库）。
> 浏览器全量项数仍按 [ACCEPTANCE-2026-11-13](ACCEPTANCE-2026-11-13.md) / [REGRESSION](REGRESSION.md)
> 的 t8 verifier 普通终端基线，沙箱内未复跑浏览器 E2E）。状态以 `git log -1` 为准，本文只在「结构性变化」时更新。

## 1. 现行（按这个做）

| 文档 | 管什么 |
| --- | --- |
| | [README](../README.md) | 项目全貌、怎么跑、怎么打包 |
| [ARCHITECTURE-INVENTORY-2026](ARCHITECTURE-INVENTORY-2026.md) | 小说、图像、视频、漫画、音乐、角色与平台能力盘点；统一作品/任务模型、功能分层、优先级和智能内核路线 |
| [USER-GUIDE](USER-GUIDE.md) | 用户怎么用（生成/修改/历史/提示词/任务） |
| [HARNESS-INTEGRATION](HARNESS-INTEGRATION.md) | harness 端口、模型中心、图片服务链、信息架构 |
| [TOOLS-MULTIAGENT](TOOLS-MULTIAGENT.md) | 多角色、流水线（C3）、失败修复轮、工具白名单 |
| [VIDEO-CHECKUP-RESEARCH-2026-11-30](VIDEO-CHECKUP-RESEARCH-2026-11-30.md) | 视频技术体检（黑帧/冻帧/重复帧/解码/响度）与免费修复的调研、许可与接入边界 |
| [COLLAB-JEV-INTEGRATION](COLLAB-JEV-INTEGRATION.md) | 协作页（Codeg 视觉移植）× Jev 决策层：来源许可、接线位置、不骗人三规则 |
| [PROVIDER-INTEGRATION](PROVIDER-INTEGRATION.md) | 出图 provider 协议（文生图 / 图生图 / 水印） |
| [REGRESSION](REGRESSION.md) | 前端验证怎么跑（`npm run verify`）、覆盖什么 |
| [PROJECT-REPAIR-2026-11-23](PROJECT-REPAIR-2026-11-23.md) | 2026-11-23 全项目修复：PPT 保存/迁移、媒体授权、单执行者、作品归属、知识检索、首页/工坊、发布基线；含实际命令、证据等级与待窗口验收清单 |
| [INSTALLER](INSTALLER.md) | 打包、安装、磁盘满导致 makensis 失败的排查 |
| [REMAINING](REMAINING.md) | 还剩什么（含「只等配额」与「明确不做」） |
| [EVAL-METHOD](EVAL-METHOD.md) | 评估口径（完成率/轮数/首轮/token 怎么算） |
| [UI-DESIGN-NOTES](UI-DESIGN-NOTES.md) | 界面约定（命名、分层、400 行规范） |
| [CANVAS-DELIVERY](CANVAS-DELIVERY.md) | 无限画布交付说明（能力清单） |
| [LAPIAN](LAPIAN.md) | 拉片（「视频」分区里的子页）：四个视图、口径、演示数据来历、导入导出与已知边界 |
| [RISK-REGISTER](RISK-REGISTER.md) | 风险登记（含助理 R15–R17） |
| [ASSISTANT-M1](ASSISTANT-M1.md) | 拟人助理 M1：范围、5 技能、确认分级、已落地/待做 |
| [REVIEW-assistant-stage0](REVIEW-assistant-stage0.md) | 助理重构阶段 0 核查：调用链、P0/P1 清单、最小迁移与实施进度 |
| [ACCEPTANCE-assistant-m1](verify/ACCEPTANCE-assistant-m1.md) | 助理 M1 验收：命令与结果、实现/本地模拟/真实上游分列、未覆盖项 |
| [HANDOFF-assistant-m1](HANDOFF-assistant-m1.md) | 助理 M1 交付说明：架构/文件/验证/真机证据/未覆盖/下一步 |
| [CHECKLIST-assistant-m1](verify/CHECKLIST-assistant-m1.md) | 助理 M1 真机验收清单（2 分钟勾选版，含预期与失败口径） |
| [ACCEPTANCE-2026-11-12](ACCEPTANCE-2026-11-12.md) | 最近一次装包验收记录（安装/页面/引擎资源/已知小问题） |
| `docs/verify/ACCEPTANCE-2026-11-13.md`（未入库） | 工作流收口批五路径验收（node 侧实跑 + 环境限制 + 未覆盖项；浏览器 E2E 待普通终端补跑） |
| [OPERATIONS](OPERATIONS.md) / [RELEASE](RELEASE.md) | 运维与发版 |

## 2. 历史（当时的过程记录，别当现状读）

| 文档 | 什么时候的 |
| --- | --- |
| [HARNESS-FRONTIER-RESEARCH-2026-11-30](HARNESS-FRONTIER-RESEARCH-2026-11-30.md) | harness 前沿调研（架构/安全/评估/多智能体）与 P0–P2 改进建议；含来源与证据分级 |
| [STATUS-2026-11-08](STATUS-2026-11-08.md) | 评估层刚落地那天的快照 |
| [ACCEPTANCE-2026-11-11](ACCEPTANCE-2026-11-11.md) | 上一版装包验收（引擎内置化前后） |
| [CALIBRATION](CALIBRATION.md) | 校准快照（含「数据存疑」标注） |
| [VERIFY-CHECKLIST](VERIFY-CHECKLIST.md) / [VERIFY-RESULT](VERIFY-RESULT.md) | 某次装机验收的清单与结果 |
| [CANVAS-PLAN](CANVAS-PLAN.md) / [CANVAS-REFERENCE](CANVAS-REFERENCE.md) | 画布方案与参考项目调研 |
| [AGI-TARGET](AGI-TARGET.md) | 长期目标的推演长文 |
| [DESIGN-PROMPTS](DESIGN-PROMPTS.md) / [ASSETS-REQUIRED](ASSETS-REQUIRED.md) | 设计资源清单 |

## 3. 现在的关键事实（30 秒版）

- **技术栈**：Tauri 2 + React 19 + Tailwind v4（`apps/studio`）+ `crates/yz-kernel` + `engine/harness`（Rust，lib+bin：桌面进程内链接 `harness_rs` 库）
- **导航十个入口**：创作台 / 画布 / 视频 / 拉片 / 历史 / 资产 / 任务 / 协作 / 模型中心 / 提示词（设置另有入口；「生成 + 修改」已合并成创作台的对话式工作台；「协作」把任务页的真实流水线按多智能体视图重呈现，见 COLLAB-JEV-INTEGRATION；「拉片」是 PRD 复刻的视频结构化分析查看器，见 LAPIAN）
- **模型配置只在「模型中心」**：7 类模型 + 出图通道（本地媒体桥 / 火山方舟）；设置页不再放模型配置；默认服务必须是对话类，图片服务不能顶默认
- **harness 引擎内置在云章进程里**：Tauri commands + 事件推送，**没有 8795 本地 HTTP 服务**；`harness-rs serve`（默认 8795）只作为 CLI/评估脚本的兼容入口保留，与桌面共用同一个核心（`harness_rs::core::Engine` ↔ `server.rs` 同一批函数，不存在两套实现）。每条 run 仍是 `harness-rs run` 子进程（取消按进程树杀是执行模型的一部分），安装包从 `engine/harness/` 资源解析该 exe。
- **流水线**：`POST /api/pipeline/run` 按依赖推进；失败自动派修复轮（默认 1 次，`repair:false` 可关）；
  节点带耗时，超过 5 分钟界面上标「可能卡住」；服务重启后按磁盘快照对账
- **出图链路**：模型中心的图片服务 → 火山方舟 → 本地媒体桥 → 演示图；图生图走 data URL 协议。「交给 harness 出图」走**可信侧**受控命令 `bridge_generate`（令牌只在 Rust/凭据管理器，订单与模型上下文无任何凭据；非回环地址强制 HTTPS）
- **创作台任务跟踪是应用级的**：切页不中断、回页补落画布（nodeId 幂等）；10 分钟超时 = 停止跟踪（不是失败），「继续跟踪」按 job ID 对账；重启先问后端持久账本（`jobs-ledger.json`）再判定；未落定拒新轮（含 Ctrl+Enter），重试先对账防重复下单
- **项目级持久化**：创作台轮次 `studio/*.turns.json`、拉片 `lapian/project.json`、视频草稿 `video/draft.json`（clips 只存路径引用）——切页/重启不恢复成演示数据；损坏自动 .bak 留证
- **视频**：本地 ffmpeg 合成（0 元、不联网）——图片序列 + 推拉 + 淡入淡出/滑动/上滑/推近 + 片头/片尾卡 + 每镜头字幕 + 配乐；**AI 文生视频已接入本地媒体桥**（2026-11-12，异步轮询 + 自动落盘；桥这版只收提示词，无图生视频，按条计费）；素材入口：本地多选 / 历史 / 资产库 / 画布选中节点「加入视频」
- **视频技术体检**：剧集工作台第 4 个 tab「体检」，对话命令面板（Ctrl/⌘+K）「给剧集做体检」可直达；黑帧/冻帧/重复帧/解码/响度检测 + 免费响度归一/剪坏段；支持当前镜头/全部镜头/整集成片，聚合各镜头已有 JEV 内容质检并可对缺报告镜头补跑 L1+L2+L3；无界面 API 验收 5/5（[ACCEPTANCE-video-checkup](verify/ACCEPTANCE-video-checkup.md)），真实窗口待授权
- **文件规范**：目标单文件 ≤400 行，命名 `*.page.tsx / *.hook.ts / *.service.ts`；**目前未全部达标**——`assistant-panel.component.tsx` 仍有约 1740 行（#17 已抽出「导出冲突」块，待继续拆分），见 [REVIEW-2026-11-17](REVIEW-2026-11-17.md)

## 4. 常用命令

```powershell
cd apps\studio
npm run build        # 前端类型检查 + 构建
npm run verify       # 自动起预览跑全量；2026-11-17 实测 432 项（项数以套件输出为准）
                     # ⚠️ verify 用 vite preview 服务**已构建的 dist**，必须先 npm run build，
                     #    否则跑的是旧产物（脚本已加"源码比 dist 新就退出"的拦截）
node scripts/regression.mjs --node-only   # node 侧确定性套件；2026-11-17 实测 314 项（ffmpeg 相关项如实 SKIP）
```

```powershell
cd apps\studio\src-tauri
cargo build                          # Rust 命令层编译（改 Rust 后必跑）
cargo test -p yuncai-studio --lib    # 命令层单测（2026-11-17 实测 96 通过 / 5 忽略）
cargo test -p yz-kernel --lib        # 内核单测
```

```powershell
# 从仓库根跑的静态检查（不构建、不联网，零费用）
node scripts/check-commands.mjs                 # 前端 invoke ↔ 后端 generate_handler 对账
node scripts/check-new-command-params.mjs      # 新增命令的参数名 camelCase ↔ snake_case 契约
pwsh -File scripts/check-doc-links.ps1          # 文档内部链接有效性（2026-11-17 实测 40 文件全有效）
```

> 沙箱注意：DSH 沙箱禁 piped-stdio 子进程 spawn，`npm run verify` 的 vite preview / puppeteer
> 在沙箱内起不来（EPERM）；浏览器全量需在普通终端跑。cargo 测试用 `CARGO_TARGET_DIR=.build-target`
> 并把 TMP/TEMP 指进仓库深目录（见 docs/LAPIAN.md §六与 verify/ACCEPTANCE-2026-11-13.md）。

```powershell
# 打包（C 盘空间不够时用 D 盘做 TEMP，见 INSTALLER.md）
cd apps\studio
Start-Process cmd.exe -ArgumentList '/c','set TEMP=D:\temp-build&& set TMP=D:\temp-build&& npx tauri build --bundles nsis'
```

```powershell
cargo test -p harness-rs --lib     # 后端校验（2026-11-13 t8 verifier 基线：168 passed / 0 failed）
```


