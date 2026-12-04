use crate::models::TaskPersona;
use crate::paths;
use std::collections::HashMap;
use std::fs;

pub fn load() -> HashMap<String, TaskPersona> {
    fs::read_to_string(paths::task_personas_file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn get(todo_id: &str) -> TaskPersona {
    load().remove(todo_id).unwrap_or_default()
}

pub fn save(todo_id: &str, mut persona: TaskPersona) -> Result<TaskPersona, String> {
    persona.content = persona.content.trim().to_string();
    persona.skill_ids.retain(|id| !id.trim().is_empty());
    persona.skill_ids.sort();
    persona.skill_ids.dedup();
    let mut all = load();
    if persona.content.is_empty() && persona.skill_ids.is_empty() {
        all.remove(todo_id);
    } else {
        all.insert(todo_id.to_string(), persona.clone());
    }
    let json = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    fs::write(paths::task_personas_file(), json)
        .map_err(|e| format!("保存任务人设失败：{e}"))?;
    Ok(persona)
}

pub fn remove(todo_id: &str) {
    let mut all = load();
    if all.remove(todo_id).is_some() {
        if let Ok(json) = serde_json::to_string_pretty(&all) {
            let _ = fs::write(paths::task_personas_file(), json);
        }
    }
}
