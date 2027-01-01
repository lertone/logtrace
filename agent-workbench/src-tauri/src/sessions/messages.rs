use super::*;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::time::SystemTime;

/// 只从文件尾部读这么多字节。长会话的正文全在末尾，读整个 JSONL 既慢又
/// 占内存；4MB 足够覆盖最近几百轮消息。
const TAIL_BYTES: u64 = 4 * 1024 * 1024;

/// 解析后的消息缓存条数上限；按文件 (mtime, size) 与 limit 判失效。
const MESSAGE_CACHE_CAPACITY: usize = 32;

/// Codex rollout 路径查找缓存时间：递归扫描 sessions 目录很贵，但新会话
/// 仍需尽快可见，因此只缓存命中的路径 20 秒。
const CODEX_PATH_TTL: Duration = Duration::from_secs(20);

struct MessageCacheEntry {
    path: PathBuf,
    limit: usize,
    mtime: SystemTime,
    size: u64,
    messages: Vec<ChatMessage>,
}

fn message_cache() -> &'static Mutex<VecDeque<MessageCacheEntry>> {
    static CACHE: OnceLock<Mutex<VecDeque<MessageCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// 读取文件尾部消息并按 (mtime, size, limit) 做 32 条有界缓存。
/// 只用于 JSONL / rollout 等追加写文本文件；SQLite（.db，WAL 模式主库
/// mtime 可能不变）有意不走这里。
fn cached_tail_messages(
    path: &Path,
    limit: usize,
    parse: fn(&Path, usize) -> Vec<ChatMessage>,
) -> Vec<ChatMessage> {
    let Ok(meta) = fs::metadata(path) else {
        return parse(path, limit);
    };
    if !meta.is_file() {
        return parse(path, limit);
    }
    let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let size = meta.len();
    if let Ok(mut cache) = message_cache().lock() {
        if let Some(pos) = cache
            .iter()
            .position(|entry| entry.path == path && entry.limit == limit)
        {
            if cache[pos].mtime == mtime && cache[pos].size == size {
                let entry = cache.remove(pos).unwrap();
                let messages = entry.messages.clone();
                cache.push_back(entry);
                return messages;
            }
            cache.remove(pos);
        }
    }
    let messages = parse(path, limit);
    if let Ok(mut cache) = message_cache().lock() {
        cache.retain(|entry| !(entry.path == path && entry.limit == limit));
        while cache.len() >= MESSAGE_CACHE_CAPACITY {
            cache.pop_front();
        }
        cache.push_back(MessageCacheEntry {
            path: path.to_path_buf(),
            limit,
            mtime,
            size,
            messages: messages.clone(),
        });
    }
    messages
}

fn codex_path_cache() -> &'static Mutex<HashMap<String, (Instant, PathBuf)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, PathBuf)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 从文件尾部读取行（最多 `TAIL_BYTES`）。截断处的第一行可能只有半截，
/// 调用方解析失败会自动跳过，因此这里保留。
fn tail_lines(path: &Path) -> Vec<String> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let truncated = size > TAIL_BYTES;
    if truncated {
        let _ = file.seek(SeekFrom::Start(size - TAIL_BYTES));
    }
    // 截断点可能落在多字节字符中间，按字节切行再用有损解码，避免
    // `lines()` 遇到非法 UTF-8 直接停掉整段历史。
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    let mut lines = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buf);
                lines.push(text.trim_end_matches(['\r', '\n']).to_string());
            }
            Err(_) => break,
        }
    }
    if truncated && !lines.is_empty() {
        lines.remove(0);
    }
    lines
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub text: String,
    /// 原始日志里的时间戳（ISO 字符串，可能为空）；用于对话里显示时间。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
}

/// ACP `session/load` 回放或其他来源已经拼好的消息列表：统一清洗并按轮合并。
pub(crate) fn collect_messages(items: Vec<(String, String)>, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for (role, text) in items {
        let cleaned = clean_chat_text(&text, &role);
        push_message(&mut out, &role, &cleaned, limit);
    }
    out.into()
}

/// 追加一条历史消息；同一轮里连续的助手片段（多步工具调用、多个 text part）
/// 合并成一条完整回复，避免任务栏和对话里出现一排“分批回复”的气泡。
fn push_message(out: &mut VecDeque<ChatMessage>, role: &str, text: &str, limit: usize) {
    push_message_at(out, role, text, "", limit);
}

