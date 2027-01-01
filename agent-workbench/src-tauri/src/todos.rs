use crate::models::{LedgerEntry, TodoState, TodoView};
use crate::paths;
use std::collections::HashMap;
use std::fs;

fn valid(status: &str) -> bool {
    matches!(status, "open" | "doing" | "done" | "failed")
}

pub fn load_states() -> HashMap<String, TodoState> {
    fs::read_to_string(paths::todos_state_file())
        .ok()
        .and_then(|c| serde_json::from_str(&c).ok())
        .unwrap_or_default()
}

fn save_states(states: &HashMap<String, TodoState>) -> Result<(), String> {
    let json = serde_json::to_string_pretty(states).map_err(|e| e.to_string())?;
    fs::write(paths::todos_state_file(), json).map_err(|e| format!("保存待办状态失败：{e}"))?;
    // 待办状态（doing / done / failed）变化后立即唤醒手机长轮询。
    crate::companion::notify_change();
    Ok(())
}

fn state_is_newer(state_time: &str, todo_time: &str) -> bool {
    // Agents write RFC3339 UTC ("...Z") while the workbench writes local time
    // ("...+08:00"). Comparing those as raw strings makes a local "doing"
    // state beat an agent's later "done" write. Compare real instants instead.
    match (
        chrono::DateTime::parse_from_rfc3339(state_time),
        chrono::DateTime::parse_from_rfc3339(todo_time),
    ) {
        (Ok(state), Ok(todo)) => state >= todo,
        _ => state_time >= todo_time,
    }
}

