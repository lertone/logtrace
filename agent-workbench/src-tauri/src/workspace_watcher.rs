use crate::ledger;
use crate::models::LedgerEntry;
use crate::paths;
use notify::{RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Pending {
    paths: HashSet<String>,
    first_event: Option<Instant>,
    last_event: Option<Instant>,
}

fn ignored(path: &Path) -> bool {
    let s = path.to_string_lossy().to_lowercase();
    if s.contains("\\node_modules\\")
        || s.contains("\\.git\\")
        || s.contains("\\target\\")
        || s.contains("\\dist\\")
        || s.contains("\\build\\")
        || s.contains("\\out\\")
        || s.contains("\\obj\\")
        || s.contains("\\bin\\")
        || s.contains("\\.godot\\")
        || s.contains("\\library\\")
        || s.contains("\\temp\\")
        || s.contains("\\.next\\")
        || s.contains("\\.venv\\")
        || s.contains("\\__pycache__\\")
        || s.contains("\\.idea\\")
        || s.contains("\\inbox\\")
    {
        return true;
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    // Ignore the contract files that Log Trace itself writes.
    name == "claude.md"
        || name == "gemini.md"
        || name == "codebuddy.md"
        || name == "qwen.md"
        || name == "iflow.md"
        || name == "agents.md"
        || name == "conventions.md"
        || name == "crush.md"
        || name == "warp.md"
        || name == "agent-ledger.md"
        || name == "agent-ledger.mdc"
        || name == "copilot-instructions.md"
        || name == ".goosehints"
        || name == ".augment-guidelines"
        || name == ".rules"
        || name == "guidelines.md"
}

fn record(project_name: &str, project_path: &str, relative_paths: Vec<String>) {
    params_guard(project_name, project_path, relative_paths);
}

fn params_guard(project_name: &str, project_path: &str, relative_paths: Vec<String>) {
    if relative_paths.is_empty() {
        return;
    }
    let cfg = ledger::load_config();
    if !cfg.watch_workspace {
        return;
    }
    let mut preview: Vec<String> = relative_paths
        .iter()
        .take(3)
        .map(|p| {
            let name = Path::new(p)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| p.clone());
            if name.chars().count() > 32 {
                format!("{}…", name.chars().take(32).collect::<String>())
            } else {
                name
            }
        })
        .collect();
    if relative_paths.len() > 3 {
        preview.push(format!("等 {} 个文件", relative_paths.len()));
    }
    let scale = if crate::git_guard::is_git(project_path) {
        let staged = crate::git_guard::staged_scale(project_path);
        let unstaged = crate::git_guard::unstaged_scale(project_path);
        crate::models::ChangeScale {
            lines: staged.lines + unstaged.lines,
            files: relative_paths.len() as i64,
        }
    } else {
        crate::models::ChangeScale {
            lines: 0,
            files: relative_paths.len() as i64,
        }
    };
    let entry = LedgerEntry {
        id: String::new(),
        kind: "workspace_change".into(),
        timestamp: paths::now_iso(),
        project: project_name.to_string(),
        agent: "Log Trace Watcher".into(),
        summary: format!("工作区变更：{}", preview.join("、")),
        files_touched: relative_paths.into_iter().take(50).collect(),
        change_scale: Some(scale),
        source: "watcher".into(),
        ..Default::default()
    };
    let _ = ledger::append_entry(&entry);
}

pub fn start() {
    std::thread::spawn(|| {
        let pending: Arc<Mutex<HashMap<String, Pending>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let mut watchers: HashMap<String, (String, String, notify::RecommendedWatcher)> =
            HashMap::new();

        loop {
            let projects = crate::projects::load_projects();
            let ids: HashSet<String> = projects.iter().map(|p| p.id.clone()).collect();

            // Drop watchers for removed projects.
            watchers.retain(|id, _| ids.contains(id));

            for project in &projects {
                if watchers.contains_key(&project.id) {
                    continue;
                }
                if crate::projects::is_container_blocked(project) {
                    continue;
                }
                let root = PathBuf::from(&project.path);
                if !root.is_dir() {
                    continue;
                }
                let name = project.name.clone();
                let path = project.path.clone();
                let pending_cb = pending.clone();
                let callback_name = name.clone();
                let mut watcher = match notify::recommended_watcher(
                    move |res: notify::Result<notify::Event>| {
                        let Ok(event) = res else { return };
                        if event.kind.is_access() {
                            return;
                        }
                        let mut guard = match pending_cb.lock() {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                        let entry = guard.entry(callback_name.clone()).or_default();
                        let now = Instant::now();
                        entry.first_event.get_or_insert(now);
                        entry.last_event = Some(now);
                        for p in event.paths {
                            if ignored(&p) {
                                continue;
                            }
                            if p.is_dir() {
                                continue;
                            }
                            entry.paths.insert(p.to_string_lossy().into_owned());
                        }
                    },
                ) {
                    Ok(w) => w,
                    Err(_) => continue,
                };
                if watcher.watch(&root, RecursiveMode::Recursive).is_err() {
                    continue;
                }
                watchers.insert(project.id.clone(), (name, path, watcher));
            }

            // Record quiet bursts (or flush long-running bursts after 60s).
            let now = Instant::now();
            let mut ready: Vec<(String, String, Vec<String>)> = Vec::new();
            if let Ok(mut guard) = pending.lock() {
                for project in &projects {
                    if let Some(p) = guard.get_mut(&project.name) {
                        let quiet = p
                            .last_event
                            .map(|t| now.duration_since(t) > Duration::from_secs(15))
                            .unwrap_or(false);
                        let long = p
                            .first_event
                            .map(|t| now.duration_since(t) > Duration::from_secs(60))
                            .unwrap_or(false);
                        if quiet || long {
                            let paths: Vec<String> = p.paths.iter().cloned().collect();
                            p.paths.clear();
                            p.first_event = None;
                            p.last_event = None;
                            if !paths.is_empty() {
                                ready.push((project.name.clone(), project.path.clone(), paths));
                            }
                        }
                    }
                }
            }
            for (name, path, paths) in ready {
                let relative: Vec<String> = paths
                    .iter()
                    .map(|p| {
                        Path::new(p)
                            .strip_prefix(Path::new(&path))
                            .map(|r| r.to_string_lossy().into_owned())
                            .unwrap_or_else(|_| p.clone())
                    })
                    .collect();
                record(&name, &path, relative);
            }

            std::thread::sleep(Duration::from_secs(5));
        }
    });
}
