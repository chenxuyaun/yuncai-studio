//! harness-rs 命令行入口。引擎本体（模块与磁盘格式）在 `harness_rs` 库 crate 里，
//! Tauri 应用直接链接那个库，不再经过这个 bin；这里只保留 CLI 子命令。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use harness_rs::{
    accept, checkpoint, dsh, fingerprint, gates, jev, policy, prompt, rollback, server, state::Run,
};
use harness_rs::checks;
const EXIT_COMPLETE: i32 = 0;
const EXIT_BUDGET: i32 = 2;
const EXIT_BLOCKED: i32 = 3;
const EXIT_FAILED: i32 = 4;
const EXIT_ABORTED: i32 = 5;

struct Options {
    task: Option<String>,
    workspace: Option<String>,
    run: Option<String>,
    mode: String,
    max_rounds: u32,
    /// 整单 token 预算（input+output；0 = 不设上限）。轮次边界检查，不打断正在跑的那一轮。
    max_tokens: u64,
    purpose: String,
    gateway: String,
    provider: String,
    model: String,
    patch: Option<String>,
    profile: String,
    exe: Option<String>,
    dsh_home: Option<String>,
    prompt: String,
    round: u32,
    rollback: bool,
    apply: bool,
    role: String,
    out: Option<String>,
    port: u16,
    runs_dir: Option<String>,
    /// 独立 serve 的显式开发豁免：不设令牌时仍放行（会打印警告）。
    allow_anon: bool,
}

/// 可选的跨 run 记忆（`HARNESS_MEMORY_FILE` 或 `%LOCALAPPDATA%\harness\memory.md`）。
/// 文件不存在/为空时返回 None，行为与没有记忆完全一致。
fn load_memory() -> Option<String> {
    let path = match std::env::var("HARNESS_MEMORY_FILE") {
        Ok(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => PathBuf::from(std::env::var("LOCALAPPDATA").ok()?)
            .join("harness")
            .join("memory.md"),
    };
    std::fs::read_to_string(path)
        .ok()
        .filter(|text| !text.trim().is_empty())
}
fn default_patch() -> Option<String> {
    // 运行时优先：环境变量 → exe 往上找 engine/harness/scripts/probe → 仓库内 scripts/probe。
    if let Ok(path) = std::env::var("HARNESS_PATCH") {
        if Path::new(&path).exists() {
            return Some(path);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent();
        while let Some(current) = dir {
            for rel in [
                "engine/harness/scripts/probe/patch-r5-approval.yml",
                "scripts/probe/patch-r5-approval.yml",
            ] {
                let candidate = current.join(rel);
                if candidate.exists() {
                    return Some(candidate.display().to_string());
                }
            }
            dir = current.parent();
        }
    }
    // 开发期兜底：crate 目录下的 scripts/probe。
    let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("scripts")
        .join("probe")
        .join("patch-r5-approval.yml");
    candidate
        .canonicalize()
        .ok()
        .map(|p| p.display().to_string())
}

fn find_runtime() -> Option<PathBuf> {
    if let Ok(exe) = std::env::var("DSH_RUNTIME") {
        let path = PathBuf::from(exe);
        if path.exists() {
            return Some(path);
        }
    }
    let home = std::env::var("USERPROFILE").ok()?;
    let base = PathBuf::from(home)
        .join("dshvenv")
        .join("Lib")
        .join("site-packages")
        .join("deepseek_harness_runtime")
        .join("runtime");
    let mut candidates: Vec<PathBuf> = std::fs::read_dir(&base)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_lowercase();
            // 目录里还有 rg.exe；按名字排序取第一个 exe 会启动 ripgrep（实测）
            name.starts_with("deepseek-harness-sdk-runtime")
                && name.ends_with(".exe")
                && !name.ends_with("-rg.exe")
        })
        .collect();
    candidates.sort();
    candidates.into_iter().next()
}

fn read_api_key() -> String {
    if let Ok(key) = std::env::var("DEEPSEEK_API_KEY") {
        if !key.trim().is_empty() {
            return key;
        }
    }
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let path = PathBuf::from(home)
        .join(".dsh")
        .join("openai-gateway")
        .join("api-key");
    std::fs::read_to_string(path)
        .map(|s| s.trim().to_owned())
        .unwrap_or_default()
}

fn parse_args() -> (String, Options) {
    let mut args = std::env::args().skip(1);
    let command = args.next().unwrap_or_default();
    let mut o = Options {
        task: None,
        workspace: None,
        run: None,
        mode: "continued".to_owned(),
        max_rounds: 0, // 0 = 沿用 state 里记录的预算（与 Python 版 run 的语义一致）
        max_tokens: 0,
        purpose: "real".to_owned(),
        gateway: "http://127.0.0.1:8402/v1".to_owned(),
        provider: "probe-openai".to_owned(),
        model: "deepseek-official/deepseek-flash".to_owned(),
        patch: default_patch(),
        profile: "sdk".to_owned(),
        exe: None,
        dsh_home: None,
        prompt: "在当前目录写一个 hello.txt，内容写 hello。".to_owned(),
        round: 0,
        rollback: false,
        apply: false,
        role: String::new(),
        out: None,
        port: 8791,
        runs_dir: None,
        allow_anon: false,
    };
    while let Some(flag) = args.next() {
        let mut value = || args.next().unwrap_or_default();
        match flag.as_str() {
            "--task" => o.task = Some(value()),
            "--workspace" => o.workspace = Some(value()),
            "--run" => o.run = Some(value()),
            "--mode" => o.mode = value(),
            "--max-rounds" => o.max_rounds = value().parse().unwrap_or(6),
            "--max-tokens" => o.max_tokens = value().parse().unwrap_or(0),
            "--purpose" => o.purpose = value(),
            "--gateway" => o.gateway = value(),
            "--provider" => o.provider = value(),
            "--model" => o.model = value(),
            "--patch" => o.patch = Some(value()),
            "--profile" => o.profile = value(),
            "--exe" => o.exe = Some(value()),
            "--dsh-home" => o.dsh_home = Some(value()),
            "--prompt" => o.prompt = value(),
            "--round" => o.round = value().parse().unwrap_or(0),
            "--rollback-on-fail" => o.rollback = true,
            "--apply" => o.apply = true,
            "--role" => o.role = value(),
            "--out" => o.out = Some(value()),
            "--port" => o.port = value().parse().unwrap_or(8791),
            "--runs" => o.runs_dir = Some(value()),
            "--allow-unauthenticated-loopback" => o.allow_anon = true,
            other => {
                eprintln!("未知参数: {other}");
                std::process::exit(2);
            }
        }
    }
    (command, o)
}

