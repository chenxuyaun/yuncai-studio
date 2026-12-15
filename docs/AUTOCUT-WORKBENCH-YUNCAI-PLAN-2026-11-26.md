# 云章「自动剪辑工作台」绑定架构与 P0 实施方案

日期：2026-11-26  
范围：将《自动剪辑工作台：详细功能需求草案》（FR-01–FR-10、NFR-01–NFR-04）绑定到**云章（Yuncai Studio）**现有桌面端架构（Tauri 2 + React 19 + Rust + FFmpeg + Works + Harness），输出复用清单、能力边界与 P0 实施切片，供评审确认后开发。

---

## 1. 开发前调研与复用结论

### 1.1 公开资料调研摘要
检索词：`AI video editing transcript-based editing silence removal`、`scene edit detection speech diarization timeline`、`Jev TypeSafe model image audio video structured decisions`、`progressive disclosure creative studio UI`。

- **应该怎么做**：先把原始素材分析为可检验的结构化事实（带时间码的语音文本、静音区间、镜头切点），再生成非破坏性、可人工逐条/批量确认的初剪方案，文本编辑与时间线编辑保持双向同步。参考：[Premiere 文字剪辑](https://helpx.adobe.com/premiere/desktop/edit-projects/edit-video-using-text-based-editing/overview-of-text-based-editing.html)、[Premiere 镜头切点检测](https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/detect-edit-points-using-scene-edit-detection.html)、[Descript 静音与间隙处理](https://help.descript.com/script-editing/shorten-word-gaps)。
- **如何做**：严格拆分**媒体感知（FFmpeg / 语音转写）→ 规则与可选模型判断（阈值/JEV）→ 受控剪辑计划（JSON 动作表）→ 媒体渲染（FFmpeg）**四层，避免把视频字节流喂给纯文本/轻决策模型。FFmpeg `silencedetect` 的噪声阈值（`n`）与最短时长（`d`）必须作为产品可调参数。参考：[FFmpeg Filters](https://ffmpeg.org/ffmpeg-filters.html)。
- **如何做好**：所有自动建议先展示原因、时间范围与置信度，支持试听、逐条接受/拒绝、批量应用与撤销/重做；阈值过激风险需在导出前通过语音截断与空白帧质检兜底；工程关闭重开无需重跑未变更素材的分析。
- **JEV 真实边界（FR-10）**：截至公开文档，TypeSafe Jev 1.14 支持文本与实验性静态图片（需专用请求头，且官方标明尚未达生产标准），**不原生接收音频或视频**。厂商关于“快两个数量级”的说法仅适用于结构化快速判断场景，不能推断整条音视频解码/转写/渲染链路获得同等提速。参考：[TypeSafe Jev 介绍](https://typesafe.ai/blog/introducing-system-one-models-and-jev)、[Jev Models](https://docs.typesafe.ai/models)、[Jev Images](https://docs.typesafe.ai/images)。

### 1.2 GitHub 独立检索与复用边界

| 候选项目 | 关键能力 / 许可证 | 云章采用边界 |
| --- | --- | --- |
| [MakeMyClip/editor](https://github.com/MakeMyClip/editor) | 本地 FFmpeg、转录、静音与重复录制清理、字幕、多轨时间线、Undo/Redo、切点复查；应用代码 MIT，但内置 FFmpeg 存在独立许可条件，接口处于 pre-1.0 | **借鉴交互与工作流**（脚本 / 预览 / 日志 / 时间线四区与逐条审查流），不直接嵌入源码或未经核验的 FFmpeg 二进制 |
| [WyattBlue/auto-editor](https://github.com/WyattBlue/auto-editor) | 音量/画面运动检测、前后保护留白（margin）、多 NLE 工程导出；Unlicense | **借鉴静音裁剪与前后保护时长规则**，不将其 CLI 作为完整工作台替代 |
| [m-bain/whisperX](https://github.com/m-bain/whisperX) / [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) | 词级时间对齐、VAD、说话人分离；BSD-2-Clause / MIT | **语音转写候选后端**；云章当前未内置 ASR 模型权重，P0 先提供明确的可选接入接口与本地/外部配置，不伪造转录 |
| [Breakthrough/PySceneDetect](https://github.com/Breakthrough/PySceneDetect) | 镜头切点与淡入淡出检测；BSD-3-Clause | 云章已有 Rust `lapian_analyze.rs` FFmpeg scene cut 检测，**直接复用本地 Rust 实现**，不引入 Python 运行时依赖 |
| [AcademySoftwareFoundation/OpenTimelineIO](https://github.com/AcademySoftwareFoundation/OpenTimelineIO) | 轨道/片段/标记/转场标准交换模型；Apache-2.0 | **P2 外部工程交换格式参考**（仅导出/导入时间线结构，不替代媒体渲染） |

---

## 2. 云章本地盘点：直接复用 vs 真实缺口

| 云章已有模块 | 已具备能力 | 本次处理方式 |
| --- | --- | --- |
| [lapian_analyze.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/lapian_analyze.rs) | `parse_probe()`（时长/帧率）、`detect_cuts()`（自适应阈值 `0.30 → 0.18 → 0.10`）、`shots_from_cuts()`（最短 0.25s 合并、上限 400 镜）、`grab_frame()`、`equal_split()` | **直接复用**为自动剪辑的镜头切点检测引擎 |
| [video_tools.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/video_tools.rs) | `ffmpeg_path()`、`list_videos()`、`within_videos()` 路径安全校验、`build_srt()`、`audio_filter()`、`render_tracked()`（带进度与取消） | **直接复用**路径/取消/字幕/进度基础设施，新增片段级 `trim/atrim/concat` 导出管线 |
| [jev.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/jev.rs) 与 `engine/harness/src/jev.rs` | Windows 凭据库安全存储（`YunZhang/Jev`）、`jev_state`/`save_jev`/`clear_jev`、环境变量注入 | **直接复用**凭据与配置入口；加固为**显式固定版本号**（不默认模糊 `jev-latest`）、记录返回模型版本、禁止透传原始音视频 |
| `video_projects` 存储与 `Works`（[work-adapters.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/core/works/work-adapters.ts)） | 统一作品归档、列表筛选、按 `workKey` 重开并恢复状态 | **直接复用**为自动剪辑工程持久化载体（同一作品体系，不另建孤立作品库） |
| Harness 任务/检查点/审批账本与 [close-protection.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/close-protection.ts) | 后台长任务恢复、修改确认审批、关闭窗口防丢保护 | **直接复用**（严格遵守不另建第二套任务账本原则） |

### 真实 P0 缺口（需要自研/补齐的 4 块）
1. **素材预检 + 静音检测 + 哈希绑定缓存（`autocut_analyze.rs`）**：扩展 `ffprobe -show_format -show_streams -of json` 检查损坏/缺失音轨/VFR/旋转角；新增 FFmpeg `silencedetect=noise=...:d=...` 解析，输出带起止时间、时长与前后保护留白的静音区间；缓存键绑定 `(content_sha256_or_size_mtime, analysis_params)`，素材变更自动失效。
2. **非破坏性自动剪辑工程与受控动作引擎（`autocut_project.rs` + 前端 store）**：定义 `AutoCutProject`（素材清单、转录词/句段、静音/切点/建议列表、保留区间时间线、Undo/Redo 栈、导出配置、运行日志）；把用户勾选的建议或受控编辑脚本（仅允许声明式 JSON 动作：`cut_range / shorten_gap / keep_range / move_clip / set_subtitle_mode`，**禁止执行任意 shell 或无界路径访问**）转换为可校验时间线变更。
3. **精准剪辑渲染 + 导出前/后质检（`autocut_render.rs`）**：基于时间线保留区间生成 FFmpeg `trim/atrim + asetpts/setpts + concat` 滤镜图，支持 `烧录字幕 / 外挂 .srt / 无字幕` 三种模式；导出前检查截断语音风险、空白段、缺失素材、音轨异常；导出后用 `ffprobe` 校验成片可解码且时长在误差范围内。
4. **极简「自动剪辑」工作台视图（挂入视频工作室 Tab）**：遵循“功能在精不在多”原则，作为视频工作室的第二模式 Tab（「分镜创作」｜「自动剪辑」），默认界面仅保留 **① 导入素材并分析 → ② 预览与脚本/建议审查 → ③ 简洁时间线 → ④ 质检与导出**，高级阈值、执行日志与脚本规则默认折叠按需展开。

---

## 3. 绑定到云章三层架构的交互流

1. **L1 对话中枢（自然语言发起）**：用户在首页对话发送「帮我把这段访谈视频自动去静音并生成粗剪」并附带/指定本地视频路径 → 后端确认素材并创建自动剪辑分析任务（走既有 Harness 任务与审批流）→ 完成后以真实作品卡片返回摘要，一键直达视频工作室「自动剪辑」视图精修。
2. **L2 视频工作室「自动剪辑」视图**：独立承载工程保存/另存/快照回退、素材重链接、逐条接受/拒绝剪辑建议、文字定位画面、基础时间线修剪、导出前质检与 MP4/SRT 导出；与「作品」页打通，关闭重开直接恢复已分析结果和编辑状态。
3. **L3 Rust 本地引擎与外部工具链边界**：
   - **离线必可用**：素材预检、静音检测、镜头切点检测、时间线编辑、Undo/Redo、质检、FFmpeg 成片与 `.srt` 导出均**100% 本地可用**，不依赖云端模型。
   - **ASR 语音转写（清晰分层）**：若本机配置了本地 Whisper CLI / 外部 STT 服务，调用真实转写并回填词/句级时间码；若未配置，明确提示“未配置语音转写引擎，当前仅启用静音/镜头切点检测，可手动导入 `.srt/.vtt` 字幕参与文本剪辑”，绝不伪造字幕。
   - **JEV 可选决策辅助（FR-10 强约束）**：
     - 仅作为可选结构化判断模块，输入限定为已提取的文本片段、时间码和静音统计；
     - 明确固定模型版本（如 `jev-1.14`）并在运行日志记录实际返回版本与耗时；
     - 若用户主动勾选实验性“关键帧辅助判断”，仅发送抽帧静态图并标明实验开关；
     - 未开启、无 Key 或接口异常时，自动降级为纯规则引擎 + 人工审核，绝不阻断剪辑与导出。

---

## 4. 需求映射总表（FR-01–FR-10 & NFR-01–NFR-04）

| 需求编号 | 云章落点 | 分期 | 关键验收点 |
| --- | --- | --- | --- |
| **FR-01 工程管理** | `video_projects` 扩展 `kind: "autocut"` + `Works` 列表 + 快照 + `useCloseProtection` | **P0** | 新建/打开/保存/另存/自动暂存/断电恢复；缺失素材标红并提供重新链接，不静默替换 |
| **FR-02 素材导入与预检** | `autocut_analyze::probe_media`（`ffprobe` JSON）+ 内容指纹缓存 | **P0** | 展示音视频轨、分辨率、帧率、时长、旋转角；拦截损坏/无音轨/VFR 风险；改素材缓存自动失效 |
| **FR-03 音视频分析** | `lapian_analyze.rs`（切点）+ `autocut_analyze.rs`（`silencedetect`）+ 可选 ASR / `.srt` 导入 | **P0** | 可调静音阈值/最短静音/剩余间隙/前后保护；切点与语义分离；局部失败可单步重跑 |
| **FR-04 自动剪辑建议** | `AutoCutSuggestion[]`（静音/过长停顿/切点候选/可选填充词与重复句） | **P0** | 每条带原因/区间/置信度；支持试听、逐条接受/拒绝、按类型批量处理、一键回滚初剪 |
| **FR-05 文本与时间线编辑** | 精简双联动视图（文本/片段列表 ↔ 轻量时间线 + 视频预览） | **P0** | 点文字/建议跳画面；剪切/删除/调整入出点/基础字幕调整；完整 Undo/Redo 栈 |
| **FR-06 受控脚本与流程** | JSON 声明式剪辑计划 + 参数白名单校验器 + 执行日志（默认折叠） | **P0 基础 / P1 批处理** | P0 支持保存/回放结构化剪辑步骤与查看日志；严格白名单动作，禁止任意脚本执行 |
| **FR-07 质量检查** | `autocut_qc` 纯函数 + 导出前确认条 | **P0** | 检查静音阈值过激导致语音被截、空洞帧、缺失媒体、字幕越界、无音轨风险 |
| **FR-08 导出与交付** | `autocut_render.rs` + `video_tools.rs` 进度与取消 | **P0** | 导出 H.264/AAC MP4 + 烧录/外挂 `.srt`/无字幕；支持取消与清理临时文件；导出后 `ffprobe` 校验 |
| **FR-09 隐私、安全与离线** | `jev.rs` OS 凭据库 + 本地路径白名单 + 外发确认 | **P0** | 离线完整可剪可导；凭据不落明文日志；关键帧/文本外发前明确告知并可关闭 |
| **FR-10 JEV 模型集成** | `jev.rs` 固定版本适配器 + 降级开关 | **P1（P0 预留接口）** | 不传原始音视频；记录请求版本/返回版本/耗时；不可用时透明降级不影响主流程 |
| **NFR-01–04** | 非阻塞后台任务、原子落盘、错误分级、性能基线测试 | **P0 贯穿** | 渲染/分析可取消；不破坏原素材；提供可复现的样例素材端到端基准记录 |

*P1/P2 延后项（避免首版臃肿）*：说话人分离（Diarization）、多画幅批量派生（16:9 / 9:16 / 1:1 批量队列）、OpenTimelineIO / FCPXML / Premiere XML 导出、多机位同步与团队协作。

---

## 5. P0 实施切片与验收计划

1. **切片 A（Rust 分析与预检引擎）**：新增 `autocut_analyze.rs`，复用 `lapian_analyze.rs` 切点检测，补齐 `ffprobe` 预检、`silencedetect` 与指纹缓存，提供 `autocut_probe_media` / `autocut_analyze` RPC 及 Rust 单元测试（隔离合成测试视频）。
2. **切片 B（Rust 受控剪辑渲染与质检）**：新增 `autocut_render.rs`，实现保留区间 `trim/atrim/concat`、三态字幕导出、取消清理与 `ffprobe` 导出后核验，补齐隔离目录 API 验收测试。
3. **切片 C（工程持久化与前端极简自动剪辑工作台）**：在 `video_projects` 兼容扩展 `autocut` 工程类型，于 `SaiosVideoPage.tsx` 顶栏提供「分镜创作｜自动剪辑」轻量切换，落地极简四步界面（导入→分析建议审查→轻量时间线→质检导出）与 Undo/Redo 单测。
4. **切片 D（对话中枢接入与集中验收）**：把自然语言“帮我自动去静音/粗剪视频”接入既有 Harness 任务与作品卡片；全部无界面验证（`cargo test`、`pnpm build`、`vitest`、`oxlint`、隔离 API 测试）通过后，待用户明确授权「可以控制电脑」再执行真实窗口集中验收。

---

## 6. 实施决策与 P0 切片 A–C 交付记录（2026-11-26）

用户确认按推荐方案直接推进（入口挂在 AI 视频工作室顶部「分镜创作｜自动剪辑」切换并打通作品重开；P0 优先本地 FFmpeg 静音/切点 + 导入 `.srt/.vtt` 字幕联动 + 能力边界诚实展示）。

### 已完成代码清单
- **Rust 本地自动剪辑引擎**（[autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs)）：
  - `probe_media`（`ffprobe` JSON 预检，识别音视频轨、分辨率、帧率、VFR、旋转元数据与异常警告 + 快速内容指纹 `fingerprint_file`）。
  - `analyze_media`（FFmpeg `silencedetect` 静音/停顿检测 + 复用 [lapian_analyze.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/lapian_analyze.rs) `detect_cuts` 镜头切点检测 + 绑定 `(fingerprint, params)` 的 `<dataDir>/autocut_cache/` 原子缓存，素材变动自动失效）。
  - `render_autocut`（`trim/atrim + concat` 非破坏性片段导出、原画幅/16:9/9:16/1:1、无字幕/外挂 `.srt`/烧录字幕、复用 [video_tools.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/video_tools.rs) 进度与取消句柄、失败/取消自动清临时文件、导出后真实 `ffprobe` 解码与时长一致性核验）。
  - `capabilities`（如实汇报 FFmpeg/FFprobe、系统语音服务配置与 JEV 固定版本/边界；[jev.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/jev.rs) 默认回退模型改为显式 `jev-1.14`）。
- **工程持久化与双端 RPC 接入**：
  - [saios_store.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/saios_store.rs) 为 `VideoProjectRecord` 兼容扩展可选字段 `kind` 与 `autocut_state`；
  - [lib.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/lib.rs) 与 [http_bridge.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/http_bridge.rs) 注册 `autocut_capabilities / autocut_probe_media / autocut_analyze / autocut_render`（Tauri 命令走 `spawn_blocking` 不阻塞主线程）。
- **前端纯逻辑与极简自动剪辑工作台**：
  - [autocut-engine.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/core/video/autocut-engine.ts) + [autocut-engine.test.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/core/video/autocut-engine.test.ts)：SRT/VTT 解析、非破坏性保留区间推导、播放头切分、成片字幕时间轴重映射、FR-07 导出前质检（含语音截断风险检查）、FR-06 白名单受控 JSON 脚本执行器、工程序列化与恢复。
  - [AutoCutWorkbench.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/video/AutoCutWorkbench.tsx) 与 [SaiosVideoPage.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/SaiosVideoPage.tsx) / [work-adapters.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/core/works/work-adapters.ts)：落地极简三步界面、试听/逐条或批量采纳建议、Undo/Redo 与工程快照、自动草稿恢复与关窗保护、与「作品」页双向打通重开。

### 无界面自动验证结果
- `pnpm --dir apps/studio build`（`tsc -b && vite build`）：**通过**
- `pnpm --dir apps/studio test:unit`：**40 个文件 / 288 项用例全部通过**
- 变更文件 `oxlint`：**0 errors**
- `cargo test -p yuncai-studio --lib autocut`：**5/5 通过**（含真实本机 FFmpeg 合成 6 秒带静音与场景切换测试片 → 预检 → 静音与切点检测 → 指纹缓存命中 → 片段导出与外挂 `.srt` → `ffprobe` 导出后核验）
- `cargo test -p yuncai-studio --lib jev`、`cargo test -p yuncai-studio --lib lapian_analyze`、`cargo check -p yuncai-studio --bin saios_server`：**全部通过**
- `git diff --check`：**通过**

### 切片 D 增量落地（L1 对话中枢 + 可选语音转写 + 可选 JEV 结构化复核 + 隔离 HTTP 全链路验收）
- **可选语音转写（FR-03）**：[voice.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/voice.rs) 新增 `transcribe_segments_blocking`（请求 `verbose_json` 分段时间码，无分段时诚实标 `estimatedTiming: true`）；[autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs) 新增 `transcribe_media`（FFmpeg 抽单声道 16kHz 音频 → 调用模型中心语音服务 → 清理临时文件），未配置时如实报错不编造文本。
- **可选 JEV 结构化复核（FR-10）**：[autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs) 新增 `jev_review_suggestions`，直接复用 `harness_rs::jev::build_request_body / parse_response` 与 [jev.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/jev.rs) 凭据读取；仅传已提取静音/文本结构化摘要（绝不传原视频/音频），记录请求/返回版本与耗时，未开启或 503/超时一律透明降级为 `source: "fallback"`。
- **L1 对话中枢接入**：[dialogue_agent.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/dialogue_agent.rs) 注册受控审批工具 `create_autocut_project` 与 `looks_like_video_autocut` 意图路由；用户说「把这段视频自动剪辑去静音 / 粗剪」时进入人工确认审批，放行后执行真实 FFmpeg 分析并保存归档为新的 `kind: "autocut"` 工程、重读核验可重开，点击作品卡片直达自动剪辑工作台。
- **隔离 HTTP API 全链路验收**（[autocut-api-acceptance.mjs](file:///d:/software/code/ideas/yuncai/apps/studio/scripts/autocut-api-acceptance.mjs)）：**8/8 通过**（真实 `saios_server.exe` + 隔离临时目录 + FFmpeg 合成测试片 + 127.0.0.1 确定性 Mock STT/JEV，零付费外网请求、零桌面/浏览器控制）。
- **回归检查**：`cargo test --lib autocut` **6/6**、`dialogue_agent` **62/62**、`pnpm build` 通过、`vitest run` **40 文件 / 288 用例** 通过、`oxlint` 0 errors、`git diff --check` 通过。

### 真实窗口集中验收记录（2026-11-27，用户授权「可以控制电脑」后执行）
在隔离临时数据目录（`YZ_DATA_DIR`，不触碰用户个人数据）下，以真实构建的 `apps/studio/dist` + `target/debug/saios_server.exe` + 真实可见 Chromium 窗口（1440×900）跑通全链路 6 项视觉与交互验收，并逐张审阅了全部 9 张实测截图：
1. **首页对话壳与侧栏**：暖纸色底、纯文字会话中性图标占位（零原型 `city-v2.jpg` 回退）、绑定项目与目标作品正确展示。
2. **系统设置页与受控弹窗**：暖纸主题统一、「添加模型服务」Radix Dialog 居中打开与 Esc 关闭正常。
3. **AI 视频工作室（暖纸统一 + 渐进披露）**：原截图中的深蓝霓虹暗卡彻底消除，标题与面板文字清晰；文本脚本、本地视频库与转场高级参数默认折叠；单镜卡片精简为 6 控件，点击 `参数 ▾` 正常展开。
4. **自动剪辑工作台端到端**：选入真实 FFmpeg 合成 6 秒访谈测试片 → `一键分析素材` → 识别静音与镜头切点 → 导入 `.srt` 字幕 → `导出成片 MP4` 并获 `ffprobe 已核验` → `保存` → `返回作品` → 从作品点「继续编辑」自动恢复至「自动剪辑」页签及历史导出记录。
5. **小说创作工作室（暖纸统一 + 默认轻量模式）**：默认 `light` 模式隐藏多余 Tab、左栏四态筛选与底部重复保存按钮，右侧 AI 助手仅留指令框 + `智能续写 / 去 AI 味` + 折叠联动抽屉。
6. **L1 对话中枢审批与直达工作台**：真实键盘输入「请帮我把这段视频自动剪辑去静音」→ 暖纸审批卡渲染 → 点击「确认执行」→ 真实 FFmpeg 分析生成 `访谈原片示范工程 · 自动粗剪` 作品卡 → 点击「打开作品」直达自动剪辑工作台并恢复状态。

**真实窗口实测当场发现并修复的 4 个真实问题**：
- 修复 `LiveWorksPage.tsx` 隐藏保活时从工作室点「返回作品」未自动刷新的问题（新增 `active` 监听重拉）；
- 修复 `LiveDialoguePage.tsx` 同域切换不同作品时 `LiveWorkspaceView` 未重挂消费新 `pageContext` 的问题（按会话 `workspaceSessionKey` 重挂并在离开工作台时卸载）；
- 修复视频分镜与自动剪辑右侧导出面板因 `height: 100%` + `marginTop: auto` 把主导出按钮推到首屏下方的问题（改为 `alignSelf: start; position: sticky; top: 14`）；
- 修复小说工作室顶栏书目 `<select>` 因默认 `width: 100%` 折行的问题（补齐 `width: auto`）。

**最终复验结果**：全链路 6/6 真实窗口验收通过（零未捕获页面错误、零后端 5xx）；`pnpm build` 通过；`vitest run` **40 文件 / 289 用例** 通过；`oxlint` 0 errors；`git diff --check` 通过。

### 剩余验收边界
- 真实付费外部生图/视频模型按需由用户在实际创作中触发（本轮联调仅执行零浪费最小连通性探针）。

---

## 7. 三大工坊精简 + 自动剪辑 P1/P2 + 实网联调记录（2026-11-27）

### 7.1 开发前调研与采用边界（P1/P2 补充）
- **OpenTimelineIO (`.otio`)**：查阅官方 JSON Schema（`Timeline.1` → `Stack.1` → Video/Audio `Track.1` → `Clip.2` → `TimeRange.1` / `RationalTime.1`、`ExternalReference.1`、`Marker.2`）及 GitHub [AcademySoftwareFoundation/OpenTimelineIO](https://github.com/AcademySoftwareFoundation/OpenTimelineIO)（Apache-2.0）。采用纯 Rust JSON 序列化实现标准 `.otio` 导出，不引入 Python/C++ 运行时；诚实标注仅交换轨道、剪辑区间、外部媒体引用和切点/台词标记，不含专业软件专有特效。
- **Premiere Pro / FCP7 XML (`XMEML v5`)**：查阅 Adobe Premiere Pro XML 规范及 [WyattBlue/auto-editor](https://github.com/WyattBlue/auto-editor)（Unlicense）导出结构，严格实现 0-based `<start>`/`<in>` 与 1-based non-inclusive `<end>`/`<out>` 整型帧边界、XML 转义、`file://localhost/` URI 编码及 `<file id="file-1"/>` 复用。
- **说话人标注与离线轮次切分**：优先保留上游 STT `verbose_json` 的 `segment.speaker` 字段以及导入的 WebVTT `<v Speaker>` / SRT `[Speaker]:` / `说话人N：` 标签；无声纹识别模型时提供基于停顿间隔的离线轮次切分（明确标注“仅按停顿分段，非声纹识别”），支持批量改名、筛选与单条调整。

### 7.2 已完成增量清单
1. **三大工坊渐进披露精简与暖纸语义配色统一**：
   - [SaiosComicPage.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/SaiosComicPage.tsx)：顶栏收拢为「项目选择 / 保存 / AI 拆镜 / 更多 ▾」，右栏 sticky 化并将提示词、角色锚点与画风收进折叠抽屉，消除 `#050d20`/`#fff` 等暗色硬编码。
   - [SaiosMusicPage.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/SaiosMusicPage.tsx)：横幅收拢为「保存 / 试听旋律 / 更多 ▾」，左栏曲风/情绪紧凑胶囊化并折叠音色参数，中栏步进音符格全面改用暖纸语义变量，折叠编曲与歌词备注。
   - [SaiosCharacterPage.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/SaiosCharacterPage.tsx)：顶栏收拢 JSON 导入导出与删除到「更多 ▾」，中栏将 5 个跨模块联动按钮收进「跨模块联动 ▾」下拉并折叠原型/服装/画风约束，右栏将「AI 生成立绘 / 生成三视图」就近置于立绘下方并折叠音色标签与本地图库绑定。
2. **自动剪辑 P1/P2 全链路落地**：
   - **说话人支持（P1）**：[voice.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/voice.rs) 与 [autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs) 扩展 `speaker` 字段并写入导出 `.srt`；[autocut-engine.ts](file:///d:/software/code/ideas/yuncai/apps/studio/src/core/video/autocut-engine.ts) 新增 VTT/SRT 说话人解析、`assignHeuristicSpeakersByPause`、`renameTranscriptSpeaker`、`setCueSpeaker`；[AutoCutWorkbench.tsx](file:///d:/software/code/ideas/yuncai/apps/studio/src/saios/pages/video/AutoCutWorkbench.tsx) 接入筛选胶囊、批量改名与单条下拉调整。
   - **多画幅一键批量派生（P1）**：[autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs) 新增 `batch_render_autocut`（`autocut_batch_render` RPC），支持 `16:9 / 9:16 / 1:1` 勾选批量派生、单项故障隔离与逐片 `ffprobe` 核验。
   - **NLE 专业剪辑工程导出（P2）**：[autocut.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/autocut.rs) 新增 `export_timeline_nle`（`autocut_export_timeline` RPC），将标准 `.otio` 与 XMEML v5 `.xml` 写入 `<dataDir>/exports/` 并附带镜头切点与带说话人的台词标记。
   - 双端路由已注册至 [lib.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/lib.rs) 与 [http_bridge.rs](file:///d:/software/code/ideas/yuncai/apps/studio/src-tauri/src/http_bridge.rs)。

### 7.3 实网联调探针结果（零密钥泄露）
针对本机已配置的真实外部服务执行单次最小化实网联调（不修改用户数据，临时音频自动清理）：
- **默认对话服务（`magpie` / `loomy/DeepSeek-V4.1-Flash`）**：**通过**（实网 chat-ping 正常返回，耗时 1637 ms，58 tokens）。
- **备用第三方对话（`第三方ds` / `loongapi.xyz`）**：上游如实返回 `HTTP 401 Invalid token`（需用户在系统设置更新令牌）。
- **在线语音转写 STT（`硅基流动语音` / `FunAudioLLM/SenseVoiceSmall`）**：**通过**（FFmpeg 抽 24.7 KB 16kHz MP3 发送至 `api.siliconflow.cn/v1/audio/transcriptions`，656 ms 返回真实转写文本，且因该模型仅返回纯文本，系统诚实标记 `estimatedTiming: true`）。
- **在线 JEV 决策层（`https://api.typesafe.ai/v1/systemone` / `jev-1.13.0`）**：
  - 首次实网联调暴露协议字段差异（上游返回 `HTTP 422`），核对 `engine/harness/src/jev.rs` 后立即将 `autocut.rs` 的 `choice` 问题字段从 `question/choices` 修正为 TypeSafe SystemOne 规范的 `instructions/criteria`；
  - 修复后复测 **实网通过**：`source: "jev"`、`requestedModel: "jev-1.13.0"`、`returnedModel: "jev-1.13.0"`、`latencyMs: 509 ms`，返回真实结构化判断 `decision: "needs_review", confidence: 0.49`。

### 7.4 无界面与真实窗口验证汇总
- **前端构建与单测**：`pnpm --dir apps/studio build` 通过；`vitest run` **40 文件 / 290 用例** 全部通过；`oxlint` 变更文件 0 errors。
- **Rust 单测**：`cargo test -p yuncai-studio --lib autocut` **7/7 通过**（含真实 FFmpeg 多画幅批导 + `.otio` + Premiere XMEML v5 帧边界验证）；`voice` **12/12 通过**。
- **无界面隔离 HTTP API 验收**（[autocut-api-acceptance.mjs](file:///d:/software/code/ideas/yuncai/apps/studio/scripts/autocut-api-acceptance.mjs)）：**10/10 全部通过**。
- **真实可见 Chromium 窗口验收（4/4 通过，0 页面异常，0 后端 5xx）**：逐张审阅漫画、音乐、角色与自动剪辑 P1/P2 实拍截图，确认暖纸视觉统一、默认收折生效、说话人筛选、多画幅批导与 `.otio`/`.xml` 导出全部正常。
- **Tauri 2 Windows Release 安装包构建**：
  - 预编译 sidecar：`cargo build --release -p harness-rs` 通过；
  - 桌面安装包：`pnpm --dir apps/studio exec tauri build`（exit 0）产出完整 Release 主程序与双格式中文安装器：
    - `target/release/yuncai-studio.exe`
    - `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi`（50.95 MiB）
    - `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe`（44.90 MiB）



