# 对话中枢无界面验收复现单（2026-11-22）

本文件只列本会话实际跑过的无界面验收。真实窗口、真实付费模型、安装版不在其中。
所有脚本使用 `saios_server` 的 RPC：`POST /api/saios/rpc/<method>`，请求头
`X-Yuncai-Token` 取自 `<数据目录>/saios/.rpc-token`。

## 1. 构建与启动模板

```powershell
$env:CARGO_TARGET_DIR = 'D:\software\code\ideas\yuncai\target-review'
cargo build -p yuncai-studio --bin saios_server

$env:YZ_DATA_DIR = 'D:\software\code\ideas\yuncai\.tmp\<数据目录>'
$env:YC_SAIOS_PORT = '<端口>'
# 需要确定性图片上游时额外设置：
# $env:YZ_FORCE_MOCK = '1'
& 'D:\software\code\ideas\yuncai\target-review\debug\saios_server.exe'
```

- 根目录 `target/` 在沙箱内可能不可写，统一用 `target-review`。
- 每个数据目录只跑一个执行进程；重复启动会报端口占用。
- 历史图片/素材相关脚本需要本机 ffmpeg（经 `YC_FFMPEG` 指定）。
- 图片队列演练必须设置 `YZ_FORCE_MOCK=1`，否则会走真实/未配置的图像渠道。
- 小说审校、选区改写等需要确定性聊天上游的脚本，另起
  `.tmp/round2-chat-upstream.mjs` 或 `.tmp/round26-upstream.mjs`（端口 8788），
  并让数据目录的 `model-providers.json` 指向该地址。

## 2. 脚本与证据

| 脚本 | 数据目录/端口 | 额外条件 | 证明什么 |
|---|---|---|---|
| `.tmp/round2-acceptance.mjs` | `.tmp/round2-data` / 8797 | 无 | A/D/F/H：定位、视频参数、音乐段落、检索筛选 |
| `.tmp/round2-b-acceptance.mjs` | `.tmp/round2-b-data` / 8798 | 假聊天上游 8788 | B：小说续写/改写/大纲与审批 |
| `.tmp/round3-acceptance.mjs` | `.tmp/round3-data` / 8799 | ffmpeg | C/E/G：PNG 导出、漫画分页、角色任务 |
| `.tmp/round4-acceptance.mjs` | `.tmp/round4-data` / 8800 | 预置完成账本 | C：按 job 回填、幂等 |
| `.tmp/round5-acceptance.mjs` | `.tmp/round5-data` / 8801 | ffmpeg、projectId | D/H：图片替换第 2 镜、旧绘制检索 |
| `.tmp/round7-acceptance.mjs` | `.tmp/round7-data` / 8803 | ffmpeg | D/F：镜头渲染 mp4、段落改后导出 WAV |
| `.tmp/round8-acceptance.mjs` | `.tmp/round8-data` / 8804 | 假聊天上游 8788 | B：编辑器选区回传只改选中段 |
| `.tmp/round12-acceptance.mjs` | `.tmp/round12-data` / 8805 | ffmpeg | C：crop + 90° 旋转导出的真实像素 |
| `.tmp/round13-acceptance.mjs` | `.tmp/round13-data` / 8806 | 预置完成账本 | C：一次确认批量回填 |
| `.tmp/round15-acceptance.mjs` | `.tmp/round15-data` / 8807 | ffmpeg | 绘制动画渲染 mp4、项目记忆写入 |
| `.tmp/round16-acceptance.mjs` | `.tmp/round16-data` / 8808 | ffmpeg | 角色卡 → 视频工程交接 |
| `.tmp/round19-acceptance.mjs` | `.tmp/round19-data` / 8810 | ffmpeg、无图像渠道 | 队列失败路径与状态查询 |
| `.tmp/round20-acceptance.mjs` | `.tmp/round20c-data` / 8813 | 无 | 小说第 1 章 → 漫画（含空格章节号） |
| `.tmp/round24-acceptance.mjs` | `.tmp/round24-data` / 8814 | ffmpeg | 已渲染视频替换镜头并重新渲染 |
| `.tmp/round25-acceptance.mjs` | `.tmp/round25b-data` / 8816 | 无 | 漫画「第 2 页第 1 格」对白编辑 |
| `.tmp/round26-acceptance.mjs` | `.tmp/round26-data` / 8817 | 上游 8788 | 小说单章审校空冲突基线 |
| `.tmp/round27-acceptance.mjs` | `.tmp/round27-data` / 8818 | `YZ_FORCE_MOCK=1`、ffmpeg | 入队 → 完成 → 资产落盘 → 回填 |
| `.tmp/round28-acceptance.mjs` | `.tmp/round28b-data` / 8820 | 无 | 检索「第 N 页，每页 M 个」跨页不重复 |
| `.tmp/round33-acceptance.mjs` | `.tmp/round33-data` / 8821 | ffmpeg | 45° 任意角度旋转导出 PNG |
| `.tmp/round35-acceptance.mjs` | `.tmp/round35-data` / 8822 | 上游 8788（冲突版） | 审校冲突→局部修订→复检→确认保存 |

