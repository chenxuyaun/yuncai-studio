#!/usr/bin/env node
/**
 * 静态检查（范围收窄、结论确定）：**本轮新增/改名的命令**的参数名契约。
 *
 * 为什么单独写一个而不塞进 check-commands.mjs：
 * 那个脚本只查命令名（文本比对很可靠）。参数名要做"snake_case ↔ camelCase"推断，
 * 一旦去猜泛型、嵌套对象、展开运算符，就容易产生假阳性 —— 之前已经踩过一次。
 *
 * 所以这里只核对我改过的 6 个命令，映射关系是一张**人工核实过的事实表**：
 *   - Tauri v2 默认把前端 camelCase 参数映射到 Rust 的 snake_case 形参；
 *     全仓没有 `#[tauri::command(rename_all = "snake_case")]` 的例外。
 *   - `state: tauri::State<...>` / `app: tauri::AppHandle` 是注入参数，不算契约。
 *
 * 用法：node scripts/check-new-command-params.mjs
 * 退出码：0 = 事实表里每条都能在源码里找到；1 = 有对不上（运行时会静默失效）。
 *
 * 这不是测试，也不新增测试；只是一段确定性的文本核对。
 */

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const ROOT = resolve(process.argv[1], "../..");
const LIB = join(ROOT, "apps/studio/src-tauri/src/lib.rs");
const TS = [
  join(ROOT, "apps/studio/src/lib/api-video.ts"),
  join(ROOT, "apps/studio/src/lib/api-provider-mode.ts"),
  join(ROOT, "apps/studio/src/lib/api-resources.ts"),
];

/** 人工核实过的契约：命令 → Rust 形参 / 前端 key。 */
const CONTRACT = [
  { cmd: "render_video", rustParams: ["plan", "render_id"], frontKeys: ["plan", "renderId"] },
  { cmd: "cancel_render", rustParams: ["render_id"], frontKeys: ["renderId"] },
  { cmd: "render_progress", rustParams: ["render_id"], frontKeys: ["renderId"] },
  { cmd: "set_provider_mode", rustParams: ["mode"], frontKeys: ["mode"] },
  { cmd: "resource_fetch_text", rustParams: ["relative"], frontKeys: ["relative"] },
  { cmd: "resource_fetch_image", rustParams: ["relative"], frontKeys: ["relative"] },
];

const lib = await readFile(LIB, "utf8");
const front = (await Promise.all(TS.map((f) => readFile(f, "utf8")))).join("\n");

/** 从 lib.rs 里截出一个命令函数的签名（到第一个 `->` 或 `{` 为止，够读形参）。 */
function signatureOf(cmd) {
  const re = new RegExp(`fn\\s+${cmd}\\s*\\(([^)]*)\\)`, "s");
  const m = re.exec(lib);
  return m ? m[1] : null;
}

const failures = [];
for (const row of CONTRACT) {
  const sig = signatureOf(row.cmd);
  if (sig === null) {
    failures.push(`${row.cmd}: lib.rs 里找不到函数定义`);
    continue;
  }
  // 形参 = 每行 `<name>:` 里非注入的名字
  const params = [...sig.matchAll(/([a-z_][a-z_0-9]*)\s*:/g)]
    .map((m) => m[1])
    .filter((n) => n !== "state" && n !== "app");
  for (const p of row.rustParams) {
    if (!params.includes(p)) failures.push(`${row.cmd}: Rust 缺形参 "${p}"（实际 ${params.join(",")}）`);
  }
  // 前端 key：在该命令的 invoke 调用里找 `{ ... }` 里的 `key:`
  // 前端 key：在该命令的 invoke 调用里找 `{ ... }` 的内容。
  // 注意 ES6 **简写属性**：`{ renderId }` / `{ plan, renderId }` 没有冒号，
  // 只认 `key:` 会把它们全漏掉（我第一版就漏了，属假阳性，已修）。
  const callRe = new RegExp(`invoke(?:<[^>]*>)?\\(\\s*"${row.cmd}"\\s*,\\s*\\{([^}]*)\\}`, "s");
  const call = callRe.exec(front);
  if (!call) {
    failures.push(`${row.cmd}: 前端找不到带对象参数的 invoke 调用`);
    continue;
  }
  const body = call[1].replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const keys = new Set();
  // ① `key:` 形式（含 `key: value ?? null`）
  for (const m of body.matchAll(/([A-Za-z_][A-Za-z_0-9]*)\s*:/g)) keys.add(m[1]);
  // ② 简写 `{ renderId }` / `{ plan, renderId }`：按逗号切，纯标识符即 key
  for (const part of body.split(",")) {
    const token = part.trim();
    if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(token)) keys.add(token);
  }
  for (const k of row.frontKeys) {
    if (!keys.has(k)) failures.push(`${row.cmd}: 前端缺 key "${k}"（实际 ${[...keys].join(",")}）`);
  }
  const shown = [...keys];
  console.log(`  ${row.cmd}: Rust[${params.join(", ")}] ↔ 前端[${shown.join(", ")}]  ✓`);
}

console.log(`\n核对 ${CONTRACT.length} 条命令的参数契约`);
if (failures.length > 0) {
  console.log(`✗ ${failures.length} 条不一致：`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("✓ 全部一致（camelCase ↔ snake_case 约定成立）");