pub fn build(entries: &[LedgerEntry]) -> Vec<TodoView> {
    let mut todos: Vec<TodoView> = Vec::new();

    for entry in entries {
        if entry.kind == "todo" && entry.trusted() {
            todos.push(TodoView {
                id: entry.id.clone(),
                project: entry.project.clone(),
                content: entry.summary.clone(),
                attachments: entry.attachments.clone(),
                status: "open".into(),
                created_at: entry.timestamp.clone(),
                updated_at: entry.timestamp.clone(),
                source: if entry.agent == "Log Trace" {
                    "user".into()
                } else {
                    "agent".into()
                },
                supervised: false,
                executor_agent: String::new(),
                depends_on: entry.depends_on.clone(),
                blocked_by: Vec::new(),
                ready: false,
                attempts: 0,
                last_error: String::new(),
                dispatch_stage: String::new(),
                dispatch_agent: String::new(),
                dispatch_at: String::new(),
                dispatch_detail: String::new(),
            });
        } else if entry.kind == "todo_update"
            && entry.trusted()
            && !entry.todo_id.is_empty()
            && valid(&entry.status)
        {
            if let Some(t) = todos.iter_mut().find(|t| t.id == entry.todo_id) {
                t.status = entry.status.clone();
                t.updated_at = entry.timestamp.clone();
                t.source = "agent".into();
            }
        }
    }

    let states = load_states();
    for todo in todos.iter_mut() {
        if let Some(state) = states.get(&todo.id) {
            // The newest write wins. This lets an Agent's `todo_update done`
            // beat the local "doing" state we wrote when launching it, while
            // still allowing the user to reopen or re-mark a todo afterwards.
            let state_is_newer = state_is_newer(&state.updated_at, &todo.updated_at);
            if state_is_newer {
                if valid(&state.status) {
                    todo.status = state.status.clone();
                    todo.supervised = state.supervised && state.status != "done";
                }
            }
            if !state.content.trim().is_empty() {
                todo.content = state.content.clone();
            }
            if !state.depends_on.is_empty() {
                todo.depends_on = state.depends_on.clone();
            }
            todo.attempts = todo.attempts.max(state.attempts);
            if !state.last_error.trim().is_empty() {
                todo.last_error = state.last_error.clone();
            }
            if !state.dispatch_stage.trim().is_empty() {
                todo.dispatch_stage = state.dispatch_stage.clone();
                todo.dispatch_agent = state.dispatch_agent.clone();
                todo.dispatch_at = state.dispatch_at.clone();
                todo.dispatch_detail = state.dispatch_detail.clone();
            }
            if state_is_newer {
                todo.updated_at = state.updated_at.clone();
                todo.source = "user".into();
            }
        }
    }

    let rank = |s: &str| match s {
        "failed" => 0,
        "doing" => 0,
        "open" => 1,
        _ => 2,
    };
    // A todo is blocked until every dependency reaches done. Missing ids also
    // block: silently dropping an unknown dependency is how broken graphs get
    // executed out of order.
    let statuses: HashMap<String, String> = todos
        .iter()
        .map(|todo| (todo.id.clone(), todo.status.clone()))
        .collect();
    for todo in todos.iter_mut() {
        todo.blocked_by = todo
            .depends_on
            .iter()
            .filter(|id| statuses.get(*id).map(|status| status != "done").unwrap_or(true))
            .cloned()
            .collect();
        todo.ready = todo.status == "open" && todo.blocked_by.is_empty();
    }
    todos.sort_by(|a, b| {
        rank(&a.status)
            .cmp(&rank(&b.status))
            .then_with(|| b.ready.cmp(&a.ready))
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
    todos
}

pub fn update(id: &str, status: &str, content: Option<String>) -> Result<(), String> {
    if !valid(status) {
        return Err("未知的待办状态".into());
    }
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    entry.status = status.to_string();
    entry.updated_at = paths::now_iso();
    if status != "doing" {
        entry.supervised = false;
    }
    if let Some(text) = content {
        entry.content = text;
    }
    save_states(&states)
}

/// Mark a todo as dispatched by the AI assistant. The flag is surfaced in the UI
/// while the agent works and is cleared when the todo reaches done/open.
pub fn set_supervised(id: &str, supervised: bool) -> Result<(), String> {
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    if supervised {
        if entry.status.is_empty() {
            entry.status = "doing".into();
        }
        entry.updated_at = paths::now_iso();
    }
    // When clearing after an Agent's "done", do NOT bump updated_at: the state
    // still says "doing" and a newer state timestamp would override the Agent.
    entry.supervised = supervised;
    save_states(&states)
}

/// 记录最近一次派单到了哪一步。派单本身不改待办状态，避免「按了回车」
/// 就被当成 Agent 已经开始干活。
pub fn record_dispatch(id: &str, agent: &str, stage: &str) -> Result<(), String> {
    record_dispatch_detail(id, agent, stage, "")
}

pub fn record_dispatch_detail(id: &str, agent: &str, stage: &str, detail: &str) -> Result<(), String> {
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    entry.dispatch_stage = stage.to_string();
    entry.dispatch_agent = agent.to_string();
    entry.dispatch_at = paths::now_iso();
    entry.dispatch_detail = detail.trim().to_string();
    save_states(&states)
}

pub fn delete_state(id: &str) {
    let mut states = load_states();
    if states.remove(id).is_some() {
        let _ = save_states(&states);
    }
}

/// Persist the dependency list for a todo. Missing/self/cyclic dependencies are
/// validated by the command layer before reaching here.
pub fn set_dependencies(id: &str, depends_on: Vec<String>) -> Result<(), String> {
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    entry.depends_on = depends_on;
    entry.updated_at = paths::now_iso();
    save_states(&states)
}

/// Record a failure with its reason and bump the attempt counter, so the UI can
/// offer a bounded retry instead of losing the error.
pub fn record_failure(id: &str, reason: &str) -> Result<(), String> {
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    entry.status = "failed".into();
    entry.attempts = entry.attempts.saturating_add(1);
    entry.last_error = reason.to_string();
    entry.updated_at = paths::now_iso();
    entry.supervised = false;
    save_states(&states)
}

pub fn retry(id: &str) -> Result<(), String> {
    let mut states = load_states();
    let entry = states.entry(id.to_string()).or_default();
    entry.status = "open".into();
    entry.last_error.clear();
    entry.updated_at = paths::now_iso();
    entry.supervised = false;
    save_states(&states)
}

pub fn sync_project_file(project_name: &str, todos: &[TodoView]) -> Result<(), String> {
    let file = paths::project_todos_file(project_name);
    let open: Vec<&TodoView> = todos
        .iter()
        .filter(|t| t.project == project_name && t.status != "done")
        .collect();
    if open.is_empty() {
        if file.exists() {
            let _ = fs::remove_file(file);
        }
        return Ok(());
    }
    let mut text = format!("# {project_name} · 当前待办\n\n");
    for todo in open {
        let mark = if todo.status == "doing" {
            "[~]"
        } else if todo.status == "failed" {
            "[!]"
        } else {
            "[ ]"
        };
        text.push_str(&format!(
            "- {mark} (todo:{}) {}\n",
            todo.id,
            todo.content.replace('\n', " ")
        ));
    }
    text.push_str("\n完成后请按契约追加 todo_update，status 为 done；开始处理时写 doing。\n");
    if let Ok(existing) = fs::read_to_string(&file) {
        if existing == text {
            return Ok(());
        }
    }
    fs::write(&file, text).map_err(|e| format!("写入待办清单失败：{e}"))
}

pub fn sync_all(projects: &[crate::models::Project], todos: &[TodoView]) {
    for project in projects {
        let _ = sync_project_file(&project.name, todos);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo_entry(id: &str, depends_on: Vec<String>) -> LedgerEntry {
        LedgerEntry {
            id: id.into(),
            kind: "todo".into(),
            timestamp: format!("2026-12-08T10:00:0{}+08:00", id.len()),
            project: "demo".into(),
            summary: format!("task {id}"),
            agent: "Log Trace".into(),
            depends_on,
            ..Default::default()
        }
    }

    fn done_entry(id: &str) -> LedgerEntry {
        LedgerEntry {
            kind: "todo_update".into(),
            timestamp: "2026-12-08T11:00:00+08:00".into(),
            project: "demo".into(),
            todo_id: id.into(),
            status: "done".into(),
            ..Default::default()
        }
    }

    #[test]
    fn dependency_blocks_until_done() {
        let entries = vec![todo_entry("a", vec![]), todo_entry("b", vec!["a".into()])];
        let todos = build(&entries);
        let b = todos.iter().find(|todo| todo.id == "b").unwrap();
        assert!(!b.ready);
        assert_eq!(b.blocked_by, vec!["a".to_string()]);

        let entries = vec![
            todo_entry("a", vec![]),
            todo_entry("b", vec!["a".into()]),
            done_entry("a"),
        ];
        let todos = build(&entries);
        let b = todos.iter().find(|todo| todo.id == "b").unwrap();
        assert!(b.ready);
        assert!(b.blocked_by.is_empty());
    }

    #[test]
    fn missing_dependency_keeps_task_blocked() {
        let todos = build(&[todo_entry("x", vec!["missing".into()])]);
        assert!(!todos[0].ready);
        assert_eq!(todos[0].blocked_by, vec!["missing".to_string()]);
    }
}
