use crate::paths;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Declarative description of where an Agent reads instructions and skills.
///
/// Log Trace only writes to these surfaces; it never reads them at runtime.
/// Built-in profiles cover known vendors. Users can add or override entries in
/// `~/.agent-ledger/agent-profiles.json` for Agents we do not ship yet.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub detect_paths: Vec<String>,
    #[serde(default)]
    pub global_instructions: Vec<String>,
    #[serde(default)]
    pub project_rules: Vec<String>,
    #[serde(default)]
    pub skills_dirs: Vec<String>,
    #[serde(default = "default_rule_format")]
    pub rule_format: String,
    #[serde(default)]
    pub notes: String,
}

fn default_rule_format() -> String {
    "md".into()
}

fn profile(
    id: &str,
    name: &str,
    detect_paths: &[&str],
    global_instructions: &[&str],
    project_rules: &[&str],
    skills_dirs: &[&str],
    rule_format: &str,
    notes: &str,
) -> AgentProfile {
    AgentProfile {
        id: id.into(),
        name: name.into(),
        detect_paths: detect_paths.iter().map(|s| s.to_string()).collect(),
        global_instructions: global_instructions.iter().map(|s| s.to_string()).collect(),
        project_rules: project_rules.iter().map(|s| s.to_string()).collect(),
        skills_dirs: skills_dirs.iter().map(|s| s.to_string()).collect(),
        rule_format: rule_format.into(),
        notes: notes.into(),
    }
}

