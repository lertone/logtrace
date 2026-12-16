use super::*;
use serde::Serialize;
use std::collections::VecDeque;

/// 只从文件尾部读这么多字节。长会话的正文全在末尾，读整个 JSONL 既慢又
/// 占内存；4MB 足够覆盖最近几百轮消息。
const TAIL_BYTES: u64 = 4 * 1024 * 1024;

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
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
        "codex" => codex_messages(&session.id, limit),
        "trae-cn" | "trae" | "doubao" | "minimax-code" => Vec::new(),
        _ if extension == "jsonl" => jsonl_messages(source, limit),
        _ => Vec::new(),
    }
}

/// Codex 的索引只存元数据，正文在各线程的 rollout 文件里
/// （`~/.codex/sessions/<年>/<月>/<日>/rollout-<时间>-<会话 id>.jsonl`），
/// 因此按会话 id 匹配文件名再解析消息。
fn codex_messages(session_id: &str, limit: usize) -> Vec<ChatMessage> {
    let root = paths::home().join(".codex").join("sessions");
    let mut stack = vec![root];
    let mut found: Option<PathBuf> = None;
    let mut newest = std::time::SystemTime::UNIX_EPOCH;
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
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            if found.is_none() || modified > newest {
                newest = modified;
                found = Some(path);
            }
        }
    }
    let Some(path) = found else { return Vec::new() };
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for line in tail_lines(&path) {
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
        if text.is_empty() {
            continue;
        }
        out.push_back(ChatMessage {
            role: role.to_string(),
            text,
        });
        // 只保留最近 limit 条：会话末尾才是用户要看的进度。
        if out.len() > limit {
            out.pop_front();
        }
    }
    out.into()
}

fn jsonl_messages(path: &Path, limit: usize) -> Vec<ChatMessage> {
    let mut out: VecDeque<ChatMessage> = VecDeque::new();
    for line in tail_lines(path) {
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
        out.push_back(ChatMessage {
            role: role.to_string(),
            text,
        });
        // 长会话只保留末尾的 limit 条；旧实现从文件开头读，打开时看到的
        // 是很久以前的对话，还会把整个文件读一遍。
        if out.len() > limit {
            out.pop_front();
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