/// run 目录的稳定 key（用**完整路径**，不用 run_id）。
///
/// Python 版实测过的坑：两个 run 目录同名（例如复制出来的一份）会解析到同一个 DSH_HOME，
/// 第二个死在 `session "<id>" already exists`。刚刚在 Rust 版又踩了一次——复制 rs-e2e-run
/// 到 rs-tail-run 之后，第 3 轮直接 blocked。
fn run_key(run_dir: &Path) -> String {
    let canonical = run_dir.canonicalize().unwrap_or_else(|_| run_dir.to_path_buf());
    let text = canonical.display().to_string().to_lowercase();
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn runtime_config(o: &Options, cwd: &Path, dsh_home: &Path) -> Result<dsh::RuntimeConfig, String> {
    runtime_config_with(o, cwd, dsh_home, None)
}

/// 同 [`runtime_config`]，但可以追加一条 per-run patch（工具白名单用）。
fn runtime_config_with(
    o: &Options,
    cwd: &Path,
    dsh_home: &Path,
    extra_patch: Option<&Path>,
) -> Result<dsh::RuntimeConfig, String> {
    let exe = match &o.exe {
        Some(e) => PathBuf::from(e),
        None => find_runtime().ok_or_else(|| {
            "找不到 DSH runtime：设置 DSH_RUNTIME 或检查 dshvenv 里的 deepseek_harness_runtime"
                .to_owned()
        })?,
    };
    std::fs::create_dir_all(dsh_home).map_err(|e| e.to_string())?;
    // per-run 追加 patch（工具白名单的能力移除）必须真的传下去：
    // 早先这里只收参数不拼列表，patch.tools.yml 生成了但从未生效（真 bug）。
    let mut patches: Vec<String> = o.patch.iter().cloned().collect();
    if let Some(extra) = extra_patch {
        patches.push(extra.display().to_string());
    }
    Ok(dsh::RuntimeConfig {
        exe: exe.display().to_string(),
        profile: o.profile.clone(),
        patches,
        dsh_home: dsh_home.display().to_string(),
        base_url: Some(o.gateway.clone()),
        api_key: Some(read_api_key()),
        cwd: cwd.display().to_string(),
        provider: o.provider.clone(),
        model: o.model.clone(),
        init_timeout: Duration::from_secs(120),
        prompt_timeout: Duration::from_secs(900),
    })
}

fn new_run_dir(run_root: &Path, run_id: &str) -> PathBuf {
    run_root.join(run_id)
}

fn default_run_root() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local).join("harness").join("runs");
    }
    std::env::temp_dir().join("harness-runs")
}

fn cmd_init(o: &Options) -> i32 {
    let Some(task) = &o.task else {
        eprintln!("init 需要 --task");
        return EXIT_ABORTED;
    };
    let Some(ws) = &o.workspace else {
        eprintln!("init 需要 --workspace");
        return EXIT_ABORTED;
    };
    let workspace = PathBuf::from(ws);
    if !workspace.exists() {
        if let Err(e) = std::fs::create_dir_all(&workspace) {
            eprintln!("建工作区失败: {e}");
            return EXIT_ABORTED;
        }
    }
    let run_dir = match &o.run {
        Some(r) => PathBuf::from(r),
        None => {
            let id = format!(
                "run-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0)
            );
            new_run_dir(&default_run_root(), &id)
        }
    };
    match Run::create(
        &run_dir,
        Path::new(task),
        &workspace,
        &o.mode,
        o.max_rounds,
        &o.purpose,
    )
    .and_then(|mut run| {
        if o.rollback {
            run.state["rollback_on_fail"] = json!(true);
            run.save_state()?;
        }
        Ok(run)
    }) {
        Ok(run) => {
            println!("run: {}", run_dir.display());
            println!("workspace: {}", workspace.display());
            let ids: Vec<String> = run
                .acceptance()
                .iter()
                .filter_map(|a| a.get("id").and_then(|v| v.as_str()).map(|s| s.to_owned()))
                .collect();
            println!("acceptance: {}", ids.join(", "));
            EXIT_COMPLETE
        }
        Err(err) => {
            eprintln!("{err}");
            EXIT_ABORTED
        }
    }
}

