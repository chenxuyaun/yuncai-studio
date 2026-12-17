# 云章 CI 质量门禁与只降不升棘轮设计（CI_GATES）

> 状态：设计草案（阶段 G，仅文档，未改代码）  
> 基线分支：`refactor/dialogue-agent-split`（已完成阶段 H 的 Clippy 门禁与 `--test-threads=2`）  
> 关联文档：[CRATE_SPLIT.md](./CRATE_SPLIT.md)、[RELEASE_BUILD.md](./perf/RELEASE_BUILD.md)

---

## 1. 现状和问题

### 1.1 当前 CI 流水线盘点（`.github/workflows/ci.yml`，85 行）

目前 CI 在 `push` / `pull_request` 到 `main` 时运行两个 job：

| Job | Runner | 已覆盖检查 | 现状缺口 |
|---|---|---|---|
| `frontend` | `ubuntu-latest`（Node 22 + pnpm 10） | `pnpm install --frozen-lockfile` → `tsc -b` → `pnpm lint`（`oxlint` 1.90.0）→ `vitest run` → `vite build` | `oxlint` 仅拦 error 不拦 warning；`vite build` 无任何 bundle 体积阈值 |
| `rust` | `windows-latest`（Rust stable + `choco install ffmpeg`） | 前端构建 → `cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib -- --test-threads=2`（616 passed / 11 ignored）→ `egui` 依赖守卫 → `harness-rs --no-default-features` → `cargo clippy ... -- -D warnings` → `check` 两个辅助二进制 | 全部 Rust 检查压在慢且贵的 Windows runner；无 `cargo-deny` 依赖/许可证/漏洞审计；无 `gitleaks` 密钥扫描；其余 6 个 workspace crate 未接入 workspace lints |

### 1.2 六大现状基线与痛点（均为当前代码实测值）

#### 1. `oxlint` 存在 128 条未受控警告（无棘轮）

配置文件：`apps/studio/.oxlintrc.json`（`plugins: ["react", "typescript", "oxc"]`，`react/rules-of-hooks: error`，`react/only-export-components: warn`）。  
当前运行 `pnpm --dir apps/studio exec oxlint` 实测：**128 warnings / 0 errors**：

| 规则名 | 当前条数 | 性质 |
|---|---:|---|
| `react(set-state-in-effect)` | 44 | React 19 渲染副作用风险 |
| `eslint(no-unused-vars)` | 24 | 死变量 / 遗漏清理 |
| `react(only-export-components)` | 21 | Vite Fast Refresh 边界 |
| `react-hooks(exhaustive-deps)` | 13 | Hook 依赖缺失风险 |
| `react(immutability)` | 12 | 渲染期可变状态风险 |
| `react(refs)` | 9 | 渲染期读写 ref |
| `react(preserve-manual-memoization)` | 2 | 手工 memo 失效 |
| `eslint(no-useless-escape)` | 1 | 多余转义 |
| `oxc(const-comparisons)` | 1 | 常量比较 |
| `react(no-did-update-set-state)` | 1 | 生命周期告警 |
| **合计** | **128** | **当前 CI 不设上限，增至 300 仍会绿灯通过** |

#### 2. `cargo clippy -D warnings` 已上线，但仍有 9 项高存量 allow（418 条）待分批清零

当前配置位于根目录 `Cargo.toml`（`[workspace.lints.clippy]`，`all = { level = "warn", priority = -1 }`）与 `clippy.toml`（`too-many-arguments-threshold = 12`），已在 4 个核心 crate 挂载 `[lints] workspace = true`（`crates/yz-kernel`、`crates/yz-story-video`、`engine/harness`、`apps/studio/src-tauri`），并有 2 处带 `reason` 的函数级 `#[expect(clippy::too_many_arguments)]`（`story_video_update_shot`、`saios_dialogue_stream_start`，待 [COMMAND_TABLE.md](./COMMAND_TABLE.md) 收敛）。

当前仍暂设 `allow` 的 9 种 lint（2026-12-17 实测基线）：

