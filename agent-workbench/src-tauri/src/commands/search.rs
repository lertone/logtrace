use super::*;
use serde::Serialize;

/// 全局搜索的一条结果：项目、待办、账本或某个 Agent 会话。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub project: String,
    pub session_id: String,
    pub agent_id: String,
    pub source: String,
    pub project_id: String,
}

fn contains(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(needle)
}

/// 命中位置前后各截 40 个字，避免把整段回复搬进搜索结果。
fn snippet(text: &str, needle: &str) -> String {
    let lower = text.to_lowercase();
    let Some(pos) = lower.find(needle) else {
        return text.chars().take(90).collect();
    };
    let prefix = text[..pos].chars().count().saturating_sub(36);
    let tail: String = text.chars().skip(prefix).take(120).collect();
    format!("…{}…", tail.replace('\n', " "))
}

pub(crate) fn global_search_blocking(query: &str, limit: usize) -> Vec<SearchHit> {
    let needle = query.trim().to_lowercase();
    if needle.chars().count() < 2 {
        return Vec::new();
    }
    let mut hits: Vec<SearchHit> = Vec::new();

    for project in projects::load_projects() {
        let text = format!(
            "{} {} {} {}",
            project.name, project.alias, project.note, project.path
        );
        if contains(&text, &needle) {
            hits.push(SearchHit {
                kind: "project".into(),
                title: if project.alias.is_empty() {
                    project.name.clone()
                } else {
                    project.alias.clone()
                },
                subtitle: project.path.clone(),
                project: project.name.clone(),
                session_id: String::new(),
                agent_id: String::new(),
                source: String::new(),
                project_id: project.id.clone(),
            });
        }
    }

    let entries = ledger::load_entries();
    for todo in todos::build(&entries) {
        if contains(&todo.content, &needle) {
            hits.push(SearchHit {
                kind: "todo".into(),
                title: todo.content.replace('\n', " "),
                subtitle: format!("{} · {:?}", todo.project, todo.status),
                project: todo.project.clone(),
                session_id: String::new(),
                agent_id: String::new(),
                source: String::new(),
                project_id: String::new(),
            });
        }
        if hits.len() >= limit {
            return hits;
        }
    }

    for entry in entries.iter().rev().take(1200) {
        let text = format!("{} {} {}", entry.summary, entry.content, entry.message);
        if contains(&text, &needle) {
            hits.push(SearchHit {
                kind: "entry".into(),
                title: snippet(&entry.summary, &needle),
                subtitle: format!("{} · {} · {}", entry.project, entry.kind, entry.timestamp),
                project: entry.project.clone(),
                session_id: String::new(),
                agent_id: entry.agent.clone(),
                source: String::new(),
                project_id: String::new(),
            });
        }
        if hits.len() >= limit {
            return hits;
        }
    }

    let sessions = sessions::scan();
    for session in &sessions {
        if hits.len() >= limit {
            return hits;
        }
        let text = format!("{} {} {}", session.title, session.project, session.cwd);
        if !contains(&text, &needle) {
            continue;
        }
        hits.push(SearchHit {
            kind: "session".into(),
            title: session.title.clone(),
            subtitle: format!("{} · {}", session.agent, session.project),
            project: session.project.clone(),
            session_id: session.id.clone(),
            agent_id: session.agent_id.clone(),
            source: session.source.clone(),
            project_id: String::new(),
        });
    }

    // 会话正文：只读最近 30 个有内容的 Claude 会话，单个最多看 80 条，
    // 避免搜索框把整台机器的日志翻一遍。
    for session in sessions
        .iter()
        .filter(|s| s.source.ends_with(".jsonl") && s.message_count > 0)
        .take(30)
    {
        if hits.len() >= limit {
            break;
        }
        let messages = sessions::read_messages(session, 80);
        if let Some(message) = messages.iter().find(|m| contains(&m.text, &needle)) {
            hits.push(SearchHit {
                kind: "session".into(),
                title: format!("{} · {}", session.title, snippet(&message.text, &needle)),
                subtitle: format!("{} · {}", session.agent, session.project),
                project: session.project.clone(),
                session_id: session.id.clone(),
                agent_id: session.agent_id.clone(),
                source: session.source.clone(),
                project_id: String::new(),
            });
        }
    }

    hits.truncate(limit);
    hits
}

#[tauri::command]
pub async fn global_search(query: String, limit: Option<usize>) -> Vec<SearchHit> {
    let limit = limit.unwrap_or(40).clamp(1, 80);
    tauri::async_runtime::spawn_blocking(move || global_search_blocking(&query, limit))
        .await
        .unwrap_or_default()
}
