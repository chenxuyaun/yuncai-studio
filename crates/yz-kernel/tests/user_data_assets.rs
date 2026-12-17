//! 资产目录契约：`allocate_asset_path` 只**拼路径**，不建目录。
//!
//! 这是一次真实事故的回归测试：首次生成时资产目录还不存在，桌面层直接
//! `fs::write(allocate_asset_path(...))` → 写失败 → 任务状态「失败」，
//! 新装第一次生成必挂。修法是生成结果落盘前先 `ensure_assets_dir()`。
//! 这里把「先建目录、再写文件」这个顺序钉住，避免以后又有人只改一边。

use std::path::PathBuf;

use yz_kernel::{ImageOperation, UserData};

fn temp_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("yz-userdata-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

#[test]
fn writing_before_ensuring_dir_fails() {
    let root = temp_root("before");
    let data = UserData::at(root.clone());
    let path = data.allocate_asset_path(ImageOperation::Generate, "png");

    // 目录还没建：直接写必然失败（这正是修复前线上表现）。
    assert!(
        std::fs::write(&path, b"not-an-image").is_err(),
        "目录不存在时写入应当失败；若这里通过说明 allocate_asset_path 偷偷建了目录，测试前提已变"
    );
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn writing_after_ensuring_dir_succeeds() {
    let root = temp_root("after");
    let data = UserData::at(root.clone());
    data.ensure_assets_dir().expect("资产目录应当能创建");
    let path = data.allocate_asset_path(ImageOperation::Generate, "png");
    std::fs::write(&path, b"png-bytes").expect("建好目录后写入应当成功");
    assert!(path.is_file());
    assert!(path.starts_with(data.assets_dir()));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn allocated_paths_are_unique_and_prefixed() {
    let root = temp_root("unique");
    let data = UserData::at(root.clone());
    data.ensure_assets_dir().expect("资产目录应当能创建");
    let first = data.allocate_asset_path(ImageOperation::Generate, ".png");
    let second = data.allocate_asset_path(ImageOperation::Edit, "webp");
    assert_ne!(first, second);
    let first_name = first.file_name().unwrap().to_string_lossy();
    let second_name = second.file_name().unwrap().to_string_lossy();
    assert!(
        first_name.starts_with("gen-"),
        "生成资产应以 gen- 开头：{first_name}"
    );
    assert!(
        second_name.starts_with("edit-"),
        "修改资产应以 edit- 开头：{second_name}"
    );
    assert!(
        first_name.ends_with(".png"),
        "扩展名的点号应被规整：{first_name}"
    );
    let _ = std::fs::remove_dir_all(&root);
}
