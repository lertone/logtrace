//! 任意命令的 ACP 探测与自定义适配器的 Tauri 命令。
//!
//! 内置目录不可能覆盖所有 ACP CLI（PI 等），这里先发一次 `initialize`
//! 探测命令是否真的说 ACP，再决定是否落盘登记。

use super::{all_adapters_with_custom, load_custom_adapters, save_custom_adapters, CustomAdapter};
use super::AgentAdapter;

/// 探测一个任意命令是否实现 ACP：尝试执行 `<command> <args>` 并发送
/// `initialize` 请求，能拿到 JSON-RPC 响应就视为 ACP CLI。
///
/// 这是「CLI 列表不全面」的通用入口：用户只要填命令名（如 `pi`），
/// Log Trace 会尝试把它当作 ACP 适配器接入。
pub fn probe_acp_command(command: &str, args: &[String]) -> Result<(), String> {
    use std::io::{BufRead, BufReader, Write};
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let (target, kind) = if std::path::Path::new(command).exists() {
        let path = std::path::PathBuf::from(command);
        // 用户直接填路径时没有解析结果，按扩展名猜一个执行方式。
        let kind = if path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
            .unwrap_or(false)
        {
            crate::commands::CliKind::Shell
        } else {
            crate::commands::CliKind::Exe
        };
        (path, kind)
    } else {
        // 借助现有 CLI 解析器在 PATH 里找命令，并沿用它的执行方式判断
        // （npm 安装的 .js 命令需要走 Node，不能按 exe 直接起）。
        crate::commands::resolve_cli(command)
            .ok_or_else(|| format!("没有找到命令：{command}"))?
    };
    let mut cmd = crate::commands::cli_target_command(&target, kind);
    for arg in args {
        cmd.arg(arg);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 {command} 失败：{e}"))?;
    let initialize = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": { "protocolVersion": 1, "clientCapabilities": {} }
    });
    let result = (|| -> Result<(), String> {
        if let Some(mut stdin) = child.stdin.take() {
            let mut line = initialize.to_string();
            line.push('\n');
            let _ = stdin.write_all(line.as_bytes());
            let _ = stdin.flush();
        }
        let Some(stdout) = child.stdout.take() else {
            return Err("无法读取进程输出".into());
        };
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            line.clear();
            if Instant::now() >= deadline {
                return Err("等待 ACP initialize 响应超时".into());
            }
            let read = reader.read_line(&mut line).map_err(|e| e.to_string())?;
            if read == 0 {
                return Err("进程提前退出".into());
            }
            let text = line.trim();
            if !text.starts_with('{') {
                continue;
            }
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(text) {
                if value.get("jsonrpc").is_some()
                    && (value.get("result").is_some() || value.get("error").is_some())
                {
                    return Ok(());
                }
            }
        }
    })();
    let _ = crate::platform::kill_process_tree(&child.id().to_string());
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// Tauri 命令：列出全部适配器（含自定义 ACP）。
#[tauri::command]
pub fn agent_adapters() -> Vec<AgentAdapter> {
    all_adapters_with_custom()
}

/// Tauri 命令：登记一个自定义 ACP 适配器。先探测再落盘，避免接入一个
/// 根本不是 ACP 的命令后聊天一直失败。
#[tauri::command]
pub fn add_acp_adapter(
    agent_id: String,
    name: String,
    vendor: Option<String>,
    command: String,
    args: Option<Vec<String>>,
    list_sessions: Option<bool>,
) -> Result<Vec<AgentAdapter>, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    let agent_id = agent_id.trim().to_string();
    let command = command.trim().to_string();
    if agent_id.is_empty() {
        return Err("适配器 id 不能为空".into());
    }
    if command.is_empty() {
        return Err("命令不能为空".into());
    }
    let args = args.unwrap_or_default();
    probe_acp_command(&command, &args)?;
    let mut list = load_custom_adapters();
    list.retain(|item| item.agent_id != agent_id);
    list.push(CustomAdapter {
        agent_id,
        name: name.trim().to_string(),
        vendor: vendor.unwrap_or_default(),
        command,
        args,
        list_sessions: list_sessions.unwrap_or(false),
    });
    save_custom_adapters(&list)?;
    Ok(all_adapters_with_custom())
}

/// Tauri 命令：移除自定义 ACP 适配器。
#[tauri::command]
pub fn remove_acp_adapter(agent_id: String) -> Result<Vec<AgentAdapter>, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    let mut list = load_custom_adapters();
    list.retain(|item| item.agent_id != agent_id);
    save_custom_adapters(&list)?;
    Ok(all_adapters_with_custom())
}
