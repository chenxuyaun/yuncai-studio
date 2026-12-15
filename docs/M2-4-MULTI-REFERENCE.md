# M2-4 多参考图：可行性调研（2026-11-16 01:0x）

> 结论先说：**可行，而且比预想的便宜**——火山方舟的图生图接口本来就接受**图片数组**，
> 云章 kernel 的火山路径也已经是 `"image": [data_url]`，只是永远只放一张。真正要动的是
> 「从单选到多选」这条链，以及桥协议要不要跟进。

## 1. 上游到底支持几张

- 火山方舟 `POST /api/v3/images/generations`：`image` 字段是数组，**支持 2–14 张参考图 → 单图输出**
  （[Seedream 5.0 Lite 接入说明](https://raw.githubusercontent.com/henjicc/Henji-AI/2b18e51e52d2f77bf14b43bb425c0782be331593/packages/ai-sdk/docs/model-adaptation/Seedream-5.0-Lite/Seedream-5.0-Lite_%E7%81%AB%E5%B1%B1%E5%BC%95%E6%93%8E.md)、
  [doubao-seedream API 参数表](https://astraflow.ucloud-global.com/docs/modelverse/api_doc/image_api/doubao-seedream)：
  「images：单图或多图输入，最多 14 张」）。
- 官方当前用的 `doubao-seedream-4-5-251128` 同属 seedream 系列，接口形状一致（`image`/`images` 数组）。
- **还没在本机实测**「一次调用传 2 张」——要花真实额度，等你点头再做。

## 2. 现在卡在哪

| 层 | 位置 | 现状 |
| --- | --- | --- |
| kernel 请求结构 | `crates/yz-kernel/src/provider.rs` `ImageJobRequest.source_image: Option<PathBuf>` | **单路径** |
| 火山路径 | 同文件 `:1141` `"image": [data_url]` | 数组里只有一张 |
| 桥路径 | 同文件 `:545`、`:634` 与 `read_source_image()` | 单个 data URI 字符串 |
| 助手执行器 | `assistant/executors.ts` 的 `image.edit` 参数 `sourceImage: string` | 单路径 |
| 面板选图 | `assistant-panel.component.tsx` 的 `pickSourceImage()`、`换参考图` | 单选（`pickImage` 单选对话框） |
| 审计 | 计划的 `args.sourceImage`、step-done 细节 | 单个文件名字符串 |
| Tauri 命令 | `submit_job` 反序列化 `ImageJobRequest` | 随结构一起变 |

## 3. 建议的三步（每一步都能单独验收）

**步骤 A：kernel 兼容扩展（不动助手层也能先自测）**
- `ImageJobRequest` 增 `source_images: Vec<PathBuf>`（`#[serde(default)]`），保留 `source_image`；
  `effective_sources()` 返回两者的合并（旧调用照旧工作）。
- 火山路径把数组拼成多张 data_url；桥路径在有多图时发 `"images": [...]`
  **加性字段**（桥不认就回退单图，协议向后兼容）。
- 单测：旧请求（只有 `source_image`）行为不变；两个来源合并顺序稳定；空列表报清晰错误。
- 体积守卫沿用：**每张**都过 20MB 上限（`ensure_source_image_size`），别把总大小当单张。

**步骤 B：助手层多选**
- 计划参数从 `sourceImage: string` 扩成 `sourceImages: string[]`（保留别名兼容旧快照/旧计划）。
- 面板：选择器允许多选（最多 4 张；与「4 张变体」的 count 区分开，别混淆）；
  缩略图列表可删单张；「换参考图」改成「参考图（N）」+ 编辑。
- 校验：0 张 → incomplete「先选参考图」；>4 张 → 拒绝并说明上限（不静默截断）。
- 审计：记数组（顺序即 prompt 里的「第 1/2 张」），step-done 细节写「引用 2 张」。
- 计划摘要：`引用：a.png、b.png（按此顺序）`，让「谁是谁」可追溯。

**步骤 C：真机验收（要花出图额度）**
- 用两张明显不同的图（比如庭院 + 雪山）要求「把雪山背景换到庭院那张的构图上」，
  看产物是否同时体现两张；再验「只用其中一张」的对照。
- 这一步必须你同意花额度。

## 4. 不建议的做法

- **客户端拼图**（把两张并成一张再喂）：会丢单张细节、也无法解释「哪部分来自哪张」，
  审计里只剩一张合成图，和 M1「引用图显式可审计」的原则冲突。
- **顺序多次编辑**（先改 A 再改 B）：每次都会重编码，掉画质，而且第二次的输入是第一次的产物，
  成本翻倍、可解释性差。

## 5. 还没定的事（等你拍板）

1. 上限取 **4 张**（与「一次生成 4 张变体」对称）还是按上游允许的更多？
2. 多图时 `prompt` 由用户写「第 1 张做主体、第 2 张做背景」，还是让助手生成默认描述？
   （我倾向：默认只写「按顺序引用 N 张」，具体描述交给用户/模型，不替用户编语义。）
3. 旧计划/旧快照里的 `sourceImage` 单值要不要迁成数组（我倾向：读时兼容、写时统一写数组）。

## 6. 进展（2026-11-16 01:1x：步骤 A 已落地）

已实现（`feat(kernel): 多参考图兼容层`）：
- `ImageJobRequest` 增 `source_images: Vec<PathBuf>`；`sources()` **合并** `source_image` 与 `source_images`
  （旧的单图调用行为不变、顺序稳定、重复路径去重）。
- 火山方舟路径：`"image": urls`（数组，按 `sources()` 顺序）。
- 桥主路径 / 桥 v2：`image` 仍发第一张（旧契约不变），多图时**加性**发 `images: [...]`，桥不认就只当单图。
- 每张参考图都过 20MB 上限（`read_source_image`），空文件/空请求给可读中文错误。
- 单测 2 条：合并顺序与去重、两图读成 data URL + 空请求/空文件报错；`cargo test --workspace` 全绿（kernel 66/66）。
- 所有 `ImageJobRequest` 字面量已补字段（studio、desktop、image-generate、image-edit、三个集成测试）。

**还没做**：B（助手层多选与审计）、C（真机花额度验证）；**也没重打包**——安装版 22:48:18 不含这层。

## 7. 工作量估计（只算代码，不含真机额度）

| 步骤 | 改动 | 测试 |
| --- | --- | --- |
| A | kernel struct + 两路 provider + 3 个单测 | `cargo test -p yz-kernel --lib` |
| B | executors/panel/审计 + node 断言 | `node --node-only`、`verify` |
| C | 真机走查 | 需要额度同意 |

A+B 大约是一天内的量级（含自测），C 取决于你什么时候愿意花那 2–4 张图。
