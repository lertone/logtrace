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
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::WebSocket;

static ENABLED: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRelayStatus {
    pub url: String,
    pub connected: bool,
    /// 配置里是否明确启用了公共中继；老配置只有房间地址时也算启用。
    pub enabled: bool,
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
        enabled: config.relay_remote_enabled || !config.relay_remote_url.trim().is_empty(),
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

/// 已有地址是否已经位于当前中继前缀下（按路径边界匹配，避免
/// `https://host/relay` 误匹配 `https://host/relay-old/...`）。
fn under_base(existing: &str, base: &str) -> bool {
    existing == base
        || existing
            .strip_prefix(base)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// 计算已有房间地址在新中继前缀下的结果：已属于当前前缀则原样复用，
/// 否则保留 room/token 只迁移前缀（例如从 workers.dev 换成自有中继）。
/// 返回 `None` 表示没有可复用的旧地址。
fn migrated_room_url(base: &str, existing: &str) -> Option<(String, bool)> {
    let base = base.trim().trim_end_matches('/');
    let existing = existing.trim().trim_end_matches('/');
    if existing.is_empty() {
        return None;
    }
    if under_base(existing, base) {
        return Some((existing.to_string(), false));
    }
    let (room, token) = room_and_token(existing)?;
    Some((build_url(base, &room, &token), true))
}

/// 确保配置里有房间地址；没有就生成一个并保存。返回最终地址。
pub fn ensure_room(base: &str) -> Result<String, String> {
    let mut config = ledger::load_config();
    let base = base.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("中继地址为空".into());
    }
    let existing = config.relay_remote_url.trim().trim_end_matches('/').to_string();
    // 构建时漏注入 `LOGTRACE_RELAY_BASE` 会回退到已废弃的 workers.dev；此时
    // 不能把配置里已有的正确房间地址（自有服务器）反向迁移回 workers.dev，
    // 否则原本能用的公网地址会被覆盖成连不上的旧地址。
    let deprecated_fallback = crate::DEFAULT_RELAY_BASE.contains("workers.dev");
    if deprecated_fallback && !existing.is_empty() && !under_base(&existing, base) {
        return Ok(existing);
    }
    let (url, changed) = match migrated_room_url(base, &existing) {
        Some(result) => result,
        None => (build_url(base, &random_hex(8), &random_hex(16)), true),
    };
    if changed {
        config.relay_remote_url = url.clone();
        let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        std::fs::write(paths::config_file(), json)
            .map_err(|e| format!("保存中继地址失败：{e}"))?;
    }
    Ok(url)
}

/// 构建时注入的额外根证书（base64 的 PEM 文本）。
/// 官方安装包通过 `LOGTRACE_RELAY_CA_B64` 写入自建公共中继的私有 CA，
/// 公开仓库与源码里不保存服务器证书。
///
/// 兜底：本机构建若漏注入该变量，运行时再尝试读取工作区里 Android 预构建
/// 生成的那份 CA（`mobile-app/android/.../logtrace_ca.pem`，不入库，不存在时
/// 静默跳过），避免连接自有服务器时一直报 TLS 握手失败。
fn embedded_ca_pem() -> Option<String> {
    if let Some(raw) = option_env!("LOGTRACE_RELAY_CA_B64") {
        let raw = raw.trim();
        if !raw.is_empty() {
            if let Ok(bytes) = B64.decode(raw) {
                if let Ok(text) = String::from_utf8(bytes) {
                    return Some(text);
                }
            }
        }
    }
    for candidate in [
        std::env::var("LOGTRACE_RELAY_CA_FILE").ok(),
        std::env::current_exe().ok().and_then(|exe| {
            // 开发构建（target/debug 或 target/release）：向上找到仓库根目录。
            exe.ancestors()
                .find(|dir| dir.join("mobile-app").is_dir() || dir.join("agent-workbench").is_dir())
                .map(|root| {
                    root.join("mobile-app/android/app/src/main/res/raw/logtrace_ca.pem")
                        .to_string_lossy()
                        .into_owned()
                })
        }),
    ]
    .into_iter()
    .flatten()
    {
        let path = candidate.trim();
        if path.is_empty() {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(path) {
            if text.contains("BEGIN CERTIFICATE") {
                return Some(text);
            }
        }
    }
    None
}

fn add_pem_certs(roots: &mut rustls::RootCertStore, pem: &str) -> Result<(), String> {
    let mut added = 0usize;
    let mut current = String::new();
    let mut inside = false;
    for line in pem.lines() {
        let line = line.trim();
        if line == "-----BEGIN CERTIFICATE-----" {
            inside = true;
            current.clear();
            continue;
        }
        if line == "-----END CERTIFICATE-----" {
            if inside {
                let der = B64
                    .decode(current.as_bytes())
                    .map_err(|e| format!("解析中继 CA 失败：{e}"))?;
                roots
                    .add(rustls::pki_types::CertificateDer::from(der))
                    .map_err(|e| format!("加载中继 CA 失败：{e}"))?;
                added += 1;
            }
            inside = false;
            continue;
        }
        if inside {
            current.push_str(line);
        }
    }
    if added == 0 {
        return Err("中继 CA 内容为空".into());
    }
    Ok(())
}

fn tls_config() -> Result<rustls::ClientConfig, String> {
    let mut roots = rustls::RootCertStore::empty();
    let native = rustls_native_certs::load_native_certs();
    roots.add_parsable_certificates(native.certs);
    if let Some(pem) = embedded_ca_pem() {
        add_pem_certs(&mut roots, &pem)?;
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化中继 TLS 失败：{e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(config)
}

/// 把 WebSocket 建连错误转成可读提示：HTTP 404 通常是中继路径前缀不对，
/// 之前统一写成「TLS 握手失败」会掩盖真正原因。
fn describe_ws_error(error: &tungstenite::Error) -> String {
    match error {
        tungstenite::Error::Http(response) => {
            let code = response.status().as_u16();
            let hint = if code == 404 {
                "（中继地址路径不正确，请检查公共中继地址是否包含完整路径前缀）"
            } else {
                ""
            };
            format!("中继握手失败：HTTP {code}{hint}")
        }
        tungstenite::Error::Url(error) => format!("中继地址无效：{error}"),
        other => format!("中继 TLS 握手失败：{other}"),
    }
}

/// 中继读循环的轮询间隔：底层连接设了读超时，超时醒来后检查是否该发心跳或重连。
const RELAY_POLL: Duration = Duration::from_secs(5);
/// 多久没有收到任何帧（含 Pong）就判定连接已失效。
const RELAY_IDLE_LIMIT: Duration = Duration::from_secs(70);
/// 心跳 Ping 间隔。
const RELAY_PING_EVERY: Duration = Duration::from_secs(25);

/// 给底层 TCP 连接设置读超时，避免半开连接让读线程永远阻塞。
fn set_relay_read_timeout(socket: &mut WebSocket<MaybeTlsStream<TcpStream>>) {
    match socket.get_mut() {
        MaybeTlsStream::Plain(stream) => {
            let _ = stream.set_read_timeout(Some(RELAY_POLL));
        }
        MaybeTlsStream::Rustls(stream) => {
            let _ = stream.get_mut().set_read_timeout(Some(RELAY_POLL));
        }
        _ => {}
    }
}

/// 连接公共中继 WebSocket。`wss://` 使用系统根证书 + 构建时注入的私有 CA，
/// 这样连接自建 IP 证书服务器时不需要用户手动信任证书。
fn connect_relay(ws_url: &str) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, String> {
    if !ws_url.starts_with("wss://") {
        let (mut socket, _) = tungstenite::connect(ws_url).map_err(|e| describe_ws_error(&e))?;
        set_relay_read_timeout(&mut socket);
        return Ok(socket);
    }
    let request = ws_url
        .into_client_request()
        .map_err(|e| format!("中继地址无效：{e}"))?;
    let uri = request.uri();
    let host = uri
        .host()
        .ok_or_else(|| "中继地址缺少主机名".to_string())?;
    let port = uri.port_u16().unwrap_or(443);
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("解析中继地址失败：{e}"))?;
    let mut last_error = String::new();
    let mut stream = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, Duration::from_secs(10)) {
            Ok(socket) => {
                stream = Some(socket);
                break;
            }
            Err(error) => last_error = error.to_string(),
        }
    }
    let stream = stream.ok_or_else(|| format!("连接中继失败：{last_error}"))?;
    let _ = stream.set_nodelay(true);
    let config = tls_config()?;
    let (mut socket, _) = tungstenite::client_tls_with_config(
        request,
        stream,
        None,
        Some(tungstenite::Connector::Rustls(Arc::new(config))),
    )
    .map_err(|error| match error {
        tungstenite::handshake::HandshakeError::Failure(err) => describe_ws_error(&err),
        other => format!("中继 TLS 握手失败：{other}"),
    })?;
    set_relay_read_timeout(&mut socket);
    Ok(socket)
}

/// 读循环里的单次读取结果：超时只是醒来检查心跳，其余错误交给外层重连。
fn is_timeout_error(error: &tungstenite::Error) -> bool {
    matches!(
        error,
        tungstenite::Error::Io(io_error)
            if matches!(
                io_error.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
            )
    )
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
            match connect_relay(&ws_url) {
                Ok(mut socket) => {
                    backoff = 2;
                    connected_slot().store(true, Ordering::SeqCst);
                    set_detail("公共中继已连接".to_string());
                    let mut last_seen = Instant::now();
                    let mut last_ping = Instant::now();
                    loop {
                        if !ENABLED.load(Ordering::SeqCst)
                            || GENERATION.load(Ordering::SeqCst) != generation
                        {
                            break;
                        }
                        match socket.read() {
                            Ok(tungstenite::Message::Text(text)) => {
                                last_seen = Instant::now();
                                if let Some(reply) = handle_envelope(&text) {
                                    let _ = socket.send(tungstenite::Message::Text(reply.into()));
                                }
                            }
                            Ok(tungstenite::Message::Binary(bytes)) => {
                                last_seen = Instant::now();
                                if let Ok(text) = String::from_utf8(bytes.to_vec()) {
                                    if let Some(reply) = handle_envelope(&text) {
                                        let _ = socket
                                            .send(tungstenite::Message::Text(reply.into()));
                                    }
                                }
                            }
                            Ok(tungstenite::Message::Ping(_)) => {
                                last_seen = Instant::now();
                            }
                            Ok(tungstenite::Message::Pong(_)) => {
                                last_seen = Instant::now();
                            }
                            Ok(tungstenite::Message::Close(_)) => break,
                            Ok(_) => continue,
                            Err(error) if is_timeout_error(&error) => {
                                // 读超时只是醒来检查心跳；真正失效靠下面空闲判定。
                            }
                            Err(_) => break,
                        }
                        // 心跳：定时 Ping，长时间收不到任何帧说明连接已被网络静默掐断，主动重连。
                        if last_ping.elapsed() >= RELAY_PING_EVERY {
                            last_ping = Instant::now();
                            if socket.send(tungstenite::Message::Ping(Vec::new().into())).is_err() {
                                break;
                            }
                        }
                        if last_seen.elapsed() >= RELAY_IDLE_LIMIT {
                            break;
                        }
                    }
                    connected_slot().store(false, Ordering::SeqCst);
                    if !ENABLED.load(Ordering::SeqCst)
                        || GENERATION.load(Ordering::SeqCst) != generation
                    {
                        break;
                    }
                    set_detail(format!("中继断开，{backoff} 秒后重试…"));
                }
                Err(error) => {
                    // 把具体失败原因留在状态里，设置页能直接看到是 DNS、TCP、TLS
                    // 还是中继路径（HTTP 404）出错，而不是只有“重试中”。
                    connected_slot().store(false, Ordering::SeqCst);
                    set_detail(format!("中继连接失败：{error}；{backoff} 秒后重试…"));
                }
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_url_keeps_relay_path_prefix() {
        assert_eq!(
            build_url("https://relay.example:8443/relay/", "room01", "tok01"),
            "https://relay.example:8443/relay/v1/room/room01/tok01"
        );
    }

    #[test]
    fn migrates_legacy_room_url_preserving_room_and_token() {
        let legacy = "https://logtrace-relay.logtrace-app.workers.dev/v1/room/6bd71601070831a2/58a2ac09";
        let (url, changed) =
            migrated_room_url("https://relay.example:8443/relay", legacy).unwrap();
        assert!(changed);
        assert_eq!(
            url,
            "https://relay.example:8443/relay/v1/room/6bd71601070831a2/58a2ac09"
        );
    }

    #[test]
    fn keeps_room_url_already_under_base() {
        let current = "https://relay.example:8443/relay/v1/room/room01/tok01";
        let (url, changed) =
            migrated_room_url("https://relay.example:8443/relay/", current).unwrap();
        assert!(!changed);
        assert_eq!(url, current);
    }

    #[test]
    fn path_boundary_is_respected_when_matching_base() {
        let other = "https://relay.example:8443/relay-old/v1/room/room01/tok01";
        let (url, changed) =
            migrated_room_url("https://relay.example:8443/relay", other).unwrap();
        assert!(changed);
        assert_eq!(url, "https://relay.example:8443/relay/v1/room/room01/tok01");
        assert!(migrated_room_url("https://relay.example:8443/relay", "").is_none());
    }

    #[test]
    fn http_404_is_reported_as_path_hint_not_tls_failure() {
        let response = tungstenite::http::Response::builder()
            .status(404)
            .body(None)
            .unwrap();
        let message = describe_ws_error(&tungstenite::Error::Http(response));
        assert!(message.contains("HTTP 404"));
        assert!(message.contains("路径"));
        assert!(!message.contains("TLS"));
    }
}