| Clippy Lint | 基线条数 | 推荐清理方式 |
|---|---:|---|
| `collapsible_if` | **319** | `cargo clippy --fix` 自动修复为主（见第 2.2 节专项手册） |
| `needless_borrow` | **44** | `cargo clippy --fix` 自动修复为主（见第 2.2 节专项手册） |
| `cloned_ref_to_slice_refs` | 11 | 手工/半自动替换 `std::slice::from_ref` |
| `type_complexity` | 9 | 提取类型别名 |
| `manual_clamp` | 8 | 核对 NaN / 边界后改 `.clamp()` |
| `result_large_err` | 8 | `Box<Err>` 缩减 `Result` 栈体积 |
| `unnecessary_unwrap` | 7 | 改为 `if let` / `let ... else` |
| `field_reassign_with_default` | 6 | 改为结构体字面量 + `..Default::default()` |
| `needless_return` | 6 | 去掉尾随 `return` |
| **合计** | **418** | 另：其余 6 个辅助 workspace crate 尚未挂 `[lints] workspace = true` |

#### 3. 缺少 `cargo-deny` 依赖供应链审计

根目录无 `deny.toml`。当前对依赖的唯一自动校验是 `ci.yml:72-76` 针对 `eframe|egui` 的单条 PowerShell `cargo tree` 正则；许可证漂移（如误引 GPL/AGPL 传染性 crate）、RustSec CVE 安全公告、同一 crate 多版本膨胀（直接推高编译内存与安装包体积）、非 crates.io 未知源均无自动门禁。

#### 4. 缺少 `gitleaks` 密钥防泄漏门禁

仓库处理多类高敏凭据（Volc Ark / DeepSeek / Muse2API API Key、邮箱授权码、`pc-token.txt`、本地 `.rpc-token`），但当前仅依赖 `.gitignore` 忽略 `.env` 和 `pc-token.txt`。一旦开发者在代码、测试或文档中误提交真实 Key，CI 不会阻断。

#### 5. 前端 Bundle 体积已超阈值且无预算门禁

实测当前 `apps/studio/dist/assets/`（Vite 8.3.6，以下统一采用与 Vite 输出一致的十进制 kB，`1 kB = 1000 B`）：

| 资产类别 | 文件数 | 原始体积（Raw） | Gzip 体积 | 当前最大单项 |
|---|---:|---:|---:|---|
| JS chunks | 29 | **3,865.64 kB** | **1,158.26 kB** | `index-BW2kDc9H.js`：**2,951.09 kB**（gzip **854.23 kB**） |
| 次大 JS chunks | — | — | — | `pptxgen.es` 368.44 kB（gzip 123.27 kB）、`SaiosToolkitPage` 147.02 kB（45.91 kB）、`SaiosDialoguePage` 76.99 kB（23.30 kB） |
| CSS | 2 | **340.82 kB** | ~54 kB | `index-*.css`：327.03 kB |
| 静态图片 | 12 | **4,966.92 kB** | — | `style-xhs-magazine` 729.0 kB、`style-knowledge-flat` 633.2 kB、`style-minimal-arch` 619.6 kB（全部为 JPG） |
| **合计** | **43** | **9,173.38 kB** | — | 主入口 JS 已近 Vite 500 kB 建议值的 **6 倍**，且 `vite.config.ts` 未配置 `manualChunks` |

#### 6. 领域 crate 未在 Linux Runner 上做快速跨平台校验

核查 `Cargo.toml` 依赖后确认，仓库中已有 3 个核心 crate **无需任何改动即可在 Linux 编译**：
- `crates/yz-kernel/Cargo.toml`：`windows-sys` 已隔离在 `[target.'cfg(windows)'.dependencies]`，且 `egui` 为默认关闭的可选 feature；
- `crates/yz-story-video/Cargo.toml`：全部为跨平台依赖（`rusqlite/bundled`, `ureq`, `serde`, `sha2`, `chrono`, `uuid`）；
- `engine/harness/Cargo.toml`：仅依赖 `serde`、`serde_json`、`ureq`（含 `--no-default-features`）。

