//! Mobile companion HTTP service.
//!
//! The phone is a remote control: it can read a snapshot, capture a todo/note,
//! run a todo and mark it failed. It never gets arbitrary shell access, and the
//! service only listens on localhost unless LAN mode is explicitly enabled.
//! Every request needs the pairing token from `~/.agent-ledger/companion.json`.

use crate::commands;
use crate::ledger;
use crate::paths;
use crate::projects;
use crate::todos;
use serde::Serialize;
use serde_json::json;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};

static RUNNING: AtomicBool = AtomicBool::new(false);
static PORT: AtomicU16 = AtomicU16::new(0);

const PWA_INDEX: &str = include_str!("../../../mobile/index.html");
const PWA_MANIFEST: &str = include_str!("../../../mobile/manifest.webmanifest");
const PWA_SW: &str = include_str!("../../../mobile/sw.js");
const PWA_ICON: &[u8] = include_bytes!("../../../mobile/icons/icon-128.png");
const PWA_FAVICON: &[u8] = include_bytes!("../../../mobile/favicon.ico");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    pub running: bool,
    pub port: u16,
    pub lan: bool,
    pub token: String,
    /// Reachable base URLs for the phone. Empty when the service is stopped.
    pub urls: Vec<String>,
}

fn server_slot() -> &'static Mutex<Option<std::sync::Arc<tiny_http::Server>>> {
    static SERVER: OnceLock<Mutex<Option<std::sync::Arc<tiny_http::Server>>>> = OnceLock::new();
    SERVER.get_or_init(|| Mutex::new(None))
}

fn app_slot() -> &'static OnceLock<tauri::AppHandle> {
    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    &APP
}

fn new_token() -> String {
    use std::hash::{BuildHasher, Hash, Hasher};
    let mut token = String::with_capacity(64);
    for round in 0..4u64 {
        let state = std::collections::hash_map::RandomState::new();
        let mut hasher = state.build_hasher();
        round.hash(&mut hasher);
        token.push_str(&format!("{:016x}", hasher.finish()));
    }
    token
}

/// Stable pairing token. It survives restarts so an already paired phone keeps
/// working; deleting `companion.json` revokes every device.
pub fn token() -> &'static str {
    static TOKEN: OnceLock<String> = OnceLock::new();
    TOKEN.get_or_init(|| {
        if let Ok(raw) = fs::read_to_string(paths::companion_file()) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(existing) = value.get("token").and_then(|v| v.as_str()) {
                    if !existing.trim().is_empty() {
                        return existing.to_string();
                    }
                }
            }
        }
        new_token()
    })
}

fn publish_pairing(port: u16, lan: bool) {
    let payload = json!({
        "token": token(),
        "port": port,
        "lan": lan,
        "version": env!("CARGO_PKG_VERSION"),
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = fs::write(paths::companion_file(), text);
    }
}

pub fn status() -> CompanionStatus {
    let running = RUNNING.load(Ordering::Relaxed);
    let port = PORT.load(Ordering::Relaxed);
    let lan = ledger::load_config().companion_lan;
    let mut urls = Vec::new();
    if running && port > 0 {
        urls.push(format!("http://127.0.0.1:{port}"));
        if lan {
            if let Some(ip) = lan_ipv4() {
                urls.push(format!("http://{ip}:{port}"));
            }
        }
    }
    CompanionStatus {
        running,
        port,
        lan,
        token: token().to_string(),
        urls,
    }
}

/// Primary LAN IPv4 address. Connecting a UDP socket sends no packets; it only
/// asks the OS which local interface would be used.
fn lan_ipv4() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:80").ok()?;
    match socket.local_addr().ok()? {
        std::net::SocketAddr::V4(addr) if !addr.ip().is_loopback() => {
            Some(addr.ip().to_string())
        }
        _ => None,
    }
}