fn cmd_status(o: &Options) -> i32 {
    let Some(run_dir) = &o.run else {
        eprintln!("status 需要 --run");
        return EXIT_ABORTED;
    };
    match Run::load(Path::new(run_dir)) {
        Ok(run) => {
            let rounds = run.rounds();
            let budget = run.budget();
            println!(
                "run        {}",
                run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("?")
            );
            println!(
                "workspace  {}",
                run.state.get("workspace").and_then(|v| v.as_str()).unwrap_or("?")
            );
            println!(
                "rounds     {}/{}",
                budget.get("rounds_started").copied().unwrap_or(0),
                budget.get("max_rounds").copied().unwrap_or(0)
            );
            for r in rounds {
                println!(
                    "  round {}: {}",
                    r.get("n").and_then(|v| v.as_u64()).unwrap_or(0),
                    r.get("verdict").and_then(|v| v.as_str()).unwrap_or("?")
                );
            }
            println!(
                "outcome    {}",
                run.state
                    .get("outcome")
                    .and_then(|v| v.as_str())
                    .unwrap_or("(未结束)")
            );
            EXIT_COMPLETE
        }
        Err(err) => {
            eprintln!("{err}");
            EXIT_ABORTED
        }
    }
}

fn cmd_probe(o: &Options) -> i32 {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let dsh_home = o
        .dsh_home
        .clone()
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join(format!("harness-rs-probe-{}", std::process::id())));
    let cfg = match runtime_config(o, &cwd, &dsh_home) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            return EXIT_ABORTED;
        }
    };
    let mut rt = match dsh::Runtime::start_guarded(&cfg, &[], &[]) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return EXIT_ABORTED;
        }
    };
    if let Err(e) = rt.request(
        "initialize",
        json!({"cwd": cfg.cwd, "provider": cfg.provider, "model": cfg.model}),
        cfg.init_timeout,
    ) {
        eprintln!("initialize 失败: {e}");
        rt.shutdown();
        return EXIT_ABORTED;
    }
    let sid = format!("probe-{}", std::process::id());
    let blocks = json!([{"type": "text", "text": o.prompt}]);
    match rt.request_until_event(
        "session/prompt",
        json!({"sessionId": sid, "contentBlocks": blocks}),
        cfg.prompt_timeout,
        "turn/end",
    ) {
        Ok((_, notifications)) => {
            println!("事件 {} 个", notifications.len());
            for n in notifications.iter().take(40) {
                println!("  {}", dsh::event_type(n));
            }
        }
        Err(e) => {
            eprintln!("{e}");
            rt.shutdown();
            return EXIT_FAILED;
        }
    }
    rt.shutdown();
    EXIT_COMPLETE
}

fn main() {
    let (command, o) = parse_args();
    let code = match command.as_str() {
        "init" => cmd_init(&o),
        "run" => cmd_run(&o),
        "status" => cmd_status(&o),
    "prompt" => cmd_prompt(&o),
    "snapshot" => cmd_snapshot(&o),
    "restore" => cmd_restore(&o),
        "probe" => cmd_probe(&o),
        "serve" => cmd_serve(&o),
        "verify" => cmd_verify(&o),
        "diagnose" => cmd_diagnose(&o),
        "" => {
            eprintln!("用法: harness-rs <init|run|status|verify|diagnose|serve|probe> [options]");
            EXIT_ABORTED
        }
        other => {
            eprintln!("未知子命令: {other}");
            EXIT_ABORTED
        }
    };
    std::process::exit(code);
}

/// 打印某一轮会发给执行者的提示词（不调用模型；用于检查记忆注入）。
/// 给一个工作区做检查点快照（不调用模型）。
fn cmd_snapshot(o: &Options) -> i32 {
    let Some(workspace) = &o.workspace else {
        eprintln!("snapshot 需要 --workspace");
        return EXIT_ABORTED;
    };
    let Some(out) = &o.out else {
        eprintln!("snapshot 需要 --out");
        return EXIT_ABORTED;
    };
    match checkpoint::snapshot_capped(Path::new(workspace), Path::new(out), 200, 5 * 1024 * 1024) {
        Ok(manifest) => {
            println!("{manifest}");
            0
        }
        Err(err) => {
            eprintln!("快照失败：{err}");
            EXIT_ABORTED
        }
    }
}

/// 从某一轮的检查点恢复工作区；默认只预览，加 --apply 才写。
fn cmd_restore(o: &Options) -> i32 {
    let Some(dir) = &o.run else {
        eprintln!("restore 需要 --run <dir>");
        return EXIT_ABORTED;
    };
    let run = match Run::load(Path::new(dir)) {
        Ok(run) => run,
        Err(err) => {
            eprintln!("读 run 失败：{err}");
            return EXIT_ABORTED;
        }
    };
    let round = if o.round > 0 {
        o.round
    } else {
        run.rounds()
            .iter()
            .filter_map(|r| r.get("n").and_then(|v| v.as_u64()))
            .max()
            .unwrap_or(1) as u32
    };
    let ckpt = run.round_dir(round).join("checkpoint");
    if !ckpt.is_dir() {
        eprintln!("第 {round} 轮没有检查点：{}", ckpt.display());
        return EXIT_ABORTED;
    }
    let manifest = std::fs::read_to_string(ckpt.join("manifest.json")).unwrap_or_default();
    if !o.apply {
        println!("预览（未写入；加 --apply 才恢复）：{manifest}");
        return 0;
    }
    let Some(workspace) = run.state.get("workspace").and_then(|v| v.as_str()) else {
        eprintln!("state 里没有 workspace");
        return EXIT_ABORTED;
    };
    let discarded = run.round_dir(round).join("restored_discarded");
    let rec = checkpoint::restore_from_checkpoint(Path::new(workspace), &ckpt, &discarded);
    println!(
        "恢复：{} 个文件，挪走 {} 个，complete={}，errors={}",
        rec.restored,
        rec.archived,
        rec.complete,
        rec.errors.len()
    );
    if rec.complete { 0 } else { 1 }
}
fn cmd_prompt(o: &Options) -> i32 {
    let Some(dir) = &o.run else {
        eprintln!("prompt 需要 --run <dir>");
        return EXIT_ABORTED;
    };
    let run = match Run::load(Path::new(dir)) {
        Ok(run) => run,
        Err(err) => {
            eprintln!("读 run 失败：{err}");
            return EXIT_ABORTED;
        }
    };
    let memory = load_memory();
    let role = if o.role.trim().is_empty() { None } else { Some(o.role.as_str()) };
    print!("{}", prompt::build_prompt(&run, 1, None, memory.as_deref(), role));
    0
}
fn cmd_run(o: &Options) -> i32 {
    let Some(run_dir) = &o.run else {
        eprintln!("run 需要 --run");
        return EXIT_ABORTED;
    };
    let mut run = match Run::load(Path::new(run_dir)) {
        Ok(r) => r,
        Err(err) => {
            eprintln!("{err}");
            return EXIT_ABORTED;
        }
    };
    run_rounds(&mut run, o)
}

