//! Backend permission engine.
//!
//! Every mutating capability is checked here, not in the UI. The desktop app
//! defaults to full access; users can revoke a capability and every entry point
//! (desktop commands, phone companion routes, assistants) is rejected with a
//! readable error instead of silently proceeding.

use crate::paths;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Capability {
    Read,
    Manage,
    Execute,
    Git,
}

impl Capability {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_lowercase().as_str() {
            "read" => Some(Self::Read),
            "manage" => Some(Self::Manage),
            "execute" => Some(Self::Execute),
            "git" => Some(Self::Git),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Read => "读取项目文件",
            Self::Manage => "管理项目与账本",
            Self::Execute => "执行 Agent 与终端命令",
            Self::Git => "Git 提交与推送",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Permissions {
    pub read: bool,
    pub manage: bool,
    pub execute: bool,
    pub git: bool,
}

impl Default for Permissions {
    fn default() -> Self {
        Self {
            read: true,
            manage: true,
            execute: true,
            git: true,
        }
    }
}

impl Permissions {
    fn allows(&self, capability: Capability) -> bool {
        match capability {
            Capability::Read => self.read,
            Capability::Manage => self.manage,
            Capability::Execute => self.execute,
            Capability::Git => self.git,
        }
    }

    fn set(&mut self, capability: Capability, allowed: bool) {
        match capability {
            Capability::Read => self.read = allowed,
            Capability::Manage => self.manage = allowed,
            Capability::Execute => self.execute = allowed,
            Capability::Git => self.git = allowed,
        }
    }
}

fn file() -> PathBuf {
    paths::ledger_home().join("permissions.json")
}

pub fn load() -> Permissions {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(value: &Permissions) -> Result<(), String> {
    let path = file();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("写入权限配置失败：{e}"))
}

/// Reject the operation when the capability has been revoked. All callers must
/// pass through here so a new UI cannot bypass the policy.
pub fn require(capability: Capability) -> Result<(), String> {
    if load().allows(capability) {
        Ok(())
    } else {
        Err(format!(
            "权限未授予：{}。请在设置中开启「{}」后重试。",
            capability.label(),
            capability.label()
        ))
    }
}

#[tauri::command]
pub fn get_permissions() -> Permissions {
    load()
}

#[tauri::command]
pub fn set_permission(capability: String, allowed: bool) -> Result<Permissions, String> {
    let capability =
        Capability::parse(&capability).ok_or_else(|| format!("未知权限：{capability}"))?;
    let mut current = load();
    current.set(capability, allowed);
    save(&current)?;
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_allow_every_capability() {
        let value = Permissions::default();
        assert!(value.allows(Capability::Read));
        assert!(value.allows(Capability::Manage));
        assert!(value.allows(Capability::Execute));
        assert!(value.allows(Capability::Git));
    }

    #[test]
    fn capability_names_round_trip() {
        for (raw, expected) in [
            ("read", Capability::Read),
            ("MANAGE", Capability::Manage),
            ("Execute", Capability::Execute),
            ("git", Capability::Git),
        ] {
            assert_eq!(Capability::parse(raw), Some(expected));
        }
        assert_eq!(Capability::parse("push"), None);
    }
}
