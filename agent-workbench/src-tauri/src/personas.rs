use crate::models::{PersonaFile, PersonaPool, PersonaPoolView, PersonaPoolsConfig};
use crate::paths;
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

fn file_info(path: &Path, kind: &str) -> PersonaFile {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    PersonaFile {
        name,
        path: path.to_string_lossy().into_owned(),
        size: fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        modified: iso_modified(path),
        kind: kind.to_string(),
    }
}

fn safe_name(name: &str) -> Result<String, String> {
    let base = Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or("文件名无效")?;
    if base.contains("..") || base.is_empty() {
        return Err("文件名无效".into());
    }
    Ok(base)
}

pub fn list() -> Vec<PersonaFile> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(paths::personas_dir()) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                let ext = p
                    .extension()
                    .map(|x| x.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if ext == "md" || ext == "txt" {
                    out.push(file_info(&p, "persona"));
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(paths::personas_assets_dir()) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                out.push(file_info(&p, "attachment"));
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

pub fn read(name: &str) -> Result<String, String> {
    let base = safe_name(name)?;
    let path = paths::personas_dir().join(base);
    fs::read_to_string(&path).map_err(|e| format!("读取失败：{e}"))
}

pub fn save(name: &str, content: &str) -> Result<PersonaFile, String> {
    let mut base = safe_name(name)?;
    if !base.to_lowercase().ends_with(".md") && !base.to_lowercase().ends_with(".txt") {
        base = format!("{base}.md");
    }
    let path: PathBuf = paths::personas_dir().join(&base);
    fs::write(&path, content).map_err(|e| format!("保存失败：{e}"))?;
    Ok(file_info(&path, "persona"))
}

pub fn delete(name: &str) -> Result<(), String> {
    let base = safe_name(name)?;
    let mut path = paths::personas_dir().join(&base);
    if !path.exists() {
        path = paths::personas_assets_dir().join(&base);
    }
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("删除失败：{e}"))?;
    }
    Ok(())
}

pub fn attach(source: &str) -> Result<PersonaFile, String> {
    let src = Path::new(source);
    if !src.is_file() {
        return Err("附件不存在".into());
    }
    let meta = fs::metadata(src).map_err(|e| e.to_string())?;
    if meta.len() > 20 * 1024 * 1024 {
        return Err("附件超过 20MB 限制".into());
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or("附件文件名无效")?;
    let mut dest = paths::personas_assets_dir().join(&name);
    if dest.exists() {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let stem = src
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "file".into());
        let ext = src
            .extension()
            .map(|x| format!(".{}", x.to_string_lossy()))
            .unwrap_or_default();
        dest = paths::personas_assets_dir().join(format!("{stem}-{stamp}{ext}"));
    }
    fs::copy(src, &dest).map_err(|e| format!("复制附件失败：{e}"))?;
    Ok(file_info(&dest, "attachment"))
}

// ---------- persona pools ----------

fn pools_root() -> PathBuf {
    paths::personas_dir().join("pools")
}

fn pools_meta_file() -> PathBuf {
    paths::personas_dir().join("pools.json")
}

fn pool_dir(id: &str) -> PathBuf {
    // Pool ids are generated as `pool-<timestamp>`; map anything else to a safe
    // folder name so a hand-edited pools.json cannot escape `pools/`.
    let safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    pools_root().join(safe)
}

fn load_pools_config() -> PersonaPoolsConfig {
    fs::read_to_string(pools_meta_file())
        .ok()
        .and_then(|s| serde_json::from_str::<PersonaPoolsConfig>(&s).ok())
        .unwrap_or_default()
}

fn save_pools_config(config: &PersonaPoolsConfig) -> Result<(), String> {
    fs::create_dir_all(paths::personas_dir()).map_err(|e| format!("创建人设目录失败：{e}"))?;
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(pools_meta_file(), json).map_err(|e| format!("保存人设池失败：{e}"))
}

