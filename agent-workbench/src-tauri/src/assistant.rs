use crate::models::{AssistantMessage, AssistantStatus, Attachment, Config};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const KEY_ENV: &str = "LOGTRACE_API_KEY";
const KEYRING_SERVICE: &str = "com.agentledger.workbench";
const KEYRING_USER: &str = "assistant-api-key";

/// The key lives in memory for the current process and in the OS credential
/// manager for the next launch. It is never written to project files or the
/// ledger, so reopening the app no longer asks for it again.
fn memory_key() -> &'static Mutex<Option<String>> {
    static KEY: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    KEY.get_or_init(|| Mutex::new(None))
}

fn keyring_entry() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok()
}

fn stored_key() -> Option<String> {
    keyring_entry()?
        .get_password()
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn set_key(key: Option<String>) {
    let cleaned = key
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    if let Ok(mut slot) = memory_key().lock() {
        *slot = cleaned.clone();
    }
    if let Some(entry) = keyring_entry() {
        match &cleaned {
            Some(value) => {
                let _ = entry.set_password(value);
            }
            None => {
                let _ = entry.delete_credential();
            }
        }
    }
}

fn resolve_key() -> Option<String> {
    if let Ok(slot) = memory_key().lock() {
        if let Some(key) = slot.as_ref() {
            return Some(key.clone());
        }
    }
    if let Some(key) = stored_key() {
        return Some(key);
    }
    std::env::var(KEY_ENV)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn key_source(config: &Config) -> &'static str {
    if let Ok(slot) = memory_key().lock() {
        if slot.is_some() {
            return "memory";
        }
    }
    if stored_key().is_some() {
        return "keyring";
    }
    if std::env::var(KEY_ENV)
        .ok()
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
    {
        return "env";
    }
    if is_local_endpoint(&config.assistant_base_url) {
        return "local";
    }
    "none"
}

fn is_local_endpoint(base_url: &str) -> bool {
    let lower = base_url.to_lowercase();
    lower.contains("127.0.0.1") || lower.contains("localhost") || lower.contains("[::1]")
}

/// AI 助手专属文档目录：用户可在设置里指定，留空用
/// `~/.agent-ledger/assistant/docs`。始终确保目录存在。
pub fn notes_dir(config: &Config) -> std::path::PathBuf {
    let raw = config.assistant_notes_dir.trim();
    let dir = if raw.is_empty() {
        crate::paths::assistant_docs_dir()
    } else {
        crate::paths::expand(raw)
    };
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// AI 助手专属工作目录：执行命令、落临时文件的 cwd。留空用
/// `~/.agent-ledger/assistant/work`。
pub fn work_dir(config: &Config) -> std::path::PathBuf {
    let raw = config.assistant_work_dir.trim();
    let dir = if raw.is_empty() {
        crate::paths::assistant_work_dir()
    } else {
        crate::paths::expand(raw)
    };
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn status(config: &Config) -> AssistantStatus {
    let source = key_source(config);
    let key_present = source != "none";
    let detail = if !config.assistant_enabled {
        "未启用：在设置中打开 API 助理后可用".to_string()
    } else if source == "local" {
        "本地模型端点，无需密钥".to_string()
    } else if source == "memory" {
        "密钥已保存到系统凭据管理器，重启后无需重新输入".to_string()
    } else if source == "keyring" {
        "密钥已保存在 Windows 凭据管理器".to_string()
    } else if source == "env" {
        format!("使用环境变量 {KEY_ENV}")
    } else {
        "已启用，但还没有 API Key；填入后会保存到系统凭据管理器".to_string()
    };
    AssistantStatus {
        enabled: config.assistant_enabled,
        key_present,
        base_url: config.assistant_base_url.clone(),
        model: config.assistant_model.clone(),
        detail,
        key_source: source.to_string(),
        notes_dir: notes_dir(config).to_string_lossy().to_string(),
        work_dir: work_dir(config).to_string_lossy().to_string(),
    }
}

fn diff_of(project_path: &str) -> String {
    let staged = crate::git_guard::staged_diff(project_path);
    if !staged.trim().is_empty() {
        return staged;
    }
    let unstaged = crate::git_guard::unstaged_diff(project_path);
    if !unstaged.trim().is_empty() {
        return unstaged;
    }
    let files = crate::git_guard::untracked_files(project_path);
    files
        .iter()
        .take(30)
        .map(|f| format!("新增文件：{f}"))
        .collect::<Vec<_>>()
        .join("\n")
}

pub async fn suggest_commit_message(
    project_path: &str,
    config: &Config,
) -> Result<String, String> {
    if !config.assistant_enabled {
        return Err("请先在设置中启用 API 助理".into());
    }
    let model = config.assistant_model.trim();
    if model.is_empty() {
        return Err("请先在设置中填写 API 助理模型名".into());
    }
    let key = resolve_key();
    if key.is_none() && !is_local_endpoint(&config.assistant_base_url) {
        return Err("还没有配置 API Key：请在 设置 → API 助理模型 中填入（只保存在内存），或设置环境变量 LOGTRACE_API_KEY".into());
    }
    let key = key.unwrap_or_default();
    let diff = diff_of(project_path);
    if diff.trim().is_empty() {
        return Err("当前没有可总结的改动".into());
    }
    let snippet: String = diff.chars().take(12000).collect();
    let url = format!(
        "{}/chat/completions",
        config.assistant_base_url.trim_end_matches('/')
    );
    let body = serde_json::json!({
        "model": model,
        "temperature": 0.2,
        "max_tokens": 120,
        "messages": [
            {
                "role": "system",
                "content": "你是 Git 提交信息助手。只输出一行 conventional commit 信息（如 feat: ... / fix: ...），中文或英文均可，不要解释，不要引号，不超过 72 字。"
            },
            {
                "role": "user",
                "content": format!("请为以下 diff 生成提交信息：\n\n{snippet}")
            }
        ]
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let mut request = client.post(&url).json(&body);
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let res = request
        .send()
        .await
        .map_err(|e| format!("请求 API 助理失败：{e}"))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "API 助理返回 {}：{}",
            status.as_u16(),
            clean_upstream_body(&text)
        ));
    }
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("解析 API 响应失败：{e}"))?;
    let content = value
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .ok_or("API 助理没有返回内容")?;
    let line = content
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("");
    Ok(line.chars().take(100).collect())
}

pub async fn chat(
    messages: &[AssistantMessage],
    config: &Config,
    context: &str,
) -> Result<String, String> {
    let system = format!(
        "你是 Log Trace 工作台内的本地 AI 助理。你了解用户本地的项目、账本、待办与 Agent 会话摘要。回答要简洁、具体、可执行，不要编造账本里没有的事实。\n\n本地上下文：\n{context}"
    );
    chat_with_system(messages, config, &system).await
}

/// Upstream errors are often HTML pages from a gateway/proxy. Never paste them
/// into the chat transcript; reduce them to one short, human-readable line.
fn clean_upstream_body(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "（空响应）".into();
    }
    if trimmed.starts_with('<') || trimmed.to_lowercase().contains("<html") {
        return "上游返回了 HTML 错误页（通常是网关、代理或模型地址配置错误）".into();
    }
    trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(240)
        .collect()
}