fn push_message_at(
    out: &mut VecDeque<ChatMessage>,
    role: &str,
    text: &str,
    at: &str,
    limit: usize,
) {
    let text = text.trim();
    if text.is_empty() {
        return;
    }
    if role == "assistant" {
        if let Some(last) = out.back_mut() {
            if last.role == "assistant" {
                if !last.text.ends_with('\n') {
                    last.text.push_str("\n\n");
                } else if !last.text.ends_with("\n\n") {
                    last.text.push('\n');
                }
                last.text.push_str(text);
                return;
            }
        }
    }
    out.push_back(ChatMessage {
        role: role.to_string(),
        text: text.to_string(),
        at: at.to_string(),
    });
    while out.len() > limit {
        out.pop_front();
    }
}

fn timestamp_text(value: &Value) -> String {
    for key in ["timestamp", "created_at", "createdAt", "time", "updated_at"] {
        if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

/// 把消息内容（字符串或内容块数组）里的正文拼出来；推理/思考块不展示。
fn content_text(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return None;
        }
        return Some(trimmed.to_string());
    }
    let items = value.as_array()?;
    let mut parts: Vec<String> = Vec::new();
    for item in items {
        if item.get("thought").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if matches!(kind, "thinking" | "reasoning" | "thought") {
            continue;
        }
        if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
            if !text.trim().is_empty() {
                parts.push(text.trim().to_string());
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

/// Gemini CLI（以及同源的 Qwen Code / iFlow）历史记录：顶层 `type` 可能是 user /
/// gemini / model / assistant，正文在 `content`、`message.parts` 或 `parts`。
/// 带顶层 type 的控制记录（Qwen 的 system 快照等）不能因为 message.role 是 user 就误收。
pub(super) fn gemini_like_message(value: &Value) -> Option<(String, String)> {
    let top_type = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if !top_type.is_empty() {
        let role = match top_type.to_lowercase().as_str() {
            "user" | "human" => "user",
            "gemini" | "model" | "assistant" => "assistant",
            _ => return None,
        };
        let content = if let Some(message) = value.get("message") {
            message
                .get("parts")
                .or_else(|| message.get("content"))
                .or_else(|| value.get("content"))
        } else {
            value.get("parts").or_else(|| value.get("content"))
        }?;
        let text = content_text(content)?;
        return Some((role.to_string(), text));
    }
    // 没有顶层 type 时按 role / message.role 识别（Gemini 整份 JSON、iFlow ACP 会话等）。
    let (role_raw, content) = if let Some(message) = value.get("message") {
        let role = message
            .get("role")
            .and_then(|v| v.as_str())
            .or_else(|| value.get("role").and_then(|v| v.as_str()))
            .unwrap_or("");
        let content = message
            .get("parts")
            .or_else(|| message.get("content"))
            .or_else(|| value.get("content"))?;
        (role, content)
    } else {
        let role = value
            .get("role")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let content = value.get("parts").or_else(|| value.get("content"))?;
        (role, content)
    };
    let role = match role_raw.to_lowercase().as_str() {
        "user" | "human" => "user",
        "gemini" | "model" | "assistant" => "assistant",
        _ => return None,
    };
    let text = content_text(content)?;
    Some((role.to_string(), text))
}

/// Kimi Code 的 wire.jsonl：用户消息是 `context.append_message`，
/// 助手正文是 `context.append_loop_event` 里的 `content.part`。
pub(super) fn kimi_wire_message(value: &Value) -> Option<(String, String)> {
    let typ = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match typ {
        "context.append_message" => {
            let message = value.get("message")?;
            let role = message
                .get("role")
                .and_then(|v| v.as_str())
                .map(|r| match r.to_lowercase().as_str() {
                    "user" | "human" => "user",
                    "assistant" => "assistant",
                    _ => "",
                })
                .filter(|r| !r.is_empty())?;
            let text = message
                .get("content")
                .and_then(content_text)
                .or_else(|| message.get("text").and_then(|v| v.as_str()).map(String::from))?;
            Some((role.to_string(), text))
        }
        "context.append_loop_event" => {
            let event = value.get("event")?;
            if event.get("type").and_then(|v| v.as_str()) != Some("content.part") {
                return None;
            }
            let part = event.get("part")?;
            let kind = part.get("type").and_then(|v| v.as_str()).unwrap_or("text");
            if kind != "text" {
                return None;
            }
            let text = part.get("text").and_then(|v| v.as_str())?.trim();
            if text.is_empty() {
                return None;
            }
            Some(("assistant".to_string(), text.to_string()))
        }
        _ => None,
    }
}

/// 去掉终端 ANSI 转义、回车覆盖与控制字符，避免手机/桌面历史里出现乱码。
pub(super) fn strip_terminal_noise(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\u{1b}' => {
                // CSI/OSC 等转义序列：跳到终止字节。
                match chars.peek().copied() {
                    Some('[') => {
                        chars.next();
                        while let Some(c) = chars.next() {
                            if ('@'..='~').contains(&c) {
                                break;
                            }
                        }
                    }
                    Some(']') => {
                        chars.next();
                        while let Some(c) = chars.next() {
                            if c == '\u{7}' {
                                break;
                            }
                        }
                    }
                    _ => {}
                }
            }
            '\r' => {}
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

pub(super) fn clean_chat_text(text: &str, role: &str) -> String {
    let mut body = strip_terminal_noise(text);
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
    // Gemini CLI / iFlow / Codex / Trae CLI 会把工作区快照、环境提示写进用户消息，
    // 这些不是对话正文，不能让它们混进历史或在续聊时重复喂给模型。
    for (open, close) in [
        ("<session_context>", "</session_context>"),
        ("<hook_context>", "</hook_context>"),
        ("<environment_context>", "</environment_context>"),
    ] {
        while let (Some(start), Some(end)) = (body.find(open), body.find(close)) {
            if end <= start {
                break;
            }
            body.replace_range(start..end + close.len(), "");
        }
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

#[cfg(test)]
mod noise_tests {
    use super::*;

    #[test]
    fn terminal_escapes_and_control_chars_are_removed() {
        let raw = "\u{1b}[32m构建成功\u{1b}[0m\r\n第二行\u{7}\u{8}";
        assert_eq!(strip_terminal_noise(raw), "构建成功\n第二行");
        assert_eq!(clean_chat_text("  \u{1b}[31m报错\u{1b}[0m  ", "assistant"), "报错");
    }
}

/// Best-effort transcript reader for local session stores. Server-only agents
/// (Trae cloud chats, Doubao) have no local message body and return empty.
pub fn read_messages(session: &AgentSession, limit: usize) -> Vec<ChatMessage> {
    // 历史读取入口不总带 cwd；ACP 回放（session/load）必须提供它。
    let acp_cwd = if crate::commands::is_acp_agent(&session.agent_id)
        && session.cwd.trim().is_empty()
    {
        crate::acp_sessions::resolve_cwd(&session.agent_id, &session.id)
    } else {
        session.cwd.clone()
    };
    let source = Path::new(&session.source);
    let extension = source
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match session.agent_id.as_str() {
        "copilot-cli" if extension == "db" => copilot_messages(source, &session.id, limit),
        // 新版 Copilot CLI 把会话写在 ~/.copilot/session-state/<id>/events.jsonl。
        "copilot-cli" if extension == "jsonl" => copilot_events_messages(source, limit),
        "opencode" | "zcode" if extension == "db" => {
            opencode_messages(source, &session.id, limit)
        }
        "codex" => codex_messages(&session.id, limit),
        "gemini-cli" | "qwen-code" if extension == "json" || extension == "jsonl" => {
            gemini_messages(source, limit)
        }
        // iFlow 新版把会话写成 Claude Code 形状的 projects/*.jsonl，旧版沿用
        // Gemini 的 tmp/*/chats；按目录名分流，两种都能读。
        "iflow" if extension == "jsonl" => {
            let raw = source.to_string_lossy().replace('/', "\\").to_lowercase();
            if raw.contains("\\projects\\") {
                jsonl_messages(source, limit)
            } else {
                gemini_messages(source, limit)
            }
        }
        "iflow" if extension == "json" => gemini_messages(source, limit),
        "kimi-cli" if extension == "jsonl" => kimi_messages(source, limit),
        "trae-cli" if extension == "jsonl" => codex_rollout_messages(source, limit),
        // 豆包 / MiniMax 的会话不落本地文件，直接通过 ACP session/load 回放历史。
        "doubao" | "minimax-code" => {
            let local = if extension == "jsonl" {
                jsonl_messages(source, limit)
            } else {
                Vec::new()
            };
            if local.is_empty() {
                crate::acp_sessions::load_messages(&session.agent_id, &session.id, &acp_cwd, limit)
            } else {
                local
            }
        }
        "trae-cn" | "trae" => Vec::new(),
        // 其他 ACP Agent：优先本地会话文件，读不到再让 CLI 回放历史。
        _ if crate::commands::is_acp_agent(&session.agent_id) => {
            let local = if extension == "jsonl" {
                jsonl_messages(source, limit)
            } else {
                Vec::new()
            };
            if local.is_empty() {
                crate::acp_sessions::load_messages(&session.agent_id, &session.id, &acp_cwd, limit)
            } else {
                local
            }
        }
        _ if extension == "jsonl" => jsonl_messages(source, limit),
        _ => Vec::new(),
    }
}

/// 读取 Gemini CLI / Qwen Code / iFlow 的会话文件：既有整份 JSON，也有首行
/// 放元数据、后面逐行消息的 JSONL，统一兼容。
fn gemini_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let is_json = path
        .extension()
        .map(|e| e.to_string_lossy().eq_ignore_ascii_case("json"))
        .unwrap_or(false);
    if is_json {
        return gemini_messages_uncached(path, limit);
    }
    cached_tail_messages(path, limit, gemini_messages_uncached)
}

fn gemini_messages_uncached(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let extension = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    let mut visit = |value: &Value| {
        let list = value
            .get("messages")
            .and_then(|m| m.as_array())
            .or_else(|| value.get("chatHistory").and_then(|m| m.as_array()));
        if let Some(messages) = list {
            for item in messages {
                if let Some((role, text)) = gemini_like_message(item) {
                    let text = clean_chat_text(&text, &role);
                    push_message(&mut out, &role, &text, limit);
                }
            }
            return;
        }
        if value.get("sessionId").is_some() && value.get("type").is_none() {
            return;
        }
        if let Some((role, text)) = gemini_like_message(value) {
            let text = clean_chat_text(&text, &role);
            push_message(&mut out, &role, &text, limit);
        }
    };
    if extension == "json" {
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                visit(&value);
            }
        }
        return out.into();
    }
    for line in tail_lines(path) {
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            visit(&value);
        }
    }
    out.into()
}

fn kimi_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    cached_tail_messages(path, limit, kimi_messages_uncached)
}

