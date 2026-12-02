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