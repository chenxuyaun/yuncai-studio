# harness 引擎（已合并进云章仓库）

这里是原来独立仓库 `D:\software\code\ideas\harness\rust` 的 Rust 引擎，现在作为云章 workspace 的成员：

```
engine/harness/
  src/                    # run 循环、HTTP 服务、DSH 驱动、验收/回滚
  benchmarks/*.json       # 评估套件
  templates/*.json        # 任务模板
  scripts/probe/          # patch-r5-approval.yml、proxy_usage.py
```

构建（仓库根）：

```powershell
cargo build --release -p harness-rs   # 产物：target/release/harness-rs.exe
```

启动（仓库根）：

```powershell
pwsh -File scripts/start-harness.ps1
```

安装包会把引擎与数据放到安装目录的 `engine/harness/`；云章启动时按「exe 同目录 → engine/harness → 旧独立仓库」的顺序找它。
旧独立仓库 `D:\software\code\ideas\harness` 已删除（2026-11-09），以本目录为唯一入口。

