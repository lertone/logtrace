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
fn claude_total_tokens(path: &Path) -> i64 {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, u64, i64)>>> = OnceLock::new();
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    let Ok(modified) = meta.modified() else {
        return 0;
    };
    let stamp = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let len = meta.len();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, total)) = map.get(path) {
            if *m == stamp && *l == len {
                return *total;
            }
        }
    }
    let Ok(file) = File::open(path) else {
        return 0;
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let mut total = 0i64;
    while reader.read_line(&mut line).ok().unwrap_or(0) > 0 {
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            total += usage_tokens(&v);
        }
        line.clear();
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, total));
    }
    total
}

fn parse_claude_file(path: &Path) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut line = String::new();
    let mut lines = 0;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 400 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                if cwd.is_empty() {
                    cwd = c.to_string();
                }
            }
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if typ == "user" || typ == "assistant" {
                count += 1;
                if typ == "user" && title.is_empty() {
                    if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
                        if let Some(text) = text_of(content) {
                            let t = clean_title(&text);
                            if !t.is_empty()
                                && !t.contains("system-reminder")
                                && !t.contains("local-command")
                            {
                                title = t;
                            }
                        }
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            path.parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
    Some(AgentSession {
        id,
        agent_id: "claude-code".into(),
        agent: "Claude Code".into(),
        title: if title.is_empty() { "（无标题会话）".into() } else { title },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens: claude_total_tokens(path),
    })
}

fn parse_qoder_file(path: &Path, agent_id: &str, agent_name: &str) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut tokens = 0i64;
    let mut lines = 0usize;
    let mut line = String::new();
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 200 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            tokens += usage_tokens(&v);
            if typ == "workspace-directories" && cwd.is_empty() {
                if let Some(dir) = v
                    .get("directories")
                    .and_then(|d| d.as_array())
                    .and_then(|a| a.first())
                    .and_then(|x| x.as_str())
                {
                    cwd = dir.to_string();
                }
            }
            if cwd.is_empty() {
                if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                    cwd = c.to_string();
                }
            }
            if typ == "user" || typ == "assistant" {
                count += 1;
            }
            if typ == "user" && title.is_empty() {
                if let Some(text) = v
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(text_of)
                {
                    let t = clean_title(&text);
                    if !t.is_empty() && !t.contains("system-reminder") {
                        title = t;
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() {
            "（无标题会话）".into()
        } else {
            title
        },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens,
    })
}

fn newest_files(dir: &Path, ext: &str, limit: usize) -> Vec<PathBuf> {
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = stack.pop() {
        if depth > 4 || files.len() > 600 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push((p, depth + 1));
            } else if p.extension().map(|x| x == ext).unwrap_or(false) {
                if let Ok(meta) = e.metadata() {
                    if let Ok(t) = meta.modified() {
                        files.push((t, p));
                    }
                }
            }
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.into_iter().take(limit).map(|(_, p)| p).collect()
}

/// Cache a full-file token sum by mtime+size. WorkBuddy and Cindy record usage
/// on every step, so the head-only metadata scan cannot produce a total.
fn cached_file_total(path: &Path, compute: fn(&Path) -> i64) -> i64 {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, u64, i64)>>> = OnceLock::new();
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    let Ok(modified) = meta.modified() else {
        return 0;
    };
    let stamp = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let len = meta.len();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, total)) = map.get(path) {
            if *m == stamp && *l == len {
                return *total;
            }
        }
    }
    let total = compute(path);
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, total));
    }
    total
}

fn each_jsonl(path: &Path, mut visit: impl FnMut(&Value)) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let reader = BufReader::new(file);
    for line in reader.lines().flatten() {
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            visit(&value);
        }
    }
}

fn sum_workbuddy_tokens(path: &Path) -> i64 {
    let mut total = 0i64;
    each_jsonl(path, |value| {
        let Some(provider) = value.get("providerData") else {
            return;
        };
        let usage_total = provider
            .get("usage")
            .and_then(|usage| usage.get("totalTokens"))
            .and_then(|x| x.as_i64());
        let raw_total = provider
            .get("rawUsage")
            .and_then(|usage| usage.get("total_tokens"))
            .and_then(|x| x.as_i64());
        // WorkBuddy writes the session's cumulative counter on every step, so
        // the last value is the session total. Summing lines multiplied one
        // 200k-token session into billions of fake tokens.
        total = total.max(usage_total.or(raw_total).unwrap_or(0));
    });
    total
}

fn sum_cindy_tokens(path: &Path) -> i64 {
    let mut total = 0i64;
    each_jsonl(path, |value| {
        let usage = value
            .get("message")
            .and_then(|message| message.get("usage"))
            .or_else(|| value.get("usage"));
        let Some(usage) = usage else { return };
        let total_tokens = usage.get("totalTokens").and_then(|x| x.as_i64());
        total += total_tokens.unwrap_or_else(|| {
            usage.get("input").and_then(|x| x.as_i64()).unwrap_or(0)
                + usage.get("output").and_then(|x| x.as_i64()).unwrap_or(0)
        });
    });
    total
}

