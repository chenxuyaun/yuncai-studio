# 拉片 P3 回归验收记录（2026-11-13）

- 任务：t4（P3 拉片体验增强回归验收：编辑 / 排序 / 缩放断言 + 文档归档）
- 执行：lapian-qa2（AgentTeams `yuncai-lapian-p3`）
- 依赖结果：t1 可编辑字段（已交付）、t2 时间线滚轮缩放（已交付）、t3 表头排序（已交付）
- 范围：`apps/studio/scripts/regression.mjs`（新增 P3 断言 + 浏览器 §8.8）、
  `apps/studio/src/pages/LapianPage.tsx`（回归缝补 `setZoom` / `zoom`）、
  `apps/studio/src/components/lapian/lapian-timeline.component.tsx` 与
  `lapian-timeline.anchor.ts`（t6 修复：向光标缩放的锚定算式）、
  `docs/LAPIAN.md`（§六验证、§七把三项移出未完成清单）、本文件
- 硬约束：本轮是纯前端拉片，无任何外部 URL —— 未触碰媒体桥（`127.0.0.1:8792`）与网关
  （`127.0.0.1:8402`），也没有 routify 之类代理替换；所有断言跑在真实生产源码上（node 24
  原生 TS 剥离 + `module.register` resolve 钩子把 `./api`/`../api` 重定向到脚本本地 mock，
  不触网、不起 Tauri）。

## 一、结论速览

| 交付项 | node 侧（真实生产源码 + mock Tauri） | 浏览器交互级（vite preview + Chrome） |
| --- | --- | --- |
| ① 可编辑字段：改值 + 字段来源 auto→reviewed + 落盘往返 | ✅ 8/8 PASS | ⛔ 环境限制未跑（需普通终端） |
| ② 表头排序：三态 / 场内排序 / 空值末尾 / 稳定 / 分组保留 / 搜索+筛选叠加 | ✅ 11/11 PASS | ⛔ 同上（17 条浏览器断言已写好） |
| ③ 滚轮缩放：clamp 4..240、与 +/- 同口径、preventDefault 范围 | ✅ 6/6 PASS（**锚定算式**：t6 把 `anchorScrollLeft` 抽成 `.ts`，node 可 import 同一份实现；clamp/preventDefault 是 DOM 行为，仍只由浏览器 wheel 断言验） | ⛔ 同上 |
| 回归缝扩展（`updateShot*` 既有 + 新增 `setZoom` / `zoom`） | ✅ 由 `tsc --noEmit` 编译面锁住 | ⛔ 浏览器侧「缝就位」断言未执行 |

**node 侧本次实跑 100 项 = 96 PASS / 0 FAIL / 4 SKIP**。SKIP 全部是 ffmpeg 造片/取帧
（沙箱禁 piped-stdio spawn），**SKIP 不算通过**。浏览器段（含本轮新增 17 条 P3 断言）
在本沙箱起不来，**node PASS ≠ 浏览器 E2E 通过**，见 §四。

## 二、命令与证据（沙箱内实跑）

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `npm --prefix apps/studio run lint` | **exit 0** | `Found 79 warnings and 0 errors`（oxlint，199 files / 116 rules）；改动文件 `regression.mjs` / `LapianPage.tsx` 没有新增告警 |
| `cd apps/studio && npx tsc --noEmit -p tsconfig.app.json` | **exit 0** | 无输出（`lapian-timeline.component.tsx` 的轮子监听与 `LapianPage` 的缝扩展都过类型检查） |
| `cd apps/studio && node scripts/regression.mjs --node-only` | **exit 0** | `共 100 项，通过 96，失败 0，环境跳过 4`；P3 25 条全 PASS（明细见 §五，含 t6 新增的 6 条锚定算式断言） |
| `cd apps/studio && node scripts/regression.mjs`（全量，含浏览器段） | **exit 1（环境限制）** | puppeteer 启动 Chrome：`errno: -4048, code: 'EPERM', syscall: 'spawn'`；浏览器段一条都没执行 |
| `cd apps/studio && npm run verify` | **exit 1（环境限制）** | 复用已在跑的 harness 后「起预览：http://127.0.0.1:5199」→ `预览没起来（60 秒超时）` |
| `node -e "spawnSync(node,['-e','0'])"` 探测 | 环境证据 | `{"status":null,"error":"EPERM","errno":-4048,"signal":null}` —— 沙箱禁 piped-stdio 子进程 |

