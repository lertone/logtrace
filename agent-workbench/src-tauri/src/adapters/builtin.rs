//! 三个适配器族的内置定义：Claude / Codex / ACP。
//!
//! ACP 族的内置登记表在这里维护：新增一个 ACP CLI 只需加一行。

use super::{AdapterCapabilities, AdapterFamily, AgentAdapter};

/// Claude 族：目前只有 Claude Code。
pub fn claude_adapter() -> AgentAdapter {
    AgentAdapter {
        agent_id: "claude-code".into(),
        name: "Claude Code".into(),
        vendor: "Anthropic".into(),
        family: AdapterFamily::Claude,
        commands: vec!["claude".into()],
        args: vec![],
        capabilities: AdapterCapabilities {
            chat: true,
            one_shot: true,
            list_sessions: false,
            native_usage: true,
            instruction_file: true,
            hooks: true,
        },
        cataloged: true,
    }
}

/// Codex 族：目前只有 Codex CLI。
pub fn codex_adapter() -> AgentAdapter {
    AgentAdapter {
        agent_id: "codex".into(),
        name: "Codex CLI".into(),
        vendor: "OpenAI".into(),
        family: AdapterFamily::Codex,
        commands: vec!["codex".into()],
        args: vec![],
        capabilities: AdapterCapabilities {
            chat: true,
            one_shot: true,
            list_sessions: false,
            native_usage: true,
            instruction_file: true,
            hooks: false,
        },
        cataloged: true,
    }
}

/// 内置 ACP 族登记表：命令 + 启动参数。新增一个 ACP CLI 只需在这里加一行。
///
/// 这张表也是「三个适配器族」的 ACP 族实现：所有条目共享同一套 ACP 常驻进程、
/// 同一套 `session/load` 历史读取与同一套流式事件解析，差异只在命令与参数。
pub(super) const ACP_SPECS: &[(&str, &str, &str, &[&str], &[&str], bool)] = &[
    // (agent_id, 展示名, 厂商, 命令候选, 启动参数, 是否支持 session/list)
    ("opencode", "OpenCode", "SST", &["opencode"], &["acp"], false),
    ("copilot-cli", "GitHub Copilot CLI", "GitHub", &["copilot"], &["--acp"], false),
    ("gemini-cli", "Gemini CLI", "Google", &["gemini"], &["--acp"], false),
    ("qwen-code", "Qwen Code", "阿里巴巴", &["qwen"], &["--acp"], false),
    ("kimi-cli", "Kimi Code CLI", "月之暗面", &["kimi"], &["acp"], false),
    ("iflow", "iFlow CLI", "心流", &["iflow"], &["--experimental-acp"], false),
    ("cursor", "Cursor CLI", "Anysphere", &["cursor-agent"], &["acp"], false),
    ("doubao", "豆包 CLI", "字节跳动", &["doubao"], &["acp", "serve"], true),
    ("minimax-code", "MiniMax Code", "MiniMax", &["mcode"], &["acp"], true),
    ("qoder-cli", "Qoder CLI", "阿里巴巴", &["qodercli", "qoder"], &["--acp"], true),
    ("codebuddy-code", "CodeBuddy Code", "腾讯云", &["codebuddy", "cbc"], &["--acp"], false),
    ("trae-cli", "Trae CLI", "字节跳动", &["traecli", "traex"], &["acp", "serve"], true),
    ("cline", "Cline CLI", "Cline", &["cline"], &["--acp"], false),
    ("kilo-code", "Kilo Code CLI", "Kilo", &["kilo"], &["acp"], false),
    ("auggie", "Augment Code (Auggie)", "Augment", &["auggie"], &["--acp"], false),
    ("goose", "Goose", "Block", &["goose"], &["acp"], false),
    ("openhands", "OpenHands", "All Hands AI", &["openhands"], &["acp"], false),
];

/// ACP 族里额外支持「一次性非交互执行」的 CLI。
///
/// 之前 `supports_one_shot` 硬编码了 opencode / copilot-cli，能力位与函数不一致；
/// 现在这条事实回到能力位：UI 与调用方只看 `capabilities.one_shot`。
pub(super) const ACP_ONE_SHOT: &[&str] = &["opencode", "copilot-cli"];

pub(super) fn acp_capabilities(list_sessions: bool, one_shot: bool) -> AdapterCapabilities {
    AdapterCapabilities {
        chat: true,
        one_shot,
        list_sessions,
        native_usage: false,
        instruction_file: true,
        hooks: false,
    }
}

/// 查找内置 ACP 适配器。
pub fn acp_adapter(agent_id: &str) -> Option<AgentAdapter> {
    ACP_SPECS
        .iter()
        .find(|(id, ..)| *id == agent_id)
        .map(|(id, name, vendor, commands, args, list)| AgentAdapter {
            agent_id: (*id).into(),
            name: (*name).into(),
            vendor: (*vendor).into(),
            family: AdapterFamily::Acp,
            commands: commands.iter().map(|c| (*c).into()).collect(),
            args: args.iter().map(|a| (*a).into()).collect(),
            capabilities: acp_capabilities(*list, ACP_ONE_SHOT.contains(id)),
            cataloged: true,
        })
}
