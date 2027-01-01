use super::*;
use crate::sessions::ChatMessage;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// 一次续聊的流式事件名。前端按 runId 过滤，窗口可以同时开多段对话。
const CHAT_EVENT: &str = "session-chat";

/// 支持在对话窗口里续聊的 Agent；桌面、手机与 companion 共用这一份白名单。
/// Claude Code 用 `stream-json`，Codex 用 `app-server`；其余走 ACP（Agent Client
/// Protocol）的 CLI 共用同一套常驻实现，只要登记命令与参数即可接入。
pub fn is_chattable(agent_id: &str) -> bool {
    matches!(agent_id, "claude-code" | "codex") || acp_spec(agent_id).is_some()
}

/// ACP 协议的 CLI 登记表：命令（可多个候选名）+ 启动参数。
/// 新增支持时在这里加一行，再补会话扫描/历史解析即可接入工作台。
struct AcpSpec {
    agent_id: &'static str,
    commands: &'static [&'static str],
    args: &'static [&'static str],
    /// 支持 ACP `session/list`，可以直接向 CLI 要会话列表（不用扫本地文件）。
    list_sessions: bool,
}

const ACP_AGENTS: &[AcpSpec] = &[
    AcpSpec { agent_id: "opencode", commands: &["opencode"], args: &["acp"], list_sessions: false },
    AcpSpec { agent_id: "copilot-cli", commands: &["copilot"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "gemini-cli", commands: &["gemini"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "qwen-code", commands: &["qwen"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "kimi-cli", commands: &["kimi"], args: &["acp"], list_sessions: false },
    AcpSpec { agent_id: "iflow", commands: &["iflow"], args: &["--experimental-acp"], list_sessions: false },
    AcpSpec { agent_id: "cursor", commands: &["cursor-agent"], args: &["acp"], list_sessions: false },
    AcpSpec { agent_id: "doubao", commands: &["doubao"], args: &["acp", "serve"], list_sessions: true },
    AcpSpec { agent_id: "minimax-code", commands: &["mcode"], args: &["acp"], list_sessions: true },
    AcpSpec { agent_id: "qoder-cli", commands: &["qodercli", "qoder"], args: &["--acp"], list_sessions: true },
    AcpSpec { agent_id: "codebuddy-code", commands: &["codebuddy", "cbc"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "trae-cli", commands: &["traecli", "traex"], args: &["acp", "serve"], list_sessions: true },
    AcpSpec { agent_id: "cline", commands: &["cline"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "kilo-code", commands: &["kilo"], args: &["acp"], list_sessions: false },
    AcpSpec { agent_id: "auggie", commands: &["auggie"], args: &["--acp"], list_sessions: false },
    AcpSpec { agent_id: "goose", commands: &["goose"], args: &["acp"], list_sessions: false },
    AcpSpec { agent_id: "openhands", commands: &["openhands"], args: &["acp"], list_sessions: false },
];

fn acp_spec(agent_id: &str) -> Option<&'static AcpSpec> {
    ACP_AGENTS.iter().find(|spec| spec.agent_id == agent_id)
}

/// 供 CLI 目录/会话扫描复用：返回 ACP CLI 的候选命令与参数。
pub(crate) fn acp_launch_spec(agent_id: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    acp_spec(agent_id).map(|spec| (spec.commands, spec.args))
}

pub(crate) fn acp_supports_list(agent_id: &str) -> bool {
    acp_spec(agent_id).map(|spec| spec.list_sessions).unwrap_or(false)
}

/// 只有这四个 CLI 有一次性进程解析器；其余接入的 CLI 只走常驻 ACP 进程。
fn supports_one_shot(agent_id: &str) -> bool {
    matches!(agent_id, "claude-code" | "codex" | "opencode" | "copilot-cli")
}

/// 走 ACP 协议的常驻会话。
pub(crate) fn is_acp_agent(agent_id: &str) -> bool {
    acp_spec(agent_id).is_some()
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionChatEvent {
    pub run_id: String,
    /// delta 增量文本 / tool 工具调用 / final 完整回复 / error 失败 / done 结束。
    pub kind: String,
    pub text: String,
    pub session_id: String,
    pub cost_usd: f64,
    /// 本次回复真实消耗的 token（Agent 自己上报，不做任何换算）。
    pub input_tokens: i64,
    pub output_tokens: i64,
}

#[derive(Clone, Copy, Default)]
struct Usage {
    input: i64,
    output: i64,
    cost: f64,
}

struct Running {
    /// 进程句柄留在注册表里，停止按钮可以立刻杀掉它。
    child: Arc<Mutex<Child>>,
    /// 用于快照里的「正在回复」状态，退出对话页后手机仍能看到。
    agent_id: String,
    session_id: String,
    /// 本轮用户消息，供另一端即时对齐显示用户气泡。
    prompt: String,
    /// 是否由手机端发起（决定快照里的 remote 标记与提示文案）。
    remote: bool,
    /// 常驻进程的注册键；有值时停止按钮要连常驻进程一起回收。
    warm: Option<String>,
}

/// 静默看门狗：某些 CLI（例如 opencode）在模型服务返回空响应时会不断创建
/// 空消息却不退出。超过这个时间没有任何正文/工具产出就直接终止，避免
/// 手机端永远显示「回复中」。
const SILENT_TIMEOUT_SECS: u64 = 300;

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn runs() -> &'static Mutex<HashMap<String, Running>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 对话事件版本号：每次 emit 都 +1，随快照下发给手机，另一端据此重读会话文件。
static CHAT_REVISION: AtomicU64 = AtomicU64::new(0);

pub fn chat_revision() -> u64 {
    CHAT_REVISION.load(Ordering::Relaxed)
}

/// 每段回复最近输出的文字，只保留一小段做状态预览。
fn latest_text() -> &'static Mutex<HashMap<String, String>> {
    static LATEST: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    LATEST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 快照用的「正在回复」列表；手机退出对话页后据此显示状态。
pub fn running_chats() -> Vec<crate::models::ChatRunView> {
    let runs = runs().lock().unwrap();
    let latest = latest_text().lock().unwrap();
    runs.iter()
        .map(|(run_id, running)| crate::models::ChatRunView {
            run_id: run_id.clone(),
            agent_id: running.agent_id.clone(),
            session_id: running.session_id.clone(),
            text: latest.get(run_id).cloned().unwrap_or_default(),
            prompt: running.prompt.clone(),
            remote: running.remote,
        })
        .collect()
}

/// 同一会话同时只允许一段回复：两个进程续同一个 session 会互相写乱。
fn active_sessions() -> &'static Mutex<HashSet<String>> {
    static ACTIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 被用户手动中断的 run，收尾时不再报“没有返回内容”。
fn cancelled_runs() -> &'static Mutex<HashSet<String>> {
    static CANCELLED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CANCELLED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn next_run_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{stamp}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Claude Code 的 `--session-id` 只接受标准 UUID；这里按 v4 格式拼一个，
/// 不引入额外依赖。
fn new_session_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let mut state = nanos ^ SEQ.fetch_add(1, Ordering::Relaxed).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let mut bytes = [0u8; 16];
    for slot in bytes.iter_mut() {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        *slot = (state & 0xff) as u8;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// 只读读取某个会话的历史消息。Agent 自己的会话文件是唯一真相，Log Trace
/// 只解析、不复制。
#[tauri::command]
pub async fn get_session_messages(
    agent_id: String,
    session_id: String,
    source: String,
    limit: Option<usize>,
) -> Vec<ChatMessage> {
    // ACP 回放历史要起 CLI 子进程（数秒），放到阻塞线程，别卡住主线程。
    tauri::async_runtime::spawn_blocking(move || {
        read_session_messages(&agent_id, &session_id, &source, limit.unwrap_or(400))
    })
    .await
    .unwrap_or_default()
}

/// 手机端与桌面共用：只读解析会话历史。
pub fn read_session_messages(
    agent_id: &str,
    session_id: &str,
    source: &str,
    limit: usize,
) -> Vec<ChatMessage> {
    let session = crate::models::AgentSession {
        id: session_id.to_string(),
        agent_id: agent_id.to_string(),
        source: source.to_string(),
        ..Default::default()
    };
    crate::sessions::read_messages(&session, limit.clamp(1, 2000))
}

/// 把附件路径拼进 prompt。CLI 自己会按需读取文件，Log Trace 不做内联转述，
/// 避免把 PDF / 图片 / HTML 变成又长又没用的文本。
pub fn with_attachments(text: &str, attachments: &[String]) -> String {
    let mut out = text.trim().to_string();
    let files: Vec<&str> = attachments
        .iter()
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .collect();
    if files.is_empty() {
        return out;
    }
    out.push_str("\n\n[Log Trace 附件]\n");
    for (index, path) in files.iter().enumerate() {
        out.push_str(&format!("{}. {}\n", index + 1, path));
    }
    out.push_str("请按需读取上述文件，不要整段复述原文；如果需要展示或交付，请直接生成文件，并在回复最后列出产物的绝对路径。");
    out
}

/// 把一条消息续接到 Agent 自己的会话里；`session_id` 为空表示新建会话。
#[tauri::command]
pub fn send_session_message(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    cwd: String,
    text: String,
    read_only: Option<bool>,
    attachments: Option<Vec<String>>,
) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let text = with_attachments(&text, &attachments.unwrap_or_default());
    start_chat(
        Some(app),
        &agent_id,
        &session_id,
        &cwd,
        &text,
        read_only.unwrap_or(false),
        false,
    )
}

/// 桌面窗口与手机端共用的启动逻辑。`remote` 为真时把事件写进缓冲区，
/// 供 companion 轮询而不是 Tauri 事件。
pub fn start_chat(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
    remote: bool,
) -> Result<String, String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("消息不能为空".into());
    }
    if !is_chattable(agent_id) {
        return Err(format!("{agent_id} 暂不支持在对话窗口里续聊"));
    }
    // 扫描层已经剔除无路径会话；这里兜住旧快照或手机端缓存传来的条目，
    // 避免 CLI 落到错误目录后接不上原对话。
    if !session_id.trim().is_empty() && cwd.trim().is_empty() {
        return Err("该会话没有记录工作目录，无法续聊".into());
    }
    let agent = agent_id.to_string();
    // 通用 CLI 对话不强制选项目文件夹：新建会话没给目录时落在用户主目录，
    // 和直接在终端里敲 CLI 一样；已有会话仍必须带原工作目录，避免接错上下文。
    let cwd = if cwd.trim().is_empty() {
        crate::paths::home().to_string_lossy().to_string()
    } else {
        cwd.to_string()
    };

    if !session_id.trim().is_empty() {
        // 新消息发出后旧历史缓存立刻作废，回复结束后由 emit("done") 再清一次。
        crate::acp_sessions::invalidate_history(&agent, &session_id);
    }
    if session_id.trim().is_empty() {
        // 新建会话：Claude / Copilot 由我们指定 UUID，Codex / OpenCode 由它自己生成。
        let fresh_id = match agent.as_str() {
            "claude-code" | "copilot-cli" => new_session_id(),
            _ => String::new(),
        };
        let run_id = begin_run(&agent, &fresh_id)?;
        // 所有 run 都保留事件缓冲区：另一端（手机或电脑）都能按 runId 拉取完整正文。
        remember_run(&run_id);
        let thread = run_id.clone();
        std::thread::spawn(move || {
            run_chat(app, thread, agent, fresh_id, cwd, text, read_only, true, remote);
        });
        return Ok(run_id);
    }

    let session = session_id.to_string();
    let run_id = begin_run(&agent, &session)?;
    remember_run(&run_id);
    let thread = run_id.clone();
    std::thread::spawn(move || {
        run_chat(app, thread, agent, session, cwd, text, read_only, false, remote);
    });
    Ok(run_id)
}

/// 手机端入口：事件仍写缓冲区，同时带上桌面窗口句柄，让电脑端能立刻
/// 看到「正在思考」和正文（快照本身不写账本，不会触发 ledger-changed）。
pub fn start_remote_chat(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
) -> Result<String, String> {
    start_chat(app, agent_id, session_id, cwd, text, read_only, true)
}

/// 手机端列出可续聊的会话；`fresh` 为真时绕过扫描缓存。
pub fn list_chat_sessions(fresh: bool) -> Vec<crate::models::AgentSession> {
    if fresh {
        crate::sessions::scan_fresh()
    } else {
        crate::sessions::scan()
    }
}

/// 同一会话只允许一段回复在跑；登记失败说明它还在输出。
fn begin_run(agent_id: &str, session_id: &str) -> Result<String, String> {
    let key = format!("{agent_id}:{session_id}");
    let mut active = active_sessions().lock().unwrap();
    if !active.insert(key) {
        return Err("这个会话正在回复中，等它结束或先点停止".into());
    }
    Ok(next_run_id())
}

fn end_run(agent_id: &str, session_id: &str) {
    active_sessions()
        .lock()
        .unwrap()
        .remove(&format!("{agent_id}:{session_id}"));
}

/// 手机等远程端通过 companion 读取的一段对话事件。桌面窗口走 Tauri 事件，
/// 远程端走这个缓冲区，两者共用同一套解析结果。
fn remote_buffers() -> &'static Mutex<HashMap<String, Vec<SessionChatEvent>>> {
    static BUFFERS: OnceLock<Mutex<HashMap<String, Vec<SessionChatEvent>>>> = OnceLock::new();
    BUFFERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn remote_done() -> &'static Mutex<HashSet<String>> {
    static DONE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    DONE.get_or_init(|| Mutex::new(HashSet::new()))
}

const REMOTE_BUFFER_KEEP: usize = 24;

fn remember_run(run_id: &str) {
    let mut buffers = remote_buffers().lock().unwrap();
    buffers.insert(run_id.to_string(), Vec::new());
    // 只保留最近的若干段，避免长时间运行后无限增长。
    while buffers.len() > REMOTE_BUFFER_KEEP {
        if let Some(oldest) = buffers.keys().next().cloned() {
            buffers.remove(&oldest);
            remote_done().lock().unwrap().remove(&oldest);
        }
    }
}

/// 对话事件的唤醒信号：手机端长轮询有新事件时立刻返回，不用固定间隔轮询。
fn chat_signal() -> &'static (Mutex<u64>, std::sync::Condvar) {
    static SIGNAL: OnceLock<(Mutex<u64>, std::sync::Condvar)> = OnceLock::new();
    SIGNAL.get_or_init(|| (Mutex::new(0), std::sync::Condvar::new()))
}

fn notify_chat_waiters() {
    let (lock, cv) = chat_signal();
    if let Ok(mut revision) = lock.lock() {
        *revision = revision.wrapping_add(1);
        cv.notify_all();
    }
}

/// 供 companion 轮询：返回 since 之后的增量事件以及是否已经结束。
/// `wait_ms > 0` 时在没有新事件时最多等待这么久，新事件一到立刻返回。
pub fn poll_remote_chat(
    run_id: &str,
    since: usize,
    limit: usize,
    wait_ms: u64,
) -> (Vec<SessionChatEvent>, bool) {
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_millis(wait_ms.min(2000));
    loop {
        let (events, done) = {
            let buffers = remote_buffers().lock().unwrap();
            let list = buffers.get(run_id);
            let events = list
                .map(|items| {
                    items
                        .iter()
                        .skip(since)
                        .take(limit.clamp(1, 400))
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let total = list.map(|items| items.len()).unwrap_or(0);
            let missing = list.is_none();
            let finished = remote_done().lock().unwrap().contains(run_id);
            // 只有把缓冲区里的事件全部取完才报 done，避免长回复一次取不完时
            // 调用方提前收尾、丢掉后半段正文；缓冲区已回收时也按结束处理，
            // 防止客户端对着不存在的 run 一直轮询。
            let done = missing || (finished && since + events.len() >= total);
            (events, done)
        };
        if !events.is_empty() || done || wait_ms == 0 || std::time::Instant::now() >= deadline {
            return (events, done);
        }
        let (lock, cv) = chat_signal();
        if let Ok(guard) = lock.lock() {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if !remaining.is_zero() {
                let _ = cv.wait_timeout(guard, remaining.min(std::time::Duration::from_millis(80)));
            }
        }
    }
}

pub fn remote_chat_known(run_id: &str) -> bool {
    remote_buffers().lock().unwrap().contains_key(run_id)
}

/// 桌面端查看另一端发起的回复时，按 runId 拉取完整事件流（与手机端 chat/poll 同源）。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPoll {
    pub events: Vec<SessionChatEvent>,
    pub done: bool,
}

#[tauri::command]
pub fn poll_session_chat(
    run_id: String,
    since: Option<usize>,
    wait_ms: Option<u64>,
) -> ChatPoll {
    let (events, done) = poll_remote_chat(
        &run_id,
        since.unwrap_or(0),
        200,
        wait_ms.unwrap_or(0),
    );
    ChatPoll { events, done }
}

/// 桌面端与手机端刷新的节流表：对话没有账本写入，靠轻量事件同步「正在思考」与工具状态。
/// 1.5 秒足够让桌面端看到进度，又不会在高频流式输出时把快照接口打爆。
const CHAT_PING_MS: u64 = 1500;

fn chat_pings() -> &'static Mutex<HashMap<String, u64>> {
    static PINGS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    PINGS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ping_desktop(app: Option<&tauri::AppHandle>, run_id: &str, force: bool) -> bool {
    let Some(app) = app else { return false };
    let now = now_millis();
    {
        let mut pings = chat_pings().lock().unwrap();
        if !force {
            if let Some(last) = pings.get(run_id) {
                if now.saturating_sub(*last) < CHAT_PING_MS {
                    return false;
                }
            }
        }
        pings.insert(run_id.to_string(), now);
    }
    use tauri::Emitter;
    let _ = app.emit("chat-activity", serde_json::json!({ "runId": run_id }));
    true
}

fn emit(
    app: Option<&tauri::AppHandle>,
    run_id: &str,
    kind: &str,
    text: &str,
    session_id: &str,
    usage: Usage,
) {
    CHAT_REVISION.fetch_add(1, Ordering::Relaxed);
    let payload = SessionChatEvent {
        run_id: run_id.to_string(),
        kind: kind.to_string(),
        text: text.to_string(),
        session_id: session_id.to_string(),
        cost_usd: usage.cost,
        input_tokens: usage.input,
        output_tokens: usage.output,
    };
    if let Some(buffer) = remote_buffers().lock().unwrap().get_mut(run_id) {
        buffer.push(payload.clone());
    }
    // 所有 run 结束时都登记 done：电脑端和手机端都能通过轮询拿到完整结果。
    if kind == "done" {
        remote_done().lock().unwrap().insert(run_id.to_string());
        if !session_id.trim().is_empty() {
            crate::acp_sessions::invalidate_history_session(session_id);
        }
    }
    // 只保留最近 200 字做快照预览，避免状态接口把整段回复搬来搬去。
    if matches!(kind, "delta" | "final") {
        if let Ok(mut latest) = latest_text().lock() {
            let entry = latest.entry(run_id.to_string()).or_default();
            if kind == "final" {
                *entry = text.to_string();
            } else {
                entry.push_str(text);
            }
            if entry.chars().count() > 200 {
                *entry = entry.chars().skip(entry.chars().count() - 200).collect();
            }
        }
    }
    if let Some(app) = app {
        use tauri::Emitter;
        let _ = app.emit(CHAT_EVENT, payload);
        // 对话事件不会写账本，但会改变快照里的 chatRuns；不让缓存失效的话，
        // 桌面端刷新可能拿到旧状态，看起来就像卡顿。
        crate::commands::invalidate_snapshot_cache();
        let significant = matches!(kind, "tool" | "final" | "done" | "error");
        // 工具和收尾事件立即刷新；纯文本增量只做桌面端节流预览，不唤醒全量快照。
        let _ = ping_desktop(Some(app), run_id, significant);
        if significant {
            // 手机端正文通过 /chat/poll 直读事件缓冲区，只有状态类事件才唤醒快照。
            crate::companion::notify_change();
        }
    }
    // 唤醒正在 /companion/v1/chat/poll 等待的手机端，new delta 立即可取。
    notify_chat_waiters();
}

fn run_chat(
    app: Option<tauri::AppHandle>,
    run_id: String,
    agent_id: String,
    session_id: String,
    cwd: String,
    text: String,
    read_only: bool,
    fresh: bool,
    remote: bool,
) {
    // 优先走常驻进程：同一会话复用进程，省掉每次启动与握手。
    // 原生协议的四个 CLI 握手失败时回退一次性进程；新增的 ACP CLI 没有一次性
    // 解析器，直接给出明确错误，避免误走 Codex 的启动参数。
    if is_chattable(&agent_id) {
        match run_chat_warm(
            app.clone(),
            &run_id,
            &agent_id,
            &session_id,
            &cwd,
            &text,
            read_only,
            fresh,
            remote,
        ) {
            Ok(()) => return,
            Err(warm_error) => {
                if !supports_one_shot(&agent_id) {
                    end_run(&agent_id, &session_id);
                    let detail = if warm_error.trim().is_empty() {
                        match cli_command(&agent_id) {
                            Ok(_) => "请确认该 CLI 已完成登录，且当前版本支持 ACP 模式。".to_string(),
                            Err(error) => error,
                        }
                    } else if warm_error.to_lowercase().contains("auth") {
                        // 把 CLI 自己返回的未登录原因带给用户，而不是只给一句笼统提示。
                        format!("{warm_error}（该 CLI 尚未登录：点工作台里的「登录」完成登录后重试）")
                    } else {
                        warm_error
                    };
                    emit(
                        app.as_ref(),
                        &run_id,
                        "error",
                        &format!("常驻会话启动失败：{detail}"),
                        &session_id,
                        Usage::default(),
                    );
                    emit(app.as_ref(), &run_id, "done", "", &session_id, Usage::default());
                    return;
                }
            }
        }
    }

    // Copilot 的 token 用量不在 stdout 里，只写进 --usage-output-file；
    // 每段对话一个临时文件，读完即删。
    let usage_file = if agent_id == "copilot-cli" {        let dir = paths::ledger_home().join("scripts");
        let _ = fs::create_dir_all(&dir);
        Some(dir.join(format!("copilot-{run_id}.json")))
    } else {
        None
    };
    let spawned = spawn_cli(
        &agent_id,
        &session_id,
        &cwd,
        &text,
        read_only,
        fresh,
        usage_file.as_deref(),
    );
    let mut child = match spawned {
        Ok(child) => child,
        Err(err) => {
            end_run(&agent_id, &session_id);
            emit(app.as_ref(), &run_id, "error", &err, &session_id, Usage::default());
            emit(app.as_ref(), &run_id, "done", "", &session_id, Usage::default());
            if remote {
                remote_done().lock().unwrap().insert(run_id.clone());
            }
            return;
        }
    };

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let mut session_out = session_id.clone();
    let mut usage = Usage::default();
    let mut collected = String::new();
    let mut saw_delta = false;

    let child = Arc::new(Mutex::new(child));
    runs()
        .lock()
        .unwrap()
        .insert(
            run_id.clone(),
            Running {
                child: Arc::clone(&child),
                agent_id: agent_id.clone(),
                session_id: session_id.clone(),
                prompt: text.chars().take(4000).collect(),
                remote,
                warm: None,
            },
        );
    // 让手机端立即看到「回复中」状态。
    crate::companion::notify_change();
    // 电脑端也立刻刷新一次，手机发起的对话不必等到第一个正文。
    ping_desktop(app.as_ref(), &run_id, true);

    // 只看「真正的产出」：正文或工具调用会刷新时间戳，而 opencode 的空转
    // 每一步只发 step_start/step_finish，不会刷新，于是会被看门狗终止。
    let progress = Arc::new(AtomicU64::new(now_millis()));
    let silent_killed = Arc::new(AtomicBool::new(false));
    if agent_id != "copilot-cli" {
        let progress = Arc::clone(&progress);
        let silent_killed = Arc::clone(&silent_killed);
        let watched = Arc::clone(&child);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let exited = {
                let mut guard = watched.lock().unwrap();
                !matches!(guard.try_wait(), Ok(None))
            };
            if exited {
                break;
            }
            let idle = now_millis().saturating_sub(progress.load(Ordering::SeqCst));
            if idle > SILENT_TIMEOUT_SECS * 1000 {
                silent_killed.store(true, Ordering::SeqCst);
                let _ = watched.lock().unwrap().kill();
                break;
            }
        });
    }

    if let Some(mut pipe) = stdin {
        // Claude / Codex 从 stdin 读提示词；opencode、copilot 用命令行参数收，
        // 这里只把 stdin 关掉，让它们不会等输入。
        if matches!(agent_id.as_str(), "claude-code" | "codex") {
            let _ = pipe.write_all(text.as_bytes());
            let _ = pipe.flush();
        }
        // 关闭 stdin 让 CLI 认为输入结束，开始执行。
        drop(pipe);
    }

    // stderr 单独读走，避免管道写满让子进程卡死。
    let stderr_text = Arc::new(Mutex::new(String::new()));
    let stderr_handle = stderr.map(|pipe| {
        let sink = Arc::clone(&stderr_text);
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().flatten() {
                if let Ok(mut guard) = sink.lock() {
                    guard.push_str(&line);
                    guard.push('\n');
                }
            }
        })
    });

    // opencode 在模型返回空响应时会连续空转：每一步只有 step_start/step_finish。
    // 连续 20 步没有任何正文或工具调用就判定为空转，立刻终止而不是干等五分钟。
    let empty_loop = Arc::new(AtomicBool::new(false));
    let mut empty_steps: u32 = 0;

    if let Some(pipe) = stdout {
        // Copilot 的 -p 模式输出纯文本，末尾带一段统计块；其余 CLI 走逐行 JSON。
        let json_stream = matches!(agent_id.as_str(), "claude-code" | "codex" | "opencode");
        let mut tail_seen = false;
        for line in BufReader::new(pipe).lines().flatten() {
            let trimmed = line.trim();
            if trimmed.contains("text") || trimmed.contains("tool") || trimmed.contains("command") {
                progress.store(now_millis(), Ordering::SeqCst);
            }
            if agent_id == "opencode" {
                if trimmed.contains("\"type\":\"step_start\"") {
                    empty_steps += 1;
                    if empty_steps > 20 {
                        empty_loop.store(true, Ordering::SeqCst);
                        let _ = child.lock().unwrap().kill();
                        break;
                    }
                } else if trimmed.contains("\"type\":\"text\"")
                    || trimmed.contains("\"type\":\"tool")
                {
                    empty_steps = 0;
                }
            }
            if !json_stream {
                if trimmed.is_empty() {
                    continue;
                }
                if copilot_summary_line(trimmed) {
                    tail_seen = true;
                    continue;
                }
                if tail_seen {
                    continue;
                }
                collected.push_str(trimmed);
                collected.push('\n');
                saw_delta = true;
                emit(
                    app.as_ref(),
                    &run_id,
                    "delta",
                    &format!("{trimmed}\n"),
                    &session_out,
                    usage,
                );
                continue;
            }
            if trimmed.is_empty() || !trimmed.starts_with('{') {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                continue;
            };
            match agent_id.as_str() {
                "claude-code" => handle_claude(
                    app.as_ref(),
                    &run_id,
                    &value,
                    &mut collected,
                    &mut saw_delta,
                    &mut session_out,
                    &mut usage,
                ),
                "codex" => handle_codex(
                    app.as_ref(),
                    &run_id,
                    &value,
                    &mut collected,
                    &mut saw_delta,
                    &mut session_out,
                    &mut usage,
                ),
                "opencode" => handle_opencode(
                    app.as_ref(),
                    &run_id,
                    &value,
                    &mut collected,
                    &mut saw_delta,
                    &mut session_out,
                    &mut usage,
                ),
                _ => {}
            }
        }
    }

    if let Some(handle) = stderr_handle {
        let _ = handle.join();
    }
    let _ = child.lock().unwrap().wait();
    runs().lock().unwrap().remove(&run_id);
    latest_text().lock().unwrap().remove(&run_id);
    chat_pings().lock().unwrap().remove(&run_id);
    end_run(&agent_id, &session_id);
    // 回复结束也要唤醒手机，把「回复中」状态撤销。
    crate::companion::notify_change();
    let cancelled = cancelled_runs().lock().unwrap().remove(&run_id);
    // Copilot 结束时把 --usage-output-file 里的真实用量读出来。
    if let Some(path) = usage_file.as_deref() {
        apply_copilot_usage(path, &mut usage);
        let _ = fs::remove_file(path);
    }

    let stderr_text = stderr_text.lock().map(|s| s.trim().to_string()).unwrap_or_default();
    if cancelled {
        if !collected.trim().is_empty() {
            emit(app.as_ref(), &run_id, "final", collected.trim_end(), &session_out, usage);
        }
        crate::usage::record_chat_run(&agent_id, &cwd, &session_out, &run_id, "", usage.input, usage.output);
        emit(app.as_ref(), &run_id, "done", "", &session_out, usage);
        return;
    }
    if collected.trim().is_empty() {
        let message = if empty_loop.load(Ordering::SeqCst) {
            "Agent 连续多步没有返回任何内容，已自动终止。通常是模型服务返回空响应或会话上下文已损坏；请检查 CLI 的模型配置，或新建一个会话重试。".to_string()
        } else if silent_killed.load(Ordering::SeqCst) {
            format!(
                "Agent 连续 {} 分钟没有任何输出，已自动终止。常见原因是模型服务返回空响应或会话上下文已损坏；请检查 CLI 的模型配置，或新建一个会话重试。",
                SILENT_TIMEOUT_SECS / 60
            )
        } else if stderr_text.is_empty() {
            "Agent 没有返回任何内容".to_string()
        } else {
            stderr_text
        };
        emit(app.as_ref(), &run_id, "error", &message, &session_out, usage);
    } else {
        emit(app.as_ref(), &run_id, "final", collected.trim_end(), &session_out, usage);
        if empty_loop.load(Ordering::SeqCst) {
            emit(
                app.as_ref(),
                &run_id,
                "error",
                "Agent 连续多步没有返回任何内容，已自动终止。",
                &session_out,
                usage,
            );
        } else if silent_killed.load(Ordering::SeqCst) {
            emit(
                app.as_ref(),
                &run_id,
                "error",
                &format!(
                    "Agent 连续 {} 分钟没有继续输出，已自动终止。",
                    SILENT_TIMEOUT_SECS / 60
                ),
                &session_out,
                usage,
            );
        }
    }
    crate::usage::record_chat_run(&agent_id, &cwd, &session_out, &run_id, "", usage.input, usage.output);
    emit(app.as_ref(), &run_id, "done", "", &session_out, usage);
}

