use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub struct WatchState {
    _watcher: Mutex<Option<RecommendedWatcher>>,
}

pub fn start(app: AppHandle) -> Result<WatchState, String> {
    let dir = crate::paths::ledger_home();
    let last = std::sync::Arc::new(Mutex::new(Instant::now() - Duration::from_secs(5)));
    let emit_state = last.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if res.is_err() {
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
        let _ = app.emit("ledger-changed", crate::paths::now_iso());
    })
    .map_err(|e| format!("启动文件监听失败：{e}"))?;

    watcher
        .watch(&dir, RecursiveMode::Recursive)
        .map_err(|e| format!("监听账本目录失败：{e}"))?;

    Ok(WatchState {
        _watcher: Mutex::new(Some(watcher)),
    })
}
