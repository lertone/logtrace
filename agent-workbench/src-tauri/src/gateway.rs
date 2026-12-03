use crate::models::LedgerEntry;
use crate::paths;
use serde::Serialize;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::Duration;

static RUNNING: AtomicBool = AtomicBool::new(false);
static PORT: AtomicU16 = AtomicU16::new(0);

fn server_slot() -> &'static std::sync::Mutex<Option<std::sync::Arc<tiny_http::Server>>> {
    static SERVER: std::sync::OnceLock<
        std::sync::Mutex<Option<std::sync::Arc<tiny_http::Server>>>,
    > = std::sync::OnceLock::new();
    SERVER.get_or_init(|| std::sync::Mutex::new(None))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStatus {
    pub running: bool,
    pub port: u16,
    pub openai_base: String,
    pub anthropic_base: String,
    pub openai_upstream: String,
    pub anthropic_upstream: String,
    pub requests_today: usize,
    pub tokens_today: i64,
    pub detail: String,
}

fn usage_file() -> std::path::PathBuf {
    paths::ledger_home().join("gateway-usage.jsonl")
}

fn slug(value: &str) -> String {
    let mut out = String::new();
    for c in value.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        format!("{:x}", value.bytes().fold(0u64, |a, b| a.wrapping_mul(31) + b as u64))
    } else {
        trimmed.chars().take(48).collect()
    }
}

fn project_for(id: &str) -> Option<String> {
    crate::projects::load_projects()
        .into_iter()
        .find(|p| slug(&p.id) == id || slug(&p.name) == id)
        .map(|p| p.name)
}

pub fn agent_env(project_name: &str) -> Option<(String, String)> {
    if !RUNNING.load(Ordering::Relaxed) {
        return None;
    }
    let port = PORT.load(Ordering::Relaxed);
    if port == 0 {
        return None;
    }
    let project = crate::projects::load_projects()
        .into_iter()
        .find(|p| p.name == project_name)?;
    let key = if project.id.trim().is_empty() {
        slug(&project.name)
    } else {
        slug(&project.id)
    };
    let prefix = format!("http://127.0.0.1:{port}/p/{key}");
    Some((format!("{prefix}/v1"), prefix))
}

pub fn status() -> GatewayStatus {
    let config = crate::ledger::load_config();
    let port = PORT.load(Ordering::Relaxed);
    let running = RUNNING.load(Ordering::Relaxed);
    let (requests, tokens) = usage_today();
    GatewayStatus {
        running,
        port,
        openai_base: if running {
            format!("http://127.0.0.1:{port}/v1")
        } else {
            String::new()
        },
        anthropic_base: if running {
            format!("http://127.0.0.1:{port}")
        } else {
            String::new()
        },
        openai_upstream: config.gateway_openai_upstream.clone(),
        anthropic_upstream: config.gateway_anthropic_upstream.clone(),
        requests_today: requests,
        tokens_today: tokens,
        detail: if running {
            "网关运行中；Log Trace 启动的 CLI 会自动走项目专属地址。".into()
        } else if config.gateway_enabled {
            "配置已开启，但端口未监听；可在设置里重新启动。".into()
        } else {
            "未开启。开启后本机 Agent 的请求会在这里计量。".into()
        },
    }
}

fn usage_today() -> (usize, i64) {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let Ok(text) = std::fs::read_to_string(usage_file()) else {
        return (0, 0);
    };
    let mut requests = 0usize;
    let mut tokens = 0i64;
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if !v
            .get("timestamp")
            .and_then(|x| x.as_str())
            .map(|s| s.starts_with(&today))
            .unwrap_or(false)
        {
            continue;
        }
        requests += 1;
        tokens += v.get("input_tokens").and_then(|x| x.as_i64()).unwrap_or(0)
            + v.get("output_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
    }
    (requests, tokens)
}

fn record(project: &str, model: &str, input: i64, output: i64, agent: &str) {
    let entry = serde_json::json!({
        "timestamp": paths::now_iso(),
