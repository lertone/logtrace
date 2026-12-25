use crate::models::AppNotification;
use crate::paths;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

const MAX_ITEMS: usize = 80;

fn store_lock() -> &'static Mutex<Option<Vec<AppNotification>>> {
    static STORE: OnceLock<Mutex<Option<Vec<AppNotification>>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(None))
}

fn seen_keys() -> &'static Mutex<HashSet<String>> {
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SEEN.get_or_init(|| Mutex::new(HashSet::new()))
}

fn store_path() -> PathBuf {
    paths::ledger_home().join("notifications.json")
}

fn ensure_store(guard: &mut Option<Vec<AppNotification>>) {
    if guard.is_none() {
        let loaded = fs::read_to_string(store_path())
            .ok()
            .and_then(|text| serde_json::from_str::<Vec<AppNotification>>(&text).ok())
            .unwrap_or_default();
        *guard = Some(loaded);
    }
}

fn with_store<T>(edit: impl FnOnce(&mut Vec<AppNotification>) -> T) -> T {
    let mut guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    ensure_store(&mut guard);
    let items = guard.as_mut().expect("notification store initialized");
    let out = edit(items);
    if let Ok(text) = serde_json::to_string_pretty(&*items) {
        let path = store_path();
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(&path, text);
    }
    out
}

fn next_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("n-{ms}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

pub fn list() -> Vec<AppNotification> {
    let mut guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    ensure_store(&mut guard);
    guard.clone().unwrap_or_default()
}

/// 写入共享通知队列（供手机快照读取），并在电脑端弹系统通知 + 发应用内事件。
/// `dedupe_key` 相同的事件只通知一次，避免人工/监督两个观察者重复提醒。
pub fn push_and_notify(
    app: Option<&AppHandle>,
    dedupe_key: Option<&str>,
    kind: &str,
    title: &str,
    body: &str,
    agent_id: &str,
    session_id: &str,
    url: &str,
) -> Option<AppNotification> {
    if let Some(key) = dedupe_key {
        let mut seen = seen_keys().lock().unwrap_or_else(|e| e.into_inner());
        if !seen.insert(key.to_string()) {
            return None;
        }
    }
    let item = AppNotification {
        id: next_id(),
        kind: kind.to_string(),
        title: title.to_string(),
        body: body.chars().take(240).collect(),
        created_at: paths::now_iso(),
        agent_id: agent_id.to_string(),
        session_id: session_id.to_string(),
        url: url.to_string(),
    };
    with_store(|items| {
        items.push(item.clone());
        if items.len() > MAX_ITEMS {
            let overflow = items.len() - MAX_ITEMS;
            items.drain(0..overflow);
        }
    });
    crate::companion::notify_change();
    if let Some(app) = app {
        use tauri_plugin_notification::NotificationExt;
        let _ = app
            .notification()
            .builder()
            .title(&item.title)
            .body(&item.body)
            .show();
        let _ = app.emit("app-notification", &item);
    }
    Some(item)
}

pub fn chat_done_url(agent_id: &str, session_id: &str) -> String {
    if session_id.trim().is_empty() {
        return String::new();
    }
    format!(
        "/chat?sessionId={}&agentId={}",
        urlencode(session_id.trim()),
        urlencode(agent_id.trim())
    )
}

fn urlencode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}