fn pool_files(dir: &Path) -> Vec<PersonaFile> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                let ext = p
                    .extension()
                    .map(|x| x.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if ext == "md" || ext == "txt" {
                    out.push(file_info(&p, "persona"));
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(dir.join("assets")) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                out.push(file_info(&p, "attachment"));
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    out
}

fn pool_view(pool: &PersonaPool) -> PersonaPoolView {
    let dir = pool_dir(&pool.id);
    PersonaPoolView {
        id: pool.id.clone(),
        name: pool.name.clone(),
        agents: pool.agents.clone(),
        dir: dir.to_string_lossy().into_owned(),
        files: pool_files(&dir),
    }
}

pub fn list_pools() -> Vec<PersonaPoolView> {
    let _ = fs::create_dir_all(pools_root());
    load_pools_config().pools.iter().map(pool_view).collect()
}

pub struct PersonaLink {
    pub pool_name: String,
    /// 所有人都要读的共享人设：身份、语气、边界。常驻注入。
    pub shared_files: Vec<String>,
    /// 只属于当前 Agent 的专属记忆，其他 Agent 不读取。按需读取。
    pub own_files: Vec<String>,
    /// 池内共享记忆（MEMORY.md）。按需读取，不整段常驻。
    pub memory_files: Vec<String>,
    /// 人设池附带的附件（图片、文档等）。只允许按路径读取，禁止全盘搜索。
    pub attachment_files: Vec<String>,
}

fn is_memory_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "memory.md" || lower == "memory.txt"
}

fn split_persona_files(
    files: Vec<PersonaFile>,
    agent_id: Option<&str>,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let own_prefix = agent_id.map(|id| format!("agent-{}", file_safe_id(id)));
    let mut shared = Vec::new();
    let mut own = Vec::new();
    let mut memory = Vec::new();
    for file in files {
        if file.kind != "persona" {
            continue;
        }
        if file.name.starts_with("agent-") {
            if let Some(prefix) = &own_prefix {
                if file.name == format!("{prefix}.md") {
                    own.push(file.path);
                }
            }
        } else if is_memory_name(&file.name) {
            memory.push(file.path);
        } else {
            shared.push(file.path);
        }
    }
    (shared, own, memory)
}

/// All agent ids that are currently assigned to any persona pool.
pub fn assigned_agents() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for pool in load_pools_config().pools {
        for agent in pool.agents {
            if !out.contains(&agent) {
                out.push(agent);
            }
        }
    }
    out
}

/// Per-agent contract: shared files + only this agent's own memory file.
/// Other agents' `agent-*.md` files are deliberately excluded so multiple
/// agents in one pool never read each other's memories.
pub fn links_for(agent_id: &str) -> Vec<PersonaLink> {
    let config = load_pools_config();
    config
        .pools
        .iter()
        .filter(|pool| pool.agents.iter().any(|id| id == agent_id))
        .map(|pool| {
            let files = pool_files(&pool_dir(&pool.id));
            let attachment_files = files
                .iter()
                .filter(|f| f.kind == "attachment")
                .map(|f| f.path.clone())
                .collect();
            let (shared_files, own_files, memory_files) =
                split_persona_files(files, Some(agent_id));
            PersonaLink {
                pool_name: pool.name.clone(),
                shared_files,
                own_files,
                memory_files,
                attachment_files,
            }
        })
        .collect()
}

fn sanitize_pool_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("人设池名称不能为空".into());
    }
    if trimmed.chars().count() > 40 {
        return Err("人设池名称请控制在 40 字以内".into());
    }
    Ok(trimmed.to_string())
}

pub fn create_pool(name: &str) -> Result<PersonaPoolView, String> {
    let name = sanitize_pool_name(name)?;
    let mut config = load_pools_config();
    let stamp = chrono::Local::now().format("%Y%m%d%H%M%S%3f");
    let mut id = format!("pool-{stamp}");
    let mut n = 1;
    while config.pools.iter().any(|p| p.id == id) {
        id = format!("pool-{stamp}-{n}");
        n += 1;
    }
    let pool = PersonaPool {
        id: id.clone(),
        name,
        agents: Vec::new(),
    };
    config.pools.push(pool.clone());
    save_pools_config(&config)?;
    fs::create_dir_all(pool_dir(&id).join("assets")).map_err(|e| format!("创建池目录失败：{e}"))?;
    Ok(pool_view(&pool))
}

