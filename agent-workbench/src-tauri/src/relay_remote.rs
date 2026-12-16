//! 公共中继客户端。
//!
//! 手机和电脑不在同一个局域网时，桌面端主动连出一条 WebSocket，把手机发来的
//! 请求转发给本机 companion；手机只看到一个普通 HTTPS 地址。请求与响应本身
//! 已经是端到端加密（HKDF + AES-GCM + HMAC 签名），中继只能看到密文和路径，
//! 既解不开也改不了。

use crate::ledger;
use crate::paths;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static ENABLED: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRelayStatus {
    pub url: String,
    pub connected: bool,
    pub detail: String,
}

fn detail_slot() -> &'static Mutex<String> {
    static SLOT: OnceLock<Mutex<String>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(String::new()))
}

fn connected_slot() -> &'static AtomicBool {
    static SLOT: OnceLock<AtomicBool> = OnceLock::new();
    SLOT.get_or_init(|| AtomicBool::new(false))
}

fn set_detail(text: impl Into<String>) {
    if let Ok(mut guard) = detail_slot().lock() {
        *guard = text.into();
    }
}

pub fn status() -> RemoteRelayStatus {
    let config = ledger::load_config();
    RemoteRelayStatus {
        url: config.relay_remote_url.clone(),
        connected: connected_slot().load(Ordering::SeqCst),
        detail: detail_slot()
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default(),
    }
}