fn kimi_messages_uncached(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for line in tail_lines(path) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some((role, text)) = kimi_wire_message(&value) {
            let text = clean_chat_text(&text, &role);
            push_message(&mut out, &role, &text, limit);
        }
    }
    out.into()
}

/// Codex 的索引只存元数据，正文在各线程的 rollout 文件里
/// （`~/.codex/sessions/<年>/<月>/<日>/rollout-<时间>-<会话 id>.jsonl`），
/// 因此按会话 id 匹配文件名再解析消息。
fn codex_messages(session_id: &str, limit: usize) -> Vec<ChatMessage> {
    let Some(path) = find_codex_rollout(session_id) else {
        return Vec::new();
    };
    codex_rollout_messages(&path, limit)
}

/// 在 `~/.codex/sessions` 里按会话 id 找最新的 rollout 文件；命中的路径缓存 20s。
fn find_codex_rollout(session_id: &str) -> Option<PathBuf> {
    if let Ok(cache) = codex_path_cache().lock() {
        if let Some((at, path)) = cache.get(session_id) {
            if at.elapsed() < CODEX_PATH_TTL && path.is_file() {
                return Some(path.clone());
            }
        }
    }
    let root = paths::home().join(".codex").join("sessions");
    let mut stack = vec![root];
    let mut found: Option<PathBuf> = None;
    let mut newest = SystemTime::UNIX_EPOCH;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !name.ends_with(".jsonl") || !name.contains(session_id) {
                continue;
            }
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            if found.is_none() || modified > newest {
                newest = modified;
                found = Some(path);
            }
        }
    }
    if let Some(path) = &found {
        if let Ok(mut cache) = codex_path_cache().lock() {
            cache.retain(|_, (at, _)| at.elapsed() < CODEX_PATH_TTL);
            cache.insert(session_id.to_string(), (Instant::now(), path.clone()));
        }
    }
    found
}

