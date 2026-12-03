use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

struct PtySession {
    writer: Box<dyn Write + Send>,
    _master: Box<dyn MasterPty + Send>,
    pid: Option<u32>,
    output: String,
    exited: bool,
}

fn sessions() -> &'static Mutex<HashMap<String, PtySession>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, PtySession>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

static APP_HOLDER: OnceLock<AppHandle> = OnceLock::new();

pub fn set_app(app: AppHandle) {
    let _ = APP_HOLDER.set(app);
}

fn app() -> Option<AppHandle> {
    APP_HOLDER.get().cloned()
}

#[derive(Serialize, Clone)]
struct PtyEvent {
    id: String,
    chunk: String,
}

#[derive(Serialize, Clone)]
pub struct PtyStatus {
    pub running: bool,
    pub output: String,
}

/// Create a ConPTY and run the agent inside it. The prompt is passed as an
/// argument by the caller (non-interactive flags), so no console window is
/// needed; output is streamed and can be written back to the process.
pub fn start(
    todo_id: &str,
    program: &str,
    args: &[String],
    cwd: &str,
    envs: &[(String, String)],
    marker: &PathBuf,
) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 40,
            cols: 140,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("创建 PTY 失败：{e}"))?;

    let mut builder = CommandBuilder::new(program);
    for arg in args {
        builder.arg(arg);
    }
    builder.cwd(cwd);
    for (key, value) in envs {
        builder.env(key, value);
    }
    let mut child = pair
        .slave
        .spawn_command(builder)
        .map_err(|e| format!("启动 Agent 失败：{e}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("读取 PTY 失败：{e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("写入 PTY 失败：{e}"))?;
    let pid = child.process_id();

    let id = todo_id.to_string();
    {
        let mut map = sessions().lock().map_err(|_| "PTY 状态锁失败")?;
        map.insert(
            id.clone(),
            PtySession {
                writer,
                _master: pair.master,
                pid,
                output: String::new(),
                exited: false,
            },
        );
    }

    let read_id = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let chunk = strip_ansi(&raw);
                    if let Ok(mut map) = sessions().lock() {
                        if let Some(session) = map.get_mut(&read_id) {
                            session.output.push_str(&chunk);
                            if session.output.len() > 400_000 {
                                let keep = session.output.len() - 300_000;
                                session.output.drain(0..keep);
                            }
                        }
                    }
                    if let Some(app) = app() {
                        let _ = app.emit(
                            "pty-output",
                            PtyEvent {
                                id: read_id.clone(),
                                chunk,
                            },
                        );
                    }
                }
                Err(_) => break,
            }
        }
        if let Ok(mut map) = sessions().lock() {
            if let Some(session) = map.get_mut(&read_id) {
                session.exited = true;
            }
        }
        if let Some(app) = app() {
            let _ = app.emit("pty-exit", serde_json::json!({ "id": read_id }));
