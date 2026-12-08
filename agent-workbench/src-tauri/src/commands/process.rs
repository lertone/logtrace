use super::*;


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
        "codex" => Some(vec!["--add-dir".into(), ledger, pointer]),
        "opencode" => Some(vec!["--auto".into(), "--prompt".into(), pointer]),
        // Copilot CLI discovers personal skills in ~/.copilot/skills; the
        // ledger dir must be trusted so the task can read persona/skill files.
        "copilot-cli" => Some(vec![
            "-i".into(),
            pointer,
            "--add-dir".into(),
            ledger,
        ]),
        _ => None,
    }
}

/// Launch the generated task script in a real terminal window. Windows
/// Terminal is preferred; a plain PowerShell console is the fallback.
pub(crate) fn spawn_system_terminal(script: &Path, title: &str, cwd: &str) -> Result<(), String> {
    let script = script.to_string_lossy().into_owned();
    let mut wt = Command::new("wt.exe");
    wt.args([
        "-w",
        "0",
        "new-tab",
        "--title",
        title,
        "-d",
        cwd,
        "powershell.exe",
        "-NoProfile",
        "-NoExit",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &script,
    ]);
    #[cfg(windows)]
    wt.creation_flags(0x0800_0000);
    match wt.spawn() {
        Ok(_) => Ok(()),
        Err(wt_err) => {
            let mut cmd = Command::new("cmd");
            cmd.args([
                "/C",
                "start",
                "",
                "powershell.exe",
                "-NoProfile",
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                &script,
            ])
            .current_dir(cwd);
            #[cfg(windows)]
            cmd.creation_flags(0x0800_0000);
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("Windows Terminal 不可用（{wt_err}），回退 cmd 也失败：{e}"))
        }
    }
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
        #[cfg(windows)]
        {
            killed = std::process::Command::new("taskkill")
                .args(["/PID", pid, "/T", "/F"])
                .output()
                .map(|out| out.status.success())
                .unwrap_or(false);
        }
        #[cfg(not(windows))]
        {
            killed = std::process::Command::new("kill")
                .args(["-TERM", pid])
                .status()
                .map(|status| status.success())
                .unwrap_or(false);
        }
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
