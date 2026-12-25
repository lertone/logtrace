//! 会话正文检索：把已扫描会话的正文缓存在本机，支持按关键字搜内容。
//!
//! 不引入 SQLite：会话量在几百个量级，把每个会话的正文拼成一段纯文本
//! （截断）存一个 JSON 索引就够用；搜索时做子串匹配，中文不需要分词。
//! 索引只写本机账本目录，不联网。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 最多索引这么多个会话（按更新时间取最近的）。
const MAX_SESSIONS: usize = 150;
/// 每个会话最多读这么多条消息。
const MAX_MESSAGES: usize = 200;
/// 每个会话正文拼完后的最大字符数，避免索引文件过大。
const MAX_TEXT_CHARS: usize = 8000;
/// 索引整体缓存多久。
const INDEX_TTL_SECS: u64 = 5 * 60;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedSession {
    pub agent_id: String,
    pub agent: String,
    pub session_id: String,
    pub title: String,
    pub project: String,
    pub updated_at: String,
    /// 会话文件的更新时间戳；变了就说明要重新读正文。
    pub stamp: String,
    pub text: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SearchIndex {
    #[serde(default)]
    sessions: Vec<IndexedSession>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSearchHit {
    pub agent_id: String,
    pub session_id: String,
    pub agent: String,
    pub title: String,
    pub project: String,
    pub updated_at: String,
    pub snippet: String,
    pub matches: usize,
}

fn index_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("chat-search-index.json")
}

fn memory_index() -> &'static Mutex<Option<(Instant, SearchIndex)>> {
    static INDEX: OnceLock<Mutex<Option<(Instant, SearchIndex)>>> = OnceLock::new();
    INDEX.get_or_init(|| Mutex::new(None))
}

fn load_index() -> SearchIndex {
    std::fs::read_to_string(index_file())
        .ok()
        .and_then(|text| serde_json::from_str::<SearchIndex>(&text).ok())
        .unwrap_or_default()
}

fn save_index(index: &SearchIndex) {
    if let Ok(text) = serde_json::to_string(index) {
        let _ = std::fs::create_dir_all(crate::paths::ledger_home());
        let _ = std::fs::write(index_file(), text);
    }
}

/// 增量重建索引：会话没更新（stamp 相同）就复用已有正文，只读变化过的。
fn build_index() -> SearchIndex {
    let sessions = crate::sessions::scan();
    let mut existing: HashMap<String, IndexedSession> = load_index()
        .sessions
        .into_iter()
        .map(|item| (key(&item.agent_id, &item.session_id), item))
        .collect();
    let mut sorted: Vec<_> = sessions.into_iter().collect();
    sorted.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    sorted.truncate(MAX_SESSIONS);
    let mut next = Vec::with_capacity(sorted.len());
    for session in sorted {
        let stamp = session_stamp(&session);
        let cache_key = key(&session.agent_id, &session.id);
        if let Some(old) = existing.remove(&cache_key) {
            if old.stamp == stamp && !old.text.is_empty() {
                next.push(old);
                continue;
            }
        }
        let messages = crate::sessions::read_messages(&session, MAX_MESSAGES);
        let mut text = String::new();
        for message in messages {
            if text.chars().count() >= MAX_TEXT_CHARS {
                break;
            }
            text.push_str(&message.text);
            text.push('\n');
        }
        let text: String = text.chars().take(MAX_TEXT_CHARS).collect();
        next.push(IndexedSession {
            agent_id: session.agent_id.clone(),
            agent: session.agent.clone(),
            session_id: session.id.clone(),
            title: session.title.clone(),
            project: session.project.clone(),
            updated_at: session.updated_at.clone(),
            stamp,
            text,
        });
    }
    SearchIndex { sessions: next }
}

/// 用会话的更新时间 + 条数当版本戳：这两个变了正文才可能变。
fn session_stamp(session: &crate::models::AgentSession) -> String {
    format!("{}|{}", session.updated_at, session.message_count)
}

fn key(agent_id: &str, session_id: &str) -> String {
    format!("{agent_id}:{session_id}")
}

fn searchable_index() -> SearchIndex {
    if let Ok(guard) = memory_index().lock() {
        if let Some((at, index)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(INDEX_TTL_SECS) {
                return SearchIndex {
                    sessions: index.sessions.clone(),
                };
            }
        }
    }
    let index = build_index();
    save_index(&index);
    if let Ok(mut guard) = memory_index().lock() {
        *guard = Some((Instant::now(), SearchIndex {
            sessions: index.sessions.clone(),
        }));
    }
    index
}

/// 命中位置前后各取一段做预览，保留可读上下文。
fn snippet_around(text: &str, needle: &str) -> String {
    let lower = text.to_lowercase();
    let Some(pos) = lower.find(needle) else {
        return text.chars().take(120).collect();
    };
    let chars: Vec<char> = text.chars().collect();
    // 字节位置换算成字符位置，避免切断中文。
    let char_pos = lower[..pos].chars().count();
    let start = char_pos.saturating_sub(40);
    let end = (char_pos + needle.chars().count() + 80).min(chars.len());
    let mut out: String = chars[start..end].iter().collect();
    out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if start > 0 {
        out.insert(0, '…');
    }
    if end < chars.len() {
        out.push('…');
    }
    out
}

/// 在会话正文里搜关键字。多个关键字按空格分开，需要全部命中。
#[tauri::command]
pub async fn search_chat_text(query: String, limit: Option<usize>) -> Vec<ChatSearchHit> {
    let raw = query.trim().to_lowercase();
    if raw.chars().count() < 2 {
        return Vec::new();
    }
    let terms: Vec<String> = raw.split_whitespace().map(|s| s.to_string()).collect();
    let max = limit.unwrap_or(30).min(100);
    tauri::async_runtime::spawn_blocking(move || {
        let index = searchable_index();
        let mut hits = Vec::new();
        for item in index.sessions {
            let lower = item.text.to_lowercase();
            let title_lower = item.title.to_lowercase();
            // 标题命中但正文没有的情况也算一条，附上标题。
            let body_matches = terms.iter().all(|term| lower.contains(term));
            let title_hits = terms.iter().all(|term| title_lower.contains(term));
            if !body_matches && !title_hits {
                continue;
            }
            let matches = terms
                .iter()
                .map(|term| lower.matches(term.as_str()).count())
                .sum::<usize>()
                .max(1);
            let snippet = if body_matches {
                snippet_around(&item.text, &terms[0])
            } else {
                item.title.clone()
            };
            hits.push(ChatSearchHit {
                agent: item.agent,
                agent_id: item.agent_id,
                session_id: item.session_id,
                title: item.title,
                project: item.project,
                updated_at: item.updated_at,
                snippet,
                matches,
            });
        }
        // 命中次数多的优先，其次按更新时间。
        hits.sort_by(|a, b| {
            b.matches
                .cmp(&a.matches)
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        hits.truncate(max);
        hits
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_keeps_context_and_marks_truncation() {
        let text = format!("{}关键结论在这里{}", "开头".repeat(40), "结尾".repeat(40));
        let snippet = snippet_around(&text, "关键结论");
        assert!(snippet.contains("关键结论"));
        assert!(snippet.starts_with('…'));
        assert!(snippet.ends_with('…'));
    }

    #[test]
    fn snippet_falls_back_when_missing() {
        let snippet = snippet_around("完全无关的正文", "找不到");
        assert!(!snippet.is_empty());
    }
}
