//! 通用 ACP 会话桥：有些 CLI 不把会话写成本地 JSONL，只通过 ACP 的
//! `session/list` / `session/load` 暴露（豆包、MiniMax 等）。这里用一个短暂的
//! 子进程完成握手、列会话、读取历史回放，供扫描器与历史读取复用。

use crate::sessions::ChatMessage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSessionMeta {
    pub agent_id: String,
    pub session_id: String,
    pub cwd: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub updated_at: String,
}

fn index_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("acp-sessions.json")
}

fn index_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn read_index_unlocked() -> Vec<AcpSessionMeta> {
    let Ok(text) = fs::read_to_string(index_file()) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<AcpSessionMeta>>(&text).unwrap_or_default()
}

/// 记录一次 ACP 会话的元数据（只有标题/目录/时间，不存对话正文）。
pub fn record_session(agent_id: &str, session_id: &str, cwd: &str, prompt: &str) {
    if agent_id.trim().is_empty() || session_id.trim().is_empty() || cwd.trim().is_empty() {
        return;
    }
    let title = prompt
        .lines()
        .map(|line| line.trim())
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(80).collect::<String>())
        .unwrap_or_else(|| "新会话".to_string());
    let _guard = index_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = read_index_unlocked();
    items.retain(|item| !(item.agent_id == agent_id && item.session_id == session_id));
    items.insert(
        0,
        AcpSessionMeta {
            agent_id: agent_id.to_string(),
            session_id: session_id.to_string(),
            cwd: normalize_cwd(cwd),
            title,
            updated_at: crate::paths::now_iso(),
        },
    );
    items.truncate(400);
    if let Some(parent) = index_file().parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&items) {
        let _ = fs::write(index_file(), text);
    }
}

pub fn recorded_sessions() -> Vec<AcpSessionMeta> {
    read_index_unlocked()
}

/// 只有本地扫描覆盖不到（或依赖 ACP 列表）的 Agent 才写元数据索引；
/// 已有本地会话文件的 Agent 不重复登记，避免 id 形态不一致时出现两条会话。
pub fn tracks_metadata(agent_id: &str) -> bool {
    matches!(
        agent_id,
        "doubao"
            | "minimax-code"
            | "qoder-cli"
            | "codebuddy-code"
            | "trae-cli"
            | "cline"
            | "kilo-code"
            | "auggie"
            | "goose"
            | "openhands"
    )
}

/// 反查 ACP 会话的工作目录：历史读取只带 sessionId，而 `session/load`
/// 必须提供 cwd。先查元数据索引，再看最近一次扫描结果与列表缓存。
pub fn resolve_cwd(agent_id: &str, session_id: &str) -> String {
    if agent_id.trim().is_empty() || session_id.trim().is_empty() {
        return String::new();
    }
    if let Some(found) = read_index_unlocked()
        .into_iter()
        .find(|item| item.agent_id == agent_id && item.session_id == session_id)
    {
        if !found.cwd.trim().is_empty() {
            return normalize_cwd(&found.cwd);
        }
    }
    if let Some(found) = crate::sessions::find_session(agent_id, session_id) {
        if !found.cwd.trim().is_empty() {
            return normalize_cwd(&found.cwd);
        }
    }
    if let Some(found) = listed_sessions()
        .into_iter()
        .find(|item| item.agent_id == agent_id && item.session_id == session_id && !item.cwd.trim().is_empty())
    {
        return normalize_cwd(&found.cwd);
    }
    String::new()
}

fn normalize_cwd(cwd: &str) -> String {
    let trimmed = cwd.trim();
    #[cfg(windows)]
    {
        trimmed.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

/// 通过 ACP `session/list` 查询外部会话的 Agent；只在用户显式点「重新检测」时运行，
/// 日常扫描只读上次落盘的结果，避免打开工作台就批量拉起 CLI。
pub fn listed_agents() -> &'static [&'static str] {
    &["doubao", "minimax-code", "qoder-cli", "trae-cli"]
}

#[derive(Serialize, Deserialize, Default)]
struct ListedCache {
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    items: Vec<AcpSessionMeta>,
}

fn listed_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("acp-listed-sessions.json")
}

