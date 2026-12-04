use crate::usage;
use serde::Serialize;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::{Duration, Instant};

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
    pub estimated_today: usize,
    pub detail: String,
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
    let (requests, tokens, estimated) = usage::today();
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
        estimated_today: estimated,
        detail: if running {
            "网关运行中；Log Trace 启动的 CLI 会自动走项目专属地址。按项目累计的 Token 见项目页。".into()
        } else if config.gateway_enabled {
            "配置已开启，但端口未监听；可在设置里重新启动。".into()
        } else {
            "未开启。开启后本机 Agent 的请求会在这里计量。".into()
        },
    }
}

fn provider_of(upstream: &str) -> String {
    upstream
        .split("://")
        .nth(1)
        .unwrap_or(upstream)
        .split('/')
        .next()
        .unwrap_or(upstream)
        .to_string()
}

fn infer_agent(user_agent: &str) -> String {
    let ua = user_agent.to_lowercase();
    for (needle, name) in [
        ("claude", "Claude Code"),
        ("codex", "Codex"),
        ("copilot", "Copilot"),
        ("cursor", "Cursor"),
        ("trae", "Trae"),
        ("qoder", "Qoder"),
        ("continue", "Continue"),
        ("aider", "Aider"),
        ("cline", "Cline"),
    ] {
        if ua.contains(needle) {
            return name.to_string();
        }
    }
    "Gateway".to_string()
}

fn usage_from_value(value: &serde_json::Value) -> (i64, i64, bool) {
    let Some(usage) = value.get("usage") else {
        return (0, 0, false);
    };
    let input = usage
        .get("prompt_tokens")
        .or_else(|| usage.get("input_tokens"))
        .and_then(|x| x.as_i64());
    let output = usage
        .get("completion_tokens")
        .or_else(|| usage.get("output_tokens"))
        .and_then(|x| x.as_i64());
    if input.is_none() && output.is_none() {
        return (0, 0, false);
    }
    (input.unwrap_or(0), output.unwrap_or(0), true)
}