fn run_rounds(run: &mut Run, o: &Options) -> i32 {
    let workspace = PathBuf::from(
        run.state
            .get("workspace")
            .and_then(|v| v.as_str())
            .unwrap_or("."),
    );
    if !workspace.exists() {
        eprintln!("工作区不存在: {}", workspace.display());
        return EXIT_ABORTED;
    }
    let recorded_max = run.budget().get("max_rounds").copied().unwrap_or(0) as u32;
    // 没显式给 --max-rounds 时沿用记录；给得更大时视为「加预算」
    let max_rounds = if o.max_rounds == 0 {
        recorded_max
    } else {
        o.max_rounds.max(recorded_max)
    };
    if let Some(budget) = run.state.get_mut("budget") {
        budget["max_rounds"] = json!(max_rounds);
        if o.max_tokens > 0 {
            budget["max_tokens"] = json!(o.max_tokens);
        }
    }
    let started = run.budget().get("rounds_started").copied().unwrap_or(0) as u32;

    // 崩溃尾巴对账：预算说跑过 N 轮，但账上少了 —— 补成 blocked（Python 版订单 3 的教训），
    // 否则下一次 run 会直接从 N+1 继续，那一轮在账上等于从未存在。
    reconcile_crash_tail(run, started);

    let first_round = started + 1;

    // runtime：continued 模式整个 run 共用；fresh 模式每轮换一个全新的 home（下面按轮起）
    let fresh = run.state.get("mode").and_then(|v| v.as_str()) == Some("fresh");
    let home_root = o
        .dsh_home
        .clone()
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join(format!("harness-rs-{}", run_key(&run.dir))));
    let dsh_home = home_root.join(if fresh { "dsh_home_r1" } else { "dsh_home" });
    // 工具白名单：把不允许的能力从组合里 disabled 掉（硬拦截），生成 per-run patch。
    let allowed_tools: Vec<String> = run
        .state
        .get("allowed_tools")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let base_patch = o.patch.clone().or_else(default_patch);
    let tool_patch = if allowed_tools.is_empty() {
        None
    } else {
        match policy::write_patch(
            base_patch.as_deref(),
            &allowed_tools,
            &run.dir.join("patch.tools.yml"),
        ) {
            Ok(path) => path,
            Err(error) => {
                eprintln!("{error}");
                return EXIT_ABORTED;
            }
        }
    };
    let cfg = match runtime_config_with(o, &workspace, &dsh_home, tool_patch.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            return EXIT_ABORTED;
        }
    };
    let start_runtime = |cfg: &dsh::RuntimeConfig| {
        if allowed_tools.is_empty() {
            dsh::Runtime::start(cfg)
        } else {
            dsh::Runtime::start_guarded(cfg, &allowed_tools, &[])
        }
    };
    // 记录这一单实际用的 provider/model（台账可见，排行榜/报告按模型对比时用）。
    run.state["run_config"] = json!({
        "provider": cfg.provider.clone(),
        "model": cfg.model.clone(),
        "gateway": cfg.base_url.clone(),
    });
    let _ = run.save_state();

    let mut rt_cont: Option<dsh::Runtime> = None;
    if !fresh {
        let mut rt = match start_runtime(&cfg) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("启动 runtime 失败: {e}");
                return EXIT_BLOCKED;
            }
        };
        if let Err(e) = rt.request(
            "initialize",
            json!({"cwd": cfg.cwd, "provider": cfg.provider, "model": cfg.model}),
            cfg.init_timeout,
        ) {
            eprintln!("initialize 失败: {e}");
            rt.shutdown();
            return EXIT_BLOCKED;
        }
        rt_cont = Some(rt);
    }
    run.event(
        "harness/started",
        json!({"dsh_home": dsh_home.display().to_string(), "mode": run.state.get("mode")}),
    );

    let session_id = run
        .state
        .get("session_id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned())
        .unwrap_or_else(|| {
            format!(
                "{}-{}",
                run.state.get("run_id").and_then(|v| v.as_str()).unwrap_or("run"),
                &run_key(&run.dir)[..8]
            )
        });

    let mut previous: Option<Value> = None;
    let mut final_verdict: Option<String> = None;

    for n in first_round..=max_rounds {
        let _ = run.checkpoint();
        if let Some(budget) = run.state.get_mut("budget") {
            budget["rounds_started"] = json!(n);
        }
        let _ = run.save_state();

        // fresh 模式：每轮一个全新的 home，旧轮的 home 直接清掉（隔离是它的全部意义）
        let mut fresh_rt: Option<dsh::Runtime> = None;
        if fresh {
            for old in 1..n {
                let _ = std::fs::remove_dir_all(home_root.join(format!("dsh_home_r{old}")));
            }
            let round_home = home_root.join(format!("dsh_home_r{n}"));
            match runtime_config_with(o, &workspace, &round_home, tool_patch.as_deref()) {
                Ok(round_cfg) => match start_runtime(&round_cfg) {
                    Ok(mut r) => {
                        match r.request(
                            "initialize",
                            json!({"cwd": round_cfg.cwd, "provider": round_cfg.provider,
                                   "model": round_cfg.model}),
                            round_cfg.init_timeout,
                        ) {
                            Ok(_) => fresh_rt = Some(r),
                            Err(e) => {
                                eprintln!("fresh 第 {n} 轮 initialize 失败: {e}");
                                r.shutdown();
                                return EXIT_BLOCKED;
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("fresh 第 {n} 轮启动 runtime 失败: {e}");
                        return EXIT_BLOCKED;
                    }
                },
                Err(e) => {
                    eprintln!("{e}");
                    return EXIT_ABORTED;
                }
            }
        }

        // 回滚：这一轮开始前给工作区拍个快照
        let rollback_enabled = run
            .state
            .get("rollback_on_fail")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let snapshot_dir = run.round_dir(n).join("snapshot");
        if rollback_enabled {
            if let Err(e) = rollback::snapshot(&workspace, &snapshot_dir) {
                eprintln!("快照失败（继续，但这一轮不可回滚）: {e}");
            }
        }

        let before = fingerprint::workspace_fingerprint(&workspace);
        let memory = load_memory();
    let role = if o.role.trim().is_empty() { None } else { Some(o.role.as_str()) };
    let text = prompt::build_prompt(run, n, previous.as_ref(), memory.as_deref(), role);

        // Jev 快模型门（真花慢模型额度之前问一次；验收跑完后再记一次完成度旁证）。
        // 三条硬规则（见 engine/harness/src/jev.rs）：没 key/出错 = 确定性回退；
        // 不阻断任务；key 不进账本。默认**不改变 verdict/outcome、也不跳过执行器**
        // ——快路（JEV_FAST_PATH）还没做，留作后续按真实账本数据评估。
        // 任务目标优先 run.state["goal"]，缺失/为空时退回本轮 prompt 文本（别把空串喂给 Jev）。
        let jev_goal: String = match run.state.get("goal").and_then(|g| g.as_str()) {
            Some(g) if !g.trim().is_empty() => g.to_owned(),
            _ => text.clone(),
        };
        let jev_pre = jev::pre_round_decision(
            &jev_goal,
            previous.as_ref(),
            n,
            &jev::acceptance_summary(&run.acceptance()),
        );
        run.event("jev/decision", jev::decision_event_payload("pre_round", n, &jev_pre));
        // 先落一次盘：即使本轮 turn 失败提前 return，账上也有这条 pre_round 决策可供审计；
        // 验收跑完后会再用「pre + completion」覆盖写一次。
        let _ = run.write_round_file(
            n,
            "jev.json",
            &jev::decision_bundle_json(Some(&jev_pre), None),
        );

        let blocks = json!([{"type": "text", "text": text}]);
        let turn_started = Instant::now();
        let result = {
            let rt = fresh_rt
                .as_mut()
                .or(rt_cont.as_mut())
                .expect("至少有一个 runtime");
            rt.request_until_event(
                "session/prompt",
                json!({"sessionId": session_id, "contentBlocks": blocks}),
                cfg.prompt_timeout,
                "turn/end",
            )
        };
        // fresh 模式的这一轮到此结束；旧 home 下一轮开头清掉
        if let Some(mut r) = fresh_rt.take() {
            r.shutdown();
        }

        let (turn_end, notifications) = match result {
            Ok(v) => v,
            Err(err) => {
                // 基础设施故障：blocked，不怪工作（Python 版 review 的教训）
                let audit = json!({
                    "round": n, "verdict": "blocked", "verified": false, "by": "harness",
                    "error": err, "evidence": [],
                    "note": "the turn could not be completed; recording blocked, not fail",
                });
                let _ = run.write_round_file(n, "audit.json", &serde_json::to_string_pretty(&audit).unwrap());
                if let Some(arr) = run.state["rounds"].as_array_mut() {
                    arr.push(json!({"n": n, "verdict": "blocked", "verified": false,
                                    "evidence": [], "seconds": turn_started.elapsed().as_secs_f64(),
                                    "turn_end_reason": "error"}));
                }
                run.state["halted"] = json!({"reason": "turn error", "round": n});
                let _ = run.save_state();
                run.event("round/turn_failed", json!({"round": n, "error": err}));
                if let Some(mut r) = rt_cont.take() {
                    r.shutdown();
                }
                finalize(run, "blocked");
                return EXIT_BLOCKED;
            }
        };
        let seconds = turn_started.elapsed().as_secs_f64();
        let _ = turn_end;

        // 这一轮的 assistant 文本（给 handoff 用）
        let mut report = String::new();
        for note in &notifications {
            let kind = dsh::event_type(note);
            if kind.contains("assistant/message") {
                let data = dsh::event_data(note);
                let text = data
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_array())
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default();
                if !text.is_empty() {
                    report = text;
                }
            }
        }

        // harness 自己跑验收：按 stage 顺序，前一阶段失败就不再进入下一阶段
        let evidence = accept::run_staged(&run.acceptance(), &workspace);
        let all_ok = evidence
            .iter()
            .all(|e| e.get("ok").and_then(|v| v.as_bool()).unwrap_or(false));
        // 阶段汇总：报告/界面按阶段看「过到第几段」
        let stages = accept::stages_summary(&evidence);
        if !stages.is_empty() {
            run.event("stages/closed", json!({"round": n, "stages": stages}));
        }

        // 上下文闸门：越窗口 / 死于上下文错误的轮不得报 PASS（C95 的教训）
        let projected = gates::project(&notifications);
        let gate_reading = gates::read(&projected);
        let threshold = gate_reading
            .declared_window
            .map(|w| (w as f64 * 0.8) as u64);
        let decision = gates::decide(&gate_reading, threshold, seconds);
        // 工具白名单：这一轮用了白名单外的工具 → 直接判负（能力移除之外的兜底）
        let policy_hits = policy::violations(&notifications, &allowed_tools);
        // 每轮都留一条「白名单检查过」的账：allowed 为空表示没限制，方便事后核对
        run.event(
            "policy/checked",
            json!({
                "round": n,
                "allowed": allowed_tools,
                "hits": policy_hits.len(),
            }),
        );
        if !policy_hits.is_empty() {
            run.event(
                "tool/policy_violation",
                json!({"round": n, "tools": policy_hits}),
            );
        }
        let mut verdict = if all_ok && policy_hits.is_empty() {
            "pass"
        } else {
            "fail"
        };
        if let Some(forced) = &decision.forced {
            if verdict == "pass" {
                verdict = "fail";
            }
            run.event(
                forced,
                json!({"round": n, "reason": decision.reason,
                       "pressure_tokens": gate_reading.pressure_tokens,
                       "declared_window": gate_reading.declared_window,
                       "turn_end_kind": gate_reading.turn_end_kind,
                       "turn_end_code": gate_reading.turn_end_code}),
            );
            println!("  ! context gate: {forced} — round forced to FAIL");
        } else if let Some(observation) = &decision.observation {
            run.event(
                observation,
                json!({"round": n, "reason": decision.reason,
                       "pressure_tokens": gate_reading.pressure_tokens,
                       "declared_window": gate_reading.declared_window}),
            );
        }

        let after = fingerprint::workspace_fingerprint(&workspace);
        let diff = fingerprint::fingerprint_diff(&before, &after);
        let _ = run.write_round_file(
            n,
            "workspace.diff",
            &(diff.join("\n") + "\n"),
        );

        // 执行轨迹：Python 版会裁剪后落盘，报告与分析工具要读它（format 头 + 一行一事件）
        let mut record = String::new();
        record.push_str(&format!("# {} events\n", notifications.len()));
        for note in &notifications {
            let kind = dsh::notification_kind(note);
            let data = dsh::event_data(note);
            if let Ok(text) = serde_json::to_string(&json!({"type": kind, "data": data})) {
                record.push_str(&text);
                record.push('\n');
            }
        }
        let _ = run.write_round_file(n, "executor.jsonl", &record);

        // 完成度信号（验收跑完之后问一次）：只留审计痕迹，**不改 verdict** ——
        // 结论仍由 harness 自己的验收说了算，Jev 的意见是旁证，不是判官。
        let jev_completion = jev::completion_check(&jev_goal, &report, all_ok);
        run.event(
            "jev/decision",
            jev::decision_event_payload("completion", n, &jev_completion),
        );
        // 轮审计文件：两阶段决策 + 扁平关键字段（key 与原始 state 全文不会进来）
        let _ = run.write_round_file(
            n,
            "jev.json",
            &jev::decision_bundle_json(Some(&jev_pre), Some(&jev_completion)),
        );

        let audit = json!({
            "round": n, "verdict": verdict, "verified": all_ok, "by": "harness",
            "context_gate": {
                "pressure_tokens": gate_reading.pressure_tokens,
                "declared_window": gate_reading.declared_window,
                "forced_fail": decision.forced,
                "observation": decision.observation,
            },
            "note": "",
            "evidence": evidence,
        });
        let _ = run.write_round_file(n, "audit.json", &serde_json::to_string_pretty(&audit).unwrap());

        let goal = run.state.get("goal").and_then(|g| g.as_str()).unwrap_or("");
        let handoff = prompt::build_handoff(n, verdict, goal, &evidence, &diff, &report);
        let _ = run.write_round_file(
            n,
            "handoff.json",
            &serde_json::to_string_pretty(&handoff).unwrap(),
        );
        let handoff_bytes = serde_json::to_string(&handoff).map(|s| s.len()).unwrap_or(0);

        if let Some(arr) = run.state["rounds"].as_array_mut() {
            arr.push(json!({
                "n": n, "handoff_ref": format!("rounds/round_{n}/handoff.json"),
                "verdict": verdict, "verified": all_ok, "evidence": evidence,
                "seconds": (seconds * 100.0).round() / 100.0,
                "handoff_bytes": handoff_bytes,
            }));
        }
        // 失败回滚：把工作区恢复成这一轮开始前的样子；这一轮新建的文件挪进 discarded/
        let mut rollback_record: Option<Value> = None;
        if rollback_enabled && verdict != "pass" && snapshot_dir.exists() {
            let discarded = run.round_dir(n).join("discarded");
            let rec = rollback::restore(&workspace, &snapshot_dir, &discarded);
            rollback_record = Some(json!({
                "restored": rec.restored, "archived": rec.archived,
                "complete": rec.complete, "errors": rec.errors,
            }));
            run.event("round/rolled_back", json!({
                "round": n, "restored": rec.restored, "archived": rec.archived,
                "complete": rec.complete,
            }));
            println!("  rollback: restored {} file(s), set aside {} new file(s)", rec.restored, rec.archived);
        }
        if let Some(rec) = &rollback_record {
            if let Some(arr) = run.state["rounds"].as_array_mut() {
                if let Some(last) = arr.last_mut() {
                    last["rollback"] = rec.clone();
                }
            }
        }

        let _ = run.save_state();
        // C2 检查点：每轮留一份有上限的快照（HARNESS_CHECKPOINT=0 可关）。
        if std::env::var("HARNESS_CHECKPOINT").as_deref() != Ok("0") {
            if let Ok(manifest) =
                checkpoint::snapshot_capped(&workspace, &run.round_dir(n).join("checkpoint"), 200, 5 * 1024 * 1024)
            {
                run.event("round/checkpoint", manifest);
            }
        }
        run.event(
            "round/closed",
            json!({"round": n, "verdict": verdict, "seconds": seconds}),
        );
        previous = Some(handoff);
        final_verdict = Some(verdict.to_owned());

        // token 预算：在轮次边界检查（不打断正在跑的那一轮，避免半轮账）。
        // 用 input+output 而不是 totalTokens：缓存读通常按折扣计费，不该算进「生成预算」。
        let cap_tokens = run.budget().get("max_tokens").copied().unwrap_or(0);
        if cap_tokens > 0 && verdict != "pass" {
            let used = server::run_tokens(&run.dir);
            let billed = used.0 + used.1;
            if billed >= cap_tokens {
                run.state["halted"] = json!({
                    "reason": "token budget exceeded",
                    "tokens": billed,
                    "cap": cap_tokens,
                    "round": n,
                });
                let _ = run.save_state();
                run.event("budget/tokens_exceeded", json!({
                    "round": n, "tokens": billed, "cap": cap_tokens,
                }));
                println!("  ! token budget: {billed} >= {cap_tokens} — halted");
                break;
            }
        }

        println!("  round {n}: {verdict:<5} {seconds:.1}s");
        if verdict == "pass" {
            println!("  -> all acceptance green after round {n}");
            break;
        }
        // 工具白名单越界：立刻停，不再跑后续轮。
        // 否则「判负」只是记一笔，模型下一轮还能继续用被禁的工具。
        if !policy_hits.is_empty() {
            let tools: Vec<String> = policy_hits
                .iter()
                .map(|hit| {
                    format!(
                        "{}×{}",
                        hit.get("tool").and_then(|v| v.as_str()).unwrap_or("?"),
                        hit.get("count").and_then(|v| v.as_u64()).unwrap_or(1)
                    )
                })
                .collect();
            run.state["halted"] = json!({
                "reason": "tool-not-allowed",
                "tools": tools,
                "round": n,
            });
            let _ = run.save_state();
            run.event(
                "run/halted",
                json!({"reason": "tool-not-allowed", "tools": tools, "round": n}),
            );
            println!("  ! 工具白名单越界（{}）— 立即停止", tools.join(", "));
            break;
        }
    }

    if let Some(mut r) = rt_cont.take() {
        r.shutdown();
    }

    // 与 Python 版 classify_outcome 同一套规则：只看轮次的 verdict。
    let outcome = classify_outcome(&run.rounds(), max_rounds);
    let _ = final_verdict;
    finalize(run, outcome);
    match outcome {
        "complete" => EXIT_COMPLETE,
        "budget-limited" => EXIT_BUDGET,
        "blocked" => EXIT_BLOCKED,
        "failed" => EXIT_FAILED,
        _ => EXIT_ABORTED,
    }
}


/// 崩溃尾巴对账：预算说跑过 N 轮但账上缺的，补成 blocked。
///
/// Python 版订单 2 实测：进程在轮中被杀（`rounds_started=3`，`rounds` 只有 1 条），
/// 下一次 run 直接从第 4 轮继续，被杀的轮在账上等于从未存在。
fn reconcile_crash_tail(run: &mut Run, started: u32) {
    let have: Vec<u64> = run
        .rounds()
        .iter()
        .filter_map(|r| r.get("n").and_then(|v| v.as_u64()))
        .collect();
    let missing: Vec<u32> = (1..=started)
        .filter(|n| !have.contains(&(*n as u64)))
        .collect();
    if missing.is_empty() {
        return;
    }
    for n in &missing {
        let audit = json!({
            "round": n, "verdict": "blocked", "verified": false, "by": "harness",
            "reason": "crash_tail", "evidence": [],
            "error": "round was started (rounds_started) but never closed; the process died mid-round",
        });
        let _ = run.write_round_file(*n, "audit.json", &serde_json::to_string_pretty(&audit).unwrap());
        if let Some(arr) = run.state["rounds"].as_array_mut() {
            arr.push(json!({"n": n, "verdict": "blocked", "verified": false,
                            "evidence": [], "crash_tail": true}));
        }
    }
    if let Some(arr) = run.state["rounds"].as_array_mut() {
        arr.sort_by_key(|r| r.get("n").and_then(|v| v.as_u64()).unwrap_or(0));
    }
    let _ = run.save_state();
    run.event("run/crash_tail_reconciled", json!({"rounds": missing}));
    println!("  crash tail reconciled: {missing:?} recorded as BLOCKED");
}

/// 一次 run 只有一个结论，且只由轮次判定推出（Python 版 classify_outcome 的移植）。
fn classify_outcome(rounds: &[Value], max_rounds: u32) -> &'static str {
    let Some(last) = rounds.last() else {
        return "aborted";
    };
    match last.get("verdict").and_then(|v| v.as_str()) {
        Some("pass") => "complete",
        Some("blocked") => "blocked",
        _ => {
            if rounds.len() as u32 >= max_rounds {
                "budget-limited"
            } else {
                "failed"
            }
        }
    }
}