fn read_listed_cache() -> ListedCache {
    let Ok(text) = fs::read_to_string(listed_file()) else {
        return ListedCache::default();
    };
    serde_json::from_str::<ListedCache>(&text).unwrap_or_default()
}

/// 上次显式同步得到的外部 ACP 会话列表（不启动任何进程）。
pub fn listed_sessions() -> Vec<AcpSessionMeta> {
    read_listed_cache().items
}

/// 显式刷新外部 ACP 会话列表：并行询问支持 `session/list` 的 CLI 并落盘。
/// 某个 CLI 暂时不可用时保留它上一次的结果，避免一次失败清空任务栏。
pub fn refresh_listed_sessions() -> Vec<AcpSessionMeta> {
    let old = read_listed_cache().items;
    let fresh: Vec<(&'static str, Vec<AcpSessionMeta>)> = std::thread::scope(|scope| {
        let handles: Vec<_> = listed_agents()
            .iter()
            .map(|agent_id| {
                let id = *agent_id;
                scope.spawn(move || (id, list_sessions(id)))
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .collect()
    });
    let mut items: Vec<AcpSessionMeta> = Vec::new();
    for (agent_id, listed) in fresh {
        if listed.is_empty() {
            items.extend(
                old.iter()
                    .filter(|item| item.agent_id == agent_id)
                    .cloned(),
            );
        } else {
            items.extend(listed);
        }
    }
    let payload = ListedCache {
        updated_at: crate::paths::now_iso(),
        items: items.clone(),
    };
    if let Some(parent) = listed_file().parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = fs::write(listed_file(), text);
    }
    items
}

struct AcpProc {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<Value>,
}

impl Drop for AcpProc {
    fn drop(&mut self) {
        let pid = self.child.id().to_string();
        if !crate::platform::kill_process_tree(&pid) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

impl AcpProc {
    fn start(agent_id: &str) -> Result<Self, String> {
        if !crate::commands::is_acp_agent(agent_id) {
            return Err(format!("{agent_id} 不是 ACP Agent"));
        }
        let (mut cmd, _) = crate::commands::agent_cli_command(agent_id)?;
        if let Some((_, args)) = crate::commands::acp_launch_spec(agent_id) {
            for arg in &args {
                cmd.arg(arg);
            }
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| format!("启动 {agent_id} 失败：{e}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("无法读取 ACP 输出")?;
        let (tx, rx) = mpsc::channel::<Value>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().flatten() {
                let text = line.trim();
                if !text.starts_with('{') {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(text) else {
                    continue;
                };
                if tx.send(value).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            stdin,
            rx,
        })
    }

    fn send(&mut self, value: &Value) -> Result<(), String> {
        let stdin = self.stdin.as_mut().ok_or("ACP 输入已关闭")?;
        let mut line = value.to_string();
        line.push('\n');
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("写入 ACP 进程失败：{e}"))
    }

    fn initialize(&mut self) -> Result<Value, String> {
        self.send(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientInfo": { "name": "logtrace", "version": env!("CARGO_PKG_VERSION") },
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }
            }
        }))?;
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let Ok(msg) = self.rx.recv_timeout(left) else {
                return Err("ACP 握手超时（请确认已登录）".into());
            };
            if msg.get("id").and_then(|v| v.as_i64()) == Some(1) {
                if let Some(error) = msg.get("error") {
                    return Err(format!("ACP 握手失败：{error}"));
                }
                return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }

    fn call(&mut self, id: u64, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        self.send(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))?;
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let Ok(msg) = self.rx.recv_timeout(left) else {
                return Err(format!("{method} 超时"));
            };
            if msg.get("id").and_then(|v| v.as_i64()) == Some(id as i64) {
                if let Some(error) = msg.get("error") {
                    return Err(format!("{method} 失败：{error}"));
                }
                return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }
}

