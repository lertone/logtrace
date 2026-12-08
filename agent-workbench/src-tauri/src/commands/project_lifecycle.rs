use super::*;

/// Headless entry used by `Log Trace.exe --push-project <path>`. It calls the
/// same pre-push scan and guarded push as the workbench button, so the project
/// guard is never bypassed from a raw terminal.
pub fn push_project_cli(path: &str) -> Result<String, String> {
    let target = fs::canonicalize(path).map_err(|e| format!("路径不存在：{e}"))?;
    let project = projects::load_projects()
        .into_iter()
        .find(|p| fs::canonicalize(&p.path).map(|r| r == target).unwrap_or(false))
        .ok_or("该目录未登记为 Log Trace 项目")?;
    ensure_project_allowed(&project)?;
    let result = git_guard::push_project(&project)?;
    Ok(result.message)
}

/// Remove every Log Trace contract section from a project before the project
/// disappears from the workbench. Injection records are included so contracts
/// written for Agents that are no longer listed in `project.agents` are also
/// cleaned instead of lingering in AGENTS.md / CLAUDE.md.
fn purge_project_contracts(project: &Project) {
    let prefix = project.path.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let mut ids = project.agents.clone();
    for record in injector::load_records() {
        let file = record.file.replace('/', "\\").to_lowercase();
        if file.starts_with(&format!("{prefix}\\")) && !ids.contains(&record.agent_id) {
            ids.push(record.agent_id);
        }
    }
    for id in ids {
        let _ = injector::remove_contract(project, &id);
    }
    // Resident persona rule files are also Log Trace-owned. Remove both
    // plain-markdown and Cursor `.mdc` variants so an unregistered project
    // stops receiving persona text on the next Agent session.
    for id in project
        .agents
        .iter()
        .chain(
            injector::load_records()
                .iter()
                .filter(|record| {
                    record
                        .file
                        .replace('/', "\\")
                        .to_lowercase()
                        .starts_with(&format!("{prefix}\\"))
                })
                .map(|record| &record.agent_id),
        )
    {
        for rel in crate::agent_profiles::project_rule_dirs(id) {
            for ext in ["md", "mdc"] {
                let file = Path::new(&project.path)
                    .join(&rel)
                    .join(format!("logtrace-persona-{}.{ext}", paths::safe_name(id)));
                let _ = fs::remove_file(file);
            }
        }
    }
}

#[tauri::command]
pub fn remove_project(id: String) -> Result<(), String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    if let Some(project) = projects::get_project(&id) {
        purge_project_contracts(&project);
    }
    projects::remove_project(&id)
}

/// Move the project directory to the Windows Recycle Bin and drop its ledger
/// history (with a ledger backup first). The UI runs this only after its
/// 4-second undo window expires.
#[tauri::command]
pub fn trash_project(id: String, delete_files: bool) -> Result<String, String> {
    let project = projects::get_project(&id).ok_or("项目不存在")?;
    // Always remove our contract sections first. When delete_files is false the
    // repository stays on disk, so leaving AGENTS.md/CLAUDE.md behind would keep
    // instructing Agents to write into a project that is no longer monitored.
    purge_project_contracts(&project);
    let mut moved = false;
    if delete_files {
        let raw = project.path.trim();
        let path = Path::new(raw);
        let normalized = raw.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        let home = paths::home().to_string_lossy().replace('/', "\\").to_lowercase();
        let is_drive_root = normalized.len() <= 2 && normalized.ends_with(':');
        if !path.is_dir() {
            // The folder may already be gone. Removing the registration must
            // still work, otherwise the project card can never be cleared.
            let removed = ledger::purge_project(&project.name).unwrap_or(0);
            projects::remove_project(&id)?;
            return Ok(format!(
                "项目目录已不存在；已移除登记，并删除 {removed} 条账本记录（账本已备份）。"
            ));
        }
        if is_drive_root || normalized == home || normalized.is_empty() {
            return Err("拒绝删除磁盘根目录或用户主目录".into());
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let app_dir = dir.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
                if normalized == app_dir || app_dir.starts_with(&format!("{normalized}\\")) {
                    return Err("拒绝删除正在运行的 Log Trace 自身目录".into());
                }
            }
        }
        let escaped = raw.replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('{escaped}','OnlyErrorDialogs','SendToRecycleBin')"
        );
        let mut cmd = std::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().map_err(|e| format!("调用回收站失败：{e}"))?;
        if !out.status.success() {
            return Err(format!(
                "移入回收站失败：{}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        moved = true;
    }
    let removed = ledger::purge_project(&project.name).unwrap_or(0);
    projects::remove_project(&id)?;
    Ok(if moved {
        format!(
            "已把「{}」的目录移入 Windows 回收站；账本历史先备份、再删除 {removed} 条。文件可从回收站还原。",
            project.name
        )
    } else {
        format!(
            "已移除项目登记，并删除 {removed} 条账本记录（账本已备份）。磁盘文件未改动。"
        )
    })
}

#[tauri::command]
pub fn set_container_policy(project_id: String, allow: bool) -> Result<(), String> {
    projects::set_container_policy(&project_id, allow)
}

