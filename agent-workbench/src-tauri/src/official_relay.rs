//! One-switch official relay.
//!
//! Server address, port, CA and registration token are injected at build time
//! (`LOGTRACE_RELAY_*`). The public repository therefore contains no relay
//! endpoint. Each install generates its own SSH key, registers the public key
//! with the broker, and receives a dedicated loopback port. The broker writes
//! a `permitlisten`-restricted authorized_keys entry and an nginx location, so
//! one bad key cannot open another user's tunnel.
//!
//! Self-hosted relays keep using the existing relay fields; this module only
//! manages the slot when the official switch is on.

use crate::ledger;
use crate::models::Config;
use crate::paths;
use crate::relay;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

struct Builtin {
    api: String,
    host: String,
    user: String,
    token: String,
    ca: Option<String>,
}

fn builtin() -> Option<Builtin> {
    let api = option_env!("LOGTRACE_RELAY_API")?.trim().to_string();
    let host = option_env!("LOGTRACE_RELAY_SSH_HOST")?.trim().to_string();
    let user = option_env!("LOGTRACE_RELAY_SSH_USER")?.trim().to_string();
    let token = option_env!("LOGTRACE_RELAY_TOKEN")?.trim().to_string();
    if api.is_empty() || host.is_empty() || user.is_empty() || token.is_empty() {
        return None;
    }
    // The CA is shipped as base64 PEM so a multi-line secret survives CI.
    let ca = option_env!("LOGTRACE_RELAY_CA_B64")
        .and_then(|value| B64.decode(value.trim()).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok());
    Some(Builtin {
        api,
        host,
        user,
        token,
        ca,
    })
}

#[tauri::command]
pub fn official_relay_available() -> bool {
    builtin().is_some()
}

fn relay_dir() -> Result<PathBuf, String> {
    let dir = paths::ledger_home().join("relay");
    fs::create_dir_all(&dir).map_err(|e| format!("创建中继目录失败：{e}"))?;
    Ok(dir)
}

fn install_id(dir: &PathBuf) -> Result<String, String> {
    let path = dir.join("install-id");
    if let Ok(raw) = fs::read_to_string(&path) {
        let value = raw.trim().to_string();
        if value.len() >= 8 {
            return Ok(value);
        }
    }
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("生成安装标识失败：{e}"))?;
    let value = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    fs::write(&path, &value).map_err(|e| format!("写入安装标识失败：{e}"))?;
    Ok(value)
}

fn ssh_keygen() -> PathBuf {
    let local = std::env::var("WINDIR")
        .map(|dir| PathBuf::from(dir).join("System32").join("OpenSSH").join("ssh-keygen.exe"))
        .unwrap_or_default();
    if local.is_file() {
        local
    } else {
        PathBuf::from("ssh-keygen")
    }
}

fn ensure_key(dir: &PathBuf) -> Result<PathBuf, String> {
    let key = dir.join("install_ed25519");
    if key.is_file() {
        return Ok(key);
    }
    let mut command = Command::new(ssh_keygen());
    command
        .arg("-q")
        .arg("-t")
        .arg("ed25519")
        .arg("-N")
        .arg("")
        .arg("-C")
        .arg("logtrace-relay")
        .arg("-f")
        .arg(&key);
    crate::platform::hide_console(&mut command);
    let status = command
        .status()
        .map_err(|e| format!("生成中继密钥失败（系统是否安装 OpenSSH？）：{e}"))?;
    if !status.success() || !key.is_file() {
        return Err("生成中继密钥失败；请确认 Windows 已安装 OpenSSH 客户端".into());
    }
    Ok(key)
}

fn public_key(key: &PathBuf) -> Result<String, String> {
    let mut path = key.clone();
    path.set_extension("pub");
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取中继公钥失败：{e}"))?;
    let text = raw.trim().to_string();
    if !text.starts_with("ssh-ed25519 ") {
        return Err("中继公钥格式不是 ssh-ed25519".into());
    }
    Ok(text)
}

