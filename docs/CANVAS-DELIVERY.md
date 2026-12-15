# 画布交付说明（v1，2026-11-09）

> 参考项目：`explame/canvas/infinite-canvas`（无限画布）与 `explame/canvas/Toonflow-app`（节点编排）。
> 调研记录见 `docs/CANVAS-REFERENCE.md`，方案与逐轮记录见 `docs/CANVAS-PLAN.md`。
> 代码规模：**17 个文件 / 3 999 行**，无第三方画布库。

## 一、做了什么

### 画布与文档

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 无限画布 | 侧栏「画布」 | 单一 `transform` 容器 + CSS 取模网格，滚轮缩放锚定鼠标下世界点 |
| 多画布 | 工具栏「画布列表」 | 列表带 **SVG 缩略图** / 节点数 / 更新时间，新建即落盘并切换 |
| 持久化 | 自动 | `<dataDir>/boards/<名>.json`，400ms 防抖 + 串行写盘；`{yuncaiCanvas:true}` 标记 + 结构校验 |
| 撤销/重做 | `Ctrl+Z` / `Ctrl+Shift+Z` | 历史栈 50 步；拖拽/缩放只在开始时压一次 |

### 节点

| 类型 | 说明 |
| --- | --- |
| 图片 | 资产路径 + 提示词；双击全屏预览；可「生成图片」重绘 |
| 文本 | 双击编辑，导出时自动换行 |
| 提示词 | 可挂到图片节点（`attachedTo`，随图片移动）；可一键出图成新节点 |
| 分组 | `Ctrl+G` 成组 / `Ctrl+Shift+G` 解组，拖动整体移动子节点 |
| 看板 | 导入 harness 轨迹时的任务卡 |

操作：拖拽、Shift 框选、多选对齐（6 向）、等距分布（水平/垂直）、复制粘贴（`Ctrl+C/V`，画布内剪贴板）、
`Del` 删除、方向键微移（Shift ×10）、网格吸附（20px 可关）、右下角缩放、右键菜单、悬浮工具条。

### 连线与导航

- 贝塞尔连线 + **标签**（点击连线编辑）；16px 透明命中层
- 小地图（world→minimap，点击跳转）
- 搜索（`Ctrl+F`，匹配标题/内容/提示词/**harness label**，点结果居中）
- 自动布局（有连线按拓扑分层，无连线 3 列网格）

### 与 harness 的衔接（本项目的重点）

1. **导入轨迹**：读 `/api/runs` 与 `/api/run`，把一条 run 落成「任务节点 + 每轮节点 + 链式连线」，
   节点里是真实证据（`✓/✗ <acceptance_id>(exit=N)`）。
2. **导出任务**：把选中节点写成 `.md`，附 `yaml acceptance`；实测 `harness-rs init` 能解析出 `board-json`。
3. **node labels**：属性面板可直接写 `bench:` / `task:` 等标签，与 harness 账本同一命名空间。

### 出图与导出

- 画布内出图：图片节点按提示词重绘、提示词节点出图并自动连线（走本地媒体桥 8792，**不耗 DeepSeek 配额**）
- 工具栏「桥」状态灯：绿=在线 / 红=不可达 / 灰=未知，含排队数，60s 刷新
- 导出 PNG（Canvas2D 重绘，无 html2canvas）与导出画布 JSON

## 二、验证证据

### 无头 UI 测试：55 项定义、54 项实际执行全过（1 项在条件分支未触发）

`apps/studio/scripts/canvas-ui-test.mjs`（puppeteer-core + 本机 Chrome，headless）：

```powershell
cd apps\studio
npm run build
node node_modules/vite/bin/vite.exe preview --port 5199 --strictPort --host 127.0.0.1
# 另开终端
npm run test:canvas
```

覆盖：菜单建节点、快捷键、小地图、缩放手柄、网格吸附、右键菜单（空白/节点）、
多选工具条与对齐/等距（含非负间隙断言）、复制粘贴、全屏预览与 Esc、搜索定位、
成组/拖动/解组、点击连线、自动布局、属性面板（标题/颜色）、连线标签、
画布面板与新建、缩略图、导出 PNG（拦截 `toBlob` 校验真实位图）、
撤销/重做、桥状态灯、直接下单入口、节点类型图标。

### 其他已验证

- 96 项 Rust 测试全绿（harness 引擎）
- `harness-rs init` 解析画布导出的任务 md（acceptance=board-json）
- 媒体桥 `/health` 200；`scripts/check-bridge.ps1` → **exit 2（worker 离线）**
- 安装包构建成功，桌面端人工验收过 M1/M2（画布页、节点落盘与恢复）

## 三、未完成 / 已知限制

| 项 | 状态 |
| --- | --- |
| **真实出图端到端** | ✅ 已验证（2026-11-10）：画布点「生成图片」→ 90s → 新图片节点 + 自动连线；资产 858,708B WebP |
| 桌面端完整人工验收 | 仅 M1/M2 做过；其余依赖无头测试 + 构建通过 |
| 自动布局 | BFS 分层，不优化连线交叉；有环只保证不卡死 |
| 画布删除 | 不提供物理删除（避免误删素材） |
| 导出 PNG | 不画网格背景；文本超长截断；图片多时串行加载 |

## 四、从参考项目借鉴/放弃

**借鉴**：缩放锚点公式、单一 transform + CSS 网格、`screenToCanvas` 单点收敛、框选存世界坐标、
透明宽命中层连线、400ms 防抖 + 串行写盘、`{marker:true}` 文档标记与结构校验、
节点悬浮工具条、右键菜单、小地图映射、多选工具条、自动布局思路。

**放弃**：antd / zustand / localforage / react-flow / vue-flow / UMD 插件热加载 /
Toonflow 的 DAG 执行（云章的执行走 harness `/api/start`，不照抄它的连线模型）。

## 五、下一步

1. Muse worker 上线后：`pwsh -File scripts/check-bridge.ps1` 应 exit 0，然后在画布点一次「生成图片」完成端到端验收
2. 桌面端人工过一遍：预览/搜索/属性面板/导出 PNG 与 JSON
3. 可选增强：节点图标、连线颜色、等距分布自动扩跨度、连线交叉优化


---

## 六、桌面端 3 分钟自检清单

安装 `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` 后：

1. 侧栏点「画布」→ 应看到空画布 + 工具栏 + 右下小地图（灰）
2. 右键空白 → 「新建文本节点」→ 双击输入文字
3. 选中节点 → 工具栏「属性」→ 改标题、点一个颜色 → 边框变色
4. 工具栏「历史」→ 选一张历史图 → 「加入画布」
5. 拖图片节点右下角手柄 → 尺寸变化且保存后不丢
6. `Ctrl+Z` 撤销一次、`Ctrl+Shift+Z` 重做
7. 工具栏「导出 PNG」→ 选路径 → 打开图片检查排版
8. 工具栏「轨迹」→ 导入一条 run → 应出现任务节点 + 每轮节点
9. 工具栏「下单」→ 无额度时应提示额度/worker 相关错误（不是崩溃）
10. 关闭应用重开 → 画布内容仍在（`%LOCALAPPDATA%\云章\boards\`）

第 7 步之后的「生成图片」需要：本机 Tailscale 已连接（`tailscale status` 有 IP 且 `muse` 为 active）→ `scripts/check-bridge.ps1` exit 0。


