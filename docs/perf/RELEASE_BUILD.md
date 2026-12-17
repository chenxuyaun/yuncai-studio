# Yuncai Studio Release 构建优化与性能采集说明

本文档整理 `yuncai-studio` 在 Windows 上恢复 Release 优化（阶段 C 大函数拆分 + 阶段 F 配置调优）的实测对比、内存采样方法与 `cargo llvm-lines` 分片采集步骤。

> 相关原始数据：
> - 阶段 C 前 `llvm-lines` Top 30：[llvm-lines-phase-c-before.txt](llvm-lines-phase-c-before.txt)
> - 阶段 C 后 `llvm-lines` Top 30：[llvm-lines-phase-c-after.txt](llvm-lines-phase-c-after.txt)

---

## 1. 当前生效配置与前置要求

根目录 [`Cargo.toml`](../../Cargo.toml)：

```toml
[profile.release]
opt-level = "s"
lto = false
codegen-units = 16
strip = true

[profile.release.package.yuncai-studio]
codegen-units = 64
```

- **系统要求**：Windows 虚拟内存（提交上限，Commit Limit）建议 **≥ 32 GB**（当前测试机总提交上限 47.57 GiB，构建前建议保证可用提交余量 ≥ 8 GB）。
- **低内存/高负载构建**：全程设置 `CARGO_BUILD_JOBS=1` 串行编译，避免多个 `rustc` / LLVM 实例并发抢占提交内存导致 `LNK1102` 或 `os error 1455` / LLVM OOM：
  ```powershell
  $env:CARGO_BUILD_JOBS = "1"
  cargo build -p yuncai-studio --release --timings
  # 打包 MSI + NSIS 安装包
  Push-Location apps/studio
  pnpm exec tauri build
  Pop-Location
  ```

---

## 2. F1–F4 实测对比表

测试环境：Windows x64、31.57 GiB 物理内存、47.57 GiB 提交上限、全程 `CARGO_BUILD_JOBS=1`。

| 阶段 | 配置（`[profile.release.package.yuncai-studio]`） | 总耗时 | `yuncai-studio` lib 单元耗时 | `rustc` WorkingSet 峰值 | `rustc` PrivateMem 峰值 | 纯 `cargo` exe 体积 | `tauri build` exe 体积 | MSI 安装包 | NSIS 安装包 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 重构前基线 | `opt-level = 0`（默认 CGU=16，拆函数前） | — | — | — | — | — | 106.15 MiB | 83.79 MiB | 76.32 MiB |
| **F1** | `opt-level = 0`（默认 CGU=16，拆函数后） | 15m 33s* | 111.14s | 1,738.56 MiB (1.70 GiB) | 2,208.84 MiB (2.16 GiB) | 44.77 MiB | 105.45 MiB | 83.39 MiB | 76.04 MiB |
| **F2** | `opt-level = 1` + `codegen-units = 64` | 8m 52s | 523.42s | 1,896.62 MiB (1.85 GiB) | 2,372.20 MiB (2.32 GiB) | 38.18 MiB | — | — | — |
| **F3** | 继承 `opt-level = "s"` + `codegen-units = 64` | 8m 12s | 483.24s | 2,029.05 MiB (1.98 GiB) | 2,363.51 MiB (2.31 GiB) | **30.91 MiB** | — | — | — |
| **F4** | F3 配置下执行 `tauri build`（含前端 + 打包） | 11m 03s（Rust 9m 17s） | — | 2,470.48 MiB (2.41 GiB) | 3,084.23 MiB (3.01 GiB) | — | **91.59 MiB** | **79.59 MiB** | **74.02 MiB** |

> \* 注：F1 为冷编全部 Release 依赖的总耗时（其中 `yuncai-studio` lib 自身为 111.14s）；F2/F3 复用已缓存依赖，仅重编 `yuncai-studio`。

### 体积变化分析

- **纯 Rust 二进制**：`44.77 MiB`（F1）→ `38.18 MiB`（F2，`-14.7%`）→ **`30.91 MiB`**（F3，相对 F1 **`-13.86 MiB / -31.0%`**）。
- **Tauri 打包后 exe**：`106.15 MiB`（重构前）→ **`91.59 MiB`**（F4，**`-14.56 MiB / -13.7%`**）。
- **MSI / NSIS 安装包**：MSI `83.79 → 79.59 MiB`（`-4.20 MiB`），NSIS `76.32 → 74.02 MiB`（`-2.30 MiB`）。
- **安装包 ~65 MiB 体积底盘**：`apps/studio/dist/` 含 732 个前端静态文件共 **64.19 MiB**（主要为已压缩的 WebP/JPG 素材与 `NotoSansCJKsc-VF-subset.woff2` 字体，嵌入 exe 约 60.7 MiB），另含捆绑的 `harness-rs.exe`（4.1 MiB）。已压缩多媒体/字体无法被 MSI/NSIS 二次压缩，后续若需继续压包体，主要空间在前端公共图片与字体按需加载/外置。

