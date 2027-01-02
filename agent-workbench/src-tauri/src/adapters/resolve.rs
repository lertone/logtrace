//! 适配器解析与能力分派：按 agent_id 找到对应族的适配器。

use super::{acp_adapter, claude_adapter, codex_adapter, custom_adapter, acp_capabilities, ACP_SPECS, AdapterFamily, AgentAdapter};

/// 按 agent_id 取适配器：Claude / Codex 两个族，其余走 ACP 族（含用户自定义）。
pub fn adapter_for(agent_id: &str) -> Option<AgentAdapter> {
    match agent_id {
        "claude-code" => Some(claude_adapter()),
        "codex" => Some(codex_adapter()),
        other => acp_adapter(other).or_else(|| {
            // 内置表没有时查用户登记的自定义 ACP CLI（PI 等）。
            custom_adapter(other).map(|custom| AgentAdapter {
                agent_id: custom.agent_id.clone(),
                name: if custom.name.trim().is_empty() {
                    custom.agent_id.clone()
                } else {
                    custom.name.clone()
                },
                vendor: custom.vendor.clone(),
                family: AdapterFamily::Acp,
                commands: vec![custom.command.clone()],
                args: custom.args.clone(),
                capabilities: acp_capabilities(custom.list_sessions),
                cataloged: false,
            })
        }),
    }
}

/// 是否支持在工作台里续聊（三个族里 Claude / Codex / ACP 都支持）。
pub fn is_chattable(agent_id: &str) -> bool {
    adapter_for(agent_id).map(|a| a.capabilities.chat).unwrap_or(false)
}

/// ACP 族的启动命令与参数。
pub fn acp_launch(agent_id: &str) -> Option<(Vec<String>, Vec<String>)> {
    acp_adapter(agent_id).map(|a| (a.commands, a.args))
}

/// ACP 族是否支持 `session/list`。
pub fn acp_supports_list(agent_id: &str) -> bool {
    acp_adapter(agent_id)
        .map(|a| a.capabilities.list_sessions)
        .unwrap_or(false)
}

/// 是否 ACP 族成员。
pub fn is_acp(agent_id: &str) -> bool {
    acp_adapter(agent_id).is_some()
}

/// 能一次性执行（非交互）的族：Claude / Codex / ACP 之外的少数老入口。
pub fn supports_one_shot(agent_id: &str) -> bool {
    matches!(agent_id, "claude-code" | "codex" | "opencode" | "copilot-cli")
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
