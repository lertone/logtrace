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