// ---------------------------------------------------------------------------
// 常驻会话进程
//
// 一次性 `-p` 进程每条消息都要重新启动 CLI、登录、握手、读会话文件，几秒钟
// 就这么没了。Claude Code 支持 `--input-format stream-json`，Codex 自带
// `app-server`，两者都能在同一进程里连续跑多轮。这里按「Agent + 会话」维持
// 一个长期进程，消息直接写进去，正文照旧走 emit 分发到桌面和手机。
// ---------------------------------------------------------------------------

/// 常驻进程空闲这么久就回收，避免开过的会话一直占内存。
const WARM_IDLE_SECS: u64 = 15 * 60;

struct WarmTurn {
    run_id: String,
    /// begin_run 时用的会话键（新建的 Codex 会话这时还是空串）。
    lock_session: String,
    /// 真实会话 id：CLI 可能在第一轮之后才告诉我们。
    session_out: String,
    collected: String,
    saw_delta: bool,
    /// 下一步正文前是否需要补一个空行（步骤/工具调用把同一轮回复分成了多段）。
    needs_break: bool,
    /// ACP 最近一条消息的 messageId；变化说明进入了下一个回复段。
    last_update_message: String,
    usage: Usage,
    last_activity: u64,
    done: std::sync::mpsc::Sender<Result<(), String>>,
    /// 这一轮是不是全新会话：结束时把草稿会话的模型偏好迁到真实会话 id。
    fresh_draft: bool,
}

#[derive(Default)]
struct WarmState {
    /// Codex 的 thread id（Claude 用 session id）。
    thread_id: String,
    active: Option<WarmTurn>,
    next_id: u64,
    /// 当前会话实际使用的模型（Claude 从 init/assistant 事件学，Codex 从
    /// thread/start、thread/resume 学，ACP 从 configOptions 同步）。
    current_model: String,
}

struct WarmSession {
    agent_id: String,
    cwd: String,
    read_only: bool,
    app: Option<tauri::AppHandle>,
    child: Arc<Mutex<Child>>,
    stdin: Mutex<std::process::ChildStdin>,
    state: Mutex<WarmState>,
    responses: Mutex<HashMap<u64, std::sync::mpsc::Sender<serde_json::Value>>>,
    /// ACP（OpenCode / Copilot）的模型配置：可选列表与当前值。
    acp_model: Mutex<Option<AcpModelConfig>>,
    /// Claude Code 的控制请求响应等待表（request_id → 等待者）。
    control_waiters: Mutex<HashMap<String, std::sync::mpsc::Sender<serde_json::Value>>>,
    last_used: AtomicU64,

}

fn warms() -> &'static Mutex<HashMap<String, Arc<WarmSession>>> {
    static WARMS: OnceLock<Mutex<HashMap<String, Arc<WarmSession>>>> = OnceLock::new();
    WARMS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn warm_key(agent_id: &str, session_id: &str) -> String {
    format!("{agent_id}|{session_id}")
}

/// 结束常驻进程连同它拉起的 CLI 子进程（Windows 上 `cmd /C xxx.cmd` 会多一层进程）。
fn kill_warm_process(warm: &WarmSession) {
    if let Ok(mut child) = warm.child.lock() {
        let pid = child.id().to_string();
        if !crate::platform::kill_process_tree(&pid) {
            let _ = child.kill();
        }
    }
}

fn warm_write(warm: &WarmSession, value: &serde_json::Value) -> Result<(), String> {
    let mut stdin = warm.stdin.lock().map_err(|_| "常驻进程输入已关闭")?;
    let mut line = serde_json::to_string(value).map_err(|e| format!("序列化消息失败：{e}"))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .and_then(|_| stdin.flush())
        .map_err(|e| format!("写入常驻进程失败：{e}"))
}

/// 用户等待审批的上限：超时按「取消」回给 Agent，避免回合永久挂起。
const PERMISSION_TIMEOUT_SECS: u64 = 180;

/// 一条待审批记录：前端可能当时不在对话页，所以连同弹窗内容一起存着。
struct PendingPermission {
    sender: std::sync::mpsc::Sender<Option<String>>,
    payload: serde_json::Value,
}

/// 待审批的工具调用：permission_id → 等待中的回合 + 弹窗内容。
fn permission_waiters() -> &'static Mutex<HashMap<String, PendingPermission>> {
    static WAITERS: OnceLock<Mutex<HashMap<String, PendingPermission>>> = OnceLock::new();
    WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_permission_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    format!("perm{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

/// 前端点了「允许 / 拒绝」：把选中的 optionId 交给等待中的回合。
#[tauri::command]
pub fn resolve_chat_permission(permission_id: String, option_id: String) -> Result<(), String> {
    let pending = permission_waiters()
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&permission_id)
        .ok_or_else(|| "这个审批已经结束，Agent 可能已超时或换了一步".to_string())?;
    pending
        .sender
        .send(Some(option_id))
        .map_err(|_| "审批通道已关闭".to_string())
}

/// 复制当前仍待处理的审批：对话页重新打开时不必等新事件。
#[tauri::command]
pub fn list_chat_permissions() -> Vec<serde_json::Value> {
    permission_waiters()
        .lock()
        .map(|waiters| {
            waiters
                .values()
                .map(|pending| pending.payload.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn warm_notify(warm: &WarmSession, method: &str, params: serde_json::Value) -> Result<(), String> {    warm_write(
        warm,
        &serde_json::json!({"jsonrpc":"2.0","method":method,"params":params}),
    )
}

/// 给 Codex 发一条 JSON-RPC 请求并等响应。Claude 不需要这一步。
fn warm_request(
    warm: &WarmSession,
    method: &str,
    params: serde_json::Value,
    timeout_ms: u64,
) -> Result<serde_json::Value, String> {
    let id = {
        let mut state = warm.state.lock().map_err(|_| "常驻进程状态损坏")?;
        state.next_id += 1;
        state.next_id
    };
    let (tx, rx) = std::sync::mpsc::channel();
    warm.responses.lock().unwrap().insert(id, tx);
    warm_write(
        warm,
        &serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
    )?;
    match rx.recv_timeout(std::time::Duration::from_millis(timeout_ms)) {
        Ok(value) => {
            if let Some(error) = value.get("error") {
                let message = error
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("未知错误");
                return Err(format!("{method} 失败：{message}"));
            }
            Ok(value.get("result").cloned().unwrap_or_default())
        }
        Err(_) => {
            warm.responses.lock().unwrap().remove(&id);
            Err(format!("{method} 超时"))
        }
    }
}

/// 扫描 opencode.json 文本，按出现顺序取出 `"provider"` 对象里的顶层键。
/// 不依赖 serde_json 的键顺序（默认排序会丢掉用户添加 provider 的先后）。
fn provider_order(text: &str) -> Vec<String> {
    let Some(key) = text.find("\"provider\"") else {
        return Vec::new();
    };
    let Some(rel_open) = text[key..].find('{') else {
        return Vec::new();
    };
    let bytes = text.as_bytes();
    let mut i = key + rel_open + 1;
    let mut depth = 1usize;
    let mut out = Vec::new();
    while i < bytes.len() && depth > 0 {
        match bytes[i] {
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                depth -= 1;
                i += 1;
            }
            b'"' => {
                let start = i + 1;
                let mut j = start;
                while j < bytes.len() {
                    if bytes[j] == b'\\' {
                        j += 2;
                        continue;
                    }
                    if bytes[j] == b'"' {
                        break;
                    }
                    j += 1;
                }
                if j >= bytes.len() {
                    break;
                }
                let token = &text[start..j];
                let mut k = j + 1;
                while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if depth == 1 && k < bytes.len() && bytes[k] == b':' {
                    out.push(token.to_string());
                }
                i = j + 1;
            }
            _ => i += 1,
        }
    }
    out
}

/// opencode 配置里的模型线索：（顶层显式 model，按配置顺序的自定义 provider id）。
fn opencode_config_hints() -> (Option<String>, Vec<String>) {
    let dir = paths::home().join(".config").join("opencode");
    for name in ["opencode.json", "opencode.jsonc", "config.json"] {
        let Ok(text) = fs::read_to_string(dir.join(name)) else {
            continue;
        };
        let model = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| value.get("model").and_then(|v| v.as_str()).map(|s| s.to_string()));
        let providers = provider_order(&text);
        if model.is_some() || !providers.is_empty() {
            return (model, providers);
        }
    }
    (None, Vec::new())
}

/// 从 opencode 自己的数据库里找最近一次成功用过的非内置模型。
fn opencode_last_used_model() -> Option<String> {
    let db = paths::home()
        .join(".local")
        .join("share")
        .join("opencode")
        .join("opencode.db");
    if !db.is_file() {
        return None;
    }
    let conn = rusqlite::Connection::open_with_flags(
        &db,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let mut stmt = conn
        .prepare(
            "SELECT json_extract(data,'$.providerID'), json_extract(data,'$.modelID') \
             FROM message WHERE json_extract(data,'$.role')='assistant' \
             AND json_extract(data,'$.providerID') IS NOT NULL \
             AND json_extract(data,'$.providerID') NOT IN ('', 'opencode') \
             AND json_extract(data,'$.modelID') IS NOT NULL \
             AND json_extract(data,'$.modelID') != '' \
             ORDER BY time_created DESC LIMIT 1",
        )
        .ok()?;
    let mut rows = stmt.query([]).ok()?;
    let row = rows.next().ok()??;
    let provider: String = row.get(0).ok()?;
    let model: String = row.get(1).ok()?;
    if provider.trim().is_empty() || model.trim().is_empty() {
        return None;
    }
    Some(format!("{provider}/{model}"))
}

/// opencode 默认模型可能是已限流的 `opencode/*` 免费模型；若用户在 opencode.json 里
/// 配过自定义提供方，或历史里用过其它模型，就自动切到那个可用模型。
fn opencode_model_choice(result: &serde_json::Value) -> Option<String> {
    let model_opt = result
        .get("configOptions")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|opt| opt.get("id").and_then(|v| v.as_str()) == Some("model"))?;
    let current = model_opt
        .get("currentValue")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let values: Vec<&str> = model_opt
        .get("options")
        .and_then(|v| v.as_array())?
        .iter()
        .filter_map(|opt| opt.get("value").and_then(|v| v.as_str()))
        .collect();
    if values.is_empty() {
        return None;
    }
    let (explicit, providers) = opencode_config_hints();
    if let Some(model) = explicit {
        if values.contains(&model.as_str()) && model != current {
            return Some(model);
        }
    }
    if !current.starts_with("opencode/") {
        return None;
    }
    if let Some(last) = opencode_last_used_model() {
        if values.contains(&last.as_str()) {
            return Some(last);
        }
    }
    for provider in providers.iter().rev() {
        let prefix = format!("{provider}/");
        if let Some(hit) = values.iter().find(|value| value.starts_with(&prefix)) {
            return Some((*hit).to_string());
        }
    }
    None
}

// ---------------------------------------------------------------------------
// 会话内切换模型
//
// 四个 CLI 的切换方式各不相同，这里统一成「模型列表 + 当前模型 + 切换」：
// - Claude Code：stream-json 控制协议 control_request `set_model`，列表来自
//   settings.json 里的别名映射；重启常驻进程时用 `--model` 带上偏好。
// - Codex：app-server 的 `model/list` 列出模型，`turn/start` 的 `model` 参数
//   覆盖本轮及后续轮次；偏好保存在 Log Trace 自己的 session-models.json。
// - OpenCode / Copilot（ACP）：`session/set_config_option` 切 model，列表来自
//   session/load、session/new 或切换响应里的 configOptions。
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub value: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
}

/// 模型之外的原生会话选项：思考强度、子 Agent 开关、ACP 模式/权限等。
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionOptionInfo {
    /// 选项标识：effort / subagent 或 ACP 的 configId（mode、reasoning_effort 等）。
    pub id: String,
    /// 界面上的中文控件名，例如「思考强度」「子 Agent」。
    pub label: String,
    /// effort / subagent / mode / select，前端据此选图标。
    pub kind: String,
    /// 当前生效值的显示名。
    pub current: String,
    /// 与 `options` 中某项的 value 对应。
    pub selected: String,
    #[serde(default)]
    pub options: Vec<ModelOption>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub editable: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionModelInfo {
    pub agent_id: String,
    /// 当前生效模型的显示名。
    pub current: String,
    /// 与 `models` 中某项的 value 对应；为空表示当前不在列表里（CLI 默认模型）。
    pub selected: String,
    pub models: Vec<ModelOption>,
    /// 给界面显示的提示，例如「当前账号只提供一个模型」。
    #[serde(default)]
    pub note: String,
    /// 是否有可切换的模型。
    #[serde(default)]
    pub editable: bool,
    /// 其它可在当前对话里内联切换的原生选项。
    #[serde(default)]
    pub options: Vec<SessionOptionInfo>,
}

#[derive(Clone, Default)]
struct AcpConfigEntry {
    id: String,
    name: String,
    category: String,
    current: String,
    options: Vec<ModelOption>,
}

#[derive(Clone, Default)]
struct AcpModelConfig {
    current: String,
    options: Vec<ModelOption>,
    configs: Vec<AcpConfigEntry>,
}

/// 草稿会话（`draft-*` 或空 id）统一按空串处理，和 warm 进程的会话键一致。
fn normalize_session_id(session_id: &str) -> String {
    let trimmed = session_id.trim();
    if trimmed.is_empty() || trimmed.starts_with("draft-") {
        String::new()
    } else {
        trimmed.to_string()
    }
}

fn pref_key(agent_id: &str, session_id: &str) -> String {
    format!("{agent_id}|{}", normalize_session_id(session_id))
}

fn valid_model_value(model: &str) -> bool {
    let trimmed = model.trim();
    !trimmed.is_empty()
        && trimmed.chars().count() <= 160
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-_:/@[]+()#,~".contains(c))
}

fn model_prefs_loaded() -> &'static Mutex<Option<HashMap<String, String>>> {
    static PREFS: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();
    PREFS.get_or_init(|| Mutex::new(None))
}

fn model_prefs_path() -> PathBuf {
    paths::ledger_home().join("session-models.json")
}

fn ensure_model_prefs(guard: &mut Option<HashMap<String, String>>) {
    if guard.is_none() {
        let loaded = fs::read_to_string(model_prefs_path())
            .ok()
            .and_then(|text| serde_json::from_str::<HashMap<String, String>>(&text).ok())
            .unwrap_or_default();
        *guard = Some(loaded);
    }
}

fn with_model_prefs<T>(edit: impl FnOnce(&mut HashMap<String, String>) -> T) -> T {
    let mut guard = model_prefs_loaded().lock().unwrap_or_else(|e| e.into_inner());
    ensure_model_prefs(&mut guard);
    let map = guard.as_mut().expect("prefs initialized");
    let out = edit(map);
    if let Ok(text) = serde_json::to_string_pretty(&*map) {
        let path = model_prefs_path();
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(&path, text);
    }
    out
}

fn model_pref(agent_id: &str, session_id: &str) -> Option<String> {
    let key = pref_key(agent_id, session_id);
    let value = {
        let mut guard = model_prefs_loaded().lock().unwrap_or_else(|e| e.into_inner());
        ensure_model_prefs(&mut guard);
        guard.as_ref().and_then(|map| map.get(&key).cloned())
    };
    value.filter(|v| !v.trim().is_empty())
}

/// 启动常驻进程时查偏好：全新会话读草稿键 `agent|`，已有会话按会话 id。
fn model_pref_for_spawn(agent_id: &str, session_id: &str, fresh: bool) -> Option<String> {
    if fresh {
        model_pref(agent_id, "")
    } else {
        model_pref(agent_id, session_id)
    }
}

fn save_model_pref(agent_id: &str, session_id: &str, model: Option<&str>) {
    let key = pref_key(agent_id, session_id);
    with_model_prefs(|map| match model {
        Some(value) if !value.trim().is_empty() => {
            map.insert(key, value.trim().to_string());
        }
        _ => {
            map.remove(&key);
        }
    });
}

/// 新建会话第一轮结束后，把草稿键下的模型选择迁到真实会话 id 并清掉草稿键，
/// 这样下一轮（以及重启后）仍能沿用同一个模型。
fn move_draft_pref_in_map(map: &mut HashMap<String, String>, agent_id: &str, real_session_id: &str) {
    let real = normalize_session_id(real_session_id);
    if real.is_empty() {
        return;
    }
    let draft_key = format!("{agent_id}|");
    if let Some(value) = map.remove(&draft_key) {
        map.entry(format!("{agent_id}|{real}")).or_insert(value);
    }
}

fn option_prefs_loaded() -> &'static Mutex<Option<HashMap<String, String>>> {
    static PREFS: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();
    PREFS.get_or_init(|| Mutex::new(None))
}

fn option_prefs_path() -> PathBuf {
    paths::ledger_home().join("session-options.json")
}

fn ensure_option_prefs(guard: &mut Option<HashMap<String, String>>) {
    if guard.is_none() {
        let loaded = fs::read_to_string(option_prefs_path())
            .ok()
            .and_then(|text| serde_json::from_str::<HashMap<String, String>>(&text).ok())
            .unwrap_or_default();
        *guard = Some(loaded);
    }
}

fn with_option_prefs<T>(edit: impl FnOnce(&mut HashMap<String, String>) -> T) -> T {
    let mut guard = option_prefs_loaded().lock().unwrap_or_else(|e| e.into_inner());
    ensure_option_prefs(&mut guard);
    let map = guard.as_mut().expect("option prefs initialized");
    let out = edit(map);
    if let Ok(text) = serde_json::to_string_pretty(&*map) {
        let path = option_prefs_path();
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(&path, text);
    }
    out
}

fn option_pref_key(agent_id: &str, session_id: &str, option_id: &str) -> String {
    format!("{agent_id}|{}|{option_id}", normalize_session_id(session_id))
}

fn option_pref(agent_id: &str, session_id: &str, option_id: &str) -> Option<String> {
    let key = option_pref_key(agent_id, session_id, option_id);
    let value = {
        let mut guard = option_prefs_loaded().lock().unwrap_or_else(|e| e.into_inner());
        ensure_option_prefs(&mut guard);
        guard.as_ref().and_then(|map| map.get(&key).cloned())
    };
    value.filter(|v| !v.trim().is_empty())
}

/// 启动常驻进程时查偏好：全新会话读草稿键 `agent||option`，已有会话按会话 id。
fn option_pref_for_spawn(
    agent_id: &str,
    session_id: &str,
    fresh: bool,
    option_id: &str,
) -> Option<String> {
    if fresh {
        option_pref(agent_id, "", option_id)
    } else {
        option_pref(agent_id, session_id, option_id)
    }
}

fn save_option_pref(agent_id: &str, session_id: &str, option_id: &str, value: Option<&str>) {
    let key = option_pref_key(agent_id, session_id, option_id);
    with_option_prefs(|map| match value {
        Some(value) if !value.trim().is_empty() => {
            map.insert(key, value.trim().to_string());
        }
        _ => {
            map.remove(&key);
        }
    });
}

/// 新建会话拿到真实 id 后，把草稿键下的思考强度/子 Agent 等选择迁过去。
fn move_draft_option_prefs_in_map(
    map: &mut HashMap<String, String>,
    agent_id: &str,
    real_session_id: &str,
) {
    let real = normalize_session_id(real_session_id);
    if real.is_empty() {
        return;
    }
    let prefix = format!("{agent_id}||");
    let moved: Vec<(String, String)> = map
        .iter()
        .filter_map(|(key, value)| {
            key.strip_prefix(&prefix)
                .map(|option_id| (option_id.to_string(), value.clone()))
        })
        .collect();
    for (option_id, value) in moved {
        let draft_key = format!("{agent_id}||{option_id}");
        map.remove(&draft_key);
        map.entry(format!("{agent_id}|{real}|{option_id}"))
            .or_insert(value);
    }
}

fn session_meta_loaded() -> &'static Mutex<Option<HashMap<String, crate::models::ChatSessionMeta>>> {
    static META: OnceLock<Mutex<Option<HashMap<String, crate::models::ChatSessionMeta>>>> =
        OnceLock::new();
    META.get_or_init(|| Mutex::new(None))
}

fn session_meta_path() -> PathBuf {
    paths::ledger_home().join("chat-sessions.json")
}

fn ensure_session_meta(guard: &mut Option<HashMap<String, crate::models::ChatSessionMeta>>) {
    if guard.is_none() {
        let loaded = fs::read_to_string(session_meta_path())
            .ok()
            .and_then(|text| {
                serde_json::from_str::<HashMap<String, crate::models::ChatSessionMeta>>(&text).ok()
            })
            .unwrap_or_default();
        *guard = Some(loaded);
    }
}

fn with_session_meta<T>(
    edit: impl FnOnce(&mut HashMap<String, crate::models::ChatSessionMeta>) -> T,
) -> T {
    let mut guard = session_meta_loaded()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    ensure_session_meta(&mut guard);
    let map = guard.as_mut().expect("session meta initialized");
    let out = edit(map);
    if let Ok(text) = serde_json::to_string_pretty(&*map) {
        let path = session_meta_path();
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(&path, text);
    }
    out
}

fn session_meta_key(agent_id: &str, session_id: &str) -> String {
    format!("{}|{}", agent_id.trim(), session_id.trim())
}

fn normalize_session_alias(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(120)
        .collect()
}

/// 所有会话的改名/移除元数据（`agentId|sessionId` → 元数据）。
pub fn chat_session_metas() -> HashMap<String, crate::models::ChatSessionMeta> {
    let mut guard = session_meta_loaded()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    ensure_session_meta(&mut guard);
    guard.clone().unwrap_or_default()
}

/// 更新单个会话的共享元数据：`alias` 为空串表示恢复原始标题，`hidden` 表示从两端列表移除。
pub fn update_chat_session_meta(
    agent_id: &str,
    session_id: &str,
    alias: Option<&str>,
    hidden: Option<bool>,
) -> Result<crate::models::ChatSessionMeta, String> {
    let agent_id = agent_id.trim();
    let session_id = session_id.trim();
    if agent_id.is_empty() || session_id.is_empty() {
        return Err("缺少 agentId 或 sessionId".into());
    }
    if agent_id.chars().count() > 80 || session_id.chars().count() > 240 {
        return Err("会话标识过长".into());
    }
    if alias.is_none() && hidden.is_none() {
        return Err("没有要更新的内容".into());
    }
    let key = session_meta_key(agent_id, session_id);
    Ok(with_session_meta(|map| {
        let entry = map.entry(key.clone()).or_default();
        if let Some(alias) = alias {
            entry.alias = normalize_session_alias(alias);
        }
        if let Some(hidden) = hidden {
            entry.hidden = hidden;
        }
        entry.updated_at = paths::now_iso();
        if entry.alias.is_empty() && !entry.hidden {
            map.remove(&key);
            crate::models::ChatSessionMeta::default()
        } else {
            entry.clone()
        }
    }))
}

