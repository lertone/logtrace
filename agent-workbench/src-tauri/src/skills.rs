use crate::models::{SkillFile, SkillView};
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

fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let item = entry.path();
        if item.is_dir() {
            total = total.saturating_add(dir_size(&item));
        } else if let Ok(meta) = fs::metadata(&item) {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

/// 技能目录里除 SKILL.md 以外的文件/文件夹都算附件：模板、示例、脚本、资料目录。
fn list_files(dir: &Path) -> Vec<SkillFile> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_dir = path.is_dir();
        if !path.is_file() && !is_dir {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if !is_dir && name.eq_ignore_ascii_case("SKILL.md") {
            continue;
        }
        let size = if is_dir {
            dir_size(&path)
        } else {
            fs::metadata(&path).map(|m| m.len()).unwrap_or(0)
        };
        out.push(SkillFile {
            name,
            size,
            path: path.to_string_lossy().into_owned(),
            is_dir,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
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
    let dir = paths::skills_dir().join(id);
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
        files: list_files(&dir),
    })
}

/// 技能目录签名：技能名、SKILL.md 大小/时间与一级附件列表。附件目录（如 popost
/// 的 1400+ 个文件）的递归体积只在签名变化时才重新统计，避免每次上下文刷新都
/// 全盘遍历技能目录。
fn skills_signature() -> u64 {
    use std::hash::{Hash, Hasher};
    use std::time::UNIX_EPOCH;
    fn mtime(path: &Path) -> u64 {
        fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0)
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let mut dirs: Vec<(String, u64, u64, Vec<(String, bool, u64, u64)>)> = Vec::new();
    if let Ok(entries) = fs::read_dir(paths::skills_dir()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
                continue;
            };
            let skill_md = path.join("SKILL.md");
            let (len, modified) = fs::metadata(&skill_md)
                .map(|m| (m.len(), mtime(&skill_md)))
                .unwrap_or((0, 0));
            let mut children = Vec::new();
            if let Ok(items) = fs::read_dir(&path) {
                for item in items.flatten() {
                    let item_path = item.path();
                    let child_name = item_path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    let is_dir = item_path.is_dir();
                    let (child_len, child_mtime) = if is_dir {
                        (0, mtime(&item_path))
                    } else {
                        (
                            fs::metadata(&item_path).map(|m| m.len()).unwrap_or(0),
                            mtime(&item_path),
                        )
                    };
                    children.push((child_name, is_dir, child_len, child_mtime));
                }
            }
            children.sort();
            dirs.push((name, len, modified, children));
        }
    }
    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    dirs.hash(&mut hasher);
    hasher.finish()
}

pub fn list() -> Vec<SkillView> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(u64, Vec<SkillView>)>>> =
        std::sync::OnceLock::new();
    let sig = skills_signature();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_sig, list)) = guard.as_ref() {
            if *cached_sig == sig {
                return list.clone();
            }
        }
    }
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
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((sig, out.clone()));
    }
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

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建附件文件夹失败：{e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取文件夹失败：{e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取文件夹失败：{e}"))?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|e| format!("读取附件类型失败：{e}"))?;
        if kind.is_dir() {
            copy_dir_all(&path, &target)?;
        } else if kind.is_file() {
            fs::copy(&path, &target).map_err(|e| {
                format!("复制附件 {} 失败：{e}", path.display())
            })?;
        }
    }
    Ok(())
}

/// 把外部文件或整个文件夹复制到技能目录，作为技能附件。同名直接覆盖（视为更新）。
pub fn attach_file(id: &str, source: &str) -> Result<SkillView, String> {
    let id = safe_id(id)?;
    let src = PathBuf::from(source);
    let is_dir = src.is_dir();
    if !src.is_file() && !is_dir {
        return Err("只能添加文件或文件夹".into());
    }
    let Some(name) = src.file_name().map(|n| n.to_string_lossy().into_owned()) else {
        return Err("无法读取文件或文件夹名".into());
    };
    if !is_dir && name.eq_ignore_ascii_case("SKILL.md") {
        return Err("SKILL.md 是技能正文，请直接在编辑器里修改".into());
    }
    let dir = paths::skills_dir().join(&id);
    if !skill_file(&id).is_file() {
        return Err("技能不存在，请先保存技能".into());
    }
    let target = dir.join(&name);
    if fs::canonicalize(&src).ok() == fs::canonicalize(&dir).ok() {
        return Err("不能把技能目录自身作为附件".into());
    }
    fs::create_dir_all(&dir).map_err(|e| format!("创建技能目录失败：{e}"))?;
    if is_dir {
        copy_dir_all(&src, &target)?;
    } else {
        fs::copy(&src, &target).map_err(|e| format!("复制附件失败：{e}"))?;
    }
    get(&id).ok_or("附件已复制但读取技能失败".into())
}

/// 删除技能附件：移动到 backups，和技能本体的删除策略一致。
pub fn remove_file(id: &str, name: &str) -> Result<SkillView, String> {
    let id = safe_id(id)?;
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("附件名无效".into());
    }
    let path = paths::skills_dir().join(&id).join(name);
    if !path.exists() {
        return Err("附件不存在".into());
    }
    let backup = paths::backups_dir().join(format!(
        "skill-{}-{}-{}",
        id,
        name,
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    if let Some(parent) = backup.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::rename(&path, &backup).map_err(|e| format!("删除附件失败：{e}"))?;
    get(&id).ok_or("附件已删除但读取技能失败".into())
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
