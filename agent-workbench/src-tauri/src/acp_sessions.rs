//! 通用 ACP 会话桥：有些 CLI 不把会话写成本地 JSONL，只通过 ACP 的
//! `session/list` / `session/load` 暴露（豆包、MiniMax 等）。这里用一个短暂的
//! 子进程完成握手、列会话、读取历史回放，供扫描器与历史读取复用。

use crate::sessions::ChatMessage;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader, Write};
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