重启恢复证据来自手工 API：数据目录预置 `jobs-ledger.json` 一条「运行中」任务，
启动服务后 `query_job` 返回「失败 / 应用重启，任务被中断 / 来自持久账本」。

## 3. 判定口径

- `artifact_verified`：写入后已从领域存储重读并核验；导出类还核对了文件存在与尺寸。
- `artifact_saved`：已写入但仍有未完成/部分失败项（例如批量回填部分失败）。
- `task_created`：只完成参数入队，结果需按真实 job ID 查询，不能当作已交付。
- 失败/取消/重启：以账本状态为准，不伪造成功结果。

## 4. 仍只能在后续环境验证

1. 真实桌面窗口的入口点击、审批卡、失败恢复、重开与继续编辑——2026-11-22 17:20 已收到
   「可以控制电脑」授权并完成 A/C/D/E/F/G 点验；构建与复现见下节。
2. 真实付费聊天/图像/音视频渠道——需要用户配置渠道与预算；当前真实图生图渠道
   仍返回「尚未接入」。
3. 安装版打包与安装后运行——需要打包环境与授权。

## 5. 真实窗口复现（2026-11-22）

```powershell
# 1) 构建当前源码的桌面调试版（Vite devUrl 需有 dev server，或改用 release 内嵌 dist）
$env:CARGO_TARGET_DIR='D:\software\code\ideas\yuncai\target-review'
cargo build -p yuncai-studio --bin yuncai-studio

# 2) 用隔离数据目录启动（示例已由 .tmp/ui-seed.mjs 写入一个项目 + 六类作品）
$env:YZ_DATA_DIR='D:\software\code\ideas\yuncai\.tmp\ui-verify-data'
$env:YZ_FORCE_MOCK='1'
$env:WEBVIEW2_USER_DATA_FOLDER='D:\software\code\ideas\yuncai\.tmp\webview-ui'
& 'D:\software\code\ideas\yuncai\target-review\debug\yuncai-studio.exe'
```

- 同一应用标识的 WebView2 用户数据目录会被占用；用 `WEBVIEW2_USER_DATA_FOLDER` 指向独立目录，避免与用户已开实例冲突。
- Tauri asset 协议 scope 为 `$LOCALDATA/云章/**` 与 `$LOCALDATA/harness/**`。隔离数据放在工作区 `.tmp` 时，**画布/头像等图片层会显示空白**，但后端导出和文件核验正常；要连图片预览一起验，需把数据根放到 `%LOCALAPPDATA%\云章\...`（仍建议用独立子目录）。
- 桌面进程与 HTTP 后端共用同一数据目录时只能有一个执行进程；窗口验证前先停掉 `saios_server.exe`。
- 窗口点验发现并修复的记录见总完成表第 6 节。