#[tauri::command]
pub fn set_chat_session_meta(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    alias: Option<String>,
    hidden: Option<bool>,
) -> Result<HashMap<String, crate::models::ChatSessionMeta>, String> {
    let alias_trimmed = alias.as_deref();
    update_chat_session_meta(&agent_id, &session_id, alias_trimmed, hidden)?;
    crate::companion::notify_change();
    {
        use tauri::Emitter;
        let _ = app.emit("ledger-changed", ());
    }
    Ok(chat_session_metas())
}

fn valid_option_id(option_id: &str) -> bool {
    let trimmed = option_id.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 60
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn valid_option_value(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.chars().count() <= 300 && !trimmed.chars().any(|c| c.is_control())
}

fn parse_model_options(items: Option<&Vec<serde_json::Value>>) -> Vec<ModelOption> {
    let mut options: Vec<ModelOption> = Vec::new();
    for item in items.into_iter().flatten() {
        let value = item
            .get("value")
            .or_else(|| item.get("modelId"))
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if value.is_empty() {
            continue;
        }
        let label = item
            .get("name")
            .or_else(|| item.get("displayName"))
            .or_else(|| item.get("label"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| value.clone());
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if let Some(existing) = options.iter_mut().find(|o| o.value == value) {
            if existing.description.is_empty() && !description.is_empty() {
                existing.description = description;
            }
            continue;
        }
        options.push(ModelOption {
            value,
            label,
            description,
        });
    }
    options
}

/// ACP 选项的 `_meta` 若明确标了 available=false（例如 Qwen 当前供应商不支持 workflow），
/// 就不放进界面，避免用户点了才发现不可用。
fn acp_option_unavailable(opt: &serde_json::Value) -> bool {
    opt.get("_meta")
        .and_then(|meta| meta.as_object())
        .map(|map| {
            map.values()
                .any(|value| value.get("available").and_then(|v| v.as_bool()) == Some(false))
        })
        .unwrap_or(false)
}

/// 解析 ACP 返回里除模型外的配置项（模式、思考强度、权限等）。
/// OpenCode/Copilot/Qwen/Kimi 走 `configOptions`；iFlow 只返回 `modes`，这里一并补成 mode 选项。
fn parse_acp_config_entries(result: &serde_json::Value) -> Vec<AcpConfigEntry> {
    let mut out = Vec::new();
    if let Some(items) = result.get("configOptions").and_then(|v| v.as_array()) {
        for opt in items {
            let id = opt
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if id.is_empty() || id == "model" || acp_option_unavailable(opt) {
                continue;
            }
            let options = parse_model_options(opt.get("options").and_then(|v| v.as_array()));
            if options.is_empty() {
                continue;
            }
            out.push(AcpConfigEntry {
                id,
                name: opt
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                category: opt
                    .get("category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                current: opt
                    .get("currentValue")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                options,
            });
        }
    }
    if !out.iter().any(|entry| entry.id == "mode") {
        if let Some(modes) = result.get("modes") {
            let options = parse_model_options(modes.get("availableModes").and_then(|v| v.as_array()));
            if !options.is_empty() {
                out.push(AcpConfigEntry {
                    id: "mode".into(),
                    name: "Mode".into(),
                    category: "mode".into(),
                    current: modes
                        .get("currentModeId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string(),
                    options,
                });
            }
        }
    }
    out
}

/// 从 ACP 的 `configOptions.model` / `models` / `_meta.models` 里取出模型选项。
/// OpenCode/Copilot/Qwen/Kimi 走 configOptions；Gemini/豆包/MiniMax 可能同时带
/// models；iFlow 把模型放在 `_meta.models` 并用 `id` 作为模型值。
fn parse_acp_model_config(result: &serde_json::Value) -> Option<AcpModelConfig> {
    let mut current = String::new();
    let mut options: Vec<ModelOption> = Vec::new();
    if let Some(model_opt) = result
        .get("configOptions")
        .and_then(|v| v.as_array())
        .and_then(|items| {
            items
                .iter()
                .find(|opt| opt.get("id").and_then(|v| v.as_str()) == Some("model"))
        })
    {
        current = model_opt
            .get("currentValue")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        options = parse_model_options(model_opt.get("options").and_then(|v| v.as_array()));
    }
    // 有些 CLI 只返回 models 或 `_meta.models`（iFlow），或者 configOptions 里没有选项。
    let fallback = result.get("models").or_else(|| result.pointer("/_meta/models"));
    if options.is_empty() {
        if let Some(models) = fallback {
            if current.is_empty() {
                current = models
                    .get("currentModelId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
            }
            options = parse_model_options(models.get("availableModels").and_then(|v| v.as_array()));
        }
    }
    let configs = parse_acp_config_entries(result);
    if current.is_empty() && options.is_empty() && configs.is_empty() {
        return None;
    }
    if !current.is_empty() && !options.is_empty() && !options.iter().any(|o| o.value == current) {
        options.insert(
            0,
            ModelOption {
                value: current.clone(),
                label: current.clone(),
                description: "当前模型".into(),
            },
        );
    }
    Some(AcpModelConfig {
        current,
        options,
        configs,
    })
}

/// 切换单个 ACP 配置项可能只返回该项：按 id 合并进旧缓存，避免冲掉其它选项。
fn merge_acp_config(old: Option<AcpModelConfig>, new: AcpModelConfig) -> AcpModelConfig {
    let Some(mut merged) = old else {
        return new;
    };
    if !new.current.trim().is_empty() || !new.options.is_empty() {
        merged.current = new.current;
        if !new.options.is_empty() {
            merged.options = new.options;
        }
    }
    for entry in new.configs {
        if let Some(existing) = merged.configs.iter_mut().find(|item| item.id == entry.id) {
            *existing = entry;
        } else {
            merged.configs.push(entry);
        }
    }
    merged
}

/// 通过 ACP 的 `session/set_config_option` 切换模型，并同步本地缓存的配置。
fn acp_set_model(warm: &WarmSession, session_id: &str, model: &str) -> Result<AcpModelConfig, String> {
    let option_result = warm_request(
        warm,
        "session/set_config_option",
        serde_json::json!({
            "sessionId": session_id,
            "configId": "model",
            "value": model,
        }),
        20_000,
    );
    // iFlow 的 ACP 用自定义方法 session/set_model，参数是 modelId。
    if option_result.is_err() && warm.agent_id == "iflow" {
        let value = warm_request(
            warm,
            "session/set_model",
            serde_json::json!({ "sessionId": session_id, "modelId": model }),
            20_000,
        )?;
        let current = value
            .get("currentModelId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(model)
            .to_string();
        let mut guard = warm.acp_model.lock().unwrap_or_else(|e| e.into_inner());
        let mut cfg = guard.clone().unwrap_or_default();
        cfg.current = current.clone();
        *guard = Some(cfg.clone());
        drop(guard);
        if let Ok(mut state) = warm.state.lock() {
            state.current_model = current;
        }
        return Ok(cfg);
    }
    let value = option_result?;
    let parsed = parse_acp_model_config(&value);
    let mut guard = warm.acp_model.lock().unwrap_or_else(|e| e.into_inner());
    let cfg = match parsed {
        Some(mut cfg) => {
            if cfg.current.trim().is_empty() {
                cfg.current = model.to_string();
            } else if cfg.current != model {
                return Err(format!("Agent 没有接受这个模型，当前仍是 {}", cfg.current));
            }
            merge_acp_config(guard.clone(), cfg)
        }
        None => {
            let mut cfg = guard.clone().unwrap_or_default();
            cfg.current = model.to_string();
            cfg
        }
    };
    if let Ok(mut state) = warm.state.lock() {
        state.current_model = cfg.current.clone();
    }
    *guard = Some(cfg.clone());
    Ok(cfg)
}

/// 通过 ACP 的 `session/set_config_option` 切换思考强度/模式/权限等非模型选项。
/// 模式类选项在不支持通用配置切换时回退到 `session/set_mode`。
fn acp_set_config_entry(
    warm: &WarmSession,
    session_id: &str,
    config_id: &str,
    value: &str,
) -> Result<AcpModelConfig, String> {
    let response = match warm_request(
        warm,
        "session/set_config_option",
        serde_json::json!({
            "sessionId": session_id,
            "configId": config_id,
            "value": value,
        }),
        20_000,
    ) {
        Ok(value) => value,
        Err(error) => {
            if config_id == "mode" {
                match warm_request(
                    warm,
                    "session/set_mode",
                    serde_json::json!({ "sessionId": session_id, "modeId": value }),
                    20_000,
                ) {
                    Ok(value) => value,
                    Err(_) => return Err(error),
                }
            } else {
                return Err(error);
            }
        }
    };
    let parsed = parse_acp_model_config(&response);
    let response_mentions = parsed
        .as_ref()
        .map(|cfg| cfg.configs.iter().any(|entry| entry.id == config_id))
        .unwrap_or(false);
    let mut guard = warm.acp_model.lock().unwrap_or_else(|e| e.into_inner());
    let mut cfg = guard.clone().unwrap_or_default();
    if let Some(parsed) = parsed {
        cfg = merge_acp_config(Some(cfg), parsed);
    }
    match cfg.configs.iter_mut().find(|entry| entry.id == config_id) {
        Some(entry) => {
            if !response_mentions {
                if !entry.options.is_empty() && !entry.options.iter().any(|o| o.value == value) {
                    return Err(format!("该 Agent 不支持这个取值：{value}"));
                }
                entry.current = value.to_string();
            } else if entry.current != value {
                return Err(format!("Agent 没有接受这个选项，当前仍是 {}", entry.current));
            }
        }
        None => return Err(format!("这个 Agent 没有提供选项 {config_id}")),
    }
    if !cfg.current.trim().is_empty() {
        if let Ok(mut state) = warm.state.lock() {
            state.current_model = cfg.current.clone();
        }
    }
    *guard = Some(cfg.clone());
    Ok(cfg)
}

/// ACP 的 session/load 或 session/new 之后：先记下可选配置，再应用用户偏好；
/// 没有模型偏好时 OpenCode 仍走原来的自动选模型逻辑。
fn apply_acp_model(warm: &WarmSession, session_id: &str, pref_sid: &str, result: &serde_json::Value) {
    if let Some(cfg) = parse_acp_model_config(result) {
        if let Ok(mut state) = warm.state.lock() {
            if state.current_model.trim().is_empty() || !cfg.current.trim().is_empty() {
                state.current_model = cfg.current.clone();
            }
        }
        let merged = merge_acp_config(
            warm.acp_model.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            cfg,
        );
        *warm.acp_model.lock().unwrap_or_else(|e| e.into_inner()) = Some(merged);
    }
    let mut auto_opencode = warm.agent_id == "opencode";
    if let Some(model) = model_pref(&warm.agent_id, pref_sid) {
        match acp_set_model(warm, session_id, &model) {
            Ok(_) => auto_opencode = false,
            Err(error) => {
                // 记住的模型可能已下线：明确被拒绝时清掉偏好；仅超时不急着丢。
                if !error.contains("超时") {
                    save_model_pref(&warm.agent_id, pref_sid, None);
                }
            }
        }
    }
    if auto_opencode {
        apply_opencode_model(warm, session_id, result);
    }
    // 再恢复用户上次选的思考强度、模式、权限等非模型选项。
    let pending: Vec<(String, String)> = {
        let cfg = warm
            .acp_model
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or_default();
        cfg.configs
            .iter()
            .filter_map(|entry| {
                let value = option_pref(&warm.agent_id, pref_sid, &entry.id)?;
                if entry.options.iter().any(|option| option.value == value) {
                    Some((entry.id.clone(), value))
                } else {
                    None
                }
            })
            .collect()
    };
    for (config_id, value) in pending {
        if let Err(error) = acp_set_config_entry(warm, session_id, &config_id, &value) {
            if !error.contains("超时") {
                save_option_pref(&warm.agent_id, pref_sid, &config_id, None);
            }
        }
    }
    // Copilot ACP 默认是 Manual Approval：非交互对话里没人点确认就会直接拒绝写文件。
    // 用户没有显式选过权限时默认切到 Allow All；仍可在对话里改回手动。
    if warm.agent_id == "copilot-cli" {
        let default_allow = {
            let guard = warm.acp_model.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().and_then(|cfg| {
                cfg.configs.iter().find_map(|entry| {
                    if option_pref(&warm.agent_id, pref_sid, &entry.id).is_some() {
                        return None;
                    }
                    let permissive = entry.options.iter().find(|option| {
                        let value = option.value.to_lowercase();
                        let label = option.label.to_lowercase();
                        value == "on"
                            || value == "allow_all"
                            || value == "auto"
                            || label.contains("allow all")
                            || label.contains("全部允许")
                    })?;
                    Some((entry.id.clone(), permissive.value.clone()))
                })
            })
        };
        if let Some((config_id, value)) = default_allow {
            let _ = acp_set_config_entry(warm, session_id, &config_id, &value);
        }
    }
}

/// 在 ACP 的 session/new 或 session/load 之后应用 opencode 的自动模型选择。
fn apply_opencode_model(warm: &WarmSession, session_id: &str, result: &serde_json::Value) {
    if warm.agent_id != "opencode" {
        return;
    }
    let Some(model) = opencode_model_choice(result) else {
        return;
    };
    let _ = acp_set_model(warm, session_id, &model);
}

fn claude_model_options_from(settings: &serde_json::Value) -> (Vec<ModelOption>, String) {
    let env = settings.get("env");
    let env_str = |key: &str| {
        env.and_then(|e| e.get(key))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let mut models = Vec::new();
    for (alias, label) in [
        ("sonnet", "Sonnet"),
        ("opus", "Opus"),
        ("haiku", "Haiku"),
        ("fable", "Fable"),
    ] {
        let mapped = env_str(&format!("ANTHROPIC_DEFAULT_{}_MODEL", alias.to_uppercase()))
            .unwrap_or_default();
        models.push(ModelOption {
            value: alias.to_string(),
            label: label.to_string(),
            description: mapped,
        });
    }
    let default_model = env_str("ANTHROPIC_MODEL")
        .or_else(|| {
            settings
                .get("model")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    (models, default_model)
}

fn claude_model_options() -> (Vec<ModelOption>, String) {
    let settings = fs::read_to_string(paths::home().join(".claude").join("settings.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .unwrap_or(serde_json::Value::Null);
    claude_model_options_from(&settings)
}

/// 思考强度/子 Agent 开关的共用选项表。
fn claude_effort_options() -> Vec<ModelOption> {
    vec![
        ModelOption {
            value: String::new(),
            label: "默认".into(),
            description: "不传 --effort，由 Claude 自行决定".into(),
        },
        ModelOption {
            value: "low".into(),
            label: "低".into(),
            description: "low".into(),
        },
        ModelOption {
            value: "medium".into(),
            label: "中".into(),
            description: "medium".into(),
        },
        ModelOption {
            value: "high".into(),
            label: "高".into(),
            description: "high".into(),
        },
        ModelOption {
            value: "xhigh".into(),
            label: "很高".into(),
            description: "xhigh".into(),
        },
        ModelOption {
            value: "max".into(),
            label: "最大".into(),
            description: "max".into(),
        },
    ]
}

fn subagent_toggle_options() -> Vec<ModelOption> {
    vec![
        ModelOption {
            value: "on".into(),
            label: "开启".into(),
            description: "允许主 Agent 按需拉起子 Agent".into(),
        },
        ModelOption {
            value: "off".into(),
            label: "关闭".into(),
            description: "禁用子 Agent 工具，只由主 Agent 单线执行".into(),
        },
    ]
}

/// Claude Code 2.1.x 的原生权限模式（`--permission-mode` / `set_permission_mode`）。
fn claude_permission_options() -> Vec<ModelOption> {
    vec![
        ModelOption {
            value: "manual".into(),
            label: "手动批准".into(),
            description: "工具调用前在对话里弹窗请你批准".into(),
        },
        ModelOption {
            value: "acceptEdits".into(),
            label: "自动接受编辑".into(),
            description: "改文件自动通过，其它需要批准的操作弹窗询问".into(),
        },
        ModelOption {
            value: "auto".into(),
            label: "自动模式".into(),
            description: "Claude 判断安全的操作自动通过，危险操作仍需批准".into(),
        },
        ModelOption {
            value: "plan".into(),
            label: "计划模式（只读）".into(),
            description: "只读分析，不改文件".into(),
        },
        ModelOption {
            value: "dontAsk".into(),
            label: "不询问".into(),
            description: "需要批准的操作直接拒绝".into(),
        },
        ModelOption {
            value: "bypassPermissions".into(),
            label: "跳过权限".into(),
            description: "跳过全部权限检查，仅在可信目录使用".into(),
        },
    ]
}

fn option_label(options: &[ModelOption], value: &str) -> Option<String> {
    options
        .iter()
        .find(|option| option.value == value)
        .map(|option| option.label.clone())
        .filter(|label| !label.trim().is_empty())
}

fn claude_permission_option_info(sid: &str) -> SessionOptionInfo {
    let options = claude_permission_options();
    let selected = option_pref("claude-code", sid, "permission_mode")
        .filter(|value| options.iter().any(|option| option.value == *value))
        .unwrap_or_else(|| "acceptEdits".into());
    SessionOptionInfo {
        id: "permission_mode".into(),
        label: "权限模式".into(),
        kind: "mode".into(),
        current: option_label(&options, &selected).unwrap_or_else(|| selected.clone()),
        selected,
        options,
        note: String::new(),
        editable: true,
    }
}

fn claude_effort_option_info(sid: &str) -> SessionOptionInfo {
    let options = claude_effort_options();
    let selected = option_pref("claude-code", sid, "effort")
        .filter(|value| options.iter().any(|option| option.value == *value))
        .unwrap_or_default();
    let current = if selected.is_empty() {
        "默认".into()
    } else {
        option_label(&options, &selected).unwrap_or_else(|| selected.clone())
    };
    SessionOptionInfo {
        id: "effort".into(),
        label: "思考强度".into(),
        kind: "effort".into(),
        current,
        selected,
        options,
        note: String::new(),
        editable: true,
    }
}

fn subagent_option_info(agent_id: &str, sid: &str) -> SessionOptionInfo {
    let options = subagent_toggle_options();
    let selected = option_pref(agent_id, sid, "subagent")
        .filter(|value| options.iter().any(|option| option.value == *value))
        .unwrap_or_else(|| "on".into());
    SessionOptionInfo {
        id: "subagent".into(),
        label: "子 Agent".into(),
        kind: "subagent".into(),
        current: option_label(&options, &selected).unwrap_or_else(|| selected.clone()),
        selected,
        options,
        note: String::new(),
        editable: true,
    }
}

/// Claude 的 --effort / --disallowedTools 只能启动时传入，改完重启空闲进程即可。
fn claude_extra_args(effort: Option<&str>, subagent_off: bool) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(level) = effort.map(str::trim).filter(|value| !value.is_empty()) {
        args.push("--effort".into());
        args.push(level.to_string());
    }
    if subagent_off {
        args.push("--disallowedTools".into());
        args.push("Agent".into());
    }
    args
}

/// Codex 的子 Agent 开关通过 features.multi_agent / multi_agent_v2 启动参数控制。
fn codex_feature_args(subagent_off: bool) -> Vec<String> {
    if subagent_off {
        vec![
            "-c".into(),
            "features.multi_agent=false".into(),
            "-c".into(),
            "features.multi_agent_v2=false".into(),
        ]
    } else {
        Vec::new()
    }
}

fn claude_models_info(warm: Option<&WarmSession>, sid: &str) -> SessionModelInfo {
    let (models, default_model) = claude_model_options();
    let pref = model_pref("claude-code", sid).filter(|p| models.iter().any(|m| m.value == *p));
    let warm_model = warm
        .and_then(|w| w.state.lock().ok().map(|state| state.current_model.clone()))
        .unwrap_or_default();
    let selected = pref.clone().unwrap_or_default();
    let current = if let Some(alias) = pref.as_deref() {
        let mapped = models
            .iter()
            .find(|m| m.value == alias)
            .map(|m| m.description.trim().to_string())
            .unwrap_or_default();
        if mapped.is_empty() {
            alias.to_string()
        } else {
            mapped
        }
    } else if !warm_model.trim().is_empty() {
        warm_model
    } else if !default_model.is_empty() {
        default_model
    } else {
        "默认".to_string()
    };
    SessionModelInfo {
        agent_id: "claude-code".to_string(),
        current,
        selected,
        models,
        note: String::new(),
        editable: true,
        options: vec![
            claude_permission_option_info(sid),
            claude_effort_option_info(sid),
            subagent_option_info("claude-code", sid),
        ],
    }
}

fn claude_event_model(value: &serde_json::Value) -> Option<String> {
    let typ = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if typ == "system" && value.get("subtype").and_then(|v| v.as_str()) == Some("init") {
        return value
            .get("model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    if typ == "assistant" {
        return value
            .pointer("/message/model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    None
}

fn next_control_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    format!("lt-{}-{}", now_millis(), SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Claude Code 的流式输入支持 `control_request`：发 `set_model` 后等
/// `control_response`，返回实际生效的模型名。
fn claude_set_model(warm: &WarmSession, model: &str) -> Result<String, String> {
    let request_id = next_control_id();
    let (tx, rx) = std::sync::mpsc::channel();
    warm.control_waiters
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.clone(), tx);
    let send = warm_write(
        warm,
        &serde_json::json!({
            "type": "control_request",
            "request_id": request_id,
            "request": {"subtype": "set_model", "model": model},
        }),
    );
    if let Err(error) = send {
        warm.control_waiters.lock().unwrap_or_else(|e| e.into_inner()).remove(&request_id);
        return Err(error);
    }
    match rx.recv_timeout(std::time::Duration::from_secs(20)) {
        Ok(value) => {
            let response = value.get("response").cloned().unwrap_or_default();
            let subtype = response.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
            if subtype == "success" {
                let actual = response
                    .pointer("/response/model")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| model.to_string());
                if let Ok(mut state) = warm.state.lock() {
                    state.current_model = actual.clone();
                }
                Ok(actual)
            } else {
                let message = response
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Claude 拒绝了模型切换");
                Err(format!("切换模型失败：{message}"))
            }
        }
        Err(_) => {
            warm.control_waiters.lock().unwrap_or_else(|e| e.into_inner()).remove(&request_id);
            Err("Claude 没有响应模型切换，请稍后再试".to_string())
        }
    }
}

/// Claude 2.1.x 流式输入支持 `set_permission_mode` 控制请求，切换后下一轮立即生效。
fn claude_set_permission_mode(warm: &WarmSession, mode: &str) -> Result<String, String> {
    let request_id = next_control_id();
    let (tx, rx) = std::sync::mpsc::channel();
    warm.control_waiters
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.clone(), tx);
    let send = warm_write(
        warm,
        &serde_json::json!({
            "type": "control_request",
            "request_id": request_id,
            "request": {"subtype": "set_permission_mode", "mode": mode},
        }),
    );
    if let Err(error) = send {
        warm.control_waiters
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&request_id);
        return Err(error);
    }
    match rx.recv_timeout(std::time::Duration::from_secs(20)) {
        Ok(value) => {
            let response = value.get("response").cloned().unwrap_or_default();
            let subtype = response.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
            if subtype == "success" {
                let actual = response
                    .pointer("/response/mode")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| mode.to_string());
                Ok(actual)
            } else {
                let message = response
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Claude 拒绝了权限模式切换");
                Err(format!("切换权限模式失败：{message}"))
            }
        }
        Err(_) => {
            warm.control_waiters
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&request_id);
            Err("Claude 没有响应权限模式切换，请稍后再试".to_string())
        }
    }
}

fn parse_codex_models(result: &serde_json::Value) -> Vec<ModelOption> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in result
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
    {
        if item.get("hidden").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let label = item
            .get("displayName")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.clone());
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        out.push(ModelOption {
            value: id,
            label,
            description,
        });
    }
    out
}

/// 读取 Codex 配置里的默认模型（顶层 `model = "..."`），拆不出来就返回 None。
fn codex_config_model_from(text: &str) -> Option<String> {
    let mut in_section = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            in_section = true;
            continue;
        }
        if in_section {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("model") {
            if let Some(rest) = rest.trim_start().strip_prefix('=') {
                let value = rest.trim().trim_matches('"').trim_matches('\'').trim();
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

fn codex_config_model() -> Option<String> {
    let text = fs::read_to_string(paths::home().join(".codex").join("config.toml")).ok()?;
    codex_config_model_from(&text)
}

/// 读取 Codex 配置里的默认思考强度（顶层 `model_reasoning_effort = "..."`）。
fn codex_config_reasoning_effort_from(text: &str) -> Option<String> {
    let mut in_section = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            in_section = true;
            continue;
        }
        if in_section {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("model_reasoning_effort") {
            if let Some(rest) = rest.trim_start().strip_prefix('=') {
                let value = rest.trim().trim_matches('"').trim_matches('\'').trim();
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

fn codex_config_reasoning_effort() -> Option<String> {
    let text = fs::read_to_string(paths::home().join(".codex").join("config.toml")).ok()?;
    codex_config_reasoning_effort_from(&text)
}

/// 把 Codex 的 reasoning effort 值翻成中文短标签，原始值保留在 description。
fn codex_effort_label(value: &str) -> String {
    match value {
        "none" => "关闭",
        "minimal" => "极低",
        "low" => "低",
        "medium" => "中",
        "high" => "高",
        "xhigh" => "很高",
        "max" => "最大",
        "ultra" => "超高",
        other => other,
    }
    .to_string()
}

fn parse_codex_effort_entries(items: &[serde_json::Value]) -> Vec<ModelOption> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let value = item
            .get("reasoningEffort")
            .or_else(|| item.get("effort"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if value.is_empty() || !seen.insert(value.clone()) {
            continue;
        }
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        out.push(ModelOption {
            label: codex_effort_label(&value),
            value,
            description,
        });
    }
    out
}

/// 从 app-server `model/list` 响应里取指定模型的可选思考强度。
fn parse_codex_effort_options(
    result: &serde_json::Value,
    model_id: &str,
) -> (Vec<ModelOption>, String) {
    let items = result
        .get("data")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let target = model_id.trim();
    let matched = items
        .iter()
        .find(|item| {
            !target.is_empty()
                && (item.get("id").and_then(|v| v.as_str()) == Some(target)
                    || item.get("model").and_then(|v| v.as_str()) == Some(target))
        })
        .or_else(|| {
            if target.is_empty() {
                items
                    .iter()
                    .find(|item| item.get("isDefault").and_then(|v| v.as_bool()) == Some(true))
                    .or_else(|| {
                        items.iter().find(|item| {
                            item.get("supportedReasoningEfforts")
                                .and_then(|v| v.as_array())
                                .map(|list| !list.is_empty())
                                .unwrap_or(false)
                        })
                    })
            } else {
                None
            }
        });
    let Some(item) = matched else {
        return (Vec::new(), String::new());
    };
    let default = item
        .get("defaultReasoningEffort")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let options = item
        .get("supportedReasoningEfforts")
        .and_then(|v| v.as_array())
        .map(|list| parse_codex_effort_entries(list))
        .unwrap_or_default();
    (options, default)
}

/// 从 Codex 本地 models_cache.json 文本里取指定模型的思考强度（离线兜底）。
fn parse_codex_cached_effort_options(
    text: &str,
    model_id: &str,
) -> (Vec<ModelOption>, String) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return (Vec::new(), String::new());
    };
    let items = value
        .get("models")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let target = model_id.trim();
    let matched = items
        .iter()
        .find(|item| {
            !target.is_empty()
                && (item.get("slug").and_then(|v| v.as_str()) == Some(target)
                    || item.get("id").and_then(|v| v.as_str()) == Some(target)
                    || item.get("model").and_then(|v| v.as_str()) == Some(target))
        })
        .or_else(|| {
            items.iter().find(|item| {
                item.get("supported_reasoning_levels")
                    .and_then(|v| v.as_array())
                    .map(|list| !list.is_empty())
                    .unwrap_or(false)
            })
        });
    let Some(item) = matched else {
        return (Vec::new(), String::new());
    };
    let default = item
        .get("default_reasoning_level")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let options = item
        .get("supported_reasoning_levels")
        .and_then(|v| v.as_array())
        .map(|list| parse_codex_effort_entries(list))
        .unwrap_or_default();
    (options, default)
}

fn codex_effort_options(warm: Option<&WarmSession>, model_id: &str) -> (Vec<ModelOption>, String) {
    if let Some(warm) = warm {
        if let Ok(result) = warm_request(
            warm,
            "model/list",
            serde_json::json!({"includeHidden": false, "limit": 200}),
            20_000,
        ) {
            let (options, default) = parse_codex_effort_options(&result, model_id);
            if !options.is_empty() {
                return (options, default);
            }
        }
    }
    let text = fs::read_to_string(paths::home().join(".codex").join("models_cache.json"))
        .unwrap_or_default();
    parse_codex_cached_effort_options(&text, model_id)
}

fn codex_permission_mode_options() -> Vec<ModelOption> {
    vec![
        ModelOption {
            value: "workspace-write".into(),
            label: "可写工作区".into(),
            description: "只能修改当前工作区，跨目录/联网操作按审批策略处理".into(),
        },
        ModelOption {
            value: "read-only".into(),
            label: "只读".into(),
            description: "不改文件，不执行写操作".into(),
        },
        ModelOption {
            value: "danger-full-access".into(),
            label: "完全访问".into(),
            description: "跳过沙盒限制，可直接改任意目录（谨慎使用）".into(),
        },
    ]
}

fn codex_approval_options() -> Vec<ModelOption> {
    vec![
        ModelOption {
            value: "on-request".into(),
            label: "按需批准".into(),
            description: "需要越权或联网时在对话里弹窗请你批准".into(),
        },
        ModelOption {
            value: "untrusted".into(),
            label: "不可信命令需批准".into(),
            description: "只自动执行可信命令，其余弹窗询问".into(),
        },
        ModelOption {
            value: "never".into(),
            label: "不询问".into(),
            description: "需要批准的命令直接拒绝".into(),
        },
    ]
}

fn codex_permission_option_info(sid: &str) -> SessionOptionInfo {
    let options = codex_permission_mode_options();
    let selected = option_pref("codex", sid, "permission_mode")
        .filter(|value| options.iter().any(|option| option.value == *value))
        .unwrap_or_else(|| "workspace-write".into());
    SessionOptionInfo {
        id: "permission_mode".into(),
        label: "权限模式".into(),
        kind: "mode".into(),
        current: option_label(&options, &selected).unwrap_or_else(|| selected.clone()),
        selected,
        options,
        note: String::new(),
        editable: true,
    }
}

fn codex_approval_option_info(sid: &str) -> SessionOptionInfo {
    let options = codex_approval_options();
    let selected = option_pref("codex", sid, "approval_policy")
        .filter(|value| options.iter().any(|option| option.value == *value))
        .unwrap_or_else(|| "on-request".into());
    SessionOptionInfo {
        id: "approval_policy".into(),
        label: "审批策略".into(),
        kind: "select".into(),
        current: option_label(&options, &selected).unwrap_or_else(|| selected.clone()),
        selected,
        options,
        note: String::new(),
        editable: true,
    }
}

fn codex_effective_approval_policy(session_id: &str, fresh: bool) -> String {
    option_pref_for_spawn("codex", session_id, fresh, "approval_policy")
        .filter(|value| matches!(value.as_str(), "on-request" | "untrusted" | "never"))
        .unwrap_or_else(|| "on-request".into())
}

fn codex_effective_permission_mode(session_id: &str, fresh: bool, read_only: bool) -> String {
    option_pref_for_spawn("codex", session_id, fresh, "permission_mode")
        .filter(|value| {
            matches!(
                value.as_str(),
                "workspace-write" | "read-only" | "danger-full-access"
            )
        })
        .unwrap_or_else(|| if read_only { "read-only" } else { "workspace-write" }.into())
}

/// TurnStartParams.sandboxPolicy 的结构化写法，按轮下发即可即时切换权限模式。
fn codex_sandbox_policy(mode: &str) -> serde_json::Value {
    match mode {
        "read-only" => serde_json::json!({"type": "readOnly", "networkAccess": false}),
        "danger-full-access" => serde_json::json!({"type": "dangerFullAccess"}),
        _ => serde_json::json!({
            "type": "workspaceWrite",
            "networkAccess": false,
            "writableRoots": []
        }),
    }
}

fn codex_selected_model_value(
    warm: Option<&WarmSession>,
    sid: &str,
    models: &[ModelOption],
) -> String {
    let pref = model_pref("codex", sid)
        .filter(|value| models.is_empty() || models.iter().any(|m| m.value == *value));
    if let Some(value) = pref {
        return value;
    }
    let warm_model = warm
        .and_then(|warm| warm.state.lock().ok().map(|state| state.current_model.clone()))
        .unwrap_or_default();
    if !warm_model.trim().is_empty() && (models.is_empty() || models.iter().any(|m| m.value == warm_model))
    {
        return warm_model;
    }
    if let Some(default) = codex_config_model() {
        return default;
    }
    models
        .first()
        .map(|model| model.value.clone())
        .unwrap_or_default()
}

fn codex_effort_option_info(
    sid: &str,
    efforts: Vec<ModelOption>,
    default_effort: &str,
) -> SessionOptionInfo {
    let pref = option_pref("codex", sid, "effort")
        .filter(|value| efforts.iter().any(|option| option.value == *value));
    let config_effort = codex_config_reasoning_effort();
    let selected = pref
        .or_else(|| {
            config_effort
                .clone()
                .filter(|value| efforts.iter().any(|option| option.value == *value))
        })
        .or_else(|| {
            let fallback = default_effort.trim();
            if !fallback.is_empty() && efforts.iter().any(|option| option.value == fallback) {
                Some(fallback.to_string())
            } else {
                None
            }
        })
        .unwrap_or_default();
    let current = if selected.is_empty() {
        config_effort.unwrap_or_else(|| "默认".into())
    } else {
        option_label(&efforts, &selected).unwrap_or_else(|| selected.clone())
    };
    let note = if efforts.is_empty() {
        "当前模型没有提供可调的思考强度".to_string()
    } else {
        String::new()
    };
    let editable = !efforts.is_empty();
    SessionOptionInfo {
        id: "effort".into(),
        label: "思考强度".into(),
        kind: "effort".into(),
        current,
        selected,
        options: efforts,
        note,
        editable,
    }
}

fn codex_model_list(warm: &WarmSession) -> Vec<ModelOption> {
    if let Ok(result) = warm_request(
        warm,
        "model/list",
        serde_json::json!({"includeHidden": false, "limit": 200}),
        20_000,
    ) {
        let parsed = parse_codex_models(&result);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    // model/list 不可用时，优先用 Codex 自己的 models_cache.json（离线可用），
    // 再退到 config.toml 里的默认模型。
    let mut cached = codex_cached_models();
    if let Some(config_model) = codex_config_model() {
        if !cached.iter().any(|item| item.value == config_model) {
            cached.insert(
                0,
                ModelOption {
                    label: config_model.clone(),
                    value: config_model,
                    description: "config.toml 默认模型".into(),
                },
            );
        }
    }
    cached
}

/// 读取 Codex 本地缓存的模型目录（~/.codex/models_cache.json）。
fn codex_cached_models() -> Vec<ModelOption> {
    let Ok(text) = fs::read_to_string(paths::home().join(".codex").join("models_cache.json")) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    let mut out: Vec<ModelOption> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for item in value
        .get("models")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
    {
        if item.get("visibility").and_then(|v| v.as_str()) == Some("hide") {
            continue;
        }
        let slug = item
            .get("slug")
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if slug.is_empty() || !seen.insert(slug.clone()) {
            continue;
        }
        let label = item
            .get("display_name")
            .or_else(|| item.get("displayName"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| slug.clone());
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        out.push(ModelOption {
            value: slug,
            label,
            description,
        });
        if out.len() >= 80 {
            break;
        }
    }
    out
}

/// 读取 Gemini CLI 官方模型列表（离线走缓存凭据；不依赖 ACP 会话）。
fn gemini_cli_models() -> Vec<ModelOption> {
    let Some((target, kind)) = resolve_cli("gemini") else {
        return Vec::new();
    };
    let mut cmd = cli_target_command(&target, kind);
    cmd.args(["models", "list", "--output-format", "json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(mut child) = cmd.spawn() else {
        return Vec::new();
    };
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if started.elapsed() > std::time::Duration::from_secs(6) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Vec::new();
                }
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
            Err(_) => return Vec::new(),
        }
    }
    let mut stdout = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        use std::io::Read;
        let _ = pipe.read_to_string(&mut stdout);
    }
    let Some(start) = stdout.find('[') else {
        return Vec::new();
    };
    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(&stdout[start..]) else {
        return Vec::new();
    };
    let mut out: Vec<ModelOption> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for item in items {
        let value = item
            .get("modelId")
            .or_else(|| item.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if value.is_empty() || !seen.insert(value.clone()) {
            continue;
        }
        let label = item
            .get("displayName")
            .or_else(|| item.get("name"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| value.clone());
        let description = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        out.push(ModelOption {
            value,
            label,
            description,
        });
    }
    out
}

fn gemini_settings_model() -> String {
    let Ok(text) = fs::read_to_string(paths::home().join(".gemini").join("settings.json")) else {
        return "auto".into();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return "auto".into();
    };
    value
        .pointer("/model/name")
        .or_else(|| value.get("model"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "auto".into())
}

fn codex_models_info(
    warm: Option<&WarmSession>,
    sid: &str,
    models: &[ModelOption],
    efforts: Vec<ModelOption>,
    default_effort: &str,
) -> SessionModelInfo {
    let pref = model_pref("codex", sid)
        .filter(|value| models.is_empty() || models.iter().any(|m| m.value == *value));
    let warm_model = warm
        .and_then(|warm| warm.state.lock().ok().map(|state| state.current_model.clone()))
        .unwrap_or_default();
    let selected = if let Some(value) = pref {
        value
    } else if models.iter().any(|m| m.value == warm_model) {
        warm_model.clone()
    } else {
        String::new()
    };
    let current = if let Some(model) = models.iter().find(|m| m.value == selected) {
        model.label.clone()
    } else if !warm_model.trim().is_empty() {
        warm_model
    } else if let Some(default) = codex_config_model() {
        models
            .iter()
            .find(|m| m.value == default)
            .map(|m| m.label.clone())
            .unwrap_or(default)
    } else {
        "默认".to_string()
    };
    SessionModelInfo {
        agent_id: "codex".to_string(),
        current,
        selected,
        models: models.to_vec(),
        note: String::new(),
        editable: !models.is_empty(),
        options: vec![
            codex_permission_option_info(sid),
            codex_approval_option_info(sid),
            codex_effort_option_info(sid, efforts, default_effort),
            subagent_option_info("codex", sid),
        ],
    }
}

/// 收集 Codex 的模型列表 + 当前模型对应的思考强度；没有常驻进程时只读本地缓存。
fn codex_full_info(
    warm: Option<&WarmSession>,
    sid: &str,
    models: Vec<ModelOption>,
) -> SessionModelInfo {
    let selected_model = codex_selected_model_value(warm, sid, &models);
    let (efforts, default_effort) = codex_effort_options(warm, &selected_model);
    codex_models_info(warm, sid, &models, efforts, &default_effort)
}

/// OpenCode 把模型调用错误只写进自己的日志（ACP 通道什么都不发）。这里记录
/// 本轮开始前的日志长度，回合进行中只看新增部分，发现 stream error 就尽快
/// 把真实原因反馈给界面，而不是干等静默超时。
fn opencode_log_path() -> PathBuf {
    paths::home()
        .join(".local")
        .join("share")
        .join("opencode")
        .join("log")
        .join("opencode.log")
}

fn opencode_log_len() -> u64 {
    fs::metadata(opencode_log_path()).map(|meta| meta.len()).unwrap_or(0)
}

/// 从 OpenCode 日志文本里找某个会话的主模型调用失败行；标题生成之类的
/// 辅助小请求（small=true / agent=title）失败不算主回合失败。
fn parse_opencode_stream_error(text: &str, session_id: &str) -> Option<String> {
    let needle = format!("session.id={session_id}");
    for line in text.lines() {
        if !line.contains("message=\"stream error\"") || !line.contains(&needle) {
            continue;
        }
        if line.contains("small=true") || line.contains("agent=title") {
            continue;
        }
        let detail = line
            .split("error.error=\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap_or("")
            .trim();
        if !detail.is_empty() {
            return Some(detail.chars().take(240).collect());
        }
    }
    None
}

fn opencode_new_stream_error(mark: u64, session_id: &str) -> Option<String> {
    if session_id.trim().is_empty() {
        return None;
    }
    let path = opencode_log_path();
    let len = fs::metadata(&path).ok()?.len();
    if len <= mark {
        return None;
    }
    use std::io::{Read, Seek, SeekFrom};
    let mut file = fs::File::open(&path).ok()?;
    let start = mark.max(len.saturating_sub(256 * 1024));
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(256 * 1024).read_to_end(&mut bytes).ok()?;
    parse_opencode_stream_error(&String::from_utf8_lossy(&bytes), session_id)
}

fn acp_config_kind(entry: &AcpConfigEntry) -> String {
    if entry.category == "thought_level"
        || matches!(
            entry.id.as_str(),
            "reasoning_effort" | "thinking" | "thinkingEffort" | "effort" | "thought_level"
        )
    {
        "effort".into()
    } else if entry.id.eq_ignore_ascii_case("mode") || entry.category == "mode" {
        "mode".into()
    } else {
        "select".into()
    }
}

fn acp_config_label(entry: &AcpConfigEntry, kind: &str) -> String {
    match kind {
        "effort" => "思考强度".into(),
        "mode" => "模式".into(),
        _ => match entry.id.as_str() {
            "allow_all" | "_permissions" | "permissionMode" => "工具权限".into(),
            "workflow_mode" => "工作流".into(),
            "contextWindow" => "上下文窗口".into(),
            _ => {
                let name = entry.name.trim();
                if name.is_empty() {
                    entry.id.clone()
                } else {
                    name.to_string()
                }
            }
        },
    }
}

fn acp_models_info(warm: &WarmSession, agent_id: &str, sid: &str) -> SessionModelInfo {
    let cfg = warm
        .acp_model
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default();
    let mut models = cfg.options;
    if agent_id == "opencode" {
        // OpenCode 自带的 `opencode/*` 免费模型经常触发 Free usage limit reached；
        // 标注说明并把用户自己配置的 provider（DashScope / OpenRouter 等）排前面。
        for item in models.iter_mut() {
            if item.value.starts_with("opencode/") && item.description.trim().is_empty() {
                item.description =
                    "OpenCode 免费模型：额度受限时会返回 Free usage limit reached，无法回复"
                        .to_string();
            }
        }
        models.sort_by_key(|item| item.value.starts_with("opencode/"));
    }
    let selected = cfg.current.clone();
    let current = models
        .iter()
        .find(|item| item.value == selected)
        .map(|item| item.label.clone())
        .filter(|label| !label.trim().is_empty())
        .unwrap_or_else(|| {
            if !selected.trim().is_empty() {
                selected.clone()
            } else {
                model_pref(agent_id, sid).unwrap_or_else(|| "默认".to_string())
            }
        });
    let note = if models.len() == 1 {
        "当前账号或配置只提供一个模型".to_string()
    } else if models.is_empty() {
        "这个 Agent 没有提供可切换的模型".to_string()
    } else {
        String::new()
    };
    let options = cfg
        .configs
        .iter()
        .filter(|entry| !entry.options.is_empty())
        .map(|entry| {
            let kind = acp_config_kind(entry);
            let label = acp_config_label(entry, &kind);
            let selected = entry.current.trim().to_string();
            let current = option_label(&entry.options, &selected).unwrap_or_else(|| {
                if selected.is_empty() {
                    "默认".into()
                } else {
                    selected.clone()
                }
            });
            SessionOptionInfo {
                id: entry.id.clone(),
                label,
                kind,
                current,
                selected,
                options: entry.options.clone(),
                note: String::new(),
                editable: true,
            }
        })
        .collect();
    SessionModelInfo {
        agent_id: agent_id.to_string(),
        current,
        selected,
        models,
        note,
        editable: true,
        options,
    }
}

fn live_warm(agent_id: &str, session_id: &str) -> Option<Arc<WarmSession>> {
    let key = warm_key(agent_id, session_id);
    let warm = warms().lock().unwrap().get(&key).cloned()?;
    let alive = matches!(warm.child.lock().unwrap().try_wait(), Ok(None));
    if alive {
        Some(warm)
    } else {
        None
    }
}

fn session_is_busy(agent_id: &str, session_id: &str) -> bool {
    let sid = normalize_session_id(session_id);
    if active_sessions()
        .lock()
        .unwrap()
        .contains(&format!("{agent_id}:{sid}"))
    {
        return true;
    }
    live_warm(agent_id, &sid)
        .and_then(|warm| warm.state.lock().ok().map(|state| state.active.is_some()))
        .unwrap_or(false)
}

/// 读取/切换模型前确保有一个可用的常驻会话；回复进行中时不另起进程。
fn warm_for_models(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
) -> Result<Arc<WarmSession>, String> {
    let sid = normalize_session_id(session_id);
    if let Some(warm) = live_warm(agent_id, &sid) {
        return Ok(warm);
    }
    if session_is_busy(agent_id, &sid) {
        return Err("这个会话正在回复中，等这一轮结束后再切换模型".into());
    }
    warm_get_or_spawn(app, agent_id, &sid, cwd, false, false)
}

/// 桌面端与手机端共用：读取某会话当前的模型与可选列表。
pub fn session_model_info(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
) -> Result<SessionModelInfo, String> {
    if !is_chattable(agent_id) {
        return Err(format!("{agent_id} 暂不支持切换模型"));
    }
    let sid = normalize_session_id(session_id);
    match agent_id {
        "claude-code" => {
            let warm = live_warm(agent_id, &sid);
            Ok(claude_models_info(warm.as_deref(), &sid))
        }
        "codex" => match warm_for_models(app, agent_id, &sid, cwd) {
            Ok(warm) => {
                let models = codex_model_list(&warm);
                Ok(codex_full_info(Some(&warm), &sid, models))
            }
            Err(error) => {
                let models = codex_cached_models();
                if models.is_empty() {
                    return Err(error);
                }
                let mut info = codex_full_info(None, &sid, models);
                info.editable = false;
                info.note = format!("离线读取本地模型缓存；连接 Codex 失败：{error}");
                Ok(info)
            }
        },
        "gemini-cli" => {
            let warm = warm_for_models(app, agent_id, &sid, cwd);
            match warm {
                Ok(warm) => {
                    let mut info = acp_models_info(&warm, agent_id, &sid);
                    if info.models.is_empty() {
                        let models = gemini_cli_models();
                        if !models.is_empty() {
                            let selected = model_pref(agent_id, &sid)
                                .unwrap_or_else(gemini_settings_model);
                            let current = models
                                .iter()
                                .find(|m| m.value == selected)
                                .map(|m| m.label.clone())
                                .unwrap_or_else(|| selected.clone());
                            info.models = models;
                            info.selected = selected;
                            info.current = current;
                            info.note = "模型列表来自 Gemini CLI 本地缓存".into();
                        }
                    }
                    Ok(info)
                }
                Err(error) => {
                    let models = gemini_cli_models();
                    if models.is_empty() {
                        return Err(error);
                    }
                    let selected = model_pref(agent_id, &sid).unwrap_or_else(gemini_settings_model);
                    let current = models
                        .iter()
                        .find(|m| m.value == selected)
                        .map(|m| m.label.clone())
                        .unwrap_or_else(|| selected.clone());
                    Ok(SessionModelInfo {
                        agent_id: agent_id.to_string(),
                        current,
                        selected: selected.clone(),
                        models,
                        note: format!("已读取本地模型列表；登录 Gemini 后可切换：{error}"),
                        editable: false,
                        options: Vec::new(),
                    })
                }
            }
        }
        _ => {
            let warm = warm_for_models(app, agent_id, &sid, cwd)?;
            Ok(acp_models_info(&warm, agent_id, &sid))
        }
    }
}

/// 桌面端与手机端共用：切换某会话使用的模型，成功后记住偏好。
pub fn switch_session_model(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    model: &str,
) -> Result<SessionModelInfo, String> {
    if !is_chattable(agent_id) {
        return Err(format!("{agent_id} 暂不支持切换模型"));
    }
    let model = model.trim();
    if !valid_model_value(model) {
        return Err("模型名称不合法".into());
    }
    let sid = normalize_session_id(session_id);
    if session_is_busy(agent_id, &sid) {
        return Err("这个会话正在回复中，等这一轮结束后再切换模型".into());
    }
    match agent_id {
        "claude-code" => {
            let (models, _) = claude_model_options();
            if !models.iter().any(|item| item.value == model) {
                return Err(format!("Claude 不支持这个模型：{model}"));
            }
            if let Some(warm) = live_warm(agent_id, &sid) {
                claude_set_model(&warm, model)?;
            }
            save_model_pref(agent_id, &sid, Some(model));
            let warm = live_warm(agent_id, &sid);
            Ok(claude_models_info(warm.as_deref(), &sid))
        }
        "codex" => {
            let warm = warm_for_models(app, agent_id, &sid, cwd)?;
            let models = codex_model_list(&warm);
            if !models.is_empty() && !models.iter().any(|item| item.value == model) {
                return Err(format!("Codex 不支持这个模型：{model}"));
            }
            if let Ok(mut state) = warm.state.lock() {
                state.current_model = model.to_string();
            }
            save_model_pref(agent_id, &sid, Some(model));
            let (efforts, default_effort) = codex_effort_options(Some(&warm), model);
            if let Some(pref) = option_pref("codex", &sid, "effort") {
                if !efforts.is_empty() && !efforts.iter().any(|option| option.value == pref) {
                    save_option_pref("codex", &sid, "effort", None);
                }
            }
            Ok(codex_models_info(
                Some(&warm),
                &sid,
                &models,
                efforts,
                &default_effort,
            ))
        }
        _ => {
            let warm = warm_for_models(app, agent_id, &sid, cwd)?;
            let session_cur = warm
                .state
                .lock()
                .map(|state| state.thread_id.clone())
                .unwrap_or_default();
            if session_cur.trim().is_empty() {
                return Err("常驻会话还没有准备好".into());
            }
            let current_cfg = warm
                .acp_model
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(cfg) = current_cfg {
                if !cfg.options.is_empty() && !cfg.options.iter().any(|item| item.value == model) {
                    return Err(format!("该 Agent 不支持这个模型：{model}"));
                }
            }
            acp_set_model(&warm, &session_cur, model)?;
            save_model_pref(agent_id, &sid, Some(model));
            Ok(acp_models_info(&warm, agent_id, &sid))
        }
    }
}

/// 回收空闲的常驻进程：思考强度/子 Agent 这类启动参数只能重启后生效。
/// 调用方已经确认 session_is_busy 为假；这里再检查一次回合状态，避免杀掉正在回复的进程。
fn drop_idle_warm(agent_id: &str, sid: &str) {
    let warm = warms()
        .lock()
        .unwrap()
        .get(&warm_key(agent_id, sid))
        .cloned();
    let Some(warm) = warm else {
        return;
    };
    let busy = warm
        .state
        .lock()
        .map(|state| state.active.is_some())
        .unwrap_or(true);
    if busy {
        return;
    }
    warms()
        .lock()
        .unwrap()
        .retain(|_, item| !Arc::ptr_eq(item, &warm));
    kill_warm_process(&warm);
}

/// 切换模型之外的原生会话选项：思考强度、子 Agent、ACP 模式/权限等。
pub fn switch_session_option(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    option_id: &str,
    value: &str,
) -> Result<SessionModelInfo, String> {
    if !is_chattable(agent_id) {
        return Err(format!("{agent_id} 暂不支持在对话里调整选项"));
    }
    let option_id = option_id.trim();
    if !valid_option_id(option_id) {
        return Err("选项名称不合法".into());
    }
    let value = value.trim();
    if !valid_option_value(value) {
        return Err("选项取值不合法".into());
    }
    let sid = normalize_session_id(session_id);
    if session_is_busy(agent_id, &sid) {
        return Err("这个会话正在回复中，等这一轮结束后再切换选项".into());
    }
    match agent_id {
        "claude-code" => match option_id {
            "permission_mode" => {
                let valid = claude_permission_options()
                    .iter()
                    .any(|option| option.value == value);
                if !valid {
                    return Err(format!("Claude 不支持这个权限模式：{value}"));
                }
                if let Some(warm) = live_warm(agent_id, &sid) {
                    claude_set_permission_mode(&warm, value)?;
                }
                save_option_pref(agent_id, &sid, "permission_mode", Some(value));
                let warm = live_warm(agent_id, &sid);
                Ok(claude_models_info(warm.as_deref(), &sid))
            }
            "effort" => {
                if !matches!(value, "" | "low" | "medium" | "high" | "xhigh" | "max") {
                    return Err(format!("Claude 不支持这个思考强度：{value}"));
                }
                save_option_pref(
                    agent_id,
                    &sid,
                    "effort",
                    if value.is_empty() { None } else { Some(value) },
                );
                drop_idle_warm(agent_id, &sid);
                let warm = live_warm(agent_id, &sid);
                Ok(claude_models_info(warm.as_deref(), &sid))
            }
            "subagent" => {
                if !matches!(value, "on" | "off") {
                    return Err(format!("子 Agent 开关只能是 on 或 off：{value}"));
                }
                save_option_pref(agent_id, &sid, "subagent", Some(value));
                drop_idle_warm(agent_id, &sid);
                let warm = live_warm(agent_id, &sid);
                Ok(claude_models_info(warm.as_deref(), &sid))
            }
            _ => Err(format!("Claude 不支持选项 {option_id}")),
        },
        "codex" => match option_id {
            "permission_mode" => {
                if !matches!(value, "workspace-write" | "read-only" | "danger-full-access") {
                    return Err(format!("Codex 不支持这个权限模式：{value}"));
                }
                save_option_pref(agent_id, &sid, "permission_mode", Some(value));
                let warm = live_warm(agent_id, &sid);
                let models = warm
                    .as_deref()
                    .map(codex_model_list)
                    .unwrap_or_else(codex_cached_models);
                Ok(codex_full_info(warm.as_deref(), &sid, models))
            }
            "approval_policy" => {
                if !matches!(value, "on-request" | "untrusted" | "never") {
                    return Err(format!("Codex 不支持这个审批策略：{value}"));
                }
                save_option_pref(agent_id, &sid, "approval_policy", Some(value));
                let warm = live_warm(agent_id, &sid);
                let models = warm
                    .as_deref()
                    .map(codex_model_list)
                    .unwrap_or_else(codex_cached_models);
                Ok(codex_full_info(warm.as_deref(), &sid, models))
            }
            "effort" => {
                let warm = live_warm(agent_id, &sid);
                let models = warm
                    .as_deref()
                    .map(codex_model_list)
                    .unwrap_or_else(codex_cached_models);
                let selected_model = codex_selected_model_value(warm.as_deref(), &sid, &models);
                let (efforts, default_effort) = codex_effort_options(warm.as_deref(), &selected_model);
                if value.is_empty() {
                    save_option_pref(agent_id, &sid, "effort", None);
                } else if efforts.is_empty() || efforts.iter().any(|option| option.value == value) {
                    save_option_pref(agent_id, &sid, "effort", Some(value));
                } else {
                    return Err(format!("Codex 当前模型不支持这个思考强度：{value}"));
                }
                match warm {
                    Some(warm) => Ok(codex_models_info(
                        Some(&warm),
                        &sid,
                        &models,
                        efforts,
                        &default_effort,
                    )),
                    None => Ok(codex_full_info(None, &sid, models)),
                }
            }
            "subagent" => {
                if !matches!(value, "on" | "off") {
                    return Err(format!("子 Agent 开关只能是 on 或 off：{value}"));
                }
                save_option_pref(agent_id, &sid, "subagent", Some(value));
                drop_idle_warm(agent_id, &sid);
                let warm = live_warm(agent_id, &sid);
                let models = warm
                    .as_deref()
                    .map(codex_model_list)
                    .unwrap_or_else(codex_cached_models);
                Ok(codex_full_info(warm.as_deref(), &sid, models))
            }
            _ => Err(format!("Codex 不支持选项 {option_id}")),
        },
        _ if is_acp_agent(agent_id) => {
            // 显式点选选项时才连接该 Agent 的常驻进程。
            let warm = warm_for_models(app, agent_id, &sid, cwd)?;
            let session_cur = warm
                .state
                .lock()
                .map(|state| state.thread_id.clone())
                .unwrap_or_default();
            if session_cur.trim().is_empty() {
                return Err("常驻会话还没有准备好".into());
            }
            let entry = warm
                .acp_model
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
                .unwrap_or_default()
                .configs
                .into_iter()
                .find(|entry| entry.id == option_id)
                .ok_or_else(|| format!("这个 Agent 没有提供选项 {option_id}"))?;
            if !entry.options.iter().any(|option| option.value == value) {
                return Err(format!("该 Agent 不支持这个取值：{value}"));
            }
            acp_set_config_entry(&warm, &session_cur, option_id, value)?;
            save_option_pref(agent_id, &sid, option_id, Some(value));
            Ok(acp_models_info(&warm, agent_id, &sid))
        }
        _ => Err(format!("{agent_id} 不支持选项 {option_id}")),
    }
}

/// 通用 CLI 对话不强制项目目录：没带 cwd 时和终端一样落在用户主目录。
fn cwd_or_home(cwd: &str) -> String {
    if cwd.trim().is_empty() {
        crate::paths::home().to_string_lossy().to_string()
    } else {
        cwd.to_string()
    }
}

#[tauri::command]
pub async fn get_session_models(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    cwd: String,
) -> Result<SessionModelInfo, String> {
    // 读取模型需要拉起/握手 CLI（ACP 可能要几秒），放到阻塞线程避免卡住主线程。
    tauri::async_runtime::spawn_blocking(move || {
        session_model_info(Some(app), &agent_id, &session_id, &cwd_or_home(&cwd))
    })
    .await
    .map_err(|e| format!("读取模型失败：{e}"))?
}

#[tauri::command]
pub async fn set_session_model(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    cwd: String,
    model: String,
) -> Result<SessionModelInfo, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    tauri::async_runtime::spawn_blocking(move || {
        switch_session_model(Some(app), &agent_id, &session_id, &cwd_or_home(&cwd), &model)
    })
    .await
    .map_err(|e| format!("切换模型失败：{e}"))?
}

#[tauri::command]
pub async fn set_session_option(
    app: tauri::AppHandle,
    agent_id: String,
    session_id: String,
    cwd: String,
    option_id: String,
    value: String,
) -> Result<SessionModelInfo, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    tauri::async_runtime::spawn_blocking(move || {
        switch_session_option(
            Some(app),
            &agent_id,
            &session_id,
            &cwd_or_home(&cwd),
            &option_id,
            &value,
        )
    })
    .await
    .map_err(|e| format!("切换选项失败：{e}"))?
}

/// 启动前先确认登录状态，别让「未登录」表现成卡住。
///
/// Gemini CLI 是个反例：`gemini --acp` 在未登录时不会报错，而是往 stdout
/// 打印 OAuth 授权链接并等用户输入授权码，握手就一直不返回。以前表现为
/// 打开会话转圈 30 秒，甚至像「弹了个登录页」。这里提前拦下并说清怎么办。
fn preflight_auth(agent_id: &str) -> Result<(), String> {
    if agent_id != "gemini-cli" {
        return Ok(());
    }
    let has_key = std::env::var("GEMINI_API_KEY")
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("GOOGLE_API_KEY")
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
    let has_creds = std::env::var("USERPROFILE")
        .ok()
        .map(|home| PathBuf::from(home).join(".gemini").join("oauth_creds.json"))
        .map(|path| path.is_file())
        .unwrap_or(false);
    if has_key || has_creds {
        return Ok(());
    }
    Err("Gemini CLI 还没登录：点工作台里的「登录」（会在终端打开 gemini），\
按提示完成 Google 授权；或设置 GEMINI_API_KEY 后重试。"
        .into())
}

fn warm_spawn(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    read_only: bool,
    fresh: bool,
) -> Result<Arc<WarmSession>, String> {
    preflight_auth(agent_id)?;
    // Claude / Codex 启动前把项目目录写入「已信任」配置，避免会话或待办卡在首启确认。
    crate::commands::prepare_cli_project_trust(agent_id, cwd);
    let (mut cmd, _name) = cli_command(agent_id)?;
    match agent_id {
        "claude-code" => {
            let permission_mode =
                option_pref_for_spawn(agent_id, session_id, fresh, "permission_mode")
                    .unwrap_or_else(|| {
                        if read_only { "plan" } else { "acceptEdits" }.to_string()
                    });
            cmd.arg("-p")
                .arg("--input-format")
                .arg("stream-json")
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                .arg("--include-partial-messages")
                .arg("--permission-prompt-tool")
                .arg("stdio")
                .arg("--permission-mode")
                .arg(permission_mode);
            if !session_id.trim().is_empty() {
                cmd.arg(if fresh { "--session-id" } else { "--resume" })
                    .arg(session_id);
            }
            if let Some(model) = model_pref_for_spawn(agent_id, session_id, fresh) {
                cmd.arg("--model").arg(model);
            }
            let effort = option_pref_for_spawn(agent_id, session_id, fresh, "effort");
            let subagent_off = option_pref_for_spawn(agent_id, session_id, fresh, "subagent")
                .as_deref()
                == Some("off");
            for arg in claude_extra_args(effort.as_deref(), subagent_off) {
                cmd.arg(arg);
            }
        }
        "codex" => {
            cmd.arg("app-server");
            let subagent_off = option_pref_for_spawn(agent_id, session_id, fresh, "subagent")
                .as_deref()
                == Some("off");
            for arg in codex_feature_args(subagent_off) {
                cmd.arg(arg);
            }
        }
        _ => {
            if let Some(spec) = acp_spec(agent_id) {
                for arg in spec.args {
                    cmd.arg(arg);
                }
            } else {
                cmd.arg("app-server");
            }
        }
    }
    if Path::new(cwd).is_dir() {
        cmd.current_dir(cwd);
    }
    if agent_id == "codex" && std::env::var_os("OPENAI_API_KEY").is_none() {
        if let Some(secret) = codex_key_from_auth() {
            cmd.env("OPENAI_API_KEY", secret);
        }
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动常驻会话失败：{e}"))?;
    let stdin = child.stdin.take().ok_or("常驻进程没有 stdin")?;
    let stdout = child.stdout.take().ok_or("常驻进程没有 stdout")?;
    let stderr = child.stderr.take();
    let child = Arc::new(Mutex::new(child));
    let warm = Arc::new(WarmSession {
        agent_id: agent_id.to_string(),
        cwd: cwd.to_string(),
        read_only,
        app,
        child,
        stdin: Mutex::new(stdin),
        state: Mutex::new(WarmState {
            thread_id: session_id.to_string(),
            active: None,
            next_id: 0,
            current_model: String::new(),
        }),
        responses: Mutex::new(HashMap::new()),
        acp_model: Mutex::new(None),
        control_waiters: Mutex::new(HashMap::new()),
        last_used: AtomicU64::new(now_millis()),
    });

    if let Some(pipe) = stderr {
        std::thread::spawn(move || {
            // 常驻进程的 stderr 只用来兜底排错，读走避免管道写满。
            for _ in BufReader::new(pipe).lines().map_while(Result::ok) {}
        });
    }

    let reader = Arc::clone(&warm);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                continue;
            };
            warm_handle(&reader, value);
        }
        warm_exit(&reader);
    });

    // Codex 的 app-server 必须先握手；失败就当常驻不可用，让调用方回退一次性进程。
    if agent_id == "codex" {
        let init = warm_request(
            &warm,
            "initialize",
            serde_json::json!({
                "clientInfo": {
                    "name": "logtrace",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }),
            20_000,
        );
        if let Err(error) = init {
            kill_warm_process(&warm);
            return Err(error);
        }
        let _ = warm_notify(&warm, "initialized", serde_json::json!({}));
    }

    // OpenCode / Copilot 的 ACP 握手：先 initialize，再恢复已有会话（session/load
    // 会把历史作为通知重放回来，此时还没有活跃回合，会被忽略），否则新建会话。
    if is_acp_agent(agent_id) {
        let init = warm_request(
            &warm,
            "initialize",
            serde_json::json!({
                "protocolVersion": 1,
                "clientInfo": {
                    "name": "logtrace",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                // 文件读写与终端都由 CLI 自己处理，不把权限交给客户端。
                "clientCapabilities": {
                    "fs": {"readTextFile": false, "writeTextFile": false},
                    "terminal": false,
                },
            }),
            20_000,
        );
        if let Err(error) = init {
            kill_warm_process(&warm);
            return Err(error);
        }
        let mut resumed = false;
        // 草稿会话（空 id 或新建）的模型偏好记在 `agent|` 下；已有会话按会话 id 记。
        let pref_sid = if fresh || session_id.trim().is_empty() {
            String::new()
        } else {
            session_id.to_string()
        };
        let mut load_error: Option<String> = None;
        if !fresh && !session_id.trim().is_empty() {
            match warm_request(
                &warm,
                "session/load",
                serde_json::json!({
                    "sessionId": session_id,
                    "cwd": cwd,
                    "mcpServers": [],
                }),
                60_000,
            ) {
                Ok(value) => {
                    resumed = true;
                    apply_acp_model(&warm, session_id, &pref_sid, &value);
                }
                Err(error) => load_error = Some(error),
            }
        }
        if !resumed {
            // 新接入的 ACP CLI 如果没有恢复成功，宁可报错也不默默新开一个会话，
            // 否则界面显示的是旧会话，内容却写进了另一个会话文件。
            if let Some(error) = load_error {
                if !supports_one_shot(agent_id) {
                    kill_warm_process(&warm);
                    return Err(format!(
                        "恢复会话失败（该 CLI 可能不支持 ACP session/load，或会话 id 已失效）：{error}"
                    ));
                }
            }
            match warm_request(
                &warm,
                "session/new",
                serde_json::json!({"cwd": cwd, "mcpServers": []}),
                60_000,
            ) {
                Ok(value) => {
                    let new_id = value
                        .get("sessionId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if new_id.is_empty() {
                        kill_warm_process(&warm);
                        return Err("ACP 会话没有返回 session id".into());
                    }
                    if let Ok(mut state) = warm.state.lock() {
                        state.thread_id = new_id.clone();
                    }
                    apply_acp_model(&warm, &new_id, &pref_sid, &value);
                }
                Err(error) => {
                    kill_warm_process(&warm);
                    return Err(error);
                }
            }
        }
    }

    warms()
        .lock()
        .unwrap()
        .insert(warm_key(agent_id, session_id), Arc::clone(&warm));
    // 新建会话时 CLI 在握手阶段才给出真实 session id：登记别名，下一条消息能命中同一进程。
    if is_acp_agent(agent_id) {
        let real_id = warm
            .state
            .lock()
            .map(|state| state.thread_id.clone())
            .unwrap_or_default();
        if !real_id.is_empty() && real_id != session_id {
            warms()
                .lock()
                .unwrap()
                .entry(warm_key(agent_id, &real_id))
                .or_insert_with(|| Arc::clone(&warm));
        }
    }

    // 空闲回收线程：没有正在跑的回合就关掉，下次消息再按需拉起。
    let reaper = Arc::clone(&warm);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let idle = now_millis().saturating_sub(reaper.last_used.load(Ordering::SeqCst));
        let busy = reaper
            .state
            .lock()
            .map(|state| state.active.is_some())
            .unwrap_or(true);
        if busy {
            continue;
        }
        if idle > WARM_IDLE_SECS * 1000 {
            let key = warm_key(&reaper.agent_id, &reaper.state.lock().unwrap().thread_id);
            warms()
                .lock()
                .unwrap()
                .retain(|_, item| !Arc::ptr_eq(item, &reaper));
            kill_warm_process(&reaper);
            let _ = key;
            break;
        }
    });

    Ok(warm)
}

/// 每个会话一把创建锁：打开模型列表和发送消息可能同时要求拉起同一个
/// 常驻进程，串行化后第二个调用直接复用它，不会出现两个 CLI 抢同一个会话。
fn spawn_lock(key: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(key.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

fn warm_get_or_spawn(
    app: Option<tauri::AppHandle>,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    read_only: bool,
    fresh: bool,
) -> Result<Arc<WarmSession>, String> {
    let key = warm_key(agent_id, session_id);
    let lock = spawn_lock(&key);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let existing = warms().lock().unwrap().get(&key).cloned();
    if let Some(warm) = existing {
        let alive = matches!(warm.child.lock().unwrap().try_wait(), Ok(None));
        if alive {
            return Ok(warm);
        }
        warms().lock().unwrap().remove(&key);
    }
    warm_spawn(app, agent_id, session_id, cwd, read_only, fresh)
}

/// 取当前回合并更新活跃时间；返回可供 emit 使用的字段副本。
fn warm_touch(warm: &WarmSession) -> Option<(String, String, Usage)> {
    let mut state = warm.state.lock().ok()?;
    let active = state.active.as_mut()?;
    active.last_activity = now_millis();
    Some((
        active.run_id.clone(),
        active.session_out.clone(),
        active.usage,
    ))
}

/// 同一轮回复里的多个步骤/工具调用之间补空行，避免多段正文粘成一句。
fn warm_mark_break(warm: &WarmSession) {
    if let Ok(mut state) = warm.state.lock() {
        if let Some(active) = state.active.as_mut() {
            if !active.collected.trim().is_empty() {
                active.needs_break = true;
            }
        }
    }
}

fn warm_delta(warm: &WarmSession, text: &str) {
    if text.is_empty() {
        return;
    }
    let Some((run_id, session_out, prefix)) = (|| {
        let mut state = warm.state.lock().ok()?;
        let active = state.active.as_mut()?;
        active.last_activity = now_millis();
        let mut prefix = String::new();
        if active.needs_break {
            if !active.collected.trim().is_empty() {
                active.collected.push_str("\n\n");
                prefix.push_str("\n\n");
            }
            active.needs_break = false;
        }
        active.saw_delta = true;
        active.collected.push_str(text);
        Some((active.run_id.clone(), active.session_out.clone(), prefix))
    })() else {
        return;
    };
    if !prefix.is_empty() {
        emit(
            warm.app.as_ref(),
            &run_id,
            "delta",
            &prefix,
            &session_out,
            Usage::default(),
        );
    }
    emit(
        warm.app.as_ref(),
        &run_id,
        "delta",
        text,
        &session_out,
        Usage::default(),
    );
}

fn warm_tool(warm: &WarmSession, label: &str) {
    warm_mark_break(warm);
    let Some((run_id, session_out, _)) = warm_touch(warm) else {
        return;
    };
    emit(
        warm.app.as_ref(),
        &run_id,
        "tool",
        label,
        &session_out,
        Usage::default(),
    );
}

fn warm_tool_result(warm: &WarmSession, text: &str) {
    if text.trim().is_empty() {
        return;
    }
    warm_mark_break(warm);
    let Some((run_id, session_out, _)) = warm_touch(warm) else {
        return;
    };
    emit(
        warm.app.as_ref(),
        &run_id,
        "tool-result",
        text,
        &session_out,
        Usage::default(),
    );
}

/// ACP 工具调用结果文本：只取文字内容并截断，避免整段 diff 灌进抽屉。
fn acp_tool_content_text(update: &serde_json::Value) -> Option<String> {
    let items = update.get("content")?.as_array()?;
    let mut out = String::new();
    for item in items {
        let text = item
            .pointer("/content/text")
            .or_else(|| item.get("text"))
            .and_then(|v| v.as_str());
        if let Some(text) = text {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(trimmed);
            }
        }
    }
    if out.is_empty() {
        return None;
    }
    let mut short: String = out.chars().take(700).collect();
    if out.chars().count() > 700 {
        short.push_str("\n…（已截断）");
    }
    Some(short)
}

/// ACP 的 `session/update` 通知：正文增量与工具调用。
fn handle_acp_update(warm: &WarmSession, params: &serde_json::Value) {
    let Some(update) = params.get("update") else {
        return;
    };
    let kind = update
        .get("sessionUpdate")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    match kind {
        "agent_message_chunk" => {
            // ACP 允许每条 update 带 messageId；切换到下一条消息时补一个空行。
            if let Some(mid) = update
                .get("messageId")
                .or_else(|| update.pointer("/message/id"))
                .and_then(|v| v.as_str())
            {
                let changed = {
                    let mut state = warm.state.lock().unwrap_or_else(|e| e.into_inner());
                    match state.active.as_mut() {
                        Some(active) => {
                            let changed = !active.last_update_message.is_empty()
                                && active.last_update_message != mid;
                            if active.last_update_message != mid {
                                active.last_update_message = mid.to_string();
                                if changed && !active.collected.trim().is_empty() {
                                    active.needs_break = true;
                                }
                            }
                            changed
                        }
                        None => false,
                    }
                };
                let _ = changed;
            }
            if let Some(text) = update.pointer("/content/text").and_then(|v| v.as_str()) {
                warm_delta(warm, text);
            }
        }
        "agent_thought_chunk" => {
            // 推理内容不展示，但说明模型仍在工作，刷新静默看门狗即可。
            let _ = warm_touch(warm);
        }
        "tool_call" => {
            let title = update
                .get("title")
                .and_then(|v| v.as_str())
                .map(|v| v.trim())
                .filter(|v| !v.is_empty());
            let label = match title {
                Some(title) => {
                    let line = title.lines().next().unwrap_or("").trim();
                    line.chars().take(60).collect::<String>()
                }
                None => match update.get("kind").and_then(|v| v.as_str()) {
                    Some("read") => "读取文件".to_string(),
                    Some("edit") => "修改文件".to_string(),
                    Some("execute") => "运行命令".to_string(),
                    Some("search") => "搜索代码".to_string(),
                    Some("fetch") => "联网检索".to_string(),
                    Some(other) => other.to_string(),
                    None => "工具调用".to_string(),
                },
            };
            warm_tool(warm, &label);
        }
        "tool_call_update" => {
            if update.get("status").and_then(|v| v.as_str()) == Some("completed") {
                if let Some(text) = acp_tool_content_text(update) {
                    warm_tool_result(warm, &text);
                }
            }
        }
        _ => {}
    }
}

/// ACP 的 `session/prompt` 响应在本轮结束时才返回：写入用量并收尾。
fn finish_acp_prompt(warm: &WarmSession, value: &serde_json::Value) {
    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("Agent 返回了错误");
        warm_finish(warm, Some(message.to_string()));
        return;
    }
    if let Some(usage) = value.pointer("/result/usage") {
        if let Ok(mut state) = warm.state.lock() {
            if let Some(active) = state.active.as_mut() {
                let input = usage
                    .get("inputTokens")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0)
                    + usage
                        .get("cachedReadTokens")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0);
                let output = usage
                    .get("outputTokens")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                if input > 0 || output > 0 {
                    active.usage.input = input;
                    active.usage.output = output;
                }
            }
        }
    }
    warm_finish(warm, None);
}

/// 有些 CLI 的报错会把整段请求/上下文一起回显，截断后再发给界面，避免一大块红字淹没对话。
fn truncate_error(message: &str, limit: usize) -> String {
    let trimmed = message.trim();
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }
    let cut: String = trimmed.chars().take(limit).collect();
    format!("{cut}…（错误信息过长已截断）")
}

fn warm_finish(warm: &WarmSession, error: Option<String>) -> Option<WarmTurn> {
    let mut state = warm.state.lock().ok()?;
    let active = state.active.take()?;
    let error = error.map(|message| truncate_error(&message, 600));
    let had_error = error.is_some();
    let cancelled = cancelled_runs().lock().unwrap().contains(&active.run_id);
    if cancelled {
        // 用户点了停止：保留已经产出的部分，不再补一条「进程退出」的噪音错误。
        if !active.collected.trim().is_empty() {
            emit(
                warm.app.as_ref(),
                &active.run_id,
                "final",
                active.collected.trim_end(),
                &active.session_out,
                active.usage,
            );
        }
    } else if let Some(message) = error {
        emit(
            warm.app.as_ref(),
            &active.run_id,
            "error",
            &message,
            &active.session_out,
            active.usage,
        );
    } else if !cancelled && active.collected.trim().is_empty() {
        emit(
            warm.app.as_ref(),
            &active.run_id,
            "error",
            "Agent 没有返回任何内容",
            &active.session_out,
            active.usage,
        );
    } else if !active.collected.trim().is_empty() {
        emit(
            warm.app.as_ref(),
            &active.run_id,
            "final",
            active.collected.trim_end(),
            &active.session_out,
            active.usage,
        );
    }
    let prompt_preview = runs()
        .lock()
        .ok()
        .and_then(|map| map.get(&active.run_id).map(|run| run.prompt.clone()))
        .unwrap_or_default();
    // ACP 会话不一定有本地文件；在发出 done 之前记一条元数据（不存正文），
    // 这样前端收到 done 后立刻重扫时，扫描器已经能把新会话列出来。
    if is_acp_agent(&warm.agent_id)
        && crate::acp_sessions::tracks_metadata(&warm.agent_id)
        && !cancelled
        && !active.session_out.trim().is_empty()
    {
        crate::acp_sessions::record_session(
            &warm.agent_id,
            &active.session_out,
            &warm.cwd,
            &prompt_preview,
        );
    }
    emit(
        warm.app.as_ref(),
        &active.run_id,
        "done",
        "",
        &active.session_out,
        active.usage,
    );
    let model_for_usage = state.current_model.clone();
    drop(state);
    // 把本轮 CLI 上报的 token 记入统一用量账本（覆盖 Kimi / Qwen / 豆包 等 ACP CLI）。
    let usage_session = if active.session_out.trim().is_empty() {
        active.lock_session.clone()
    } else {
        active.session_out.clone()
    };
    crate::usage::record_chat_run(
        &warm.agent_id,
        &warm.cwd,
        &usage_session,
        &active.run_id,
        &model_for_usage,
        active.usage.input,
        active.usage.output,
    );
    runs().lock().unwrap().remove(&active.run_id);
    latest_text().lock().unwrap().remove(&active.run_id);
    chat_pings().lock().unwrap().remove(&active.run_id);
    cancelled_runs().lock().unwrap().remove(&active.run_id);
    end_run(&warm.agent_id, &active.lock_session);
    // 全新会话拿到真实 id 后，把草稿阶段的模型选择迁过去（未取消时）。
    if active.fresh_draft && !cancelled && !active.session_out.trim().is_empty() {
        let agent = warm.agent_id.clone();
        let real = active.session_out.clone();
        with_model_prefs(|map| move_draft_pref_in_map(map, &agent, &real));
        with_option_prefs(|map| move_draft_option_prefs_in_map(map, &agent, &real));
    }
    if !cancelled {
        let preview = active
            .collected
            .trim()
            .replace(['\r', '\n'], " ")
            .chars()
            .take(72)
            .collect::<String>();
        let prompt_line = prompt_preview.trim().replace(['\r', '\n'], " ");
        let alias = crate::commands::chat_session_metas()
            .get(&format!("{}|{}", warm.agent_id, active.session_out))
            .map(|meta| meta.alias.trim().to_string())
            .unwrap_or_default();
        let label = if !alias.is_empty() {
            alias.chars().take(28).collect::<String>()
        } else if !prompt_line.is_empty() {
            prompt_line.chars().take(28).collect::<String>()
        } else if !preview.is_empty() {
            preview.chars().take(28).collect::<String>()
        } else {
            warm.agent_id.clone()
        };
        let project_label = Path::new(&warm.cwd)
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty());
        let source = match project_label {
            Some(project) => format!("{project} · {}", warm.agent_id),
            None => warm.agent_id.clone(),
        };
        if had_error || active.collected.trim().is_empty() {
            let body = if preview.is_empty() {
                format!("{source} · 会话异常结束，点开查看")
            } else {
                format!("{source}：{preview}")
            };
            crate::notifications::push_and_notify(
                warm.app.as_ref(),
                None,
                "chat_failed",
                &format!("对话需要处理 · {label}"),
                &body,
                &warm.agent_id,
                &active.session_out,
                "",
            );
        } else {
            let body = if preview.is_empty() {
                format!("{source} · 已完成，点开查看")
            } else {
                format!("{source}：{preview}")
            };
            let url = crate::notifications::chat_done_url(&warm.agent_id, &active.session_out);
            crate::notifications::push_and_notify(
                warm.app.as_ref(),
                None,
                "chat_done",
                &format!("对话已完成 · {label}"),
                &body,
                &warm.agent_id,
                &active.session_out,
                &url,
            );
        }
    }
    crate::companion::notify_change();
    Some(active)
}

fn warm_exit(warm: &Arc<WarmSession>) {
    // 进程退出：正在跑的回合要给出明确失败，而不是让界面永远转圈。
    if let Some(active) = warm_finish(warm, Some("常驻会话进程已退出，下次发送会自动重启".into())) {
        let _ = active.done.send(Err("常驻会话进程已退出".into()));
    }
    warms()
        .lock()
        .unwrap()
        .retain(|_, item| !Arc::ptr_eq(item, warm));
}

/// Codex 工具条目的中文标签，尽量短，只用于抽屉里的过程提示。
fn codex_item_label(item: &serde_json::Value) -> String {
    let typ = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match typ {
        "commandExecution" => {
            let command = item.get("command").and_then(|c| c.as_str()).unwrap_or("命令");
            format!("运行 {}", command.chars().take(60).collect::<String>())
        }
        "fileChange" => "修改文件".into(),
        "mcpToolCall" => {
            let name = item
                .get("tool")
                .and_then(|t| t.as_str())
                .or_else(|| item.get("name").and_then(|t| t.as_str()))
                .unwrap_or("MCP 工具");
            format!("调用 {name}")
        }
        "webSearch" => "联网检索".into(),
        "imageView" => "查看图片".into(),
        "reasoning" => return String::new(),
        other => other.to_string(),
    }
}

/// 把审批请求登记到界面并等待用户选择；`respond` 负责把选择转成对应 CLI 的响应报文。
///
/// 必须放到新线程：读进程 stdout 的线程一旦在这里阻塞，Agent 后续的输出
/// （包括用户判断所需的上下文）就再也读不到，会看起来像卡死。
fn register_permission(
    warm: &Arc<WarmSession>,
    title: String,
    kind: String,
    detail: String,
    choices: Vec<serde_json::Value>,
    respond: impl FnOnce(Option<String>) -> serde_json::Value + Send + 'static,
) {
    register_permission_full(warm, title, kind, detail, choices, None, respond);
}

/// 带结构化问题的审批/提问弹窗（Claude AskUserQuestion / Codex requestUserInput）。
fn register_permission_full(
    warm: &Arc<WarmSession>,
    title: String,
    kind: String,
    detail: String,
    choices: Vec<serde_json::Value>,
    questions: Option<serde_json::Value>,
    respond: impl FnOnce(Option<String>) -> serde_json::Value + Send + 'static,
) {
    let permission_id = next_permission_id();
    let (tx, rx) = std::sync::mpsc::channel();
    let agent_id = warm.agent_id.clone();
    let session_id = {
        let state = warm.state.lock().unwrap_or_else(|e| e.into_inner());
        state
            .active
            .as_ref()
            .map(|active| active.session_out.clone())
            .unwrap_or_default()
    };
    let is_question = questions.is_some();
    let notify_title = if is_question {
        "Agent 在等你选择".to_string()
    } else {
        format!("Agent 请求确认：{}", title.chars().take(44).collect::<String>())
    };
    let notify_body = if detail.trim().is_empty() {
        title.chars().take(120).collect::<String>()
    } else {
        detail.trim().chars().take(120).collect::<String>()
    };
    let mut payload = serde_json::json!({
        "permissionId": permission_id.clone(),
        "agentId": agent_id.clone(),
        "sessionId": session_id.clone(),
        "title": title,
        "kind": kind,
        "detail": detail,
        "options": choices,
    });
    if let Some(questions) = questions {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("questions".into(), questions);
        }
    }
    // 不管用户当前在电脑还是手机，都把等待确认/提问推到通知队列，避免回合默默等到超时。
    crate::notifications::push_and_notify(
        warm.app.as_ref(),
        None,
        if is_question { "chat_question" } else { "chat_permission" },
        &notify_title,
        &notify_body,
        &agent_id,
        &session_id,
        &crate::notifications::chat_done_url(&agent_id, &session_id),
    );
    // 先登记再通知：对话页可能刚好在这一刻重新打开，靠 list 也能拿到。
    if let Ok(mut waiters) = permission_waiters().lock() {
        waiters.insert(
            permission_id.clone(),
            PendingPermission {
                sender: tx,
                payload: payload.clone(),
            },
        );
    }
    // 往手机端事件流里塞一条占位事件：正在挂起的 chat/poll 长轮询会立刻返回，
    // 同一份响应里的 permissions 就带着这条审批/提问，不用再等下一轮轮询周期。
    let active_run = warm
        .state
        .lock()
        .ok()
        .and_then(|state| state.active.as_ref().map(|turn| turn.run_id.clone()));
    if let Some(run_id) = active_run {
        if let Some(buffer) = remote_buffers().lock().unwrap().get_mut(&run_id) {
            buffer.push(SessionChatEvent {
                run_id: run_id.clone(),
                kind: "permission".into(),
                text: permission_id.clone(),
                session_id: session_id.clone(),
                cost_usd: 0.0,
                input_tokens: 0,
                output_tokens: 0,
            });
        }
        notify_chat_waiters();
    }
    if let Some(app) = warm.app.clone() {
        use tauri::Emitter;
        let _ = app.emit("chat-permission", payload);
    }
    let warm_clone = Arc::clone(warm);
    let pending_id = permission_id.clone();
    std::thread::spawn(move || {
        let picked = rx
            .recv_timeout(Duration::from_secs(PERMISSION_TIMEOUT_SECS))
            .ok()
            .flatten();
        if let Ok(mut waiters) = permission_waiters().lock() {
            waiters.remove(&pending_id);
        }
        let reply = respond(picked);
        let _ = warm_write(&warm_clone, &reply);
        if let Some(app) = warm_clone.app.clone() {
            use tauri::Emitter;
            let _ = app.emit(
                "chat-permission-done",
                serde_json::json!({ "permissionId": pending_id }),
            );
        }
    });
}

/// ACP 的 session/request_permission 审批。
fn ask_permission(
    warm: &Arc<WarmSession>,
    request_id: serde_json::Value,
    params: serde_json::Value,
    options: Vec<serde_json::Value>,
) {
    // 工具名与参数摘要：前端弹窗第一行要让人一眼看出「要跑什么」。
    let tool = params.get("toolCall").cloned().unwrap_or_else(|| params.clone());
    let title = tool
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            tool.get("rawInput")
                .and_then(|v| v.get("command"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| "工具调用".into());
    let kind = tool
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let detail = tool
        .get("rawInput")
        .map(|v| serde_json::to_string_pretty(v).unwrap_or_default())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_default()
        .chars()
        .take(1200)
        .collect::<String>();
    let choices: Vec<serde_json::Value> = options
        .iter()
        .filter_map(|option| {
            let option_id = option.get("optionId").and_then(|v| v.as_str())?;
            let kind = option.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let name = option
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(option_id);
            Some(serde_json::json!({
                "optionId": option_id,
                "kind": kind,
                "name": name,
            }))
        })
        .collect();
    register_permission(warm, title, kind, detail, choices, move |picked| {
        let outcome = match picked {
            Some(option_id) => serde_json::json!({"outcome": "selected", "optionId": option_id}),
            None => serde_json::json!({"outcome": "cancelled"}),
        };
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {"outcome": outcome},
        })
    });
}

/// Claude Code 的 AskUserQuestion：把问题与选项交给前端弹窗，回答写回 updatedInput.answers。
fn ask_claude_question(
    warm: &Arc<WarmSession>,
    request_id: String,
    request: &serde_json::Value,
    questions: &[serde_json::Value],
) {
    let normalized: Vec<serde_json::Value> = questions
        .iter()
        .map(|question| {
            let mut item = question.clone();
            let text = question
                .get("question")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(obj) = item.as_object_mut() {
                // Claude 的回答键就是问题原文，统一放进 id 供前端提交。
                obj.entry("id").or_insert(serde_json::Value::String(text));
            }
            item
        })
        .collect();
    let title = normalized
        .first()
        .and_then(|q| q.get("question"))
        .and_then(|v| v.as_str())
        .map(|text| format!("Claude 提问：{}", text.chars().take(60).collect::<String>()))
        .unwrap_or_else(|| "Claude 需要你的选择".into());
    let input_obj = request.get("input").cloned().filter(|v| v.is_object());
    register_permission_full(
        warm,
        title,
        "question".into(),
        String::new(),
        Vec::new(),
        Some(serde_json::Value::Array(normalized)),
        move |picked| {
            let parsed = picked
                .as_deref()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
            let answers_raw = parsed
                .as_ref()
                .and_then(|v| v.get("answers"))
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let response_text = parsed
                .as_ref()
                .and_then(|v| v.get("response"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if answers_raw.is_empty() && response_text.is_empty() {
                return serde_json::json!({
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": request_id,
                        "response": {
                            "behavior": "deny",
                            "message": "用户没有回答这些问题，请根据已有信息继续或换一种方式询问"
                        }
                    }
                });
            }
            let Some(input) = input_obj else {
                return serde_json::json!({
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": request_id,
                        "response": {
                            "behavior": "deny",
                            "message": "提问请求缺少原始问题列表"
                        }
                    }
                });
            };
            let mut map = input.as_object().cloned().unwrap_or_default();
            let mut answers = serde_json::Map::new();
            for (key, value) in answers_raw {
                let text = match value {
                    serde_json::Value::String(text) => text,
                    serde_json::Value::Array(items) => items
                        .iter()
                        .filter_map(|item| item.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                    other => other.to_string(),
                };
                if !text.trim().is_empty() {
                    answers.insert(key, serde_json::Value::String(text));
                }
            }
            map.insert("answers".into(), serde_json::Value::Object(answers));
            if !response_text.is_empty() {
                map.insert("response".into(), serde_json::Value::String(response_text));
            }
            serde_json::json!({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": request_id,
                    "response": {
                        "behavior": "allow",
                        "updatedInput": serde_json::Value::Object(map)
                    }
                }
            })
        },
    );
}

/// Claude Code 的 can_use_tool 审批：回复 control_response，允许时原样放行工具输入。
fn ask_claude_permission(warm: &Arc<WarmSession>, request_id: String, request: &serde_json::Value) {
    let tool_name = request
        .get("tool_name")
        .and_then(|v| v.as_str())
        .unwrap_or("工具");
    if let Some(questions) = request
        .pointer("/input/questions")
        .and_then(|v| v.as_array())
        .filter(|list| !list.is_empty())
    {
        ask_claude_question(warm, request_id, request, questions);
        return;
    }
    let display = request
        .get("display_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(tool_name);
    let title = format!("Claude 请求使用工具：{display}");
    let kind = match request.get("tool_use_id").and_then(|v| v.as_str()) {
        Some(id) if !id.trim().is_empty() => format!("{tool_name} · {id}"),
        _ => tool_name.to_string(),
    };
    let mut detail = String::new();
    if let Some(desc) = request
        .get("description")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        detail.push_str(desc);
        detail.push_str("\n\n");
    }
    if let Some(input) = request.get("input") {
        if let Ok(pretty) = serde_json::to_string_pretty(input) {
            detail.push_str(&pretty);
        }
    }
    let detail: String = detail.chars().take(1500).collect();
    let suggestions = request
        .get("permission_suggestions")
        .cloned()
        .filter(|v| v.as_array().map(|list| !list.is_empty()).unwrap_or(false));
    let mut choices = vec![serde_json::json!({
        "optionId": "allow", "kind": "allow_once", "name": "允许"
    })];
    if suggestions.is_some() {
        choices.push(serde_json::json!({
            "optionId": "allow_session", "kind": "allow_always", "name": "本会话内允许"
        }));
    }
    choices.push(serde_json::json!({
        "optionId": "deny", "kind": "reject_once", "name": "拒绝"
    }));
    let input_obj = request.get("input").cloned().filter(|v| v.is_object());
    register_permission(warm, title, kind, detail, choices, move |picked| {
        let response = match picked.as_deref() {
            Some("allow") | Some("allow_session") => {
                let mut map = serde_json::Map::new();
                map.insert("behavior".into(), serde_json::json!("allow"));
                if let Some(input) = input_obj {
                    map.insert("updatedInput".into(), input);
                }
                if picked.as_deref() == Some("allow_session") {
                    if let Some(list) = suggestions {
                        map.insert("updatedPermissions".into(), list);
                    }
                }
                serde_json::Value::Object(map)
            }
            Some("deny") => serde_json::json!({
                "behavior": "deny",
                "message": "用户在 Log Trace 中拒绝了这次工具调用"
            }),
            _ => serde_json::json!({
                "behavior": "deny",
                "message": "用户在 3 分钟内没有处理审批，已自动拒绝这次工具调用"
            }),
        };
        serde_json::json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": response,
            }
        })
    });
}

