//! 一次性文件授权句柄与路径读写安全校验模块。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

pub(crate) const MAX_DOCUMENT_BYTES: u64 = 5 * 1024 * 1024;

static FILE_GRANTS: LazyLock<Mutex<HashMap<u64, PathBuf>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static FILE_GRANT_SEQ: AtomicU64 = AtomicU64::new(1);

/// 签发一个一次性授权句柄（只由 Rust 端原生对话框调用）。
pub(crate) fn grant_file(path: PathBuf) -> u64 {
    let id = FILE_GRANT_SEQ.fetch_add(1, Ordering::Relaxed);
    FILE_GRANTS.lock().unwrap().insert(id, path);
    id
}

/// 消费句柄：取出授权路径并立即失效（单次使用）。
pub(crate) fn take_file_grant(id: u64) -> Option<PathBuf> {
    FILE_GRANTS.lock().unwrap().remove(&id)
}

/// 写路径白名单校验：禁止系统目录；数据目录内放行；外部仅放行本应用导出扩展名。
pub(crate) fn check_write_path(state_root: &Path, path: &str) -> Result<PathBuf, String> {
    let target = Path::new(path);
    for key in [
        "WINDIR",
        "SYSTEMROOT",
        "PROGRAMFILES",
        "ProgramFiles(x86)",
        "PROGRAMDATA",
    ] {
        if let Ok(dir) = std::env::var(key) {
            if normalized_starts_with(&dir, target) {
                return Err("不能写入系统目录".to_owned());
            }
        }
    }
    if normalized_starts_with(&state_root.display().to_string(), target) {
        return Ok(PathBuf::from(path));
    }
    let ext = target
        .extension()
        .and_then(|x| x.to_str())
        .map(|x| x.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "json" | "md" | "csv" | "txt" | "png" | "html" | "diff" | "mp4" | "webm" | "mov"
    ) {
        return Err(format!(
            "数据目录外只能导出 json/md/csv/txt/png/html/diff/mp4/webm/mov，不支持 .{ext}"
        ));
    }
    Ok(PathBuf::from(path))
}

/// 「p 是否位于 base 之下」的规范比较：两边都尝试 canonicalize（不存在时用父目录），
/// 避免 `dataDir\..\Windows` 这种拼字符串绕过。
pub(crate) fn normalized_starts_with(base: &str, p: &Path) -> bool {
    let base_canonical = canonical_prefix(Path::new(base));
    let p_canonical = canonical_prefix(p);
    p_canonical.starts_with(&base_canonical)
}

fn canonical_prefix(p: &Path) -> PathBuf {
    let absolute = if p.is_absolute() {
        p.to_path_buf()
    } else if let Ok(current_dir) = std::env::current_dir() {
        current_dir.join(p)
    } else {
        // If the current directory is unavailable, keep the original path so
        // callers fail closed when comparing it to an absolute policy root.
        return p.to_path_buf();
    };

    // Resolve every existing component as we walk. Once a component is
    // missing, retain it instead of dropping the suffix; later `..` parts
    // still pop from this resolved path. This preserves symlink resolution
    // for existing prefixes without treating every missing path as its
    // nearest existing parent.
    let mut resolved = PathBuf::new();
    for component in absolute.components() {
        match component {
            std::path::Component::Prefix(_) | std::path::Component::RootDir => {
                resolved.push(component.as_os_str());
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                let _ = resolved.pop();
            }
            std::path::Component::Normal(_) => {
                let candidate = resolved.join(component.as_os_str());
                resolved = candidate.canonicalize().unwrap_or(candidate);
            }
        }
    }
    resolved
}

/// 读路径白名单：规范化后必须仍在数据目录内。
pub(crate) fn within_data_root(root: &Path, path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    let root_text = root.display().to_string();
    if !normalized_starts_with(&root_text, p) {
        return Err("只能读应用数据目录内的文件".to_owned());
    }
    Ok(p.to_path_buf())
}

/// 写命令统一入口：有句柄 → 用句柄路径（并消费）；无句柄 → `check_write_path`。
pub(crate) fn authorized_write_path(
    state_root: &Path,
    grant: Option<u64>,
    path: &str,
) -> Result<PathBuf, String> {
    if let Some(id) = grant {
        return take_file_grant(id).ok_or_else(|| "授权句柄无效或已使用".to_owned());
    }
    check_write_path(state_root, path)
}

