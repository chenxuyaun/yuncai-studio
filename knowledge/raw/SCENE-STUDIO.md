# 场景工坊（Scene Studio）

一句话起一座**程序化的 3D 小镇**（默认是受《星夜》启发的夜蓝夜景），再用三栏编辑器调组件、
相机和天空。Web 优先：编辑器只在浏览器里跑，原生首版给说明与 Web 入口。

```
一句话 ──► SceneSpec（zod 校验过的数据）──► 浏览器里的渲染器 ──► 画面 / PNG / JSON
              ▲                                   ▲
        模型只写数据，不写代码            组件目录（代码生成的几何体）
```

## 为什么是「spec 而不是代码」

和动画线（`apps/render`）同一个取舍：**模型只产出经过 schema 校验的数据，绝不产出可执行代码**。
好处是模型写错的代价只有一次重写，而不是让服务器去执行一段来路不明的 JS / shader；
而且同一份 spec 在任何机器上都长出同一座小镇。

## 文件地图

| 文件 | 是什么 |
|---|---|
| `packages/domain/src/scene.ts` | **SceneSpec 契约**（zod）：组件 allowlist、参数范围、调色板、天气、天空流场、上限 |
| `packages/domain/src/scene-parts.ts` | 组件目录：**参数 → 几何零件**（纯数据，不含 three）+ 视觉边界 |
| `packages/domain/src/scene-flow.ts` | 星空流场：位置 + 时间 → 流向（纯数学）、粒子初值与推进、天气映射 |
| `packages/domain/src/scene-edit.ts` | 编辑操作（加/复制/删/改参数/变换/颜色/天空/天气）+ **界面与 schema 共用的字段表** |
| `packages/domain/src/scene-prompt.ts` | 让模型写 spec 的提示词、**能跑的示例**、返修提示词 |
| `packages/domain/src/scene-export.ts` | 导出：JSON 序列化 + 文件名清洗 |
| `apps/server/src/scenes.ts` | `SceneService`：records kind `scenes` 的增删改查（进出都过 zod） |
| `apps/server/src/scene-routes.ts` | `/api/scenes`：列表 / 新建 / 读 / 存 / 删 / **一句话生成** |
| `apps/server/src/engine/scene.ts` | 生成任务的执行器：写 spec → 校验 →（不合规返修一次）→ 存 |
| `apps/mobile/src/scene-studio.tsx` | 编辑器屏幕：三栏布局、顶栏、保存/撤销/导出、生成轮询 |
| `apps/mobile/src/scene-panels.tsx` | 左栏（生成/加组件/组件树）与右栏（属性/天空/天气） |
| `apps/mobile/src/scene-stage.web.tsx` | 画布：WebGLRenderer + OrbitControls + 点选 + 帧循环 |
| `apps/mobile/src/scene-catalog.web.ts` | 组件目录的 three 适配层（材质共享、天空罩、地面、高亮、影响圈） |
| `apps/mobile/src/scene-sky.web.ts` | 星尘粒子层（`THREE.Points` + 代码生成的径向贴图） |
| `apps/mobile/src/scene-*.native.ts(x)` | 原生空壳：**存在的唯一理由是别把 three 打进原生包** |

## 四条不变量（都有测试钉着）

1. **确定性**：场景内容只由 `seed` 决定；渲染器、组件目录、流场里都没有 `Math.random` /
   `Date.now` / `performance.now`。保存后重新打开（连相机一起）能复现同一张画面。
2. **AI 只写数据**：spec 过 `sceneSpecSchema` 才落库；失败**最多返修一次**，还失败就把原因
   写在任务上（界面看得到），不中断主界面。
3. **星尘不是油画笔触**：首版是 `THREE.Points` 粒子沿向量场流动。界面上也这么叫
   （`ss.sky.note`），不假装画了梵高的笔。
4. **有界**：组件 ≤240、粒子 240–1200、参与流场计算的星 ≤48、单帧步长 ≤0.05s、
   DPR ≤2 —— 普通笔记本要能一直跑得动（界面上有实测帧率）。

## 场景内容怎么长出来

- **预设**：`defaultSceneSpec()` 按固定 seed 长出一座 39 个组件的《星夜》小镇（不花额度）。
- **AI**：`POST /api/scenes/generate {brief}` 起一个后台任务（kind `scene`）；执行器让文本模型
  写 spec，**seed 由服务端按任务 id 决定并要求模型原样写回**（模型换种子会被换回来）。

## 验收怎么跑

```bash
# 单测（含 schema 边界、编辑操作、组件目录、流场、提示词、执行器、导出）
node node_modules/tsx/dist/cli.mjs --test tests/scene*.test.ts

# 真浏览器验收（脚本在 .verify/，每个里程碑一份；都跑本机 API + 静态服务，不碰线上）
node .verify/m4-scene/browser-check.mjs   # 编辑器：点选/改参数/增删/撤销/保存重开/窄屏
node .verify/m5-scene/browser-check.mjs   # 星空：在动/暂停冻帧/减少动效/帧率
node .verify/m6-scene/browser-check.mjs   # 生成与导出（模型换成本机假服务）
```

`apps/mobile` 的类型检查**只检查 `.native` 那一份实现**（tsconfig 的 `moduleSuffixes`），
所以两份平台文件的**签名必须逐字一致** —— 飘了编译器不会发现，这是这套拆法的代价。

## 线上那条线的两个坑（2026-10-09 实测）

- **兜底模型是推理模型**（`deepseek-v4-pro-0813`）：一次生成 8000 个输出额度里 **7575 个是
  `reasoningTokens`**，JSON 写一半就被截断（`finishReason: "length"`）。所以读 spec 走
  `scene-parse.ts` 的宽容解析（从最后一个完整元素往回退、补上括号、取第一份过 schema 的），
  而不是直接 `JSON.parse` —— 收下一座 25 个组件的小镇，比「生成失败」有用。
- **网关有配额**：配额打满后所有模型调用回 `quota exceeded`，报错会如实显示在界面上
  （「这次没生成出来：…」）。排查时别把这当成代码 bug。

## 已知边界（没做的）

- 首版星尘是**粒子**，不是笔触；要更像油画得上 shader。
- 天气只作用于天空这一层（云量压暗、风力加速），**不动组件几何** —— 换天气不该改场景内容。
- 原生不提供编辑器（说明 + Web 入口）；也没做多人协作、素材商店、MP4 导出。
- `influence` 影响流场但不影响星星的视觉大小（选中时会画出影响半径的圈，让人看得见这个数）。