fn codex_approval_choices(with_session: bool) -> Vec<serde_json::Value> {
    let mut choices = vec![serde_json::json!({
        "optionId": "accept", "kind": "allow_once", "name": "允许"
    })];
    if with_session {
        choices.push(serde_json::json!({
            "optionId": "accept_session", "kind": "allow_always", "name": "本会话内允许"
        }));
    }
    choices.push(serde_json::json!({
        "optionId": "decline", "kind": "reject_once", "name": "拒绝"
    }));
    choices
}

fn codex_detail(parts: &[(&str, &str)], raw: Option<&serde_json::Value>) -> String {
    let mut out = String::new();
    for (label, value) in parts {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        out.push_str(label);
        out.push_str(trimmed);
        out.push('\n');
    }
    if let Some(value) = raw {
        if let Ok(pretty) = serde_json::to_string_pretty(value) {
            out.push_str(&pretty);
        }
    }
    out.chars().take(1500).collect()
}

/// Codex app-server 的审批请求：命令、文件修改、额外权限。
fn handle_codex_approval_request(
    warm: &Arc<WarmSession>,
    id: serde_json::Value,
    method: &str,
    params: serde_json::Value,
) -> bool {
    match method {
        "item/commandExecution/requestApproval" => {
            let command = params
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let cwd = params.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let reason = params.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let detail = codex_detail(
                &[
                    ("原因：", reason),
                    ("命令：", &command),
                    ("目录：", cwd),
                ],
                None,
            );
            register_permission(
                warm,
                "Codex 请求执行命令".into(),
                "命令审批".into(),
                detail,
                codex_approval_choices(true),
                move |picked| {
                    let decision = match picked.as_deref() {
                        Some("accept") => "accept",
                        Some("accept_session") => "acceptForSession",
                        _ => "decline",
                    };
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {"decision": decision},
                    })
                },
            );
            true
        }
        "item/fileChange/requestApproval" => {
            let reason = params.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let grant = params.get("grantRoot").and_then(|v| v.as_str()).unwrap_or("");
            let detail = codex_detail(&[("原因：", reason), ("目录：", grant)], Some(&params));
            register_permission(
                warm,
                "Codex 请求修改文件".into(),
                "文件修改审批".into(),
                detail,
                codex_approval_choices(true),
                move |picked| {
                    let decision = match picked.as_deref() {
                        Some("accept") => "accept",
                        Some("accept_session") => "acceptForSession",
                        _ => "decline",
                    };
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {"decision": decision},
                    })
                },
            );
            true
        }
        "execCommandApproval" => {
            let command = match params.get("command") {
                Some(serde_json::Value::Array(list)) => list
                    .iter()
                    .filter_map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(" "),
                Some(serde_json::Value::String(text)) => text.clone(),
                _ => String::new(),
            };
            let cwd = params.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let reason = params.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let detail = codex_detail(
                &[
                    ("原因：", reason),
                    ("命令：", &command),
                    ("目录：", cwd),
                ],
                None,
            );
            register_permission(
                warm,
                "Codex 请求执行命令".into(),
                "命令审批".into(),
                detail,
                codex_approval_choices(true),
                move |picked| {
                    let result = match picked.as_deref() {
                        Some("accept") => serde_json::json!({"decision": "approved"}),
                        Some("accept_session") => {
                            serde_json::json!({"decision": "approved_for_session"})
                        }
                        _ => serde_json::json!({
                            "decision": {"denied": {"rejection": "用户在 Log Trace 中拒绝了这次操作"}}
                        }),
                    };
                    serde_json::json!({"jsonrpc": "2.0", "id": id, "result": result})
                },
            );
            true
        }
        "applyPatchApproval" => {
            let files = params
                .get("fileChanges")
                .and_then(|v| v.as_object())
                .map(|map| map.keys().cloned().collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            let reason = params.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let detail = codex_detail(&[("原因：", reason), ("文件：", &files)], None);
            register_permission(
                warm,
                "Codex 请求修改文件".into(),
                "文件修改审批".into(),
                detail,
                codex_approval_choices(true),
                move |picked| {
                    let result = match picked.as_deref() {
                        Some("accept") => serde_json::json!({"decision": "approved"}),
                        Some("accept_session") => {
                            serde_json::json!({"decision": "approved_for_session"})
                        }
                        _ => serde_json::json!({
                            "decision": {"denied": {"rejection": "用户在 Log Trace 中拒绝了这次修改"}}
                        }),
                    };
                    serde_json::json!({"jsonrpc": "2.0", "id": id, "result": result})
                },
            );
            true
        }
        "item/permissions/requestApproval" => {
            let reason = params.get("reason").and_then(|v| v.as_str()).unwrap_or("");
            let cwd = params.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            let permissions = params.get("permissions").cloned().unwrap_or_else(|| serde_json::json!({}));
            let detail = codex_detail(
                &[("原因：", reason), ("目录：", cwd)],
                Some(&permissions),
            );
            let grant = permissions;
            register_permission(
                warm,
                "Codex 请求额外权限".into(),
                "权限审批".into(),
                detail,
                codex_approval_choices(false),
                move |picked| {
                    let allowed = matches!(picked.as_deref(), Some("accept"));
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "permissions": if allowed { grant } else { serde_json::json!({}) },
                            "scope": "turn",
                        },
                    })
                },
            );
            true
        }
        "item/tool/requestUserInput" => {
            let raw_questions = params
                .get("questions")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            if raw_questions.is_empty() {
                let _ = warm_write(
                    warm,
                    &serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "answers": {} },
                    }),
                );
                return true;
            }
            let normalized: Vec<serde_json::Value> = raw_questions
                .iter()
                .enumerate()
                .map(|(index, q)| {
                    let question = q.get("question").and_then(|v| v.as_str()).unwrap_or("");
                    let header = q.get("header").and_then(|v| v.as_str()).unwrap_or("");
                    let question_id = q
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("q{index}"));
                    serde_json::json!({
                        "id": question_id,
                        "question": question,
                        "header": header,
                        "multiSelect": q.get("multiSelect").and_then(|v| v.as_bool()).unwrap_or(false),
                        "options": q.get("options").cloned().unwrap_or_else(|| serde_json::json!([])),
                    })
                })
                .collect();
            let title = normalized
                .first()
                .and_then(|q| q.get("question"))
                .and_then(|v| v.as_str())
                .map(|text| format!("Codex 提问：{}", text.chars().take(60).collect::<String>()))
                .unwrap_or_else(|| "Codex 需要你的选择".into());
            register_permission_full(
                warm,
                title,
                "question".into(),
                String::new(),
                Vec::new(),
                Some(serde_json::Value::Array(normalized)),
                move |picked| {
                    let parsed = picked
                        .as_deref()
                        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
                    let answers_raw = parsed
                        .as_ref()
                        .and_then(|v| v.get("answers"))
                        .and_then(|v| v.as_object())
                        .cloned()
                        .unwrap_or_default();
                    let mut answers = serde_json::Map::new();
                    for (key, value) in answers_raw {
                        let list: Vec<serde_json::Value> = match value {
                            serde_json::Value::String(text) => text
                                .split('\n')
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(|s| serde_json::Value::String(s.to_string()))
                                .collect(),
                            serde_json::Value::Array(items) => items
                                .into_iter()
                                .filter_map(|item| match item {
                                    serde_json::Value::String(s) if !s.trim().is_empty() => {
                                        Some(serde_json::Value::String(s))
                                    }
                                    _ => None,
                                })
                                .collect(),
                            _ => Vec::new(),
                        };
                        if !list.is_empty() {
                            answers.insert(key, serde_json::json!({ "answers": list }));
                        }
                    }
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "answers": answers },
                    })
                },
            );
            true
        }
        _ => false,
    }
}