但目前 CI 全部在 `windows-latest` 上执行，既拖慢 PR 反馈，也无法提前暴露无意引入的 Windows 专属路径/API 泄露（直接影响 [CRATE_SPLIT.md](./CRATE_SPLIT.md) 的跨平台约束）。

---

## 2. 目标设计

### 2.1 `oxlint` "只降不升"棘轮

已核实当前安装的 `oxlint` v1.90.0 原生支持 `--max-warnings=INT` 与 `--deny-warnings`：

- 在 `apps/studio/package.json` 中拆分两条脚本：
  - `"lint": "oxlint"`（本地开发自由查看全部告警）；
  - `"lint:ci": "oxlint --max-warnings=128"`（CI 门禁脚本，数值随清理只降不升）。
- 在 `.github/workflows/ci.yml` 的 `frontend` job 将 `pnpm --dir apps/studio lint` 改为 `pnpm --dir apps/studio lint:ci`。
- **棘轮下调节奏**：
  1. 先清零机械无副作用类（`eslint(no-unused-vars)` 24 + `eslint(no-useless-escape)` 1 + `oxc(const-comparisons)` 1 → 上限降至 **102**）；
  2. 再清 `react(only-export-components)`（21，将辅助常量/工具函数移至独立模块 → 上限降至 **81**）；
  3. 分批治理 React 19 状态/副作用规则（`set-state-in-effect` 44、`exhaustive-deps` 13、`immutability` 12、`refs` 9 等），每批合并同步下调 `--max-warnings`；
  4. 归零后切换为 `oxlint --deny-warnings`。

### 2.2 `cargo clippy -D warnings` 棘轮与 `collapsible_if` / `needless_borrow` 清理手册

现有 CI 门禁命令保持不变：
```powershell
cargo clippy -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests -- -D warnings
```

#### 专项操作手册：`cargo clippy --fix` 清理 `needless_borrow`（44 条）与 `collapsible_if`（319 条）

两项清理必须**分开执行、分别提交**，且**绝对不混入任何业务代码或功能改动**。建议先做 `needless_borrow`（44 条，影响面小、练手验证流程），再做 `collapsible_if`（319 条，改动面大、涉及大量缩进变更）。

##### 批次 1：清理 `needless_borrow`（44 条）

1. **前置检查**：确认 `git status -s` 工作区干净；本机内存受限时始终设置 `$env:CARGO_BUILD_JOBS = "1"`。
2. **解除 allow**：在根目录 `Cargo.toml` 的 `[workspace.lints.clippy]` 中删除 `needless_borrow = "allow"` 这一行。
3. **自动修复**：
   ```powershell
   $env:CARGO_BUILD_JOBS = "1"
   cargo clippy --fix -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests --allow-dirty --allow-staged
   ```
4. **验证与处理残留**：
   ```powershell
   cargo clippy -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests -- -D warnings
   ```
   若极少数位于宏或复杂生命周期处未被 `--fix` 自动修复，按编译器提示手工去掉多余 `&`；切勿加回 crate 级 `allow`。
5. **格式化与行为核验**：
   ```powershell
   cargo fmt --all
   git diff --stat
   cargo check -p harness-rs --lib --no-default-features
   cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib -- --test-threads=2
   ```
   确认测试数保持 **616 passed / 11 ignored**（零减少、零新增 ignore）。
6. **独立提交**：
   ```powershell
   git commit -m "refactor(clippy): fix needless_borrow across workspace and remove allow"
   ```

##### 批次 2：清理 `collapsible_if`（319 条）

> **特别注意（Edition 差异）**：`yz-kernel`、`yz-story-video`、`yuncai-studio` 均继承 `edition = "2024"`（原生支持 `if let ... && ...` 链式折叠），而 `engine/harness/Cargo.toml` 当前为 `edition = "2021"`。`cargo clippy --fix` 会按各 crate 实际 edition 决定是否折叠 `if let`；如某处因 `#[cfg(...)]` 属性或内嵌注释无法机械折叠，保留极少量局部 `#[expect(clippy::collapsible_if, reason = "...")]`，不要强行扭曲可读性。

