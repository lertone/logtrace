use crate::detection;
use crate::git_guard;
use crate::injector;
use crate::models::{LedgerEntry, Project, ProjectView, ProposalView};
use crate::paths;
use std::fs;
use std::path::Path;

pub fn load_projects() -> Vec<Project> {
    fs::read_to_string(paths::projects_file())
        .ok()
        .and_then(|c| serde_json::from_str(&c).ok())
        .unwrap_or_default()
}

pub fn save_projects(projects: &[Project]) -> Result<(), String> {
    let json = serde_json::to_string_pretty(projects).map_err(|e| e.to_string())?;
    fs::write(paths::projects_file(), json).map_err(|e| format!("保存项目列表失败：{e}"))
}

fn normalize(path: &str) -> String {
    let p = Path::new(path);
    let canonical = fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = canonical.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\")
        .unwrap_or(&s)
        .replace('/', std::path::MAIN_SEPARATOR_STR)
}

fn marker_strength(path: &Path) -> bool {
    [
        ".git",
        "package.json",
        "pyproject.toml",
        "Cargo.toml",
        "go.mod",
        "pom.xml",
        "build.gradle",
        "composer.json",
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
        ".trae",
        ".cursor",
    ]
    .iter()
    .any(|m| path.join(m).exists())
}

fn child_project_count(path: &Path) -> usize {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| marker_strength(&e.path()))
        .count()
}

pub fn container_project_count(path: &Path) -> usize {    // A Git repository is treated as one project even if it is a monorepo.
    if path.join(".git").exists() {
        return 0;
    }
    let mut direct = 0;
    let mut nested = 0;
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let children: Vec<_> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .collect();
    let dirs = children.len();
    for entry in &children {
        let child = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name.starts_with('.') || name == "node_modules" || name == "target" || name == "dist" {
            continue;
        }
        if name.starts_with("temp_") || name.starts_with("backup") {
            nested += 1;
            continue;
        }
        if marker_strength(&child) {
            direct += 1;
            continue;
        }
        if let Ok(grand) = fs::read_dir(&child) {
            if grand
                .flatten()
                .filter(|g| g.file_type().map(|t| t.is_dir()).unwrap_or(false))
                .any(|g| marker_strength(&g.path()))
            {
                nested += 1;
            }
        }
        if direct + nested >= 20 {
            break;
        }
    }
    let mut count = direct.max(nested);
    if count == 0 && dirs >= 12 {
        count = dirs;
    }
    count.min(99)
}

/// 容器目录探测要逐层 read_dir，是快照构建里最贵的文件系统操作。
/// 目录结构不会秒级变化，缓存 60 秒；手机轮询时不再反复扫盘。
pub fn container_project_count_cached(path: &Path) -> usize {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    fn cache() -> &'static Mutex<HashMap<String, (Instant, usize)>> {
        static CACHE: OnceLock<Mutex<HashMap<String, (Instant, usize)>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    let key = path.to_string_lossy().to_lowercase();
    if let Ok(map) = cache().lock() {
        if let Some((at, count)) = map.get(&key) {
            if at.elapsed() < Duration::from_secs(60) {
                return *count;
            }
        }
    }
    let count = container_project_count(path);
    if let Ok(mut map) = cache().lock() {
        map.insert(key, (Instant::now(), count));
    }
    count
}

fn is_ancestor(a: &str, b: &str) -> bool {
    let a = a.trim_end_matches(['\\', '/']).to_lowercase();
    let b = b.trim_end_matches(['\\', '/']).to_lowercase();
    b.starts_with(&format!("{a}\\")) || b.starts_with(&format!("{a}/"))
}

