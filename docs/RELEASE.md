# 云章 · 发布手册（v0.1.0）

面向当前主力的 **Tauri 工作室**（`apps/studio`）。旧 egui 原生壳（`apps/desktop`）作为对照保留，
它的打包脚本仍在 `scripts/build-installer.ps1`，但不再随本手册发布。

## 出包

```powershell
cd apps\studio
npx tauri build        # 需要 Node 20+、Rust 1.9x；首次会下载 WiX/NSIS
```

产物（`target\release\`）：

| 文件 | 说明 | 体积 |
| --- | --- | --- |
| `bundle\nsis\云章工作室_0.1.0_x64-setup.exe` | 推荐：向导式安装，无需管理员 | 约 4.7 MB |
| `bundle\msi\云章工作室_0.1.0_x64_zh-CN.msi` | 企业分发（MSI，**需要管理员**） | 约 7.3 MB |
| `yuncai-studio.exe` | 单文件主程序（安装包内嵌同一份） | 约 14.5 MB |

安装目录：`%LOCALAPPDATA%\云章工作室`（**与数据目录 `%LOCALAPPDATA%\云章` 分开**）。
开始菜单快捷方式：`云章工作室`。卸载：Windows 设置 → 应用，或安装目录 `uninstall.exe`。

## 安装 / 卸载（静默）

```powershell
& "target\release\bundle\nsis\云章工作室_0.1.0_x64-setup.exe" /S     # 静默装
& "$env:LOCALAPPDATA\云章工作室\uninstall.exe" /S                     # 静默卸载
```

卸载**不删**数据目录里的历史与资产。

## 功能清单

- **生成**：描述 + 比例 + 尺寸 + 数量（N 张 = N 个任务）→ 真实媒体桥出图；任务队列可取消排队项。
- **修改**：拖放/选图 → 文字改图，保留原图，结果另存为新资产。
- **历史**：SQLite、全库搜索、类型筛选、分页加载、多选批量删除/导出、复用/复制提示词。
- **提示词库**：账号登录后在线搜索 13,000+ 条，分类/分页/缓存。
- **任务（harness）**：自动拉起 harness + 模型网关代理；下单（15 条 / 5 类模板）、队列可移除
  （被移除 run 记 `cancelled`）、实时进度、每轮验收与体检、停止/退出清理。
- **交给 harness 出图**：生成页一键把提示词变成订单，由 harness 调媒体桥出图并验收。
- **设置**：数据目录、图片服务（地址 + 令牌 + **检测**：桥健康/队列积压）、账号。

未接通/依赖外部：真实出图依赖 **媒体桥 + Muse worker 在线**；worker 离线时任务会 pending，
设置里的「检测」会直接说出来。

## 质量

| 检查 | 命令 | 当前结果 |
| --- | --- | --- |
| 工作区测试 | `cargo test --workspace -j 1` | 97 项全绿（**2026-11-14 记录**；2026-11-17 整改后未重跑） |
| 前端构建 | `cd apps/studio && npm run build` | 通过（tsc + vite） |
| 安装包 | `npx tauri build` | NSIS 6.98 MB（2026-11-17 实测；早期记录写 4.7 MB / MSI 7.3 MB） |
| 静默安装 | `setup.exe /S` | 装到 `%LOCALAPPDATA%\云章工作室`，数据目录不受影响 |
| 自检 | `pwsh -File scripts/health-check.ps1` | fail=0（harness 未起时为 warn） |

## 上架与分发须知

- **签名**：正式分发建议对 EXE/MSI 做代码签名（EV/OV），减少 SmartScreen 拦截。
- **生成式 AI 备案**：应用商店上架通常需要企业主体与备案，个人主体存在门槛。
- **隐私**：程序不收集遥测；令牌只存 Windows 凭据管理器；不出站到未知域名。

## 评估层（2026-11-08 起）

「任务」页的「评估」弹窗与 harness 的评估接口配套：

- 套件：basic-v1 / arc-mini-v1 / debug-v2 / tricky-v1 / tricky-v2，支持 ARC JSON 单文件与整个目录导入。
- 每个套件显示最近成绩（上次 X/Y · 中位 Zs · token N）。
- 记录评分快照、历史对比；导出 Markdown 或 JSON 报告。
- 「模型覆盖」：填了模型就按该模型跑套件并只统计该模型。
- 详细状态与数字见 `docs/STATUS-2026-11-08.md`。