fn parse_workbuddy_file(path: &Path, agent_id: &str, agent_name: &str) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut line = String::new();
    let mut lines = 0;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 400 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("");
            if typ == "message" {
                if role == "user" || role == "assistant" {
                    count += 1;
                }
                if role == "user" && title.is_empty() {
                    if let Some(content) = v.get("content") {
                        if let Some(text) = text_of(content) {
                            if let Some(idx) = text.find("Workspace Folder:") {
                                let rest = &text[idx + "Workspace Folder:".len()..];
                                cwd = rest.lines().next().unwrap_or("").trim().to_string();
                            }
                            // WorkBuddy 把身份/环境塞在 <system-reminder> 里，真实用户输入
                            // 位于 <user_query> 标签内。
                            let body = if let Some(start) = text.find("<user_query>") {
                                let rest = &text[start + "<user_query>".len()..];
                                match rest.find("</user_query>") {
                                    Some(end) => &rest[..end],
                                    None => rest,
                                }
                            } else {
                                match text.rfind("</system-reminder>") {
                                    Some(pos) => &text[pos + "</system-reminder>".len()..],
                                    None => text.as_str(),
                                }
                            };
                            let t = clean_title(body);
                            if !t.is_empty() {
                                title = t;
                            } else if !text.contains("<system-reminder") {
                                let t = clean_title(&text);
                                if !t.is_empty() {
                                    title = t;
                                }
                            }
                        }
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            path.parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() { "（无标题会话）".into() } else { title },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens: 0,
    })
}

fn scan_workbuddy(out: &mut Vec<AgentSession>, dir: PathBuf, agent_id: &str, agent_name: &str) {
    if !dir.is_dir() {
        return;
    }
    // Token totals require a full-file scan, so only the newest sessions pay
    // that cost; older entries keep metadata but report 0.
    for (index, file) in newest_files(&dir, "jsonl", 80).into_iter().enumerate() {
        if let Some(mut session) = parse_workbuddy_file(&file, agent_id, agent_name) {
            if index < 24 {
                session.tokens = cached_file_total(&file, sum_workbuddy_tokens);
            }
            out.push(session);
        }
    }
}

fn read_head(path: &Path, bytes: u64) -> String {
    let Ok(file) = File::open(path) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = file.take(bytes).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn read_tail(path: &Path, bytes: u64) -> String {
    let Ok(mut file) = File::open(path) else {
        return String::new();
    };
    let Ok(meta) = file.metadata() else {
        return String::new();
    };
    let start = meta.len().saturating_sub(bytes);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = file.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    if start == 0 {
        return text;
    }
    // Drop the first line: the byte offset may land in the middle of a UTF-8
    // character or a JSON line.
    text.split_once('\n')
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_default()
}

/// Codex records cumulative thread usage in `token_usage_record` lines. We
/// only read the file head (for cwd) and tail (for the last cumulative total),
/// so a 50 MB rollout does not get parsed line by line.
fn codex_usage_map() -> HashMap<String, (String, i64)> {
    let mut map: HashMap<String, (String, i64)> = HashMap::new();
    let dir = paths::home().join(".codex").join("sessions");
    for file in newest_files(&dir, "jsonl", 48) {
        // session_meta includes the full base instructions and routinely
        // exceeds 12 KB; read enough to keep that first JSON line complete.
        let head = read_head(&file, 128 * 1024);
        let mut cwd = String::new();
        let mut ids: Vec<String> = Vec::new();
        for line in head.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if v.get("type").and_then(|x| x.as_str()) != Some("session_meta") {
                continue;
            }
            let payload = v.get("payload").cloned().unwrap_or_default();
            if let Some(c) = payload.get("cwd").and_then(|x| x.as_str()) {
                cwd = c.to_string();
            }
            for key in ["session_id", "id"] {
                if let Some(id) = payload.get(key).and_then(|x| x.as_str()) {
                    if !id.is_empty() && !ids.iter().any(|x| x == id) {
                        ids.push(id.to_string());
                    }
                }
            }
            break;
        }
        if ids.is_empty() {
            continue;
        }
        let tail = read_tail(&file, 512 * 1024);
        let mut total = 0i64;
        let mut usage_ids: Vec<String> = Vec::new();
        for line in tail.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if v.get("type").and_then(|x| x.as_str()) != Some("token_usage_record") {
                continue;
            }
            let Some(payload) = v.get("payload") else { continue };
            let usage = payload
                .get("thread_token_usage")
                .or_else(|| payload.get("turn_token_usage"))
                .or_else(|| payload.get("usage"));
            if let Some(usage) = usage {
                total = usage
                    .get("total_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or_else(|| {
                        usage.get("input_tokens").and_then(|x| x.as_i64()).unwrap_or(0)
                            + usage.get("output_tokens").and_then(|x| x.as_i64()).unwrap_or(0)
                    });
            }
            for key in ["thread_id", "session_id"] {
                if let Some(id) = payload.get(key).and_then(|x| x.as_str()) {
                    if !id.is_empty() && !usage_ids.iter().any(|x| x == id) {
                        usage_ids.push(id.to_string());
                    }
                }
            }
        }
        for id in ids.iter().chain(usage_ids.iter()) {
            map.entry(id.clone())
                .and_modify(|(known_cwd, known_total)| {
                    if total > *known_total {
                        *known_total = total;
                    }
                    if known_cwd.is_empty() {
                        *known_cwd = cwd.clone();
                    }
                })
                .or_insert_with(|| (cwd.clone(), total));
        }
    }
    map
}

