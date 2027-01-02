//! Mobile companion HTTP service (protocol v2).
//!
//! Each paired phone owns a random 32-byte secret. Requests are signed with
//! HMAC-SHA256 and bodies are AES-256-GCM encrypted with a key derived from
//! that secret, so a Wi-Fi sniffer or a relay operator only sees opaque bytes.
//! Devices expire, can be revoked individually, and can be rotated from the
//! desktop settings page. There is no global token any more.

use crate::commands;
use crate::ledger;
use crate::paths;
use crate::projects;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use qrcode::{render::svg, EcLevel, QrCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

static RUNNING: AtomicBool = AtomicBool::new(false);
static PORT: AtomicU16 = AtomicU16::new(0);
static ACTIVE_REQUESTS: AtomicUsize = AtomicUsize::new(0);

/// 变更信号：写操作成功后版本号 +1 并唤醒所有等待者。长轮询不再靠
/// sleep 轮询版本号，桌面一变，正在等待的手机请求会立刻返回。
struct ChangeSignal {
    revision: Mutex<u64>,
    cv: Condvar,
}

fn change_signal() -> &'static ChangeSignal {
    static SIGNAL: OnceLock<ChangeSignal> = OnceLock::new();
    SIGNAL.get_or_init(|| ChangeSignal {
        revision: Mutex::new(1),
        cv: Condvar::new(),
    })
}

fn inbox_dir() -> std::path::PathBuf {
    let dir = crate::paths::ledger_home().join("inbox");
    let _ = fs::create_dir_all(&dir);
    dir
}

/// 单个附件上限，与手机端上传提示保持一致。
const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;
/// 手机可拉取的产物上限。
const MAX_DOWNLOAD_BYTES: u64 = 15 * 1024 * 1024;
/// 高速传输票据有效期：票据只用于一次直连上传/下载。
const FILE_TICKET_TTL_MS: i64 = 60_000;

#[derive(Clone)]
enum FileTicketKind {
    Upload { target: std::path::PathBuf, name: String },
    Download { path: std::path::PathBuf },
}

#[derive(Clone)]
struct FileTicket {
    kind: FileTicketKind,
    expires_at: i64,
    #[allow(dead_code)]
    device_id: String,
}

fn file_tickets() -> &'static Mutex<HashMap<String, FileTicket>> {
    static TICKETS: OnceLock<Mutex<HashMap<String, FileTicket>>> = OnceLock::new();
    TICKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn issue_file_ticket(device_id: &str, kind: FileTicketKind) -> String {
    let mut buf = [0u8; 16];
    let _ = getrandom::getrandom(&mut buf);
    let ticket = buf.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let mut map = file_tickets().lock().unwrap_or_else(|e| e.into_inner());
    let now = now_ms();
    map.retain(|_, item| item.expires_at > now);
    map.insert(
        ticket.clone(),
        FileTicket {
            kind,
            expires_at: now + FILE_TICKET_TTL_MS,
            device_id: device_id.to_string(),
        },
    );
    ticket
}

fn take_file_ticket(ticket: &str, want_upload: bool) -> Option<FileTicket> {
    let mut map = file_tickets().lock().unwrap_or_else(|e| e.into_inner());
    let now = now_ms();
    map.retain(|_, item| item.expires_at > now);
    let matches_kind = match map.get(ticket) {
        Some(item) => matches!(
            (&item.kind, want_upload),
            (FileTicketKind::Upload { .. }, true) | (FileTicketKind::Download { .. }, false)
        ),
        None => false,
    };
    if !matches_kind {
        return None;
    }
    map.remove(ticket)
}

/// 从 URL 里读取查询参数（票据只用十六进制，无需百分号解码）。
fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split('?').nth(1)?;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        if name == key {
            return Some(value.to_string());
        }
    }
    None
}

/// 当前电脑可直接直连的局域网地址（供手机端高速传输文件，绕过中继）。
fn direct_urls() -> Vec<String> {
    let mut out = Vec::new();
    for url in status().urls {
        let lower = url.to_lowercase();
        if lower.contains("127.0.0.1") || lower.contains("localhost") {
            continue;
        }
        if !out.contains(&url) {
            out.push(url);
        }
    }
    out
}

/// 直连下载：凭一次性票据直接流出文件字节，不走 base64 / JSON。
fn handle_raw_download(request: tiny_http::Request, url: &str) {
    let Some(ticket) = query_param(url, "ticket") else {
        respond_json(request, 400, None, json!({ "error": "ticket is required" }));
        return;
    };
    let Some(entry) = take_file_ticket(&ticket, false) else {
        respond_json(request, 403, None, json!({ "error": "ticket expired" }));
        return;
    };
    let FileTicketKind::Download { path } = entry.kind else {
        return;
    };
    let Ok(file) = fs::File::open(&path) else {
        respond_json(request, 404, None, json!({ "error": "file not found" }));
        return;
    };
    let mut response = tiny_http::Response::from_file(file);
    if let Ok(header) = tiny_http::Header::from_bytes("content-type", "application/octet-stream") {
        let _ = response.add_header(header);
    }
    if let Ok(header) = tiny_http::Header::from_bytes("cache-control", "no-store") {
        let _ = response.add_header(header);
    }
    let _ = request.respond(response);
}

/// 直连上传：凭一次性票据把请求体原样流式写入 inbox，不再经过 base64 与 JS 加密。
fn handle_raw_upload(mut request: tiny_http::Request, url: &str) {
    let Some(ticket) = query_param(url, "ticket") else {
        respond_json(request, 400, None, json!({ "error": "ticket is required" }));
        return;
    };
    let Some(entry) = take_file_ticket(&ticket, true) else {
        respond_json(request, 403, None, json!({ "error": "ticket expired" }));
        return;
    };
    let FileTicketKind::Upload { target, name } = entry.kind else {
        return;
    };
    if header(&request, "content-length")
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|length| length > MAX_UPLOAD_BYTES as u64)
    {
        respond_json(
            request,
            413,
            None,
            json!({ "error": format!("单个附件最大 {}MB，更大的文件请在电脑端添加", MAX_UPLOAD_BYTES / 1024 / 1024) }),
        );
        return;
    }
    let mut file = match fs::File::create(&target) {
        Ok(file) => file,
        Err(e) => {
            respond_json(request, 500, None, json!({ "error": format!("保存附件失败：{e}") }));
            return;
        }
    };
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0usize;
    let mut failed = false;
    {
        let mut reader = request.as_reader().take(MAX_UPLOAD_BYTES as u64 + 1);
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    total += n;
                    if total > MAX_UPLOAD_BYTES || file.write_all(&buf[..n]).is_err() {
                        failed = true;
                        break;
                    }
                }
                Err(_) => {
                    failed = true;
                    break;
                }
            }
        }
    }
    drop(file);
    if failed {
        let _ = fs::remove_file(&target);
        let message = if total > MAX_UPLOAD_BYTES {
            format!("单个附件最大 {}MB，更大的文件请在电脑端添加", MAX_UPLOAD_BYTES / 1024 / 1024)
        } else {
            "上传中断".to_string()
        };
        respond_json(request, if total > MAX_UPLOAD_BYTES { 413 } else { 400 }, None, json!({ "error": message }));
        return;
    }
    respond_json(
        request,
        200,
        None,
        json!({
            "ok": true,
            "path": target.to_string_lossy(),
            "name": name,
            "size": total,
        }),
    );
}

/// 手机上传的附件只允许落在 inbox，或已登记项目目录内；
/// 防止设备端借对话读取任意系统文件。
fn allowed_local_path(raw: &str) -> bool {
    let Ok(path) = fs::canonicalize(raw) else {
        return false;
    };
    if !path.is_file() {
        return false;
    }
    let inbox = fs::canonicalize(inbox_dir()).unwrap_or_else(|_| inbox_dir());
    if path.starts_with(&inbox) {
        return true;
    }
    // 账本是 Agent 常引用的产物，允许手机打开/下载；凭据和密钥类文件
    // （companion.json、gateway.token、relay/ 等）不在白名单内。
    let home = crate::paths::ledger_home();
    let home = fs::canonicalize(&home).unwrap_or(home);
    if let Ok(rel) = path.strip_prefix(&home) {
        let head = rel
            .components()
            .next()
            .and_then(|part| part.as_os_str().to_str())
            .unwrap_or("");
        if matches!(
            head,
            "ledger.jsonl" | "llm-calls.jsonl" | "attachments" | "proposals" | "agents" | "personas"
        ) || head.starts_with("ledger.jsonl.")
        {
            return true;
        }
    }
    if crate::projects::load_projects().iter().any(|project| {
        fs::canonicalize(&project.path)
            .map(|root| path.starts_with(root))
            .unwrap_or(false)
    }) {
        return true;
    }
    // Agent 会话自己的工作目录也是合法产物来源：很多 CLI（Kimi/Claude 等）
    // 直接在用户主目录或临时目录里产出文件，这些目录往往没登记成项目。
    session_cwd_allows(&path)
}