pub fn start(app: tauri::AppHandle, preferred: u16, lan: bool) -> Result<u16, String> {
    if RUNNING.load(Ordering::Relaxed) {
        return Ok(PORT.load(Ordering::Relaxed));
    }
    let _ = app_slot().set(app);
    let host = if lan { "0.0.0.0" } else { "127.0.0.1" };
    let mut last_err = String::new();
    for port in preferred..preferred.saturating_add(4) {
        match tiny_http::Server::http((host, port)) {
            Ok(server) => {
                PORT.store(port, Ordering::Relaxed);
                RUNNING.store(true, Ordering::Relaxed);
                publish_pairing(port, lan);
                let server = std::sync::Arc::new(server);
                if let Ok(mut slot) = server_slot().lock() {
                    *slot = Some(server.clone());
                }
                std::thread::spawn(move || {
                    for request in server.incoming_requests() {
                        std::thread::spawn(move || handle(request));
                    }
                    RUNNING.store(false, Ordering::Relaxed);
                });
                return Ok(port);
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("启动手机伴侣服务失败：{last_err}"))
}

pub fn stop() {
    RUNNING.store(false, Ordering::Relaxed);
    if let Ok(mut slot) = server_slot().lock() {
        if let Some(server) = slot.take() {
            server.unblock();
        }
    }
}

fn header(request: &tiny_http::Request, name: &str) -> Option<String> {
    request
        .headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        if name == key {
            return Some(value.to_string());
        }
    }
    None
}

fn authorized(request: &tiny_http::Request, url: &str) -> bool {
    let expected = token();
    let bearer = header(request, "authorization")
        .map(|v| v.trim_start_matches("Bearer ").trim() == expected)
        .unwrap_or(false);
    let direct = header(request, "x-logtrace-token")
        .map(|v| v.trim() == expected)
        .unwrap_or(false);
    // EventSource cannot set headers, so pairing URLs may carry ?token=.
    let query = query_param(url, "token")
        .map(|v| v == expected)
        .unwrap_or(false);
    bearer || direct || query
}

fn add_cors<R>(response: &mut tiny_http::Response<R>)
where
    R: std::io::Read,
{
    for (name, value) in [
        ("access-control-allow-origin", "*"),
        ("access-control-allow-methods", "GET, POST, OPTIONS"),
        (
            "access-control-allow-headers",
            "authorization, content-type, x-logtrace-token",
        ),
    ] {
        if let Ok(header) = tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()) {
            let _ = response.add_header(header);
        }
    }
}

fn respond_json(request: tiny_http::Request, code: u16, value: serde_json::Value) {
    let body = value.to_string().into_bytes();
    let mut response = tiny_http::Response::from_data(body);
    response = response.with_status_code(tiny_http::StatusCode(code));
    if let Ok(header) = tiny_http::Header::from_bytes(&b"content-type"[..], &b"application/json"[..]) {
        let _ = response.add_header(header);
    }
    add_cors(&mut response);
    let _ = request.respond(response);
}

fn respond_empty(request: tiny_http::Request, code: u16) {
    let mut response = tiny_http::Response::empty(tiny_http::StatusCode(code));
    add_cors(&mut response);
    let _ = request.respond(response);
}

fn respond_bytes(request: tiny_http::Request, content_type: &str, body: Vec<u8>) {
    let mut response = tiny_http::Response::from_data(body);
    if let Ok(header) = tiny_http::Header::from_bytes(
        &b"content-type"[..],
        content_type.as_bytes(),
    ) {
        let _ = response.add_header(header);
    }
    if let Ok(header) = tiny_http::Header::from_bytes(
        &b"cache-control"[..],
        &b"no-cache"[..],
    ) {
        let _ = response.add_header(header);
    }
    let _ = request.respond(response);
}