fn parse_meta(agent_id: &str, value: &Value) -> Option<AcpSessionMeta> {
    let session_id = value
        .get("sessionId")
        .or_else(|| value.get("session_id"))
        .and_then(|v| v.as_str())?
        .trim()
        .to_string();
    if session_id.is_empty() {
        return None;
    }
    let cwd = value
        .get("cwd")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let title = value
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let updated_at = value
        .get("updatedAt")
        .or_else(|| value.get("updated_at"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Some(AcpSessionMeta {
        agent_id: agent_id.to_string(),
        session_id,
        cwd: normalize_cwd(&cwd),
        title: if title.is_empty() {
            "（无标题会话）".to_string()
        } else {
            title
        },
        updated_at,
    })
}

/// 通过 ACP `session/list` 向 CLI 要会话列表（支持该能力的 Agent 才调用）。
pub fn list_sessions(agent_id: &str) -> Vec<AcpSessionMeta> {
    if !crate::commands::acp_supports_list(agent_id) {
        return Vec::new();
    }
    let commands = crate::commands::acp_launch_spec(agent_id)
        .map(|(commands, _)| commands)
        .unwrap_or_default();
    if commands.is_empty() || crate::commands::resolve_cli_list(&commands).is_none() {
        return Vec::new();
    }
    let Ok(mut proc) = AcpProc::start(agent_id) else {
        return Vec::new();
    };
    if proc.initialize().is_err() {
        return Vec::new();
    }
    let Ok(result) = proc.call(2, "session/list", serde_json::json!({}), Duration::from_secs(8))
    else {
        return Vec::new();
    };
    result
        .get("sessions")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| parse_meta(agent_id, item))
                .collect()
        })
        .unwrap_or_default()
}

fn chunk_text(update: &Value) -> String {
    let content = update.get("content");
    if let Some(text) = content.and_then(|c| c.get("text")).and_then(|v| v.as_str()) {
        return text.to_string();
    }
    if let Some(text) = content.and_then(|c| c.as_str()) {
        return text.to_string();
    }
    if let Some(arr) = content.and_then(|c| c.as_array()) {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(text);
            }
        }
        return parts.join("\n");
    }
    String::new()
}

/// ACP 回放历史要临时拉起 CLI 进程（豆包/MiniMax 每次 3–12 秒），同一会话反复
/// 打开或左右滑标签时会反复启动，既慢又拖垮机器。这里按 (agent, session) 做
/// 内存 + 磁盘两级缓存；发送新消息或回复结束时主动失效。
struct AcpHistoryEntry {
    at: Instant,
    messages: Vec<ChatMessage>,
}

#[derive(Serialize, Deserialize, Default)]
struct AcpDiskCache {
    #[serde(default)]
    saved_at: u64,
    #[serde(default)]
    messages: Vec<ChatMessage>,
}

const ACP_HISTORY_TTL: Duration = Duration::from_secs(120);
const ACP_HISTORY_DISK_TTL_SECS: u64 = 15 * 60;

fn history_cache() -> &'static Mutex<HashMap<(String, String), AcpHistoryEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<(String, String), AcpHistoryEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_file(agent_id: &str, session_id: &str) -> PathBuf {
    let safe = |value: &str| -> String {
        value
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect()
    };
    crate::paths::ledger_home()
        .join("acp-cache")
        .join(format!("{}__{}.json", safe(agent_id), safe(session_id)))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn tail_of(messages: &[ChatMessage], limit: usize) -> Vec<ChatMessage> {
    if messages.len() <= limit {
        messages.to_vec()
    } else {
        messages[messages.len() - limit..].to_vec()
    }
}

fn read_disk_cache(agent_id: &str, session_id: &str) -> Option<Vec<ChatMessage>> {
    let text = fs::read_to_string(cache_file(agent_id, session_id)).ok()?;
    let parsed: AcpDiskCache = serde_json::from_str(&text).ok()?;
    if parsed.messages.is_empty() {
        return None;
    }
    if now_secs().saturating_sub(parsed.saved_at) > ACP_HISTORY_DISK_TTL_SECS {
        return None;
    }
    Some(parsed.messages)
}