节点侧断言全部 import 真实源码模块：
`lib/lapian/use-lapian.hook.ts`（`applyShotText/applyShotLines/applyShotAnalysis/applyShotExtra`
—— 卡片 UI 与回归缝共用的同一函数）、`lib/lapian/derive.ts`
（`nextSort/sortShots/sortKeyOf/shotSearchText/lapianTableGroups`）、
`lib/lapian/store.ts`（`saveProject/loadProject`）、`lib/lapian/demo-data.ts`（演示数据）。
**没有在测试里重写一套排序/编辑规则。**

## 三、环境归因（实测，非推测）

1. **沙箱禁 piped-stdio 子进程**：`spawnSync(process.execPath, ['-e','0'], {encoding:'utf8'})`
   → `status=null / error.code=EPERM / errno=-4048`（stdio `inherit`/`ignore` 才可）。后果：
   - `puppeteer-core` 起 Chrome 走 piped stdio → 全量 `regression.mjs` 浏览器段、`npm run verify` 的测试子进程都起不来；
   - ffmpeg 造片/切镜取帧用 `spawnSync` 读 stderr → `runLapianChain` 4 条如实 SKIP。
2. **vite preview 在本沙箱起不来**：`npm run verify` 60s 超时（vite 配置加载阶段内部
   `execFile` 也是 piped）。与上一批 `ACCEPTANCE-2026-11-13.md` §四同因，非代码问题。
3. **`npm run build` 的 tsbuildinfo 写入 ACL 怪癖**（TS5033）：本批继续不跑 build，
   前端门禁按团队约定用 `lint + tsc --noEmit -p tsconfig.app.json`。

## 四、未覆盖清单（必须在普通终端补跑，不得视为已通过）

- **浏览器交互级 17 条 P3 断言**（`regression.mjs` §8.8）：真实点表头三态与行序、真实派发
  `wheel` 断言 clamp 4..240 与 `preventDefault` 范围、**S=0 / S>0（横向滚到中段）±1 格
  wheel 后光标处时间漂移 < 0.5px**（T2-ANCHOR-01 修复的浏览器侧验证；t8 起自带前提断言：
  先用回归缝换 ≥600s 长数据 + `setZoom(24)`，显式断言 `scrollWidth − clientWidth > 0`——
  早先 §8.7 写进 localStorage 的 6 秒回归片会让时间线窄到不可滚，S>0 两条会假失败）、
  编辑后镜头卡 `data-lapian-source=reviewed` 黑字、演示态编辑转项目态。补跑方式：
  `npm run verify`（自动挑端口起 preview + harness 并跑 regression），或手动
  `vite preview` 后 `node scripts/regression.mjs <base>`。
- **真实编辑交互**：Enter 提交 / Esc 取消 / 失焦提交、800ms 防抖计时、卸载 flush ——
  需要真实浏览器与 Tauri 文件 IO，node 侧只锁了纯函数与 store 往返。
- **编辑后跨页面持久化的真实浏览器往返**：浏览器预览没有 Tauri 文件 IO，`readText/writeText`
  回落 localStorage —— §8.8 第 11–13 条就用这条回落做 `saveNow → 刷新页面 → 读回` 往返；
  **桌面版经 `project.json` 的真实文件落盘**与「关掉应用再打开」仍需桌面版/普通终端手工确认。
  node 侧已用 mock 后端锁住 store `saveProject → loadProject` 契约。
