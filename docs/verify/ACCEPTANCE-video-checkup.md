# 视频体检（技术质检 + 免费修复）验收记录

日期：2026-11-30
范围：剧集工作台第 4 个 tab「体检」；后端 `video_checkup` 模块；无界面验证。
状态：**代码已实现 / 无界面验证通过 / 真实窗口未验**（等用户明确授权「可以控制电脑」后再做）。

## 1. 交付内容

- 后端 `apps/studio/src-tauri/src/video_checkup.rs`：
- 检测：解码错误、黑帧、冻帧、重复帧、响度（LUFS/True Peak）、ffprobe 媒体告警。
- 免费修复：`loudnorm`（-14 LUFS / -1 dBTP）、按黑帧/冻帧区间剪段（trim/atrim + concat）。
- 范围：当前镜头 / 全部镜头 / **整集成片**（取 `story_detail.exports` 里最新的本地 MP4）。
- 入口：剧集工作台第 4 个 tab「体检」；对话命令面板（Ctrl/⌘+K）「给剧集做体检」→ 切到剧集并直接打开体检 tab。
- 内容质检聚合：读取各镜头**已有** `latestJevReport`，汇总 blocker/warn；不新增模型调用、不重复收费。
- 内容质检补跑：对「有视频 take、但还没有 JEV 报告」的镜头，按按钮逐个调用现有 L1+L2+L3 深度质检（可能产生模型费用，按钮明确提示）。
- 报告：JSON sidecar + 索引，落 `<data>/video-checkup/`；输出落 `<data>/videos/checkup/`。
  - 任务：`video_checkup_start/job/cancel`，逐镜进度与取消；重启把未完成任务标失败。
  - 路径：只接受剧集 take 路径与数据目录内文件（`scan_file` 做 canonicalize + 前缀校验）。
- Tauri 命令：`video_checkup_capabilities/start/content_summary/job/scan_file/cancel/apply/reports`。
- HTTP RPC：同名 8 条，供浏览器预览与无界面验收。
- 前端：`redesign/VideoCheckupPanel.tsx`、`redesign/video-checkup.ts`、`story-video-api.ts` 类型/方法、
  `LiveStoryVideoPage.tsx` 第 4 个 tab「体检」。
- 调研与许可：`docs/VIDEO-CHECKUP-RESEARCH-2026-11-30.md`。

## 2. 无界面验证结果（2026-11-30）

| 命令 | 结果 |
| --- | --- |
| `cargo test -p yuncai-studio --lib video_checkup` | **9 passed / 0 failed**（解析器 + 区间合并 + take/export 选择 + JEV 汇总） |
| `npm --prefix apps/studio run test:unit` | **289 passed / 0 failed**（含 `video-checkup.test.ts` 6 项） |
| `npm --prefix apps/studio run build` | `tsc -b && vite build` **exit 0** |
| `cargo build -p yuncai-studio --bin saios_server` | **exit 0** |
| `node apps/studio/scripts/video-checkup-api-acceptance.mjs` | **5/5 passed**（fresh server binary） |
| `node scripts/check-new-command-params.mjs` | **6 条契约全部一致** |
| `node scripts/check-commands.mjs` | 前端 111 / 后端 342；唯一未注册项 `heavy` 来自既有 `kernel.bench.test.ts`，与本功能无关 |
| `pwsh -File scripts/check-doc-links.ps1` | 新文档链接未出现在失效列表；脚本因既有未跟踪文档的失效链接 exit 1 |

API 验收实际断言：
1. `video_checkup_capabilities`：ffmpeg/ffprobe 均可用。
2. `video_checkup_scan_file`：合成片（1s 移动 + 0.5s 黑场 + 1s 移动 + 低音量正弦）命中
   `BLACK_FRAMES` 1.0–1.5s（±0.2s），并给出 `trim_black_freeze` 与 `loudnorm` 两个免费修复项。
3. `video_checkup_apply(loudnorm)`：输出可解码，integrated loudness **-14 LUFS**，复检 passed。
4. `video_checkup_apply(trim_black_freeze)`：输出 **2.00s**（原 2.5s 剪掉 0.5s），
   重扫黑帧/冻帧/解码错误均为 0，复检 passed。
5. `video_checkup_reports`：报告能在列表里查到。

补充：整集成片选择（`episode_target_from_detail`）与内容质检聚合（`content_summary_from_detail`）
由 Rust 单测覆盖；`video_checkup_start(scope="episode")` 的任务循环与当前镜头/全部镜头共用同一段代码。

## 3. 已知边界（写进报告/UI，不粉饰）

- **不是字节级无损**：修复会重新编码；保留段做重扫 + 时长 + 可播放校验，不承诺逐帧字节一致。
- **只做技术层**：手指、脸、文字、口型、跨镜连续性不在本期；留给第二期接现有 L3 VLM。
- **重复帧只报告**：不自动删，避免改变节奏。
- **ffprobe 缺失**：降级为 ffmpeg 基础探测，报告标 `PROBE_DEGRADED`，不返回假通过。
- **付费局部重画未接**：只给免费本地修复；付费任务导出是第二期。
- **修复一单一方案**：同一报告应用 `loudnorm` 和 `trim` 都从原片出发；连续叠加需后续做链式计划。
- **真实窗口未验**：tab 入口、扫描进度、修复结果链接还需要在真实窗口点一次。

## 4. 复跑命令

```powershell
cd D:\software\code\ideas\yuncai
cargo test -p yuncai-studio --lib video_checkup
npm --prefix apps/studio run test:unit
cargo build -p yuncai-studio --bin saios_server
node apps/studio/scripts/video-checkup-api-acceptance.mjs
node scripts/check-new-command-params.mjs
```

需要本机 `ffmpeg` 与 `ffprobe` 在 PATH（或 `YC_FFMPEG`/`YC_FFPROBE`）。
脚本使用隔离 `YZ_DATA_DIR` 与临时合成素材，不触碰真实数据、不调用任何付费模型。