/// Known vendors. Paths are best-effort defaults, filtered at write time by
/// whether the parent directory actually exists, so an uninstalled Agent is
/// never given a new config tree.
fn builtin() -> Vec<AgentProfile> {
    vec![
        profile(
            "claude-code",
            "Claude Code",
            &["~/.claude"],
            &["~/.claude/CLAUDE.md"],
            &[],
            &["~/.claude/skills"],
            "md",
            "全局 instructions + 原生 skills",
        ),
        profile(
            "codex",
            "Codex",
            &["~/.codex"],
            &["~/.codex/AGENTS.md"],
            &[],
            &["~/.codex/skills"],
            "md",
            "全局 instructions + 原生 skills",
        ),
        profile(
            "gemini-cli",
            "Gemini CLI",
            &["~/.gemini"],
            &["~/.gemini/GEMINI.md"],
            &[],
            &[],
            "md",
            "全局 instructions；未确认原生 skills 目录",
        ),
        profile(
            "opencode",
            "OpenCode",
            &["~/.config/opencode"],
            &["~/.config/opencode/AGENTS.md"],
            &[],
            &["~/.config/opencode/skills"],
            "md",
            "全局 instructions + 原生 skills",
        ),
        profile(
            "qwen-code",
            "Qwen Code",
            &["~/.qwen"],
            &["~/.qwen/QWEN.md"],
            &[],
            &["~/.qwen/skills"],
            "md",
            "全局 QWEN.md + 原生 skills",
        ),
        profile(
            "iflow",
            "iFlow CLI",
            &["~/.iflow"],
            &["~/.iflow/IFLOW.md"],
            &[],
            &["~/.iflow/skills"],
            "md",
            "全局 IFLOW.md + 原生 skills",
        ),
        profile(
            "kimi-cli",
            "Kimi CLI",
            &["~/.kimi-code", "~/.kimi"],
            &["~/.kimi-code/AGENTS.md"],
            &[],
            &["~/.kimi-code/skills"],
            "md",
            "Kimi Code 读取 ~/.kimi-code/AGENTS.md + 原生 skills",
        ),
        profile(
            "copilot-cli",
            "GitHub Copilot CLI",
            &["~/.copilot"],
            &["~/.copilot/copilot-instructions.md"],
            &[],
            &["~/.copilot/skills"],
            "md",
            "用户级 copilot-instructions.md + 原生 skills；项目契约走 .github/copilot-instructions.md",
        ),
        profile(
            "minimax-code",
            "MiniMax Code",
            &["~/.minimax", "~/.minimax-code"],
            &["~/.minimax/AGENTS.md"],
            &[],
            &["~/.minimax/skills"],
            "md",
            "全局自定义指令（AGENTS.md）+ 用户级原生 skills；memory/user.md 留给用户偏好",
        ),
        profile(
            "doubao",
            "豆包",
            &["%LOCALAPPDATA%/Doubao", "%APPDATA%/Doubao", "~/Doubao", "~/.doubao"],
            &[],
            &[],
            &[],
            "md",
            "桌面助手无公开文件注入面；人设随 Log Trace 任务提示下发",
        ),
        profile(
            "workbuddy",
            "WorkBuddy",
            &["~/.workbuddy", "~/.workbuddy-ai"],
            &["~/.workbuddy/SOUL.md"],
            &[],
            &["~/.workbuddy/skills", "~/.workbuddy-ai/skills"],
            "md",
            "SOUL.md 才是人设（Who You Are）；MEMORY.md 是工作记忆，USER.md 是用户资料",
        ),
        profile(
            "codebuddy",
            "CodeBuddy",
            &["~/.codebuddy"],
            &[],
            &[],
            &["~/.codebuddy/skills"],
            "md",
            "原生 skills；人设走项目 CODEBUDDY.md",
        ),
        profile(
            "codebuddy-code",
            "CodeBuddy Code",
            &["~/.codebuddy"],
            &["~/.codebuddy/CODEBUDDY.md"],
            &[],
            &["~/.codebuddy/skills"],
            "md",
            "CodeBuddy Code 读取全局 CODEBUDDY.md + 原生 skills",
        ),
        profile(
            "workbuddy-ai",
            "WorkBuddy AI",
            &["~/.workbuddy-ai"],
            &["~/.workbuddy-ai/SOUL.md"],
            &[],
            &["~/.workbuddy-ai/skills"],
            "md",
            "SOUL.md 是人设；与 WorkBuddy 国际版分开的配置根",
        ),
        profile(
            "qoder-cli",
            "Qoder CLI",
            &["~/.qoder"],
            &["~/.qoder/rules/logtrace-persona.md"],
            &[".qoder/rules"],
            &["~/.qoder/skills"],
            "md",
            "Qoder CLI 读取 ~/.qoder/rules 与项目 .qoder/rules；原生 skills 在 ~/.qoder/skills",
        ),
        profile(
            "trae",
            "Trae",
            &["~/.trae"],
            &[],
            &[".trae/rules"],
            &["~/.trae/skills"],
            "md",
            "个人规则存在云端（本地无文件注入面）；人设走项目 .trae/rules + 任务提示 + 用户级原生 skills",
        ),
        profile(
            "trae-cn",
            "Trae CN",
            &["~/.trae-cn"],
            &[],
            &[".trae/rules"],
            &["~/.trae-cn/skills"],
            "md",
            "个人规则存在云端；memory/user_profile.md 是「用户记忆」不是指令；走项目规则 + 任务提示 + 原生 skills（会进 <available_skills>）",
        ),
        profile(
            "trae-cli",
            "Trae CLI",
            &["~/.trae/cli", "~/.trae"],
            &["~/.trae/AGENTS.md"],
            &[".trae/rules"],
            &["~/.trae/skills"],
            "md",
            "TRAE CLI（Codex 风格）读取 AGENTS.md + 原生 skills",
        ),
        profile(
            "qoder",
            "Qoder",
            &["~/.qoder"],
            &["~/.qoder/rules/logtrace-persona.md"],
            &[".qoder/rules"],
            &[],
            "md",
            "用户级 rules + 项目规则；memory/MEMORY.md 是记忆不是指令",
        ),
        profile(
            "qoder-cn",
            "Qoder CN",
            &["~/.qoder-cn", "~/.qoder"],
            &["~/.qoder-cn/rules/logtrace-persona.md"],
            &[".qoder/rules"],
            &[],
            "md",
            "用户级 rules + 项目规则；不写 memory/MEMORY.md 或 AGENTS.md，避免重复与混淆",
        ),
        profile(
            "tongyi-lingma",
            "通义灵码",
            &["~/.lingma"],
            &[],
            &[".lingma/rules"],
            &[],
            "md",
            "项目规则；未确认原生 skills 目录",
        ),
        profile(
            "cursor",
            "Cursor",
            &["~/.cursor"],
            &["~/.cursor/AGENTS.md"],
            &[".cursor/rules"],
            &["~/.cursor/skills"],
            "mdc",
            "全局 AGENTS.md（cursor-agent 读取）+ 项目 .mdc 规则 + 原生 skills",
        ),
        profile(
            "cline",
            "Cline CLI",
            &["~/.cline"],
            &["~/.cline/AGENTS.md"],
            &[".clinerules"],
            &["~/.cline/skills"],
            "md",
            "全局 AGENTS.md + 项目 .clinerules（未安装时不创建目录）",
        ),
        profile(
            "kilo-code",
            "Kilo Code CLI",
            &["~/.kilocode", "~/.config/kilocode"],
            &["~/.kilocode/AGENTS.md", "~/.config/kilocode/AGENTS.md"],
            &[".kilocode/rules"],
            &["~/.kilocode/skills"],
            "md",
            "全局 AGENTS.md + 项目 .kilocode/rules（未安装时不创建目录）",
        ),
        profile(
            "auggie",
            "Augment Code (Auggie)",
            &["~/.augment"],
            &["~/.augment/AGENTS.md"],
            &[".augment-guidelines"],
            &["~/.augment/skills"],
            "md",
            "全局 AGENTS.md + 项目 .augment-guidelines（未安装时不创建目录）",
        ),
        profile(
            "goose",
            "Goose",
            &["~/.config/goose"],
            &["~/.config/goose/AGENTS.md"],
            &[".goosehints"],
            &["~/.config/goose/skills"],
            "md",
            "全局 AGENTS.md + 项目 .goosehints（未安装时不创建目录）",
        ),
        profile(
            "openhands",
            "OpenHands",
            &["~/.openhands"],
            &["~/.openhands/microagents/logtrace-persona.md"],
            &[".openhands/microagents"],
            &["~/.openhands/skills"],
            "md",
            "全局 microagents + 项目 .openhands/microagents（未安装时不创建目录）",
        ),
    ]
}

