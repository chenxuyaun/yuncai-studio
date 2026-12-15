---
type: problem
status: solved
priority: p1
area: build
tech: [rust, tauri]
tags: [示例, 踩坑]
created: 2026-11-11
solved: 2026-11-11
related: ["[[主题地图]]"]
---

> 示例笔记，看完可删。注意「复发信号」这一节——它才是这条记录一年后还有用的原因。

## 现象

`pnpm tauri dev` 开着的时候另开一个终端跑 `cargo test --workspace`，
测试进程大面积失败，报 `os error 1455`（页面文件太小，无法完成操作）。
单独跑 `cargo test` 一切正常。

## 环境

- 分支 / 提交：main
- 壳或模块：workspace 全量（`apps/studio` + `crates/*`）
- 平台：Windows 11 · Node 20+
- 复现命令：终端 A `pnpm tauri dev`，终端 B `cargo test --workspace`

## 复现步骤

1. `cd apps/studio && pnpm tauri dev`，等窗口起来
2. 另开终端在仓库根跑 `cargo test --workspace`
3. 几分钟后链接阶段失败，`os error 1455`

## 已排除的可能

- [x] 不是测试代码问题：同样的测试在 dev 关掉后全绿
- [x] 不是磁盘空间：C 盘剩余充足
- [x] 不是 Rust 版本：与工具链无关，换 stable 同样复现

## 根因

`tauri dev` 常驻 WebView2 与增量构建进程，加上 workspace 全量并行链接的峰值内存，
一起超过 Windows 默认页面文件能提供的提交上限。链接器拿不到内存就报 1455。
换句话说：不是代码错，是**同时占了两份峰值内存**。

## 解决方案

跑测试前先停 dev：

```bash
# 停掉 tauri dev 后再跑，并顺带把并行度压到 1
cargo test --workspace -j 1
```

改动文件：无（纯操作约束，已写进 `README.md` 的注意事项）

## 复发信号

看到任何一个，别查代码，先看有没有别的重进程在跑：

- `os error 1455` / `LNK1102`（out of memory）
- 链接阶段忽然变慢十倍后失败
- `pnpm tauri dev` 和 `cargo test` 出现在同一个小时里

## 关联

- 正式文档：`README.md`（「注意」段）
- 相关笔记：[[主题地图]]
