//! Context version history.
//!
//! Every managed persona/instruction rewrite already copies the previous file
//! into `~/.agent-ledger/backups`. This module records where that backup came
//! from and exposes listing/rollback so a bad persona or skill change can be
//! undone without hand-editing files.

use crate::paths;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub name: String,
    pub original: String,
    pub created_at: String,
    pub size: u64,
}

fn meta_path(backup: &Path) -> PathBuf {
    let mut name = backup.as_os_str().to_os_string();
    name.push(".meta.json");
    PathBuf::from(name)
}

/// Attach the original path to a backup file. Old backups without metadata are
/// still listed, but cannot be restored automatically.
pub fn record(original: &Path, backup: &Path) {
    let entry = HistoryEntry {
        name: backup
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        original: original.to_string_lossy().into_owned(),
        created_at: paths::now_iso(),
        size: std::fs::metadata(backup).map(|meta| meta.len()).unwrap_or(0),
    };
    if let Ok(text) = serde_json::to_string_pretty(&entry) {
        let _ = std::fs::write(meta_path(backup), text);
    }
}

pub fn list(limit: usize) -> Vec<HistoryEntry> {
    let Ok(entries) = std::fs::read_dir(paths::backups_dir()) else {
        return Vec::new();
    };
    let mut out: Vec<HistoryEntry> = entries
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .ends_with(".meta.json")
        })
        .filter_map(|entry| {
            std::fs::read_to_string(entry.path())
                .ok()
                .and_then(|text| serde_json::from_str::<HistoryEntry>(&text).ok())
        })
        .collect();
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    out.truncate(limit);
    out
}

/// Restore a backup over its original file. The current file is backed up
/// first so the restore itself can be undone.
pub fn restore(name: &str) -> Result<String, String> {
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("备份名不合法".into());
    }
    let backup = paths::backups_dir().join(name);
    if !backup.is_file() {
        return Err("备份文件不存在".into());
    }
    let meta: HistoryEntry = std::fs::read_to_string(meta_path(&backup))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or("该备份没有原始路径记录，无法自动还原")?;
    let original = Path::new(&meta.original);
    if !original.is_absolute() {
        return Err("备份中的原始路径不合法".into());
    }
    if original.exists() {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
        let safety = paths::backups_dir().join(format!("restore-{stamp}.bak"));
        std::fs::copy(original, &safety).map_err(|e| format!("备份当前文件失败：{e}"))?;
        record(original, &safety);
    }
    if let Some(parent) = original.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    std::fs::copy(&backup, original).map_err(|e| format!("还原失败：{e}"))?;
    Ok(format!("已还原 {}", original.display()))
}

#[tauri::command]
pub fn list_history(limit: Option<usize>) -> Vec<HistoryEntry> {
    list(limit.unwrap_or(50).clamp(1, 200))
}

#[tauri::command]
pub fn restore_history(name: String) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    restore(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_names() {
        assert!(restore("../secret").is_err());
        assert!(restore("a/b").is_err());
        assert!(restore("a\\b").is_err());
    }
}
