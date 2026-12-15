#!/usr/bin/env node
/**
 * 静态检查：前端 `invoke("名字")` ↔ 后端 `generate_handler![…]` 注册名单是否对得上。
 *
 * 为什么需要：Tauri 的 `invoke("foo")` 在命令没注册时**不是编译错误**，
 * 而是运行时直接 reject（"command foo not found"）。这类问题只有跑到那一步才发现。
 * 这个脚本用源码文本比对，能在不构建的前提下提前暴露。
 *
 * 用法：node scripts/check-commands.mjs [--json]
 * 退出码：0 = 一致；1 = 有前端调用了但没注册的命令。
 */

import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const ROOT = resolve(process.argv[1], "../..");
const SRC = join(ROOT, "apps/studio/src");
const RUST = join(ROOT, "apps/studio/src-tauri/src");
const json = process.argv.includes("--json");

async function walk(dir, exts) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, exts)));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

/** 前端：把 invoke("x") / invoke<T>("x") 里的名字收集起来。 */
async function frontendCommands() {
  const files = await walk(SRC, [".ts", ".tsx"]);
  const names = new Map(); // name → 出现文件
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/invoke(?:<[^>]*>)?\(\s*"([a-z_0-9]+)"/g)) {
      const name = match[1];
      if (!names.has(name)) names.set(name, new Set());
      names.get(name).add(file.slice(ROOT.length + 1).replaceAll("\\", "/"));
    }
  }
  return names;
}

/** 后端：解析 generate_handler![…] 里的条目（支持 `mod::fn` 形式）。 */
async function registeredCommands() {
  const text = await readFile(join(RUST, "lib.rs"), "utf8");
  const start = text.indexOf("generate_handler![");
  if (start < 0) throw new Error("lib.rs 里找不到 generate_handler!");
  const end = text.indexOf("])", start);
  const body = text.slice(start, end < 0 ? undefined : end);
  const set = new Set();
  for (const rawLine of body.split("\n")) {
    const line = rawLine.replace(/\/\/.*$/, "").trim().replace(/,$/, "");
    if (!/^[A-Za-z_0-9:]+$/.test(line)) continue;
    if (line === "tauri::generate_handler") continue;
    set.add(line.split("::").pop());
  }
  return set;
}

const front = await frontendCommands();
const back = await registeredCommands();

const missing = [...front.keys()].filter((name) => !back.has(name)).sort();
const unused = [...back].filter((name) => !front.has(name)).sort();

if (json) {
  console.log(JSON.stringify({ front: front.size, back: back.size, missing, unused }, null, 2));
} else {
  console.log(`前端 invoke：${front.size} 个；后端注册：${back.size} 个`);
  if (missing.length === 0) {
    console.log("✓ 前端调用的命令全部已注册");
  } else {
    console.log(`✗ 有 ${missing.length} 个命令没有注册（运行时会 reject）：`);
    for (const name of missing) {
      console.log(`  - ${name}  ← ${[...(front.get(name) ?? [])].join(", ")}`);
    }
  }
  if (unused.length > 0) {
    console.log(`（另有 ${unused.length} 个已注册但前端没用到：${unused.join(", ")}）`);
  }
}

process.exit(missing.length === 0 ? 0 : 1);