pub fn add_project(raw_path: &str) -> Result<Project, String> {
    let path = normalize(raw_path);
    let p = Path::new(&path);
    if !p.is_dir() {
        return Err(format!("目录不存在：{path}"));
    }

    let mut projects = load_projects();
    if let Some(existing) = projects
        .iter()
        .find(|p| p.path.eq_ignore_ascii_case(&path))
    {
        return Ok(existing.clone());
    }

    let home = paths::home().to_string_lossy().into_owned();
    let lower = path.to_lowercase();
    if lower == home.to_lowercase()
        || p.parent().is_none()
        || lower.contains("\\appdata\\")
        || lower.contains("\\windows\\")
        || lower.contains("\\program files")
    {
        return Err("这是系统目录或用户根目录，不能作为单个项目登记。请选择具体的代码/文档项目目录。".into());
    }
    for special in ["Desktop", "Documents", "Downloads"] {
        let sp = paths::home().join(special);
        if normalize(&sp.to_string_lossy()).eq_ignore_ascii_case(&path) {
            return Err(format!("{special} 是容器目录，请选择里面具体的项目文件夹。"));
        }
    }

    let children = child_project_count(p);
    if children >= 3 {
        return Err(format!(
            "该目录下检测到 {children} 个独立项目。如果登记它，多个项目的改动会混进同一条进度线；请改为选择具体的项目目录。"
        ));
    }

    if let Some(existing) = projects.iter().find(|e| {
        is_ancestor(&e.path, &path) || is_ancestor(&path, &e.path)
    }) {
        return Err(format!(
            "该目录与已登记项目「{}」存在包含关系。请选择互不重叠的项目目录，避免重复统计改动。",
            existing.name
        ));
    }

    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.clone());
    let project = Project {
        id: format!("p{}", chrono::Local::now().timestamp_millis()),
        name,
        path,
        added_at: paths::now_iso(),
        agents: Vec::new(),
        executor_agent: String::new(),
        alias: String::new(),
        note: String::new(),
        allow_container: false,
        guard_disabled: false,
    };
    projects.push(project.clone());
    save_projects(&projects)?;
    Ok(project)
}

pub fn remove_project(id: &str) -> Result<(), String> {
    let mut projects = load_projects();
    projects.retain(|p| p.id != id);
    save_projects(&projects)
}

pub fn set_container_policy(id: &str, allow: bool) -> Result<(), String> {
    let mut projects = load_projects();
    if let Some(p) = projects.iter_mut().find(|p| p.id == id) {
        p.allow_container = allow;
        save_projects(&projects)
    } else {
        Err("项目不存在".into())
    }
}

/// 记住用户对 Git 守卫的显式选择：关闭后启动不再自动重装。
pub fn set_guard_disabled(id: &str, disabled: bool) -> Result<(), String> {
    let mut projects = load_projects();
    if let Some(p) = projects.iter_mut().find(|p| p.id == id) {
        p.guard_disabled = disabled;
        save_projects(&projects)
    } else {
        Err("项目不存在".into())
    }
}

pub fn is_container_blocked(project: &Project) -> bool {
    container_project_count_cached(std::path::Path::new(&project.path)) >= 3
        && !project.allow_container
}

pub fn get_project(id: &str) -> Option<Project> {
    load_projects().into_iter().find(|p| p.id == id)
}

/// Persist the user's explicit execution agent. An empty id means "auto":
/// Log Trace falls back to project hints, recent sessions and installed agents.
pub fn set_executor(id: &str, agent_id: &str) -> Result<(), String> {
    let mut projects = load_projects();
    if let Some(project) = projects.iter_mut().find(|p| p.id == id) {
        project.executor_agent = agent_id.trim().to_string();
        save_projects(&projects)
    } else {
        Err("项目不存在".into())
    }
}

/// Update the display alias and note without changing the canonical name or
/// path, so ledger entries, inbox files and todos keep matching.
pub fn set_label(id: &str, alias: &str, note: &str) -> Result<(), String> {
    let mut projects = load_projects();
    if let Some(project) = projects.iter_mut().find(|p| p.id == id) {
        project.alias = alias.trim().chars().take(60).collect();
        project.note = note.trim().chars().take(300).collect();
        save_projects(&projects)
    } else {
        Err("项目不存在".into())
    }
}

fn path_in_project(cwd: &str, project_path: &str) -> bool {
    let a = cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let b = project_path
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    !a.is_empty() && (a == b || a.starts_with(&format!("{b}\\")))
}