/// 读源的类型：决定扩展名白名单与体积上限。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SourceKind {
    Image,
    Video,
}

/// 无句柄时的读源校验：绝对路径 + 真实存在 + 扩展名白名单 + 体积上限 + 拒绝敏感/系统目录。
pub(crate) fn check_read_source_path(
    data_root: &Path,
    path: &str,
    kind: SourceKind,
) -> Result<PathBuf, String> {
    let target = Path::new(path);
    if path.trim().is_empty() {
        return Err("没有给文件路径".to_owned());
    }
    if path.chars().any(|ch| ch.is_control()) {
        return Err("路径里有不可见字符，已拒绝".to_owned());
    }
    if !target.is_absolute() {
        return Err("只接受绝对路径".to_owned());
    }
    for key in [
        "WINDIR",
        "SYSTEMROOT",
        "PROGRAMFILES",
        "ProgramFiles(x86)",
        "PROGRAMDATA",
    ] {
        if let Ok(dir) = std::env::var(key) {
            if normalized_starts_with(&dir, target) {
                return Err("不读系统目录里的文件".to_owned());
            }
        }
    }
    for key in ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME"] {
        if let Ok(home) = std::env::var(key) {
            for sensitive in [
                ".ssh",
                ".aws",
                ".gnupg",
                "Microsoft\\Credentials",
                "Google\\Chrome\\User Data",
                "Mozilla\\Firefox",
                "Microsoft\\Edge\\User Data",
            ] {
                let dir = Path::new(&home).join(sensitive);
                if normalized_starts_with(&dir.display().to_string(), target) {
                    return Err("这个目录属于凭据或浏览器配置，已拒绝读取".to_owned());
                }
            }
        }
    }
    if !target.exists() {
        return Err(format!("文件不存在：{}", target.display()));
    }
    if !target.is_file() {
        return Err("这不是一个文件".to_owned());
    }
    let ext = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    let (allowed, limit, label): (&[&str], u64, &str) = match kind {
        SourceKind::Image => (&["png", "jpg", "jpeg", "webp"], 50 * 1024 * 1024, "图片"),
        SourceKind::Video => (
            &["mp4", "mov", "mkv", "webm"],
            2 * 1024 * 1024 * 1024,
            "视频",
        ),
    };
    if !allowed.contains(&ext.as_str()) {
        return Err(format!(
            "只接受 {label}（{}），不支持 .{ext}",
            allowed.join(" / ")
        ));
    }
    let size = std::fs::metadata(target)
        .map(|meta| meta.len())
        .map_err(|error| format!("读不了文件信息：{error}"))?;
    if size > limit {
        return Err(format!(
            "{label}超过 {}MB，先压缩或换一个文件",
            limit / 1024 / 1024
        ));
    }
    if normalized_starts_with(&data_root.display().to_string(), target) {
        return Ok(target.to_path_buf());
    }
    Ok(target.to_path_buf())
}

/// 读源命令统一入口：有句柄 → 用句柄路径；无句柄 → 直接拒绝。
pub(crate) fn authorized_source_path(grant: Option<u64>, path: &str) -> Result<PathBuf, String> {
    match grant {
        Some(id) => take_file_grant(id).ok_or_else(|| "授权句柄无效或已使用".to_owned()),
        None => Err(format!(
            "没有授权句柄，已拒绝直接读取：{path}（请先通过应用内选择文件）"
        )),
    }
}

/// 导入文档的读路径白名单：只放行 json / srt / txt，且不在系统目录下。
pub(crate) fn check_document_read_path(path: &str) -> Result<PathBuf, String> {
    let target = Path::new(path);
    for key in [
        "WINDIR",
        "SYSTEMROOT",
        "PROGRAMFILES",
        "ProgramFiles(x86)",
        "PROGRAMDATA",
    ] {
        if let Ok(dir) = std::env::var(key) {
            if normalized_starts_with(&dir, target) {
                return Err("不能读系统目录里的文件".to_owned());
            }
        }
    }
    let ext = target
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "json" | "srt" | "txt") {
        return Err(format!("导入只支持 json / srt / txt，不支持 .{ext}"));
    }
    if !target.is_file() {
        return Err("找不到这个文件".to_owned());
    }
    Ok(target.to_path_buf())
}