pub fn profiles_file() -> PathBuf {
    paths::ledger_home().join("agent-profiles.json")
}

pub fn user_profiles() -> Vec<AgentProfile> {
    let Ok(text) = std::fs::read_to_string(profiles_file()) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<AgentProfile>>(&text).unwrap_or_default()
}

/// Built-in profiles plus user overrides. A user entry with the same id
/// replaces the built-in one; a new id adds a profile without a code change.
pub fn all() -> Vec<AgentProfile> {
    let mut list = builtin();
    for item in user_profiles() {
        if item.id.trim().is_empty() {
            continue;
        }
        if let Some(existing) = list.iter_mut().find(|p| p.id == item.id) {
            *existing = item;
        } else {
            list.push(item);
        }
    }
    list
}

pub fn get(id: &str) -> Option<AgentProfile> {
    all().into_iter().find(|p| p.id == id)
}

pub fn expand_path(raw: &str) -> Option<PathBuf> {
    expand(raw)
}

fn expand(raw: &str) -> Option<PathBuf> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let home = paths::home();
    if let Some(rest) = text
        .strip_prefix("~/")
        .or_else(|| text.strip_prefix("~\\"))
    {
        return Some(home.join(rest));
    }
    if let Some(rest) = text
        .strip_prefix("$HOME/")
        .or_else(|| text.strip_prefix("$HOME\\"))
    {
        return Some(home.join(rest));
    }
    if let Some(rest) = text
        .strip_prefix("%USERPROFILE%/")
        .or_else(|| text.strip_prefix("%USERPROFILE%\\"))
    {
        return Some(home.join(rest));
    }
    Some(PathBuf::from(text))
}

/// Files that exist in a vendor-created config root. Callers only write into
/// these paths, so an uninstalled Agent never gets an invented directory tree.
pub fn global_instruction_paths(id: &str) -> Vec<PathBuf> {
    let Some(profile) = get(id) else {
        return Vec::new();
    };
    profile
        .global_instructions
        .iter()
        .filter_map(|raw| expand(raw))
        .filter(|path| {
            let Some(parent) = path.parent() else {
                return false;
            };
            if parent.is_dir() {
                return true;
            }
            // A documented user-level rules directory (e.g. ~/.qoder-cn/rules)
            // may not exist yet. Create that single level when the vendor root
            // itself exists; never invent a whole config tree for an Agent
            // that is not installed.
            parent
                .parent()
                .map(|root| root.is_dir())
                .unwrap_or(false)
        })
        .collect()
}

