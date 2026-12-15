# 云章桌面工作室视频生产链路修复与升级 · 验收与验证报告（2026-12-14）

- **基线提交**：`6d7d75e5`
- **执行环境**：Windows / FFmpeg 8.0.1 / ffprobe 8.0.1 / Rust cargo / pnpm 10.33.0
- **真实用户工程库保护**：`%LOCALAPPDATA%\云章\saios\video_projects.json`（严格只读；已核实大小 `234,112 B`、mtime `2026-12-13T12:30:31.736765`，全过程**零写入**）。所有实测与作品试剪均在独立隔离目录 `.tmp-test\verify-2026-12-14\` 完成。

---

## 一、开发前外部调研与复用决定

### 1. 公开资料检索结论
- **应该怎么做**：视频生产流程必须显式声明「创作模式（`NleCreationMode`）」与「主时钟（`NleMasterClock`）」，禁止仅因“无 BGM”取第一段音频时长，或因素材箱包含视频就隐式切换为快闪混剪；AI 叙事坚持「Brief 约束 → 首尾帧与连续性保险库锚定 → 异步任务断点台账 → 分层审片 → 单镜局部重补」。
- **如何做**：FFmpeg 多轨混音需先对主轨填充对齐后再使用 `amix=inputs=...:duration=longest:normalize=0,apad=whole_dur=...,atrim=duration=...`（避免 `duration=first` 在多路混音或边界舍入时截断延迟人声）；渲染输出必须先写 `.tmp.mp4`，经逐流时长探测 + `video_checkup` 全流解码/黑屏/冻帧核验 + 必填口播底线校验后才原子重命名为最终文件，不通过则清理临时文件并明确报错。
- **如何做好**：将**时间线体检**、**文件物理核验**、**内容审片（未接入视觉/叙事模型时明确标为 `unknown`）**与**人工核准签收**四层分离；人工核准绑定工程 `contentHash` 与输出 `outputHash`，一旦剪辑变更自动失效并归档历史；外部 I2V 任务以 `paramsHash` 落盘 `saios/nle-video-jobs.json`，超时转为 `reconcile_pending` 防重试重复扣费。

### 2. GitHub 检索与候选对比

| 候选方案 | 用途参考 | 许可 / 兼容性 | 采用决定 |
| --- | --- | --- | --- |
| 仓库自有 `nle-engine.ts` / `nle-beat-sync.ts` / `nle-auto-producer.ts` / `nle.rs` / `video_checkup.rs` / `saios_store.rs` | 多轨引擎、FFmpeg 渲染、技术体检、原子存储 | 仓库自有代码，Windows/Tauri 原生 | **直接复用并深度改造**：修主时钟、修保存返回 ID/revision、接 `video_checkup` 交付门禁与 I2V 断点台账 |
| OpenTimelineIO (OTIO) | 轨道/时间线/字幕绑定数据建模 | Apache-2.0（Python/C++ 依赖重） | **参考设计，不引入新依赖**（沿用现有 `autocut_export_timeline`） |
| `SainathPattipati/ai-video-generation-pipeline` & `naqashafzal/AI-Content-Studio` | 分镜首尾帧传递、断点检查点、Critic 审片循环 | Python 栈，与桌面端不兼容 | **参考思路并自研融入** `nle-auto-producer.ts` + `nle.rs` |
| `Vchitect/VBench` | 主体一致、动态幅度、平滑度评估维度 | PyTorch/CUDA 重依赖 | **参考评估口径，不引入运行依赖** |

---

## 二、问题复现与修复前后对比

### 修复前实证基线（`%LOCALAPPDATA%\云章\saios\video_projects.json` 只读核对）
- **`vidp-490595200248`《初雪到盛夏的纯爱快闪》**：
  - 资产库含 5 段 TTS 配音（总长 **27.576s**）、4 张 AI 静图（`webp`）、3 段 Sakugabooru `854×480` MP4（累计 **115.532s**）、**0** BGM。
  - 修复前时间线：`V1` 5 镜仅 **4.860s**（raw sum 5.580s − 4×0.18s 转场），且硬把 `grab-71911ed7ce` 剪辑条目里损坏的 `sourceDuration: 3.8` 当成文件总长；5 条字幕全被挤在 **0.000–4.880s** 并相互重叠（`0.00–1.08 / 1.00–2.19 / 2.12–2.87 / 2.77–3.47 / 3.36–4.88`）；`lastRender=null`。
  - 新增 5×5s 无 BGM 回归用例在修复前直接复现 `FAIL`（`V1=5.0s < 24.8s`）。
- **其他 7 条记录现状**：
  - `vidp-e29e32478709` / `vidp-3336ea34756f`（同名《致敬麻枝准 · 日漫纯爱快闪纪念》）：8 条预设字幕，V1 与 A1 均为空。
  - `vidp-0801f56baf31`《AI Video OS 闭环实测短片》：V1/A1/Sub 均为空。
  - `vidp-692c3623fb22` / `vidp-4bb691e43d63`（同名《先造一条假街，再试真的事｜琼海现场》）：6 张手绘 PNG、6 段 TTS 总长 **118.176s**、21 条字幕、`4bb6` 含 90s 钢琴 BGM，`lastRender=null`。
  - `vidp-a19817c131ee`《用第二张，把招牌改成旧书交换 · 局部动效》：`kind=local_motion`，1 镜成片路径已记录。
  - `vidp-1a7fce340f36`《星门浮空城示例工程》：仅 1 片段 / 4 镜头草案。

### 修复后闭环改进
1. **P0-1 时间线与主时钟**：取消 `48s` 与 `22 镜`硬截断；旁白/故事模式由 `A1` 口播边界定锚，不再截取第 1 段音频时长；修复 `composeSmartMashupFromShots` 优先采用真实素材 `asset.durationSec` 而非旧片段残留的过期 `sourceDuration`；消除前端（导演台、资产生成、时间线、工具运行时）伪 `[2.4, 4.8, ...]` 拍点与强行 `fastCutFlash: true`。
2. **P0-2/3/4 创作意图与诚实状态**：向导透传 `NleCreativeBrief`（题材/画风/情绪/画幅/主时钟）并前置探测视频服务；`VideoOsAssetsGenerateView` 请求“文/图生视频”且视频模型未配置时明确拦截报错，不再静默降级为关键帧静图；失败镜头显式记入 `missingShots` 供单镜定向重补，禁止循环复用成功镜头掩盖失败；区分 `ai_dynamic_video` / `real_video_clip` / `image_2d_motion` / `still_image` / `reused_asset` / `missing_pending`。
3. **P0-5/6/7 保存精确性与核准失效**：`saios_store.rs` `video_project_save` 返回 `savedId` 与单调递增 `savedRevision`，保留跨媒介来源字段；`nle-api.ts` / `autocut-api.ts` 严格按 `savedId` 匹配禁止标题/`list[0]` 回退；`VideoOsWorkspace.tsx` 引入 `editEpochRef` + 会话代际保护防旧响应清脏；`nle-engine.ts` 实现无限递增版本号、关键节点快照、内容哈希与成片哈希绑定的核准及自动失效。
4. **P0-8 Rust FFmpeg 渲染与原子交付验证 (`nle.rs` + `video_checkup.rs`)**：
   - 修复 `amix` 短流截断隐患（`apad` + `duration=longest` + `atrim`），并前置拒绝任何 `V1 < protected_voiceover_end_sec` 的正式导出（除非显式 `allowDraft: true`）。
   - 输出先写 `.tmp.mp4`，经 `ffprobe` 逐流时长比对 + `video_checkup::scan_media_for_delivery`（全片解码、黑帧、非豁免冻帧、`eh/ratio`）+ SHA-256 计算后，全部通过才原子重命名为最终 `.mp4`；失败即清理临时文件。
5. **P1 & P2**：
   - `nle.rs` 新增 `saios/nle-video-jobs.json` 异步 I2V 任务台账（参数哈希去重、超时转 `reconcile_pending` 防重复扣费、`nle_list_video_jobs` 查账）及 `smart_cut_scan_blocking` 同源区间去重与真实来源标注（`scene_detect_rule` vs `vision`）。
   - `nle-engine.ts` 新增标点长句字幕切分 `splitLongSubtitleCuesByClause` 与无损代理重链高清母版 `relinkAssetMediaInProject`。
   - `nle-critic.ts` 实现 4 层独立审片结构（时间线体检 / 成品实物核验 / 内容审片[`unknown` 诚实标示] / 人工核准）。
   - `VideoOsDashboardView` / `VideoOsRenderReviewView` / `LiveEditorialStudioPage` / `LiveStoryVideoPage` 统一呈现真实交付阶段、缺镜计数、I2V 任务账本、快照恢复与跨媒介来源 ID。

---

## 三、分模块验收状态矩阵

| 模块 | 修改文件（节选） | 无界面自动测试验证结果 | 代码已实现 | 无界面验证通过 | 真实窗口已验 | 真实模型/媒体/安装版待验 |
| --- | --- | --- | --- | --- | --- | --- |
| P0-1 主时钟与节拍/口播对齐 | `nle-beat-sync.ts`, `nle-engine.ts`, `nle-director-tools.ts`, `VideoOs*View.tsx` | Vitest `nle-beat-sync` 8 项 + `real-cases` 通过 | 是 | 是 | **是**（W4/W5） | 本地 FFmpeg/波形已验 |
| P0-2/3/4 创作意图与诚实状态 | `nle-auto-producer.ts`, `nle-types.ts`, `VideoOsNewProjectWizard.tsx`, `VideoOsAssetsGenerateView.tsx` | Vitest `nle-auto-producer` 7 项 + Case B 单镜重补通过 | 是 | 是 | **是**（W6/W7） | 真实外部付费视频模型效果待授权 |
| P0-5/6/7 保存 ID/修订与核准机制 | `saios_store.rs`, `nle-api.ts`, `autocut-api.ts`, `VideoOsWorkspace.tsx`, `nle-engine.ts` | Rust `saios_store::tests` 14 项 + `nle-engine` 11 项通过 | 是 | 是 | **是**（W11/W12/W13） | 真实多工程持久化与防抖保存已验 |
| P0-8 FFmpeg 混音与交付门禁 | `nle.rs`, `video_checkup.rs`, `nle-api.ts` | Rust `nle::tests` 14 项 + `video_checkup::tests` 10 项通过 | 是 | 是 | **是**（W10） | 桌面端真实渲染 `1280×720` 已验 |
| P1 连续性/异步账本/字幕/分层审片 | `nle.rs`, `lib.rs`, `nle-engine.ts`, `nle-critic.ts`, `VideoOsTimelineAudioView.tsx` | Rust I2V 账本测试 + `nle::tests`/`models::tests` 27 项通过 + `Qwen/Qwen3-VL-8B-Instruct` 20 镜分批识镜与 4 帧实看审片通过 + Vitest 64 项通过 | 是 | 是 | **是**（W8/W9 + 桌面 V2 实测） | 真实 Seedance/Wan2.2/JEV 等外部付费生镜与重型节点仍待按需授权 |
| P2 总览、设置诊断、导演局部指令与跨媒介交接 | `VideoOsDashboardView.tsx`, `VideoOsRenderReviewView.tsx`, `SaiosSettingsPage.tsx`, `nle-director-tools.ts`, `LiveEditorialStudioPage.tsx`, `LiveStoryVideoPage.tsx` | `tsc -b && vite build`（0 errors）+ `oxlint`（0 errors） | 是 | 是 | **是**（W0–W3, W14–W16） | 小说转视频（LiveStoryVideo）真模型生镜与覆盖安装待验 |

---

## 四、真实隔离案例产物与验证记录（`.tmp-test/verify-2026-12-14/`）

### 1. 可播放 MP4 成片清单（均通过真实 `ffmpeg` + `ffprobe` + 全流解码验收）

| 案例 | 输出文件（隔离目录） | 实测画幅 / 编解码 | 视频流 / 音频流时长 | 文件大小 | EBU R128 响度 / 峰值 | SHA-256 / 核验状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Case A1**：《初雪到盛夏》口播修复版（去冻帧分段切镜 + 真雪景开篇） | `.tmp-test/verify-2026-12-14/outputs/videos/初雪到盛夏的纯爱快闪-口播修复版-d5dd75e0.mp4` | `1280×720` H.264 + AAC | `27.567s` / `27.600s` | `6,157,454 B` | `-16.2 LUFS` / `-2.5 dBFS` | `verified: true`, `decodeOk: true`, `sha256:b2f6de...db70` |
| **Case A2（炫技对照版）**：《初雪到盛夏》24s 音乐高阶炫技分屏快闪版（零上下文字 + `cinema_open` + `split_tb_merge` + `triptych_3` + 辉光 `diag_slash` + `rgb_punch`/`zoom_punch`，Openverse《Inspiring Cinematic Piano》26–50s） | `.tmp-test/verify-2026-12-14/outputs/videos/初雪到盛夏的纯爱快闪-24s音乐快闪试剪版-e356c4b6.mp4` | `1280×720` H.264 + AAC | `23.267s` / `23.300s` | `7,355,353 B` | `-13.5 LUFS` / `-1.5 dBFS` | `verified: true`, `decodeOk: true`, `sha256:49c5d4...77f2` |
| **Case A2（V2 电影语法 + 云端 VLM 识镜实审桌面真窗口闭环版）**：真实云章桌面窗口点击「按音乐鼓点卡点排镜」→ `Qwen/Qwen3-VL-8B-Instruct` 批次局部索引对齐 + 反室内滑稽淘汰 + `phase` 季节定锚（11 镜全标、零 `grab-*` 规则残留、零 `grab-719` 趴地搞笑镜）+ `Silence Drop (11.28–12.00s)` + `导出 16:9 MP4` + 「开始审片体检」4 帧实看成片 | `.tmp-test/verify-2026-12-14/desktop-run-data/videos/初雪到盛夏的纯爱快闪-电影语法V2版-9a9712fe.mp4` | `1280×720` H.264 + AAC | `24.100s` / `24.100s` | `5,556,028 B` | — | `verified: true`, `decodeOk: true`, `sha256:2f9b15...5640`（`vlmVisualUsedInDesktop: true`；`film-v2-01..04.png` 截图留证） |
| **Case B**：原创三镜 12s 连续故事（含单镜缺口重补） | `.tmp-test/verify-2026-12-14/outputs/videos/信封里的名字---三镜故事-cf065708.mp4` | `1280×720` H.264 + AAC | `12.233s` / `12.300s` | `1,980,251 B` | `-16.0 LUFS` / `-13.3 dBFS` | `verified: true`, `checkup score=100 PASS`, `ece0d8...fd46` |
| **Case C（短版）**：《琼海现场》短切 25s 拆条版（`blur_fill` + `editorial` 避让字幕） | `.tmp-test/verify-2026-12-14/outputs/videos/琼海现场-短切25s拆条版-e6b2bb3e.mp4` | `720×1280` H.264 + AAC | `24.967s` / `25.000s` | `8,944,982 B` | `-16.1 LUFS` / `-1.5 dBFS` | `verified: true`, `checkup score=94 PASS_WITH_WARNINGS`（豁免3处静图，无叠字/无黑边），`sha256:671c69...af29` |
| **Case C（完整长版）**：《琼海现场》118.18s 完整解说版 | `.tmp-test/verify-2026-12-14/outputs/videos/琼海现场-118s完整解说版-b16a1ed9.mp4` | `720×1280` H.264 + AAC | `118.200s` / `118.200s` | `17,223,430 B` | `-16.0 LUFS` / `-1.5 dBFS` | `verified: true`, `checkup score=100 PASS`（豁免30处静图，零告警），`sha256:f148b6...fe24` |
| **Case C 负向测试**：25.9s 画面截断 118.176s 口播 | 未生成文件（已阻止并清理） | — | 预期拦截 `25.90s < 118.18s` | — | — | `REJECTED_AS_EXPECTED` |

- 隔离可编辑工程输出：`.tmp-test/verify-2026-12-14/isolated-data/saios/video_projects.after.json`（含原 8 条记录 + 修复版 `vidp-490595200248-voiceover-fixed`、`vidp-490595200248-flash-24s`、`vidp-4bb691e43d63-shortcut-25s`）。

### 2. Case A《初雪到盛夏的纯爱快闪》“八部作品”真实素材来源、授权与缺口清查表

虽然工程文案中写有“八段纯爱 / 这八部作品”，但核查 `vidp-490595200248` 实际本地资产库后，**目前仅存 3 个视频文件 + 4 张静图 + 5 段 TTS**，不存在 8 部正片授权素材；按诚实交付准则清查如下（绝不拿 3 段片段循环剪辑冒充“八部作品已完成”）：

| 编号 / 槽位 | 当前工程中存在的文件 | 分辨率 / 时长 | 真实来源与属性 | 授权与合规状态 | 交付判定与补料缺口 |
| --- | --- | --- | --- | --- | --- |
| #1 | `grab-71911ed7ce-Rating__Safe_Score__11_Tags__animate.mp4` | `854×480` · `15.641s` | 浏览器抓取 Sakugabooru 动态作画片段 | 授权与具体番剧版权归属未核实 | 仅限内部修复与试剪，公开分发前须替换授权素材 |
| #2 | `grab-a0be1af978-Rating__Safe_Score__149_Tags__animat.mp4` | `854×480` · `22.147s` | 浏览器抓取 Sakugabooru 动态作画片段 | 授权与具体番剧版权归属未核实 | 仅限内部修复与试剪，公开分发前须替换授权素材 |
| #3 | `grab-84ffc3ef13-Rating__Safe_Score__56_Tags__animate.mp4` | `854×480` · `77.744s` | 浏览器抓取 Sakugabooru 动态作画片段 | 授权与具体番剧版权归属未核实 | 仅限内部修复与试剪，公开分发前须替换授权素材 |
| #4（原工程未用静图 1-4） | `gen-e5d322a3...webp` 等 4 张 AI 生图 | 静图 `webp` | 云章本地 AI 出图 | AI 生成关键帧，**非动态视频** | 不适合冒充高速纯爱混剪动态镜；仅作备选封面/图生视频首帧 |
| #5 ~ #8 | **无对应视频片段** | — | — | 缺口 | **待用户补充第 4~8 部授权作品视频或明确删减文案为 3 部** |
| 配乐 BGM | 原工程 `bgmTrack=[]`；本次试剪借用隔离库同目录 `nle-bgm-warm_piano-90s.mp3` | `90.000s` | 本地生成钢琴铺底 | 可安全试用，正式版需自选或确认情绪曲目 | 已补入 `Case A1/A2` 试剪工程 |

---

## 五、真实桌面窗口集中验收实测记录（授权「可以控制电脑」后执行）

- **运行方式**：隔离 `YZ_DATA_DIR=.tmp-test\verify-2026-12-14\desktop-run-data` 启动真实 `npx tauri dev` 桌面窗口，开启 WebView2 CDP（`127.0.0.1:9224`），运行 `.tmp-test\verify-2026-12-14\desktop-acceptance.mjs`。
- **结果汇总**：**17/17 全部通过**（`W0–W16`，结果文件 `.tmp-test/verify-2026-12-14/desktop-acceptance-result.json`，10 张 UI 截图位于 `.tmp-test/verify-2026-12-14/ui-screenshots/`）。
- **窗口联调当场发现并已修复的真实界面/交互缺陷**：
  1. [VideoOsWorkspace.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/video-os/VideoOsWorkspace.tsx)：不传 `versionNote` 的静音/音量编辑未调用 `invalidateApprovalIfContentChanged`，且缺少 800ms 防抖自动保存导致刷新丢失已渲染成品与快照；现已统一失效绑定并安全防抖落盘。
  2. [nle-critic.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/nle/nle-critic.ts) & [nle-director-tools.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/nle/nle-director-tools.ts)：离线或无可用 LLM 网关时 `chatComplete` 长时间阻塞界面按钮/指令响应；现已加入 8s/6s 超时保护并立即兜底/诚实落盘，且锁定镜头禁止被导演工具篡改或波纹删除。
  3. [VideoOsRenderReviewView.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/video-os/VideoOsRenderReviewView.tsx)：无图片缩略图的 MP4 片段在 A/B 分屏对比盒中误渲染 `<img src="...mp4">` 产生破图图标，已改为 `<video muted playsInline>` 实播对比。
  4. [SaiosSettingsPage.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/SaiosSettingsPage.tsx)：设置页原调用了错误 RPC 名 `autocut_check_environment` 导致系统有 FFmpeg/FFprobe 时仍误显 `✗ 缺失`；现已修正为 `autocut_capabilities` 并实显 FFmpeg/FFprobe 就绪状态与 I2V 异步断点台账。
  5. [nle-engine.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/nle/nle-engine.ts) & [nle.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/nle.rs)：防止将纯文本 `ideaInput` 误作为磁盘素材路径；新增 `editorial` 底部安全区字幕预设与 `blur_fill` 解决 `3:4` 带字图卡竖屏黑边与字幕叠字冲突；修正 `verify_rendered_mp4_for_delivery` 豁免静态图卡后不再误报 `REPAIR_REQUIRED`。
  6. [nle.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/nle.rs) & [nle-beat-sync.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/redesign/nle/nle-beat-sync.ts)：修复多批 VLM 识镜时 `shots` 全局索引与批内局部索引 `0..N-1` 错位导致的后批回填丢弃，加入 JSON 前言/截断回收与批次重试、明确淘汰室内趴地滑稽喜剧并保留冬雪/盛夏纯爱空镜，在真实桌面端重新验证完成全闭环（`.tmp-test/verify-2026-12-14/desktop-film-v2-fix.mjs`）。
- **仍待单独授权验证项**：
  1. **真实付费 AI 视频生成与外部补片**：调用 Seedance / Wan2.2 / Muse 等外部付费生镜服务及覆盖安装正式版，需按需单独授权。
  2. **Sakugabooru / 在线音乐外部下载与《初雪到盛夏》第 4~8 部素材补充**：确认授权来源并补足素材（目前本地仅 3 部动态片段，`854×480` 放大 1.5× 告警如实保留）。
  3. **正式库写入与覆盖安装正式版**：当前 `%LOCALAPPDATA%\云章\`（`234,112 B`）全程零修改，待确认后按需迁入正式工作区。
