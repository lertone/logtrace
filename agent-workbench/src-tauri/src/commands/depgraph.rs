//! Todo dependency graph and failure recovery.
//!
//! Dependencies live in the local todo state file, not in the ledger, so a
//! user can re-order work without waiting for an Agent write. The graph is
//! validated before it is saved: missing ids, self references and cycles are
//! rejected. `run_todo` refuses blocked tasks, and failed tasks can be retried
//! up to a bounded number of attempts with their last error preserved.

use super::*;

fn reaches(
    graph: &HashMap<String, Vec<String>>,
    current: &str,
    target: &str,
    seen: &mut HashSet<String>,
) -> bool {
    if current == target {
        return true;
    }
    if !seen.insert(current.to_string()) {
        return false;
    }
    graph
        .get(current)
        .map(|deps| {
            deps.iter()
                .any(|dep| reaches(graph, dep, target, seen))
        })
        .unwrap_or(false)
}

#[tauri::command]
pub fn set_todo_dependencies(
    todo_id: String,
    depends_on: Vec<String>,
) -> Result<Vec<TodoView>, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    let todos = todos::build(&ledger::load_entries());
    if !todos.iter().any(|todo| todo.id == todo_id) {
        return Err("待办不存在".into());
    }
    if depends_on.iter().any(|id| id == &todo_id) {
        return Err("待办不能依赖自己".into());
    }
    for dep in &depends_on {
        if !todos.iter().any(|todo| &todo.id == dep) {
            return Err(format!("依赖的待办不存在：{dep}"));
        }
    }
    let mut graph: HashMap<String, Vec<String>> = todos
        .iter()
        .map(|todo| (todo.id.clone(), todo.depends_on.clone()))
        .collect();
    graph.insert(todo_id.clone(), depends_on.clone());
    for dep in &depends_on {
        let mut seen = HashSet::new();
        if reaches(&graph, dep, &todo_id, &mut seen) {
            return Err(format!("依赖会形成环：{dep} 最终又依赖当前待办"));
        }
    }
    todos::set_dependencies(&todo_id, depends_on)?;
    Ok(todos::build(&ledger::load_entries()))
}

#[tauri::command]
pub fn retry_todo(todo_id: String) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let todo = todos::build(&ledger::load_entries())
        .into_iter()
        .find(|todo| todo.id == todo_id)
        .ok_or("待办不存在")?;
    if todo.status != "failed" {
        return Err("只有失败的待办可以重试".into());
    }
    if !todo.blocked_by.is_empty() {
        return Err(format!(
            "依赖尚未完成：{}；请先完成或调整依赖",
            todo.blocked_by.join(", ")
        ));
    }
    todos::retry(&todo_id)?;
    Ok(format!("已重置为待执行（第 {} 次重试）", todo.attempts + 1))
}

/// Reopen failed todos that still have retry budget. Returns how many were
/// reset; the caller decides whether to launch them again.
#[tauri::command]
pub fn retry_failed_todos(max_attempts: Option<u32>) -> Result<usize, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let budget = max_attempts.unwrap_or(3).clamp(1, 10);
    let failed: Vec<TodoView> = todos::build(&ledger::load_entries())
        .into_iter()
        .filter(|todo| todo.status == "failed" && todo.attempts < budget)
        .collect();
    let mut reset = 0;
    for todo in failed {
        if todo.blocked_by.is_empty() && todos::retry(&todo.id).is_ok() {
            reset += 1;
        }
    }
    Ok(reset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycle_detection_walks_transitive_dependencies() {
        let mut graph: HashMap<String, Vec<String>> = HashMap::new();
        graph.insert("a".into(), vec![]);
        graph.insert("b".into(), vec!["a".into()]);
        graph.insert("c".into(), vec!["b".into()]);
        // Adding a -> c would close the loop c -> b -> a.
        assert!(reaches(&graph, "c", "a", &mut HashSet::new()));
        assert!(reaches(&graph, "b", "a", &mut HashSet::new()));
        assert!(!reaches(&graph, "a", "c", &mut HashSet::new()));
    }
}
