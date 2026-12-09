use crate::models::AgentSession;
use crate::paths;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

fn cache() -> &'static Mutex<Option<(Instant, Vec<AgentSession>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<AgentSession>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn iso_mtime(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Local> = t.into();
            dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

fn clean_title(text: &str) -> String {
    let line = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .find(|l| {
            if l.starts_with('<') || l.starts_with('{') || l.starts_with('}') {
                return false;
            }
            let lower = l.to_lowercase();
            !(lower.starts_with("os version")
                || lower.starts_with("shell:")
                || lower.starts_with("workspace folder")
                || lower.starts_with("note:")
                || lower.starts_with("identity")
                || lower.starts_with("the following identity")
                || lower.starts_with("project context")
                || lower.starts_with("ide theme")
                || lower.starts_with("available tools")
                || lower.starts_with("[session handoff")
                || lower.starts_with("== conversation replay")
                || lower.starts_with("chronological records")
                || lower.starts_with("some records omitted")
                || lower.starts_with("the host")
                || lower.starts_with("this conversation was previously driven")
                || lower.starts_with("this session is being continued")
                || lower.starts_with("=====")
                || lower.starts_with("</"))
        })
        .unwrap_or("");
    let mut out: String = line.chars().take(120).collect();
    if line.chars().count() > 120 {
        out.push('…');
    }
    out
}

/// Token counters recorded by agents in their session logs. Claude/Qoder put
/// them on `message.usage`; Codex uses a separate `token_usage_record`.
/// Missing counters stay 0 instead of being guessed from text length.
fn usage_tokens(value: &Value) -> i64 {
    let usage = value
        .get("message")
        .and_then(|m| m.get("usage"))
        .or_else(|| value.get("usage"));
    let Some(usage) = usage else { return 0 };
    let pick = |key: &str| usage.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
    pick("input_tokens")
        + pick("output_tokens")
        + pick("cache_creation_input_tokens")
        + pick("cache_read_input_tokens")
}

fn text_of(value: &Value) -> Option<String> {
    if let Some(s) = value.as_str() {
        if !s.trim().is_empty() {
            return Some(s.to_string());
        }
        return None;
    }
    if let Some(arr) = value.as_array() {
        for item in arr {
            if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                if !t.trim().is_empty() {
                    return Some(t.to_string());
                }
            }
        }
    }
    None
}

/// Claude logs usage on every assistant message. Reading only the head would
/// undercount long sessions, so totals are computed from the full file and
/// cached by mtime+size to keep rescans cheap.

mod agents;
mod messages;
mod work;

use agents::*;
pub use messages::read_messages;
pub use work::{work_spans_fast, SessionWork};