fn handle(mut request: tiny_http::Request) {
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(&url).to_string();

    // Browser preflight for the PWA.
    if request.method() == &tiny_http::Method::Options {
        respond_empty(request, 204);
        return;
    }

    // The PWA shell is public; every data endpoint still requires the token.
    if request.method() == &tiny_http::Method::Get {
        match path.as_str() {
            "/" | "/index.html" | "/pair" => {
                respond_bytes(
                    request,
                    "text/html; charset=utf-8",
                    PWA_INDEX.as_bytes().to_vec(),
                );
                return;
            }
            "/manifest.webmanifest" => {
                respond_bytes(
                    request,
                    "application/manifest+json",
                    PWA_MANIFEST.as_bytes().to_vec(),
                );
                return;
            }
            "/sw.js" => {
                respond_bytes(
                    request,
                    "application/javascript",
                    PWA_SW.as_bytes().to_vec(),
                );
                return;
            }
            "/icons/icon-128.png" => {
                respond_bytes(request, "image/png", PWA_ICON.to_vec());
                return;
            }
            "/favicon.ico" => {
                respond_bytes(request, "image/x-icon", PWA_FAVICON.to_vec());
                return;
            }
            _ => {}
        }
    }

    if path == "/companion/v1/health" {
        respond_json(
            request,
            200,
            json!({
                "ok": true,
                "service": "logtrace-companion",
                "version": env!("CARGO_PKG_VERSION"),
                "lan": ledger::load_config().companion_lan,
            }),
        );
        return;
    }

    if !authorized(&request, &url) {
        respond_json(request, 401, json!({ "error": "missing or invalid pairing token" }));
        return;
    }

    let mut body = Vec::new();
    let _ = request.as_reader().read_to_end(&mut body);

    match (request.method().as_str(), path.as_str()) {
        ("GET", "/companion/v1/snapshot") => match commands::build_snapshot() {
            Ok(snapshot) => respond_json(
                request,
                200,
                serde_json::to_value(snapshot).unwrap_or_else(|_| json!({})),
            ),
            Err(e) => respond_json(request, 500, json!({ "error": e })),
        },
        ("POST", "/companion/v1/capture") => {
            let value = serde_json::from_slice::<serde_json::Value>(&body)
                .unwrap_or_else(|_| json!({}));
            let project_key = value
                .get("project_id")
                .or_else(|| value.get("projectId"))
                .or_else(|| value.get("project"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let kind = value.get("kind").and_then(|v| v.as_str()).unwrap_or("todo");
            let content = value.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if content.trim().is_empty() {
                respond_json(request, 400, json!({ "error": "content is required" }));
                return;
            }
            let project = projects::load_projects()
                .into_iter()
                .find(|p| p.id == project_key || p.name == project_key || p.alias == project_key);
            let Some(project) = project else {
                respond_json(request, 404, json!({ "error": "project not found" }));
                return;
            };
            let kind = if kind == "quick_note" { "quick_note" } else { "todo" };
            match ledger::append_quick_note(&project.name, kind, content.trim()) {
                Ok(entry) => respond_json(
                    request,
                    200,
                    serde_json::to_value(entry).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/run") => {
            let value = serde_json::from_slice::<serde_json::Value>(&body)
                .unwrap_or_else(|_| json!({}));
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, json!({ "error": "todo_id is required" }));
                return;
            }
            let Some(app) = app_slot().get().cloned() else {
                respond_json(request, 503, json!({ "error": "desktop is not ready" }));
                return;
            };
            match commands::run_todo_remote_agent(app, todo_id.to_string(), None) {
                Ok(message) => respond_json(request, 200, json!({ "ok": true, "message": message })),
                Err(e) => respond_json(request, 500, json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/stop") => {
            let value = serde_json::from_slice::<serde_json::Value>(&body)
                .unwrap_or_else(|_| json!({}));
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, json!({ "error": "todo_id is required" }));
                return;
            }
            match todos::update(todo_id, "failed", None) {
                Ok(()) => respond_json(
                    request,
                    200,
                    json!({ "ok": true, "message": "待办已标记为失败；系统终端里的进程请手动关闭" }),
                ),
                Err(e) => respond_json(request, 500, json!({ "error": e })),
            }
        }
        _ => respond_json(request, 404, json!({ "error": "not found", "path": path })),
    }
}
