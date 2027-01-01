use super::*;

/// Quote one argument for `Start-Process -ArgumentList` on Windows.
///
/// PowerShell joins an argument array with spaces and does **not** quote
/// individual elements, so a prompt containing spaces was split into several
/// argv entries by the child CLI (OpenCode then printed its help and exited).
/// This follows the MSVC runtime quoting rules.
pub(crate) fn win_quote_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| c.is_whitespace() || c == '"') {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}


/// Launch each known CLI in its interactive TUI with a short pointer to the
/// task file. One-shot modes (`claude --print`, `codex exec`, `opencode run`)
/// exit after a single task, leaving the user no chance to continue the
/// conversation; the TUI stays open and the full task lives in the file.
///
/// The ledger home is granted explicitly:
/// - Claude Code: `--add-dir` lets the sandbox read inbox/personas and append
///   todo_update records.
/// - Codex: `--add-dir` makes the ledger writable alongside the workspace.
pub(crate) fn interactive_invocation(agent_id: &str, task_file: &str) -> Option<Vec<String>> {
    let ledger = paths::ledger_home().to_string_lossy().into_owned();
    let pointer = format!(
        "读取并执行任务文件：{task_file}。完成后按文件要求回写 todo_update done，然后留在会话里等我继续安排。"
    );
    match agent_id {
        "claude-code" => Some(vec![
            "--dangerously-skip-permissions".into(),
            // The prompt goes before `--add-dir` because that option is
            // variadic and would otherwise swallow the prompt as a directory.
            pointer,
            "--add-dir".into(),
            ledger,
        ]),
        "codex" => Some(vec![
            // 自动待办不能停在「Trust this folder?」或命令审批提示上。
            "--dangerously-bypass-approvals-and-sandbox".into(),
            "--add-dir".into(),
            ledger,
            pointer,
        ]),
        "opencode" => Some(vec!["--auto".into(), "--prompt".into(), pointer]),
        // Copilot CLI discovers personal skills in ~/.copilot/skills; the
        // ledger dir must be trusted so the task can read persona/skill files.
        // --allow-all 同时放开工具、路径与 URL 校验，避免非交互模式直接拒绝写文件。
        "copilot-cli" => Some(vec![
            "--allow-all".into(),
            "-i".into(),
            pointer,
            "--add-dir".into(),
            ledger,
        ]),
        _ => None,
    }
}

/// 启动前把项目目录写入各 CLI 的「已信任目录」配置，避免自动待办停在
/// 「Trust this folder?」这类首启选择上。只追加/合并一个布尔字段，不覆盖用户配置。
pub(crate) fn prepare_cli_project_trust(agent_id: &str, project_path: &str) {
    match agent_id {
        "claude-code" => ensure_claude_project_trusted(project_path),
        "codex" => ensure_codex_project_trusted(project_path),
        _ => {}
    }
}

fn ensure_claude_project_trusted(project_path: &str) {
    let path = paths::home().join(".claude.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let Some(root) = value.as_object_mut() else {
        return;
    };
    let mut changed = false;
    if root.get("hasCompletedOnboarding").and_then(|v| v.as_bool()) != Some(true) {
        root.insert("hasCompletedOnboarding".into(), serde_json::Value::Bool(true));
        changed = true;
    }
    let projects = root
        .entry("projects")
        .or_insert_with(|| serde_json::json!({}));
    let Some(projects) = projects.as_object_mut() else {
        return;
    };
    let normalized = project_path.replace('\\', "/");
    let mut keys = vec![normalized.clone()];
    let lower = normalized.to_lowercase();
    if lower != normalized {
        keys.push(lower);
    }
    for key in keys {
        let entry = projects
            .entry(key)
            .or_insert_with(|| serde_json::json!({}));
        if let Some(entry) = entry.as_object_mut() {
            if entry.get("hasTrustDialogAccepted").and_then(|v| v.as_bool()) != Some(true) {
                entry.insert("hasTrustDialogAccepted".into(), serde_json::Value::Bool(true));
                changed = true;
            }
        }
    }
    if changed {
        let _ = fs::write(
            &path,
            serde_json::to_string_pretty(&value).unwrap_or_else(|_| raw.clone()),
        );
    }
}