- **ffmpeg 造片/取帧 4 条 SKIP** 与「同卡可见」浏览器断言：需 ffmpeg 可用且非 piped-stdio 限制的环境。
- **`npm run build`**：受 tsbuildinfo ACL 影响，本批不跑（上一批已记录）。

## 五、断言明细

### 5.1 node 侧（25 条，全部 PASS）

**① 可编辑字段（8 条）**

1. 基础字段改值 + 该字段来源 `reviewed`（灰字→黑字）——`applyShotText(size)`。
2. 只标被编辑的字段来源（不整镜连带），整镜复核标记不变。
3. 纯函数不改入参（原数据仍是旧值）。
4. 台词按行改值 + `lines` 来源 `reviewed`——`applyShotLines`。
5. 分析六维改值 + 该项来源 `reviewed`（其余维度不动）——`applyShotAnalysis`。
6. extra 改值 + `reviewed=true`（自动值 `auto` 留档）——`applyShotExtra`。
7. 编辑值 + 字段来源 `reviewed` 经 `saveProject → loadProject` 往返不丢。
8. 缩放偏好随项目往返（`prefs.zoom = 36`）。

**② 表头排序（11 条）**

9. 表头三态：无 → asc → desc → 无；换列从 asc 重来（`nextSort`）。
10. 镜号 asc/desc 按数值有序且行数不变。
11. 不排序＝原镜序；排序不改入参。
12. 文本列按中文排序（拼音：特写 < 中景）。
13. 空值（空串 / `—` / `待看图复核`）恒排末尾，asc 与 desc 一致。
14. 相等键保持原镜序（稳定排序）。
15. 场分组保留 + 场内排序，镜头不跨场（`lapianTableGroups`）。
16. 场次筛选只出该场（其它场连组都不出）。
17. 搜索 + 排序叠加：结果全命中搜索口径，空场丢弃。
18. 搜索无命中时不渲染空组。
19. 排序/筛选不改原 `data.shots` 顺序（**导出仍按原镜序的前提**）。

**③ 向光标缩放的锚定算式（6 条，t6 修复 T2-ANCHOR-01）**
实现：`lapian-timeline.anchor.ts` 的 `anchorScrollLeft(anchor, zoom) =
max(0, time × zoom − (offset − scrollLeft))`。断言直接 import 该 `.ts`（node 24 原生 TS
剥离），与组件 layout effect 用的是同一份实现。

20. S=0（未横向滚动）：24→36 px/s 放大一格后光标处时间漂移 **0.000px**（< 0.5px）。
21. S=1000（横向滚到中段）：offset=1500 → 62.5s，放大一格后漂移 **0.000px**（< 0.5px/格）。
22. 缩小一格（24→16）在目标滚动量非负时同样锚住（targets 非负的两组漂移 < 0.5px）。
23. 目标滚动量为负（最左端）：夹 0，且漂移量**精确等于 −target**（物理下限，不假装锚住）。
24. 防回退：旧写法（漏扣 S）同参数实测漂 1000px（光标处 62.5s → 34.72s）；新写法 0。
25. 算式边界：最左端夹 0 / 中段精确值 1750。

> 导出（CSV 精简/完整、Markdown）不受表头排序影响：t3 的实现只把排序作用在
> `lapianTableGroups` 的返回副本上，导出读原 `data.shots`；本文件第 19 条锁住「原数组顺序
> 不被排序改写」这个前提，表头提示文案也已写明「导出仍按原镜序（只跟随场次筛选与字段模式）」。

### 5.2 浏览器侧（17 条，已写入 §8.8，本环境未执行）

