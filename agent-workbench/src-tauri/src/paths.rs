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

/// AI 助手专属目录：资料文档与工作目录都放在这里，不混进用户项目。
pub fn assistant_dir() -> PathBuf {
    ledger_home().join("assistant")
}

pub fn assistant_docs_dir() -> PathBuf {
    assistant_dir().join("docs")
}

pub fn assistant_work_dir() -> PathBuf {
    assistant_dir().join("work")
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
        assistant_docs_dir(),
        assistant_work_dir(),
    ] {
        fs::create_dir_all(dir)?;
    }
    Ok(())
}

/// Expand `~`, `%APPDATA%`, `%LOCALAPPDATA%`, `%USERPROFILE%` in a configured
/// path. 在非 Windows 平台上，这些 Windows 变量会映射到等价的 XDG / macOS 目录，
/// 这样各 Agent 的候选目录表可以保持一份、跨平台复用。
pub fn expand(raw: &str) -> PathBuf {
    let mut s = raw.to_string();
    let sep = if cfg!(windows) { "\\" } else { "/" };
    if s == "~" || s.starts_with("~/") || s.starts_with("~\\") {
        s = format!("{}{}", home().to_string_lossy(), &s[1..].replace('/', sep));
    }
    for (token, value) in platform_dirs() {
        if value.as_os_str().is_empty() {
            continue;
        }
        if s.contains(token) {
            s = s.replace(token, &value.to_string_lossy());
        }
    }
    PathBuf::from(s)
}

/// 各平台的等价目录，用于展开 Windows 风格的环境变量。
fn platform_dirs() -> Vec<(&'static str, PathBuf)> {
    #[cfg(windows)]
    {
        let get = |key: &str| std::env::var(key).ok().map(PathBuf::from);
        vec![
            ("%APPDATA%", get("APPDATA").unwrap_or_default()),
            ("%LOCALAPPDATA%", get("LOCALAPPDATA").unwrap_or_default()),
            ("%USERPROFILE%", get("USERPROFILE").unwrap_or_default()),
            ("%PUBLIC%", get("PUBLIC").unwrap_or_default()),
            ("$APPDATA", get("APPDATA").unwrap_or_default()),
            ("$LOCALAPPDATA", get("LOCALAPPDATA").unwrap_or_default()),
            ("$HOME", get("USERPROFILE").unwrap_or_default()),
        ]
    }
    #[cfg(target_os = "macos")]
    {
        let support = home().join("Library/Application Support");
        vec![
            ("%APPDATA%", support.clone()),
            ("%LOCALAPPDATA%", support.clone()),
            ("%USERPROFILE%", home()),
            ("%PUBLIC%", PathBuf::from("/tmp")),
            ("$APPDATA", support.clone()),
            ("$LOCALAPPDATA", support),
            ("$HOME", home()),
        ]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let config = std::env::var("XDG_CONFIG_HOME")
            .ok()
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".config"));
        let data = std::env::var("XDG_DATA_HOME")
            .ok()
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".local").join("share"));
        vec![
            ("%APPDATA%", config.clone()),
            ("%LOCALAPPDATA%", data.clone()),
            ("%USERPROFILE%", home()),
            ("%PUBLIC%", PathBuf::from("/tmp")),
            ("$APPDATA", config.clone()),
            ("$LOCALAPPDATA", data),
            ("$HOME", home()),
        ]
    }
}

pub fn now_iso() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