fn scan_codex(out: &mut Vec<AgentSession>) {
    let path = paths::home().join(".codex").join("session_index.jsonl");
    let Ok(file) = File::open(&path) else { return };
    let usage = codex_usage_map();
    let reader = BufReader::new(file.take(2 * 1024 * 1024));
    for line in reader.lines().flatten().take(400) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
        let title = v
            .get("thread_name")
            .and_then(|x| x.as_str())
            .unwrap_or("（无标题会话）");
        let updated = v
            .get("updated_at")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        if id.is_empty() {
            continue;
        }
        let (cwd, tokens) = usage.get(id).cloned().unwrap_or_default();
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id: id.to_string(),
            agent_id: "codex".into(),
            agent: "Codex".into(),
            title: title.to_string(),
            project,
            cwd,
            updated_at: updated.to_string(),
            message_count: 0,
            source: path.to_string_lossy().into_owned(),
            tokens,
        });
    }
}

fn ms_to_iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

/// OpenCode and ZCode share the same session schema (ZCode is a fork).
fn scan_opencode_db(
    out: &mut Vec<AgentSession>,
    db_path: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let mut counts: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT session_id, COUNT(*) FROM message GROUP BY session_id") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                counts.insert(row.0, row.1);
            }
        }
    }
    // OpenCode/ZCode keep per-session token counters. Missing columns in older
    // schemas simply fall back to 0.
    let mut tokens_map: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, COALESCE(tokens_input,0)+COALESCE(tokens_output,0)+COALESCE(tokens_reasoning,0)+COALESCE(tokens_cache_read,0)+COALESCE(tokens_cache_write,0) FROM session",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                tokens_map.insert(row.0, row.1);
            }
        }
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, COALESCE(parent_id, ''), directory, title, time_created, time_updated \
         FROM session ORDER BY time_updated DESC LIMIT 200",
    ) else {
        return;
    };
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, i64>(5)?,
        ))
    });
    let Ok(rows) = rows else { return };
    for row in rows.flatten() {
        let (id, _parent, directory, title, created, updated) = row;
        let project = Path::new(&directory)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id: id.clone(),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title: if title.trim().is_empty() {
                format!("{agent_name} 会话")
            } else {
                title
            },
            project,
            cwd: directory,
            updated_at: ms_to_iso(updated.max(created)),
            message_count: counts.get(&id).copied().unwrap_or(0) as usize,
            source: db_path.to_string_lossy().into_owned(),
            tokens: tokens_map.get(&id).copied().unwrap_or(0),
        });
    }
}

/// CodeBuddy CN stores conversation metadata (not message bodies) in a small
/// SQLite ItemTable. WorkBuddy uses a different store (~/.workbuddy), so this
/// keeps the two products from being merged into one list.
/// GitHub Copilot CLI/Desktop stores sessions, turns and usage in one SQLite
/// file. This is where the local conversation history and token totals live.
fn scan_copilot(out: &mut Vec<AgentSession>) {
    use rusqlite::OpenFlags;
    let db_path = paths::home().join(".copilot").join("session-store.db");
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));
    let mut counts: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT session_id, COUNT(*) FROM turns GROUP BY session_id") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                counts.insert(row.0, row.1);
            }
        }
    }
    let mut tokens_map: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT session_id, COALESCE(SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0)+COALESCE(reasoning_tokens,0)),0) FROM assistant_usage_events GROUP BY session_id",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                tokens_map.insert(row.0, row.1);
            }
        }
    }
    let Ok(mut stmt) =
        conn.prepare("SELECT id, cwd, COALESCE(summary,''), updated_at FROM sessions ORDER BY updated_at DESC LIMIT 120")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    }) else {
        return;
    };
    for row in rows.flatten() {
        let (id, cwd, summary, updated_at) = row;
        if id.is_empty() || cwd.is_empty() {
            continue;
        }
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let message_count = counts.get(&id).copied().unwrap_or(0) as usize;
        let tokens = tokens_map.get(&id).copied().unwrap_or(0);
        out.push(AgentSession {
            id,
            agent_id: "copilot-cli".into(),
            agent: "GitHub Copilot".into(),
            title: if summary.trim().is_empty() {
                "Copilot 会话".into()
            } else {
                summary
            },
            project,
            cwd,
            updated_at,
            message_count,
            source: db_path.to_string_lossy().into_owned(),
            tokens,
        });
    }
}

fn scan_codebuddy_db(
    out: &mut Vec<AgentSession>,
    db_path: PathBuf,
    seen_ids: &mut HashSet<String>,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let Ok(mut stmt) =
        conn.prepare("SELECT value FROM ItemTable WHERE key LIKE 'session:%' LIMIT 200")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return;
    };
    for value in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&value) else {
            continue;
        };
        let cwd = v.get("cwd").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            continue;
        }
        let id = v
            .get("conversationId")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            continue;
        }
        let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").trim();
        let updated = v.get("updatedAt").and_then(|x| x.as_i64()).unwrap_or(0);
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "codebuddy".into(),
            agent: "CodeBuddy".into(),
            title: if title.is_empty() {
                "CodeBuddy 会话".into()
            } else {
                title.to_string()
            },
            project,
            cwd,
            updated_at: ms_to_iso(updated),
            message_count: 0,
            source: db_path.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