/// Codex / Trae CLI 的 rollout JSONL 解析：每条 payload 是 message 时取 role + content。
fn codex_rollout_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    cached_tail_messages(path, limit, codex_rollout_messages_uncached)
}

fn codex_rollout_messages_uncached(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for line in tail_lines(path) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(payload) = value.get("payload") else { continue };
        if payload.get("type").and_then(|x| x.as_str()) != Some("message") {
            continue;
        }
        let role = payload
            .get("role")
            .and_then(|x| x.as_str())
            .unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let Some(content) = payload.get("content") else { continue };
        let Some(text) = text_of(content) else { continue };
        let text = clean_chat_text(&text, role);
        // 连续的助手消息合并成一条，只保留最近 limit 条（会话末尾才是要看的进度）。
        push_message(&mut out, role, &text, limit);
    }
    out.into()
}

/// CodeBuddy / WorkBuddy 等 OpenAI Responses 风格的记录是否属于注入/压缩噪音。
fn is_plumbing_record(value: &Value) -> bool {
    let flag = |key: &str| value.get(key).and_then(|v| v.as_bool()) == Some(true);
    if flag("isMeta")
        || flag("isCompactInternal")
        || flag("isCompacted")
        || flag("isSummary")
        || value.get("compactType").is_some()
        || value.get("teammateMessage").is_some()
    {
        return true;
    }
    if let Some(provider) = value.get("providerData") {
        if provider.get("skipRun").and_then(|v| v.as_bool()) == Some(true) {
            return true;
        }
        if provider.get("agent").and_then(|v| v.as_str()) == Some("compact") {
            return true;
        }
    }
    false
}