1. **解除 allow**：在根目录 `Cargo.toml` 的 `[workspace.lints.clippy]` 中删除 `collapsible_if = "allow"`。
2. **自动修复**：
   ```powershell
   $env:CARGO_BUILD_JOBS = "1"
   cargo clippy --fix -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests --allow-dirty --allow-staged
   ```
3. **复核残留与人工抽查**：
   ```powershell
   cargo clippy -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests -- -D warnings
   ```
   - 手工修复未自动命中的少量条目；
   - 使用 `git diff -w` 抽检关键路径（特别是 `dialogue_agent/write_tools/`、`run_lifecycle.rs`、`nle/`），确认条件求值顺序（`&&` 短路顺序）与原嵌套 `if` 完全一致、未改变任何分支副作用顺序。
4. **格式化与全量回归**：
   ```powershell
   cargo fmt --all
   cargo clippy -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib --tests -- -D warnings
   cargo check -p harness-rs --lib --no-default-features
   cargo test -p yz-kernel -p yz-story-video -p harness-rs -p yuncai-studio --lib -- --test-threads=2
   ```
5. **独立提交并录入 `.git-blame-ignore-revs`**（延续阶段 C0 的 `fabbccac` 惯例，避免 319 处缩进变动污染 `git blame`）：
   ```powershell
   git commit -m "refactor(clippy): fix collapsible_if across workspace and remove allow"
   # 记录上一条提交的完整 40 位 SHA 到 .git-blame-ignore-revs，并单独提交：
   # # refactor(clippy): mechanical collapsible_if cleanup (319 sites)
   # <full-40-char-sha>
   git commit -m "chore: ignore collapsible_if mechanical cleanup commit in git blame"
   ```

##### 批次 3：清零剩余 7 种 allow（55 条）与扩展覆盖范围

- 将剩余 7 种按风险拆为 2–3 个小提交：`needless_return`（6）+ `field_reassign_with_default`（6）+ `cloned_ref_to_slice_refs`（11）→ `manual_clamp`（8）+ `unnecessary_unwrap`（7）→ `type_complexity`（9）+ `result_large_err`（8）。每清一种即从根 `Cargo.toml` 删掉对应 allow 行。
- 后续将 `[lints] workspace = true` 推广到 `apps/model-gateway`、`apps/desktop`、`apps/installer` 与 `modules/image-*` 6 个辅助 crate。

### 2.3 `cargo-deny` 依赖合规与安全审计

在根目录新增 `deny.toml`，由 CI 的 `security` job（`ubuntu-latest`）执行 `EmbarkStudios/cargo-deny-action@v2`：

```toml
[graph]
targets = [
    "x86_64-pc-windows-msvc",
    "x86_64-unknown-linux-gnu",
]

[advisories]
version = 2
yanked = "warn"
ignore = [] # 每条临时豁免必须附 RustSec ID、原因与到期日

[licenses]
version = 2
allow = [
    "MIT",
    "Apache-2.0",
    "Apache-2.0 WITH LLVM-exception",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "Unicode-3.0",
    "Zlib",
    "MPL-2.0",
    "CDLA-Permissive-2.0",
]
confidence-threshold = 0.8

[bans]
multiple-versions = "warn"  # 初期 warn 摸底，压平重版本后关键 crate 升级 deny
wildcards = "deny"
highlight = "all"
deny = [
    # 配合 ci.yml 的 yuncai-studio egui 守卫：全局防止引入已知废弃/不安全 crate
]

[sources]
unknown-registry = "deny"
unknown-git = "deny"
allow-registry = ["https://github.com/rust-lang/crates.io-index"]
```