fn warm_handle(warm: &Arc<WarmSession>, value: serde_json::Value) {    let method = value
        .get("method")
        .and_then(|m| m.as_str())
        .unwrap_or("")
        .to_string();
    let value_type = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    // Claude Code 的 control_response：交给等待 set_model 等控制请求的调用方。
    if value_type == "control_response" {
        if let Some(request_id) = value.pointer("/response/request_id").and_then(|v| v.as_str()) {
            if let Some(tx) = warm
                .control_waiters
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(request_id)
            {
                let _ = tx.send(value);
                return;
            }
        }
    }
    // Claude Code 的 control_request：工具审批（can_use_tool）等 host 回调。
    if value_type == "control_request" {
        if warm.agent_id == "claude-code" {
            let request_id = value
                .get("request_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let request = value.get("request").cloned().unwrap_or_default();
            let subtype = request.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
            if subtype == "can_use_tool" && !request_id.is_empty() {
                ask_claude_permission(warm, request_id, &request);
            } else if !request_id.is_empty() {
                // 其它 host 回调（例如特定 UI 对话框）当前不支持，明确回错误避免 CLI 干等。
                let _ = warm_write(
                    warm,
                    &serde_json::json!({
                        "type": "control_response",
                        "response": {
                            "subtype": "error",
                            "request_id": request_id,
                            "error": format!("Log Trace 暂不支持处理 {subtype} 请求"),
                        }
                    }),
                );
            }
        }
        return;
    }
    if !method.is_empty() {
        let params = value.get("params").cloned().unwrap_or_default();
        if is_acp_agent(&warm.agent_id) {
            // ACP：agent → client 的请求（工具审批等）。只读模式直接拒绝；
            // 可改文件时把审批交给前端弹窗，用户在界面里点「允许 / 拒绝」。
            if let Some(id) = value.get("id").cloned() {
                if method == "session/request_permission" {
                    let options = params
                        .get("options")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    if warm.read_only {
                        let pick = options.iter().find_map(|option| {
                            let kind = option.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                            if kind.starts_with("reject") {
                                option.get("optionId").and_then(|v| v.as_str())
                            } else {
                                None
                            }
                        });
                        let outcome = match pick {
                            Some(option_id) => {
                                serde_json::json!({"outcome": "selected", "optionId": option_id})
                            }
                            None => serde_json::json!({"outcome": "cancelled"}),
                        };
                        let reply = serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {"outcome": outcome},
                        });
                        let _ = warm_write(warm, &reply);
                        return;
                    }
                    ask_permission(warm, id, params, options);
                    return;
                }
                let reply = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {"code": -32601, "message": "method not found"},
                });
                let _ = warm_write(warm, &reply);
                return;
            }
            if method == "session/update" {
                handle_acp_update(warm, &params);
            }
            return;
        }
        // 服务端主动请求：Codex 的命令/改文件/权限审批走对话内弹窗；其余统一拒绝避免回合卡死。
        if let Some(id) = value.get("id").cloned() {
            if warm.agent_id == "codex"
                && handle_codex_approval_request(warm, id.clone(), &method, params.clone())
            {
                return;
            }
            let reply = serde_json::json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {"decision": "decline"},
            });
            let _ = warm_write(warm, &reply);
            return;
        }
        match method.as_str() {
            "item/agentMessage/delta" => {
                if let Some(delta) = params.get("delta").and_then(|d| d.as_str()) {
                    warm_delta(warm, delta);
                }
            }
            "item/started" => {
                if let Some(item) = params.get("item") {
                    if item.get("type").and_then(|t| t.as_str()) == Some("agentMessage") {
                        // 新的 agentMessage 条目：同一轮里的下一段正文，补空行。
                        warm_mark_break(warm);
                    } else {
                        let label = codex_item_label(item);
                        if !label.is_empty() {
                            warm_tool(warm, &label);
                        }
                    }
                }
            }
            "turn/completed" => {
                let turn = params.get("turn").cloned().unwrap_or_default();
                // 结束时把 turn 里的最终文本补进 collected，避免增量丢字。
                if let Ok(mut state) = warm.state.lock() {
                    if let Some(active) = state.active.as_mut() {
                        if let Some(items) = turn.get("items").and_then(|i| i.as_array()) {
                            let mut texts: Vec<&str> = Vec::new();
                            for item in items {
                                if item.get("type").and_then(|t| t.as_str())
                                    == Some("agentMessage")
                                {
                                    if let Some(text) = item.get("text").and_then(|t| t.as_str()) {
                                        if !text.trim().is_empty() {
                                            texts.push(text.trim());
                                        }
                                    }
                                }
                            }
                            if !texts.is_empty() {
                                active.collected = texts.join("\n\n");
                            }
                        }
                        if let Some(id) = turn.get("id").and_then(|i| i.as_str()) {
                            let _ = id;
                        }
                    }
                }
                let error = turn
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|m| m.as_str())
                    .map(|m| m.to_string());
                warm_finish(warm, error);
            }
            "error" => {
                // Codex 的错误通知是 `{ error: { message }, willRetry }`；
                // 还会自动重试的中间错误不结束本轮，等最终结果或重试耗尽再说。
                if params.get("willRetry").and_then(|v| v.as_bool()) == Some(true) {
                    return;
                }
                let message = params
                    .get("message")
                    .and_then(|m| m.as_str())
                    .or_else(|| params.pointer("/error/message").and_then(|m| m.as_str()))
                    .unwrap_or("Agent 返回了错误");
                warm_finish(warm, Some(message.to_string()));
            }
            _ => {}
        }
        return;
    }

    // JSON-RPC 响应：交给等待中的请求。
    if let Some(id) = value.get("id").and_then(|v| v.as_u64()) {
        if let Some(tx) = warm.responses.lock().unwrap().remove(&id) {
            let _ = tx.send(value);
            return;
        }
        // ACP 的 session/prompt 响应不在等待表里：它回来就代表这一轮结束。
        if is_acp_agent(&warm.agent_id) {
            finish_acp_prompt(warm, &value);
        }
        return;
    }

    // Claude Code 的事件流与一次性进程完全一致，直接复用同一个解析器。
    if warm.agent_id != "claude-code" {
        return;
    }
    // init / assistant 事件里带着实际模型名，记录下来供模型选择器展示。
    if let Some(model) = claude_event_model(&value) {
        if let Ok(mut state) = warm.state.lock() {
            state.current_model = model;
        }
    }
    let typ = value
        .get("type")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();
    let finished = typ == "result";
    let mut learned: Option<String> = None;
    let mut next_thread: Option<String> = None;
    {
        let Ok(mut state) = warm.state.lock() else {
            return;
        };
        let Some(active) = state.active.as_mut() else {
            // 会话空闲时的事件（例如 init）只更新会话 id。
            if let Some(id) = value.get("session_id").and_then(|i| i.as_str()) {
                if !id.is_empty() {
                    state.thread_id = id.to_string();
                }
            }
            return;
        };
        let run_id = active.run_id.clone();
        handle_claude(
            warm.app.as_ref(),
            &run_id,
            &value,
            &mut active.collected,
            &mut active.saw_delta,
            &mut active.session_out,
            &mut active.usage,
        );
        active.last_activity = now_millis();
        if finished && !active.session_out.trim().is_empty() {
            next_thread = Some(active.session_out.clone());
            // CLI 返回的 session id 与发起时指定的不同时，把新 id 也登记到
            // 同一常驻进程，避免下一条消息误开新进程（白等启动 + 多占内存）。
            if active.session_out != active.lock_session {
                learned = Some(active.session_out.clone());
            }
        }
    }
    if let Some(id) = next_thread {
        if let Ok(mut state) = warm.state.lock() {
            state.thread_id = id;
        }
    }
    if let Some(id) = learned {
        warms()
            .lock()
            .unwrap()
            .entry(warm_key(&warm.agent_id, &id))
            .or_insert_with(|| Arc::clone(warm));
    }
    if finished {
        warm_finish(warm, None);
    }
}