fn jsonl_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    cached_tail_messages(path, limit, jsonl_messages_uncached)
}

fn jsonl_messages_uncached(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for line in tail_lines(path) {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if is_plumbing_record(&value) {
            continue;
        }
        // CodeBuddy 记录同时带 type:"message" 与 role:"user"；Claude 记录没有顶层 role。
        let role = value
            .get("role")
            .and_then(|x| x.as_str())
            .or_else(|| {
                ["type", "role"]
                    .iter()
                    .find_map(|key| value.get(key).and_then(|x| x.as_str()))
            })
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
        let at = timestamp_text(&value);
        // 长会话只保留末尾的 limit 条；旧实现从文件开头读，打开时看到的
        // 是很久以前的对话，还会把整个文件读一遍。同一轮的助手片段合并。
        push_message_at(&mut out, role, &text, &at, limit);
    }
    out.into()
}

/// 新版 GitHub Copilot CLI 的事件日志（events.jsonl）：用户正文在 user.message，
/// 助手正文在 assistant.message（多步工具调用时可能为空），最终答复常放在
/// task_complete 工具的 arguments.summary 里；session.task_complete 是同一份
/// 摘要的重复记录，需要跳过避免重复。
fn copilot_events_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    cached_tail_messages(path, limit, copilot_events_messages_uncached)
}

