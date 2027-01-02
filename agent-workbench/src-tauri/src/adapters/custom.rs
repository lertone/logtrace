//! 自定义 ACP 适配器登记与探测。
//!
//! 内置目录不可能覆盖所有 ACP CLI（PI 等新 CLI 层出不穷），这里提供
//! 用户自行登记任意 ACP 命令的入口，并做一次 `initialize` 探测后再落盘。

use super::{acp_capabilities, list_adapters, AdapterCapabilities, AdapterFamily, AgentAdapter};
use serde::{Deserialize, Serialize};

/// 用户自定义 ACP CLI 登记：`~/.agent-ledger/adapters.json`。
///
/// 内置目录不可能覆盖所有 ACP CLI（PI 等新 CLI 层出不穷）。用户可以把任意
/// 实现了 ACP 的命令登记进来，聊天、会话、用量与检测会按 ACP 族统一处理。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CustomAdapter {
    pub agent_id: String,
    pub name: String,
    #[serde(default)]
    pub vendor: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub list_sessions: bool,
}

fn custom_adapters_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("adapters.json")
}

pub fn load_custom_adapters() -> Vec<CustomAdapter> {
    std::fs::read_to_string(custom_adapters_file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn save_custom_adapters(list: &[CustomAdapter]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(crate::paths::ledger_home()).map_err(|e| e.to_string())?;
    std::fs::write(custom_adapters_file(), text).map_err(|e| e.to_string())
}

/// 把一条自定义登记转成对外的适配器描述（统一走 ACP 族）。
pub fn custom_to_adapter(custom: CustomAdapter) -> AgentAdapter {
    AgentAdapter {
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
        capabilities: acp_capabilities(custom.list_sessions, false),
        cataloged: false,
    }
}

/// 合并内置与自定义适配器：自定义的同名 id 覆盖内置。
pub fn all_adapters_with_custom() -> Vec<AgentAdapter> {
    let mut list = list_adapters();
    for custom in load_custom_adapters() {
        if custom.agent_id.trim().is_empty() || custom.command.trim().is_empty() {
            continue;
        }
        let adapter = custom_to_adapter(custom);
        if let Some(existing) = list.iter_mut().find(|a| a.agent_id == adapter.agent_id) {
            *existing = adapter;
        } else {
            list.push(adapter);
        }
    }
    list
}

/// 查自定义 ACP 适配器（内置表没有时用）。
pub fn custom_adapter(agent_id: &str) -> Option<CustomAdapter> {
    load_custom_adapters()
        .into_iter()
        .find(|a| a.agent_id == agent_id && !a.command.trim().is_empty())
}