/// Parse usage out of a buffered SSE body. OpenAI-compatible providers put the
/// final usage in the last chunk; Anthropic splits it across `message_start`
/// (input) and `message_delta` (output). Taking the max of every observed value
/// covers both shapes, including cumulative deltas.
fn parse_sse_usage(bytes: &[u8]) -> (i64, i64, String, bool) {
    let text = String::from_utf8_lossy(bytes);
    let mut input = 0i64;
    let mut output = 0i64;
    let mut model = String::new();
    let mut found = false;
    for line in text.lines() {
        let Some(data) = line.trim_start().strip_prefix("data:") else {
            continue;
        };
        let data = data.trim();
        if data.is_empty() || data == "[DONE]" {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(data) else {
            continue;
        };
        let model_value = value
            .get("model")
            .or_else(|| value.get("message").and_then(|m| m.get("model")))
            .and_then(|x| x.as_str());
        if let Some(name) = model_value {
            if !name.is_empty() {
                model = name.to_string();
            }
        }
        let usage_value = value
            .get("usage")
            .cloned()
            .or_else(|| value.get("message").map(|m| m.get("usage").cloned().unwrap_or_default()));
        if let Some(usage_value) = usage_value {
            let (i, o, ok) = usage_from_value(&serde_json::json!({ "usage": usage_value }));
            if ok {
                found = true;
                input = input.max(i);
                output = output.max(o);
            }
        }
    }
    (input, output, model, found)
}

fn record(project: &str, model: &str, input: i64, output: i64, agent: &str) {
    let entry = serde_json::json!({
        "timestamp": paths::now_iso(),
        "project": project,
        "agent": agent,
        "model": model,
        "input_tokens": input,
        "output_tokens": output,
    });
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(usage_file())
    {
        use std::io::Write;
        let _ = writeln!(file, "{entry}");
    }
    // One compact ledger line keeps the usage visible in the workbench without
    // flooding the main entry list.
    let summary = format!("网关 {model} · {input}+{output} tok");
    let _ = crate::ledger::append_entry(&LedgerEntry {
        kind: "usage_event".into(),
        timestamp: paths::now_iso(),
        project: project.to_string(),
        agent: agent.to_string(),
        summary: summary.chars().take(80).collect(),
        source: "gateway".into(),
        ..Default::default()
    });
}

pub fn start(preferred: u16) -> Result<u16, String> {
    if RUNNING.load(Ordering::Relaxed) {
        return Ok(PORT.load(Ordering::Relaxed));
    }
    let mut last_err = String::new();
    for port in preferred..preferred.saturating_add(4) {
        match tiny_http::Server::http(("127.0.0.1", port)) {
            Ok(server) => {
                PORT.store(port, Ordering::Relaxed);
                RUNNING.store(true, Ordering::Relaxed);
                let server = std::sync::Arc::new(server);
                if let Ok(mut slot) = server_slot().lock() {
                    *slot = Some(server.clone());
                }
                std::thread::spawn(move || {
                    for request in server.incoming_requests() {
                        handle(request);
                    }
                    RUNNING.store(false, Ordering::Relaxed);
                });
                return Ok(port);
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("启动网关失败：{last_err}"))
}

pub fn stop() {
    RUNNING.store(false, Ordering::Relaxed);
    if let Ok(mut slot) = server_slot().lock() {
        if let Some(server) = slot.take() {
            server.unblock();
        }
    }
}

fn header(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn json_response(code: u16, value: serde_json::Value) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let body = value.to_string().into_bytes();
    let mut response = tiny_http::Response::from_data(body);
    response = response.with_status_code(tiny_http::StatusCode(code));
    let _ = response.add_header(tiny_http::Header::from_bytes(
        &b"content-type"[..],
        &b"application/json"[..],
    )
    .unwrap());
    response
}

fn handle(mut request: tiny_http::Request) {
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(&url).to_string();

    if path == "/logtrace/health" {
        let _ = request.respond(json_response(
            200,
            serde_json::json!({ "ok": true, "service": "logtrace-gateway" }),
        ));
        return;
    }

    let mut body = Vec::new();
    let _ = request.as_reader().read_to_end(&mut body);

    if path == "/logtrace/report" {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body) {
            let project = v.get("project").and_then(|x| x.as_str()).unwrap_or("未归属");
            let agent = v.get("agent").and_then(|x| x.as_str()).unwrap_or("Agent");
            let model = v.get("model").and_then(|x| x.as_str()).unwrap_or("unknown");
            record(
                project,
                model,
                v.get("input_tokens").and_then(|x| x.as_i64()).unwrap_or(0),
                v.get("output_tokens").and_then(|x| x.as_i64()).unwrap_or(0),
                agent,
            );
        }
        let _ = request.respond(json_response(200, serde_json::json!({ "ok": true })));
        return;
    }

    // /p/<project-slug>/v1/... gives per-project attribution without headers.
    let mut project = header(&request, "x-logtrace-project").unwrap_or_default();
    let mut forward_path = path.clone();
    if let Some(rest) = path.strip_prefix("/p/") {
        if let Some((id, tail)) = rest.split_once('/') {
            project = project_for(id).unwrap_or_else(|| "未归属".into());
            forward_path = format!("/{tail}");
        }
    }
    if !forward_path.starts_with("/v1/")
        && !forward_path.starts_with("/v1")
        && !forward_path.starts_with("/chat/")
    {
        let _ = request.respond(json_response(
            404,
            serde_json::json!({ "error": "not found", "path": forward_path }),
        ));
        return;
    }

    let config = crate::ledger::load_config();
    let is_anthropic = forward_path.starts_with("/v1/messages")
        || forward_path.starts_with("/v1/complete");
    let upstream = if is_anthropic {
        config.gateway_anthropic_upstream.trim_end_matches('/').to_string()
    } else {
        config.gateway_openai_upstream.trim_end_matches('/').to_string()
    };
    let target = format!("{upstream}{forward_path}");

    let client = match reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            let _ = request.respond(json_response(500, serde_json::json!({ "error": e.to_string() })));
            return;
        }
    };
    let method = match request.method().as_str() {
        "POST" => reqwest::Method::POST,
        "GET" => reqwest::Method::GET,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => reqwest::Method::POST,
    };
    let mut builder = client.request(method, &target);
    for (name, value) in [
        ("authorization", header(&request, "authorization")),
        ("x-api-key", header(&request, "x-api-key")),
        ("anthropic-version", header(&request, "anthropic-version")),
        ("content-type", header(&request, "content-type")),
        ("accept", header(&request, "accept")),
        ("user-agent", header(&request, "user-agent")),
        ("openai-organization", header(&request, "openai-organization")),
        ("openai-beta", header(&request, "openai-beta")),
    ] {
        if let Some(value) = value {
            builder = builder.header(name, value);
        }
    }
    if !body.is_empty() {
        builder = builder.body(body.clone());
    }
    let response = match builder.send() {
        Ok(response) => response,
        Err(e) => {
            let _ = request.respond(json_response(
                502,
                serde_json::json!({ "error": format!("upstream failed: {e}") }),
            ));
            return;
        }
    };
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let is_stream = content_type.contains("text/event-stream");
    let mut bytes = Vec::new();
    if let Err(e) = response.take(20 * 1024 * 1024).read_to_end(&mut bytes) {
        let _ = request.respond(json_response(
            502,
            serde_json::json!({ "error": format!("read upstream: {e}") }),
        ));
        return;
    }

    let mut model = "unknown".to_string();
    let mut input = 0i64;
    let mut output = 0i64;
    if !is_stream {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            model = v
                .get("model")
                .and_then(|x| x.as_str())
                .unwrap_or("unknown")
                .to_string();
            if let Some(usage) = v.get("usage") {
                input = usage
                    .get("prompt_tokens")
                    .or_else(|| usage.get("input_tokens"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
                output = usage
                    .get("completion_tokens")
                    .or_else(|| usage.get("output_tokens"))
                    .and_then(|x| x.as_i64())
                    .unwrap_or(0);
            }
        }
    }
    record(
        if project.is_empty() { "未归属" } else { &project },
        &model,
        input,
        output,
        "Gateway",
    );

    let mut response = tiny_http::Response::from_data(bytes);
    response = response.with_status_code(tiny_http::StatusCode(status));
    if let Ok(value) = tiny_http::Header::from_bytes(
        b"content-type".as_slice(),
        content_type.as_bytes(),
    ) {
        let _ = response.add_header(value);
    }
    let _ = request.respond(response);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_endpoint_responds() {
        let port = start(18987).expect("gateway start");
        let text = reqwest::blocking::get(format!("http://127.0.0.1:{port}/logtrace/health"))
            .expect("health request")
            .text()
            .expect("health text");
        assert!(text.contains("logtrace-gateway"), "{text}");
    }
}