/// 写 outcome 与 report.json（与 Python 版同一份形状）。
fn finalize(run: &mut Run, outcome: &str) {
    run.state["outcome"] = json!(outcome);
    let _ = run.save_state();
    run.event("run/outcome", json!({"outcome": outcome}));

    let rounds = run.rounds();
    let verified: Vec<u64> = rounds
        .iter()
        .filter(|r| {
            r.get("verified").and_then(|v| v.as_bool()) == Some(true)
                && r.get("verdict").and_then(|v| v.as_str()) == Some("pass")
        })
        .filter_map(|r| r.get("n").and_then(|v| v.as_u64()))
        .collect();
    let acceptance: Vec<Value> = run
        .acceptance()
        .iter()
        .map(|a| {
            let id = a.get("id").and_then(|v| v.as_str()).unwrap_or("?");
            let last_ok = rounds
                .iter()
                .rev()
                .flat_map(|r| r.get("evidence").and_then(|e| e.as_array()).cloned().unwrap_or_default())
                .find(|e| e.get("acceptance_id").and_then(|v| v.as_str()) == Some(id))
                .and_then(|e| e.get("ok").cloned());
            json!({"id": id, "kind": a.get("kind"), "last_ok": last_ok})
        })
        .collect();
    let report = json!({
        "run_id": run.state.get("run_id"),
        "mode": run.state.get("mode"),
        "outcome": outcome,
        "rounds_started": run.budget().get("rounds_started").copied().unwrap_or(0),
        "verified_rounds": verified,
        "final_verdict": rounds.last().and_then(|r| r.get("verdict")).cloned(),
        "acceptance": acceptance,
        "code": run.state.get("code"),
        "generated_by": "harness-rs (Rust) -- 磁盘格式与 Python 版一致",
    });
    let path = run.dir.join("report.json");
    let _ = std::fs::write(
        &path,
        serde_json::to_string_pretty(&report).unwrap_or_default(),
    );
    println!("report: {}", path.display());
    println!("outcome: {outcome}");
}

