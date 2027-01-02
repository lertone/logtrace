use super::*;

#[tauri::command]
pub fn append_note(
    project_id: String,
    kind: String,
    content: String,
    attachments: Option<Vec<Attachment>>,
) -> Result<LedgerEntry, String> {
    if content.trim().is_empty() {
        return Err("内容不能为空".into());
    }
    let kind = if kind == "todo" { "todo" } else { "quick_note" };
    // Notes are a global notebook and no longer belong to a project. Todos
    // still need one because they are executed inside a repository.
    let project_name = if project_id.trim().is_empty() {
        if kind == "todo" {
            return Err("待办需要选择项目".into());
        }
        String::new()
    } else {
        projects::get_project(&project_id)
            .ok_or("项目不存在")?
            .name
    };
    let entry = ledger::append_quick_note_with(
        &project_name,
        kind,
        content.trim(),
        attachments.unwrap_or_default(),
    )?;
    if !project_name.is_empty() {
        let all = ledger::load_entries();
        let view = todos::build(&all);
        let _ = todos::sync_project_file(&project_name, &view);
    }
    Ok(entry)
}

/// Global notebook check-off. Stored as a `note_update` ledger line so the
/// note itself stays immutable and every surface can derive the latest state.
#[tauri::command]
pub fn set_note_status(id: String, done: bool) -> Result<(), String> {
    let entry = crate::models::LedgerEntry {
        kind: "note_update".into(),
        timestamp: paths::now_iso(),
        project: String::new(),
        agent: "Log Trace".into(),
        summary: String::new(),
        todo_id: id,
        status: if done { "done".into() } else { "open".into() },
        source: "workbench".into(),
        ..Default::default()
    };
    ledger::append_entry(&entry).map(|_| ())
}

#[tauri::command]
pub fn update_todo(id: String, status: String, content: Option<String>) -> Result<(), String> {
    todos::update(&id, &status, content)?;
    let all = ledger::load_entries();
    let view = todos::build(&all);
    let projects_list = projects::load_projects();
    todos::sync_all(&projects_list, &view);
    Ok(())
}

#[tauri::command]
pub fn set_project_executor(project_id: String, agent_id: Option<String>) -> Result<(), String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    projects::set_executor(&project_id, agent_id.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn update_project_label(
    project_id: String,
    alias: String,
    note: String,
) -> Result<(), String> {
    projects::set_label(&project_id, &alias, &note)
}

/// 速记被删除后，指向它的 `note_update` 勾选状态就失去了意义。启动时清一遍，
/// 否则这些状态行会一直留在账本里只增不减。
pub fn prune_orphan_note_updates() -> usize {
    let entries = ledger::load_entries();
    let note_ids: HashSet<&str> = entries
        .iter()
        .filter(|entry| entry.kind == "quick_note")
        .map(|entry| entry.id.as_str())
        .collect();
    let orphan_ids: HashSet<String> = entries
        .iter()
        .filter(|entry| entry.kind == "note_update" && !note_ids.contains(entry.todo_id.as_str()))
        .map(|entry| entry.id.clone())
        .collect();
    if orphan_ids.is_empty() {
        return 0;
    }
    ledger::delete_entries(&orphan_ids).unwrap_or(0)
}

#[tauri::command]
pub fn delete_entry(entry_id: String) -> Result<Option<LedgerEntry>, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    // Return the removed entry so the UI can offer a 4-second undo without
    // keeping a second copy of the ledger around.
    let all = ledger::load_entries();
    let removed = all.iter().find(|entry| entry.id == entry_id).cloned();
    if removed.is_none() {
        return Err("记录不存在".into());
    }
    // 连同指向这条速记/待办的勾选状态一起删掉，避免留下孤儿 note_update。
    let mut ids: HashSet<String> = HashSet::new();
    ids.insert(entry_id.clone());
    for entry in &all {
        if entry.kind == "note_update" && entry.todo_id == entry_id {
            ids.insert(entry.id.clone());
        }
    }
    ledger::delete_entries(&ids)?;
    todos::delete_state(&entry_id);
    let all = ledger::load_entries();
    let view = todos::build(&all);
    let projects_list = projects::load_projects();
    todos::sync_all(&projects_list, &view);
    Ok(removed)
}

/// Undo a quick-note/todo deletion: append the exact entry again, preserving
/// its id and timestamp so every view treats it as the same record.
#[tauri::command]
pub fn restore_entry(entry: LedgerEntry) -> Result<(), String> {
    ledger::append_entry(&entry)?;
    let view = todos::build(&ledger::load_entries());
    todos::sync_all(&projects::load_projects(), &view);
    Ok(())
}

#[tauri::command]
pub fn update_note(entry_id: String, content: String) -> Result<(), String> {
    ledger::update_entry_summary(&entry_id, &content)
}

/// 编辑速记/待办时追加附件：先把文件导入附件库，再挂到账本记录上。
#[tauri::command]
pub fn add_entry_attachments(
    entry_id: String,
    paths: Vec<String>,
) -> Result<Vec<Attachment>, String> {
    let items = crate::attachments::import_many(&paths)?;
    ledger::append_attachments(&entry_id, items.clone())?;
    Ok(items)
}

/// 编辑附件时保存完整结果：保留 keep 里的已有附件，导入并追加 add。
#[tauri::command]
pub fn update_entry_attachments(
    entry_id: String,
    keep: Vec<String>,
    add: Vec<String>,
) -> Result<Vec<Attachment>, String> {
    let imported = if add.is_empty() {
        Vec::new()
    } else {
        crate::attachments::import_many(&add)?
    };
    ledger::update_attachments(&entry_id, &keep, imported)
}

#[tauri::command]
pub fn entry_attachments(entry_id: String) -> Vec<Attachment> {
    ledger::load_entries()
        .into_iter()
        .find(|entry| entry.id == entry_id)
        .map(|entry| entry.attachments)
        .unwrap_or_default()
}

/// 只改内容，不改状态；桌面详情弹窗和手机详情页共用。
#[tauri::command]
pub fn edit_todo_content(id: String, content: String) -> Result<(), String> {
    if content.trim().is_empty() {
        return Err("待办内容不能为空".into());
    }
    let status = todos::build(&ledger::load_entries())
        .into_iter()
        .find(|todo| todo.id == id)
        .map(|todo| todo.status)
        .unwrap_or_else(|| "open".into());
    update_todo(id, status, Some(content))
}

#[tauri::command]
pub fn delete_todo(id: String) -> Result<Option<LedgerEntry>, String> {
    let removed = ledger::load_entries()
        .into_iter()
        .find(|entry| entry.id == id);
    ledger::delete_entry(&id)?;
    todos::delete_state(&id);
    let all = ledger::load_entries();
    let view = todos::build(&all);
    let projects_list = projects::load_projects();
    todos::sync_all(&projects_list, &view);
    Ok(removed)
}

#[tauri::command]
pub fn cleanup_todos(status: String) -> Result<usize, String> {
    if status != "done" && status != "failed" {
        return Err("只支持清理 done 或 failed 待办".into());
    }
    let todo_list = todos::build(&ledger::load_entries());
    let ids: HashSet<String> = todo_list
        .iter()
        .filter(|t| t.status == status)
        .map(|t| t.id.clone())
        .collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let removed = ledger::delete_entries(&ids)?;
    for id in &ids {
        todos::delete_state(id);
        crate::task_personas::remove(id);
    }
    let view = todos::build(&ledger::load_entries());
    todos::sync_all(&projects::load_projects(), &view);
    Ok(removed)
}