/// 会话工作目录里仍然要挡住的敏感路径：隐藏目录、系统目录与凭据文件。
fn session_relative_blocked(path: &std::path::Path, root: &std::path::Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else {
        return true;
    };
    let Some(first) = rel.components().next() else {
        return true;
    };
    let first = first.as_os_str().to_string_lossy().to_lowercase();
    if first.starts_with('.') {
        return true;
    }
    if matches!(
        first.as_str(),
        "appdata"
            | "application data"
            | "node_modules"
            | "windows"
            | "program files"
            | "program files (x86)"
            | "$recycle.bin"
            | "system volume information"
    ) {
        return true;
    }
    let text = path.to_string_lossy().replace('/', "\\").to_lowercase();
    if [
        "\\.ssh\\",
        "\\.aws\\",
        "\\.gnupg\\",
        "\\.agent-ledger\\",
        "\\.git\\",
        "\\node_modules\\",
        "\\appdata\\local\\microsoft\\",
        "\\appdata\\local\\google\\",
    ]
    .iter()
    .any(|needle| text.contains(needle))
    {
        return true;
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(
        name.as_str(),
        "companion.json"
            | "gateway.token"
            | "ntuser.dat"
            | "ntuser.ini"
            | ".env"
            | "id_rsa"
            | "id_ed25519"
            | "credentials.json"
    )
}

/// 只用扫描缓存里的会话工作目录判断，避免在请求线程里触发整盘重扫。
fn session_cwd_allows(path: &std::path::Path) -> bool {
    for session in crate::sessions::scan_fast() {
        let cwd = session.cwd.trim();
        if cwd.is_empty() {
            continue;
        }
        let Ok(root) = fs::canonicalize(cwd) else {
            continue;
        };
        if path.starts_with(&root) && !session_relative_blocked(path, &root) {
            return true;
        }
    }
    false
}

fn bump_revision() {
    let signal = change_signal();
    let mut revision = signal.revision.lock().unwrap_or_else(|e| e.into_inner());
    *revision = revision.wrapping_add(1);
    signal.cv.notify_all();
}

/// 桌面侧（Agent 回写、待办状态、速记删除）也需要唤醒手机长轮询。
/// 只推进版本号，不暴露任何数据。
pub(crate) fn notify_change() {
    bump_revision();
}

fn current_revision() -> u64 {
    let signal = change_signal();
    *signal.revision.lock().unwrap_or_else(|e| e.into_inner())
}

const MAX_BODY: usize = 2 * 1024 * 1024;
/// 长轮询本身不做事，只占一个等待线程；并发上限留出余量给普通请求。
const MAX_ACTIVE_REQUESTS: usize = 48;
/// 事件等待者的独立上限，避免多台手机把工作线程占满。
const MAX_EVENT_WAITERS: usize = 8;
/// 单次长轮询的最长等待时间；到期返回 changed=false，客户端重新挂起。
const EVENT_WAIT_SECS: u64 = 10;
static EVENT_WAITERS: AtomicUsize = AtomicUsize::new(0);

/// 事件等待者名额；超出时立即返回「无变化」，让客户端稍后重试。
struct EventWaiter;

impl EventWaiter {
    fn enter() -> Option<Self> {
        let previous = EVENT_WAITERS.fetch_add(1, Ordering::SeqCst);
        if previous >= MAX_EVENT_WAITERS {
            EVENT_WAITERS.fetch_sub(1, Ordering::SeqCst);
            None
        } else {
            Some(Self)
        }
    }
}

impl Drop for EventWaiter {
    fn drop(&mut self) {
        EVENT_WAITERS.fetch_sub(1, Ordering::SeqCst);
    }
}
const CLOCK_SKEW_MS: i64 = 5 * 60 * 1000;
/// A newly generated QR code can be scanned for thirty minutes. The secret is
/// one-time and only becomes a 30-day session after the phone proves it.
const PAIR_TTL_MS: i64 = 30 * 60 * 1000;
/// A paired device stays valid for 30 days and renews while it is used.
const SESSION_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const RENEW_WINDOW_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const FAIL_WINDOW_MS: i64 = 60 * 1000;
const MAX_FAILS_PER_WINDOW: u32 = 20;
/// Relay traffic reaches the desktop through a local SSH tunnel, so every
/// remote device shares 127.0.0.1. Keep that bucket much looser or one revoked
/// phone would lock out all the others.
const MAX_FAILS_LOOPBACK: u32 = 120;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionStatus {
    pub running: bool,
    pub port: u16,
    pub lan: bool,
    /// Reachable base URLs for the phone. Empty when the service is stopped.
    pub urls: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub last_seen_at: i64,
    pub revoked: bool,
    pub paired: bool,
    pub scopes: Vec<String>,
    /// Last remote address seen for this device, used by Settings to show
    /// whether the current link is LAN or a loopback tunnel (USB/relay).
    #[serde(default)]
    pub last_peer: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub device_id: String,
    pub device_name: String,
    pub secret: String,
    pub expires_at: i64,
    pub urls: Vec<String>,
    /// JSON payload encoded in the QR code. It contains the one-time secret.
    pub qr_payload: String,
    pub qr_svg: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    #[serde(default)]
    name: String,
    secret: String,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    expires_at: i64,
    #[serde(default)]
    last_seen_at: i64,
    #[serde(default)]
    revoked: bool,
    #[serde(default)]
    paired: bool,
    #[serde(default = "default_scopes")]
    scopes: Vec<String>,
    /// Last address that authenticated as this device. Loopback means the
    /// request came through USB (`adb reverse`) or the SSH relay.
    #[serde(default)]
    last_peer: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DeviceStore {
    #[serde(default)]
    devices: Vec<Device>,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    lan: bool,
}

fn default_scopes() -> Vec<String> {
    ["read", "capture", "run", "manage"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

struct Auth {
    secret: Vec<u8>,
    nonce: String,
    scopes: Vec<String>,
    device_id: String,
}

impl Auth {
    fn allows(&self, scope: &str) -> bool {
        self.scopes.is_empty()
            || self
                .scopes
                .iter()
                .any(|item| item == "all" || item == scope)
    }
}

fn server_slot() -> &'static Mutex<Option<std::sync::Arc<tiny_http::Server>>> {
    static SERVER: OnceLock<Mutex<Option<std::sync::Arc<tiny_http::Server>>>> = OnceLock::new();
    SERVER.get_or_init(|| Mutex::new(None))
}

fn app_slot() -> &'static OnceLock<tauri::AppHandle> {
    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    &APP
}

fn store_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buffer = [0u8; N];
    getrandom::getrandom(&mut buffer).map_err(|e| format!("生成随机数失败：{e}"))?;
    Ok(buffer)
}

fn random_secret() -> Result<String, String> {
    Ok(B64.encode(random_bytes::<32>()?))
}

const KEYRING_SERVICE: &str = "com.agentledger.workbench";

fn secret_entry(id: &str) -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, &format!("companion-{id}")).ok()
}

/// 设备密钥写入系统钥匙串；失败时返回 false，由调用方决定是否回退明文。
fn store_secret(id: &str, secret: &str) -> bool {
    secret_entry(id)
        .map(|entry| entry.set_password(secret).is_ok())
        .unwrap_or(false)
}

fn load_secret(id: &str) -> Option<String> {
    secret_entry(id)
        .and_then(|entry| entry.get_password().ok())
        .filter(|value| !value.is_empty())
}

fn device_secret(device: &Device) -> Option<Vec<u8>> {
    let raw = if device.secret.is_empty() {
        load_secret(&device.id)?
    } else {
        device.secret.clone()
    };
    B64.decode(&raw).ok()
}

/// 启动时把旧版本留下的明文密钥迁移进钥匙串；钥匙串不可用时保持原样，
/// 只依赖文件权限保护。
fn migrate_device_secrets() {
    let Ok(_guard) = store_lock().lock() else {
        return;
    };
    let mut store = load_store_unlocked();
    let mut changed = false;
    for device in &mut store.devices {
        if !device.secret.is_empty() && store_secret(&device.id, &device.secret) {
            device.secret.clear();
            changed = true;
        }
    }
    if changed {
        let _ = save_store_unlocked(&store);
    }
}