- 首次启用前，在本地跑 `cargo deny check advisories licenses bans sources`，核实当前依赖树（如 `rusqlite`、`ureq`、`tauri`、`eframe` 传递依赖）是否需补充如 `BSL-1.0`、`CC0-1.0`、`OpenSSL` 等合法宽容许可证，再合入 CI 门禁。

### 2.4 `gitleaks` 密钥防泄漏扫描

1. 根目录新增 `.gitleaks.toml`：
   - 继承默认规则（`[extend] useDefault = true`）；
   - 增补云章业务自定义高风险模式（如 Volc Ark / DeepSeek / OpenAI 风格 `sk-...` 密钥、`.rpc-token` 十六进制硬编码）；
   - 对已知脱敏占位符和测试夹具设置精确 `[allowlist]`（例如 `apps/studio/src-tauri/src/**/tests*.rs` 中形如 `test-key-*`、`dummy-*`、`catalog-no-network` 的字面量，以及 `docs/` 中的示例配置）。
2. CI 新增轻量 `secrets` job（`ubuntu-latest`，`actions/checkout@v4` 配 `fetch-depth: 0`）：
   - PR 事件仅扫描 `base..head` 变更提交，避免历史提交卡死新 PR；
   - 另配每周一次定时（`schedule`）全量历史复检（仅告警 / issue，不阻塞日常合并），历史遗留单独走轮换流程。
3. 提供可选本机 pre-commit 指令供开发者安装（`gitleaks protect --staged --redact`）。

### 2.5 前端 Bundle 体积预算门禁

在 `apps/studio/scripts/check-bundle-budget.mjs` 实现零外部依赖脚本（仅用 Node 内置 `node:fs`、`node:path`、`node:zlib` 计算 raw 与 gzip 字节数），在 `frontend` job 的 `pnpm --dir apps/studio build` 之后执行：

| 指标 | 当前实测基线 | 阶段 I2 止血阈值（即刻生效） | 阶段 I5 拆包+WebP 目标阈值 |
|---|---:|---:|---:|
| 最大单 JS chunk（gzip） | **854.23 kB**（`index-*.js`） | **≤ 900 kB** | **≤ 450 kB** |
| 全量 JS 合计（gzip） | **1,158.26 kB**（29 文件） | **≤ 1,250 kB** | **≤ 1,000 kB** |
| 全量 CSS 合计（raw） | **340.82 kB**（2 文件） | **≤ 380 kB** | **≤ 320 kB** |
| 最大单张内嵌图片（raw） | **729.0 kB**（`style-xhs-magazine.jpg`） | **≤ 750 kB** | **≤ 250 kB**（转 WebP） |
| 全量静态图片合计（raw） | **4,966.92 kB**（12 张 JPG） | **≤ 5,200 kB** | **≤ 2,000 kB** |

- 超限时脚本以退出码 `1` 失败，并在 stdout 打印超出项的名称、当前大小、阈值和差值；同时在 GitHub Actions 中写入 `$GITHUB_STEP_SUMMARY` 展示每次 PR 的体积趋势表。
- 拆包方向（阶段 I5）：在 `apps/studio/vite.config.ts` 中通过 `build.rollupOptions.output.manualChunks` 将重型独立库（`konva`、`@xyflow/react`、`@tiptap/*`、`docx`、`pptxgenjs`、`motion`）拆分并配合路由级懒加载，同时将 12 张演示/风格图批量转为 WebP。

### 2.6 Linux Runner 领域 crate `cargo check` 与边界守卫

在 `.github/workflows/ci.yml` 中新增独立 `rust-linux-domain` job（`runs-on: ubuntu-latest`）：

- **特点**：不安装 Node/pnpm、不装 FFmpeg、不构建前端、不编译 Tauri/WebView2；配合 `Swatinem/rust-cache@v2`，预计 **1–2 分钟内完成**，远早于 `windows-latest` job 返回结果。
- **当前立即可检范围（阶段 I1）**：
  ```bash
  cargo check -p yz-kernel -p yz-story-video -p harness-rs --lib --tests
  cargo check -p harness-rs --lib --no-default-features
  cargo clippy -p yz-kernel -p yz-story-video -p harness-rs --lib --tests -- -D warnings
  cargo test -p yz-kernel -p yz-story-video -p harness-rs --lib
  ```
