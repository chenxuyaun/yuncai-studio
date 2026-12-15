# 视频体检（技术质检 + 免费局部修复）调研与复用记录（2026-11-30）

> 状态：已实施；无界面验证见 `docs/verify/ACCEPTANCE-video-checkup.md`。本文按
> `.agents/rules/research-and-reuse.md` 的六段结构记录。

## 1. 用户目标与验收

**目标**：剧集工作台在 JEV 内容质检之外，补一层「技术体检」：黑帧、冻帧、重复帧、解码错误、
响度异常；能给出逐条时间区间和修复建议，并对响度归一、剪掉坏段这类免费修复做输出后复检。

**可验证的成功结果**：
- 合成片已知缺陷全部命中，时间误差 ≤0.2s；干净片零误报。
- 响度修复后 integrated loudness 在目标 ±1 LU、true peak ≤ -1 dBTP。
- 剪段修复后时长 = 原时长 - 删除区间 ±0.2s，重扫保留区间不再命中黑/冻帧。
- 全程不调用付费 provider，不读取数据根之外的视频。

## 2. 公开资料结论与来源

**fixslop（同作者 JuneYaooo）的工作流**（README/AGENTS，2026-11-30 阅读）：
- 只读扫描 → 按视频类型和严重度排序的报告 → 每个问题给 2–4 个「按效果排序、写明免费/付费、
  重画几秒」的修复菜单 → 用户选择 → 局部修复 → `verify` 证明保留帧/字幕/音频没变 →
  `blind` 盲评，不明显更好就回滚。
- 修复分级：L0 本地切/保持邻帧、L1 慢放补帧、L2 重构图/调色/SAM 遮罩、L4 局部 AI 重画、
  L5 参考图/首尾帧重生成；付费项先报价、逐次确认，不绑定任何生成服务。
- 4 道门槛防误报：正常 1× 播放能看见、前提成立、不是有意剪辑、另一个新 agent 盲看也能发现。
- 局限（作者自述）：唇形/音色/情绪仍需人耳；太小/遮挡的手脸会漏；OCR 语言覆盖有限；
  报告干净不等于零瑕疵。

**许可结论**：
- `fixslop`：**CC BY-NC-ND 4.0，禁止商用、禁止衍生**。不能把代码、文案、检查清单或修复配方
  复制进云章商业产品，也不能打包/分发它。
- `rea-video`：Apache-2.0，可商用/改造，但需保留许可与 NOTICE；本期不接。
- `rea-toon`：PolyForm Noncommercial 1.0.0，禁止商用；不接。

来源：
- fixslop README / AGENTS / LICENSE（本机 `fixslop/`，CC BY-NC-ND 4.0）
- rea-video README / LICENSE（本机 `rea-video/`，Apache-2.0）
- rea-toon README / LICENSE（本机 `rea-toon/`，PolyForm-Noncommercial-1.0.0）

## 3. GitHub 候选与采用方式

| 候选 | 许可 | 能提供什么 | 结论 |
| --- | --- | --- | --- |
| fixslop | CC BY-NC-ND 4.0 | 体检→菜单→局部修复→校验/盲评的工作流；缺陷分类；修复分级 | **只参考设计，不复制代码/文案**；自研 |
| rea-video | Apache-2.0 | 逐镜制作方式判定、复刻方案、VIDEO.md | 本期不接；后续单独评估（需 NOTICE） |
| rea-toon | PolyForm NC | 短剧拆解、剧本/分镜 | 不接商业产品；仅内部研究参考 |

## 4. 云章已有能力与缺口

**已有（复用）**：
- `video_tools::ffmpeg_path`（`video_tools.rs:446`）：全仓唯一 ffmpeg 发现入口。
- `autocut::{ffprobe_path, probe_media, MediaWarning}`（`autocut.rs:32/65/488`）：
  ffprobe JSON 解析、VFR/旋转/时长/无音轨等媒体告警。
- `autocut::analyze_media`（`autocut.rs:755`）：静音/镜头分析 + 文件指纹缓存。
- `story_video_service::story_detail`（`story_video_service.rs:1787`）：镜头、take、`video_path`。
- `video_tools::renders()`（`video_tools.rs:496`）：进度文件 + `AtomicBool` 取消的句柄模式。
- `LiveStoryVideoPage.tsx:1283-1395`：JEV 报告/修复面板的视觉与交互。
- `write_text_atomic`（`lib.rs:2357`）、`store_lock::FileLock`（`store_lock.rs:133`）。

**缺口（本期补）**：
- 全仓没有 `blackdetect/freezedetect/framemd5/ebur128/loudnorm` 的生产实现。
- 现有 JEV 是内容级（人物/道具/动作/连续性），不查技术瑕疵。
- 没有「体检报告 → 免费修复 → 输出复检」的闭环。

## 5. 决定与理由

**自研 `video_checkup.rs`**，不引入 fixslop：
1. 许可不允许商业集成/衍生；
2. 云章已有 ffmpeg/ffprobe/剧集 take/报告 UI，复制一套 Python 工具反而多一层运行环境；
3. 技术体检的检测项用 FFmpeg 公共滤镜即可，修复用 `loudnorm`/`select` 即可，代码量可控。

**边界**：
- 不复制 fixslop 的代码、文案、检查清单、修复配方；缺陷分类和分级用云章自己的命名。
- 本期只做技术层；手指/脸/文字/口型/跨镜连续性留给第二期接现有 L3 VLM。
- 付费局部重画只导出裁剪片段 + `job.json`/提示词，不自动调用。
- 报告落盘用 JSON sidecar + 索引，不改 `story_video.sqlite` 的 28 张表；输出落 `<data>/videos/checkup/`。

## 6. 验证方法

无界面（授权前）：
- `cargo test -p yuncai-studio --lib video_checkup`：解析器单测 + `lavfi` 合成夹具。
- `npm --prefix apps/studio run test:unit`：报告分组/严重度/修复项逻辑。
- `cargo build -p yuncai-studio --bin saios_server` + `node apps/studio/scripts/video-checkup-api-acceptance.mjs`：
  隔离 `YZ_DATA_DIR`、ffmpeg 合成素材、真实 HTTP RPC，扫→修→复检。
- `node scripts/check-commands.mjs`、`check-new-command-params.mjs`、`check-doc-links.ps1`。

真实窗口/浏览器：等用户明确授权「可以控制电脑」后，再按清单验 tab 入口、扫描进度、修复结果链接。
在此之前不把构建通过写成「已交付」。

## 7. 实施结果（2026-11-30）

- `cargo test -p yuncai-studio --lib video_checkup`：9 passed（解析器 + 区间合并 + take/export 选择 + JEV 汇总）。
- `npm --prefix apps/studio run test:unit`：289 passed（含新 6 项）。
- `node apps/studio/scripts/video-checkup-api-acceptance.mjs`：5/5（扫黑帧 → 响度归一 -14 LUFS → 剪段 2.00s → 复检，fresh server binary）。
- `cargo build --bin saios_server`：exit 0。
- `npm run build`：exit 0。
- 对话入口：命令面板（Ctrl/⌘+K）「给剧集做体检」→ 切到剧集并打开体检 tab。
- 真实窗口：未验（等授权）。
- 已扩展：范围增加「整集成片」（取最新 export），并聚合各镜头已有 JEV 报告；不新增模型调用。