fn copilot_events_messages_uncached(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    let mut last_task_summary = String::new();
    for line in tail_lines(path) {
        if !line.contains("\"user.message\"")
            && !line.contains("\"assistant.message\"")
            && !line.contains("\"session.task_complete\"")
        {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let data = value.get("data").cloned().unwrap_or(Value::Null);
        let at = timestamp_text(&value);
        match kind {
            "user.message" => {
                if let Some(text) = data.get("content").and_then(|v| v.as_str()) {
                    let cleaned = clean_chat_text(text, "user");
                    if !cleaned.is_empty() {
                        push_message_at(&mut out, "user", &cleaned, &at, limit);
                        last_task_summary.clear();
                    }
                }
            }
            "assistant.message" => {
                if let Some(text) = data.get("content").and_then(|v| v.as_str()) {
                    let cleaned = clean_chat_text(text, "assistant");
                    if !cleaned.is_empty() {
                        push_message_at(&mut out, "assistant", &cleaned, &at, limit);
                    }
                }
                if let Some(tools) = data.get("toolRequests").and_then(|v| v.as_array()) {
                    for tool in tools {
                        if tool.get("name").and_then(|v| v.as_str()) != Some("task_complete") {
                            continue;
                        }
                        if let Some(summary) = tool
                            .pointer("/arguments/summary")
                            .and_then(|v| v.as_str())
                        {
                            let cleaned = clean_chat_text(summary, "assistant");
                            if !cleaned.is_empty() {
                                last_task_summary = cleaned.clone();
                                push_message_at(&mut out, "assistant", &cleaned, &at, limit);
                            }
                        }
                    }
                }
            }
            "session.task_complete" => {
                if let Some(summary) = data.get("summary").and_then(|v| v.as_str()) {
                    let cleaned = clean_chat_text(summary, "assistant");
                    if !cleaned.is_empty() && cleaned != last_task_summary {
                        push_message_at(&mut out, "assistant", &cleaned, &at, limit);
                    }
                }
            }
            _ => {}
        }
    }
    out.into()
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
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for (user, assistant) in rows.flatten() {
        let user = clean_chat_text(&user, "user");
        push_message(&mut out, "user", &user, limit);
        let assistant = clean_chat_text(&assistant, "assistant");
        push_message(&mut out, "assistant", &assistant, limit);
    }
    out.into()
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
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for (message_raw, part_raw) in rows.flatten() {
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
        // OpenCode 每调用一次工具就新建一条 assistant 消息，正文按 text part
        // 存进同一个会话；历史里必须按轮合并，否则一轮回复会碎成十几条气泡。
        push_message(&mut out, role, &text, limit);
    }
    out.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::agents::{sum_cindy_tokens, sum_workbuddy_tokens};
    use super::super::work::active_minutes;

    #[test]
    fn tail_lines_reads_past_a_truncated_multibyte_boundary() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-tail-{}.jsonl",
            std::process::id()
        ));
        let filler = "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"填充消息内容\"}}\n";
        let mut body = String::new();
        while body.len() < 4 * 1024 * 1024 + 256 {
            body.push_str(filler);
        }
        body.push_str("{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"最后一条\"}}\n");
        fs::write(&path, body).unwrap();
        let lines = tail_lines(&path);
        let _ = fs::remove_file(&path);
        assert!(lines.len() > 10);
        assert!(lines.last().unwrap().contains("最后一条"));
    }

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
    fn jsonl_keeps_latest_messages_not_the_first_ones() {
        let path = std::env::temp_dir().join("logtrace-session-latest-test.jsonl");
        let mut body = String::new();
        for index in 0..50 {
            body.push_str(&format!(
                "{{\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":\"第 {index} 条\"}}}}\n"
            ));
        }
        fs::write(&path, body).unwrap();
        let messages = jsonl_messages(&path, 5);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 5);
        assert!(messages[0].text.contains("第 45 条"));
        assert!(messages[4].text.contains("第 49 条"));
    }

    #[test]
    fn copilot_events_history_reads_user_assistant_and_task_summary() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-copilot-events-{}.jsonl",
            std::process::id()
        ));
        let body = concat!(
            "{\"type\":\"user.message\",\"data\":{\"content\":\"帮我看下日志\"},\"timestamp\":\"2027-01-01T06:00:00Z\"}\n",
            "{\"type\":\"assistant.message\",\"data\":{\"content\":\"\",\"toolRequests\":[{\"name\":\"powershell\",\"arguments\":{}}]},\"timestamp\":\"2027-01-01T06:00:05Z\"}\n",
            "{\"type\":\"assistant.turn_end\",\"data\":{\"turnId\":\"0\"},\"timestamp\":\"2027-01-01T06:00:06Z\"}\n",
            "{\"type\":\"assistant.message\",\"data\":{\"content\":\"\",\"toolRequests\":[{\"name\":\"task_complete\",\"arguments\":{\"summary\":\"日志看完了，没有问题。\"}}]},\"timestamp\":\"2027-01-01T06:01:00Z\"}\n",
            "{\"type\":\"session.task_complete\",\"data\":{\"summary\":\"日志看完了，没有问题。\"},\"timestamp\":\"2027-01-01T06:01:01Z\"}\n",
            "{\"type\":\"user.message\",\"data\":{\"content\":\"谢谢\"},\"timestamp\":\"2027-01-01T06:02:00Z\"}\n",
            "{\"type\":\"assistant.message\",\"data\":{\"content\":\"不客气\"},\"timestamp\":\"2027-01-01T06:02:02Z\"}\n"
        );
        fs::write(&path, body).unwrap();
        let messages = copilot_events_messages(&path, 20);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 4);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "帮我看下日志");
        assert_eq!(messages[0].at, "2027-01-01T06:00:00Z");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].text, "日志看完了，没有问题。");
        assert_eq!(messages[2].text, "谢谢");
        assert_eq!(messages[3].text, "不客气");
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
    fn consecutive_assistant_messages_merge_into_one_reply() {
        let path = std::env::temp_dir().join("logtrace-session-merge-test.jsonl");
        let body = r#"{"type":"user","message":{"role":"user","content":"继续"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"对话框出来了，这次点「下载」那个按钮。"}]}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"下到了，开始解压并看项目结构。"}]}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"页面重构已经完成。"}]}}
{"type":"user","message":{"role":"user","content":"谢谢"}}
"#;
        fs::write(&path, body).unwrap();
        let messages = jsonl_messages(&path, 10);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[1].role, "assistant");
        assert!(messages[1].text.contains("对话框出来了"));
        assert!(messages[1].text.contains("页面重构已经完成"));
        assert!(messages[1].text.contains("\n\n"));
        assert_eq!(messages[2].text, "谢谢");
    }

    #[test]
    fn opencode_turns_merge_parts_and_steps() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-opencode-merge-{}.db",
            std::process::id()
        ));
        let _ = fs::remove_file(&path);
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
                 CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
                 INSERT INTO message VALUES ('m1','s1',1,'{\"role\":\"user\"}');
                 INSERT INTO message VALUES ('m2','s1',2,'{\"role\":\"assistant\"}');
                 INSERT INTO message VALUES ('m3','s1',3,'{\"role\":\"assistant\"}');
                 INSERT INTO message VALUES ('m4','s1',4,'{\"role\":\"assistant\"}');
                 INSERT INTO part VALUES ('p1','m1','s1',1,'{\"type\":\"text\",\"text\":\"继续\"}');
                 INSERT INTO part VALUES ('p2','m2','s1',2,'{\"type\":\"text\",\"text\":\"先看目录。\"}');
                 INSERT INTO part VALUES ('p3','m2','s1',3,'{\"type\":\"tool\",\"text\":\"ignored\"}');
                 INSERT INTO part VALUES ('p4','m3','s1',4,'{\"type\":\"text\",\"text\":\"改好了。\"}');
                 INSERT INTO part VALUES ('p5','m4','s1',5,'{\"type\":\"text\",\"text\":\"测试通过。\"}');",
            )
            .unwrap();
        }
        let messages = opencode_messages(&path, "s1", 20);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "继续");
        assert_eq!(messages[1].role, "assistant");
        assert!(messages[1].text.contains("先看目录。"));
        assert!(messages[1].text.contains("改好了。"));
        assert!(messages[1].text.contains("测试通过。"));
        assert!(!messages[1].text.contains("ignored"));
    }

    #[test]
    fn gemini_and_qwen_jsonl_history_is_merged() {
        let gemini = std::env::temp_dir().join("logtrace-gemini-test.jsonl");
        fs::write(
            &gemini,
            concat!(
                "{\"sessionId\":\"session-7\",\"startTime\":\"2026-07-17T09:00:00Z\"}\n",
                "{\"id\":\"m1\",\"type\":\"user\",\"content\":\"帮我修配置\"}\n",
                "{\"id\":\"m2\",\"type\":\"gemini\",\"content\":[{\"text\":\"先看配置。\"}]}\n",
                "{\"id\":\"m3\",\"type\":\"gemini\",\"content\":[{\"text\":\"已修好。\"}]}\n"
            ),
        )
        .unwrap();
        let messages = gemini_messages(&gemini, 10);
        let _ = fs::remove_file(&gemini);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "帮我修配置");
        assert!(messages[1].text.contains("先看配置。"));
        assert!(messages[1].text.contains("已修好。"));

        let qwen = std::env::temp_dir().join("logtrace-qwen-test.jsonl");
        fs::write(
            &qwen,
            concat!(
                "{\"type\":\"user\",\"sessionId\":\"s7\",\"message\":{\"role\":\"user\",\"parts\":[{\"text\":\"继续\"}]}}\n",
                "{\"type\":\"assistant\",\"sessionId\":\"s7\",\"message\":{\"role\":\"model\",\"parts\":[{\"text\":\"想一下\",\"thought\":true},{\"text\":\"正文一\"}]}}\n",
                "{\"type\":\"assistant\",\"sessionId\":\"s7\",\"message\":{\"role\":\"model\",\"parts\":[{\"text\":\"正文二\"}]}}\n"
            ),
        )
        .unwrap();
        let messages = gemini_messages(&qwen, 10);
        let _ = fs::remove_file(&qwen);
        assert_eq!(messages.len(), 2);
        assert!(messages[1].text.contains("正文一"));
        assert!(messages[1].text.contains("正文二"));
        assert!(!messages[1].text.contains("想一下"));
    }

    #[test]
    fn injected_context_and_qwen_system_records_are_skipped() {
        // Qwen 的真实记录：system 记录里 message.role 也是 user，不能当成用户消息；
        // iFlow ACP 会话把 chatHistory 放在顶层，parts 里的 thought 需要跳过。
        let qwen = std::env::temp_dir().join("logtrace-qwen-system-test.jsonl");
        fs::write(
            &qwen,
            concat!(
                "{\"type\":\"system\",\"sessionId\":\"s1\",\"cwd\":\"C:\\\\tmp\",\"message\":{\"role\":\"user\",\"parts\":[{\"text\":\"<system-reminder>noise</system-reminder>\"}]}}\n",
                "{\"type\":\"user\",\"sessionId\":\"s1\",\"cwd\":\"C:\\\\tmp\",\"message\":{\"role\":\"user\",\"parts\":[{\"text\":\"Reply with exactly: OK\"}]}}\n",
                "{\"type\":\"assistant\",\"sessionId\":\"s1\",\"message\":{\"role\":\"model\",\"parts\":[{\"text\":\"想一想\",\"thought\":true},{\"text\":\"OK\"}]}}\n"
            ),
        )
        .unwrap();
        let messages = gemini_messages(&qwen, 10);
        let _ = fs::remove_file(&qwen);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "Reply with exactly: OK");
        assert_eq!(messages[1].text, "OK");

        let iflow = std::env::temp_dir().join("logtrace-iflow-acp-test.json");
        fs::write(
            &iflow,
            r#"{"sessionId":"s2","cwd":"C:/tmp","chatHistory":[
              {"role":"user","parts":[{"text":"<session_context>snapshot</session_context>"},{"text":"你好"}]},
              {"role":"model","parts":[{"thought":true,"text":"思考"},{"text":"你好呀"}]}
            ]}"#,
        )
        .unwrap();
        let messages = gemini_messages(&iflow, 10);
        let _ = fs::remove_file(&iflow);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "你好");
        assert_eq!(messages[1].text, "你好呀");
    }

    #[test]
    fn kimi_wire_history_keeps_user_and_merged_assistant() {
        let path = std::env::temp_dir().join("logtrace-kimi-test.jsonl");
        fs::write(
            &path,
            concat!(
                "{\"type\":\"metadata\",\"protocol_version\":\"1.4\"}\n",
                "{\"type\":\"context.append_message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"把连接池调到 40\"}]}}\n",
                "{\"type\":\"context.append_loop_event\",\"event\":{\"type\":\"step.begin\"}}\n",
                "{\"type\":\"context.append_loop_event\",\"event\":{\"type\":\"content.part\",\"part\":{\"type\":\"think\",\"text\":\"不展示\"}}}\n",
                "{\"type\":\"context.append_loop_event\",\"event\":{\"type\":\"content.part\",\"part\":{\"type\":\"text\",\"text\":\"已调整连接池。\"}}}\n",
                "{\"type\":\"context.append_loop_event\",\"event\":{\"type\":\"content.part\",\"part\":{\"type\":\"text\",\"text\":\"测试通过。\"}}}\n"
            ),
        )
        .unwrap();
        let messages = kimi_messages(&path, 10);
        let _ = fs::remove_file(&path);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "把连接池调到 40");
        assert!(messages[1].text.contains("已调整连接池。"));
        assert!(messages[1].text.contains("测试通过。"));
        assert!(!messages[1].text.contains("不展示"));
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