fn load_store_unlocked() -> DeviceStore {
    let Ok(raw) = fs::read_to_string(paths::companion_file()) else {
        return DeviceStore::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_store_unlocked(store: &DeviceStore) -> Result<(), String> {
    // 密钥优先写入系统钥匙串，JSON 里只留空字符串；钥匙串不可用时回退明文，
    // 并通过 Unix 0600 权限限制可读范围。
    let mut persisted = store.clone();
    for device in &mut persisted.devices {
        if !device.secret.is_empty() && store_secret(&device.id, &device.secret) {
            device.secret.clear();
        }
    }
    let text = serde_json::to_string_pretty(&persisted).map_err(|e| e.to_string())?;
    let target = paths::companion_file();
    let tmp = target.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入配对信息失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, &target).map_err(|e| format!("保存配对信息失败：{e}"))
}

fn remember_endpoint(port: u16, lan: bool) {
    let Ok(_guard) = store_lock().lock() else {
        return;
    };
    let mut store = load_store_unlocked();
    store.port = port;
    store.lan = lan;
    let _ = save_store_unlocked(&store);
}

fn device_views(store: DeviceStore) -> Vec<DeviceView> {
    let mut list: Vec<DeviceView> = store
        .devices
        .into_iter()
        .map(|device| DeviceView {
            id: device.id,
            name: device.name,
            created_at: device.created_at,
            expires_at: device.expires_at,
            last_seen_at: device.last_seen_at,
            revoked: device.revoked,
            paired: device.paired,
            scopes: device.scopes,
            last_peer: device.last_peer,
        })
        .collect();
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    list
}

/// Every device currently stored on this desktop. Revoked entries from older
/// versions are pruned on read so the settings page never shows a graveyard.
pub fn devices() -> Vec<DeviceView> {
    let Ok(_guard) = store_lock().lock() else {
        return device_views(load_store_unlocked());
    };
    let mut store = load_store_unlocked();
    let before = store.devices.len();
    let now = now_ms();
    // Revoked entries are deleted; expired "pending scan" QRs disappear too so
    // the list never accumulates stale codes.
    store
        .devices
        .retain(|device| !device.revoked && (device.paired || now <= device.expires_at));
    if store.devices.len() != before {
        let _ = save_store_unlocked(&store);
    }
    device_views(store)
}

/// 生成公网二维码时按需建房并连接公共中继。首次启动不会自动建房，也不会
/// 主动连任何外部中继；只有用户点击「生成公网配对二维码」才在这里显式开启。
fn ensure_public_relay(mode: Option<&str>) -> Result<(), String> {
    let public_only = matches!(
        mode.unwrap_or("auto").trim().to_ascii_lowercase().as_str(),
        "public" | "remote"
    );
    if !public_only {
        return Ok(());
    }
    let mut config = ledger::load_config();
    let custom = config.relay_remote_base.trim();
    let base = if custom.is_empty() {
        crate::DEFAULT_RELAY_BASE.to_string()
    } else {
        custom.trim_end_matches('/').to_string()
    };
    if base.is_empty() {
        return Ok(());
    }
    if config.relay_remote_url.trim().is_empty() || !config.relay_remote_enabled {
        if !config.relay_remote_enabled {
            config.relay_remote_enabled = true;
            let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
            std::fs::write(paths::config_file(), json)
                .map_err(|e| format!("保存配置失败：{e}"))?;
        }
        let url = crate::relay_remote::ensure_room(&base)?;
        crate::relay_remote::start(&url)?;
    }
    Ok(())
}

/// 根据二维码线路过滤地址：
/// - `lan`：只包含局域网地址（强制走同一 Wi-Fi，不混入中继）；
/// - `public`：只包含公网可达地址（公共中继优先，其次自建中继与组网），
///   不包含局域网，避免手机在同一个 Wi-Fi 下又偷偷走回局域网；
/// - 其他 / `auto`：保持 局域网 → 组网 → 自建中继 → 公共中继 的顺序。
fn pairing_urls(mode: Option<&str>) -> Vec<String> {
    let config = ledger::load_config();
    let mode = mode.unwrap_or("auto").trim().to_ascii_lowercase();
    let lan_only = mode == "lan";
    let public_only = mode == "public" || mode == "remote";
    let mesh = config.mesh_url.trim().trim_end_matches('/').to_string();
    let relay = config.relay_public_url.trim().trim_end_matches('/').to_string();
    let remote = config.relay_remote_url.trim().trim_end_matches('/').to_string();
    let mut urls = Vec::new();
    if !public_only {
        // LAN first: on the same Wi-Fi it is the fastest and never touches a relay.
        for url in status().urls {
            let local = url.contains("127.0.0.1") || url.contains("localhost");
            if !local && !urls.contains(&url) {
                urls.push(url);
            }
        }
    }
    if public_only {
        // 公共中继：手机不在同一局域网时，用这个地址经中继转发。
        // 请求体已经端到端加密，中继只看到密文。
        if !remote.is_empty() {
            urls.push(remote);
        }
        if config.relay_enabled && !relay.is_empty() && !urls.contains(&relay) {
            urls.push(relay);
        }
        if !mesh.is_empty() && !urls.contains(&mesh) {
            urls.push(mesh);
        }
        return urls;
    }
    if lan_only {
        return urls;
    }
    // Private mesh (Tailscale/WireGuard) works remotely without a relay.
    if !mesh.is_empty() && !urls.contains(&mesh) {
        urls.push(mesh);
    }
    if config.relay_enabled && !relay.is_empty() && !urls.contains(&relay) {
        urls.push(relay);
    }
    if !remote.is_empty() && !urls.contains(&remote) {
        urls.push(remote);
    }
    urls
}

fn empty_pairing_message(mode: Option<&str>) -> String {
    match mode.unwrap_or("auto").trim().to_ascii_lowercase().as_str() {
        "lan" => {
            "没有可用的局域网地址：请先开启「允许局域网访问」并放行防火墙，再生成局域网二维码".into()
        }
        "public" | "remote" => {
            "公共中继还没有可用地址：请确认伴侣已启动并已连接公共中继，再生成公网二维码".into()
        }
        _ => "伴侣没有可供手机访问的地址：请开启局域网访问，或先配置公网中转".into(),
    }
}

fn qr_svg(text: &str) -> Result<String, String> {
    // The payload contains two URLs and a 32-byte secret; low error correction
    // keeps the module count (and therefore the on-screen density) down. The
    // SVG is scaled to the white box by `.pairing-qr svg` in the web UI.
    let code = QrCode::with_error_correction_level(text.as_bytes(), EcLevel::L)
        .map_err(|e| format!("生成二维码失败：{e}"))?;
    Ok(code
        .render::<svg::Color>()
        .min_dimensions(320, 320)
        .quiet_zone(true)
        .build())
}

fn build_pairing_info(
    device_id: String,
    device_name: String,
    secret: String,
    expires_at: i64,
    urls: Vec<String>,
) -> Result<PairingInfo, String> {
    let payload = json!({
        "v": 2,
        "urls": urls,
        "deviceId": device_id,
        "secret": secret,
        "name": device_name,
        "expiresAt": expires_at,
    });
    let qr_payload = payload.to_string();
    let qr_svg = qr_svg(&qr_payload)?;
    Ok(PairingInfo {
        device_id,
        device_name,
        secret,
        expires_at,
        urls,
        qr_payload,
        qr_svg,
    })
}

/// Create (or re-create) a phone pairing and return the QR payload. The secret
/// is only valid for ten minutes until the phone proves possession, after
/// which the device credential lives for 30 sliding days.
pub fn create_pairing(
    name: Option<String>,
    scopes: Option<Vec<String>>,
    mode: Option<String>,
) -> Result<PairingInfo, String> {
    if !RUNNING.load(Ordering::Relaxed) {
        return Err("手机伴侣没有运行：请先启用伴侣并保存（或点击保存并重启伴侣）".into());
    }
    ensure_public_relay(mode.as_deref())?;
    let urls = pairing_urls(mode.as_deref());
    if urls.is_empty() {
        return Err(empty_pairing_message(mode.as_deref()));
    }
    let secret = random_secret()?;
    let id = hex(&random_bytes::<8>()?);
    let now = now_ms();
    let name = name
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "我的手机".into());
    let scopes = scopes
        .filter(|list| !list.is_empty())
        .unwrap_or_else(default_scopes);
    let device = Device {
        id: id.clone(),
        name: name.clone(),
        secret: secret.clone(),
        created_at: now,
        expires_at: now + PAIR_TTL_MS,
        last_seen_at: 0,
        revoked: false,
        paired: false,
        scopes,
        last_peer: String::new(),
    };
    let _guard = store_lock()
        .lock()
        .map_err(|_| "配对信息锁不可用".to_string())?;
    let mut store = load_store_unlocked();
    // Only one pairing QR may be live at a time: drop every unpaired device
    // (expired or not) before adding the new one. Paired phones stay.
    store.devices.retain(|item| item.paired);
    store.devices.retain(|item| item.id != id);
    store.devices.push(device);
    save_store_unlocked(&store)?;
    build_pairing_info(id, name, secret, now + PAIR_TTL_MS, urls)
}

/// Immediately invalidate and remove one device. The old secret can never
/// authenticate again; the device disappears from the list instead of piling
/// up as a revoked audit row.
pub fn revoke_device(id: &str) -> Result<(), String> {
    let _guard = store_lock()
        .lock()
        .map_err(|_| "配对信息锁不可用".to_string())?;
    let mut store = load_store_unlocked();
    let before = store.devices.len();
    store.devices.retain(|item| item.id != id);
    if store.devices.len() == before {
        return Err("设备不存在".into());
    }
    save_store_unlocked(&store)
}

/// Issue a new secret for an existing phone. The phone must scan the returned
/// QR code again before it can talk to this desktop.
pub fn rotate_device(id: &str, mode: Option<String>) -> Result<PairingInfo, String> {
    if !RUNNING.load(Ordering::Relaxed) {
        return Err("手机伴侣没有运行：请先启用伴侣并保存（或点击保存并重启伴侣）".into());
    }
    ensure_public_relay(mode.as_deref())?;
    let urls = pairing_urls(mode.as_deref());
    if urls.is_empty() {
        return Err(empty_pairing_message(mode.as_deref()));
    }
    let secret = random_secret()?;
    let now = now_ms();
    let _guard = store_lock()
        .lock()
        .map_err(|_| "配对信息锁不可用".to_string())?;
    let mut store = load_store_unlocked();
    let Some(device) = store.devices.iter_mut().find(|item| item.id == id) else {
        return Err("设备不存在".into());
    };
    device.secret = secret.clone();
    device.paired = false;
    device.revoked = false;
    device.last_seen_at = 0;
    device.expires_at = now + PAIR_TTL_MS;
    let device_id = device.id.clone();
    let device_name = device.name.clone();
    let expires_at = device.expires_at;
    save_store_unlocked(&store)?;
    build_pairing_info(device_id, device_name, secret, expires_at, urls)
}

pub fn status() -> CompanionStatus {
    let running = RUNNING.load(Ordering::Relaxed);
    let port = PORT.load(Ordering::Relaxed);
    let lan = ledger::load_config().companion_lan;
    let mut urls = Vec::new();
    if running && port > 0 {
        urls.push(format!("http://127.0.0.1:{port}"));
        if lan {
            for ip in lan_ipv4s() {
                urls.push(format!("http://{ip}:{port}"));
            }
        }
    }
    CompanionStatus {
        running,
        port,
        lan,
        urls,
    }
}

/// IPv4 addresses the phone can try, best first.
///
/// A single UDP probe is not enough: VPN/TUN adapters such as FlClash answer
/// for most destinations, so the probe picked `198.18.0.1` and the pairing
/// page handed the phone an address that only exists on this PC. Enumerate the
/// real interfaces instead, skip virtual/benchmark ranges, and prefer ordinary
/// private LAN ranges (192.168 > 10 > 172.16/12).
fn lan_ipv4s() -> Vec<String> {
    let mut scored: Vec<(u8, String)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    for interface in interfaces {
        if interface.is_loopback() {
            continue;
        }
        let if_addrs::IfAddr::V4(v4) = interface.addr else {
            continue;
        };
        let ip = v4.ip;
        if let Some(score) = lan_score(&interface.name, ip) {
            if seen.insert(ip) {
                scored.push((score, ip.to_string()));
            }
        }
    }
    scored.sort_by_key(|(score, _)| *score);
    scored.into_iter().map(|(_, ip)| ip).collect()
}