/// 读取文档（拉片导入等）：优先使用一次性授权句柄；无句柄时仅允许受控数据目录内文件。
pub(crate) fn read_document_with_root(
    data_root: &Path,
    path: Option<&str>,
    grant: Option<u64>,
) -> Result<String, String> {
    let target = match grant {
        Some(id) => {
            let granted = take_file_grant(id).ok_or_else(|| "授权句柄无效或已使用".to_owned())?;
            check_document_read_path(&granted.to_string_lossy())?
        }
        None => {
            let raw = path
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "没有授权句柄，已拒绝直接读取文档（请先通过应用内选择文件）".to_owned()
                })?;
            let candidate = check_document_read_path(raw)?;
            if !normalized_starts_with(&data_root.display().to_string(), &candidate) {
                return Err(format!(
                    "没有授权句柄，已拒绝读取受控数据目录外的文件：{raw}"
                ));
            }
            candidate
        }
    };
    let meta = std::fs::metadata(&target).map_err(|error| format!("读不了文件信息：{error}"))?;
    if meta.len() > MAX_DOCUMENT_BYTES {
        return Err(format!(
            "文件超过 {}MB，先精简再导入",
            MAX_DOCUMENT_BYTES / 1024 / 1024
        ));
    }
    std::fs::read_to_string(&target).map_err(|error| format!("读取失败：{error}"))
}

#[cfg(test)]
mod document_read_tests {
    use super::*;

    #[test]
    fn missing_prefix_keeps_its_suffix_for_containment_checks() {
        let dir = std::env::temp_dir().join(format!("yc-path-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let sibling = dir.join("ordinary");
        std::fs::create_dir_all(&sibling).unwrap();
        let target = sibling.join("image.png");
        std::fs::write(&target, b"x").unwrap();
        let missing_sensitive_dir = dir.join("not-created").join("browser-data");

        assert!(
            !normalized_starts_with(&missing_sensitive_dir.display().to_string(), &target),
            "a missing policy root must not expand to its nearest existing parent"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn existing_prefix_still_matches_descendants() {
        let dir = std::env::temp_dir().join(format!("yc-path-{}", uuid::Uuid::new_v4().simple()));
        let sensitive_dir = dir.join("browser-data");
        std::fs::create_dir_all(&sensitive_dir).unwrap();
        let target = sensitive_dir.join("profile.json");
        std::fs::write(&target, b"{}").unwrap();

        assert!(normalized_starts_with(
            &sensitive_dir.display().to_string(),
            &target
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn document_read_path_whitelist() {
        let dir = std::env::temp_dir().join(format!("yc-doc-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let json = dir.join("拉片.json");
        std::fs::write(&json, "{}").unwrap();
        let srt = dir.join("subtitles.srt");
        std::fs::write(&srt, "1\n").unwrap();
        let png = dir.join("a.png");
        std::fs::write(&png, b"x").unwrap();

        assert!(check_document_read_path(&json.to_string_lossy()).is_ok());
        assert!(check_document_read_path(&srt.to_string_lossy()).is_ok());
        assert!(
            check_document_read_path(&png.to_string_lossy()).is_err(),
            "图片不是文档"
        );
        assert!(
            check_document_read_path(&dir.join("missing.json").to_string_lossy()).is_err(),
            "不存在的文件要拒"
        );
        let data_root = dir.join("data");
        std::fs::create_dir_all(&data_root).unwrap();
        let inside = data_root.join("inside.json");
        std::fs::write(&inside, "{}").unwrap();
        assert!(
            read_document_with_root(&data_root, Some(&json.to_string_lossy()), None).is_err(),
            "无句柄不得读取受控数据目录外的文件"
        );
        assert!(
            read_document_with_root(&data_root, Some(&inside.to_string_lossy()), None).is_ok(),
            "受控数据目录内允许直接读取"
        );
        let gid = grant_file(json.clone());
        assert_eq!(
            read_document_with_root(&data_root, None, Some(gid)).unwrap(),
            "{}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
