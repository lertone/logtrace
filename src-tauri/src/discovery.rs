use crate::models::DiscoveredProject;
use crate::paths;
use crate::sessions;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const MARKERS: &[&str] = &[
    ".git",
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "composer.json",
    "Gemfile",
    "requirements.txt",
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".trae",
    ".cursor",
    ".cursorrules",
    ".qoder",
    ".codebuddy",
    ".clinerules",
    ".windsurf",
    ".continue",
    ".kiro",
    ".openhands",
    ".vscode",
];

fn path_key(raw: &str) -> String {
    raw.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn is_home_or_root(path: &Path) -> bool {
    if path.parent().is_none() {
        return true;
    }
    path_key(&path.to_string_lossy()) == path_key(&paths::home().to_string_lossy())
}

fn is_systemish(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    [
        "\\appdata\\",
        "\\program files\\",
        "\\program files (x86)\\",
        "\\windows\\",
        "\\$recycle.bin",
        "\\system volume information",
        "\\.agent-ledger",
        "\\doubao\\chats\\",
        "\\.workbuddy\\",
        "\\.workbuddy-ai\\",
        "\\.codebuddy\\",
        "\\.minimax\\sessions\\",
        "\\temp\\",
        "\\tmp\\",
        "\\node_modules\\",
        "\\target\\debug\\",
        "\\target\\release\\",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn looks_like_timestamp(name: &str) -> bool {
    let digits = name.chars().filter(|c| c.is_ascii_digit()).count();
    digits >= 8
        && name
            .chars()
            .all(|c| c.is_ascii_digit() || c == '-' || c == '_' || c == ' ')
}

fn is_generic_name(name: &str) -> bool {
    matches!(
        name.to_lowercase().as_str(),
        "default"
            | "temp"
            | "tmp"
            | "workspace"
            | "untitled"
            | "new-chat"
            | "new chat"
            | "project"
            | "新建文件夹"
            | "默认项目"
            | "未命名"
    )
}

fn markers_for(path: &Path) -> Vec<String> {
    MARKERS
        .iter()
        .filter(|m| path.join(m).exists())
        .map(|m| m.to_string())
        .collect()
}

/// Discover projects from Agent sessions only. This is deliberately not a
/// filesystem crawler: a session's recorded working directory is the most
/// accurate signal of where an Agent actually worked.
pub fn discover() -> Vec<DiscoveredProject> {
    let registered: Vec<String> = crate::projects::load_projects()
        .iter()
        .map(|p| path_key(&p.path))
        .collect();

    let mut map: BTreeMap<String, DiscoveredProject> = BTreeMap::new();
    for session in sessions::scan() {
        let raw = session.cwd.trim();
        if raw.is_empty() {
            continue;
        }
        let path = PathBuf::from(raw);
        if !path.is_dir() || is_home_or_root(&path) || is_systemish(&path) {
            continue;
        }
        if crate::projects::container_project_count(&path) >= 3 {
            continue;
        }
        let path_string = path.to_string_lossy().into_owned();
        let key = path_key(&path_string);
        if map.contains_key(&key) {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_string.clone());
        if looks_like_timestamp(&name) {
            continue;
        }
        if is_generic_name(&name) {
            continue;
        }
        map.insert(
            key,
            DiscoveredProject {
                name,
                is_git: path.join(".git").exists(),
                registered: registered.iter().any(|r| *r == path_key(&path_string)),
                markers: markers_for(&path),
                source: format!("{} 会话", session.agent),
                path: path_string,
            },
        );
    }

    let mut out: Vec<DiscoveredProject> = map.into_values().collect();
    out.sort_by(|a, b| {
        a.registered
            .cmp(&b.registered)
            .then_with(|| b.is_git.cmp(&a.is_git))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out.truncate(120);
    out
}