- **随 `CRATE_SPLIT.md` 递增扩展（阶段 I4）**：每新增一个无桌面依赖的领域 crate（`yz-core`、`yz-store`、`yz-providers`、`yz-media`、`yz-nle`、`yz-dsh`、`yz-agent`、`yz-api`），在同一个 PR 中将其加入上述 4 条命令，并追加 `cargo tree` 守卫：
  ```bash
  for pkg in yz-core yz-store yz-providers yz-media yz-nle yz-dsh yz-agent yz-api; do
    if cargo tree -p "$pkg" -e normal --prefix none | grep -E '^(tauri|eframe|egui) v'; then
      echo "::error::$pkg 禁止依赖 tauri/eframe/egui"
      exit 1
    fi
  done
  ```

---

## 3. 分阶段迁移步骤（每一步都能单独回退）

| 阶段 | 内容与改动文件 | 预期耗时/阻塞影响 | 单独回退方式 |
|---|---|---|---|
| **I1：即刻零代码改动的三道门禁** | 1) `apps/studio/package.json` 加 `lint:ci`（`oxlint --max-warnings=128`）并接入 `ci.yml`；2) `ci.yml` 新增 `rust-linux-domain` job 检查 `yz-kernel` / `yz-story-video` / `harness-rs`；3) `apps/studio/scripts/check-bundle-budget.mjs` 接入 `frontend` job（采用止血阈值）。 | 0 业务代码修改，PR 即刻绿灯；Linux job 提前暴露跨平台回归。 | 每项独立提交，分别 `git revert` 即可恢复原 CI。 |
| **I2：引入 `gitleaks` 与 `cargo-deny`** | 1) 新增 `.gitleaks.toml` + `ci.yml` `secrets` job（先仅扫 PR diff）；2) 本地摸底后新增 `deny.toml` + `ci.yml` `security` job（`advisories` / `licenses` / `sources` 为 `deny`，`multiple-versions` 初期为 `warn`）。 | 纯新增配置与 CI job，不改业务代码。 | 删除对应 job 或 `git revert` 单个配置提交。 |
| **I3：Clippy 自动修复批次（`needless_borrow` → `collapsible_if`）** | 严格按第 2.2 节手册分 2 个独立提交执行 `cargo clippy --fix`（44 条 + 319 条），并追加 `.git-blame-ignore-revs` 提交；随后分 2–3 批清零剩余 7 种 allow（55 条）。 | 纯代码风格收敛，全量 616 测试与 `clippy -D warnings` 逐提交验收。 | 每个 lint 为独立提交，出问题单提交 `git revert` 即可重新恢复对应 `allow`。 |
| **I4：联动 `CRATE_SPLIT.md` 扩展 Linux 领域守卫** | 每从 `yuncai-studio` 拆出 1 个领域 crate，即挂入 `rust-linux-domain` 的 `check` / `clippy` / `test` 与 `tauri/egui` 禁令守卫；并把剩余 6 个辅助 crate 补上 `[lints] workspace = true`。 | 随拆 crate 渐进推进，单次改动极小。 | 回退对应 crate 拆分 PR 同步撤回 CI 条目。 |
| **I5：前端分包、静态图 WebP 化与 `oxlint` 归零** | 1) `vite.config.ts` 配 `manualChunks` + 12 张 JPG 压为 WebP，收紧 `check-bundle-budget.mjs` 至目标阈值；2) 分批清理 128 条 `oxlint` 警告并同步下调 `--max-warnings` 直至 `--deny-warnings`。 | 显著降低主入口 JS 加载体积与安装包体积，消除 React 19 潜在渲染 bug。 | 预算脚本阈值、拆包配置和每批 lint 清理均为独立提交，互不耦合。 |

---

## 4. 风险和回滚方案

