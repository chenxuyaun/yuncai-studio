//! 本地用户数据：资产目录（生成/修改图片存放处）与历史数据库文件定位。

use std::path::{Path, PathBuf};

use crate::ImageOperation;

/// 用户数据根目录：`%LOCALAPPDATA%/云章`（Windows），其他平台退回 `./data`。
///
/// `YZ_DATA_DIR` 可覆盖该路径：用于便携模式，以及让自动化验证（`scripts/verify-bridge-e2e.ps1`）
/// 在临时目录里跑，**不碰用户真实的历史与资产**。
pub fn default_data_root() -> PathBuf {
    if let Ok(dir) = std::env::var("YZ_DATA_DIR")
        && !dir.trim().is_empty()
    {
        return PathBuf::from(dir);
    }
    dirs::data_local_dir()
        .map(|dir| dir.join("云章"))
        .unwrap_or_else(|| PathBuf::from("./data"))
}

/// 统一的本地用户数据句柄：资产目录 + 历史库路径。
#[derive(Clone, Debug)]
pub struct UserData {
    root: PathBuf,
    assets_dir: PathBuf,
    history_db_path: PathBuf,
}

impl Default for UserData {
    fn default() -> Self {
        Self::new()
    }
}

impl UserData {
    pub fn new() -> Self {
        Self::at(default_data_root())
    }

    pub fn at(root: PathBuf) -> Self {
        let assets_dir = root.join("assets");
        let history_db_path = root.join("history.sqlite3");
        Self {
            root,
            assets_dir,
            history_db_path,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 资产目录（图片落盘处），不存在则创建。
    pub fn ensure_assets_dir(&self) -> std::io::Result<&Path> {
        std::fs::create_dir_all(&self.assets_dir)?;
        Ok(&self.assets_dir)
    }

    pub fn assets_dir(&self) -> &Path {
        &self.assets_dir
    }

    pub fn history_db_path(&self) -> &Path {
        &self.history_db_path
    }

    /// 分配一个唯一的资产路径。`ext` 可带或不带点号（如 `"png"` 或 `".png"`）。
    pub fn allocate_asset_path(&self, operation: ImageOperation, ext: &str) -> PathBuf {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let prefix = match operation {
            ImageOperation::Generate => "gen",
            ImageOperation::Edit => "edit",
        };
        let ext = ext.strip_prefix('.').unwrap_or(ext);
        self.assets_dir.join(format!("{prefix}-{id}.{ext}"))
    }
}
