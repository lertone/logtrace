use super::*;

#[tauri::command]
pub async fn rescan_agents() -> Vec<crate::models::DetectedAgent> {
    tauri::async_runtime::spawn_blocking(|| {
        detection::invalidate_detection_cache();
        detection::detect_all_cached()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn discover_projects() -> Vec<DiscoveredProject> {
    tauri::async_runtime::spawn_blocking(discovery::discover)
        .await
        .unwrap_or_default()
}

fn skip_search_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | "out"
            | ".next"
            | ".vite"
            | ".cache"
            | ".gradle"
            | ".expo"
            | ".idea"
            | "__pycache__"
            | ".venv"
            | "venv"
            | "coverage"
    ) || name.starts_with('.')
}

/// Search file names inside every registered project. Bounded by depth,
/// visited entries and result count so typing in the search box can never turn
/// into a full-disk scan.
#[tauri::command]
pub async fn search_project_files(
    query: String,
    limit: Option<usize>,
) -> Vec<crate::models::ProjectFileHit> {
    if crate::permissions::require(crate::permissions::Capability::Read).is_err() {
        return Vec::new();
    }
    // Directory walking happens on the blocking pool so typing in the search
    // box never competes with the IPC/UI thread.
    tauri::async_runtime::spawn_blocking(move || search_project_files_blocking(&query, limit))
        .await
        .unwrap_or_default()
}

pub(crate) fn search_project_files_blocking(
    query: &str,
    limit: Option<usize>,
) -> Vec<crate::models::ProjectFileHit> {
    let needle = query.trim().to_lowercase();
    if needle.chars().count() < 2 {
        return Vec::new();
    }
    let limit = limit.unwrap_or(80).clamp(1, 200);
    let mut hits = Vec::new();
    let mut visited = 0usize;
    for project in projects::load_projects() {
        if hits.len() >= limit || projects::is_container_blocked(&project) {
            continue;
        }
        let root = Path::new(&project.path);
        if !root.is_dir() {
            continue;
        }
        let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
        let mut per_project = 0usize;
        while let Some((dir, depth)) = stack.pop() {
            if depth > 8 || visited > 30_000 || hits.len() >= limit || per_project >= 20 {
                break;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                visited += 1;
                if visited > 30_000 || hits.len() >= limit || per_project >= 20 {
                    break;
                }
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let name = entry.file_name().to_string_lossy().into_owned();
                let lower = name.to_lowercase();
                if file_type.is_dir() {
                    if !skip_search_dir(&lower) {
                        stack.push((entry.path(), depth + 1));
                    }
                } else if lower.contains(&needle) {
                    let path = entry.path();
                    let relative = path
                        .strip_prefix(root)
                        .unwrap_or(&path)
                        .to_string_lossy()
                        .into_owned();
                    hits.push(crate::models::ProjectFileHit {
                        project_id: project.id.clone(),
                        project_name: if project.alias.is_empty() {
                            project.name.clone()
                        } else {
                            project.alias.clone()
                        },
                        path: path.to_string_lossy().into_owned(),
                        relative,
                        name,
                    });
                    per_project += 1;
                }
            }
        }
    }
    hits
}