/// Turn attachments into model-visible content. Images are inlined as data
/// URLs; text-like files are read up to a small budget; videos and binaries
/// are referenced by local path because chat APIs cannot consume them.
fn attachment_text(item: &Attachment) -> String {
    if item.kind == "file" {
        let lower = item.name.to_lowercase();
        let text_like = [
            ".md", ".txt", ".json", ".csv", ".toml", ".yaml", ".yml", ".rs", ".ts", ".tsx",
            ".js", ".py", ".html", ".css", ".log",
        ]
        .iter()
        .any(|ext| lower.ends_with(ext));
        if text_like {
            if let Ok(content) = std::fs::read_to_string(&item.path) {
                let excerpt: String = content.chars().take(8000).collect();
                return format!("附件 {}：\n{}", item.name, excerpt);
            }
        }
    }
    format!("附件 {}（{}，本地路径 {}）", item.name, item.kind, item.path)
}

fn message_content(message: &AssistantMessage) -> serde_json::Value {
    let has_image = message
        .attachments
        .iter()
        .any(|item| item.kind == "image");
    if !has_image {
        let mut text = message.content.clone();
        for item in &message.attachments {
            text.push_str("\n\n");
            text.push_str(&attachment_text(item));
        }
        return serde_json::Value::String(text);
    }
    let mut parts: Vec<serde_json::Value> = Vec::new();
    if !message.content.trim().is_empty() {
        parts.push(serde_json::json!({ "type": "text", "text": message.content }));
    }
    for item in &message.attachments {
        if item.kind == "image" {
            match std::fs::read(&item.path) {
                Ok(bytes) if bytes.len() <= 8 * 1024 * 1024 => {
                    let mime = if item.mime.is_empty() {
                        "image/png"
                    } else {
                        &item.mime
                    };
                    parts.push(serde_json::json!({
                        "type": "image_url",
                        "image_url": { "url": format!("data:{mime};base64,{}", B64.encode(bytes)) }
                    }));
                }
                _ => parts.push(serde_json::json!({
                    "type": "text",
                    "text": format!("图片附件 {} 过大或无法读取：{}", item.name, item.path)
                })),
            }
        } else {
            parts.push(serde_json::json!({
                "type": "text",
                "text": attachment_text(item)
            }));
        }
    }
    if parts.is_empty() {
        serde_json::Value::String(message.content.clone())
    } else {
        serde_json::Value::Array(parts)
    }
}

