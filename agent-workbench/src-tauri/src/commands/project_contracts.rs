use super::*;

#[tauri::command]
pub fn remove_contract(project_id: String, agent_id: String) -> Result<InjectionRecord, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    let (record, _instruction) = injector::remove_contract(&project, &agent_id)?;
    let mut all = projects::load_projects();
    if let Some(p) = all.iter_mut().find(|p| p.id == project_id) {
        p.agents.retain(|id| id != &agent_id);
    }
    projects::save_projects(&all)?;
    // 契约移除了，Log Trace 之前写进项目根目录的人设规则文件也要一并删掉。
    injector::purge_persona_rules_for_agent(&project, &agent_id);
    Ok(record)
}

/// Remove every injected contract from a project (used when a container
/// directory is blocked, so existing agents stop receiving the contract).
#[tauri::command]
pub fn remove_all_contracts(project_id: String) -> Result<usize, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    let mut removed = 0usize;
    for agent in project.agents.clone() {
        if injector::remove_contract(&project, &agent).is_ok() {
            removed += 1;
        }
    }
    let mut all = projects::load_projects();
    if let Some(p) = all.iter_mut().find(|p| p.id == project_id) {
        p.agents.clear();
    }
    projects::save_projects(&all)?;
    // 清掉所有曾为该 Agent 生成的人设规则文件，避免项目根目录残留 logtrace-persona-*.md。
    injector::purge_persona_rules(&project);
    Ok(removed)
}

#[tauri::command]
pub fn get_contract_template(project_name: Option<String>) -> String {
    injector::contract_preview(project_name.as_deref().unwrap_or("你的项目"))
}

#[tauri::command]
pub fn get_project_brief(project_id: String) -> Result<String, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    Ok(fs::read_to_string(paths::project_brief_file(&project.name)).unwrap_or_default())
}

#[tauri::command]
pub fn save_project_brief(project_id: String, content: String) -> Result<String, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    let file = paths::project_brief_file(&project.name);
    fs::write(&file, content).map_err(|e| format!("保存失败：{e}"))?;
    Ok(file.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn append_project_brief(project_id: String, content: String) -> Result<String, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    if content.trim().is_empty() {
        return Err("内容不能为空".into());
    }
    let file = paths::project_brief_file(&project.name);
    let existing = fs::read_to_string(&file).unwrap_or_default();
    let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M");
    let mut next = existing;
    if next.trim().is_empty() {
        next = format!("# {} · 给 Agent 的指令\n\n", project.name);
    }
    next.push_str(&format!("- [ ] {}  <!-- {} -->\n", content.trim(), stamp));
    fs::write(&file, next).map_err(|e| format!("写入 Inbox 失败：{e}"))?;
    Ok(file.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn inject_contract(
    project_id: String,
    agent_ids: Vec<String>,
    force: bool,
) -> Result<Vec<InjectionRecord>, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    ensure_project_allowed(&project)?;
    let records = injector::inject(&project, &agent_ids, force)?;
    let mut all = projects::load_projects();
    if let Some(p) = all.iter_mut().find(|p| p.id == project_id) {
        for id in &agent_ids {
            if !p.agents.contains(id) {
                p.agents.push(id.clone());
            }
        }
    }
    projects::save_projects(&all)?;
    Ok(records)
}

#[tauri::command]
pub fn import_attachments(paths: Vec<String>) -> Result<Vec<Attachment>, String> {
    crate::attachments::import_many(&paths)
}

/// Handle paths dropped on a non-input area of the window: directories are
/// registered as projects (and auto-injected when the folder has a known Agent
/// marker), files are copied into the attachment store.
#[tauri::command]
pub fn drop_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
    let mut notes: Vec<String> = Vec::new();
    for raw in paths {
        let path = Path::new(&raw);
        if path.is_dir() {
            let project = projects::add_project(&raw)?;
            let hints = detection::project_hints(&project.path);
            let mut injected = 0;
            if !hints.is_empty() {
                if let Ok(records) = crate::injector::inject(&project, &hints, false) {
                    injected = records
                        .iter()
                        .filter(|record| record.action != "skipped")
                        .count();
                }
                if hints.len() == 1 {
                    let _ = projects::set_executor(&project.id, &hints[0]);
                }
            }
            if injected > 0 {
                notes.push(format!(
                    "已登记项目「{}」，并注入 {injected} 个 Agent 契约",
                    project.name
                ));
            } else {
                notes.push(format!("已登记项目「{}」", project.name));
            }
        } else if path.is_file() {
            // Dropping a file onto the window means "work on this thing": if
            // its folder is not registered yet, register it as a project so a
            // todo can be attached to it. Only personal root folders (Desktop,
            // Downloads, Documents, home) are skipped as too broad.
            if let Some(parent) = path.parent() {
                let parent_str = parent.to_string_lossy().to_string();
                let skip = parent.parent().is_none()
                    || dirs::home_dir().as_deref() == Some(parent)
                    || dirs::desktop_dir().as_deref() == Some(parent)
                    || dirs::download_dir().as_deref() == Some(parent)
                    || dirs::document_dir().as_deref() == Some(parent);
                let registered = projects::load_projects()
                    .iter()
                    .any(|p| p.path.eq_ignore_ascii_case(&parent_str));
                if !skip && !registered {
                    if let Ok(project) = projects::add_project(&parent_str) {
                        let hints = detection::project_hints(&project.path);
                        if hints.len() == 1 {
                            let _ = projects::set_executor(&project.id, &hints[0]);
                        }
                        if !hints.is_empty() {
                            let _ = crate::injector::inject(&project, &hints, false);
                        }
                        notes.push(format!(
                            "已按文件所在目录登记项目「{}」",
                            project.name
                        ));
                    }
                }
            }
            match crate::attachments::import_many(&[raw.clone()]) {
                Ok(items) if !items.is_empty() => {
                    notes.push(format!("已导入附件「{}」", items[0].name));
                }
                Ok(_) => {}
                Err(e) => {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or(raw);
                    notes.push(format!("{name}：{e}"));
                }
            }
        } else {
            notes.push(format!("路径不存在：{raw}"));
        }
    }
    if notes.is_empty() {
        notes.push("没有可处理的路径".into());
    }
    Ok(notes)
}

#[tauri::command]
pub fn import_attachment_data(
    name: String,
    mime: Option<String>,
    data: String,
) -> Result<Attachment, String> {
    crate::attachments::import_bytes(&name, mime.as_deref().unwrap_or(""), &data)
}