pub fn rename_pool(id: &str, name: &str) -> Result<PersonaPoolView, String> {
    let name = sanitize_pool_name(name)?;
    let mut config = load_pools_config();
    let pool = config
        .pools
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or("人设池不存在")?;
    pool.name = name;
    let view = pool_view(pool);
    save_pools_config(&config)?;
    Ok(view)
}

fn move_to_backups(path: &Path, label: &str) -> Result<(), String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let dest = paths::backups_dir().join(format!("{label}-{stamp}"));
    let _ = fs::create_dir_all(paths::backups_dir());
    fs::rename(path, dest).map_err(|e| format!("移动到备份失败：{e}"))
}

pub fn delete_pool(id: &str) -> Result<(), String> {
    let mut config = load_pools_config();
    let before = config.pools.len();
    config.pools.retain(|p| p.id != id);
    if config.pools.len() == before {
        return Err("人设池不存在".into());
    }
    save_pools_config(&config)?;
    let dir = pool_dir(id);
    if dir.exists() {
        move_to_backups(&dir, &format!("persona-pool-{id}"))?;
    }
    Ok(())
}

fn file_safe_id(agent_id: &str) -> String {
    agent_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect()
}

fn agent_file_name(agent_id: &str) -> String {
    format!("agent-{}.md", file_safe_id(agent_id))
}

fn agent_persona_template(agent_name: &str) -> String {
    format!(
        "# {agent_name} · 专属记忆（可选）\n\n> 本文件只记录 {agent_name} 自己的长期偏好，不定义共享人设，也不会覆盖池子里的共享人设。\n> 共享人设优先级更高；不要在这里重复或改写共享身份。\n\n## 我自己的偏好\n- \n\n## 我容易犯的错\n- \n\n## 这个 Agent 的习惯\n- \n"
    )
}

/// Assign an agent to a pool. Dragging an agent also creates, moves or removes
/// its per-agent persona file:
/// - new pool without a file -> create `agent-<id>.md`
/// - move between pools -> move the file to the new pool
/// - drop back to unassigned -> move the file to backups
pub fn assign_agent(agent_id: &str, pool_id: Option<&str>) -> Vec<PersonaPoolView> {
    let mut config = load_pools_config();
    // Only accept an existing pool id. The frontend may send a stale id after a
    // pool was deleted; creating its folder anyway would leave orphan dirs and
    // an assignment that never appears in the UI.
    let pool_id = pool_id.filter(|id| config.pools.iter().any(|p| p.id == *id));
    let file_name = agent_file_name(agent_id);
    let old_pool = config
        .pools
        .iter()
        .find(|p| p.agents.iter().any(|a| a == agent_id))
        .map(|p| p.id.clone());

    match pool_id {
        Some(target_id) => {
            let name = crate::detection::agent_name(agent_id);
            let target_dir = pool_dir(target_id);
            let _ = fs::create_dir_all(&target_dir);
            let target_file = target_dir.join(&file_name);
            if let Some(old_id) = old_pool.as_deref() {
                if old_id != target_id {
                    let old_file = pool_dir(old_id).join(&file_name);
                    if old_file.exists() {
                        if target_file.exists() {
                            // Both sides have content: keep both instead of losing one.
                            let current = fs::read_to_string(&target_file).unwrap_or_default();
                            let incoming = fs::read_to_string(&old_file).unwrap_or_default();
                            let merged = format!(
                                "{}\n\n---\n\n<!-- logtrace:merge 人设池转移合并 -->\n\n{}\n",
                                current.trim_end(),
                                incoming.trim_end()
                            );
                            let _ = fs::write(&target_file, merged);
                            let _ = fs::remove_file(&old_file);
                        } else {
                            let _ = fs::rename(&old_file, &target_file);
                        }
                    }
                }
            }
            if !target_file.exists() {
                let _ = fs::write(&target_file, agent_persona_template(&name));
            }
        }
        None => {
            if let Some(old_id) = old_pool.as_deref() {
                let old_file = pool_dir(old_id).join(&file_name);
                if old_file.exists() {
                    let _ = move_to_backups(&old_file, &format!("persona-unassigned-{agent_id}"));
                }
            }
        }
    }

    for pool in config.pools.iter_mut() {
        pool.agents.retain(|a| a != agent_id);
    }
    if let Some(pool_id) = pool_id {
        if let Some(pool) = config.pools.iter_mut().find(|p| p.id == pool_id) {
            pool.agents.push(agent_id.to_string());
        }
    }
    let _ = save_pools_config(&config);
    config.pools.iter().map(pool_view).collect()
}