/// High-privilege Agent manager loop shares this HTTP path.
pub async fn chat_with_system(
    messages: &[AssistantMessage],
    config: &Config,
    system: &str,
) -> Result<String, String> {
    if !config.assistant_enabled {
        return Err("请先在设置中启用 API 助理".into());
    }
    let model = config.assistant_model.trim();
    if model.is_empty() {
        return Err("请先在设置中填写 API 助理模型名".into());
    }
    let key = resolve_key();
    if key.is_none() && !is_local_endpoint(&config.assistant_base_url) {
        return Err("还没有配置 API Key：请在 设置 → API 助理模型 中填入（只保存在内存），或设置环境变量 LOGTRACE_API_KEY".into());
    }
    let key = key.unwrap_or_default();
    let url = format!(
        "{}/chat/completions",
        config.assistant_base_url.trim_end_matches('/')
    );
    let mut payload_messages = vec![serde_json::json!({
        "role": "system",
        "content": system
    })];
    // 长任务可能累积几十轮工具结果：按字符预算保留最近历史，而不是只看最后 20 条，
    // 同时固定保留最早的用户消息，避免原始任务被挤出上下文。
    const HISTORY_CHAR_BUDGET: usize = 60_000;
    const HISTORY_MAX_MESSAGES: usize = 80;
    let mut selected: Vec<usize> = Vec::new();
    let mut used_chars = 0usize;
    for (index, message) in messages.iter().enumerate().rev() {
        if message.content.trim().is_empty() && message.attachments.is_empty() {
            continue;
        }
        let cost = message.content.chars().count() + 200;
        if !selected.is_empty()
            && (used_chars + cost > HISTORY_CHAR_BUDGET || selected.len() >= HISTORY_MAX_MESSAGES)
        {
            break;
        }
        selected.push(index);
        used_chars += cost;
    }
    selected.reverse();
    if let Some(first_user) = messages.iter().position(|m| m.role != "assistant") {
        if !selected.contains(&first_user) && !messages[first_user].content.trim().is_empty() {
            selected.insert(0, first_user);
        }
    }
    for index in selected {
        let message = &messages[index];
        if message.content.trim().is_empty() && message.attachments.is_empty() {
            continue;
        }
        payload_messages.push(serde_json::json!({
            "role": if message.role == "assistant" { "assistant" } else { "user" },
            "content": message_content(message)
        }));
    }
    let body = serde_json::json!({
        "model": model,
        "temperature": 0.3,
        // 工具循环输出的是严格 JSON（含 thinking/actions），4096 在长步骤或
        // 带推理内容时容易被截断导致循环中断；留足到 8192。
        "max_tokens": 8192,
        "messages": payload_messages
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let mut request = client.post(&url).json(&body);
    if !key.is_empty() {
        request = request.bearer_auth(key);
    }
    let res = request
        .send()
        .await
        .map_err(|e| format!("请求 API 助理失败：{e}"))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "API 助理返回 {}：{}",
            status.as_u16(),
            clean_upstream_body(&text)
        ));
    }
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("解析 API 响应失败：{e}"))?;
    value
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "API 助理没有返回内容".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn upstream_html_errors_are_not_shown_verbatim() {
        let html = "<html><body><h1>502 Bad Gateway</h1><p>nginx</p></body></html>";
        let cleaned = super::clean_upstream_body(html);
        assert!(cleaned.contains("HTML"));
        assert!(!cleaned.contains("<h1>"));
        assert_eq!(super::clean_upstream_body("  rate\n limited  "), "rate limited");
    }

    #[test]
    fn chat_roundtrip_against_local_mock() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let body = r#"{"choices":[{"message":{"content":"pong"}}]}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });

        let config = crate::models::Config {
            assistant_enabled: true,
            assistant_base_url: format!("http://127.0.0.1:{port}/v1"),
            assistant_model: "mock".into(),
            ..Default::default()
        };
        let messages = vec![crate::models::AssistantMessage {
            role: "user".into(),
            content: "ping".into(),
            attachments: Vec::new(),
        }];
        let reply = tauri::async_runtime::block_on(super::chat(&messages, &config, "test"))
            .expect("assistant reply");
        assert_eq!(reply, "pong");
    }
}