pub fn scan() -> Vec<AgentSession> {
    if let Ok(c) = cache().lock() {
        if let Some((at, list)) = c.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return list.clone();
            }
        }
    }
    let mut out: Vec<AgentSession> = Vec::new();
    let claude_dir = paths::home().join(".claude").join("projects");
    for file in newest_files(&claude_dir, "jsonl", 100) {
        if let Some(s) = parse_claude_file(&file) {
            out.push(s);
        }
    }
    scan_codex(&mut out);
    scan_copilot(&mut out);
    // Different installs use different data roots. Try the common per-user
    // locations instead of assuming this machine's layout.
    let mut workbuddy_dirs: HashSet<String> = HashSet::new();
    for (dir, id, name) in [
        (
            paths::home().join(".workbuddy").join("projects"),
            "workbuddy",
            "WorkBuddy",
        ),
        (
            paths::expand("%APPDATA%/WorkBuddy/projects"),
            "workbuddy",
            "WorkBuddy",
        ),
        (
            paths::expand("%LOCALAPPDATA%/WorkBuddy/projects"),
            "workbuddy",
            "WorkBuddy",
        ),
        (
            paths::home().join(".workbuddy-ai").join("projects"),
            "workbuddy-ai",
            "WorkBuddy AI",
        ),
        (
            paths::home().join(".codebuddy").join("projects"),
            "codebuddy",
            "CodeBuddy",
        ),
        (
            paths::expand("%APPDATA%/CodeBuddy/projects"),
            "codebuddy",
            "CodeBuddy",
        ),
        (
            paths::expand("%LOCALAPPDATA%/CodeBuddy/projects"),
            "codebuddy",
            "CodeBuddy",
        ),
    ] {
        if dir.is_dir() && workbuddy_dirs.insert(dir.to_string_lossy().to_lowercase()) {
            scan_workbuddy(&mut out, dir, id, name);
        }
    }
    let mut codebuddy_ids: HashSet<String> = HashSet::new();
    for db in [
        paths::expand("%APPDATA%/CodeBuddy CN/codebuddy-sessions.vscdb"),
        paths::expand("%APPDATA%/CodeBuddy/codebuddy-sessions.vscdb"),
        paths::expand("%LOCALAPPDATA%/CodeBuddy/codebuddy-sessions.vscdb"),
        paths::home()
            .join(".codebuddy")
            .join("codebuddy-sessions.vscdb"),
    ] {
        if db.is_file() {
            scan_codebuddy_db(&mut out, db, &mut codebuddy_ids);
        }
    }
    scan_opencode_db(
        &mut out,
        paths::home().join(".zcode").join("cli").join("db").join("db.sqlite"),
        "zcode",
        "ZCode",
    );
    scan_opencode_db(
        &mut out,
        paths::home()
            .join(".local")
            .join("share")
            .join("opencode")
            .join("opencode.db"),
        "opencode",
        "OpenCode",
    );
    scan_dsh(&mut out);
    scan_cindy(&mut out);
    scan_cursor(&mut out);
    scan_antigravity(&mut out);
    scan_minimax(&mut out);
    scan_qoder(&mut out);
    scan_doubao(&mut out);
    for (root, id, name) in [
        (
            paths::expand("%APPDATA%/Trae CN/User/workspaceStorage"),
            "trae-cn",
            "Trae CN",
        ),
        (
            paths::expand("%APPDATA%/Trae/User/workspaceStorage"),
            "trae",
            "Trae",
        ),
    ] {
        scan_trae(&mut out, root, id, name);
    }
    let mut trae_seen: HashSet<String> = out
        .iter()
        .filter(|s| s.agent_id == "trae-cn" || s.agent_id == "trae")
        .map(|s| s.cwd.replace('/', "\\").to_lowercase())
        .collect();
    for (db, id, name) in [
        (
            paths::expand("%APPDATA%/Trae CN/User/globalStorage/state.vscdb"),
            "trae-cn",
            "Trae CN",
        ),
        (
            paths::expand("%APPDATA%/Trae/User/globalStorage/state.vscdb"),
            "trae",
            "Trae",
        ),
    ] {
        if db.is_file() {
            scan_trae_trust(&mut out, &mut trae_seen, db, id, name);
        }
    }
    // Keep the displayed agent name in sync with its id. This prevents a
    // session from showing "Codex" (and the OpenAI logo) under ZCode/OpenCode
    // just because the underlying store used a shared schema.
    for session in &mut out {
        let name = crate::detection::agent_name(&session.agent_id);
        if !name.is_empty() && name != session.agent_id {
            session.agent = name;
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out.truncate(800);
    if let Ok(mut c) = cache().lock() {
        *c = Some((Instant::now(), out.clone()));
    }
    out
}

/// Non-blocking session list for snapshot builds. A cold cache returns an empty
/// list while a background thread scans; stale data is returned immediately
/// and refreshed asynchronously. This keeps the workbench responsive instead of
/// freezing for 10-15 seconds on the first snapshot.
pub fn scan_fast() -> Vec<AgentSession> {
    static REFRESHING: AtomicBool = AtomicBool::new(false);
    let cached = cache().lock().ok().and_then(|guard| guard.as_ref().cloned());
    if let Some((at, list)) = &cached {
        if at.elapsed() < Duration::from_secs(30) {
            return list.clone();
        }
    }
    if !REFRESHING.swap(true, Ordering::Relaxed) {
        std::thread::spawn(|| {
            let _ = scan();
            REFRESHING.store(false, Ordering::Relaxed);
        });
    }
    cached.map(|(_, list)| list).unwrap_or_default()
}