fn find_pool<'a>(config: &'a PersonaPoolsConfig, id: &str) -> Result<&'a PersonaPool, String> {
    config.pools.iter().find(|p| p.id == id).ok_or("人设池不存在".into())
}

pub fn read_pool_file(pool_id: &str, name: &str) -> Result<String, String> {
    let config = load_pools_config();
    find_pool(&config, pool_id)?;
    let base = safe_name(name)?;
    fs::read_to_string(pool_dir(pool_id).join(base)).map_err(|e| format!("读取失败：{e}"))
}

pub fn save_pool_file(
    pool_id: &str,
    name: &str,
    content: &str,
    base: Option<&str>,
) -> Result<PersonaFile, String> {
    let config = load_pools_config();
    find_pool(&config, pool_id)?;
    let mut base_name = safe_name(name)?;
    if !base_name.to_lowercase().ends_with(".md") && !base_name.to_lowercase().ends_with(".txt") {
        base_name = format!("{base_name}.md");
    }
    let dir = pool_dir(pool_id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建池目录失败：{e}"))?;
    let path = dir.join(&base_name);
    let mut final_content = content.to_string();
    if let Some(base) = base {
        if let Ok(current) = fs::read_to_string(&path) {
            if current != base && current.trim() != content.trim() {
                // 双向合并：Agent 在外部追加了内容，用户这边也改过。两份都保留，
                // 用醒目分隔标记，避免任何一侧被静默覆盖。
                final_content = format!(
                    "{}\n\n---\n\n<!-- logtrace:merge 双向合并保留，请人工整理 -->\n## 外部 / Agent 写入内容\n\n{}\n",
                    content.trim_end(),
                    current.trim_end()
                );
            }
        }
    }
    fs::write(&path, final_content).map_err(|e| format!("保存失败：{e}"))?;
    Ok(file_info(&path, "persona"))
}

pub fn delete_pool_file(pool_id: &str, name: &str) -> Result<(), String> {
    let config = load_pools_config();
    find_pool(&config, pool_id)?;
    let base = safe_name(name)?;
    let mut path = pool_dir(pool_id).join(&base);
    if !path.exists() {
        path = pool_dir(pool_id).join("assets").join(&base);
    }
    if path.exists() {
        move_to_backups(&path, &format!("persona-{base}"))?;
    }
    Ok(())
}

pub fn attach_pool_file(pool_id: &str, source: &str) -> Result<PersonaFile, String> {
    let config = load_pools_config();
    find_pool(&config, pool_id)?;
    let src = Path::new(source);
    if !src.is_file() {
        return Err("附件不存在".into());
    }
    let meta = fs::metadata(src).map_err(|e| e.to_string())?;
    if meta.len() > 20 * 1024 * 1024 {
        return Err("附件超过 20MB 限制".into());
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or("附件文件名无效")?;
    let assets = pool_dir(pool_id).join("assets");
    fs::create_dir_all(&assets).map_err(|e| format!("创建附件目录失败：{e}"))?;
    let mut dest = assets.join(&name);
    if dest.exists() {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let stem = src
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "file".into());
        let ext = src
            .extension()
            .map(|x| format!(".{}", x.to_string_lossy()))
            .unwrap_or_default();
        dest = assets.join(format!("{stem}-{stamp}{ext}"));
    }
    fs::copy(src, &dest).map_err(|e| format!("复制附件失败：{e}"))?;
    Ok(file_info(&dest, "attachment"))
}