fn client(config: &Builtin) -> Result<reqwest::blocking::Client, String> {
    let mut builder = reqwest::blocking::Client::builder()
        .user_agent(format!("LogTrace/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(20));
    if let Some(pem) = config.ca.as_ref() {
        let certificate =
            reqwest::Certificate::from_pem(pem.as_bytes()).map_err(|e| format!("中继证书无效：{e}"))?;
        builder = builder.add_root_certificate(certificate);
    }
    builder.build().map_err(|e| format!("创建中继请求失败：{e}"))
}

fn register(
    config: &Builtin,
    install_id: &str,
    public_key: &str,
) -> Result<(u16, String), String> {
    let url = format!("{}/register", config.api.trim_end_matches('/'));
    let response = client(config)?
        .post(&url)
        .header("x-lt-relay-token", &config.token)
        .json(&serde_json::json!({
            "install_id": install_id,
            "public_key": public_key,
        }))
        .send()
        .map_err(|e| format!("连接官方中继失败：{e}"))?;
    let status = response.status();
    let value: Value = response
        .json()
        .map_err(|e| format!("解析中继响应失败：{e}"))?;
    if !status.is_success() {
        let message = value
            .get("error")
            .and_then(|item| item.as_str())
            .unwrap_or("官方中继拒绝了注册");
        return Err(format!("官方中继：{message}"));
    }
    let port = value.get("port").and_then(|item| item.as_u64()).unwrap_or(0);
    if !(19000..=20000).contains(&port) {
        return Err("官方中继返回了无效端口".into());
    }
    let public_url = value
        .get("url")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .to_string();
    if !(public_url.starts_with("https://") || public_url.starts_with("http://")) {
        return Err("官方中继返回了无效地址".into());
    }
    Ok((port as u16, public_url))
}

fn unregister(config: &Builtin, install_id: &str) {
    let url = format!("{}/unregister", config.api.trim_end_matches('/'));
    if let Ok(client) = client(config) {
        let _ = client
            .post(&url)
            .header("x-lt-relay-token", &config.token)
            .json(&serde_json::json!({ "install_id": install_id }))
            .send();
    }
}

fn save_config(config: &Config) -> Result<(), String> {
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(paths::config_file(), json).map_err(|e| format!("保存配置失败：{e}"))
}

#[tauri::command]
pub async fn official_relay_enable(
    window: tauri::WebviewWindow,
) -> Result<relay::RelayStatus, String> {
    crate::commands::require_main_window(&window)?;
    let builtin = builtin().ok_or("当前版本没有配置官方中继")?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = relay_dir()?;
        let id = install_id(&dir)?;
        let key = ensure_key(&dir)?;
        let public = public_key(&key)?;
        let (port, public_url) = register(&builtin, &id, &public)?;

        let mut config = ledger::load_config();
        config.relay_enabled = true;
        config.relay_official = true;
        config.relay_host = builtin.host.clone();
        config.relay_user = builtin.user.clone();
        config.relay_key = key.to_string_lossy().into_owned();
        config.relay_remote_port = port;
        config.relay_public_url = public_url;
        save_config(&config)?;

        relay::stop();
        if let Err(error) = relay::start(&config) {
            config.relay_enabled = false;
            let _ = save_config(&config);
            return Err(format!("官方中继已注册，但隧道启动失败：{error}"));
        }
        Ok(relay::status())
    })
    .await
    .map_err(|e| format!("启用官方中继失败：{e}"))?
}

#[tauri::command]
pub async fn official_relay_disable(
    window: tauri::WebviewWindow,
) -> Result<relay::RelayStatus, String> {
    crate::commands::require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut config = ledger::load_config();
        if config.relay_official {
            if let Some(builtin) = builtin() {
                if let Ok(dir) = relay_dir() {
                    if let Ok(id) = install_id(&dir) {
                        unregister(&builtin, &id);
                    }
                }
            }
        }
        relay::stop();
        config.relay_official = false;
        config.relay_enabled = false;
        config.relay_host.clear();
        config.relay_user.clear();
        config.relay_key.clear();
        config.relay_remote_port = 19000;
        config.relay_public_url.clear();
        save_config(&config)?;
        Ok(relay::status())
    })
    .await
    .map_err(|e| format!("关闭官方中继失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Network test: requires the LOGTRACE_RELAY_* build-time variables.
    /// Run with `cargo test --lib official_relay -- --ignored`.
    #[test]
    #[ignore]
    fn registers_and_unregisters_with_builtin_broker() {
        let builtin = builtin().expect("official relay env is not set");
        let dir = relay_dir().expect("relay dir");
        let id = format!("rust-test-{}", &install_id(&dir).expect("id")[..6]);
        let key = ensure_key(&dir).expect("key");
        let public = public_key(&key).expect("public key");
        let (port, url) = register(&builtin, &id, &public).expect("register");
        assert!((19000..=20000).contains(&port));
        assert!(url.contains(&id));
        unregister(&builtin, &id);
    }
}
