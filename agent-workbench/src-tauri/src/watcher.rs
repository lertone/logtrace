use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub struct WatchState {
    _watcher: Mutex<Option<RecommendedWatcher>>,
}

/// 只有真正会改变界面数据的文件才触发刷新；必须在节流窗口之前判断，
/// 否则网关高频写 llm-calls.jsonl / 临时文件会占满节流窗口、挤掉正常事件。
fn should_refresh_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.is_empty() || name.starts_with("llm-calls") {
        return false;
    }
    if [".tmp", ".log", ".lock", ".bak", ".swp"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
    {
        return false;
    }
    !path.components().any(|component| {
        let part = component.as_os_str().to_string_lossy().to_ascii_lowercase();
        part == "attachments"
            || part.starts_with(".git")
            || part == "backups"
            // 由后台生成的 Agent 上下文与日志不是账本数据，写入它们不应让
            // 桌面/手机反复重建快照。
            || part == "agents"
            || part == "logs"
    })
}

pub fn start(app: AppHandle) -> Result<WatchState, String> {
    let dir = crate::paths::ledger_home();
    let last = std::sync::Arc::new(Mutex::new(Instant::now() - Duration::from_secs(5)));
    let emit_state = last.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else {
            return;
        };
        // 先按路径过滤，再进入 200ms 节流；避免非账本文件占用节流名额。
        if !event.paths.iter().any(|path| should_refresh_path(path)) {
            return;
        }
        let mut guard = match emit_state.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if guard.elapsed() < Duration::from_millis(200) {
            return;
        }
        *guard = Instant::now();
        drop(guard);
        // 账本目录里的真实数据写入要让桌面和手机双方立刻看到最新数据，
        // 而不是等下一次别的操作触发刷新。
        crate::commands::invalidate_snapshot_cache();
        let _ = app.emit("ledger-changed", crate::paths::now_iso());
        crate::companion::notify_change();
    })
    .map_err(|e| format!("启动文件监听失败：{e}"))?;

    watcher
        .watch(&dir, RecursiveMode::Recursive)
        .map_err(|e| format!("监听账本目录失败：{e}"))?;

    Ok(WatchState {
        _watcher: Mutex::new(Some(watcher)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn ignores_gateway_and_temp_files_before_throttle() {
        assert!(!should_refresh_path(&PathBuf::from("/ledger/llm-calls.jsonl")));
        assert!(!should_refresh_path(&PathBuf::from("/ledger/ledger.jsonl.tmp")));
        assert!(!should_refresh_path(&PathBuf::from("/ledger/error.log")));
        assert!(!should_refresh_path(&PathBuf::from("/ledger/attachments/a.png")));
        assert!(!should_refresh_path(&PathBuf::from("/ledger/backups/skill-1/SKILL.md")));
        assert!(should_refresh_path(&PathBuf::from("/ledger/ledger.jsonl")));
        assert!(should_refresh_path(&PathBuf::from("/ledger/notifications.json")));
        assert!(should_refresh_path(&PathBuf::from("/ledger/chat-sessions.json")));
    }
}