1. 回归缝暴露编辑/缩放 action（`updateShot*` / `setZoom` / `zoom` / `saveNow`）。
2. 编辑：字段值改掉 + 来源 `reviewed`（真实 hook action）。
3. 编辑：演示态编辑转项目态（`markRealChange` 已触发，`status()==="project"`）。
4. 编辑：镜头卡该字段 `data-lapian-source="reviewed"` 且显示新值（灰→黑）。
5. 排序：点表头升序（指示器 `asc` + `aria-sort=ascending` + 场内镜号升序 + 分组保留）。
6. 排序：再点降序（`desc` + `aria-sort=descending` + 场内镜号降序）。
7. 排序：第三下取消（`none` + `aria-sort=none` + 回到原镜序）。
8. 缩放：时间线容器内 `wheel` 被 `preventDefault`，页面其余区域不拦。
9. 缩放：连续滚轮放大 clamp 到上限 240（一格 100px ≈ ×1.5，与 `+/-` 同口径）。
10. 缩放：连续滚轮缩小 clamp 到下限 4。
11. 持久化：`saveNow()` 后保存状态 chip 不报失败。
12. 持久化：刷新页面后编辑值与字段来源 `reviewed` 仍在（浏览器预览 `readText/writeText`
    回落 localStorage，与桌面版 `project.json` 是同一份 store 契约）。
13. 持久化：刷新后缩放偏好恢复为最后一次滚轮值（4）。
14. **锚定（t6，T2-ANCHOR-01）**：S=0（未横向滚动）时把时间线滚到最左端，记录光标处时间
    （`(clientX − 内容左边缘) / zoom`），在同一 `clientX` 派发 **1 格放大**（`deltaY=-100`，
    24→36），等 React 提交后按新的 offset/zoom 反算时间 —— **漂移 < 0.5px**。
15. **锚定（t6）**：先把缩放设回 24，把时间线**横向滚到中段**（`scrollLeft = 可滚动量 × 0.5`，
    断言 `scrollLeft > 0`），同法派发 **1 格放大** —— 漂移仍 **< 0.5px**（旧写法会漂 S 像素）。
    **前提：数据需足够长以产生横向滚动**（锚定块开头用回归缝换 ≥600s 长数据 + 显式
    `setZoom(24)`，见第 17 条）；`scrollable` 也会写进 detail。
16. **锚定（t6）**：S>0 中段派发 **1 格缩小**（`deltaY=+100`，24→16）—— 同样 < 0.5px
    （判定条件同样带 `scrollable > 0`，前提同第 17 条）。
17. **锚定前提（t8 新增，执行在 14–16 之前）**：锚定块开头用回归缝
    `replaceData({...data, meta:{...data.meta, totalDuration: max(600,…), featureDuration: max(600,…)}})`
    换一份 ≥600s 的长数据（镜头/场次/台词不动，时间线宽度取 `totalDuration`），再
    `setZoom(24)`，显式断言 **`scrollWidth − clientWidth > 0`**，detail 带
    `totalDuration / scrollWidth / clientWidth / scrollable`。为什么必须：§8.7 把 6 秒回归片
    `replaceData` 进 localStorage，§8.8 刷新后读到的可能就是它 —— `max(640, 6×24)=640px`
    比 1440 视口下的容器还窄，`scrollLeft` 恒 0，S>0 的两条会**假失败**（t7 finding）。
    这条前提**失败即失败**（不降级成 SKIP），这样数据前提出问题时会当场报出来；
    S>0 两条断言的判定条件里也带 `scrollable > 0`，双重防静默假通过。

> 这 4 条是本轮补的浏览器级断言（t6 三条锚定 + t8 一条前提），与 §5.1 的 node 算式断言互补：
> node 锁公式，浏览器锁「真实 DOM 里 getBoundingClientRect / scrollLeft / layout effect」的联动
> 与数据前提。**本沙箱未执行**（piped-stdio spawn EPERM 起不了 Chrome），需普通终端
> `npm run verify` 或 `vite preview` + `node scripts/regression.mjs <base>` 补跑，不得当作已通过。

## 六、本轮改了什么（可回滚点）