pub fn project_views(entries: &[LedgerEntry], proposals: &[ProposalView]) -> Vec<ProjectView> {
    let projects = load_projects();
    let session_list = crate::sessions::scan_fast();
    // Warm git metadata for all projects in parallel, so one slow repository
    // does not serialize the whole snapshot.
    if projects.len() > 1 {
        std::thread::scope(|scope| {
            for project in &projects {
                let path = project.path.clone();
                scope.spawn(move || {
                    let _ = git_guard::git_meta(&path);
                });
            }
        });
    }
    projects
        .into_iter()
        .map(|project| {
            let own: Vec<&LedgerEntry> = entries.iter().filter(|e| e.project == project.name).collect();
            let last = own
                .iter()
                .filter(|e| e.kind == "agent_record" || e.kind == "commit_result")
                .max_by(|a, b| a.timestamp.cmp(&b.timestamp));
            // Workbench-written commit results have agent "Log Trace"; the
            // generic contract writes "通用契约". Show the last real Agent that
            // took over the project instead.
            let last_agent_entry = own
                .iter()
                .filter(|e| {
                    (e.kind == "agent_record" || e.kind == "commit_result")
                        && !e.agent.trim().is_empty()
                        && e.agent != "Log Trace"
                        && e.agent != "通用契约"
                })
                .max_by(|a, b| a.timestamp.cmp(&b.timestamp));
            let last_agent = last_agent_entry
                .map(|e| e.agent.clone())
                .unwrap_or_default();
            let last_agent_id = crate::detection::AGENTS
                .iter()
                .find(|a| {
                    a.name.eq_ignore_ascii_case(&last_agent)
                        || a.id.eq_ignore_ascii_case(&last_agent)
                })
                .map(|a| a.id.to_string())
                .unwrap_or_default();
            let version = own
                .iter()
                .rev()
                .find(|e| !e.version_tag.is_empty() && e.version_tag != "unversioned")
                .map(|e| e.version_tag.clone())
                .unwrap_or_else(|| {
                    if git_guard::is_git(&project.path) {
                        git_guard::head_short(&project.path)
                    } else {
                        "unversioned".into()
                    }
                });
            let mut seen = std::collections::HashSet::new();
            let injected = project
                .agents
                .iter()
                .filter_map(|id| {
                    let f = injector::is_injected(&project.path, id);
                    if f.file.is_empty() {
                        None
                    } else {
                        Some(f)
                    }
                })
                .filter(|f| seen.insert(f.file.to_lowercase()))
                .collect();
            let pending = proposals
                .iter()
                .filter(|p| p.project == project.name && p.status == "pending")
                .count();
            let guard = crate::security::guard_status(&project);
            let guard_installed = guard.action == "installed";
            let agent_hints = detection::project_hints(&project.path);
            let remote = git_guard::remote_url(&project.path);
            let brief_exists = paths::project_brief_file(&project.name).exists();
            let child_projects = container_project_count_cached(std::path::Path::new(&project.path));
            let container_blocked = child_projects >= 3 && !project.allow_container;
            let container_warning = if child_projects >= 3 {
                if project.allow_container {
                    format!("已允许容器目录：{child_projects} 个子项目会混合统计")
                } else {
                    format!("该目录包含 {child_projects} 个独立项目，记账与注入已暂停")
                }
            } else {
                String::new()
            };
            let (tokens, token_sessions) = session_list
                .iter()
                .filter(|s| s.tokens > 0 && path_in_project(&s.cwd, &project.path))
                .fold((0i64, 0usize), |(sum, count), s| (sum + s.tokens, count + 1));
            ProjectView {
                entry_count: own.len(),
                last_summary: last.map(|e| e.summary.clone()).unwrap_or_default(),
                last_activity: last.map(|e| e.timestamp.clone()).unwrap_or_default(),
                last_agent,
                last_agent_id,
                current_version: version,
                is_git: git_guard::is_git(&project.path),
                branch: git_guard::branch(&project.path),
                dirty: git_guard::is_dirty(&project.path),
                injected,
                pending_proposals: pending,
                guard_installed,
                guard_state: guard.action,
                container_warning,
                container_blocked,
                agent_hints,
                remote,
                brief_exists,
                tokens,
                token_sessions,
                project,
            }
        })
        .collect()
}