fn write_caches(agent_id: &str, session_id: &str, messages: &[ChatMessage]) {
    if messages.is_empty() {
        return;
    }
    if let Ok(mut cache) = history_cache().lock() {
        cache.insert(
            (agent_id.to_string(), session_id.to_string()),
            AcpHistoryEntry {
                at: Instant::now(),
                messages: messages.to_vec(),
            },
        );
        if cache.len() > 60 {
            // 只清理过期项；仍然太多时整体清空，避免无限增长。
            cache.retain(|_, entry| entry.at.elapsed() < ACP_HISTORY_TTL);
            if cache.len() > 200 {
                cache.clear();
            }
        }
    }
    let path = cache_file(agent_id, session_id);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let payload = AcpDiskCache {
        saved_at: now_secs(),
        messages: messages.to_vec(),
    };
    if let Ok(text) = serde_json::to_string(&payload) {
        let _ = fs::write(path, text);
    }
}

/// 回复结束时只知道 session_id：把所有 agent 下该会话的缓存一并清掉。
pub fn invalidate_history_session(session_id: &str) {
    if session_id.trim().is_empty() {
        return;
    }
    let keys: Vec<(String, String)> = history_cache()
        .lock()
        .map(|cache| {
            cache
                .keys()
                .filter(|(_, sid)| sid == session_id)
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    for (agent_id, sid) in keys {
        invalidate_history(&agent_id, &sid);
    }
}

/// 新消息发出 / 回复结束后清掉缓存，下次打开重新向 CLI 要最新历史。
pub fn invalidate_history(agent_id: &str, session_id: &str) {
    if agent_id.trim().is_empty() || session_id.trim().is_empty() {
        return;
    }
    if let Ok(mut cache) = history_cache().lock() {
        cache.remove(&(agent_id.to_string(), session_id.to_string()));
    }
    let _ = fs::remove_file(cache_file(agent_id, session_id));
}

/// 通过 ACP `session/load` 回放历史消息；适用于没有本地会话文件、但会回放历史的 CLI。
pub fn load_messages(agent_id: &str, session_id: &str, cwd: &str, limit: usize) -> Vec<ChatMessage> {
    if session_id.trim().is_empty() || cwd.trim().is_empty() {
        return Vec::new();
    }
    let commands = crate::commands::acp_launch_spec(agent_id)
        .map(|(commands, _)| commands)
        .unwrap_or_default();
    if commands.is_empty() || crate::commands::resolve_cli_list(&commands).is_none() {
        return Vec::new();
    }
    let key = (agent_id.to_string(), session_id.to_string());
    let mut stale: Option<Vec<ChatMessage>> = None;
    if let Ok(cache) = history_cache().lock() {
        if let Some(entry) = cache.get(&key) {
            if entry.at.elapsed() < ACP_HISTORY_TTL {
                return tail_of(&entry.messages, limit);
            }
            stale = Some(entry.messages.clone());
        }
    }
    if let Some(messages) = read_disk_cache(agent_id, session_id) {
        write_caches(agent_id, session_id, &messages);
        return tail_of(&messages, limit);
    }
    let fresh = load_messages_uncached(agent_id, session_id, cwd, limit.max(400));
    if !fresh.is_empty() {
        write_caches(agent_id, session_id, &fresh);
        return tail_of(&fresh, limit);
    }
    // CLI 暂时超时/未响应时，有旧缓存就先展示旧内容，避免整页空白。
    if let Some(messages) = stale {
        return tail_of(&messages, limit);
    }
    Vec::new()
}

fn load_messages_uncached(
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    limit: usize,
) -> Vec<ChatMessage> {
    let Ok(mut proc) = AcpProc::start(agent_id) else {
        return Vec::new();
    };
    if proc.initialize().is_err() {
        return Vec::new();
    }
    if proc
        .send(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/load",
            "params": { "sessionId": session_id, "cwd": cwd, "mcpServers": [] }
        }))
        .is_err()
    {
        return Vec::new();
    }
    let mut updates: Vec<Value> = Vec::new();
    let mut responded = false;
    let mut failed = false;
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_secs(12) {
            break;
        }
        let wait = if responded {
            Duration::from_millis(1000)
        } else {
            Duration::from_secs(12)
        };
        let Ok(msg) = proc.rx.recv_timeout(wait) else {
            break;
        };
        if msg.get("id").and_then(|v| v.as_i64()) == Some(2) {
            if msg.get("error").is_some() {
                failed = true;
                break;
            }
            responded = true;
            continue;
        }
        if msg.get("method").and_then(|v| v.as_str()) == Some("session/update") {
            if let Some(update) = msg.pointer("/params/update") {
                updates.push(update.clone());
            }
        }
    }
    if failed {
        return Vec::new();
    }
    replay_messages(&updates, limit)
}

