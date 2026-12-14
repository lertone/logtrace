use super::*;
use crate::sessions::ChatMessage;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// 一次续聊的流式事件名。前端按 runId 过滤，窗口可以同时开多段对话。
const CHAT_EVENT: &str = "session-chat";

/// 支持在对话窗口里续聊的 Agent；桌面、手机与 companion 共用这一份白名单。
pub fn is_chattable(agent_id: &str) -> bool {
    matches!(
        agent_id,
        "claude-code" | "codex" | "opencode" | "copilot-cli"
    )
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

/// 每段回复最近输出的文字，只保留一小段做状态预览。
fn latest_text() -> &'static Mutex<HashMap<String, String>> {
    static LATEST: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    LATEST.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 快照用的「正在回复」列表；手机退出对话页后据此显示状态。
pub fn running_chats() -> Vec<crate::models::ChatRunView> {
    let runs = runs().lock().unwrap();
    let latest = latest_text().lock().unwrap();
    let buffers = remote_buffers().lock().unwrap();
    runs.iter()
        .map(|(run_id, running)| crate::models::ChatRunView {
            run_id: run_id.clone(),
            agent_id: running.agent_id.clone(),
            session_id: running.session_id.clone(),
            text: latest.get(run_id).cloned().unwrap_or_default(),
            remote: buffers.contains_key(run_id),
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
pub fn get_session_messages(
    agent_id: String,
    session_id: String,
    source: String,
    limit: Option<usize>,
) -> Vec<ChatMessage> {
    read_session_messages(&agent_id, &session_id, &source, limit.unwrap_or(400))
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
    let cwd = cwd.to_string();

    if session_id.trim().is_empty() {
        // 新建会话：Claude / Copilot 由我们指定 UUID，Codex / OpenCode 由它自己生成。
        let fresh_id = match agent.as_str() {
            "claude-code" | "copilot-cli" => new_session_id(),
            _ => String::new(),
        };
        let run_id = begin_run(&agent, &fresh_id)?;
        if remote {
            remember_remote_run(&run_id);
        }
        let thread = run_id.clone();
        std::thread::spawn(move || {
            run_chat(app, thread, agent, fresh_id, cwd, text, read_only, true, remote);
        });
        return Ok(run_id);
    }

    let session = session_id.to_string();
    let run_id = begin_run(&agent, &session)?;
    if remote {
        remember_remote_run(&run_id);
    }
    let thread = run_id.clone();
    std::thread::spawn(move || {
        run_chat(app, thread, agent, session, cwd, text, read_only, false, remote);
    });
    Ok(run_id)
}

/// 手机端入口：不接受 Tauri 句柄，只写缓冲区。
pub fn start_remote_chat(
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
) -> Result<String, String> {
    begin_remote_chat(agent_id, session_id, cwd, text, read_only)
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

fn remember_remote_run(run_id: &str) {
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

/// 供 companion 轮询：返回 since 之后的增量事件以及是否已经结束。
pub fn poll_remote_chat(run_id: &str, since: usize, limit: usize) -> (Vec<SessionChatEvent>, bool) {
    let buffers = remote_buffers().lock().unwrap();
    let events = buffers
        .get(run_id)
        .map(|list| {
            list.iter()
                .skip(since)
                .take(limit.clamp(1, 400))
                .cloned()
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let done = remote_done().lock().unwrap().contains(run_id);
    (events, done)
}

pub fn remote_chat_known(run_id: &str) -> bool {
    remote_buffers().lock().unwrap().contains_key(run_id)
}

fn begin_remote_chat(
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
) -> Result<String, String> {
    start_chat(
        None,
        agent_id,
        session_id,
        cwd,
        text,
        read_only,
        true,
    )
}

fn emit(
    app: Option<&tauri::AppHandle>,
    run_id: &str,
    kind: &str,
    text: &str,
    session_id: &str,
    usage: Usage,
) {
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
    }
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
    // Copilot 的 token 用量不在 stdout 里，只写进 --usage-output-file；
    // 每段对话一个临时文件，读完即删。
    let usage_file = if agent_id == "copilot-cli" {
        let dir = paths::ledger_home().join("scripts");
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
            },
        );
    // 让手机端立即看到「回复中」状态。
    crate::companion::notify_change();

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
        emit(app.as_ref(), &run_id, "done", "", &session_out, usage);
        if remote {
            remote_done().lock().unwrap().insert(run_id.clone());
        }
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
    emit(app.as_ref(), &run_id, "done", "", &session_out, usage);
    if remote {
        remote_done().lock().unwrap().insert(run_id.clone());
    }
}

/// 中断一段正在流式输出的对话。
#[tauri::command]
pub fn stop_session_chat(run_id: String) -> Result<(), String> {
    cancelled_runs().lock().unwrap().insert(run_id.clone());
    let running = runs().lock().unwrap().remove(&run_id);
    latest_text().lock().unwrap().remove(&run_id);
    if let Some(running) = running {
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
            if event.get("type").and_then(|x| x.as_str()) != Some("content_block_delta") {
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
            // result 是完整回复：用它覆盖增量，避免丢字或重复。
            if let Some(text) = value.get("result").and_then(|x| x.as_str()) {
                if !text.trim().is_empty() {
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
enum CliKind {
    Exe,
    Node,
    Shell,
}

/// 先找 npm 全局安装，再按 PATH 找 exe/cmd；Copilot 这类 winget 安装的
/// CLI 不在 npm 目录里，只有 PATH 能找到。
fn resolve_cli(name: &str) -> Option<(PathBuf, CliKind)> {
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
    let path_env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_env) {
        let exe = dir.join(format!("{name}.exe"));
        if exe.is_file() {
            return Some((exe, CliKind::Exe));
        }
        let script = dir.join(format!("{name}.cmd"));
        if script.is_file() {
            return Some((script, CliKind::Shell));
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

fn spawn_cli(
    agent_id: &str,
    session_id: &str,
    cwd: &str,
    text: &str,
    read_only: bool,
    fresh: bool,
    usage_file: Option<&Path>,
) -> Result<Child, String> {
    let name = match agent_id {
        "claude-code" => "claude",
        "opencode" => "opencode",
        "copilot-cli" => "copilot",
        _ => "codex",
    };
    let (target, kind) = resolve_cli(name)
        .ok_or_else(|| format!("没有找到 {name} 命令，请先确认它已安装并在 PATH 里"))?;

    let mut cmd = match kind {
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
    };

    match agent_id {
        "claude-code" => {
            cmd.arg("-p");
            // 新建会话用 --session-id 指定 UUID，续聊才用 --resume。
            cmd.arg(if fresh { "--session-id" } else { "--resume" })
                .arg(session_id)
                .arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                .arg("--include-partial-messages")
                .arg("--permission-mode")
                .arg(if read_only { "plan" } else { "acceptEdits" });
        }
        "opencode" => {
            // opencode run 的事件流是逐行 JSON：text / step_finish 带 token。
            cmd.arg("run").arg("--format").arg("json");
            if !fresh && !session_id.trim().is_empty() {
                cmd.arg("--session").arg(session_id);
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
            if !read_only {
                cmd.arg("--allow-all-tools");
            }
            if let Some(path) = usage_file {
                cmd.arg("--usage-output-file").arg(path);
            }
        }
        _ => {
            cmd.arg("exec")
                .arg("--json")
                .arg("--skip-git-repo-check")
                .arg("-s")
                .arg(if read_only { "read-only" } else { "workspace-write" })
                .arg("-C")
                .arg(cwd);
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