fn cmd_verify(o: &Options) -> i32 {
    let Some(run_dir) = &o.run else {
        eprintln!("verify 需要 --run 与 --round");
        return EXIT_ABORTED;
    };
    let round = if o.round == 0 { 1 } else { o.round };
    let (code, lines) = checks::verify(Path::new(run_dir), round);
    for line in lines {
        println!("{line}");
    }
    code
}

fn cmd_diagnose(o: &Options) -> i32 {
    let Some(run_dir) = &o.run else {
        eprintln!("diagnose 需要 --run");
        return EXIT_ABORTED;
    };
    let (clean, problems, error) = checks::diagnose(Path::new(run_dir));
    if let Some(err) = error {
        eprintln!("error: {err}");
        return EXIT_ABORTED;
    }
    if clean {
        println!("clean: no problems found");
        EXIT_COMPLETE
    } else {
        for p in problems {
            println!(
                "[{}] {}: {}",
                p.get("severity").and_then(|v| v.as_str()).unwrap_or("?"),
                p.get("code").and_then(|v| v.as_str()).unwrap_or("?"),
                p.get("detail").and_then(|v| v.as_str()).unwrap_or("")
            );
        }
        1
    }
}

/// 生成一次性 serve 令牌。不引入 rand 依赖：用单调时钟 + 进程 id + 地址做
/// FNV-1a 混合，够本地服务区分调用方即可（真正的安全边界是「只绑回环 + 必须带令牌」）。
fn generate_serve_token() -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_le_bytes()
        .into_iter()
        .chain(std::process::id().to_le_bytes())
        .chain((generate_serve_token as *const () as usize).to_le_bytes())
    {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("yc-{hash:016x}-{}", std::process::id())
}