/// Lower is better; `None` means the phone can never reach this address.
fn lan_score(name: &str, ip: std::net::Ipv4Addr) -> Option<u8> {
    let octets = ip.octets();
    if ip.is_loopback() || ip.is_link_local() || octets[0] == 0 {
        return None;
    }
    // 198.18.0.0/15 is the benchmark range FlClash uses for its fake TUN
    // gateway; nothing outside this PC can route to it.
    if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
        return None;
    }
    let name = name.to_lowercase();
    let virtual_adapter = [
        "flclash",
        "clash",
        "tailscale",
        "zerotier",
        "vmware",
        "virtualbox",
        "vbox",
        "vethernet",
        "hyper-v",
        "docker",
        "wsl",
        "loopback",
        "tap",
        "tun",
    ]
    .iter()
    .any(|key| name.contains(key));
    Some(if virtual_adapter {
        9
    } else if octets[0] == 192 && octets[1] == 168 {
        0
    } else if octets[0] == 10 {
        1
    } else if octets[0] == 172 && (16..=31).contains(&octets[1]) {
        2
    } else {
        5
    })
}

pub fn start(app: tauri::AppHandle, preferred: u16, lan: bool) -> Result<u16, String> {
    if RUNNING.load(Ordering::Relaxed) {
        return Ok(PORT.load(Ordering::Relaxed));
    }
    migrate_device_secrets();
    let _ = app_slot().set(app);
    let host = if lan { "0.0.0.0" } else { "127.0.0.1" };
    let mut last_err = String::new();
    for port in preferred..preferred.saturating_add(4) {
        match tiny_http::Server::http((host, port)) {
            Ok(server) => {
                PORT.store(port, Ordering::Relaxed);
                RUNNING.store(true, Ordering::Relaxed);
                remember_endpoint(port, lan);
                let server = std::sync::Arc::new(server);
                if let Ok(mut slot) = server_slot().lock() {
                    *slot = Some(server.clone());
                }
                std::thread::spawn(move || {
                    for request in server.incoming_requests() {
                        let Some(guard) = ActiveGuard::enter() else {
                            respond_json(
                                request,
                                503,
                                None,
                                json!({ "error": "companion is busy, retry shortly" }),
                            );
                            continue;
                        };
                        std::thread::spawn(move || {
                            let _guard = guard;
                            handle(request);
                        });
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

struct ActiveGuard;

impl ActiveGuard {
    fn enter() -> Option<Self> {
        let previous = ACTIVE_REQUESTS.fetch_add(1, Ordering::SeqCst);
        if previous >= MAX_ACTIVE_REQUESTS {
            ACTIVE_REQUESTS.fetch_sub(1, Ordering::SeqCst);
            None
        } else {
            Some(Self)
        }
    }
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        ACTIVE_REQUESTS.fetch_sub(1, Ordering::SeqCst);
    }
}

fn header(request: &tiny_http::Request, name: &str) -> Option<String> {
    request
        .headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

/// 手机端用 `encodeURIComponent` 把设备名放进请求头（保证纯 ASCII）；
/// 这里解码回 UTF-8。无法解析的 `%` 序列按原样保留。
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hi = (bytes[index + 1] as char).to_digit(16);
            let lo = (bytes[index + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push((hi * 16 + lo) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn add_header<R>(response: &mut tiny_http::Response<R>, name: &str, value: &str)
where
    R: std::io::Read,
{
    if let Ok(header) = tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()) {
        let _ = response.add_header(header);
    }
}

fn respond_json(request: tiny_http::Request, code: u16, auth: Option<&Auth>, value: Value) {
    let text = value.to_string();
    respond_json_text(request, code, auth, &text, &[]);
}

/// 已经序列化好的 JSON 直接加密返回，避免大响应（手机快照 / 用量账本）再序列化一遍。
fn respond_json_text(
    request: tiny_http::Request,
    code: u16,
    auth: Option<&Auth>,
    plain: &str,
    extra_headers: &[(&str, &str)],
) {
    // 写操作（全部为 POST）成功后推进版本号，唤醒正在长轮询的手机。
    if code == 200 && request.method().as_str().eq_ignore_ascii_case("POST") {
        bump_revision();
    }
    let plain = plain.as_bytes().to_vec();
    let (body, nonce) = match auth {
        Some(auth) => match encrypt_response(&auth.secret, &plain) {
            Some((nonce, data)) => (data.into_bytes(), Some(nonce)),
            None => (
                br#"{"error":"response encryption failed"}"#.to_vec(),
                None,
            ),
        },
        None => (plain, None),
    };
    let mut response =
        tiny_http::Response::from_data(body).with_status_code(tiny_http::StatusCode(code));
    add_header(&mut response, "content-type", "application/json; charset=utf-8");
    add_header(&mut response, "cache-control", "no-store");
    if let Some(nonce) = nonce {
        add_header(&mut response, "x-lt-res-nonce", &nonce);
        add_header(&mut response, "x-lt-res-enc", "aes-gcm-256");
    }
    for (name, value) in extra_headers {
        add_header(&mut response, name, value);
    }
    let _ = request.respond(response);
}

/// 304/204 无正文响应：条件请求命中时手机直接跳过下载、解密与解析。
fn respond_empty(request: tiny_http::Request, code: u16, extra_headers: &[(&str, &str)]) {
    let mut response = tiny_http::Response::empty(tiny_http::StatusCode(code));
    add_header(&mut response, "cache-control", "no-store");
    for (name, value) in extra_headers {
        add_header(&mut response, name, value);
    }
    let _ = request.respond(response);
}

fn derive_key(secret: &[u8], salt: &[u8], info: &[u8]) -> Option<[u8; 32]> {
    let hkdf = Hkdf::<Sha256>::new(Some(salt), secret);
    let mut key = [0u8; 32];
    hkdf.expand(info, &mut key).ok()?;
    Some(key)
}

fn encrypt_response(secret: &[u8], plaintext: &[u8]) -> Option<(String, String)> {
    let nonce = B64.encode(random_bytes::<16>().ok()?);
    let key = derive_key(secret, nonce.as_bytes(), b"logtrace-response-v1")?;
    let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
    let iv = random_bytes::<12>().ok()?;
    let ciphertext = cipher.encrypt(Nonce::from_slice(&iv), plaintext).ok()?;
    let mut packed = Vec::with_capacity(12 + ciphertext.len());
    packed.extend_from_slice(&iv);
    packed.extend_from_slice(&ciphertext);
    Some((nonce, B64.encode(packed)))
}

fn decrypt_request(secret: &[u8], nonce: &str, body: &[u8]) -> Option<Vec<u8>> {
    let packed = B64.decode(String::from_utf8_lossy(body).trim()).ok()?;
    if packed.len() < 12 + 16 {
        return None;
    }
    let (iv, ciphertext) = packed.split_at(12);
    let key = derive_key(secret, nonce.as_bytes(), b"logtrace-request-v1")?;
    let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
    cipher.decrypt(Nonce::from_slice(iv), ciphertext).ok()
}

fn body_hash(body: &[u8]) -> String {
    hex(&Sha256::digest(body))
}

fn verify_signature(
    secret: &[u8],
    method: &str,
    path: &str,
    ts: &str,
    nonce: &str,
    body: &[u8],
    signature: &str,
) -> bool {
    let Ok(mut mac) = <Hmac<Sha256> as Mac>::new_from_slice(secret) else {
        return false;
    };
    let message = format!("{method}\n{path}\n{ts}\n{nonce}\n{}", body_hash(body));
    mac.update(message.as_bytes());
    let Ok(expected) = B64.decode(signature) else {
        return false;
    };
    mac.verify_slice(&expected).is_ok()
}

fn failures() -> &'static Mutex<HashMap<String, (u32, i64)>> {
    static FAILS: OnceLock<Mutex<HashMap<String, (u32, i64)>>> = OnceLock::new();
    FAILS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn fail_cap(peer: &str) -> u32 {
    if peer == "127.0.0.1" || peer == "::1" || peer == "local" {
        MAX_FAILS_LOOPBACK
    } else {
        MAX_FAILS_PER_WINDOW
    }
}

fn limited(peer: &str) -> bool {
    let now = now_ms();
    let Ok(mut map) = failures().lock() else {
        return false;
    };
    map.retain(|_, (_, started)| now - *started < FAIL_WINDOW_MS);
    map.get(peer)
        .map(|(count, _)| *count >= fail_cap(peer))
        .unwrap_or(false)
}

fn record_failure(peer: &str) {
    let now = now_ms();
    let Ok(mut map) = failures().lock() else {
        return;
    };
    let entry = map.entry(peer.to_string()).or_insert((0, now));
    if now - entry.1 >= FAIL_WINDOW_MS {
        *entry = (1, now);
    } else {
        entry.0 += 1;
        entry.1 = now;
    }
}

fn clear_failures(peer: &str) {
    if let Ok(mut map) = failures().lock() {
        map.remove(peer);
    }
}

fn nonce_seen(device_id: &str, nonce: &str) -> bool {
    static NONCES: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
    let map = NONCES.get_or_init(|| Mutex::new(HashMap::new()));
    let now = now_ms();
    let Ok(mut guard) = map.lock() else {
        return true;
    };
    guard.retain(|_, seen| now - *seen < CLOCK_SKEW_MS);
    let key = format!("{device_id}:{nonce}");
    if guard.contains_key(&key) {
        return true;
    }
    guard.insert(key, now);
    false
}

fn touch_device(id: &str, peer: &str, reported_name: Option<&str>) {
    let now = now_ms();
    let Ok(_guard) = store_lock().lock() else {
        return;
    };
    let mut store = load_store_unlocked();
    let Some(index) = store.devices.iter().position(|item| item.id == id) else {
        return;
    };
    let mut changed = false;
    let first_auth = !store.devices[index].paired;
    if first_auth {
        store.devices[index].paired = true;
        store.devices[index].expires_at = now + SESSION_TTL_MS;
        changed = true;
    } else if store.devices[index].expires_at - now < RENEW_WINDOW_MS {
        store.devices[index].expires_at = now + SESSION_TTL_MS;
        changed = true;
    }
    // 单设备策略：新手机第一次认证成功时踢掉此前所有已配对设备，
    // 避免多台设备同时在线、数据被多个屏幕共享。旧设备会收到 401 并提示重新扫码。
    if first_auth {
        for (i, other) in store.devices.iter_mut().enumerate() {
            if i != index && other.paired && !other.revoked {
                other.revoked = true;
                changed = true;
            }
        }
    }
    let device = &mut store.devices[index];
    // 手机端上报系统里的真实设备名（如「Xiaomi 15 Pro」），电脑上就能认出是哪台手机；
    // 旧安装包不带这个头时保持原名字不变。
    if let Some(name) = reported_name {
        let name = name.trim();
        if !name.is_empty() && device.name != name {
            device.name = name.to_string();
            changed = true;
        }
    }
    // 桌面顶部栏的「已连接手机」提示依赖 last_seen_at 判断在线；10 秒节流既能
    // 在断连后几十秒内反映出来，又不会每个长轮询请求都写一次磁盘。
    if now - device.last_seen_at > 10_000 {
        device.last_seen_at = now;
        changed = true;
    }
    if device.last_peer != peer {
        device.last_peer = peer.to_string();
        changed = true;
    }
    if changed {
        let _ = save_store_unlocked(&store);
    }
}

fn authenticate(
    request: &tiny_http::Request,
    method: &str,
    path: &str,
    body: &[u8],
    peer: &str,
) -> Result<Auth, u16> {
    let device_id = header(request, "x-lt-device").ok_or(401u16)?;
    let ts = header(request, "x-lt-ts").ok_or(401u16)?;
    let nonce = header(request, "x-lt-nonce").ok_or(401u16)?;
    let signature = header(request, "x-lt-sig").ok_or(401u16)?;
    let now = now_ms();
    let Ok(sent_at) = ts.parse::<i64>() else {
        record_failure(peer);
        return Err(401);
    };
    if (now - sent_at).abs() > CLOCK_SKEW_MS {
        record_failure(peer);
        return Err(401);
    }
    let store = load_store_unlocked();
    let Some(device) = store.devices.into_iter().find(|item| item.id == device_id) else {
        record_failure(peer);
        return Err(401);
    };
    if device.revoked || now > device.expires_at {
        record_failure(peer);
        return Err(401);
    }
    let Some(secret) = device_secret(&device) else {
        record_failure(peer);
        return Err(401);
    };
    if !verify_signature(&secret, method, path, &ts, &nonce, body, &signature) {
        record_failure(peer);
        return Err(401);
    }
    if nonce_seen(&device_id, &nonce) {
        record_failure(peer);
        return Err(401);
    }
    let reported_name = header(request, "x-lt-device-name")
        .map(|value| percent_decode(value.trim()))
        .map(|value| value.chars().filter(|ch| !ch.is_control()).collect::<String>())
        .map(|value| value.trim().chars().take(48).collect::<String>())
        .filter(|value| !value.is_empty());
    touch_device(&device_id, peer, reported_name.as_deref());
    clear_failures(peer);
    Ok(Auth {
        secret,
        nonce,
        scopes: device.scopes,
        device_id,
    })
}

fn handle(mut request: tiny_http::Request) {
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(&url).to_string();
    let method = request.method().as_str().to_uppercase();

    if method == "OPTIONS" {
        let _ = request.respond(tiny_http::Response::empty(tiny_http::StatusCode(204)));
        return;
    }

    if method == "GET" && path == "/companion/v1/health" {
        respond_json(
            request,
            200,
            None,
            json!({
                "ok": true,
                "service": "logtrace-companion",
                "version": env!("CARGO_PKG_VERSION"),
                "lan": ledger::load_config().companion_lan,
            }),
        );
        return;
    }

    let peer = request
        .remote_addr()
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|| "local".into());
    if limited(&peer) {
        respond_json(
            request,
            429,
            None,
            json!({ "error": "too many failed attempts, retry in a minute" }),
        );
        return;
    }
    if method == "GET" && path == "/companion/v1/file/raw" {
        handle_raw_download(request, &url);
        return;
    }
    if method == "POST" && path == "/companion/v1/upload/raw" {
        handle_raw_upload(request, &url);
        return;
    }
    let body_limit = if path == "/companion/v1/upload" {
        48 * 1024 * 1024
    } else {
        MAX_BODY
    };
    if header(&request, "content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .is_some_and(|length| length > body_limit)
    {
        respond_json(request, 413, None, json!({ "error": "request body too large" }));
        return;
    }
    let mut body = Vec::new();
    {
        let mut reader = request.as_reader().take((body_limit + 1) as u64);
        if reader.read_to_end(&mut body).is_err() {
            respond_json(request, 400, None, json!({ "error": "cannot read body" }));
            return;
        }
    }
    if body.len() > body_limit {
        respond_json(request, 413, None, json!({ "error": "request body too large" }));
        return;
    }

    let auth = match authenticate(&request, &method, &path, &body, &peer) {
        Ok(auth) => auth,
        Err(status) => {
            let message = if status == 429 {
                "too many failed attempts"
            } else {
                "unauthorized"
            };
            respond_json(request, status, None, json!({ "error": message }));
            return;
        }
    };

    let value: Value = if body.is_empty() {
        json!({})
    } else {
        match decrypt_request(&auth.secret, &auth.nonce, &body) {
            Some(plain) => serde_json::from_slice(&plain).unwrap_or_else(|_| json!({})),
            None => {
                respond_json(
                    request,
                    400,
                    Some(&auth),
                    json!({ "error": "cannot decrypt request body" }),
                );
                return;
            }
        }
    };

    dispatch(request, &method, &path, &auth, value);
}

fn dispatch(
    request: tiny_http::Request,
    method: &str,
    path: &str,
    auth: &Auth,
    value: Value,
) {
    match (method, path) {
        ("GET", "/companion/v1/events") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            // 手机把上次看到的版本号放在未参与签名的提示头里；它只影响本次
            // 是否立即返回，读接口本身仍然需要签名鉴权。
            let since = header(&request, "x-lt-since").and_then(|raw| raw.trim().parse::<u64>().ok());
            let Some(_waiter) = EventWaiter::enter() else {
                // 等待名额已满：立即返回「无变化」，避免占满工作线程。
                respond_json(
                    request,
                    200,
                    Some(auth),
                    json!({ "revision": current_revision(), "changed": false, "busy": true }),
                );
                return;
            };
            let signal = change_signal();
            let mut guard = signal.revision.lock().unwrap_or_else(|e| e.into_inner());
            let mut revision = *guard;
            let mut changed = since.map_or(true, |last| last != revision);
            let deadline =
                std::time::Instant::now() + std::time::Duration::from_secs(EVENT_WAIT_SECS);
            while !changed {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let (next, status) = signal
                    .cv
                    .wait_timeout(guard, remaining)
                    .unwrap_or_else(|e| e.into_inner());
                guard = next;
                revision = *guard;
                changed = since.map_or(true, |last| last != revision);
                if status.timed_out() {
                    break;
                }
            }
            drop(guard);
            respond_json(
                request,
                200,
                Some(auth),
                json!({ "revision": revision, "changed": changed }),
            );
        }
        ("GET", "/companion/v1/snapshot") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            // 精简后的手机快照复用桌面端 3 秒缓存；带上 x-lt-snap-ver 时若版本一致
            // 直接返回 204，手机端跳过下载、解密、解析和整页重渲染。
            match commands::mobile_snapshot_payload() {
                Ok(payload) => {
                    let version = payload.version.as_str();
                    if header(&request, "x-lt-snap-ver").as_deref() == Some(version) {
                        respond_empty(request, 204, &[("x-lt-snap-ver", version)]);
                    } else {
                        respond_json_text(
                            request,
                            200,
                            Some(auth),
                            &payload.json,
                            &[("x-lt-snap-ver", version)],
                        );
                    }
                }
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("GET", "/companion/v1/snapshot/meta") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            // 手机后台低频轮询只拿版本号（几十字节），版本没变就不拉整份快照。
            match commands::mobile_snapshot_payload() {
                Ok(payload) => {
                    respond_json(request, 200, Some(auth), json!({ "version": payload.version }))
                }
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("GET", "/companion/v1/usage") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            // 统一用量账本体积大，拆成按需接口；手机打开用量页时先显示本地缓存再按版本刷新。
            match commands::mobile_usage_payload() {
                Ok(payload) => {
                    let version = payload.version.as_str();
                    if header(&request, "x-lt-usage-ver").as_deref() == Some(version) {
                        respond_empty(request, 204, &[("x-lt-usage-ver", version)]);
                    } else {
                        respond_json_text(
                            request,
                            200,
                            Some(auth),
                            &payload.json,
                            &[("x-lt-usage-ver", version)],
                        );
                    }
                }
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/sessions") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let limit = value
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(60)
                .clamp(1, 200) as usize;
            // 手机新建/续聊后带 fresh 过来，绕过扫描缓存立刻看到新会话。
            let fresh = value.get("fresh").and_then(|v| v.as_bool()).unwrap_or(false);
            let sessions: Vec<_> = commands::list_chat_sessions(fresh)
                .into_iter()
                .filter(|s| crate::commands::is_chattable(&s.agent_id))
                .take(limit)
                .collect();
            respond_json(
                request,
                200,
                Some(auth),
                serde_json::to_value(sessions).unwrap_or_else(|_| json!([])),
            );
        }
        ("POST", "/companion/v1/chat/session/meta") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot manage sessions" }),
                );
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let alias = value
                .get("alias")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let hidden = value.get("hidden").and_then(|v| v.as_bool());
            match commands::update_chat_session_meta(agent_id, session_id, alias.as_deref(), hidden)
            {
                Ok(meta) => {
                    // 手机改名/删除后让桌面端快照也立刻刷新。
                    if let Some(app) = app_slot().get().cloned() {
                        use tauri::Emitter;
                        let _ = app.emit("ledger-changed", ());
                    }
                    respond_json(
                        request,
                        200,
                        Some(auth),
                        json!({ "ok": true, "meta": meta, "items": commands::chat_session_metas() }),
                    )
                }
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/search") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let query = value.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let limit = value
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(40)
                .clamp(1, 80) as usize;
            let hits = commands::global_search_blocking(query, limit);
            respond_json(
                request,
                200,
                Some(auth),
                serde_json::to_value(hits).unwrap_or_else(|_| json!([])),
            );
        }
        ("POST", "/companion/v1/session/messages") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let source = value.get("source").and_then(|v| v.as_str()).unwrap_or("");
            if session_id.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "sessionId is required" }));
                return;
            }
            let limit = value
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(300)
                .clamp(1, 2000) as usize;
            let messages = commands::read_session_messages(agent_id, session_id, source, limit);
            respond_json(
                request,
                200,
                Some(auth),
                serde_json::to_value(messages).unwrap_or_else(|_| json!([])),
            );
        }
        ("POST", "/companion/v1/chat/send") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot start agents" }),
                );
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cwd = value.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let text = value.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let attachments: Vec<String> = value
                .get("attachments")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str())
                        .map(|item| item.to_string())
                        .collect()
                })
                .unwrap_or_default();
            for path in &attachments {
                if !allowed_local_path(path) {
                    respond_json(
                        request,
                        403,
                        Some(auth),
                        json!({ "error": format!("附件不在允许的目录里：{path}") }),
                    );
                    return;
                }
            }
            let text = commands::with_attachments(text, &attachments);
            let read_only = value
                .get("readOnly")
                .or_else(|| value.get("read_only"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            match commands::start_remote_chat(
                app_slot().get().cloned(),
                agent_id,
                session_id,
                cwd,
                &text,
                read_only,
            ) {
                Ok(run_id) => {
                    respond_json(request, 200, Some(auth), json!({ "runId": run_id }))
                }
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/chat/poll") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let run_id = value
                .get("runId")
                .or_else(|| value.get("run_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if run_id.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "runId is required" }));
                return;
            }
            let since = value.get("since").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            let wait_ms = value
                .get("waitMs")
                .or_else(|| value.get("wait_ms"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let (events, done) = commands::poll_remote_chat(run_id, since, 200, wait_ms);
            // 手机端也拿到桌面端同样的待审批/提问请求，避免工具调用只能在电脑上点确认。
            let permissions = commands::list_chat_permissions();
            respond_json(
                request,
                200,
                Some(auth),
                json!({ "events": events, "done": done, "permissions": permissions }),
            );
        }
        ("POST", "/companion/v1/chat/stop") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot stop agents" }),
                );
                return;
            }
            let run_id = value
                .get("runId")
                .or_else(|| value.get("run_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if run_id.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "runId is required" }));
                return;
            }
            match commands::stop_session_chat(run_id.to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/chat/models") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cwd = value.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            match commands::session_model_info(
                app_slot().get().cloned(),
                agent_id,
                session_id,
                cwd,
            ) {
                Ok(info) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(info).unwrap_or_else(|_| json!({})),
                ),
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/chat/model") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot switch models" }),
                );
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cwd = value.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let model = value.get("model").and_then(|v| v.as_str()).unwrap_or("");
            match commands::switch_session_model(
                app_slot().get().cloned(),
                agent_id,
                session_id,
                cwd,
                model,
            ) {
                Ok(info) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(info).unwrap_or_else(|_| json!({})),
                ),
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/chat/option") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot change session options" }),
                );
                return;
            }
            let agent_id = value
                .get("agentId")
                .or_else(|| value.get("agent_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let session_id = value
                .get("sessionId")
                .or_else(|| value.get("session_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cwd = value.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let option_id = value
                .get("optionId")
                .or_else(|| value.get("option_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let option_value = value.get("value").and_then(|v| v.as_str()).unwrap_or("");
            match commands::switch_session_option(
                app_slot().get().cloned(),
                agent_id,
                session_id,
                cwd,
                option_id,
                option_value,
            ) {
                Ok(info) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(info).unwrap_or_else(|_| json!({})),
                ),
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/chat/permission") => {
            if !auth.allows("run") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot resolve approvals" }),
                );
                return;
            }
            let permission_id = value
                .get("permissionId")
                .or_else(|| value.get("permission_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let option_id = value
                .get("optionId")
                .or_else(|| value.get("option_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if permission_id.is_empty() || option_id.is_empty() {
                respond_json(
                    request,
                    400,
                    Some(auth),
                    json!({ "error": "permissionId and optionId are required" }),
                );
                return;
            }
            match commands::resolve_chat_permission(permission_id.to_string(), option_id.to_string())
            {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/upload/prepare") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot upload" }));
                return;
            }
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("file");
            let size = value.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            if size > MAX_UPLOAD_BYTES as u64 {
                respond_json(
                    request,
                    413,
                    Some(auth),
                    json!({ "error": format!("单个附件最大 {}MB，更大的文件请在电脑端添加", MAX_UPLOAD_BYTES / 1024 / 1024) }),
                );
                return;
            }
            let safe: String = name
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || ".-_ ()".contains(c) {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let stem = if safe.trim().is_empty() { "file" } else { safe.trim() };
            let file_name = format!(
                "{}-{}",
                chrono::Local::now().format("%Y%m%d-%H%M%S"),
                stem
            );
            let target = inbox_dir().join(file_name);
            let ticket = issue_file_ticket(
                &auth.device_id,
                FileTicketKind::Upload {
                    target: target.clone(),
                    name: stem.to_string(),
                },
            );
            respond_json(
                request,
                200,
                Some(auth),
                json!({
                    "ticket": ticket,
                    "path": target.to_string_lossy(),
                    "name": stem,
                    "directUrls": direct_urls(),
                }),
            );
        }
        ("POST", "/companion/v1/file/prepare") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let path = value.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if !allowed_local_path(path) {
                respond_json(request, 403, Some(auth), json!({ "error": "文件不存在或不在允许目录" }));
                return;
            }
            let size = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
            if size > MAX_DOWNLOAD_BYTES {
                respond_json(
                    request,
                    413,
                    Some(auth),
                    json!({ "error": "文件超过 15MB，请在电脑端打开" }),
                );
                return;
            }
            let name = std::path::Path::new(path)
                .file_name()
                .and_then(|v| v.to_str())
                .unwrap_or("file")
                .to_string();
            let ticket = issue_file_ticket(
                &auth.device_id,
                FileTicketKind::Download {
                    path: std::path::PathBuf::from(path),
                },
            );
            respond_json(
                request,
                200,
                Some(auth),
                json!({
                    "ticket": ticket,
                    "name": name,
                    "size": size,
                    "directUrls": direct_urls(),
                }),
            );
        }
        ("POST", "/companion/v1/upload") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot upload" }));
                return;
            }
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("file");
            let data = value.get("data").and_then(|v| v.as_str()).unwrap_or("");
            if data.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "data is required" }));
                return;
            }
            let bytes = match base64::engine::general_purpose::STANDARD.decode(data) {
                Ok(bytes) => bytes,
                Err(_) => {
                    respond_json(request, 400, Some(auth), json!({ "error": "invalid base64" }));
                    return;
                }
            };
            if bytes.len() > 20 * 1024 * 1024 {
                respond_json(
                    request,
                    413,
                    Some(auth),
                    json!({ "error": "单个附件最大 20MB，更大的文件请在电脑端添加" }),
                );
                return;
            }
            let safe: String = name
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || ".-_ ()".contains(c) {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let stem = if safe.trim().is_empty() { "file" } else { safe.trim() };
            let file_name = format!(
                "{}-{}",
                chrono::Local::now().format("%Y%m%d-%H%M%S"),
                stem
            );
            let path = inbox_dir().join(file_name);
            if let Err(e) = fs::write(&path, &bytes) {
                respond_json(request, 500, Some(auth), json!({ "error": format!("保存附件失败：{e}") }));
                return;
            }
            respond_json(
                request,
                200,
                Some(auth),
                json!({
                    "path": path.to_string_lossy(),
                    "name": stem,
                    "size": bytes.len(),
                }),
            );
        }
        ("POST", "/companion/v1/file/get") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let path = value.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if !allowed_local_path(path) {
                respond_json(request, 403, Some(auth), json!({ "error": "文件不存在或不在允许目录" }));
                return;
            }
            let size = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
            if size > 15 * 1024 * 1024 {
                respond_json(
                    request,
                    413,
                    Some(auth),
                    json!({ "error": "文件超过 15MB，请在电脑端打开" }),
                );
                return;
            }
            match fs::read(path) {
                Ok(bytes) => respond_json(
                    request,
                    200,
                    Some(auth),
                    json!({
                        "name": std::path::Path::new(path).file_name().and_then(|v| v.to_str()).unwrap_or("file"),
                        "size": bytes.len(),
                        "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                    }),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": format!("读取文件失败：{e}") })),
            }
        }
        ("POST", "/companion/v1/file/open") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot open files" }));
                return;
            }
            let path = value.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if !allowed_local_path(path) {
                respond_json(request, 403, Some(auth), json!({ "error": "文件不存在或不在允许目录" }));
                return;
            }
            match commands::open_path(path.to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/device/revoke") => {
            if !auth.allows("manage") {
                respond_json(
                    request,
                    403,
                    Some(auth),
                    json!({ "error": "device cannot manage itself" }),
                );
                return;
            }
            match revoke_device(&auth.device_id) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/capture") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot capture" }));
                return;
            }
            let project_key = value
                .get("project_id")
                .or_else(|| value.get("projectId"))
                .or_else(|| value.get("project"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let kind = value.get("kind").and_then(|v| v.as_str()).unwrap_or("todo");
            let content = value.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if content.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "content is required" }));
                return;
            }
            // 手机先上传到 inbox，再把路径带过来；这里统一导入附件库，
            // 和桌面端拖入附件走同一套记录（名字、大小、类型）。
            let attachment_paths: Vec<String> = value
                .get("attachments")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            item.get("path")
                                .and_then(|x| x.as_str())
                                .or_else(|| item.as_str())
                        })
                        .map(|path| path.to_string())
                        .collect()
                })
                .unwrap_or_default();
            let attachments = if attachment_paths.is_empty() {
                Vec::new()
            } else {
                crate::attachments::import_many(&attachment_paths).unwrap_or_default()
            };
            let kind = if kind == "quick_note" { "quick_note" } else { "todo" };
            if kind == "quick_note" && project_key.trim().is_empty() {
                // Global notebook: notes no longer belong to a project.
                return match ledger::append_quick_note_with("", "quick_note", content.trim(), attachments)
                {
                    Ok(entry) => respond_json(
                        request,
                        200,
                        Some(auth),
                        serde_json::to_value(entry).unwrap_or_else(|_| json!({ "ok": true })),
                    ),
                    Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
                };
            }
            let project = projects::load_projects()
                .into_iter()
                .find(|p| p.id == project_key || p.name == project_key || p.alias == project_key);
            let Some(project) = project else {
                respond_json(request, 404, Some(auth), json!({ "error": "project not found" }));
                return;
            };
            match ledger::append_quick_note_with(&project.name, kind, content.trim(), attachments) {
                Ok(entry) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(entry).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/attachment/add") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot attach files" }));
                return;
            }
            let entry_id = value
                .get("entryId")
                .or_else(|| value.get("entry_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if entry_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "entryId is required" }));
                return;
            }
            let paths: Vec<String> = value
                .get("attachments")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            item.get("path")
                                .and_then(|x| x.as_str())
                                .or_else(|| item.as_str())
                        })
                        .map(|path| path.to_string())
                        .collect()
                })
                .unwrap_or_default();
            if paths.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "attachments are required" }));
                return;
            }
            match crate::attachments::import_many(&paths) {
                Ok(items) => match ledger::append_attachments(entry_id, items.clone()) {
                    Ok(()) => respond_json(
                        request,
                        200,
                        Some(auth),
                        json!({ "attachments": serde_json::to_value(items).unwrap_or_default() }),
                    ),
                    Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
                },
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/attachment/update") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot attach files" }));
                return;
            }
            let entry_id = value
                .get("entryId")
                .or_else(|| value.get("entry_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if entry_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "entryId is required" }));
                return;
            }
            let list_of_paths = |key: &str| -> Vec<String> {
                value
                    .get(key)
                    .and_then(|v| v.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.get("path")
                                    .and_then(|x| x.as_str())
                                    .or_else(|| item.as_str())
                            })
                            .map(|path| path.to_string())
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let keep = list_of_paths("keep");
            let add = list_of_paths("add");
            let imported = if add.is_empty() {
                Vec::new()
            } else {
                match crate::attachments::import_many(&add) {
                    Ok(items) => items,
                    Err(e) => {
                        respond_json(request, 500, Some(auth), json!({ "error": e }));
                        return;
                    }
                }
            };
            match ledger::update_attachments(entry_id, &keep, imported) {
                Ok(items) => respond_json(
                    request,
                    200,
                    Some(auth),
                    json!({ "attachments": serde_json::to_value(items).unwrap_or_default() }),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/note/status") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot capture" }));
                return;
            }
            let note_id = value
                .get("note_id")
                .or_else(|| value.get("noteId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if note_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "note_id is required" }));
                return;
            }
            let done = value.get("done").and_then(|v| v.as_bool()).unwrap_or(true);
            match commands::set_note_status(note_id.to_string(), done) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/note/edit") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot edit entries" }));
                return;
            }
            let note_id = value
                .get("note_id")
                .or_else(|| value.get("noteId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let content = value.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if note_id.trim().is_empty() || content.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "note_id and content are required" }));
                return;
            }
            match commands::update_note(note_id.to_string(), content.trim().to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/todo/edit") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot edit entries" }));
                return;
            }
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let content = value.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if todo_id.trim().is_empty() || content.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "todo_id and content are required" }));
                return;
            }
            match commands::edit_todo_content(todo_id.to_string(), content.trim().to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/entry/delete") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot edit entries" }));
                return;
            }
            let entry_id = value
                .get("entry_id")
                .or_else(|| value.get("entryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if entry_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "entry_id is required" }));
                return;
            }
            match commands::delete_entry(entry_id.to_string()) {
                Ok(_) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/entry/restore") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot edit entries" }));
                return;
            }
            let raw = value.get("entry").cloned().unwrap_or(value.clone());
            match serde_json::from_value::<crate::models::LedgerEntry>(raw) {
                Ok(entry) => match commands::restore_entry(entry) {
                    Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                    Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
                },
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e.to_string() })),
            }
        }
        ("POST", "/companion/v1/run") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot run todos" }));
                return;
            }
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "todo_id is required" }));
                return;
            }
            let Some(app) = app_slot().get().cloned() else {
                respond_json(request, 503, Some(auth), json!({ "error": "desktop is not ready" }));
                return;
            };
            let agent_id = value
                .get("agent_id")
                .or_else(|| value.get("agentId"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            match commands::run_todo_remote_agent(app, todo_id.to_string(), agent_id) {
                Ok(message) => {
                    respond_json(request, 200, Some(auth), json!({ "ok": true, "message": message }))
                }
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/todo/dispatch") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot run todos" }));
                return;
            }
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "todo_id is required" }));
                return;
            }
            let Some(app) = app_slot().get().cloned() else {
                respond_json(request, 503, Some(auth), json!({ "error": "desktop is not ready" }));
                return;
            };
            match commands::assistant_dispatch_todo_remote(app, todo_id.to_string()) {
                Ok(message) => {
                    respond_json(request, 200, Some(auth), json!({ "ok": true, "message": message }))
                }
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/stop") => {
            if !auth.allows("run") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot run todos" }));
                return;
            }
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "todo_id is required" }));
                return;
            }
            match crate::commands::stop_todo_process(todo_id) {
                Ok(message) => respond_json(
                    request,
                    200,
                    Some(auth),
                    json!({ "ok": true, "message": message }),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/todo/status") => {
            if !auth.allows("capture") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot edit todos" }));
                return;
            }
            let todo_id = value
                .get("todo_id")
                .or_else(|| value.get("todoId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let status = value.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if todo_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "todo_id is required" }));
                return;
            }
            if !matches!(status, "open" | "doing" | "done" | "failed") {
                respond_json(request, 400, Some(auth), json!({ "error": "invalid status" }));
                return;
            }
            match commands::update_todo(todo_id.to_string(), status.to_string(), None) {
                Ok(()) => respond_json(
                    request,
                    200,
                    Some(auth),
                    json!({ "ok": true, "message": format!("待办已改为 {status}") }),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/proposal") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot approve commits" }));
                return;
            }
            let proposal_id = value
                .get("proposal_id")
                .or_else(|| value.get("proposalId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let action = value
                .get("action")
                .and_then(|v| v.as_str())
                .unwrap_or("approve");
            if proposal_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "proposal_id is required" }));
                return;
            }
            if !matches!(action, "approve" | "reject" | "split") {
                respond_json(request, 400, Some(auth), json!({ "error": "invalid action" }));
                return;
            }
            let Some(app) = app_slot().get().cloned() else {
                respond_json(request, 503, Some(auth), json!({ "error": "desktop is not ready" }));
                return;
            };
            let Some(window) = app.get_webview_window("main") else {
                respond_json(request, 503, Some(auth), json!({ "error": "main window is not ready" }));
                return;
            };
            let message = value
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            match commands::decide_proposal(
                window,
                proposal_id.to_string(),
                action.to_string(),
                message,
            ) {
                Ok(result) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(result).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/persona/pool/create") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            match commands::create_persona_pool(name.to_string()) {
                Ok(pool) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(pool).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/persona/pool/rename") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            match commands::rename_persona_pool(pool_id.to_string(), name.to_string()) {
                Ok(pool) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(pool).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/persona/pool/delete") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match commands::delete_persona_pool(pool_id.to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("GET", "/companion/v1/personas") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let agents: Vec<serde_json::Value> = crate::detection::detect_all_cached()
                .into_iter()
                .map(|agent| {
                    json!({
                        "id": agent.id,
                        "name": agent.name,
                        "installed": agent.installed,
                        "category": agent.category,
                    })
                })
                .collect();
            respond_json(
                request,
                200,
                Some(auth),
                json!({ "pools": commands::list_persona_pools(), "agents": agents }),
            )
        }
        ("POST", "/companion/v1/persona/assign") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let agent_id = value
                .get("agent_id")
                .or_else(|| value.get("agentId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str());
            if agent_id.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "agent_id is required" }));
                return;
            }
            let pools = commands::assign_persona_pool(
                agent_id.to_string(),
                pool_id.map(|s| s.to_string()),
            );
            respond_json(request, 200, Some(auth), json!({ "pools": pools }))
        }
        ("POST", "/companion/v1/persona/read") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            match commands::read_pool_persona(pool_id.to_string(), name.to_string()) {
                Ok(content) => respond_json(request, 200, Some(auth), json!({ "content": content })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/persona/save") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let content = value.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let base = value.get("base").and_then(|v| v.as_str());
            match commands::save_pool_persona(
                pool_id.to_string(),
                name.to_string(),
                content.to_string(),
                base.map(|s| s.to_string()),
            ) {
                Ok(file) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(file).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/persona/delete") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage personas" }));
                return;
            }
            let pool_id = value
                .get("pool_id")
                .or_else(|| value.get("poolId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            match commands::delete_pool_persona(pool_id.to_string(), name.to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("GET", "/companion/v1/skills") => {
            if !auth.allows("read") {
                respond_json(request, 403, Some(auth), json!({ "error": "device is read-only" }));
                return;
            }
            respond_json(
                request,
                200,
                Some(auth),
                json!({ "skills": commands::list_skills() }),
            )
        }
        ("POST", "/companion/v1/skill/save") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage skills" }));
                return;
            }
            match serde_json::from_value::<crate::models::SkillView>(value) {
                Ok(skill) => match commands::save_skill(skill) {
                    Ok(saved) => respond_json(
                        request,
                        200,
                        Some(auth),
                        serde_json::to_value(saved).unwrap_or_else(|_| json!({ "ok": true })),
                    ),
                    Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
                },
                Err(e) => respond_json(request, 400, Some(auth), json!({ "error": e.to_string() })),
            }
        }
        ("POST", "/companion/v1/skill/assign") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage skills" }));
                return;
            }
            let skill_id = value
                .get("skill_id")
                .or_else(|| value.get("skillId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let agent_id = value
                .get("agent_id")
                .or_else(|| value.get("agentId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let attached = value
                .get("attached")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            match commands::assign_skill_agent(
                skill_id.to_string(),
                agent_id.to_string(),
                attached,
            ) {
                Ok(saved) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(saved).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/skill/attach") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage skills" }));
                return;
            }
            let skill_id = value
                .get("skill_id")
                .or_else(|| value.get("skillId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let path = value
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if skill_id.trim().is_empty() || path.is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "缺少 skillId 或附件路径" }));
                return;
            }
            // 只允许手机上传到 inbox 的文件或项目内文件，避免把任意系统文件复制进技能目录。
            if !allowed_local_path(path) {
                respond_json(request, 403, Some(auth), json!({ "error": "只能添加手机上传的附件或项目内文件" }));
                return;
            }
            match commands::attach_skill_file(skill_id.to_string(), path.to_string()) {
                Ok(saved) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(saved).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/skill/file/remove") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage skills" }));
                return;
            }
            let skill_id = value
                .get("skill_id")
                .or_else(|| value.get("skillId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let name = value.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if skill_id.trim().is_empty() || name.trim().is_empty() {
                respond_json(request, 400, Some(auth), json!({ "error": "缺少 skillId 或附件名" }));
                return;
            }
            match commands::remove_skill_file(skill_id.to_string(), name.to_string()) {
                Ok(saved) => respond_json(
                    request,
                    200,
                    Some(auth),
                    serde_json::to_value(saved).unwrap_or_else(|_| json!({ "ok": true })),
                ),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        ("POST", "/companion/v1/skill/delete") => {
            if !auth.allows("manage") {
                respond_json(request, 403, Some(auth), json!({ "error": "device cannot manage skills" }));
                return;
            }
            let skill_id = value
                .get("skill_id")
                .or_else(|| value.get("skillId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match commands::delete_skill(skill_id.to_string()) {
                Ok(()) => respond_json(request, 200, Some(auth), json!({ "ok": true })),
                Err(e) => respond_json(request, 500, Some(auth), json!({ "error": e })),
            }
        }
        _ => respond_json(
            request,
            404,
            Some(auth),
            json!({ "error": "not found", "path": path }),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> std::net::Ipv4Addr {
        text.parse().unwrap()
    }

    #[test]
    fn flclash_fake_gateway_is_never_offered() {
        assert!(lan_score("FlClash", ip("198.18.0.1")).is_none());
        assert!(lan_score("本地连接* 2", ip("169.254.109.68")).is_none());
    }

    #[test]
    fn real_lan_outranks_virtual_adapters() {
        let lan = lan_score("WLAN", ip("10.253.68.45")).unwrap();
        let ethernet = lan_score("以太网", ip("192.168.1.20")).unwrap();
        let tailscale = lan_score("Tailscale", ip("100.100.1.2")).unwrap();
        assert!(ethernet < lan);
        assert!(lan < tailscale);
    }

    /// 账本产物允许手机打开/下载，凭据类文件必须继续被白名单挡住。
    #[test]
    fn ledger_artifacts_are_reachable_but_secrets_are_not() {
        let home = crate::paths::ledger_home();
        let _ = fs::create_dir_all(&home);
        let allowed = home.join(format!("ledger.jsonl.test-{}", std::process::id()));
        fs::write(&allowed, b"{}\n").unwrap();
        assert!(allowed_local_path(&allowed.to_string_lossy()));

        let blocked = home.join(format!("secret-test-{}.txt", std::process::id()));
        fs::write(&blocked, b"{}").unwrap();
        assert!(!allowed_local_path(&blocked.to_string_lossy()));

        let agents_dir = home.join("agents");
        let _ = fs::create_dir_all(&agents_dir);
        let persona = agents_dir.join(format!("test-{}.md", std::process::id()));
        fs::write(&persona, b"x").unwrap();
        assert!(allowed_local_path(&persona.to_string_lossy()));

        let _ = fs::remove_file(&persona);
        let _ = fs::remove_file(&allowed);
        let _ = fs::remove_file(&blocked);
    }

    /// 会话工作目录（例如主目录里的 Kimi/Claude 会话）里的普通产物允许下载，
    /// 隐藏目录、系统目录与凭据文件继续拒绝。
    #[test]
    fn session_cwd_allows_artifacts_but_blocks_sensitive_paths() {
        let root = std::path::Path::new(r"C:\Users\HP");
        let artifact = std::path::Path::new(r"C:\Users\HP\artgen\prompts\01.txt");
        assert!(!session_relative_blocked(artifact, root));
        let top_level = std::path::Path::new(r"C:\Users\HP\画风对照.html");
        assert!(!session_relative_blocked(top_level, root));

        let ledger = std::path::Path::new(r"C:\Users\HP\.agent-ledger\companion.json");
        assert!(session_relative_blocked(ledger, root));
        let ssh = std::path::Path::new(r"C:\Users\HP\.ssh\id_rsa");
        assert!(session_relative_blocked(ssh, root));
        let appdata = std::path::Path::new(r"C:\Users\HP\AppData\Local\Temp\a.txt");
        assert!(session_relative_blocked(appdata, root));
        let nested_git = std::path::Path::new(r"C:\Users\HP\artgen\.git\config");
        assert!(session_relative_blocked(nested_git, root));
        let env = std::path::Path::new(r"C:\Users\HP\artgen\.env");
        assert!(session_relative_blocked(env, root));
    }

    /// Vectors generated with the exact @noble/ciphers + @noble/hashes code
    /// that the phone runs. They pin HKDF info strings, AES-GCM packing and the
    /// signature canonical string across languages.
    #[test]
    fn accepts_phone_encrypted_request_vector() {
        let secret = B64
            .decode("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
            .unwrap();
        let nonce = "abcdefghijklmnopqrstuv";
        let body = b"AAECAwQFBgcICQoLSn-s3-FbF_n_Qp3PgUGYOIhpLjd9sU90txu99hVjYCfO";
        assert!(verify_signature(
            &secret,
            "POST",
            "/companion/v1/capture",
            "1700000000000",
            nonce,
            body,
            "LtRIORHrSR75PUHk44avvrijArPReUQM1aB1i4eK5ic"
        ));
        let plain = decrypt_request(&secret, nonce, body).unwrap();
        assert_eq!(String::from_utf8(plain).unwrap(), r#"{"hello":"world"}"#);
    }

    #[test]
    fn phone_decrypts_our_response_vector() {
        let secret = B64
            .decode("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
            .unwrap();
        let key = derive_key(
            &secret,
            b"ZmVlZGZlZWRmZWVkZmVlZA",
            b"logtrace-response-v1",
        )
        .unwrap();
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let packed = B64
            .decode("CwwNDg8QERITFBUWHqk-bllsJjnn1GBdUKwAHEj7uDOh-NlIp8Hp")
            .unwrap();
        let (iv, ciphertext) = packed.split_at(12);
        let plain = cipher
            .decrypt(Nonce::from_slice(iv), ciphertext)
            .unwrap();
        assert_eq!(plain, br#"{"ok":true}"#);
    }

    #[test]
    fn tampered_body_or_nonce_is_rejected() {
        let secret = B64
            .decode("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
            .unwrap();
        let nonce = "abcdefghijklmnopqrstuv";
        let body = b"AAECAwQFBgcICQoLSn-s3-FbF_n_Qp3PgUGYOIhpLjd9sU90txu99hVjYCfO";
        let signature = "LtRIORHrSR75PUHk44avvrijArPReUQM1aB1i4eK5ic";
        let mut tampered = body.to_vec();
        tampered[0] ^= 1;
        assert!(!verify_signature(
            &secret,
            "POST",
            "/companion/v1/capture",
            "1700000000000",
            nonce,
            &tampered,
            signature
        ));
        assert!(!verify_signature(
            &secret,
            "POST",
            "/companion/v1/other",
            "1700000000000",
            nonce,
            body,
            signature
        ));
        // A different nonce derives a different AES key, so decryption fails.
        assert!(decrypt_request(&secret, "zzzzzzzzzzzzzzzzzzzzzz", body).is_none());
    }

    #[test]
    fn response_nonce_is_required_for_decryption() {
        let secret = B64
            .decode("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA")
            .unwrap();
        let (nonce, packed) = encrypt_response(&secret, br#"{"ok":true}"#).unwrap();
        // Request and response use different HKDF info strings, so a response
        // body must never decrypt as a request body.
        assert!(decrypt_request(&secret, &nonce, packed.as_bytes()).is_none());
        let plain = decrypt_response_for_test(&secret, &nonce, packed.as_bytes()).unwrap();
        assert_eq!(plain, br#"{"ok":true}"#);
    }

    fn decrypt_response_for_test(secret: &[u8], nonce: &str, body: &[u8]) -> Option<Vec<u8>> {
        let packed = B64.decode(String::from_utf8_lossy(body).trim()).ok()?;
        if packed.len() < 12 + 16 {
            return None;
        }
        let (iv, ciphertext) = packed.split_at(12);
        let key = derive_key(secret, nonce.as_bytes(), b"logtrace-response-v1")?;
        let cipher = Aes256Gcm::new_from_slice(&key).ok()?;
        cipher.decrypt(Nonce::from_slice(iv), ciphertext).ok()
    }
}
