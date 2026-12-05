use std::fs;
use std::io;
use std::path::PathBuf;

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn ledger_home() -> PathBuf {
    home().join(".agent-ledger")
}

pub fn ledger_file() -> PathBuf {
    ledger_home().join("ledger.jsonl")
}

pub fn projects_file() -> PathBuf {
    ledger_home().join("projects.json")
}

pub fn config_file() -> PathBuf {
    ledger_home().join("config.json")
}

pub fn proposal_state_file() -> PathBuf {
    ledger_home().join("proposals").join("state.json")
}

pub fn injections_file() -> PathBuf {
    ledger_home().join("injected").join("injections.json")
}

pub fn backups_dir() -> PathBuf {
    ledger_home().join("injected").join("backups")
}

pub fn hooks_dir() -> PathBuf {
    ledger_home().join("hooks")
}

pub fn personas_dir() -> PathBuf {
    ledger_home().join("personas")
}

pub fn security_dir() -> PathBuf {
    ledger_home().join("security")
}

pub fn inbox_dir() -> PathBuf {
    ledger_home().join("inbox")
}

pub fn todos_state_file() -> PathBuf {
    ledger_home().join("todos.json")
}

pub fn github_config_file() -> PathBuf {
    ledger_home().join("github.json")
}

/// Mobile companion pairing data: stable token + listening port.
pub fn companion_file() -> PathBuf {
    ledger_home().join("companion.json")
}

pub fn skills_dir() -> PathBuf {
    ledger_home().join("skills")
}

/// Imported todo/assistant attachments, kept out of project repositories.
pub fn attachments_dir() -> PathBuf {
    ledger_home().join("attachments")
}

/// Generated per-agent context files (persona, memory, skills). Project
/// contracts point here instead of embedding a snapshot, so editing a persona
/// never leaves stale text inside a repository.
pub fn agents_dir() -> PathBuf {
    ledger_home().join("agents")
}

pub fn task_personas_file() -> PathBuf {
    ledger_home().join("task-personas.json")
}

pub fn personas_assets_dir() -> PathBuf {
    personas_dir().join("assets")
}

pub fn safe_name(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn project_brief_file(project_name: &str) -> PathBuf {
    inbox_dir().join(format!("{}.md", safe_name(project_name)))
}

pub fn project_todos_file(project_name: &str) -> PathBuf {
    inbox_dir().join(format!("{}.todos.md", safe_name(project_name)))
}

pub fn ensure_dirs() -> io::Result<()> {
    for dir in [
        ledger_home(),
        ledger_home().join("proposals"),
        ledger_home().join("injected"),
        backups_dir(),
        hooks_dir(),
        personas_dir(),
        personas_assets_dir(),
        skills_dir(),
        agents_dir(),
        security_dir(),
        inbox_dir(),
    ] {
        fs::create_dir_all(dir)?;
    }
    Ok(())
}

/// Expand `~`, `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%` in a configured path.
pub fn expand(raw: &str) -> PathBuf {
    let mut s = raw.to_string();
    if s == "~" || s.starts_with("~/") || s.starts_with("~\\") {
        s = format!(
            "{}{}",
            home().to_string_lossy(),
            &s[1..].replace('/', "\\")
        );
    }
    for (token, var) in [
        ("%APPDATA%", "APPDATA"),
        ("%LOCALAPPDATA%", "LOCALAPPDATA"),
        ("%USERPROFILE%", "USERPROFILE"),
        ("%PUBLIC%", "PUBLIC"),
        ("$APPDATA", "APPDATA"),
        ("$LOCALAPPDATA", "LOCALAPPDATA"),
        ("$HOME", "USERPROFILE"),
    ] {
        if s.contains(token) {
            if let Ok(v) = std::env::var(var) {
                s = s.replace(token, &v);
            }
        }
    }
    PathBuf::from(s)
}

pub fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
