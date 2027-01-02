//! 适配器解析与能力分派：按 agent_id 找到对应族的适配器。

use super::{
    acp_adapter, claude_adapter, codex_adapter, custom_adapter, custom_to_adapter, ACP_SPECS,
    AdapterFamily, AgentAdapter,
};

/// 按 agent_id 取适配器：Claude / Codex 两个族，其余走 ACP 族（含用户自定义）。
pub fn adapter_for(agent_id: &str) -> Option<AgentAdapter> {
    match agent_id {
        "claude-code" => Some(claude_adapter()),
        "codex" => Some(codex_adapter()),
        other => {
            // 自定义登记优先：设置页里「同名 id 覆盖内置」在解析层也要成立。
            custom_adapter(other)
                .map(custom_to_adapter)
                .or_else(|| acp_adapter(other))
        }
    }
}

/// 是否支持在工作台里续聊（三个族里 Claude / Codex / ACP 都支持）。
pub fn is_chattable(agent_id: &str) -> bool {
    adapter_for(agent_id).map(|a| a.capabilities.chat).unwrap_or(false)
}

/// ACP 族的启动命令与参数（含用户自定义的 ACP CLI）。
///
/// 这里必须走 `adapter_for` 而不是只查内置表：否则用户登记的 PI 等自定义
/// ACP 适配器在解析层拿不到命令与参数，聊天会落到 Codex 的 `app-server` 分支。
pub fn acp_launch(agent_id: &str) -> Option<(Vec<String>, Vec<String>)> {
    adapter_for(agent_id)
        .filter(|a| a.family == AdapterFamily::Acp)
        .map(|a| (a.commands, a.args))
}

/// ACP 族是否支持 `session/list`（含用户自定义）。
pub fn acp_supports_list(agent_id: &str) -> bool {
    adapter_for(agent_id)
        .map(|a| a.family == AdapterFamily::Acp && a.capabilities.list_sessions)
        .unwrap_or(false)
}

/// 是否 ACP 族成员（含用户自定义）。
pub fn is_acp(agent_id: &str) -> bool {
    adapter_for(agent_id)
        .map(|a| a.family == AdapterFamily::Acp)
        .unwrap_or(false)
}

/// 能一次性执行（非交互）的族：完全以能力位为准，不再硬编码 agent_id。
pub fn supports_one_shot(agent_id: &str) -> bool {
    adapter_for(agent_id)
        .map(|a| a.capabilities.one_shot)
        .unwrap_or(false)
}

/// 返回全部内置适配器（三个族），给前端「Agent 适配器」展示与能力协商用。
pub fn list_adapters() -> Vec<AgentAdapter> {
    let mut list = vec![claude_adapter(), codex_adapter()];
    for (id, ..) in ACP_SPECS {
        if let Some(adapter) = acp_adapter(id) {
            list.push(adapter);
        }
    }
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_families_resolve() {
        assert_eq!(adapter_for("claude-code").unwrap().family, AdapterFamily::Claude);
        assert_eq!(adapter_for("codex").unwrap().family, AdapterFamily::Codex);
        assert_eq!(adapter_for("opencode").unwrap().family, AdapterFamily::Acp);
        assert!(is_acp("opencode"));
        assert!(!is_acp("claude-code"));
    }

    #[test]
    fn custom_acp_is_acp_and_launches_with_its_own_args() {
        // 解析层必须认得自定义适配器：否则聊天会落到 Codex 的 app-server 分支。
        let custom = super::super::CustomAdapter {
            agent_id: "pi".into(),
            name: "PI".into(),
            vendor: "Parallel".into(),
            command: "pi".into(),
            args: vec!["acp".into()],
            list_sessions: true,
        };
        let adapter = super::super::custom_to_adapter(custom);
        assert_eq!(adapter.family, AdapterFamily::Acp);
        assert_eq!(adapter.commands, vec!["pi".to_string()]);
        assert_eq!(adapter.args, vec!["acp".to_string()]);
        assert!(adapter.capabilities.chat);
        assert!(adapter.capabilities.list_sessions);
        assert!(!adapter.cataloged);
    }

    #[test]
    fn one_shot_comes_from_capability_bits() {
        assert!(supports_one_shot("claude-code"));
        assert!(supports_one_shot("codex"));
        assert!(supports_one_shot("opencode"));
        // ACP 族默认不支持一次性执行，能力位为 false。
        assert!(!supports_one_shot("gemini-cli"));
    }
}
