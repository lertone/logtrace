use crate::models::SkillView;
use crate::paths;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

fn iso_modified(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Local> = t.into();
            dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if ch == '-' || ch == '_' {
            out.push(ch);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        format!("skill-{}", chrono::Local::now().format("%Y%m%d%H%M%S"))
    } else {
        out.chars().take(48).collect()
    }
}

fn safe_id(id: &str) -> Result<String, String> {
    let id = id.trim();
    if id.is_empty()
        || id.contains("..")
        || id.contains('/')
        || id.contains('\\')
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("技能 ID 无效".into());
    }
    Ok(id.to_string())
}

fn skill_file(id: &str) -> PathBuf {
    paths::skills_dir().join(id).join("SKILL.md")
}

/// Parse the tiny frontmatter block used by skill files:
/// `---\nname: ...\nagents: a,b\n---\nbody`
fn parse(text: &str) -> (HashMap<String, String>, String) {
    let mut meta = HashMap::new();
    let mut body = text.to_string();
    if let Some(stripped) = text.strip_prefix("---") {
        let stripped = stripped.trim_start_matches(['\r', '\n']);
        if let Some(end) = stripped.find("\n---") {
            let head = &stripped[..end];
            body = stripped[end + 4..].trim_start_matches(['\r', '\n']).to_string();
            for line in head.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    meta.insert(k.trim().to_lowercase(), v.trim().to_string());
                }
            }
        }
    }
    (meta, body)
}

fn read_one(id: &str) -> Option<SkillView> {
    let path = skill_file(id);
    let text = fs::read_to_string(&path).ok()?;
    let (meta, body) = parse(&text);
    let agents = meta
        .get("agents")
        .map(|v| {
            v.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Some(SkillView {
        id: id.to_string(),
        name: meta
            .get("name")
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.to_string()),
        description: meta.get("description").cloned().unwrap_or_default(),
        triggers: meta.get("triggers").cloned().unwrap_or_default(),
        agents,
        content: body,
        path: path.to_string_lossy().into_owned(),
        updated_at: iso_modified(&path),
    })
}

pub fn list() -> Vec<SkillView> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(paths::skills_dir()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
                continue;
            };
            if let Some(skill) = read_one(&id) {
                out.push(skill);
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn get(id: &str) -> Option<SkillView> {
    read_one(id)
}

pub fn save(skill: SkillView) -> Result<SkillView, String> {
    let id = if skill.id.trim().is_empty() {
        slug(&skill.name)
    } else {
        safe_id(&skill.id)?
    };
    let dir = paths::skills_dir().join(&id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建技能目录失败：{e}"))?;
    let mut text = String::from("---\n");
    text.push_str(&format!("name: {}\n", skill.name.trim()));
    text.push_str(&format!(
        "description: {}\n",
        skill.description.replace('\n', " ")
    ));
    text.push_str(&format!(
        "triggers: {}\n",
        skill.triggers.replace('\n', " ")
    ));
    text.push_str(&format!("agents: {}\n", skill.agents.join(",")));
    text.push_str("---\n");
    text.push_str(skill.content.trim_start());
    let path = dir.join("SKILL.md");
    fs::write(&path, text).map_err(|e| format!("保存技能失败：{e}"))?;
    read_one(&id).ok_or("技能保存后读取失败".into())
}

pub fn delete(id: &str) -> Result<(), String> {
    let id = safe_id(id)?;
    let dir = paths::skills_dir().join(&id);
    if !dir.exists() {
        return Ok(());
    }
    let backup = paths::backups_dir().join(format!(
        "skill-{}-{}",
        id,
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    fs::rename(&dir, &backup).map_err(|e| format!("删除技能失败：{e}"))
}

pub fn assign(id: &str, agent_id: &str, attached: bool) -> Result<SkillView, String> {
    let mut skill = get(id).ok_or("技能不存在")?;
    skill.agents.retain(|a| a != agent_id);
    if attached {
        skill.agents.push(agent_id.to_string());
    }
    save(skill)
}

pub fn for_agent(agent_id: &str) -> Vec<SkillView> {
    list()
        .into_iter()
        .filter(|s| s.agents.iter().any(|a| a == agent_id))
        .collect()
}

pub fn by_ids(ids: &[String]) -> Vec<SkillView> {
    let mut out = Vec::new();
    for id in ids {
        if let Some(skill) = get(id) {
            out.push(skill);
        }
    }
    out
}

pub fn excerpt(text: &str, limit: usize) -> String {
    let cleaned = text.trim();
    if cleaned.chars().count() <= limit {
        cleaned.to_string()
    } else {
        let mut out: String = cleaned.chars().take(limit).collect();
        out.push_str("\n…（技能内容过长已截断，完整内容见文件）");
        out
    }
}