/// 把 `session/load` 回放的流式 chunk 拼回完整消息；工具调用/计划切换后
/// 给助手正文补段落空行，思考 chunk 等噪音直接忽略。
fn replay_messages(updates: &[Value], limit: usize) -> Vec<ChatMessage> {
    let mut items: Vec<(String, String)> = Vec::new();
    let mut role = String::new();
    let mut text = String::new();
    let mut pending_break = false;
    let flush = |role: &mut String, text: &mut String, items: &mut Vec<(String, String)>| {
        if !role.is_empty() && !text.trim().is_empty() {
            items.push((role.clone(), text.clone()));
        }
        text.clear();
    };
    for update in updates {
        let kind = update.get("sessionUpdate").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "user_message_chunk" => {
                let chunk = chunk_text(update);
                if chunk.is_empty() {
                    continue;
                }
                if role == "assistant" {
                    flush(&mut role, &mut text, &mut items);
                }
                role = "user".to_string();
                text.push_str(&chunk);
            }
            "agent_message_chunk" => {
                let chunk = chunk_text(update);
                if chunk.is_empty() {
                    continue;
                }
                if role != "assistant" {
                    flush(&mut role, &mut text, &mut items);
                    role = "assistant".to_string();
                    pending_break = false;
                }
                if pending_break {
                    if !text.ends_with('\n') {
                        text.push_str("\n\n");
                    }
                    pending_break = false;
                }
                text.push_str(&chunk);
            }
            other if other.starts_with("tool_call") || other == "plan" => {
                if role == "assistant" && !text.trim().is_empty() {
                    pending_break = true;
                }
            }
            _ => {}
        }
    }
    flush(&mut role, &mut text, &mut items);
    crate::sessions::collect_messages(items, limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meta_parses_session_list_shape() {
        let meta = parse_meta(
            "doubao",
            &serde_json::json!({
                "sessionId": " 2cbeadae-57e6 ",
                "cwd": "C:/work/demo",
                "title": "修复登录页",
                "updatedAt": "2026-12-23T10:00:00Z"
            }),
        )
        .unwrap();
        assert_eq!(meta.agent_id, "doubao");
        assert_eq!(meta.session_id, "2cbeadae-57e6");
        assert_eq!(meta.title, "修复登录页");
        assert_eq!(meta.updated_at, "2026-12-23T10:00:00Z");
        assert!(!meta.cwd.is_empty());
        assert!(parse_meta("doubao", &serde_json::json!({"sessionId": " "})).is_none());
    }

    #[test]
    fn replay_merges_chunks_and_splits_after_tools() {
        let updates = vec![
            serde_json::json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"帮我"}}),
            serde_json::json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"看看构建"}}),
            serde_json::json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"内部思考"}}),
            serde_json::json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"先检查目录。"}}),
            serde_json::json!({"sessionUpdate":"tool_call","title":"ls"}),
            serde_json::json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"构建通过。"}}),
            serde_json::json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"谢谢"}}),
            serde_json::json!({"sessionUpdate":"agent_message_chunk","content":[{"type":"text","text":"不客气"}]}),
        ];
        let messages = replay_messages(&updates, 20);
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "帮我看看构建");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].text, "先检查目录。\n\n构建通过。");
        assert!(!messages[1].text.contains("内部思考"));
        assert_eq!(messages[2].text, "谢谢");
        assert_eq!(messages[3].text, "不客气");
        audit_replay_limit(&updates);
    }

    fn audit_replay_limit(updates: &[Value]) {
        let limited = replay_messages(updates, 2);
        assert_eq!(limited.len(), 2);
        assert_eq!(limited[0].text, "谢谢");
        assert!(replay_messages(&[], 10).is_empty());
    }
}