---

## 3. Release 构建前内存检查与 5 秒采样方法

### 构建前检查可用物理内存与提交内存余量

```powershell
$os = Get-CimInstance Win32_OperatingSystem
[PSCustomObject]@{
    FreePhysical_GiB = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
    FreeVirtual_GiB  = [math]::Round($os.FreeVirtualMemory / 1MB, 2)
    TotalVirtual_GiB = [math]::Round($os.TotalVirtualMemorySize / 1MB, 2)
} | Format-Table -AutoSize
```

### 构建期间每 5 秒采样 `rustc` 峰值内存并落日志

```powershell
$env:CARGO_BUILD_JOBS = "1"
$log = "release-mem-sample.log"
$proc = Start-Process -FilePath "cargo" `
    -ArgumentList @("build", "-p", "yuncai-studio", "--release", "--timings") `
    -NoNewWindow -PassThru `
    -RedirectStandardOutput "release-stdout.log" `
    -RedirectStandardError "release-stderr.log"

$maxWs = [int64]0
$maxPriv = [int64]0
while (-not $proc.HasExited) {
    $procs = @(Get-Process rustc -ErrorAction SilentlyContinue)
    $wsMax = 0; $privMax = 0
    if ($procs.Count -gt 0) {
        $wsMax = [int64](($procs | Measure-Object WorkingSet64 -Maximum).Maximum)
        $privMax = [int64](($procs | Measure-Object PrivateMemorySize64 -Maximum).Maximum)
        if ($wsMax -gt $maxWs) { $maxWs = $wsMax }
        if ($privMax -gt $maxPriv) { $maxPriv = $privMax }
    }
    $freeCommitGiB = [math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory / 1MB, 2)
    ("{0} | rustc={1} | max_WS={2:N1} MiB | max_Priv={3:N1} MiB | free_commit={4:N2} GiB" -f `
        (Get-Date -Format "HH:mm:ss"), $procs.Count, ($wsMax / 1MB), ($privMax / 1MB), $freeCommitGiB) |
        Add-Content -Path $log -Encoding utf8
    Start-Sleep -Seconds 5
}
$proc.WaitForExit()
Write-Host ("ExitCode={0} PeakWS={1:N2} MiB PeakPriv={2:N2} MiB" -f $proc.ExitCode, ($maxWs / 1MB), ($maxPriv / 1MB))
```

单个编译单元耗时可从 Cargo 生成的 `target/cargo-timings/cargo-timing-*.html` 内 `const UNIT_DATA = [...];` 解析得到。

---

## 4. `cargo llvm-lines` 分片（Per-CGU）采集命令

在低剩余提交内存的 Windows 机器上，直接运行 `cargo llvm-lines -p yuncai-studio --lib` 会因强制将整个 crate 合并输出为单个 IR 模块而触发 `rustc-LLVM ERROR: out of memory`。改用 **64 分片 CGU 串行生成 `.rcgu.ll`，再汇总传入 `cargo llvm-lines`** 可稳定完成采集：

```powershell
# 前置：cargo install cargo-llvm-lines
$env:CARGO_BUILD_JOBS = "1"
$env:CARGO_PROFILE_DEV_DEBUG = "0"
$env:CARGO_INCREMENTAL = "0"

# 1. 清理旧的 .ll 文件，避免混入历史分片
Remove-Item -Force -ErrorAction SilentlyContinue "target\debug\deps\yuncai_studio_lib*.ll"

# 2. 按 64 个 CGU 串行发射未优化 LLVM IR（与 cargo-llvm-lines 口径一致）
cargo rustc -p yuncai-studio --lib -- `
    --emit=llvm-ir `
    -Cno-prepopulate-passes `
    -Cpasses=name-anon-globals `
    -C codegen-units=64

# 3. 逐个通过 -f 传给 cargo llvm-lines 汇总（注意不是单次 --files 数组）
$llFiles = Get-ChildItem "target\debug\deps\yuncai_studio_lib*.ll"
$fileArgs = @()
foreach ($f in $llFiles) { $fileArgs += @("-f", $f.FullName) }

cargo llvm-lines @fileArgs | Select-Object -First 30
```

### 阶段 C 拆分前后 `llvm-lines` 关键对比

- **全 Crate 总 IR 行数**：`2,619,260 → 2,621,731`（+0.09%，纯拆函数不删逻辑；Top 10 由 `yuncai_studio_lib::run` 的 `generate_handler!` 宏闭包与 `serde_json` / `core` / `tauri` 单态化主导）。
- **手写业务单函数自身 IR 峰值**（排除 `run` 与 `http_bridge::dispatch_rpc`）：从 **`5,655` 行**（`dialogue_video::try_submit_chat_video`）降至 **`2,414` 行**（`lapian_analyze::analyze`），**下降 57.3%**，这是恢复 `opt-level = "s"` 且不再 OOM 的关键原因。