- `apps/studio/scripts/regression.mjs`
  - 新增 `runLapianP3Checks()`（25 条 node 断言）并在 node-only 汇总前调用；其中 6 条是
    t6 的锚定算式断言（import `lapian-timeline.anchor.ts` 的真实实现）。
  - 新增 §8.8 浏览器段（17 条）：真点表头、真派发 `wheel`（组件挂的是非 passive 原生监听）、
    锚定前提（长数据 + `scrollable>0`）与 S=0 / S>0 中段的向光标锚定漂移、编辑经回归缝转发
    真实 hook action、`saveNow` 后刷新页面读回同一项目。
- `apps/studio/src/pages/LapianPage.tsx`：回归缝补 `setZoom: store.setZoom` 与
  `zoom: () => store.zoom`（缝只转发真实 action，不引入第二套实现；URL 不带
  `lapian-e2e` 时缝不存在）。
- `apps/studio/src/components/lapian/lapian-timeline.component.tsx`（t6 修复 T2-ANCHOR-01）：
  锚点除 `time` / `offset` 外**再记缩放前的 `el.scrollLeft`**，layout effect 改为
  `el.scrollLeft = anchorScrollLeft(anchor, zoom)` =
  `max(0, time × zoom − (offset − scrollLeft))`；旧写法漏扣 scrollLeft，横向滚过之后光标处
  时间会整体漂 S 像素（S=1000 时 62.5s → 34.72s）。六轨 / 播放头 / 跳镜 / `preventDefault`
  范围未改。
- `apps/studio/src/components/lapian/lapian-timeline.anchor.ts`（t6 新增）：只放 `ZoomAnchor`
  与 `anchorScrollLeft` 两个导出 —— 抽成 `.ts` 是因为 node 不能 import 带 JSX 的 `.tsx`，
  这样 node 回归与组件用的是**同一份**公式，不在测试里重写一套规则。
- `docs/LAPIAN.md`：§六补 P3 回归证据与缝 action 清单（node 25 条 / 浏览器 17 条）；
  §七把「可编辑字段 / 表头排序 / 滚轮缩放」三项移出未完成清单，滚轮缩放那条补上锚定算式、
  修复说明与断言出处（含「需要 ≥600s 长数据 + 显式 zoom 才能产生横向滚动」的前提），
  写清导出仍按原镜序；只保留「单文件 HTML 导出」暂缓及其恢复条件。
- 本文件。

**t6 修复记录（t5 审查 findings）**：T2-ANCHOR-01（medium：向光标缩放的 scrollLeft 还原
漏扣当前滚动量）、DOC-ANCHOR-01（low：修好之前「光标下的时间点不动」这句不成立）。
两项都在本轮修掉，文档保留原表述并补上断言证据；断言分两层（node 公式 / 浏览器 DOM 联动）。

**t8 修复记录（t7 复审 finding）**：锚定浏览器断言隐含「时间线可横向滚动」，但 §8.7 把 6 秒
回归片 `replaceData` 进 localStorage、§8.8 刷新后加载它 —— `max(640, 6×24)=640px` 比 1440
视口下的容器还窄，`scrollLeft` 恒 0，S>0 两条会假失败（断言对前序数据的依赖，不是产品缺陷）。
修法：锚定块开头先用回归缝换 ≥600s 长数据（`totalDuration`/`featureDuration` 一起改）再
`setZoom(24)`，并显式断言 `scrollWidth − clientWidth > 0`（detail 带
`totalDuration/scrollWidth/clientWidth/scrollable`）；S>0 两条的判定条件也带 `scrollable > 0`。
前提断言失败即失败，不降级为 SKIP。`anchorScrollLeft` 公式与 timeline 组件未改（t7 已复审通过）。

**没有伪造通过**：浏览器段与 ffmpeg 链没跑就是没跑，表格里一律标 ⛔/SKIP，需普通终端补跑。
