/**
 * 把云章的「画面描述 + 完整当前轮状态」拼成一张交给 harness 执行的订单。
 *
 * 分工（2026-11-13，令牌收进可信侧）：
 * - 出图由云章可信侧的受控调用（Tauri 命令 `bridge_generate`）执行：
 *   媒体桥地址来自本机配置，令牌由 Rust 保存在 Windows 凭据管理器，
 *   绝不进入订单、模型上下文、工具输出或事件日志。
 * - Harness（执行者）只负责验收留账：核对受控调用写进工作区的产物。
 *   旧版让执行者读本地凭据文件再自行调桥，秘密会漏进执行记录 —— 该路径已废除，
 *   订单里不再有任何凭据读取步骤。
 *
 * 完整交接（t9）：订单带上提示词 / 比例 / 长边 / 数量 / 引用图清单。
 * 引用图在下单后由云章复制进工作区 `inputs/`，源→工作区映射记在 `inputs/provenance.json`；
 * 改图任务因此带上实际引用图，执行者与受控调用都能核对输入。
 */
import { workspaceInputName, type AssetRef, type StudioHandoff } from "./asset-ref";

/** 按比例与长边推像素尺寸（长边 = 较长那一边的像素数）。 */
function sizeFromRatio(ratio: string, longEdge: number): string {
  const edge = Number.isFinite(longEdge) && longEdge > 0 ? Math.round(longEdge) : 1024;
  const [w, h] = ratio.split(":").map((part) => Number(part));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return `${edge}x${edge}`;
  }
  if (w >= h) return `${edge}x${Math.max(1, Math.round((edge * h) / w))}`;
  return `${Math.max(1, Math.round((edge * w) / h))}x${edge}`;
}

/** 输入清单：列出每张引用图的工作区落点与源路径，供执行者核对。 */
function inputManifest(refs: AssetRef[]): string[] {
  if (refs.length === 0) {
    return ["输入图：无（文生图）。"];
  }
  const lines = [
    "输入图（下单后由云章复制进工作区 `inputs/`，源→工作区映射见 `inputs/provenance.json`）：",
  ];
  refs.forEach((ref, index) => {
    lines.push(`- \`inputs/${workspaceInputName(index, ref)}\` ← ${ref.name}（源：${ref.path}）`);
  });
  return lines;
}

export function imageOrderGoal(input: StudioHandoff): string {
  const text = input.prompt.trim();
  const short = text.slice(0, 40);
  const size = sizeFromRatio(input.ratio, input.longEdge);
  const count = Number.isFinite(input.count) && input.count > 0 ? Math.round(input.count) : 1;
  const longEdge = Number.isFinite(input.longEdge) && input.longEdge > 0 ? Math.round(input.longEdge) : 1024;
  const isEdit = input.refs.length > 0;
  return [
    `# 云章出图：${short}`,
    "",
    "这一单的出图由云章可信侧受控调用（Tauri 命令 `bridge_generate`）执行：",
    "媒体桥地址来自本机配置，令牌由 Rust 保存在 Windows 凭据管理器，不会进入订单或你的上下文。",
    "你不需要也不得读取任何凭据文件、不得自行调用媒体桥、不得把任何凭据打印或写进输出/日志/文件。",
    "",
    "受控调用会把生成的图片写进工作区 `out.webp`，并在 `out.txt` 写一行说明",
    `（\`size=${size} bytes=<图片字节数>\`）。你负责验收产物：`,
    "",
    `提示词：${text}`,
    `比例：${input.ratio} · 长边：${longEdge}px · 尺寸：${size} · 数量：${count}`,
    isEdit
      ? `任务类型：改图（带 ${input.refs.length} 张引用图，受控调用按引用图做图生图）`
      : "任务类型：文生图",
    "",
    ...inputManifest(input.refs),
    "",
    "验收要求：",
    "1. `out.webp` 存在且是真实图片（非空、不是占位图）；",
    "2. `out.txt` 存在且记录了尺寸与字节数；",
    "3. 产物缺失或无效时，如实报告受控调用未完成（例如媒体桥 worker 离线、生成超时），",
    "   不要伪造图片，也不要绕过受控调用自行生成。",
    "",
    "```yaml acceptance",
    "- id: A1",
    "  kind: artifact",
    "  path: out.webp",
    "  min_bytes: 10000",
    "- id: A2",
    "  kind: artifact",
    "  path: out.txt",
    "  min_bytes: 5",
    "```",
    "",
  ].join("\n");
}