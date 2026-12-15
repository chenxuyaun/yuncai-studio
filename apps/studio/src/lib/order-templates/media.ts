/**
 * 「云章出图」分类的任务模板（完整正文，可直接下单）。
 *
 * 可信侧分工（与 harnessDraft.ts 同源）：出图由 Tauri 命令 bridge_generate 执行，
 * 媒体桥地址来自本机配置，凭据由 Rust 保存在 Windows 凭据管理器；
 * 执行者只验收工作区产物，订单里没有任何凭据读取步骤。
 * 引擎侧 engine/harness/templates/05-yuncai-image.json 与本文件内容一致，
 * 由 Rust 回归测试锁死（见 src-tauri/src/provider.rs 的模板守卫）。
 */
import type { OrderTemplate } from "./types";

export const MEDIA_TEMPLATES: OrderTemplate[] = [
  {
    id: "image-single",
    category: "云章出图",
    title: "用本机媒体桥出一张图",
    summary: "可信侧 bridge_generate 出图落盘 out.webp + 元数据，执行者只验收产物（≥ 10000 字节）。",
    body: `# 用本机媒体桥出一张图

## 目标
由云章可信侧受控调用生成一张「雨后徽州天井」的写实照片风格图片，保存为工作区根目录的 out.webp，并确保文件可用。

## 分工与安全
- 出图由云章可信侧受控调用（Tauri 命令 bridge_generate）执行：媒体桥地址来自本机配置，凭据由 Rust 保存在 Windows 凭据管理器，不会进入订单或你的上下文。
- 你不需要也不得读取任何凭据文件、不得自行调用媒体桥、不得把任何凭据打印或写进输出/日志/文件。
- 受控调用未完成时如实报告（例如媒体桥 worker 离线、生成超时），不要用假图占位。

## 产物规格（受控调用负责产出）
1. 提示词：雨后徽州老宅天井，青石板反光，马头墙有水痕，傍晚侧光，写实摄影，24mm，浅景深；不要文字、水印、多人。
2. 尺寸 1536x1024，一张，写到 out.webp（覆盖旧文件）。
3. out.meta.txt 记录本次 prompt 与字节数。

## 你要做的（只验收）
1. 核对 out.webp 存在且不小于 10000 字节，是真实图片而非占位。
2. 核对 out.meta.txt 存在、记录了 prompt 与字节数，且字节数与 out.webp 实际一致。
3. 产物缺失或无效时，如实报告受控调用未完成，不要伪造图片，也不要绕过受控调用自行生成。

## 验收标准
\`\`\`yaml acceptance
- id: out-webp
  kind: artifact
  path: out.webp
  min_bytes: 10000
- id: meta
  kind: artifact
  path: out.meta.txt
  min_bytes: 40
\`\`\`
`,
  },
  {
    id: "image-batch",
    category: "云章出图",
    title: "媒体桥批量出两张图",
    summary: "可信侧出两张同主题不同构图 + manifest，执行者只验收（各 ≥ 10000 字节）。",
    body: `# 媒体桥批量出两张图

## 目标
由云章可信侧受控调用为同一主题出两张不同构图的图，落到 images/ 下，并写一份 manifest 记录每张图的来源。

## 分工与安全
- 出图由云章可信侧受控调用（Tauri 命令 bridge_generate，逐张调用）执行：媒体桥地址来自本机配置，凭据由 Rust 保存在 Windows 凭据管理器，不会进入订单或你的上下文。
- 你不需要也不得读取任何凭据文件、不得自行调用媒体桥、不得把任何凭据打印或写进输出/日志/文件。
- 受控调用未完成时如实报告失败，不要用占位图。

## 产物规格（受控调用负责产出）
1. 主题：冬日清晨的书房，木质书桌、摊开的书、窗上薄雾、暖色台灯。
2. 两张图分别强调「俯拍全景」和「靠窗特写」；同一主题、不同构图，尺寸 1536x1024。
3. 存为 images/01.webp 与 images/02.webp。
4. images/manifest.json：数组，每项含 file、prompt、bytes、created_at。

## 你要做的（只验收）
1. 核对两张图都存在且各不小于 10000 字节，是真实图片而非占位。
2. 核对 images/manifest.json 存在、可解析，逐项 file/bytes 与实际文件一致。
3. 产物缺失或无效时，如实报告受控调用未完成，不要伪造图片，也不要绕过受控调用自行生成。

## 验收标准
\`\`\`yaml acceptance
- id: image-1
  kind: artifact
  path: images/01.webp
  min_bytes: 10000
- id: image-2
  kind: artifact
  path: images/02.webp
  min_bytes: 10000
- id: manifest
  kind: artifact
  path: images/manifest.json
  min_bytes: 150
\`\`\`
`,
  },
  {
    id: "image-cover",
    category: "云章出图",
    title: "按指定尺寸出封面图",
    summary: "可信侧出 1536x1024 封面 + 元数据 JSON，执行者只验收（图片 ≥ 10000 字节、元数据可解析）。",
    body: `# 按指定尺寸出封面图

## 目标
由云章可信侧受控调用生成一张 1536x1024 的横版封面，保存到 out/cover.webp，并把尺寸与字节数写进 out/cover.meta.json。

## 分工与安全
- 出图由云章可信侧受控调用（Tauri 命令 bridge_generate）执行：媒体桥地址来自本机配置，凭据由 Rust 保存在 Windows 凭据管理器，不会进入订单或你的上下文。
- 你不需要也不得读取任何凭据文件、不得自行调用媒体桥、不得把任何凭据打印或写进输出/日志/文件。
- 受控调用未完成时如实报告真实原因，不要伪造结果。

## 产物规格（受控调用负责产出）
1. 提示词：东方庭院夜景，月洞门、竹影、石灯笼暖光，电影感构图，留出上方标题安全区，无文字无水印。
2. 尺寸 1536x1024，写到 out/cover.webp。
3. out/cover.meta.json：prompt、requested_size、bytes、format、created_at；format 如实记录实际格式（WebP 为 RIFF....WEBP；若上游返回 PNG 也如实记录）。

## 你要做的（只验收）
1. 核对 out/cover.webp 存在且大于 10000 字节，是真实图片。
2. 核对 out/cover.meta.json 可解析，bytes 与实际文件一致，prompt/requested_size 齐全。
3. 产物缺失或无效时，如实报告受控调用未完成，不要伪造图片，也不要绕过受控调用自行生成。

## 验收标准
\`\`\`yaml acceptance
- id: cover
  kind: artifact
  path: out/cover.webp
  min_bytes: 10000
- id: cover-meta
  kind: artifact
  path: out/cover.meta.json
  min_bytes: 160
- id: meta-json
  kind: command
  cmd: powershell -NoProfile -Command $raw=Get-Content -Raw -Encoding UTF8 'out/cover.meta.json'; $m=ConvertFrom-Json -InputObject $raw; if(-not $m.bytes -or -not $m.prompt){exit 1}
  expect_exit: 0
\`\`\`
`,
  },
];
