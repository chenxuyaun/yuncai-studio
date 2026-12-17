//! 本机一键更新（方案 2）：
//! 对比当前运行程序与工作区 `target/release/bundle/nsis/` 下最新 NSIS 安装包，
//! 发现新构建时在界面直接提示「立即更新并重启」，后台静默执行 `/S` 覆盖安装并自动拉起新版。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalUpdateState {
    #[serde(default)]
    last_applied_setup_sha256: Option<String>,
    #[serde(default)]
    last_applied_at_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalUpdateStatus {
    pub has_update: bool,
    pub can_auto_apply: bool,
    pub current_version: String,
    pub current_exe_path: String,
    pub current_exe_mtime_secs: u64,
    pub installer_path: Option<String>,
    pub installer_name: Option<String>,
    pub installer_mtime_secs: Option<u64>,
    pub installer_size_bytes: Option<u64>,
    pub installer_sha256_short: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyLocalUpdateResult {
    pub launched: bool,
    pub will_exit: bool,
    pub installer_path: String,
    pub message: String,
}

fn state_file(data_root: &Path) -> PathBuf {
    data_root.join("saios").join("local-update-state.json")
}

fn load_state(data_root: &Path) -> LocalUpdateState {
    let path = state_file(data_root);
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[cfg(test)]
fn save_state(data_root: &Path, state: &LocalUpdateState) -> Result<(), String> {
    let path = state_file(data_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建更新状态目录失败：{e}"))?;
    }
    let text =
        serde_json::to_string_pretty(state).map_err(|e| format!("序列化更新状态失败：{e}"))?;
    fs::write(&path, text).map_err(|e| format!("写入更新状态失败：{e}"))
}

fn file_mtime_secs(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn file_sha256_hex(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut file =
        fs::File::open(path).map_err(|e| format!("读取文件失败（{}）：{e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取文件失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 定位工作区根目录：优先环境变量 `YC_LOCAL_UPDATE_WORKSPACE`，其次编译期 `CARGO_MANIFEST_DIR` 向上三层。
pub fn resolve_workspace_root() -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var("YC_LOCAL_UPDATE_WORKSPACE") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.parent()?.parent()?.parent()?.to_path_buf();
    if root.is_dir() { Some(root) } else { None }
}

/// 在 `<workspace>/target/release/bundle/nsis/` 中寻找最新的 `*-setup.exe`（优先 `云章工作室_`）。
pub fn find_latest_nsis_installer(workspace_root: &Path) -> Option<PathBuf> {
    let nsis_dir = workspace_root
        .join("target")
        .join("release")
        .join("bundle")
        .join("nsis");
    let entries = fs::read_dir(&nsis_dir).ok()?;
    let mut candidates: Vec<(bool, u64, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_owned();
        if !name.to_ascii_lowercase().ends_with("-setup.exe") {
            continue;
        }
        let preferred = name.starts_with("云章工作室");
        let mtime = file_mtime_secs(&path);
        candidates.push((preferred, mtime, path));
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    candidates.into_iter().next().map(|(_, _, p)| p)
}

/// 去掉 Windows `canonicalize()` 产生的 `\\?\` 扩展路径前缀，避免外部工具/ShellExecute 解析异常。
fn strip_windows_verbatim_prefix(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        s.into_owned()
    }
}

/// 核验安装包必须严格位于 `<workspace>/target/release/bundle/nsis/` 下且以 `-setup.exe` 结尾。
fn verify_installer_within_nsis(
    workspace_root: &Path,
    installer: &Path,
) -> Result<PathBuf, String> {
    let nsis_root = workspace_root
        .join("target")
        .join("release")
        .join("bundle")
        .join("nsis")
        .canonicalize()
        .map_err(|e| format!("找不到本地安装包目录：{e}"))?;
    let canon = installer
        .canonicalize()
        .map_err(|e| format!("找不到安装包文件：{e}"))?;
    if !canon.starts_with(&nsis_root) || !canon.is_file() {
        return Err("安全拦截：只允许执行工作区 target/release/bundle/nsis 内的安装包".into());
    }
    let lower_name = canon
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !lower_name.ends_with("-setup.exe") {
        return Err("安全拦截：目标文件不是有效的 NSIS 安装包".into());
    }
    Ok(canon)
}

/// 纯函数检查：对比当前运行的二进制与工作区最新构建。
pub fn check_local_update_with(
    data_root: &Path,
    workspace_root: Option<&Path>,
    current_exe: &Path,
) -> LocalUpdateStatus {
    let current_version = env!("CARGO_PKG_VERSION").to_owned();
    let current_exe_path = current_exe.to_string_lossy().into_owned();
    let current_exe_mtime_secs = file_mtime_secs(current_exe);

    let Some(ws) = workspace_root else {
        return LocalUpdateStatus {
            has_update: false,
            can_auto_apply: false,
            current_version,
            current_exe_path,
            current_exe_mtime_secs,
            installer_path: None,
            installer_name: None,
            installer_mtime_secs: None,
            installer_size_bytes: None,
            installer_sha256_short: None,
            reason: "未检测到本机源码工作区，无需本地更新".into(),
        };
    };

    let Some(installer) = find_latest_nsis_installer(ws) else {
        return LocalUpdateStatus {
            has_update: false,
            can_auto_apply: false,
            current_version,
            current_exe_path,
            current_exe_mtime_secs,
            installer_path: None,
            installer_name: None,
            installer_mtime_secs: None,
            installer_size_bytes: None,
            installer_sha256_short: None,
            reason: "工作区尚无已打包的 NSIS 安装包".into(),
        };
    };

    let installer_mtime = file_mtime_secs(&installer);
    let installer_size = fs::metadata(&installer).ok().map(|m| m.len()).unwrap_or(0);
    let installer_name = installer
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_owned);
    let setup_sha = file_sha256_hex(&installer).unwrap_or_default();
    let setup_sha_short = setup_sha.chars().take(12).collect::<String>();

    let release_exe = ws.join("target").join("release").join("yuncai-studio.exe");
    let current_name = current_exe
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_desktop_exe = current_name.contains("yuncai-studio");

    // 判断当前是否直接从 target/release 绿色运行
    let running_in_release_dir = current_exe
        .canonicalize()
        .ok()
        .zip(release_exe.canonicalize().ok())
        .is_some_and(|(a, b)| a == b);

    if running_in_release_dir {
        return LocalUpdateStatus {
            has_update: false,
            can_auto_apply: false,
            current_version,
            current_exe_path,
            current_exe_mtime_secs,
            installer_path: Some(installer.to_string_lossy().into_owned()),
            installer_name,
            installer_mtime_secs: Some(installer_mtime),
            installer_size_bytes: Some(installer_size),
            installer_sha256_short: Some(setup_sha_short),
            reason: "当前正直接运行最新编译的 release 程序".into(),
        };
    }

    let state = load_state(data_root);
    if !setup_sha.is_empty()
        && state.last_applied_setup_sha256.as_deref() == Some(setup_sha.as_str())
    {
        return LocalUpdateStatus {
            has_update: false,
            can_auto_apply: is_desktop_exe,
            current_version,
            current_exe_path,
            current_exe_mtime_secs,
            installer_path: Some(installer.to_string_lossy().into_owned()),
            installer_name,
            installer_mtime_secs: Some(installer_mtime),
            installer_size_bytes: Some(installer_size),
            installer_sha256_short: Some(setup_sha_short),
            reason: "已是本机最新构建版本".into(),
        };
    }

    // 与 target/release/yuncai-studio.exe 做二进制指纹对比，彻底杜绝安装刚结束时的误报
    let binary_differs = if is_desktop_exe && release_exe.is_file() {
        match (file_sha256_hex(current_exe), file_sha256_hex(&release_exe)) {
            (Ok(a), Ok(b)) => a != b,
            _ => installer_mtime > current_exe_mtime_secs.saturating_add(120),
        }
    } else {
        installer_mtime > current_exe_mtime_secs.saturating_add(120)
    };

    // 若二进制相同，说明已是最新
    if !binary_differs {
        return LocalUpdateStatus {
            has_update: false,
            can_auto_apply: is_desktop_exe,
            current_version,
            current_exe_path,
            current_exe_mtime_secs,
            installer_path: Some(installer.to_string_lossy().into_owned()),
            installer_name,
            installer_mtime_secs: Some(installer_mtime),
            installer_size_bytes: Some(installer_size),
            installer_sha256_short: Some(setup_sha_short),
            reason: "已是本机最新构建版本".into(),
        };
    }

    // 二进制不同且安装包时间不早于当前 exe（防止降级成更旧的包）
    let installer_is_newer = installer_mtime.saturating_add(60) >= current_exe_mtime_secs;
    let has_update = is_desktop_exe && installer_is_newer;
    let reason = if has_update {
        "检测到本机已编译更新的安装包，可一键静默更新并自动重启".to_owned()
    } else if !is_desktop_exe {
        "当前运行在本地服务/浏览器预览模式，可直接打开安装包升级桌面版".to_owned()
    } else {
        "当前版本已是最新".to_owned()
    };

    LocalUpdateStatus {
        has_update,
        can_auto_apply: has_update && cfg!(windows),
        current_version,
        current_exe_path,
        current_exe_mtime_secs,
        installer_path: Some(installer.to_string_lossy().into_owned()),
        installer_name,
        installer_mtime_secs: Some(installer_mtime),
        installer_size_bytes: Some(installer_size),
        installer_sha256_short: Some(setup_sha_short),
        reason,
    }
}

pub fn check_local_update(data_root: &Path) -> LocalUpdateStatus {
    let ws = resolve_workspace_root();
    let exe = std::env::current_exe().unwrap_or_default();
    check_local_update_with(data_root, ws.as_deref(), &exe)
}

/// 触发本机一键静默更新：
/// 1. 校验安装包严格在 `<workspace>/target/release/bundle/nsis/` 内；
/// 2. 记录该安装包 SHA-256 避免重启后重复弹窗；
/// 3. 启动独立 PowerShell 进程（所有路径通过环境变量传入，零命令注入）：等待当前 PID 退出 → 运行 `/S` 静默覆盖安装 → 自动拉起新版程序。
pub fn spawn_local_update(data_root: &Path) -> Result<ApplyLocalUpdateResult, String> {
    let ws = resolve_workspace_root().ok_or_else(|| "未找到本机工作区目录".to_owned())?;
    let current_exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
    let installer = find_latest_nsis_installer(&ws)
        .ok_or_else(|| "未找到最新安装包，请先执行一次 tauri build".to_owned())?;
    let safe_installer = verify_installer_within_nsis(&ws, &installer)?;
    let setup_sha = file_sha256_hex(&safe_installer)?;

    let current_name = current_exe
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_desktop_exe = current_name.contains("yuncai-studio");

    if !is_desktop_exe {
        return Err("当前运行在浏览器预览服务（saios_server）中，请在已安装的桌面版云章内点击更新，或直接运行安装包。".into());
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        // 关键修复：Windows PowerShell 5.1 在同时传入 DETACHED_PROCESS 时会无报错静默退出且不执行 -Command；
        // 使用 CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP + Stdio::null() 可无黑窗稳定执行并在父进程退出后存活。
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        let state_path = state_file(data_root);
        let log_path = data_root.join("saios").join("local-update.log");
        if let Some(parent) = log_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        let pid = std::process::id();
        let setup_arg = strip_windows_verbatim_prefix(&safe_installer);
        let relaunch_arg = strip_windows_verbatim_prefix(&current_exe);
        let state_arg = strip_windows_verbatim_prefix(&state_path);
        let log_arg = strip_windows_verbatim_prefix(&log_path);

        // 所有路径与校验值均通过环境变量传入，脚本内不拼接用户输入；
        // 仅当 NSIS 安装返回码为 0 时才写入 local-update-state.json，且无论成败均记录日志并拉起程序，绝不静默消失。
        let ps_script = concat!(
            "$ErrorActionPreference = 'Continue'; ",
            "$log = $env:YC_UPDATE_LOG; ",
            "function Write-UpdLog([string]$m) { ",
            "  try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding UTF8 } catch {} ",
            "}; ",
            "Write-UpdLog ('updater started waitPid=' + $env:YC_WAIT_PID + ' setup=' + $env:YC_SETUP_EXE); ",
            "$waitPid = [int]$env:YC_WAIT_PID; ",
            "for ($i = 0; $i -lt 100; $i++) { ",
            "  if (-not (Get-Process -Id $waitPid -ErrorAction SilentlyContinue)) { break } ",
            "  Start-Sleep -Milliseconds 250 ",
            "}; ",
            "Start-Sleep -Milliseconds 600; ",
            "$exitCode = -1; ",
            "try { ",
            "  $p = Start-Process -FilePath $env:YC_SETUP_EXE -ArgumentList '/S' -Wait -PassThru -ErrorAction Stop; ",
            "  $exitCode = [int]$p.ExitCode; ",
            "  Write-UpdLog ('installer exited code=' + $exitCode); ",
            "} catch { ",
            "  Write-UpdLog ('installer error=' + $_.Exception.Message); ",
            "}; ",
            "if ($exitCode -eq 0 -and $env:YC_STATE_FILE -and $env:YC_SETUP_SHA) { ",
            "  try { ",
            "    $ts = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()); ",
            "    $json = ('{\"lastAppliedSetupSha256\":\"' + $env:YC_SETUP_SHA + '\",\"lastAppliedAtSecs\":' + $ts + '}'); ",
            "    Set-Content -LiteralPath $env:YC_STATE_FILE -Value $json -Encoding UTF8; ",
            "    Write-UpdLog 'saved local-update-state.json'; ",
            "  } catch { Write-UpdLog ('save state error=' + $_.Exception.Message) } ",
            "}; ",
            "Start-Sleep -Milliseconds 700; ",
            "$relaunch = $env:YC_RELAUNCH_EXE; ",
            "if (-not ($relaunch -and (Test-Path -LiteralPath $relaunch))) { ",
            "  $fallback = Join-Path $env:LOCALAPPDATA '云章工作室\\yuncai-studio.exe'; ",
            "  if (Test-Path -LiteralPath $fallback) { $relaunch = $fallback } ",
            "}; ",
            "if ($relaunch -and (Test-Path -LiteralPath $relaunch)) { ",
            "  try { Start-Process -FilePath $relaunch -ErrorAction Stop; Write-UpdLog ('relaunched ' + $relaunch) } ",
            "  catch { Write-UpdLog ('relaunch error=' + $_.Exception.Message) } ",
            "} else { Write-UpdLog ('relaunch target missing: ' + $relaunch) }"
        );

        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                ps_script,
            ])
            .env("YC_WAIT_PID", pid.to_string())
            .env("YC_SETUP_EXE", &setup_arg)
            .env("YC_RELAUNCH_EXE", &relaunch_arg)
            .env("YC_STATE_FILE", &state_arg)
            .env("YC_SETUP_SHA", &setup_sha)
            .env("YC_UPDATE_LOG", &log_arg)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .spawn()
            .map_err(|e| format!("启动本机更新器失败：{e}"))?;

        Ok(ApplyLocalUpdateResult {
            launched: true,
            will_exit: true,
            installer_path: setup_arg,
            message: "已启动静默更新，窗口即将关闭并在安装完成后自动重新打开新版云章…".into(),
        })
    }

    #[cfg(not(windows))]
    {
        let _ = (data_root, setup_sha);
        Err("一键静默更新当前仅支持 Windows NSIS 安装版".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("yz-local-upd-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn detects_newer_installer_and_suppresses_after_applied_sha() {
        let root = temp_dir("detect");
        let data = root.join("data");
        let ws = root.join("ws");
        let nsis = ws
            .join("target")
            .join("release")
            .join("bundle")
            .join("nsis");
        fs::create_dir_all(&nsis).unwrap();
        fs::create_dir_all(ws.join("target").join("release")).unwrap();

        let current_exe = root.join("installed").join("yuncai-studio.exe");
        fs::create_dir_all(current_exe.parent().unwrap()).unwrap();
        fs::write(&current_exe, b"old-binary-v1").unwrap();

        let release_exe = ws.join("target").join("release").join("yuncai-studio.exe");
        fs::write(&release_exe, b"new-binary-v2").unwrap();

        let setup = nsis.join("云章工作室_0.1.0_x64-setup.exe");
        fs::write(&setup, b"nsis-installer-payload-v2").unwrap();

        let status = check_local_update_with(&data, Some(&ws), &current_exe);
        assert!(
            status.has_update,
            "different release binary should trigger update: {status:?}"
        );
        assert!(
            status
                .installer_path
                .as_deref()
                .unwrap()
                .ends_with("云章工作室_0.1.0_x64-setup.exe")
        );

        // 模拟应用完该安装包后再次检测，不应重复提示
        let sha = file_sha256_hex(&setup).unwrap();
        save_state(
            &data,
            &LocalUpdateState {
                last_applied_setup_sha256: Some(sha),
                last_applied_at_secs: 1,
            },
        )
        .unwrap();
        let after = check_local_update_with(&data, Some(&ws), &current_exe);
        assert!(!after.has_update, "same setup sha must not re-prompt");

        // 同二进制安装完成后即便清空 state 也不误报
        let _ = fs::remove_file(state_file(&data));
        fs::write(&current_exe, b"new-binary-v2").unwrap();
        let synced = check_local_update_with(&data, Some(&ws), &current_exe);
        assert!(
            !synced.has_update,
            "matching release exe sha must report up to date"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_installer_outside_nsis_dir() {
        let root = temp_dir("guard");
        let ws = root.join("ws");
        let nsis = ws
            .join("target")
            .join("release")
            .join("bundle")
            .join("nsis");
        fs::create_dir_all(&nsis).unwrap();
        let evil = root.join("evil-setup.exe");
        fs::write(&evil, b"x").unwrap();

        let err = verify_installer_within_nsis(&ws, &evil).unwrap_err();
        assert!(err.contains("安全拦截"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn strip_windows_verbatim_prefix_handles_drive_and_unc() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\D:\yuncai\setup.exe")),
            r"D:\yuncai\setup.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\srv\share\setup.exe")),
            r"\\srv\share\setup.exe"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"D:\yuncai\setup.exe")),
            r"D:\yuncai\setup.exe"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_powershell_hidden_new_group_executes_command() {
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        let root = temp_dir("ps-flag");
        let marker = root.join("ran.txt");
        let mut child = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Set-Content -LiteralPath $env:YC_MARKER -Value 'OK' -Encoding UTF8",
            ])
            .env("YC_MARKER", strip_windows_verbatim_prefix(&marker))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .spawn()
            .expect("spawn powershell");
        let status = child.wait().expect("wait powershell");
        assert!(status.success(), "powershell exited with {status}");
        let content =
            fs::read_to_string(&marker).expect("powershell must actually execute -Command");
        assert!(
            content.trim().contains("OK"),
            "unexpected content: {content}"
        );
        let _ = fs::remove_dir_all(&root);
    }
}
