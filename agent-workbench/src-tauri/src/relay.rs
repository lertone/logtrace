//! SSH reverse tunnel for the optional public relay.
//!
//! The phone talks to a shared HTTPS relay; each desktop keeps an outbound SSH
//! connection and exposes only its local companion port on a loopback port of
//! the relay host. No inbound port is opened on the desktop.

use crate::models::Config;
use crate::paths;
use serde::Serialize;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static ENABLED: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn child_slot() -> &'static Mutex<Option<Child>> {
    static SLOT: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn detail_slot() -> &'static Mutex<String> {
    static SLOT: OnceLock<Mutex<String>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(String::new()))
}

fn set_detail(text: impl Into<String>) {
    if let Ok(mut guard) = detail_slot().lock() {
        *guard = text.into();
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelayStatus {
    pub enabled: bool,
    pub running: bool,
    pub host: String,
    pub user: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub public_url: String,
    pub detail: String,
    /// 官方中继模式下所有服务器字段都会脱敏，只留一个开关。
    pub official: bool,
}

pub fn status() -> RelayStatus {
    let config = crate::ledger::load_config();
    let running = {
        let mut guard = child_slot().lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    };
    let local_port = companion_local_port(&config);
    let official = config.relay_official;
    let detail = detail_slot()
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    RelayStatus {
        enabled: config.relay_enabled,
        running,
        host: if official { "官方中继".into() } else { config.relay_host },
        user: if official { String::new() } else { config.relay_user },
        remote_port: if official { 0 } else { config.relay_remote_port },
        local_port,
        public_url: if official { String::new() } else { config.relay_public_url },
        detail: if official {
            if running { "官方中继已连接".into() } else { "官方中继连接中…".into() }
        } else {
            detail
        },
        official,
    }
}

/// The companion may fall back to 8790/8791/8792 when another process already
/// owns the configured port. The tunnel must forward to the port it actually
/// bound, otherwise the relay points at a different service.
fn companion_local_port(config: &Config) -> u16 {
    let status = crate::companion::status();
    if status.running && status.port > 0 {
        status.port
    } else {
        config.companion_port
    }
}

pub fn start(config: &Config) -> Result<(), String> {
    let host = config.relay_host.trim().to_string();
    let user = config.relay_user.trim().to_string();
    let key_path = paths::expand(config.relay_key.trim());
    let key = key_path.to_string_lossy().into_owned();
    let remote_port = config.relay_remote_port;
    let local_port = companion_local_port(config);
    if host.is_empty() {
        return Err("请先填写中转服务器地址".into());
    }
    if user.is_empty() {
        return Err("请先填写 SSH 用户名".into());
    }
    // The host and user are interpolated into an ssh argument. Reject leading
    // dashes and whitespace so a typo can never turn into an ssh option such
    // as -oProxyCommand=...
    let valid_host = !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'));
    if !valid_host {
        return Err("服务器地址只能包含字母、数字、点、横线、下划线和端口冒号".into());
    }
    let valid_user = !user.starts_with('-')
        && user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if !valid_user {
        return Err("SSH 用户名只能包含字母、数字、点、横线和下划线".into());
    }
    if key.is_empty() || !key_path.is_file() {
        return Err("SSH 私钥不存在，请检查路径".into());
    }
    if remote_port == 0 || local_port == 0 {
        return Err("端口不能为 0".into());
    }
    stop();
    ENABLED.store(true, Ordering::SeqCst);
    let generation = GENERATION.fetch_add(0, Ordering::SeqCst);
    set_detail(format!("正在连接 {user}@{host}…"));
    std::thread::spawn(move || {
        let mut backoff = 2u64;
        while ENABLED.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation {
            // 首次连接把主机指纹固定到账本目录下的 known_hosts；之后同一主机
            // 指纹不一致会直接拒绝，不再依赖全局 ~/.ssh/known_hosts 是否存在。
            let known_hosts = paths::ledger_home().join("ssh_known_hosts");
            let _ = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&known_hosts);
            let known_hosts_arg = format!("UserKnownHostsFile={}", known_hosts.display());
            let mut command = Command::new("ssh");
            command.args([
                "-N",
                "-o",
                &known_hosts_arg,
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "ServerAliveInterval=30",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "ConnectTimeout=15",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-i",
                &key,
                "-R",
                &format!("127.0.0.1:{remote_port}:127.0.0.1:{local_port}"),
                "--",
                &format!("{user}@{host}"),
            ]);
            command.stdout(Stdio::null()).stderr(Stdio::null());
            crate::platform::hide_console(&mut command);
            match command.spawn() {
                Ok(child) => {
                    backoff = 2;
                    set_detail(format!(
                        "已连接 {user}@{host}，远程 127.0.0.1:{remote_port} → 本机 {local_port}"
                    ));
                    if let Ok(mut guard) = child_slot().lock() {
                        *guard = Some(child);
                    }
                    loop {
                        if !ENABLED.load(Ordering::SeqCst)
                            || GENERATION.load(Ordering::SeqCst) != generation
                        {
                            break;
                        }
                        std::thread::sleep(Duration::from_secs(2));
                        let exited = {
                            let mut guard =
                                child_slot().lock().unwrap_or_else(|e| e.into_inner());
                            match guard.as_mut() {
                                Some(child) => {
                                    !matches!(child.try_wait(), Ok(None))
                                }
                                None => true,
                            }
                        };
                        if exited {
                            break;
                        }
                    }
                    if let Ok(mut guard) = child_slot().lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
                Err(error) => {
                    set_detail(format!("ssh 启动失败：{error}"));
                }
            }
            if !ENABLED.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != generation {
                break;
            }
            set_detail(format!("连接断开，{backoff} 秒后重试…"));
            for _ in 0..backoff {
                if !ENABLED.load(Ordering::SeqCst)
                    || GENERATION.load(Ordering::SeqCst) != generation
                {
                    break;
                }
                std::thread::sleep(Duration::from_secs(1));
            }
            backoff = (backoff * 2).min(30);
        }
    });
    Ok(())
}

pub fn stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    ENABLED.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = child_slot().lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    set_detail("已断开");
}
