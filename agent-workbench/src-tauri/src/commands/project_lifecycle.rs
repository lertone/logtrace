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

/// Remove everything Log Trace wrote into a project before the project
/// disappears from the workbench: Git guards, injected contract sections and
/// resident persona rule files. A stale `.git/hooks` guard or an emptied
/// `.trae/rules/agent-ledger.md` would otherwise keep constraining Agents even
/// though the project is no longer monitored.
fn purge_project_contracts(project: &Project) {
    // Restore the user's original hook when a backup exists, otherwise delete
    // the guard Log Trace installed.
    let _ = security::uninstall_hooks(project);
    // Strip contract blocks from every known instruction file, including files
    // for Agents that are no longer listed in `project.agents`.
    let _ = injector::purge_all_contracts(project);
    // Delete persona rule files across every rule directory we might have used.
    let _ = injector::purge_persona_rules(project);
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
        crate::platform::move_to_trash(path)?;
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

