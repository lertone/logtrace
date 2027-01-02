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
                || lower.starts_with("this is the gemini cli")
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
    // 统一口径：总量 = 输入 + 输出 + 缓存读 + 缓存写（与 Codex 的 total_tokens 一致）。
    // 0.14.0 及以前这里不含缓存读，导致 Claude 与 Codex 的总量不可比。
    pick("input_tokens")
        + pick("output_tokens")
        + pick("cache_read_input_tokens")
        + pick("cache_creation_input_tokens")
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
pub use messages::{read_messages, ChatMessage};
pub(crate) use messages::collect_messages;
pub use work::{agent_spans, work_spans_cached, work_spans_fast, AgentSpan, SessionWork};

/// 强制重扫：新建会话或回复结束后立刻拿到新条目，不等 30 秒缓存。
pub fn scan_fresh() -> Vec<AgentSession> {
    if let Ok(mut c) = cache().lock() {
        *c = None;
    }
    scan()
}

/// 从最近一次扫描结果里按 (agent_id, session_id) 找到完整会话（含 cwd）。
/// 历史读取接口只带 agent/session/source，没有 cwd 时靠这里补齐。
pub fn find_session(agent_id: &str, session_id: &str) -> Option<AgentSession> {
    let guard = cache().lock().ok()?;
    let (_, list) = guard.as_ref()?;
    list.iter()
        .find(|s| s.agent_id == agent_id && s.id == session_id)
        .cloned()
}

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
    // Claude Code 的会话文件按项目目录平铺在 ~/.claude/projects/<project>/*.jsonl。
    // 之前的 100 个上限会把较老的项目整体漏掉（154 个会话只统计到 101 个）；
    // 提高到 1000 并在超出时在列表底部给出提示，而不是静默截断。
    for file in newest_files(&claude_dir, "jsonl", 1000) {
        if let Some(s) = parse_claude_file(&file) {
            out.push(s);
        }
    }
    scan_codex(&mut out);
    // 新版 Copilot session-state 优先，旧 session-store.db 仅作历史兜底；
    // 同一 id 在后面统一去重，先出现的（events.jsonl）保留。
    scan_copilot_state(&mut out);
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
            "codebuddy-code",
            "CodeBuddy Code",
        ),
        (
            paths::expand("%APPDATA%/CodeBuddy/projects"),
            "codebuddy-code",
            "CodeBuddy Code",
        ),
        (
            paths::expand("%LOCALAPPDATA%/CodeBuddy/projects"),
            "codebuddy-code",
            "CodeBuddy Code",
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
    // 更多 CLI Agent：Gemini / Qwen / iFlow 共用 Gemini 会话格式，Kimi Code 用 wire.jsonl。
    scan_gemini_like(
        &mut out,
        paths::home().join(".gemini"),
        "gemini-cli",
        "Gemini CLI",
    );
    scan_gemini_like(
        &mut out,
        paths::home().join(".qwen"),
        "qwen-code",
        "Qwen Code",
    );
    scan_iflow(&mut out);
    scan_kimi(&mut out);
    scan_antigravity(&mut out);
    scan_qoder(&mut out);
    scan_trae_cli(&mut out);
    // 豆包 / MiniMax 等没有本地会话文件的 ACP CLI：通过 session/list 与元数据索引列会话。
    scan_acp_sessions(&mut out);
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
    // 同一会话可能同时来自本地会话文件、ACP session/list 和元数据索引：
    // 保留先出现的（文件扫描优先，历史读取更快），去掉重复项。
    let mut seen_sessions: HashSet<(String, String)> = HashSet::new();
    out.retain(|session| seen_sessions.insert((session.agent_id.clone(), session.id.clone())));
    // Keep the displayed agent name in sync with its id. This prevents a
    // session from showing "Codex" (and the OpenAI logo) under ZCode/OpenCode
    // just because the underlying store used a shared schema.
    for session in &mut out {
        let name = crate::detection::agent_name(&session.agent_id);
        if !name.is_empty() && name != session.agent_id {
            session.agent = name;
        }
    }
    // 没有有效工作目录（为空或目录已不存在）的会话续聊时会在错误目录启动，
    // 因而接不上原对话；这类条目在扫描时直接剔除，避免占位。
    // 只清理列表，不动 Agent 源文件。
    retain_with_path(&mut out);
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    // 保留全部会话（只做防失控的保险丝），避免用量/会话页因上限静默丢失数据。
    out.truncate(10_000);
    if let Ok(mut c) = cache().lock() {
        *c = Some((Instant::now(), out.clone()));
    }
    out
}

/// 路径为空或目录已不存在的会话无法续聊，也无法归属项目，统一在扫描结果里清掉。
fn retain_with_path(list: &mut Vec<AgentSession>) {
    list.retain(|s| {
        let cwd = s.cwd.trim();
        !cwd.is_empty() && Path::new(cwd).is_dir()
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str, cwd: &str) -> AgentSession {
        AgentSession {
            id: id.into(),
            cwd: cwd.into(),
            ..Default::default()
        }
    }

    #[test]
    fn pathless_sessions_are_dropped() {
        let live = std::env::temp_dir().join(format!("logtrace-live-{}", std::process::id()));
        fs::create_dir_all(&live).unwrap();
        let missing = std::env::temp_dir().join(format!("logtrace-gone-{}", std::process::id()));
        let _ = fs::remove_dir_all(&missing);
        let mut list = vec![
            sample("empty", ""),
            sample("blank", "   "),
            sample("missing", &missing.to_string_lossy()),
            sample("ok", &live.to_string_lossy()),
        ];
        retain_with_path(&mut list);
        let _ = fs::remove_dir_all(&live);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "ok");
    }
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