fn scan_dsh(out: &mut Vec<AgentSession>) {
    let dir = paths::home()
        .join(".dsh")
        .join("storages")
        .join("session_projcache")
        .join("sessions");
    for file in newest_files(&dir, "json", 80) {
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        let record = v.get("record");
        let identity = record.and_then(|r| r.get("identity"));
        let cwd = identity
            .and_then(|i| i.get("cwd"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let created = identity
            .and_then(|i| i.get("createdAt"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        let rows = record.and_then(|r| r.get("rows"));
        let title = rows
            .and_then(|r| r.get("title"))
            .and_then(|r| r.get("val"))
            .and_then(|x| {
                x.as_str().or_else(|| x.get("text").and_then(|t| t.as_str()))
            })
            .or_else(|| {
                rows.and_then(|r| r.get("titleInput"))
                    .and_then(|r| r.get("val"))
                    .and_then(|r| r.get("first"))
                    .and_then(|x| {
                        x.as_str().or_else(|| x.get("text").and_then(|t| t.as_str()))
                    })
            })
            .unwrap_or("")
            .to_string();
        let id = file
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "deepseek-cli".into(),
            agent: "DeepSeek Harness".into(),
            title: if title.trim().is_empty() {
                "DeepSeek Harness 会话".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at: if iso_mtime(&file).is_empty() {
                ms_to_iso(created)
            } else {
                iso_mtime(&file)
            },
            message_count: 0,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

fn scan_cindy(out: &mut Vec<AgentSession>) {
    let dirs = [
        paths::expand("%APPDATA%/Cindy/pi-agent-home/sessions"),
        paths::expand("%APPDATA%/CindyGlobal/pi-agent-home/sessions"),
    ];
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        for (index, file) in newest_files(&dir, "jsonl", 80).into_iter().enumerate() {
            let Ok(file_handle) = File::open(&file) else { continue };
            let reader = BufReader::new(file_handle.take(256 * 1024));
            let mut cwd = String::new();
            let mut title = String::new();
            let mut count = 0usize;
            let mut lines = 0;
            for line in reader.lines().flatten() {
                lines += 1;
                if lines > 500 {
                    break;
                }
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if typ == "session" {
                    cwd = v
                        .get("cwd")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                }
                if typ == "message" {
                    let role = v
                        .get("message")
                        .and_then(|m| m.get("role"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    if role == "user" {
                        count += 1;
                        if title.is_empty() {
                            if let Some(content) = v
                                .get("message")
                                .and_then(|m| m.get("content"))
                            {
                                if let Some(text) = text_of(content) {
                                    let body = if let Some(start) = text.find("<user_query>") {
                                        let rest = &text[start + "<user_query>".len()..];
                                        rest.split("</user_query>").next().unwrap_or(rest)
                                    } else {
                                        text.as_str()
                                    };
                                    title = clean_title(body);
                                }
                            }
                        }
                    } else if role == "assistant" {
                        count += 1;
                    }
                }
            }
            if title.is_empty() && count == 0 {
                continue;
            }
            let id = file
                .file_stem()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let project = Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            out.push(AgentSession {
                id,
                agent_id: "cindy".into(),
                agent: "Cindy".into(),
                title: if title.is_empty() {
                    "（无标题会话）".into()
                } else {
                    title
                },
                project,
                cwd,
                updated_at: iso_mtime(&file),
                message_count: count,
                source: file.to_string_lossy().into_owned(),
                tokens: if index < 24 {
                    cached_file_total(&file, sum_cindy_tokens)
                } else {
                    0
                },
            });
        }
    }
}

fn cursor_slug_path(slug: &str) -> String {
    // Cursor encodes C:\Users\HP\proj as c-Users-HP-proj; hyphens inside folder
    // names are ambiguous, so only trust the decode when the path exists.
    let mut chars = slug.chars();
    let Some(drive) = chars.next() else {
        return String::new();
    };
    if !drive.is_ascii_alphabetic() {
        return String::new();
    }
    let rest: String = chars.collect();
    let candidate = format!(
        "{}:\\{}",
        drive.to_ascii_uppercase(),
        rest.trim_start_matches('-').replace('-', "\\")
    );
    if Path::new(&candidate).exists() {
        candidate
    } else {
        String::new()
    }
}

fn scan_cursor(out: &mut Vec<AgentSession>) {
    let root = paths::home().join(".cursor").join("projects");
    for file in newest_files(&root, "jsonl", 80) {
        let Ok(file_handle) = File::open(&file) else { continue };
        let reader = BufReader::new(file_handle.take(256 * 1024));
        let mut title = String::new();
        let mut count = 0usize;
        let mut lines = 0;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 500 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("");
            if role == "user" || role == "assistant" {
                count += 1;
            }
            if role == "user" && title.is_empty() {
                if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
                    if let Some(text) = text_of(content) {
                        let body = if let Some(start) = text.find("<user_query>") {
                            let rest = &text[start + "<user_query>".len()..];
                            rest.split("</user_query>").next().unwrap_or(rest)
                        } else {
                            text.as_str()
                        };
                        title = clean_title(body);
                    }
                }
            }
        }
        if title.is_empty() && count == 0 {
            continue;
        }
        let slug = file
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let cwd = cursor_slug_path(&slug);
        let project = if cwd.is_empty() {
            slug
        } else {
            Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        let id = file
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "cursor".into(),
            agent: "Cursor".into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at: iso_mtime(&file),
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

fn scan_antigravity(out: &mut Vec<AgentSession>) {    let root = paths::home()
        .join(".gemini")
        .join("antigravity")
        .join("brain");
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten().take(80) {
        let conv = entry.path();
        if !conv.is_dir() {
            continue;
        }
        let file = conv
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if !file.is_file() {
            continue;
        }
        let Ok(file_handle) = File::open(&file) else { continue };
        let reader = BufReader::new(file_handle.take(256 * 1024));
        let mut title = String::new();
        let mut count = 0usize;
        let mut lines = 0;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 400 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if typ == "USER_INPUT" {
                count += 1;
                if title.is_empty() {
                    let content = v.get("content").and_then(|x| x.as_str()).unwrap_or("");
                    let body = if let Some(start) = content.find("<USER_REQUEST>") {
                        let rest = &content[start + "<USER_REQUEST>".len()..];
                        rest.split("</USER_REQUEST>").next().unwrap_or(rest)
                    } else {
                        content
                    };
                    title = clean_title(body);
                }
            } else if typ == "PLANNER_RESPONSE" {
                count += 1;
            }
        }
        if title.is_empty() && count == 0 {
            continue;
        }
        let id = conv
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id: id.clone(),
            agent_id: "antigravity".into(),
            agent: "Antigravity".into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project: id.chars().take(8).collect(),
            cwd: String::new(),
            updated_at: iso_mtime(&file),
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

fn first_markdown(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if !path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
        {
            continue;
        }
        if let Ok(modified) = entry.metadata().and_then(|m| m.modified()) {
            if best.as_ref().map(|(t, _)| modified > *t).unwrap_or(true) {
                best = Some((modified, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

fn modified_iso(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Local> = t.into();
            dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

/// MiniMax Code keeps one workspace folder per session under
/// `~/.minimax/sessions/mvs_*`. The chat itself is often server-side, but the
/// workspace and its markdown files are local and good enough for a session
/// entry and project discovery.
fn scan_minimax(out: &mut Vec<AgentSession>) {
    let root = paths::home().join(".minimax").join("sessions");
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten().take(200) {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let workspace = dir.join("workspace");
        if !workspace.is_dir() {
            continue;
        }
        let mut title = String::new();
        if let Some(file) = first_markdown(&workspace) {
            if let Ok(text) = fs::read_to_string(&file) {
                for line in text.lines().take(40) {
                    let trimmed = line.trim();
                    if let Some(heading) = trimmed.strip_prefix("# ") {
                        let heading = heading.trim();
                        if !heading.is_empty() {
                            title = heading.chars().take(70).collect();
                            break;
                        }
                    }
                }
            }
        }
        let subdirs: Vec<String> = fs::read_dir(&workspace)
            .map(|it| {
                it.flatten()
                    .filter(|e| e.path().is_dir())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|n| !n.starts_with('.') && n != "node_modules")
                    .collect()
            })
            .unwrap_or_default();
        let project = if subdirs.len() == 1 {
            subdirs[0].clone()
        } else if !title.is_empty() {
            title.clone()
        } else {
            "MiniMax".to_string()
        };
        if title.is_empty() {
            title = format!("MiniMax 会话 · {project}");
        }
        let id = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "minimax-code".into(),
            agent: "MiniMax Code".into(),
            title,
            project,
            cwd: workspace.to_string_lossy().into_owned(),
            updated_at: modified_iso(&dir),
            message_count: 0,
            source: dir.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

/// Doubao chat history lives on its server, but the desktop app writes files
/// produced in each chat under `~/Doubao/chats/<date>/<chat>`. Those folders
/// are surfaced as "workspace" entries rather than pretending to be chats.
fn scan_doubao(out: &mut Vec<AgentSession>) {
    let root = paths::home().join("Doubao").join("chats");
    let Ok(dates) = fs::read_dir(&root) else { return };
    for date in dates.flatten().take(40) {
        let date_dir = date.path();
        if !date_dir.is_dir() {
            continue;
        }
        let date_name = date.file_name().to_string_lossy().into_owned();
        let Ok(chats) = fs::read_dir(&date_dir) else { continue };
        for chat in chats.flatten().take(20) {
            let chat_dir = chat.path();
            if !chat_dir.is_dir() {
                continue;
            }
            let chat_name = chat.file_name().to_string_lossy().into_owned();
            if chat_name.starts_with('.') {
                continue;
            }
            let mut files = 0usize;
            let mut newest = chat_dir.clone();
            let mut stack = vec![(chat_dir.clone(), 0usize)];
            while let Some((folder, depth)) = stack.pop() {
                if depth > 3 {
                    continue;
                }
                let Ok(entries) = fs::read_dir(&folder) else { continue };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        stack.push((path, depth + 1));
                    } else {
                        files += 1;
                        if modified_iso(&path) > modified_iso(&newest) {
                            newest = path;
                        }
                    }
                }
            }
            if files == 0 {
                continue;
            }
            out.push(AgentSession {
                id: format!("doubao-{date_name}-{chat_name}"),
                agent_id: "doubao".into(),
                agent: "豆包".into(),
                title: format!("豆包工作区 · {date_name} / {chat_name}"),
                project: chat_name.clone(),
                cwd: chat_dir.to_string_lossy().into_owned(),
                updated_at: modified_iso(&newest),
                message_count: files,
                source: chat_dir.to_string_lossy().into_owned(),
                tokens: 0,
            });
        }
    }
}

fn scan_qoder(out: &mut Vec<AgentSession>) {
    for (home_dir, id, name) in [
        (".qoder-cn", "qoder-cn", "Qoder CN"),
        (".qoder", "qoder", "Qoder"),
    ] {
        let root = paths::home().join(home_dir).join("projects");
        for file in newest_files(&root, "jsonl", 80) {
            if let Some(s) = parse_qoder_file(&file, id, name) {
                out.push(s);
            }
        }
    }
}

fn decode_file_uri(raw: &str) -> String {
    let trimmed = raw
        .strip_prefix("file://")
        .unwrap_or(raw)
        .trim_start_matches('/');
    let bytes = trimmed.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let text = String::from_utf8_lossy(&out).into_owned();
    #[cfg(windows)]
    {
        text.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        text
    }
}

/// Trae keeps chat responses on its server, but each workspace has a local
/// `state.vscdb` with the input history. We surface one entry per workspace
/// using the latest user input, clearly labelled as a workspace.
fn scan_trae(
    out: &mut Vec<AgentSession>,
    root: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    let Ok(entries) = fs::read_dir(&root) else { return };
    for entry in entries.flatten() {
        let folder = entry.path();
        if !folder.is_dir() {
            continue;
        }
        let workspace_file = folder.join("workspace.json");
        let Ok(workspace_text) = fs::read_to_string(&workspace_file) else {
            continue;
        };
        let Ok(workspace) = serde_json::from_str::<Value>(&workspace_text) else {
            continue;
        };
        let raw_path = workspace
            .get("folder")
            .or_else(|| workspace.get("workspace"))
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let cwd = decode_file_uri(raw_path);
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            continue;
        }
        let state_db = folder.join("state.vscdb");
        let mut title = String::new();
        let mut count = 0usize;
        if state_db.is_file() {
            if let Ok(conn) = rusqlite::Connection::open_with_flags(
                &state_db,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                let _ = conn.busy_timeout(Duration::from_millis(300));
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT value FROM ItemTable WHERE key='icube-ai-agent-storage-input-history'",
                ) {
                    if let Ok(row) = stmt.query_row([], |r| r.get::<_, String>(0)) {
                        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&row) {
                            count = items.len();
                            if let Some(last) = items.last() {
                                if let Some(text) =
                                    last.get("inputText").and_then(|x| x.as_str())
                                {
                                    title = clean_title(text);
                                }
                            }
                        }
                    }
                }
            }
        }
        let folder_name = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if title.is_empty() {
            title = format!("{agent_name} 工作区 · {folder_name}");
        }
        let updated = if state_db.is_file() {
            modified_iso(&state_db)
        } else {
            modified_iso(&folder)
        };
        out.push(AgentSession {
            id: folder
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title,
            project: folder_name,
            cwd,
            updated_at: updated,
            message_count: count,
            source: state_db.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

/// Trae records recently opened folders both in `workspaceStorage` and in its
/// trust model. The trust list is the only local source for solo/temp
/// workspaces (for example `E:\Trae-CN\temp_*`), so merge it in instead of
/// pretending they do not exist.
fn scan_trae_trust(
    out: &mut Vec<AgentSession>,
    seen: &mut HashSet<String>,
    db_path: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let Ok(raw) = conn.query_row(
        "SELECT value FROM ItemTable WHERE key='content.trust.model.key'",
        [],
        |r| r.get::<_, String>(0),
    ) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let Some(items) = value.get("uriTrustInfo").and_then(|x| x.as_array()) else {
        return;
    };
    let home = paths::home();
    let desktop = home.join("Desktop");
    let mut folders: Vec<PathBuf> = Vec::new();
    for item in items {
        let Some(uri) = item.get("uri") else {
            continue;
        };
        let mut raw_path = uri
            .get("fsPath")
            .and_then(|x| x.as_str())
            .or_else(|| uri.get("path").and_then(|x| x.as_str()))
            .unwrap_or("");
        if raw_path.starts_with('/') && raw_path.chars().nth(2) == Some(':') {
            raw_path = &raw_path[1..];
        }
        if raw_path.is_empty() {
            continue;
        }
        let path = PathBuf::from(raw_path);
        if !path.is_dir()
            || path == home
            || path == desktop
            || path.parent().is_none()
            || path.to_string_lossy().contains("Trae CN\\ProjectWorkspaces")
            || path.starts_with(home.join(".trae-cn"))
            || path.starts_with(home.join(".trae"))
        {
            continue;
        }
        folders.push(path);
    }
    folders.sort_by(|a, b| {
        let ma = fs::metadata(a).and_then(|m| m.modified()).ok();
        let mb = fs::metadata(b).and_then(|m| m.modified()).ok();
        mb.cmp(&ma)
    });
    folders.truncate(40);
    for path in folders {
        let key = path
            .to_string_lossy()
            .replace('/', "\\")
            .to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let folder = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut hash: u64 = 0xcbf29ce484222325;
        for byte in path.to_string_lossy().bytes() {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        out.push(AgentSession {
            id: format!("trust-{hash:x}"),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title: format!("{agent_name} 工作区 · {folder}"),
            project: folder,
            cwd: path.to_string_lossy().into_owned(),
            updated_at: iso_mtime(&path),
            message_count: 0,
            source: db_path.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

#[derive(Debug, Clone)]
pub struct ChatMessage {
    pub role: String,
    pub text: String,
}

fn clean_chat_text(text: &str, role: &str) -> String {
    let mut body = text.to_string();
    if let Some(start) = body.find("<user_query>") {
        let rest = &body[start + "<user_query>".len()..];
        body = rest.split("</user_query>").next().unwrap_or(rest).to_string();
    }
    while let (Some(start), Some(end)) =
        (body.find("<system-reminder>"), body.find("</system-reminder>"))
    {
        if end <= start {
            break;
        }
        body.replace_range(start..end + "</system-reminder>".len(), "");
    }
    let trimmed = body.trim();
    if trimmed.is_empty() || (role == "user" && trimmed.contains("<system-reminder")) {
        return String::new();
    }
    let mut out: String = trimmed.chars().take(8000).collect();
    if trimmed.chars().count() > 8000 {
        out.push_str("\n…（已截断）");
    }
    out
}

/// Best-effort transcript reader for local session stores. Server-only agents
/// (Trae cloud chats, Doubao) have no local message body and return empty.
pub fn read_messages(session: &AgentSession, limit: usize) -> Vec<ChatMessage> {
    let source = Path::new(&session.source);
    let extension = source
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match session.agent_id.as_str() {
        "copilot-cli" if extension == "db" => copilot_messages(source, &session.id, limit),
        "opencode" | "zcode" if extension == "db" => {
            opencode_messages(source, &session.id, limit)
        }
        "codex" | "trae-cn" | "trae" | "doubao" | "minimax-code" => Vec::new(),
        _ if extension == "jsonl" => jsonl_messages(source, limit),
        _ => Vec::new(),
    }
}

fn jsonl_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let mut out = Vec::new();
    for line in reader.lines().flatten() {
        if out.len() >= limit {
            break;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let role = ["type", "role"]
            .iter()
            .find_map(|key| value.get(key).and_then(|x| x.as_str()))
            .or_else(|| {
                value
                    .get("message")
                    .and_then(|m| m.get("role"))
                    .and_then(|x| x.as_str())
            });
        let Some(role) = role.filter(|r| *r == "user" || *r == "assistant") else {
            continue;
        };
        let content = value
            .get("content")
            .or_else(|| value.get("message").and_then(|m| m.get("content")));
        let Some(content) = content else { continue };
        let Some(text) = text_of(content) else { continue };
        let text = clean_chat_text(&text, role);
        if text.is_empty() {
            continue;
        }
        out.push(ChatMessage {
            role: role.to_string(),
            text,
        });
    }
    out
}

fn copilot_messages(db_path: &Path, session_id: &str, limit: usize) -> Vec<ChatMessage> {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));
    let Ok(mut stmt) = conn.prepare(
        "SELECT user_message, assistant_response FROM turns WHERE session_id = ?1 ORDER BY turn_index ASC",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([session_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (user, assistant) in rows.flatten() {
        if out.len() >= limit {
            break;
        }
        let user = clean_chat_text(&user, "user");
        if !user.is_empty() {
            out.push(ChatMessage {
                role: "user".into(),
                text: user,
            });
        }
        let assistant = clean_chat_text(&assistant, "assistant");
        if !assistant.is_empty() {
            out.push(ChatMessage {
                role: "assistant".into(),
                text: assistant,
            });
        }
    }
    out
}

fn opencode_messages(db_path: &Path, session_id: &str, limit: usize) -> Vec<ChatMessage> {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));
    let Ok(mut stmt) = conn.prepare(
        "SELECT m.data, p.data FROM part p JOIN message m ON m.id = p.message_id \
         WHERE p.session_id = ?1 ORDER BY p.time_created ASC, p.id ASC",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([session_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (message_raw, part_raw) in rows.flatten() {
        if out.len() >= limit {
            break;
        }
        let Ok(message) = serde_json::from_str::<Value>(&message_raw) else {
            continue;
        };
        let Ok(part) = serde_json::from_str::<Value>(&part_raw) else {
            continue;
        };
        if part.get("type").and_then(|x| x.as_str()) != Some("text") {
            continue;
        }
        let role = message
            .get("role")
            .and_then(|x| x.as_str())
            .unwrap_or("assistant");
        let Some(text) = part.get("text").and_then(|x| x.as_str()) else {
            continue;
        };
        let text = clean_chat_text(text, role);
        if text.is_empty() {
            continue;
        }
        out.push(ChatMessage {
            role: role.to_string(),
            text,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jsonl_transcript_is_extracted() {
        let path = std::env::temp_dir().join("logtrace-session-test.jsonl");
        let body = r#"{"type":"user","message":{"role":"user","content":"帮我改登录页"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"已改好"}]}}
{"type":"user","message":{"role":"user","content":"<system-reminder>noise</system-reminder>"}}
"#;
        fs::write(&path, body).unwrap();
        let messages = jsonl_messages(&path, 10);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert!(messages[1].text.contains("已改好"));
    }

    #[test]
    fn copilot_turns_are_extracted() {
        let path = std::env::temp_dir().join("logtrace-copilot-test.db");
        let _ = fs::remove_file(&path);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT);
                 INSERT INTO turns VALUES ('s1', 0, '你好', '你好呀');",
            )
            .unwrap();
        }
        let messages = copilot_messages(&path, "s1", 10);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[1].text, "你好呀");
    }

    #[test]
    fn workbuddy_uses_last_cumulative_total_and_cindy_sums_messages() {
        let workbuddy = std::env::temp_dir().join("logtrace-workbuddy-test.jsonl");
        fs::write(
            &workbuddy,
            r#"{"providerData":{"usage":{"totalTokens":100}}}
{"providerData":{"rawUsage":{"total_tokens":50}}}
{"providerData":{}}
"#,
        )
        .unwrap();
        // WorkBuddy repeats a cumulative counter; only the largest counts.
        assert_eq!(sum_workbuddy_tokens(&workbuddy), 100);
        let _ = fs::remove_file(&workbuddy);

        let cindy = std::env::temp_dir().join("logtrace-cindy-test.jsonl");
        fs::write(
            &cindy,
            r#"{"message":{"usage":{"totalTokens":30}}}
{"message":{"usage":{"input":10,"output":5}}}
"#,
        )
        .unwrap();
        assert_eq!(sum_cindy_tokens(&cindy), 45);
        let _ = fs::remove_file(&cindy);
    }

    #[test]
    fn session_minutes_exclude_idle_gaps_over_ten_minutes() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-idle-{}-{}.jsonl",
            std::process::id(),
            chrono::Local::now().timestamp_millis()
        ));
        let body = concat!(
            "{\"timestamp\":\"2026-12-06T10:00:00Z\"}\n",
            "{\"timestamp\":\"2026-12-06T10:05:00Z\"}\n",
            "{\"timestamp\":\"2026-12-06T10:35:00Z\"}\n"
        );
        fs::write(&path, body).unwrap();
        // 5 minutes in the first cluster + 1 minute credit for each of the two
        // clusters; the 30-minute gap itself is dropped.
        assert_eq!(active_minutes(&path, 35), 7);
        let _ = fs::remove_file(&path);
    }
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

/// One local session's wall-clock duration, used for project work-time totals.
pub struct SessionWork {
    pub project: String,
    pub cwd: String,
    pub minutes: i64,
    pub updated_at: String,
    /// Wall-clock window of the session file, used to avoid counting parallel
    /// sessions twice in project work-time totals.
    pub start_at: i64,
    pub end_at: i64,
}

/// Project processing time is the sum of local Agent session durations, not
/// the todo lifecycle. File creation time marks the session start; modification
/// time marks the last write. Database-backed sessions are skipped because the
/// DB file is shared by many sessions and would overstate the span.
pub fn work_spans_fast() -> Vec<SessionWork> {
    work_spans_from(scan_fast())
}

/// A gap longer than this is treated as away-from-keyboard and not counted.
const IDLE_GAP_SECONDS: i64 = 600;
/// Parsed session files are cached by (mtime, size) because snapshot builds
/// happen often and transcripts can be large.
fn work_cache() -> &'static Mutex<HashMap<String, (u64, u64, i64)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (u64, u64, i64)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn timestamp_of(line: &str) -> Option<i64> {
    for key in ["timestamp", "created_at", "createdAt", "time", "updated_at"] {
        let pattern = format!("\"{key}\"");
        let Some(pos) = line.find(&pattern) else {
            continue;
        };
        let rest = &line[pos + pattern.len()..];
        let Some(rest) = rest.trim_start().strip_prefix(':') else {
            continue;
        };
        let Some(rest) = rest.trim_start().strip_prefix('"') else {
            continue;
        };
        let Some(end) = rest.find('"') else {
            continue;
        };
        let raw = &rest[..end];
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
            return Some(dt.timestamp());
        }
        for shape in [
            "%Y-%m-%dT%H:%M:%S%.f",
            "%Y-%m-%d %H:%M:%S%.f",
            "%Y-%m-%dT%H:%M:%S",
            "%Y-%m-%d %H:%M:%S",
        ] {
            if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(raw, shape) {
                return Some(dt.and_utc().timestamp());
            }
        }
    }
    None
}

/// Count only active minutes: merge messages that are at most 10 minutes apart
/// and drop the gaps in between. A file without readable timestamps keeps its
/// wall-clock span so unknown formats still produce a number.
fn active_minutes(path: &Path, span_minutes: i64) -> i64 {
    if span_minutes <= 0 {
        return 0;
    }
    let Ok(meta) = fs::metadata(path) else {
        return span_minutes;
    };
    let size = meta.len();
    let stamp = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let key = path.to_string_lossy().to_string();
    if let Ok(cache) = work_cache().lock() {
        if let Some((cached_stamp, cached_size, minutes)) = cache.get(&key) {
            if *cached_stamp == stamp && *cached_size == size {
                return *minutes;
            }
        }
    }
    let minutes = if size == 0 || size > 64 * 1024 * 1024 {
        span_minutes
    } else {
        let mut stamps: Vec<i64> = Vec::new();
        if let Ok(file) = File::open(path) {
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                if let Some(value) = timestamp_of(&line) {
                    stamps.push(value);
                    if stamps.len() > 200_000 {
                        break;
                    }
                }
            }
        }
        if stamps.len() < 2 {
            span_minutes
        } else {
            stamps.sort_unstable();
            let mut active = 0i64;
            let mut clusters = 1i64;
            let mut cluster_start = stamps[0];
            let mut previous = stamps[0];
            for current in stamps.iter().skip(1).copied() {
                if current - previous > IDLE_GAP_SECONDS {
                    active += (previous - cluster_start).max(0);
                    clusters += 1;
                    cluster_start = current;
                }
                previous = current;
            }
            active += (previous - cluster_start).max(0);
            // One minute of credit per active cluster keeps short prompts from
            // collapsing to zero without inflating long conversations.
            let total = active / 60 + clusters;
            total.clamp(1, span_minutes.min(720))
        }
    };
    if let Ok(mut cache) = work_cache().lock() {
        cache.insert(key, (stamp, size, minutes));
        if cache.len() > 2000 {
            cache.clear();
        }
    }
    minutes
}

fn work_spans_from(sessions: Vec<AgentSession>) -> Vec<SessionWork> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for session in sessions {
        let path = Path::new(&session.source);
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "db" | "sqlite" | "sqlite3" | "vscdb") {
            continue;
        }
        let key = path.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        let (Ok(created), Ok(modified)) = (meta.created(), meta.modified()) else {
            continue;
        };
        let Ok(span) = modified.duration_since(created) else {
            continue;
        };
        let minutes = (span.as_secs() / 60) as i64;
        // A session file copied from elsewhere can report days; ignore those
        // outliers instead of inflating the project total.
        if !(1..=720).contains(&minutes) {
            continue;
        }
        let minutes = active_minutes(path, minutes);
        let start_at = created
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let end_at = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        out.push(SessionWork {
            project: session.project,
            cwd: session.cwd,
            minutes,
            updated_at: session.updated_at,
            start_at,
            end_at,
        });
    }
    out
}