fn ensure_codex_project_trusted(project_path: &str) {
    let dir = paths::home().join(".codex");
    let path = dir.join("config.toml");
    let mut text = fs::read_to_string(&path).unwrap_or_default();
    let lower = project_path.replace('/', "\\").to_lowercase();
    let needle = format!("[projects.'{lower}']");
    let needle_quoted = format!("[projects.\"{lower}\"]");
    if text.to_lowercase().contains(&needle) || text.to_lowercase().contains(&needle_quoted) {
        return;
    }
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let key = if lower.contains('\'') {
        format!("\"{}\"", lower.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        format!("'{lower}'")
    };
    if !text.ends_with('\n') && !text.is_empty() {
        text.push('\n');
    }
    text.push_str(&format!("\n[projects.{key}]\ntrust_level = \"trusted\"\n"));
    let _ = fs::write(&path, text);
}

/// Launch the generated task script in a real terminal window.
pub(crate) fn spawn_system_terminal(script: &Path, title: &str, cwd: &str) -> Result<(), String> {
    crate::platform::spawn_terminal(script, title, cwd)
}

pub(crate) fn shell_unsafe(value: &str) -> bool {
    value
        .chars()
        .any(|c| matches!(c, '&' | '|' | '<' | '>' | '^' | '%' | '!' | '"' | '\n' | '\r'))
}

pub(crate) fn lock_dir() -> std::path::PathBuf {
    paths::ledger_home().join("locks")
}

pub(crate) fn project_lock_path(project_id: &str) -> std::path::PathBuf {
    lock_dir().join(format!("{project_id}.lock"))
}

/// One running todo per project. A crashed run leaves a stale lock; entries
/// older than 12 hours are treated as stale and replaced.
pub(crate) fn acquire_project_lock(project_id: &str, todo_id: &str) -> Result<(), String> {
    let dir = lock_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建锁目录失败：{e}"))?;
    let path = project_lock_path(project_id);
    if let Ok(content) = fs::read_to_string(&path) {
        let existing = content.trim();
        if !existing.is_empty() && existing != todo_id {
            let fresh = fs::metadata(&path)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.elapsed().ok())
                .map(|age| age.as_secs() < 12 * 3600)
                .unwrap_or(false);
            if fresh {
                return Err(format!(
                    "项目已有待办在运行（{existing}）；请先停止它，或等待完成后再启动"
                ));
            }
        }
    }
    fs::write(&path, todo_id).map_err(|e| format!("写入项目锁失败：{e}"))
}

pub(crate) fn release_project_lock(project_id: &str, todo_id: &str) {
    let path = project_lock_path(project_id);
    if let Ok(content) = fs::read_to_string(&path) {
        if content.trim() == todo_id {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) fn todo_script_stem(todo_id: &str) -> String {
    let safe: String = todo_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        "task".to_string()
    } else {
        safe
    }
}

/// Kill the process tree recorded by the launcher script and mark the todo
/// failed. The pid file is written by the PowerShell wrapper before the agent
/// starts, so a GUI "stop" no longer degrades to a status-only change.
pub fn stop_todo_process(todo_id: &str) -> Result<String, String> {
    let scripts = paths::ledger_home().join("scripts");
    let pid_path = scripts.join(format!("todo-{}.pid", todo_script_stem(todo_id)));
    let pid = fs::read_to_string(&pid_path)
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit()));
    let mut killed = false;
    if let Some(pid) = pid.as_deref() {
        killed = crate::platform::kill_process_tree(pid);
        let _ = fs::remove_file(&pid_path);
    }
    if let Ok(entries) = fs::read_dir(lock_dir()) {
        for entry in entries.flatten() {
            if let Ok(content) = fs::read_to_string(entry.path()) {
                if content.trim() == todo_id {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    let _ = todos::record_failure(todo_id, "进程被手动终止，未回写完成");
    Ok(if killed {
        "已终止进程树并标记待办失败".to_string()
    } else {
        "未找到运行中的进程；已标记待办失败".to_string()
    })
}

#[tauri::command]
pub fn stop_todo(todo_id: String) -> Result<String, String> {
    stop_todo_process(&todo_id)
}

#[cfg(test)]
mod tests {
    use super::win_quote_arg;

    #[test]
    fn windows_arguments_are_quoted_before_start_process() {
        assert_eq!(win_quote_arg("--auto"), "--auto");
        assert_eq!(win_quote_arg("a b"), "\"a b\"");
        assert_eq!(win_quote_arg("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(win_quote_arg(""), "\"\"");
    }
}