pub fn project_rule_dirs(id: &str) -> Vec<String> {
    get(id).map(|p| p.project_rules).unwrap_or_default()
}

pub fn skills_dirs(id: &str) -> Vec<PathBuf> {
    let Some(profile) = get(id) else {
        return Vec::new();
    };
    profile
        .skills_dirs
        .iter()
        .filter_map(|raw| expand(raw))
        .filter(|path| path.parent().map(|dir| dir.is_dir()).unwrap_or(false))
        .collect()
}

pub fn rule_format(id: &str) -> String {
    get(id)
        .map(|p| p.rule_format)
        .unwrap_or_else(|| "md".into())
}

#[cfg(test)]
mod tests {
    use super::builtin;

    fn profile(id: &str) -> Option<super::AgentProfile> {
        builtin().into_iter().find(|p| p.id == id)
    }

    #[test]
    fn trae_cn_uses_its_native_user_skills_directory() {
        let trae = profile("trae-cn").unwrap();
        assert!(trae.skills_dirs.iter().any(|path| path.contains(".trae-cn")));
        assert!(trae.project_rules.iter().any(|path| path == ".trae/rules"));
    }

    #[test]
    fn workbuddy_writes_persona_to_soul_not_memory() {
        let workbuddy = profile("workbuddy").unwrap();
        assert!(workbuddy
            .global_instructions
            .iter()
            .any(|path| path.ends_with("SOUL.md")));
        assert!(!workbuddy
            .global_instructions
            .iter()
            .any(|path| path.ends_with("MEMORY.md")));
        assert!(workbuddy
            .skills_dirs
            .iter()
            .any(|path| path.ends_with(".workbuddy/skills")));
    }

    #[test]
    fn cli_and_ide_agents_have_global_persona_surfaces() {
        for (id, needle) in [
            ("copilot-cli", "copilot-instructions.md"),
            ("minimax-code", "AGENTS.md"),
            ("workbuddy", "SOUL.md"),
            ("qoder-cn", "rules/logtrace-persona.md"),
            ("qoder", "rules/logtrace-persona.md"),
            ("qwen-code", "QWEN.md"),
            ("iflow", "IFLOW.md"),
            ("kimi-cli", "AGENTS.md"),
            ("codebuddy-code", "CODEBUDDY.md"),
            ("qoder-cli", "rules/logtrace-persona.md"),
            ("trae-cli", "AGENTS.md"),
            ("workbuddy-ai", "SOUL.md"),
        ] {
            let p = profile(id).unwrap_or_else(|| panic!("missing profile {id}"));
            assert!(
                p.global_instructions.iter().any(|path| path.contains(needle)),
                "{id} has no global instruction surface"
            );
        }
    }

    /// 所有可对话的 CLI 都必须有 profile，否则人设/技能永远不会被注入到它的全局指令文件。
    #[test]
    fn every_chat_agent_has_a_profile() {
        for id in [
            "claude-code",
            "codex",
            "opencode",
            "copilot-cli",
            "gemini-cli",
            "qwen-code",
            "cursor",
            "kimi-cli",
            "iflow",
            "doubao",
            "minimax-code",
            "qoder-cli",
            "codebuddy-code",
            "trae-cli",
            "cline",
            "kilo-code",
            "auggie",
            "goose",
            "openhands",
        ] {
            assert!(profile(id).is_some(), "chat agent {id} has no agent profile");
        }
    }

    #[test]
    fn trae_user_rules_are_cloud_only() {
        for id in ["trae", "trae-cn"] {
            let p = profile(id).unwrap();
            assert!(p.global_instructions.is_empty());
            assert!(p.project_rules.iter().any(|path| path == ".trae/rules"));
        }
    }

    #[test]
    fn unknown_agents_are_not_guessed() {
        assert!(profile("totally-unknown-agent").is_none());
    }

    #[test]
    fn cursor_uses_mdc_project_rules() {
        let cursor = profile("cursor").unwrap();
        assert_eq!(cursor.rule_format, "mdc");
    }
}