/// 把一条消息送进常驻进程。返回 false 表示常驻不可用，调用方应回退一次性进程。
fn run_chat_warm(
    app: Option<tauri::AppHandle>,
    run_id: &str,
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
    fresh: bool,
    remote: bool,
) -> Result<(), String> {
    let warm = match warm_get_or_spawn(app.clone(), agent_id, session_id, cwd, read_only, fresh) {
        Ok(warm) => warm,
        Err(error) => return Err(error),
    };
    let (tx, rx) = std::sync::mpsc::channel();
    {
        let Ok(mut state) = warm.state.lock() else {
            return Err("常驻会话状态损坏，请重新打开这个会话".into());
        };
        if state.active.is_some() {
            return Err("这个会话正在回复中，请稍候再试".into());
        }
        state.active = Some(WarmTurn {
            run_id: run_id.to_string(),
            lock_session: session_id.to_string(),
            session_out: if session_id.trim().is_empty()
                || (is_acp_agent(agent_id) && fresh)
            {
                state.thread_id.clone()
            } else {
                session_id.to_string()
            },
            collected: String::new(),
            saw_delta: false,
            needs_break: false,
            last_update_message: String::new(),
            usage: Usage::default(),
            last_activity: now_millis(),
            done: tx,
            fresh_draft: fresh || session_id.trim().is_empty(),
        });
    }
    runs().lock().unwrap().insert(
        run_id.to_string(),
        Running {
            child: Arc::clone(&warm.child),
            agent_id: agent_id.to_string(),
            session_id: session_id.to_string(),
            prompt: text.chars().take(4000).collect(),
            remote,
            warm: Some(warm_key(agent_id, session_id)),
        },
    );
    crate::companion::notify_change();
    ping_desktop(app.as_ref(), run_id, true);

    // OpenCode 的 ACP 在模型调用失败时不会返回错误，只写进它自己的日志；
    // 记录本轮开始前的日志位置，回合中只看新增部分。
    let opencode_mark = if agent_id == "opencode" {
        opencode_log_len()
    } else {
        0
    };
    let send = if agent_id == "claude-code" {
        warm_write(
            &warm,
            &serde_json::json!({
                "type": "user",
                "message": {"role": "user", "content": [{"type": "text", "text": text}]},
            }),
        )
    } else if is_acp_agent(agent_id) {
        // ACP（OpenCode / Copilot）：会话握手时已恢复或新建好，这里只发本轮消息。
        // session/prompt 的响应在本轮结束时才回来，由 warm_handle 收尾。
        (|| -> Result<(), String> {
            let (session_cur, id) = {
                let mut state = warm.state.lock().map_err(|_| "常驻状态损坏")?;
                if state.thread_id.trim().is_empty() {
                    return Err("常驻会话还没有准备好".into());
                }
                state.next_id += 1;
                (state.thread_id.clone(), state.next_id)
            };
            if let Ok(mut state) = warm.state.lock() {
                if let Some(active) = state.active.as_mut() {
                    active.session_out = session_cur.clone();
                }
            }
            warm_write(
                &warm,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": "session/prompt",
                    "params": {
                        "sessionId": session_cur,
                        "prompt": [{"type": "text", "text": text}],
                    },
                }),
            )
        })()
    } else {
        (|| -> Result<(), String> {
            // 第一次用某个会话时先建/恢复 thread，再发这一轮。
            let approval_policy = codex_effective_approval_policy(session_id, fresh);
            let permission_mode =
                codex_effective_permission_mode(session_id, fresh, read_only);
            let mut thread_id = {
                let state = warm.state.lock().map_err(|_| "常驻状态损坏")?;
                state.thread_id.clone()
            };
            // 已有会话先尝试恢复；app-server 的 thread id 与 CLI 会话 id
            // 不是同一种东西时恢复会失败，这时退回新建，至少能继续对话。
            if !thread_id.trim().is_empty() && !session_id.trim().is_empty() {
                match warm_request(
                    &warm,
                    "thread/resume",
                    serde_json::json!({
                        "threadId": thread_id,
                        "approvalPolicy": approval_policy,
                        "sandbox": permission_mode,
                    }),
                    60_000,
                ) {
                    Ok(value) => {
                        if let Some(model) = value
                            .get("model")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                        {
                            if let Ok(mut state) = warm.state.lock() {
                                state.current_model = model.to_string();
                            }
                        }
                    }
                    Err(_) => thread_id.clear(),
                }
            }
            if thread_id.trim().is_empty() {
                let started = warm_request(
                    &warm,
                    "thread/start",
                    serde_json::json!({
                        "cwd": cwd,
                        "approvalPolicy": approval_policy,
                        "sandbox": permission_mode,
                    }),
                    60_000,
                )?;
                if let Some(model) = started
                    .get("model")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    if let Ok(mut state) = warm.state.lock() {
                        state.current_model = model.to_string();
                    }
                }
                thread_id = started
                    .get("thread")
                    .and_then(|t| t.get("id"))
                    .and_then(|i| i.as_str())
                    .unwrap_or("")
                    .to_string();
                if thread_id.is_empty() {
                    return Err("Codex 没有返回 thread id".into());
                }
            }
            {
                let mut state = warm.state.lock().map_err(|_| "常驻状态损坏")?;
                state.thread_id = thread_id.clone();
                if let Some(active) = state.active.as_mut() {
                    active.session_out = thread_id.clone();
                }
            }
            // 新建会话时 warm 是按空 id 注册的；学到真实 thread id 后加个别名，
            // 下一条消息（前端已经拿到新 id）仍能命中同一个常驻进程。
            warms()
                .lock()
                .unwrap()
                .entry(warm_key("codex", &thread_id))
                .or_insert_with(|| Arc::clone(&warm));
            if !session_id.trim().is_empty() {
                // 恢复已有会话：失败就按新会话处理，不让用户卡住。
                if let Ok(value) = warm_request(
                    &warm,
                    "thread/resume",
                    serde_json::json!({
                        "threadId": thread_id,
                        "approvalPolicy": approval_policy,
                        "sandbox": permission_mode,
                    }),
                    30_000,
                ) {
                    if let Some(model) = value
                        .get("model")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                    {
                        if let Ok(mut state) = warm.state.lock() {
                            if model_pref_for_spawn("codex", session_id, fresh).is_none() {
                                state.current_model = model.to_string();
                            }
                        }
                    }
                }
            }
            let mut turn = serde_json::json!({
                "threadId": thread_id,
                "input": [{"type": "text", "text": text}],
                "approvalPolicy": approval_policy,
                "sandboxPolicy": codex_sandbox_policy(&permission_mode),
            });
            // 选过模型时在 turn/start 里带上：Codex 会用它跑本轮及后续轮次。
            if let Some(model) = model_pref_for_spawn("codex", session_id, fresh) {
                turn["model"] = serde_json::json!(&model);
                if let Ok(mut state) = warm.state.lock() {
                    state.current_model = model;
                }
            }
            // 思考强度同样按会话偏好逐轮下发，改完下一轮立即生效。
            if let Some(effort) = option_pref_for_spawn("codex", session_id, fresh, "effort") {
                turn["effort"] = serde_json::json!(effort);
            }
            warm_request(&warm, "turn/start", turn, 60_000)?;
            Ok(())
        })()
    };

    if let Err(error) = send {
        warm.state.lock().unwrap().active = None;
        runs().lock().unwrap().remove(run_id);
        end_run(agent_id, session_id);
        warm_finish_err(&warm, run_id, &error);
        return Ok(());
    }

    // 等这一轮结束：顺便做静默看门狗，避免模型无响应时永远挂起。
    loop {
        match rx.recv_timeout(std::time::Duration::from_millis(1000)) {
            Ok(Ok(())) => break,
            Ok(Err(error)) => {
                let _ = error;
                break;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if agent_id == "opencode" {
                    let sid_now = warm
                        .state
                        .lock()
                        .map(|state| state.thread_id.clone())
                        .unwrap_or_default();
                    if let Some(detail) = opencode_new_stream_error(opencode_mark, &sid_now) {
                        // 模型直接报错：不干等 5 分钟超时，立刻把原因告诉用户；
                        // 若是选中的是额度受限的 opencode 免费模型，顺手清掉该偏好，
                        // 下次发送会自动选回可用模型。
                        let mut cleared_free_model = false;
                        if detail.contains("Free usage limit reached") {
                            let pref = model_pref(agent_id, session_id)
                                .or_else(|| model_pref(agent_id, &sid_now));
                            if pref.as_deref().is_some_and(|value| value.starts_with("opencode/")) {
                                save_model_pref(agent_id, session_id, None);
                                if sid_now != session_id {
                                    save_model_pref(agent_id, &sid_now, None);
                                }
                                cleared_free_model = true;
                                if let Ok(mut state) = warm.state.lock() {
                                    if let Some(active) = state.active.as_ref() {
                                        if active.fresh_draft {
                                            save_model_pref(agent_id, "", None);
                                        }
                                    }
                                }
                            }
                        }
                        let message = if cleared_free_model {
                            "所选 OpenCode 免费模型额度已用完（Free usage limit reached），已自动切回可用模型，请重新发送这条消息。".to_string()
                        } else {
                            format!("Agent 调用模型失败：{detail}")
                        };
                        warm_finish(&warm, Some(message));
                        kill_warm_process(&warm);
                        break;
                    }
                }
                let idle = {
                    let state = warm.state.lock().unwrap();
                    state
                        .active
                        .as_ref()
                        .map(|active| now_millis().saturating_sub(active.last_activity))
                        .unwrap_or(0)
                };
                if idle > SILENT_TIMEOUT_SECS * 1000 {
                    kill_warm_process(&warm);
                    warm_finish(
                        &warm,
                        Some(format!(
                            "Agent 连续 {} 分钟没有任何输出，已自动终止。",
                            SILENT_TIMEOUT_SECS / 60
                        )),
                    );
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(())
}

/// 消息没有送进常驻进程时，按一次性进程的失败格式收尾。
fn warm_finish_err(warm: &WarmSession, run_id: &str, error: &str) {
    let session_out = warm
        .state
        .lock()
        .ok()
        .map(|state| state.thread_id.clone())
        .unwrap_or_default();
    emit(
        warm.app.as_ref(),
        run_id,
        "error",
        error,
        &session_out,
        Usage::default(),
    );
    emit(
        warm.app.as_ref(),
        run_id,
        "done",
        "",
        &session_out,
        Usage::default(),
    );
    cancelled_runs().lock().unwrap().remove(run_id);
    crate::companion::notify_change();
}

/// 中断一段正在流式输出的对话。
#[tauri::command]
pub fn stop_session_chat(run_id: String) -> Result<(), String> {
    cancelled_runs().lock().unwrap().insert(run_id.clone());
    let running = runs().lock().unwrap().remove(&run_id);
    latest_text().lock().unwrap().remove(&run_id);
    if let Some(running) = running {
        // 常驻进程没有独立的中断协议（Claude 只能杀进程；下次发消息会按
        // 会话 id 重新拉起并恢复上下文），所以这里统一回收进程。
        if let Some(key) = running.warm.clone() {
            if let Some(warm) = warms().lock().unwrap().remove(&key) {
                kill_warm_process(&warm);
            }
        }
        let _ = running.child.lock().unwrap().kill();
    }
    crate::companion::notify_change();
    Ok(())
}

fn handle_claude(
    app: Option<&tauri::AppHandle>,
    run_id: &str,
    value: &serde_json::Value,
    collected: &mut String,
    saw_delta: &mut bool,
    session_id: &mut String,
    usage: &mut Usage,
) {
    let typ = value.get("type").and_then(|x| x.as_str()).unwrap_or("");
    match typ {
        "system" => {
            if let Some(id) = value.get("session_id").and_then(|x| x.as_str()) {
                if !id.is_empty() {
                    *session_id = id.to_string();
                }
            }
        }
        "stream_event" => {
            let event = value.get("event").unwrap_or(&serde_json::Value::Null);
            let event_type = event.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if event_type == "message_start" {
                // 同一轮里每调用一次工具，Claude 会开一条新的 assistant 消息；
                // 在这之间补空行，界面里才不会把多段回复粘成一句。
                *saw_delta = false;
                if !collected.trim().is_empty() && !collected.ends_with("\n\n") {
                    collected.push_str("\n\n");
                    emit(app, run_id, "delta", "\n\n", session_id, Usage::default());
                }
                return;
            }
            if event_type != "content_block_delta" {
                return;
            }
            let delta = event.get("delta").unwrap_or(&serde_json::Value::Null);
            if delta.get("type").and_then(|x| x.as_str()) != Some("text_delta") {
                return;
            }
            if let Some(text) = delta.get("text").and_then(|x| x.as_str()) {
                if !text.is_empty() {
                    *saw_delta = true;
                    collected.push_str(text);
                    emit(app, run_id, "delta", text, session_id, Usage::default());
                }
            }
        }
        "assistant" => {
            let Some(blocks) = value
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            else {
                return;
            };
            for block in blocks {
                match block.get("type").and_then(|x| x.as_str()) {
                    Some("text") => {
                        let Some(text) = block.get("text").and_then(|x| x.as_str()) else {
                            continue;
                        };
                        if text.is_empty() {
                            continue;
                        }
                        if *saw_delta {
                            // 已经按增量推送过，这里只补全最终文本。
                            continue;
                        }
                        if !collected.trim().is_empty() && !collected.ends_with("\n\n") {
                            collected.push_str("\n\n");
                            emit(app, run_id, "delta", "\n\n", session_id, Usage::default());
                        }
                        collected.push_str(text);
                        emit(app, run_id, "delta", text, session_id, Usage::default());
                    }
                    Some("tool_use") => {
                        let label = tool_label(block);
                        emit(app, run_id, "tool", &label, session_id, Usage::default());
                    }
                    _ => {}
                }
            }
        }
        "user" => {
            // 工具执行结果会和用户消息混在同一种事件里，只取 tool_result。
            let Some(blocks) = value
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            else {
                return;
            };
            for block in blocks {
                if block.get("type").and_then(|x| x.as_str()) != Some("tool_result") {
                    continue;
                }
                let Some(text) = tool_result_text(block) else { continue };
                if text.trim().is_empty() {
                    continue;
                }
                emit(app, run_id, "tool-result", &text, session_id, Usage::default());
            }
        }
        "result" => {
            if let Some(id) = value.get("session_id").and_then(|x| x.as_str()) {
                if !id.is_empty() {
                    *session_id = id.to_string();
                }
            }
            if let Some(value_cost) = value.get("total_cost_usd").and_then(|x| x.as_f64()) {
                usage.cost = value_cost;
            }
            // Claude Code 在 result 里给出本轮真实用量。
            if let Some(total) = value.get("usage") {
                usage.input = total
                    .get("input_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0)
                    + total
                        .get("cache_creation_input_tokens")
                        .and_then(|x| x.as_i64())
                        .unwrap_or(0)
                    + total
                        .get("cache_read_input_tokens")
                        .and_then(|x| x.as_i64())
                        .unwrap_or(0);
                usage.output = total
                    .get("output_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
            }
            if value.get("is_error").and_then(|x| x.as_bool()) == Some(true) {
                let message = value
                    .get("result")
                    .and_then(|x| x.as_str())
                    .unwrap_or("Agent 返回了错误");
                emit(app, run_id, "error", message, session_id, *usage);
                return;
            }
            // result 只是最后一条 assistant 消息；前面步骤的正文已经在 collected
            // 里，不能被它覆盖。只有完全没有增量时（例如没开 partial messages）才拿它兜底。
            if let Some(text) = value.get("result").and_then(|x| x.as_str()) {
                if !text.trim().is_empty() && collected.trim().is_empty() {
                    *collected = text.to_string();
                }
            }
        }
        _ => {}
    }
}

/// 工具结果只保留开头一小段，避免整个 diff 或日志灌进抽屉。
fn tool_result_text(block: &serde_json::Value) -> Option<String> {
    let content = block.get("content")?;
    let raw = if let Some(text) = content.as_str() {
        text.to_string()
    } else if let Some(items) = content.as_array() {
        items
            .iter()
            .filter_map(|item| item.get("text").and_then(|x| x.as_str()))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        return None;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut short: String = trimmed.chars().take(700).collect();
    if trimmed.chars().count() > 700 {
        short.push_str("\n…（已截断）");
    }
    Some(short)
}

/// 工具调用只展示“名字 + 关键参数”，例如 `Bash · git status`。
fn tool_label(block: &serde_json::Value) -> String {
    let name = block.get("name").and_then(|x| x.as_str()).unwrap_or("工具");
    let input = block.get("input").unwrap_or(&serde_json::Value::Null);
    let detail = match name {
        "Bash" | "PowerShell" => input.get("command").and_then(|x| x.as_str()),
        "Read" | "Write" | "Edit" | "NotebookEdit" => {
            input.get("file_path").and_then(|x| x.as_str())
        }
        "Grep" | "Glob" => input.get("pattern").and_then(|x| x.as_str()),
        "WebFetch" | "WebSearch" => input
            .get("url")
            .or_else(|| input.get("query"))
            .and_then(|x| x.as_str()),
        _ => None,
    };
    match detail {
        Some(text) if !text.trim().is_empty() => {
            let line = text.lines().next().unwrap_or("").trim();
            let short: String = line.chars().take(48).collect();
            format!("{name} · {short}")
        }
        _ => name.to_string(),
    }
}

fn handle_codex(
    app: Option<&tauri::AppHandle>,
    run_id: &str,
    value: &serde_json::Value,
    collected: &mut String,
    saw_delta: &mut bool,
    session_id: &mut String,
    usage: &mut Usage,
) {
    let typ = value.get("type").and_then(|x| x.as_str()).unwrap_or("");
    let payload = value.get("payload").unwrap_or(&serde_json::Value::Null);
    match typ {
        "thread.started" | "session_meta" => {
            for source in [value, payload] {
                for key in ["thread_id", "session_id", "id"] {
                    if let Some(id) = source.get(key).and_then(|x| x.as_str()) {
                        if !id.is_empty() {
                            *session_id = id.to_string();
                        }
                    }
                }
            }
        }
        "item.completed" | "item.started" => {
            let item = value.get("item").unwrap_or(payload);
            let kind = item.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if kind == "agent_message" {
                let text = ["text", "message"]
                    .iter()
                    .find_map(|key| item.get(*key).and_then(|x| x.as_str()))
                    .unwrap_or("");
                if !text.is_empty() && typ == "item.completed" {
                    collected.push_str(text);
                    emit(app, run_id, "delta", text, session_id, Usage::default());
                }
            } else if kind == "command_execution" {
                let command = item
                    .get("command")
                    .and_then(|x| x.as_str())
                    .map(|text| text.lines().next().unwrap_or("").trim().to_string())
                    .filter(|text| !text.is_empty())
                    .map(|text| {
                        let short: String = text.chars().take(48).collect();
                        format!("运行命令 · {short}")
                    })
                    .unwrap_or_else(|| "运行命令".to_string());
                emit(app, run_id, "tool", &command, session_id, Usage::default());
                if typ == "item.completed" {
                    for key in ["aggregated_output", "formatted_output", "output"] {
                        if let Some(text) = item.get(key).and_then(|x| x.as_str()) {
                            let trimmed = text.trim();
                            if !trimmed.is_empty() {
                                let mut short: String = trimmed.chars().take(700).collect();
                                if trimmed.chars().count() > 700 {
                                    short.push_str("\n…（已截断）");
                                }
                                emit(app, run_id, "tool-result", &short, session_id, Usage::default());
                            }
                            break;
                        }
                    }
                }
            }
        }
        "turn.completed" => {
            if let Some(total) = value.get("usage") {
                usage.input = total
                    .get("input_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
                usage.output = total
                    .get("output_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
            }
        }
        "event_msg" => {
            if payload.get("type").and_then(|x| x.as_str()) == Some("agent_message") {
                if let Some(text) = payload.get("message").and_then(|x| x.as_str()) {
                    if !text.is_empty() {
                        *saw_delta = true;
                        collected.push_str(text);
                        emit(app, run_id, "delta", text, session_id, Usage::default());
                    }
                }
            }
        }
        "error" => {
            let message = payload
                .get("message")
                .or_else(|| value.get("message"))
                .and_then(|x| x.as_str())
                .unwrap_or("Codex 返回了错误");
            emit(app, run_id, "error", message, session_id, Usage::default());
        }
        _ => {}
    }
}

/// opencode run --format json 的逐行事件：text 给正文，step_finish 给 token。
/// 去掉 CLI 输出里的终端颜色码：`\x1b[93m`，以及 ESC 被吞掉后残留的 `[93m`。
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest.find('\u{1b}') {
        out.push_str(&rest[..pos]);
        rest = &rest[pos + 1..];
        if rest.starts_with('[') {
            if let Some(end) = rest.find(|c: char| c.is_ascii_alphabetic()) {
                rest = &rest[end + 1..];
                continue;
            }
        }
    }
    out.push_str(rest);
    let mut cleaned = String::with_capacity(out.len());
    let mut rest = out.as_str();
    while let Some(pos) = rest.find('[') {
        cleaned.push_str(&rest[..pos]);
        let tail = &rest[pos + 1..];
        let digits_end = tail
            .find(|c: char| !(c.is_ascii_digit() || c == ';'))
            .unwrap_or(tail.len());
        if digits_end > 0 && tail[digits_end..].starts_with('m') {
            rest = &tail[digits_end + 1..];
            continue;
        }
        cleaned.push('[');
        rest = tail;
    }
    cleaned.push_str(rest);
    cleaned
}

fn handle_opencode(
    app: Option<&tauri::AppHandle>,
    run_id: &str,
    value: &serde_json::Value,
    collected: &mut String,
    saw_delta: &mut bool,
    session_id: &mut String,
    usage: &mut Usage,
) {
    if let Some(id) = value.get("sessionID").and_then(|x| x.as_str()) {
        if !id.is_empty() {
            *session_id = id.to_string();
        }
    }
    match value.get("type").and_then(|x| x.as_str()) {
        Some("text") => {
            let Some(text) = value.pointer("/part/text").and_then(|x| x.as_str()) else {
                return;
            };
            if text.is_empty() {
                return;
            }
            *saw_delta = true;
            collected.push_str(text);
            emit(app, run_id, "delta", text, session_id, *usage);
        }
        Some("step_finish") => {
            if let Some(tokens) = value.pointer("/part/tokens") {
                usage.input += tokens.get("input").and_then(|x| x.as_i64()).unwrap_or(0);
                usage.output += tokens.get("output").and_then(|x| x.as_i64()).unwrap_or(0);
            }
            if let Some(cost) = value.pointer("/part/cost").and_then(|x| x.as_f64()) {
                usage.cost += cost;
            }
        }
        Some("error") => {
            let message = value
                .pointer("/error/data/message")
                .or_else(|| value.pointer("/error/message"))
                .and_then(|x| x.as_str())
                .unwrap_or("opencode 返回了错误");
            let message = strip_ansi(message);
            emit(app, run_id, "error", &message, session_id, *usage);
        }
        _ => {}
    }
}

/// Copilot -p 输出的尾段统计（`Changes / AI Credits / Tokens / Resume`），
/// 不属于回复正文，遇到后整段跳过。
fn copilot_summary_line(line: &str) -> bool {
    ["Changes", "AI Credits", "Tokens", "Resume", "Total"]
        .iter()
        .any(|head| line.starts_with(head))
}

/// Copilot 的 --usage-output-file 同时给出整段会话与本次调用的 token；
/// 这里取 lastCall*，才是这条消息真实的消耗。
fn apply_copilot_usage(path: &Path, usage: &mut Usage) {
    let Ok(text) = fs::read_to_string(path) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return;
    };
    if let Some(input) = value.get("lastCallInputTokens").and_then(|x| x.as_i64()) {
        usage.input = input;
    }
    if let Some(output) = value.get("lastCallOutputTokens").and_then(|x| x.as_i64()) {
        usage.output = output;
    }
}

/// CLI 的启动方式：直接可执行、npm 的 .js（用 node 跑）或 .cmd/.bat（用 cmd /C 跑）。
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum CliKind {
    Exe,
    Node,
    Shell,
}

/// 部分 CLI（例如 Trae CLI）安装在用户目录下但不会自动加入 PATH，
/// 这里补上常见的安装位置，避免「装了却检测不到 / 启动不了」。
fn extra_cli_dirs() -> Vec<PathBuf> {
    [
        "%LOCALAPPDATA%/TraeCLI/current",
        "%LOCALAPPDATA%/Programs/TraeCLI/bin",
        "~/.trae/cli/bin",
        "~/.local/bin",
        "%USERPROFILE%/.local/bin",
        "%LOCALAPPDATA%/Programs/QoderCLI",
        "%LOCALAPPDATA%/Programs/CodeBuddy Code",
    ]
    .iter()
    .map(|raw| paths::expand(raw))
    .filter(|dir| dir.is_dir())
    .collect()
}

fn find_in_dir(dir: &Path, name: &str) -> Option<(PathBuf, CliKind)> {
    let exe = dir.join(format!("{name}.exe"));
    if exe.is_file() {
        return Some((exe, CliKind::Exe));
    }
    let script = dir.join(format!("{name}.cmd"));
    if script.is_file() {
        return Some((script, CliKind::Shell));
    }
    None
}

/// 先找 npm 全局安装，再按 PATH 找 exe/cmd；Copilot 这类 winget 安装的
/// CLI 不在 npm 目录里，只有 PATH 能找到。
pub(crate) fn resolve_cli(name: &str) -> Option<(PathBuf, CliKind)> {
    if let Some((path, needs_node)) = resolve_npm_cli(name) {
        return Some((
            path,
            if needs_node {
                CliKind::Node
            } else {
                CliKind::Exe
            },
        ));
    }
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            if let Some(found) = find_in_dir(&dir, name) {
                return Some(found);
            }
        }
    }
    for dir in extra_cli_dirs() {
        if let Some(found) = find_in_dir(&dir, name) {
            return Some(found);
        }
    }
    None
}

/// 解析 npm 生成的 `.cmd` 中间层，拿到真正的可执行文件或 JS 入口。
/// 直接把 `claude` 交给 `Command::new` 在 Windows 上找不到 `.cmd`，
/// 走 `cmd /C` 又要把用户输入拼进命令行，既脆弱也有注入风险。
fn resolve_npm_cli(name: &str) -> Option<(PathBuf, bool)> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    dirs.push(paths::home().join("AppData").join("Roaming").join("npm"));
    dirs.push(paths::home().join(".npm-global").join("bin"));

    for dir in dirs {
        let shim = dir.join(format!("{name}.cmd"));
        let Ok(text) = fs::read_to_string(&shim) else { continue };
        for token in text.split('"') {
            let candidate = token.replace("%dp0%", &dir.to_string_lossy());
            if !candidate.contains("node_modules") {
                continue;
            }
            let path = PathBuf::from(&candidate);
            if !path.is_file() {
                continue;
            }
            let lower = candidate.to_lowercase();
            if lower.ends_with(".exe") {
                return Some((path, false));
            }
            if lower.ends_with(".js") {
                return Some((path, true));
            }
        }
    }
    None
}

fn codex_key_from_auth() -> Option<String> {
    let path = paths::home().join(".codex").join("auth.json");
    let text = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    for key in ["OPENAI_API_KEY", "openai_api_key", "CODEX_API_KEY"] {
        if let Some(secret) = value.get(key).and_then(|x| x.as_str()) {
            if !secret.trim().is_empty() {
                return Some(secret.trim().to_string());
            }
        }
    }
    None
}

/// 把已解析的 CLI 目标包成 Command（Node / .cmd / exe 三种形态）。
pub(crate) fn cli_target_command(target: &Path, kind: CliKind) -> Command {
    match kind {
        CliKind::Node => {
            let node = std::env::var("APPDATA")
                .ok()
                .map(|p| PathBuf::from(p).join("npm").join("node.exe"))
                .filter(|p| p.is_file())
                .unwrap_or_else(|| PathBuf::from("node"));
            let mut cmd = Command::new(node);
            cmd.arg(target);
            cmd
        }
        CliKind::Shell => {
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(target);
            cmd
        }
        CliKind::Exe => Command::new(target),
    }
}

/// 在候选命令名里找到第一个已安装的。
pub(crate) fn resolve_cli_any(names: &[&'static str]) -> Option<(&'static str, PathBuf, CliKind)> {
    for name in names {
        if let Some((target, kind)) = resolve_cli(name) {
            return Some((*name, target, kind));
        }
    }
    None
}

/// 按 Agent id 拼启动命令（不附加任何子命令参数）。
pub(crate) fn agent_cli_command(agent_id: &str) -> Result<(Command, &'static str), String> {
    let names: &[&str] = if let Some(spec) = acp_spec(agent_id) {
        spec.commands
    } else if agent_id == "claude-code" {
        &["claude"]
    } else {
        &["codex"]
    };
    let (name, target, kind) = resolve_cli_any(names)
        .ok_or_else(|| format!("没有找到 {} 命令，请先确认它已安装并在 PATH 里", names.join(" / ")))?;
    Ok((cli_target_command(&target, kind), name))
}

/// 解析 CLI 并拼好启动命令（Node / .cmd / exe 三种形态）。
/// 一次性进程和常驻进程共用这一份解析，避免两套 PATH 逻辑走偏。
fn cli_command(agent_id: &str) -> Result<(Command, &'static str), String> {
    agent_cli_command(agent_id)
}

fn spawn_cli(
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
    fresh: bool,
    usage_file: Option<&Path>,
) -> Result<Child, String> {
    let (mut cmd, name) = cli_command(agent_id)?;
    // 一次性回退进程也沿用用户选过的模型。
    let pref_model = model_pref_for_spawn(agent_id, session_id, fresh);

    match agent_id {
        "claude-code" => {
            cmd.arg("-p");
            // 新建会话用 --session-id 指定 UUID，续聊才用 --resume。
            let permission_mode =
                option_pref_for_spawn(agent_id, session_id, fresh, "permission_mode")
                    .unwrap_or_else(|| {
                        if read_only { "plan" } else { "acceptEdits" }.to_string()
                    });
            cmd.arg(if fresh { "--session-id" } else { "--resume" })
                .arg(session_id)
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                .arg("--include-partial-messages")
                .arg("--permission-prompt-tool")
                .arg("stdio")
                .arg("--permission-mode")
                .arg(permission_mode);
            if let Some(model) = pref_model.as_deref() {
                cmd.arg("--model").arg(model);
            }
            let effort = option_pref_for_spawn(agent_id, session_id, fresh, "effort");
            let subagent_off =
                option_pref_for_spawn(agent_id, session_id, fresh, "subagent").as_deref()
                    == Some("off");
            for arg in claude_extra_args(effort.as_deref(), subagent_off) {
                cmd.arg(arg);
            }
        }
        "opencode" => {
            // opencode run 的事件流是逐行 JSON：text / step_finish 带 token。
            cmd.arg("run").arg("--format").arg("json");
            if !fresh && !session_id.trim().is_empty() {
                cmd.arg("--session").arg(session_id);
            }
            if let Some(model) = pref_model.as_deref() {
                cmd.arg("--model").arg(model);
            }
            if read_only {
                cmd.arg("--agent").arg("plan");
            } else {
                // 非交互模式下权限请求默认被拒绝（external_directory 等），
                // --auto 让未被显式 deny 的请求自动通过。
                cmd.arg("--auto");
            }
            cmd.arg(text);
        }
        "copilot-cli" => {
            cmd.arg("-p").arg(text);
            if fresh {
                cmd.arg("--session-id").arg(session_id);
            } else {
                cmd.arg(format!("--resume={session_id}"));
            }
            if let Some(model) = pref_model.as_deref() {
                cmd.arg("--model").arg(model);
            }
            if !read_only {
                // 非交互 -p 模式无法弹确认；--allow-all 同时允许工具、项目目录写入与 URL。
                cmd.arg("--allow-all");
            }
            if let Some(path) = usage_file {
                cmd.arg("--usage-output-file").arg(path);
            }
        }
        _ => {
            let subagent_off =
                option_pref_for_spawn(agent_id, session_id, fresh, "subagent").as_deref()
                    == Some("off");
            for arg in codex_feature_args(subagent_off) {
                cmd.arg(arg);
            }
            if let Some(effort) = option_pref_for_spawn(agent_id, session_id, fresh, "effort") {
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort={effort}"));
            }
            cmd.arg("exec")
                .arg("--json")
                .arg("--skip-git-repo-check")
                .arg("-s")
                .arg(if read_only { "read-only" } else { "workspace-write" })
                .arg("-C")
                .arg(cwd);
            if let Some(model) = pref_model.as_deref() {
                cmd.arg("--model").arg(model);
            }
            if !fresh {
                cmd.arg("resume").arg(session_id);
            }
            cmd.arg("-");
        }
    }

    if Path::new(cwd).is_dir() {
        cmd.current_dir(cwd);
    }
    // Codex 的自定义 provider 只从环境变量取密钥。终端里通常已经 export，
    // 但桌面应用继承不到；退一步读 Codex 自己的 auth.json，只注入给这个子进程，
    // 不写回系统环境，也不出现在任何日志里。
    if agent_id == "codex" && std::env::var_os("OPENAI_API_KEY").is_none() {
        if let Some(secret) = codex_key_from_auth() {
            cmd.env("OPENAI_API_KEY", secret);
        }
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 不要为每次续聊弹出黑色控制台窗口。
        cmd.creation_flags(0x0800_0000);
    }
    cmd.spawn().map_err(|e| format!("启动 {name} 失败：{e}"))
}

#[cfg(test)]
mod model_tests {
    use super::*;

    #[test]
    fn permission_choice_reaches_the_waiting_turn() {
        // 前端点「允许」后，等待中的线程必须收到同一个 optionId；
        // 拿不到就说明审批通道断了，回合会一直挂到超时。
        let id = next_permission_id();
        let (tx, rx) = std::sync::mpsc::channel();
        permission_waiters().lock().unwrap().insert(
            id.clone(),
            PendingPermission {
                sender: tx,
                payload: serde_json::json!({ "permissionId": id }),
            },
        );
        resolve_chat_permission(id.clone(), "allow_once".into()).unwrap();
        assert_eq!(rx.recv().unwrap(), Some("allow_once".to_string()));
        // 已经处理过的 id 再点一次要给出明确错误，而不是静默成功。
        assert!(resolve_chat_permission(id, "allow_once".into()).is_err());
    }

    #[test]
    fn poll_drains_every_event_before_reporting_done() {
        let run_id = format!("test-drain-{}", std::process::id());
        remember_run(&run_id);
        emit(None, &run_id, "delta", "第一段", "", Usage::default());
        emit(None, &run_id, "delta", "第二段", "", Usage::default());
        emit(None, &run_id, "done", "", "", Usage::default());
        // 每次只取 1 条：前两次都不能提前报 done，否则后半段正文会丢。
        let (first, done) = poll_remote_chat(&run_id, 0, 1, 0);
        assert_eq!(first.len(), 1);
        assert!(!done);
        let (second, done) = poll_remote_chat(&run_id, 1, 1, 0);
        assert_eq!(second.len(), 1);
        assert!(!done);
        let (third, done) = poll_remote_chat(&run_id, 2, 1, 0);
        assert_eq!(third.len(), 1);
        assert_eq!(third[0].kind, "done");
        assert!(done);
        // 已经被回收的 run 也要返回 done，客户端不会无限轮询。
        let (missing, done) = poll_remote_chat("not-a-real-run", 0, 10, 0);
        assert!(missing.is_empty());
        assert!(done);
    }

    #[test]
    fn draft_ids_normalize_to_empty() {
        assert_eq!(normalize_session_id(""), "");
        assert_eq!(normalize_session_id("  "), "");
        assert_eq!(normalize_session_id("draft-123"), "");
        assert_eq!(normalize_session_id("ses_abc"), "ses_abc");
        assert_eq!(pref_key("codex", "draft-1"), "codex|");
        assert_eq!(pref_key("codex", "abc"), "codex|abc");
    }

    #[test]
    fn model_value_whitelist_rejects_injection() {
        assert!(valid_model_value("dashscope/qwen3.8-flash"));
        assert!(valid_model_value("gpt-6.3-astra"));
        assert!(valid_model_value("opus[1m]"));
        assert!(valid_model_value("sensenova-6.9-flash(openai)"));
        assert!(!valid_model_value(""));
        assert!(!valid_model_value("haiku --evil"));
        assert!(!valid_model_value("a\nb"));
    }

    #[test]
    fn draft_preference_moves_to_real_session() {
        let mut map = HashMap::new();
        map.insert("opencode|".to_string(), "dashscope/qwen3.8-flash".to_string());
        map.insert("codex|real".to_string(), "gpt-6.1-sol".to_string());
        move_draft_pref_in_map(&mut map, "opencode", "ses_123");
        move_draft_pref_in_map(&mut map, "codex", "real");
        assert_eq!(
            map.get("opencode|ses_123").map(String::as_str),
            Some("dashscope/qwen3.8-flash")
        );
        assert!(!map.contains_key("opencode|"));
        // 真实会话已有偏好时不覆盖草稿偏好。
        assert_eq!(map.get("codex|real").map(String::as_str), Some("gpt-6.1-sol"));
        assert!(!map.contains_key("codex|"));
    }

    #[test]
    fn acp_config_parses_and_dedupes_options() {
        let value = serde_json::json!({
            "configOptions": [{
                "id": "model",
                "currentValue": "auto",
                "options": [
                    {"value": "auto", "name": "Auto", "description": "Let Copilot pick"},
                    {"value": "auto", "name": "Auto", "description": "Auto"},
                    {"value": "gpt-6.1-sol", "name": "GPT-6.1 Sol", "description": "coding"}
                ]
            }]
        });
        let cfg = parse_acp_model_config(&value).expect("model option");
        assert_eq!(cfg.current, "auto");
        assert_eq!(cfg.options.len(), 2);
        assert_eq!(cfg.options[0].label, "Auto");
        assert_eq!(cfg.options[0].description, "Let Copilot pick");
        assert_eq!(cfg.options[1].value, "gpt-6.1-sol");
        assert!(parse_acp_model_config(&serde_json::json!({"configOptions": []})).is_none());
    }

    #[test]
    fn acp_model_config_reads_iflow_meta_models() {
        let value = serde_json::json!({
            "modes": {"currentModeId": "yolo"},
            "_meta": {
                "models": {
                    "currentModelId": "qwen3.8-flash",
                    "availableModels": [
                        {"id": "glm-4.7", "name": "GLM-4.7", "description": "GLM-4.7"},
                        {"id": "kimi-k2.5", "name": "Kimi-K2.5", "description": "Kimi"}
                    ]
                }
            }
        });
        let cfg = parse_acp_model_config(&value).expect("iflow models");
        assert_eq!(cfg.current, "qwen3.8-flash");
        // 当前模型不在 availableModels 时也会补到列表最前面。
        assert!(cfg.options.iter().any(|o| o.value == "qwen3.8-flash"));
        assert!(cfg.options.iter().any(|o| o.value == "glm-4.7"));
        assert!(cfg.options.iter().any(|o| o.label == "Kimi-K2.5"));
    }

    #[test]
    fn claude_options_read_alias_mapping() {
        let settings = serde_json::json!({
            "model": "opus[1m]",
            "env": {
                "ANTHROPIC_MODEL": "deepseek-v4.1-flash",
                "ANTHROPIC_DEFAULT_SONNET_MODEL": "deepseek-v4.1-flash",
                "ANTHROPIC_DEFAULT_OPUS_MODEL": "deepseek-v4.1-flash",
                "ANTHROPIC_DEFAULT_HAIKU_MODEL": "qwen3.8-flash",
                "ANTHROPIC_DEFAULT_FABLE_MODEL": "qwen3.8-flash"
            }
        });
        let (models, default_model) = claude_model_options_from(&settings);
        assert_eq!(default_model, "deepseek-v4.1-flash");
        assert_eq!(models.len(), 4);
        let haiku = models.iter().find(|m| m.value == "haiku").unwrap();
        assert_eq!(haiku.label, "Haiku");
        assert_eq!(haiku.description, "qwen3.8-flash");
    }

    #[test]
    fn codex_models_parse_filters_hidden_and_dupes() {
        let value = serde_json::json!({
            "data": [
                {"id": "gpt-6.1-sol", "displayName": "GPT-6.1-Sol", "description": "coding", "hidden": false},
                {"id": "gpt-6.1-sol", "displayName": "dupe", "description": "", "hidden": false},
                {"id": "secret", "displayName": "Secret", "description": "", "hidden": true}
            ]
        });
        let models = parse_codex_models(&value);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].label, "GPT-6.1-Sol");
        assert_eq!(models[0].description, "coding");
    }

    #[test]
    fn opencode_stream_error_parser_only_matches_main_model() {
        let sid = "ses_abc";
        let text = "timestamp=2026-12-16T15:34:31.571Z level=ERROR run=x message=\"stream error\" providerID=opencode modelID=hy4-flash-free session.id=ses_abc small=true agent=title mode=primary error.error=\"AI_RetryError: Failed after 3 attempts\"\n";
        assert!(parse_opencode_stream_error(text, sid).is_none());
        let text2 = "timestamp=2026-12-16T15:34:31.571Z level=ERROR run=x message=\"stream error\" providerID=opencode modelID=hy4-flash-free session.id=ses_abc small=false agent=build mode=primary error.error=\"AI_APICallError: Free usage limit reached.\"\n";
        assert_eq!(
            parse_opencode_stream_error(text2, sid).as_deref(),
            Some("AI_APICallError: Free usage limit reached.")
        );
        assert!(parse_opencode_stream_error(text2, "ses_other").is_none());
    }

    #[test]
    fn codex_config_reads_top_level_model_only() {
        let text = "model_reasoning_effort = \"ultra\"\nmodel_provider = \"xiaoye\"\nmodel = \"gpt-6.3-astra\"\n[model_providers.x]\nmodel = \"ignored\"\n";
        assert_eq!(codex_config_model_from(text).as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(codex_config_model_from("[x]\nmodel = \"ignored\"\n"), None);
        assert_eq!(codex_config_reasoning_effort_from(text).as_deref(), Some("ultra"));
        assert_eq!(
            codex_config_reasoning_effort_from("[x]\nmodel_reasoning_effort = \"low\"\n"),
            None
        );
    }

    #[test]
    fn acp_config_parses_thinking_mode_and_permissions() {
        let value = serde_json::json!({
            "configOptions": [
                {
                    "id": "model",
                    "currentValue": "sensenova-6.9-flash(openai)",
                    "options": [{"value": "sensenova-6.9-flash(openai)", "name": "SenseNova"}]
                },
                {
                    "id": "reasoning_effort",
                    "name": "Reasoning effort",
                    "category": "thought_level",
                    "currentValue": "high",
                    "options": [
                        {"value": "low", "name": "Low"},
                        {"value": "high", "name": "High", "description": "Apply to next request"}
                    ]
                },
                {
                    "id": "mode",
                    "name": "Mode",
                    "category": "mode",
                    "currentValue": "plan",
                    "options": [
                        {"value": "plan", "name": "Plan"},
                        {"value": "default", "name": "Default"}
                    ]
                },
                {
                    "id": "allow_all",
                    "name": "Permissions",
                    "category": "permissions",
                    "currentValue": "off",
                    "options": [
                        {"value": "off", "name": "Manual"},
                        {"value": "on", "name": "Allow All"}
                    ]
                },
                {
                    "id": "workflow_mode",
                    "name": "Workflow mode",
                    "currentValue": "off",
                    "options": [{"value": "off", "name": "Off"}, {"value": "on", "name": "On"}],
                    "_meta": {"qwen.workflowMode": {"available": false}}
                }
            ]
        });
        let cfg = parse_acp_model_config(&value).expect("config options");
        assert_eq!(cfg.current, "sensenova-6.9-flash(openai)");
        assert_eq!(cfg.configs.len(), 3);
        let effort = cfg.configs.iter().find(|c| c.id == "reasoning_effort").unwrap();
        assert_eq!(effort.current, "high");
        assert_eq!(effort.options.len(), 2);
        assert_eq!(acp_config_kind(effort), "effort");
        assert_eq!(acp_config_label(effort, "effort"), "思考强度");
        let mode = cfg.configs.iter().find(|c| c.id == "mode").unwrap();
        assert_eq!(acp_config_kind(mode), "mode");
        assert_eq!(acp_config_label(mode, "mode"), "模式");
        let perms = cfg.configs.iter().find(|c| c.id == "allow_all").unwrap();
        assert_eq!(acp_config_label(perms, "select"), "工具权限");
    }

    #[test]
    fn acp_modes_fallback_builds_mode_entry() {
        let value = serde_json::json!({
            "modes": {
                "currentModeId": "yolo",
                "availableModes": [
                    {"id": "plan", "name": "Plan"},
                    {"id": "yolo", "name": "YOLO"}
                ]
            },
            "_meta": {
                "models": {
                    "currentModelId": "qwen3.8-flash",
                    "availableModels": [{"id": "qwen3.8-flash", "name": "Qwen"}]
                }
            }
        });
        let cfg = parse_acp_model_config(&value).expect("iflow config");
        let mode = cfg.configs.iter().find(|c| c.id == "mode").expect("mode entry");
        assert_eq!(mode.current, "yolo");
        assert_eq!(mode.options.len(), 2);
        assert_eq!(mode.options[1].value, "yolo");
    }

    #[test]
    fn merge_acp_config_keeps_unmentioned_options() {
        let old = parse_acp_model_config(&serde_json::json!({
            "configOptions": [
                {"id": "model", "currentValue": "m1", "options": [{"value": "m1", "name": "M1"}, {"value": "m2", "name": "M2"}]},
                {"id": "mode", "currentValue": "build", "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]}
            ]
        }));
        let new = parse_acp_model_config(&serde_json::json!({
            "configOptions": [{"id": "model", "currentValue": "m2", "options": [{"value": "m1", "name": "M1"}, {"value": "m2", "name": "M2"}]}]
        }));
        let merged = merge_acp_config(old, new.expect("new model"));
        assert_eq!(merged.current, "m2");
        assert!(merged.configs.iter().any(|c| c.id == "mode" && c.current == "build"));
    }

    #[test]
    fn codex_effort_options_parse_response_and_cache() {
        let value = serde_json::json!({
            "data": [
                {
                    "id": "gpt-5.2",
                    "defaultReasoningEffort": "medium",
                    "supportedReasoningEfforts": [
                        {"reasoningEffort": "low", "description": "Fast"},
                        {"reasoningEffort": "high", "description": "Deep"}
                    ]
                }
            ]
        });
        let (options, default) = parse_codex_effort_options(&value, "gpt-5.2");
        assert_eq!(default, "medium");
        assert_eq!(options.len(), 2);
        assert_eq!(options[1].value, "high");
        assert_eq!(options[1].label, "高");
        assert_eq!(options[1].description, "Deep");
        let (none, _) = parse_codex_effort_options(&value, "missing");
        assert!(none.is_empty());

        let cache = serde_json::json!({
            "models": [{
                "slug": "gpt-6.3-astra",
                "default_reasoning_level": "low",
                "supported_reasoning_levels": [
                    {"effort": "low", "description": "Fast"},
                    {"effort": "ultra", "description": "Delegate"}
                ]
            }]
        })
        .to_string();
        let (cached, cached_default) = parse_codex_cached_effort_options(&cache, "gpt-6.3-astra");
        assert_eq!(cached_default, "low");
        assert_eq!(cached.len(), 2);
        assert_eq!(cached[1].value, "ultra");
        assert_eq!(cached[1].label, "超高");
    }

    #[test]
    fn claude_extra_args_map_effort_and_subagent() {
        assert_eq!(
            claude_extra_args(Some("high"), false),
            vec!["--effort".to_string(), "high".to_string()]
        );
        assert_eq!(
            claude_extra_args(Some(""), true),
            vec!["--disallowedTools".to_string(), "Agent".to_string()]
        );
        assert!(claude_extra_args(None, false).is_empty());
        assert!(codex_feature_args(false).is_empty());
        assert_eq!(
            codex_feature_args(true),
            vec![
                "-c".to_string(),
                "features.multi_agent=false".to_string(),
                "-c".to_string(),
                "features.multi_agent_v2=false".to_string()
            ]
        );
    }

    #[test]
    fn permission_and_approval_options_cover_native_modes() {
        let claude = claude_permission_options();
        for value in ["manual", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"] {
            assert!(claude.iter().any(|o| o.value == value), "missing Claude mode {value}");
        }
        let codex_modes = codex_permission_mode_options();
        assert!(codex_modes.iter().any(|o| o.value == "workspace-write"));
        assert!(codex_modes.iter().any(|o| o.value == "read-only"));
        assert!(codex_modes.iter().any(|o| o.value == "danger-full-access"));
        let approvals = codex_approval_options();
        assert!(approvals.iter().any(|o| o.value == "on-request"));
        assert!(approvals.iter().any(|o| o.value == "never"));
        assert_eq!(codex_sandbox_policy("read-only")["type"], "readOnly");
        assert_eq!(codex_sandbox_policy("workspace-write")["type"], "workspaceWrite");
        assert_eq!(codex_sandbox_policy("danger-full-access")["type"], "dangerFullAccess");
    }

    #[test]
    fn session_alias_strips_control_chars_and_trims() {
        assert_eq!(normalize_session_alias("  改名后的\n标题\t "), "改名后的标题");
        assert_eq!(normalize_session_alias(""), "");
        let long = "字".repeat(200);
        assert_eq!(normalize_session_alias(&long).chars().count(), 120);
    }

    #[test]
    fn draft_option_preferences_move_to_real_session() {
        let mut map = HashMap::new();
        map.insert("claude-code||effort".to_string(), "high".to_string());
        map.insert("claude-code||subagent".to_string(), "off".to_string());
        map.insert("codex|real|effort".to_string(), "low".to_string());
        move_draft_option_prefs_in_map(&mut map, "claude-code", "sess-1");
        assert_eq!(
            map.get("claude-code|sess-1|effort").map(String::as_str),
            Some("high")
        );
        assert_eq!(
            map.get("claude-code|sess-1|subagent").map(String::as_str),
            Some("off")
        );
        assert!(!map.contains_key("claude-code||effort"));
        assert!(!map.contains_key("claude-code||subagent"));
        // 已有真实会话偏好不被草稿覆盖。
        map.insert("codex||effort".to_string(), "high".to_string());
        move_draft_option_prefs_in_map(&mut map, "codex", "real");
        assert_eq!(
            map.get("codex|real|effort").map(String::as_str),
            Some("low")
        );
        assert!(!map.contains_key("codex||effort"));
    }
}