| 风险 | 影响与场景 | 预防与回滚方案 |
|---|---|---|
| **`collapsible_if` 机械合并改变副作用或宏语义** | 在极少数含 `if let` 借用生命周期（Drop 顺序变化）或条件编译属性的分枝中，合并 `if` 可能导致编译不过或锁释放时机改变 | 1) 必须跑完整 `--lib --tests` 与全量 616 单测；2) 人工核查带 `MutexGuard` / `FileLock` 的嵌套 `if` diff（锁守卫若依赖内层作用域提前 drop，不可合并）；3) 出现行为异常直接 `git revert` 该独立提交 |
| **`cargo-deny` 因上游新发非致命 RustSec 公告阻断紧急修复 PR** | 某传递依赖曝出低危或 unmaintained 警告，导致所有无关 PR 全红 | `deny.toml` 中将 `unmaintained` 设为 `warn`（只对真实安全漏洞 `vulnerability` 设 `deny`）；紧急情况可在 `deny.toml` 的 `ignore` 中登记带原因和到期日的临时豁免，并通过独立 PR 升级依赖 |
| **`gitleaks` 误报测试夹具或文档示例** | `docs/`、单测里的假 token 触发误杀阻塞合并 | 所有误报均通过 `.gitleaks.toml` 精确路径+正则 allowlist 收口（严禁直接关掉整个 job），并把允许规则控制在具体测试文件路径内 |
| **前端 Bundle 预算在合理引入新功能依赖时误拦** | 新引入富文本/图表库导致总 JS 轻微超过止血线 | 预算上限独立存放在 `apps/studio/scripts/bundle-budget.json`，允许在 PR 中显式说明理由并经代码评审调整预算（形成显式架构决策记录），避免无意识体积膨胀 |
| **Linux Runner 首次开启时 `yz-kernel` 存在未标注 `cfg(windows)` 的测试或代码** | `yz-kernel` 某单元测试依赖 Windows 路径或凭据管理器 | 先在 PR 上跑一次真实 `ubuntu-latest` CI 验证；若个别测试强依赖 Windows API，仅对该测试加 `#[cfg(target_os = "windows")]`（保留其在 `windows-latest` 运行），绝不删测试或加 `#[ignore]` |

---

## 5. 验收标准

1. **前端 Lint 棘轮生效**：`ci.yml` 运行 `pnpm --dir apps/studio lint:ci`（初始 `--max-warnings=128`）；故意增加 1 个未用变量时 CI 必失败；每轮清理后上限单调递减，最终达到 `--deny-warnings` 0 警告。
2. **Clippy 存量清零**：根目录 `Cargo.toml` 的 `[workspace.lints.clippy]` 中 `needless_borrow`（44 条）与 `collapsible_if`（319 条）首先清零并删除 `allow`，大面积机械清理提交已记入 `.git-blame-ignore-revs`；最终 9 项 allow 全部清零，CI `cargo clippy ... -- -D warnings` 持续 0 报错且 616+ 测试零回退。
3. **供应链与密钥门禁上线**：
   - `cargo deny check advisories licenses bans sources` 在 `ubuntu-latest` 退出码为 `0`；
   - `gitleaks` 扫描 PR 变更退出码为 `0`，且针对人工构造的测试泄漏样例（如 `sk-live-...`）能准确检出并拦截。
4. **前端 Bundle 预算门禁生效**：`apps/studio/scripts/check-bundle-budget.mjs` 接入 CI 并在 Step Summary 输出体积报表；阶段 I2 止血线全绿，阶段 I5 完成后主入口 JS gzip 降至 `≤ 450 kB`、静态图片总大小降至 `≤ 2,000 kB`。
5. **Linux 领域快检跑通**：`rust-linux-domain` job 在 `ubuntu-latest` 上稳定通过 `yz-kernel`、`yz-story-video`、`harness-rs`（含 `--no-default-features`）的 `check` / `clippy -D warnings` / `test`，且单次有缓存运行时间 `< 3 分钟`。