fn cmd_serve(o: &Options) -> i32 {
    let runs_root = o
        .runs_dir
        .clone()
        .map(PathBuf::from)
        .unwrap_or_else(default_run_root);
    // 独立 serve 默认必须有令牌：未显式设置时生成一次性 token 并落到 runs 目录，
    // 让本机脚本/调用方可读；进程内 Engine 直接调 server::serve()，不经过这里。
    // 唯一例外是显式开发豁免 `--allow-unauthenticated-loopback`（或环境变量），
    // 仅用于本地调试/回归脚本自起的临时服务，会打印醒目警告。
    let explicit_token = std::env::var("YC_HARNESS_TOKEN")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let anon = o.allow_anon
        || std::env::var("YC_HARNESS_ALLOW_ANON")
            .ok()
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    if explicit_token.is_none() {
        if anon {
            eprintln!(
                "警告：独立 serve 以 --allow-unauthenticated-loopback 运行，未设置令牌即可访问账本与提交任务；仅限本机开发使用。"
            );
        } else {
            let token = generate_serve_token();
            let token_path = runs_root.join(".harness-token");
            if let Some(parent) = token_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match std::fs::write(&token_path, token.as_bytes()) {
                Ok(_) => {
                    eprintln!("harness serve token: {token}");
                    eprintln!("  （已写入 {}，请把它放进 X-Harness-Token 头）", token_path.display());
                    std::env::set_var("YC_HARNESS_TOKEN", &token);
                }
                Err(error) => {
                    eprintln!("无法写入 serve 令牌文件 {}：{error}", token_path.display());
                    return EXIT_ABORTED;
                }
            }
        }
    }
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("harness-rs"));
    let templates_dir = server::resolve_templates_dir(&exe);
    let benchmarks_dir = server::resolve_benchmarks_dir(&exe);
    let cfg = server::ServerConfig {
        port: o.port,
        runs_root,
        exe,
        templates_dir,
        benchmarks_dir,
    };
    match server::serve(cfg) {
        Ok(_) => EXIT_COMPLETE,
        Err(e) => {
            eprintln!("{e}");
            EXIT_ABORTED
        }
    }
}

