/// 生成一个房间地址：`https://<中继>/v1/room/<room>/<token>`。
/// 手机把它当作普通 companions 地址使用，令牌就是房间口令。
pub fn build_url(base: &str, room: &str, token: &str) -> String {
    format!(
        "{}/v1/room/{}/{}",
        base.trim_end_matches('/'),
        room,
        token
    )
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    let _ = getrandom::getrandom(&mut buf);
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// 从旧的房间地址里取出 room 和 token，便于换域名后原地迁移。
fn room_and_token(url: &str) -> Option<(String, String)> {
    let path = url.split("://").nth(1)?.split('/').skip(1).collect::<Vec<_>>();
    // 期望 .../v1/room/<room>/<token>
    let index = path.iter().position(|seg| *seg == "room")?;
    let room = path.get(index + 1)?.to_string();
    let token = path.get(index + 2)?.to_string();
    if room.is_empty() || token.is_empty() {
        return None;
    }
    Some((room, token))
}

/// 确保配置里有房间地址；没有就生成一个并保存。返回最终地址。
pub fn ensure_room(base: &str) -> Result<String, String> {
    let mut config = ledger::load_config();
    let base = base.trim_end_matches('/');
    let existing = config.relay_remote_url.trim().trim_end_matches('/').to_string();
    if !existing.is_empty() {
        // 中继域名换了（例如从 workers.dev 换成自有域名）时，保留房间口令，
        // 只把主机部分迁移到新地址，手机重新扫码即可，不用重新配对。
        if existing.starts_with(base) {
            return Ok(existing);
        }
        if let Some((room, token)) = room_and_token(&existing) {
            let url = build_url(base, &room, &token);
            config.relay_remote_url = url.clone();
            let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
            std::fs::write(paths::config_file(), json)
                .map_err(|e| format!("保存中继地址失败：{e}"))?;
            return Ok(url);
        }
    }
    let url = build_url(base, &random_hex(8), &random_hex(16));
    config.relay_remote_url = url.clone();
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(paths::config_file(), json).map_err(|e| format!("保存中继地址失败：{e}"))?;
    Ok(url)
}

pub fn start(base_url: &str) -> Result<(), String> {
    let url = base_url.trim();
    if url.is_empty() {
        return Err("中继地址为空".into());
    }
    let ws_url = format!("{}/socket", url.trim_end_matches('/'))
        .replace("https://", "wss://")
        .replace("http://", "ws://");
    stop();
    ENABLED.store(true, Ordering::SeqCst);
    let generation = GENERATION.fetch_add(0, Ordering::SeqCst);
    set_detail("正在连接公共中继…".to_string());
    std::thread::spawn(move || {
        let mut backoff = 2u64;
        while ENABLED.load(Ordering::SeqCst) && GENERATION.load(Ordering::SeqCst) == generation {
            match tungstenite::connect(&ws_url) {
                Ok((mut socket, _response)) => {
                    backoff = 2;
                    connected_slot().store(true, Ordering::SeqCst);
                    set_detail("公共中继已连接".to_string());
                    loop {
                        if !ENABLED.load(Ordering::SeqCst)
                            || GENERATION.load(Ordering::SeqCst) != generation
                        {
                            break;
                        }
                        match socket.read() {
                            Ok(tungstenite::Message::Text(text)) => {
                                if let Some(reply) = handle_envelope(&text) {
                                    let _ = socket.send(tungstenite::Message::Text(reply.into()));
                                }
                            }
                            Ok(tungstenite::Message::Binary(bytes)) => {
                                if let Ok(text) = String::from_utf8(bytes.to_vec()) {
                                    if let Some(reply) = handle_envelope(&text) {
                                        let _ = socket
                                            .send(tungstenite::Message::Text(reply.into()));
                                    }
                                }
                            }
                            Ok(tungstenite::Message::Close(_)) => break,
                            Ok(_) => continue,
                            Err(_) => break,
                        }
                    }
                    connected_slot().store(false, Ordering::SeqCst);
                }
                Err(error) => {
                    set_detail(format!("中继连接失败：{error}"));
                }
            }
            if !ENABLED.load(Ordering::SeqCst) || GENERATION.load(Ordering::SeqCst) != generation {
                break;
            }
            set_detail(format!("中继断开，{backoff} 秒后重试…"));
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
        connected_slot().store(false, Ordering::SeqCst);
    });
    Ok(())
}

pub fn stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    ENABLED.store(false, Ordering::SeqCst);
    connected_slot().store(false, Ordering::SeqCst);
    set_detail("已断开".to_string());
}

/// 处理一条中继信封：{id, method, path, headers, body(base64)}。
fn handle_envelope(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let id = value.get("id")?.as_str()?.to_string();
    let method = value
        .get("method")
        .and_then(|m| m.as_str())
        .unwrap_or("GET")
        .to_string();
    let path = value.get("path").and_then(|p| p.as_str())?.to_string();
    // 只允许转发到 companion 自己，避免中继被当成任意本地端口的跳板。
    if !path.starts_with("/companion/") {
        return Some(
            serde_json::json!({"id": id, "status": 403, "body": "", "headers": {}}).to_string(),
        );
    }
    let body = value
        .get("body")
        .and_then(|b| b.as_str())
        .and_then(|b| B64.decode(b).ok())
        .unwrap_or_default();
    let config = ledger::load_config();
    let port = crate::companion::status().port;
    let port = if port > 0 {
        port
    } else {
        config.companion_port
    };
    let url = format!("http://127.0.0.1:{port}{path}");
    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return Some(
                serde_json::json!({"id": id, "status": 502, "body": format!("{error}"), "headers": {}})
                    .to_string(),
            );
        }
    };
    let mut request = client.request(
        reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET),
        &url,
    );
    if let Some(headers) = value.get("headers").and_then(|h| h.as_object()) {
        for (key, item) in headers {
            if let Some(text) = item.as_str() {
                // 只透传配对协议自己的头，其余一律丢弃。
                if key.to_ascii_lowercase().starts_with("x-lt-") {
                    request = request.header(key, text);
                }
            }
        }
    }
    if !body.is_empty() {
        request = request.body(body);
    }
    match request.send() {
        Ok(response) => {
            let status = response.status().as_u16();
            let mut headers = serde_json::Map::new();
            for key in ["x-lt-res-nonce", "x-lt-res-enc", "content-type"] {
                if let Some(value) = response.headers().get(key) {
                    if let Ok(text) = value.to_str() {
                        headers.insert(key.to_string(), serde_json::Value::String(text.into()));
                    }
                }
            }
            let bytes = response.bytes().unwrap_or_default();
            let payload = serde_json::json!({
                "id": id,
                "status": status,
                "headers": headers,
                "body": B64.encode(&bytes),
            });
            Some(payload.to_string())
        }
        Err(error) => Some(
            serde_json::json!({
                "id": id,
                "status": 502,
                "headers": {},
                "body": B64.encode(error.to_string().as_bytes()),
            })
            .to_string(),
        ),
    }
}

