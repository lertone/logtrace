use crate::usage;
use serde::Serialize;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::time::{Duration, Instant};

static RUNNING: AtomicBool = AtomicBool::new(false);
static PORT: AtomicU16 = AtomicU16::new(0);

/// Random token required by `/logtrace/report`. It is generated once per
/// process from OS-seeded hashers and written to `~/.agent-ledger/gateway.token`
/// so local hook scripts (and Log Trace launched CLIs) can authenticate.
pub fn report_token() -> &'static str {
    static TOKEN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    TOKEN.get_or_init(|| {
        use std::hash::{BuildHasher, Hash, Hasher};
        let mut token = String::with_capacity(64);
        for round in 0..4u64 {
            let state = std::collections::hash_map::RandomState::new();
            let mut hasher = state.build_hasher();
            round.hash(&mut hasher);
            token.push_str(&format!("{:016x}", hasher.finish()));
        }
        token
    })
}

fn publish_report_token() {
    #[cfg(not(test))]
    {
        let path = crate::paths::ledger_home().join("gateway.token");
        let _ = std::fs::write(path, report_token());
    }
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

fn project_for(id: &str) -> Option<(String, String)> {
    let projects = crate::projects::load_projects();
    let mut matches = projects.iter().filter(|project| slug(&project.id) == id);
    if let Some(project) = matches.next() {
        return matches.next().is_none().then(|| (project.name.clone(), project.id.clone()));
    }
    let mut names = projects.iter().filter(|project| slug(&project.name) == id);
    let project = names.next()?;
    Some((project.name.clone(), if names.next().is_none() { project.id.clone() } else { String::new() }))
}

pub fn agent_env(project: &crate::models::Project) -> Option<(String, String)> {
    if !RUNNING.load(Ordering::Relaxed) {
        return None;
    }
    let port = PORT.load(Ordering::Relaxed);
    if port == 0 {
        return None;
    }
    let key = if project.id.trim().is_empty() {
        slug(&project.name)
    } else {
        slug(&project.id)
    };
    let prefix = format!("http://127.0.0.1:{port}/p/{key}");
    // When configs are already redirected, keep the provider-specific route so
    // Claude/Codex do not fall back to the default api.anthropic.com upstream.
    let hijack = crate::gateway_hijack::load_state();
    if hijack.enabled {
        let mut anthropic = String::new();
        if let Some(entry) = hijack
            .entries
            .iter()
            .find(|entry| entry.key.contains("ANTHROPIC") && !entry.slug.is_empty())
        {
            if let Some(suffix) = entry
                .injected
                .strip_prefix(&format!("http://127.0.0.1:{port}"))
            {
                anthropic = format!("{prefix}{suffix}");
            }
        }
        // The OpenAI side can have several providers (OpenRouter, Xiaoye,
        // OpenCode Zen). Leaving the env unset lets each client use its own
        // hijacked config instead of forcing one global upstream.
        return Some((String::new(), anthropic));
    }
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
            "网关运行中；Log Trace 启动的 CLI 会自动走项目专属地址，无需逐个 Agent 配置。按项目累计见「用量与耗时」页；IDE/桌面 Agent 不经过网关时用本地会话记录兜底。".into()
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

/// Returns (input, output, cache_read, cache_write, observed).
fn usage_from_value(value: &serde_json::Value) -> (i64, i64, i64, i64, bool) {
    let Some(usage) = value.get("usage") else {
        return (0, 0, 0, 0, false);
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
        return (0, 0, 0, 0, false);
    }
    let cache_read = usage
        .get("cache_read_input_tokens")
        .or_else(|| usage.get("cache_read_tokens"))
        .or_else(|| {
            usage
                .get("prompt_tokens_details")
                .and_then(|details| details.get("cached_tokens"))
        })
        .or_else(|| {
            usage
                .get("input_tokens_details")
                .and_then(|details| details.get("cached_tokens"))
        })
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    let cache_write = usage
        .get("cache_creation_input_tokens")
        .or_else(|| usage.get("cache_write_tokens"))
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    (
        input.unwrap_or(0),
        output.unwrap_or(0),
        cache_read,
        cache_write,
        true,
    )
}

/// Parse usage out of a buffered SSE body. OpenAI-compatible providers put the
/// final usage in the last chunk; Anthropic splits it across `message_start`
/// (input) and `message_delta` (output). Taking the max of every observed value
/// covers both shapes, including cumulative deltas.
fn parse_sse_usage(bytes: &[u8]) -> (i64, i64, i64, i64, String, bool) {
    let text = String::from_utf8_lossy(bytes);
    let mut input = 0i64;
    let mut output = 0i64;
    let mut cache_read = 0i64;
    let mut cache_write = 0i64;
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
        let response = value.get("response");
        let model_value = value
            .get("model")
            .or_else(|| value.get("message").and_then(|m| m.get("model")))
            .or_else(|| response.and_then(|r| r.get("model")))
            .and_then(|x| x.as_str());
        if let Some(name) = model_value {
            if !name.is_empty() {
                model = name.to_string();
            }
        }
        // OpenAI Chat Completions puts usage at the top level, Anthropic uses
        // `message.usage`, and the Responses API wraps it in `response.usage`.
        let usage_value = value
            .get("usage")
            .cloned()
            .or_else(|| value.get("message").map(|m| m.get("usage").cloned().unwrap_or_default()))
            .or_else(|| response.and_then(|r| r.get("usage")).cloned());
        if let Some(usage_value) = usage_value {
            let (i, o, cr, cw, ok) =
                usage_from_value(&serde_json::json!({ "usage": usage_value }));
            if ok {
                found = true;
                input = input.max(i);
                output = output.max(o);
                cache_read = cache_read.max(cr);
                cache_write = cache_write.max(cw);
            }
        }
    }
    (input, output, cache_read, cache_write, model, found)
}

/// 有些兼容网关在鉴权失败时仍返回 HTTP 200，只在 body 里放
/// `{"error":...}` 或 `{"code":"INVALID_API_KEY"}`。若照 200 记账，「用量与
/// 耗时」会把坏掉的 Key 显示成成功调用，因此这里把它降级为失败。
fn payload_error(value: &serde_json::Value) -> bool {
    match value.get("error") {
        Some(serde_json::Value::Null) | None => {}
        Some(_) => return true,
    }
    value.get("code").is_some()
        && value.get("usage").is_none()
        && value.get("choices").is_none()
        && value.get("content").is_none()
}

fn header_of(response: &reqwest::blocking::Response, name: &str) -> String {
    response
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

fn record_report(value: &serde_json::Value) {
    let project = value
        .get("project")
        .and_then(|x| x.as_str())
        .unwrap_or("未归属");
    let agent = value.get("agent").and_then(|x| x.as_str()).unwrap_or("Agent");
    let model = value.get("model").and_then(|x| x.as_str()).unwrap_or("unknown");
    let input = value.get("input_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
    let output = value.get("output_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
    let mut call = usage::new_call();
    call.project = project.to_string();
    call.agent = agent.to_string();
    call.model = model.to_string();
    call.provider = value
        .get("provider")
        .and_then(|x| x.as_str())
        .unwrap_or("report")
        .to_string();
    call.stream = value.get("stream").and_then(|x| x.as_bool()).unwrap_or(false);
    call.input_tokens = input;
    call.output_tokens = output;
    call.total_tokens = input + output;
    call.observed = true;
    call.status = 200;
    usage::append(&call);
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
                publish_report_token();
                let server = std::sync::Arc::new(server);
                if let Ok(mut slot) = server_slot().lock() {
                    *slot = Some(server.clone());
                }
                std::thread::spawn(move || {
                    for request in server.incoming_requests() {
                        // One thread per request: a long SSE stream must not
                        // block the next Agent's call.
                        std::thread::spawn(move || handle(request));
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

/// Forwards the upstream body to the client while keeping a bounded copy for
/// usage parsing, then records the call when the stream ends. Without this the
/// gateway buffers the whole response, so SSE clients see nothing until the
/// upstream finishes.
struct StreamTap<R> {
    inner: R,
    buffer: Vec<u8>,
    limit: usize,
    on_done: Option<Box<dyn FnOnce(Vec<u8>) + Send>>,
}

impl<R: Read> Read for StreamTap<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n == 0 {
            if let Some(on_done) = self.on_done.take() {
                on_done(std::mem::take(&mut self.buffer));
            }
        } else if self.buffer.len() < self.limit {
            let room = self.limit - self.buffer.len();
            self.buffer.extend_from_slice(&buf[..n.min(room)]);
        }
        Ok(n)
    }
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
        let supplied = header(&request, "x-logtrace-token")
            .or_else(|| query_param(&url, "token"));
        if supplied.as_deref() != Some(report_token()) {
            let _ = request.respond(json_response(
                403,
                serde_json::json!({ "error": "missing or invalid report token" }),
            ));
            return;
        }
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body) {
            record_report(&v);
        }
        let _ = request.respond(json_response(200, serde_json::json!({ "ok": true })));
        return;
    }

    // /p/<project-slug>/v1/... gives per-project attribution without headers.
    let mut project = header(&request, "x-logtrace-project").unwrap_or_default();
    let mut project_id = String::new();
    let mut forward_path = path.clone();
    if let Some(rest) = path.strip_prefix("/p/") {
        if let Some((id, tail)) = rest.split_once('/') {
            (project, project_id) = project_for(id).unwrap_or_default();
            forward_path = format!("/{tail}");
        }
    }
    // /u/<slug>/... carries the original provider path. Combining it with
    // /p/<project>/... keeps per-project attribution without collapsing every
    // provider into one global upstream.
    let routes = crate::gateway_hijack::routes();
    let mut routed_upstream: Option<String> = None;
    if let Some(rest) = forward_path.strip_prefix("/u/") {
        if let Some((route, tail)) = rest.split_once('/') {
            if let Some(origin) = routes.get(route) {
                routed_upstream = Some(origin.clone());
                forward_path = format!("/{tail}");
            }
        }
    }
    if routed_upstream.is_none()
        && !forward_path.starts_with("/v1/")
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
        || forward_path.starts_with("/v1/complete")
        || forward_path.ends_with("/messages")
        || forward_path.ends_with("/complete");
    let upstream = if let Some(origin) = routed_upstream {
        origin.trim_end_matches('/').to_string()
    } else if is_anthropic {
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
    let forwarded_headers: Vec<(String, String)> = [
        ("authorization", header(&request, "authorization")),
        ("x-api-key", header(&request, "x-api-key")),
        ("anthropic-version", header(&request, "anthropic-version")),
        ("content-type", header(&request, "content-type")),
        ("accept", header(&request, "accept")),
        ("user-agent", header(&request, "user-agent")),
        ("openai-organization", header(&request, "openai-organization")),
        ("openai-beta", header(&request, "openai-beta")),
    ]
    .into_iter()
    .filter_map(|(name, value)| value.map(|v| (name.to_string(), v)))
    .collect();
    let send = |payload: &[u8]| -> reqwest::Result<reqwest::blocking::Response> {
        let mut builder = client.request(method.clone(), &target);
        for (name, value) in &forwarded_headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        if !payload.is_empty() {
            builder = builder.body(payload.to_vec());
        }
        builder.send()
    };

    // OpenAI-compatible streams omit usage unless asked. Inject the flag when
    // the client did not set it; if the provider rejects the field (400), retry
    // once with the original body so the request never breaks.
    let mut payload = body.clone();
    let mut injected_usage_flag = false;
    if !is_anthropic && !body.is_empty() {
        if let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&body) {
            let streams = value
                .get("stream")
                .and_then(|x| x.as_bool())
                .unwrap_or(false);
            let already = value
                .get("stream_options")
                .and_then(|o| o.get("include_usage"))
                .and_then(|x| x.as_bool())
                .unwrap_or(false);
            if streams && !already {
                if let Some(object) = value.as_object_mut() {
                    let options = object
                        .entry("stream_options")
                        .or_insert_with(|| serde_json::json!({}));
                    if let Some(options) = options.as_object_mut() {
                        options.insert("include_usage".into(), serde_json::json!(true));
                        if let Ok(bytes) = serde_json::to_vec(&value) {
                            payload = bytes;
                            injected_usage_flag = true;
                        }
                    }
                }
            }
        }
    }

    let started = Instant::now();
    let mut response = match send(&payload) {
        Ok(response) => response,
        Err(e) => {
            let _ = request.respond(json_response(
                502,
                serde_json::json!({ "error": format!("upstream failed: {e}") }),
            ));
            return;
        }
    };
    if injected_usage_flag && response.status().as_u16() == 400 {
        if let Ok(retry) = send(&body) {
            response = retry;
        }
    }
    let status = response.status().as_u16();
    let provider_request_id = [
        "x-request-id",
        "request-id",
        "anthropic-request-id",
        "x-goog-request-id",
    ]
    .iter()
    .map(|name| header_of(&response, name))
    .find(|value| !value.is_empty())
    .unwrap_or_default();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let is_stream = content_type.contains("text/event-stream");
    let user_agent = header(&request, "user-agent").unwrap_or_default();
    let run_id = header(&request, "x-logtrace-run").unwrap_or_default();
    let todo_header = header(&request, "x-logtrace-todo").unwrap_or_default();
    let agent_header = header(&request, "x-logtrace-agent");
    let project_name = if project.is_empty() {
        "未归属".to_string()
    } else {
        project.clone()
    };
    let provider = provider_of(&upstream);
    let record = move |bytes: Vec<u8>| {
        let mut model = String::new();
        let mut input = 0i64;
        let mut output = 0i64;
        let mut cache_read = 0i64;
        let mut cache_write = 0i64;
        let mut observed = false;
        let mut status = status;
        if is_stream {
            let (i, o, cr, cw, m, found) = parse_sse_usage(&bytes);
            input = i;
            output = o;
            cache_read = cr;
            cache_write = cw;
            model = m;
            observed = found;
        } else if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            model = value
                .get("model")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string();
            let (i, o, cr, cw, found) = usage_from_value(&value);
            input = i;
            output = o;
            cache_read = cr;
            cache_write = cw;
            observed = found;
            if (200..300).contains(&status) && payload_error(&value) {
                status = 502;
            }
        }
        let mut call = usage::new_call();
        call.project = project_name;
        call.project_id = project_id;
        call.run_id = run_id;
        call.todo_id = todo_header;
        call.agent = agent_header
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| infer_agent(&user_agent));
        call.provider = provider;
        call.model = if model.is_empty() {
            "unknown".to_string()
        } else {
            model
        };
        call.stream = is_stream;
        call.input_tokens = input;
        call.output_tokens = output;
        call.cache_read_tokens = cache_read;
        call.cache_write_tokens = cache_write;
        call.total_tokens = input + output;
        call.observed = observed && (200..300).contains(&status);
        call.estimated = !call.observed && (200..300).contains(&status);
        call.provider_request_id = provider_request_id;
        call.status = status;
        call.latency_ms = started.elapsed().as_millis() as u64;
        usage::append(&call);
    };

    let tap = StreamTap {
        inner: response,
        buffer: Vec::new(),
        limit: 20 * 1024 * 1024,
        on_done: Some(Box::new(record)),
    };
    let mut headers = Vec::new();
    if let Ok(value) =
        tiny_http::Header::from_bytes(b"content-type".as_slice(), content_type.as_bytes())
    {
        headers.push(value);
    }
    let response = tiny_http::Response::new(
        tiny_http::StatusCode(status),
        headers,
        tap,
        None,
        None,
    );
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

    #[test]
    fn report_without_token_is_rejected() {
        let port = start(18988).expect("gateway start");
        let response = reqwest::blocking::Client::new()
            .post(format!("http://127.0.0.1:{port}/logtrace/report"))
            .header("content-type", "application/json")
            .body(r#"{"project":"forged"}"#)
            .send()
            .expect("report request");
        assert_eq!(response.status().as_u16(), 403);
    }

    #[test]
    fn upstream_error_body_is_not_counted_as_success() {
        let error = serde_json::json!({"code":"INVALID_API_KEY","message":"Invalid API key"});
        assert!(payload_error(&error));
        let ok = serde_json::json!({"choices":[{"message":{"content":"OK"}}],"usage":{"prompt_tokens":5,"completion_tokens":1}});
        assert!(!payload_error(&ok));
    }

    #[test]
    fn openai_stream_usage_is_read_from_final_chunk() {
        let body = br#"data: {"model":"gpt-4o","choices":[{"delta":{"content":"hi"}}]}
data: {"model":"gpt-4o","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":34}}

data: [DONE]
"#;
        let (input, output, _cache_read, _cache_write, model, found) = parse_sse_usage(body);
        assert!(found);
        assert_eq!(input, 120);
        assert_eq!(output, 34);
        assert_eq!(model, "gpt-4o");
    }

    #[test]
    fn anthropic_stream_usage_is_merged_across_events() {
        let body = br#"event: message_start
data: {"type":"message_start","message":{"model":"claude-sonnet-4","usage":{"input_tokens":900,"output_tokens":1}}}

event: message_delta
data: {"type":"message_delta","usage":{"output_tokens":210}}

"#;
        let (input, output, _cache_read, _cache_write, model, found) = parse_sse_usage(body);
        assert!(found);
        assert_eq!(input, 900);
        assert_eq!(output, 210);
        assert_eq!(model, "claude-sonnet-4");
    }

    #[test]
    fn responses_api_stream_usage_is_nested_under_response() {
        let body = br#"event: response.output_text.delta
data: {"type":"response.output_text.delta","delta":"hi"}

event: response.completed
data: {"type":"response.completed","response":{"model":"gpt-5.1","usage":{"input_tokens":36,"output_tokens":87}}}

"#;
        let (input, output, _cache_read, _cache_write, model, found) = parse_sse_usage(body);
        assert!(found);
        assert_eq!(input, 36);
        assert_eq!(output, 87);
        assert_eq!(model, "gpt-5.1");
    }

    #[test]
    fn agent_is_inferred_from_user_agent() {
        assert_eq!(infer_agent("claude-cli/1.0.0"), "Claude Code");
        assert_eq!(infer_agent("codex_cli_rs/0.9"), "Codex");
        assert_eq!(infer_agent("curl/8.4"), "Gateway");
    }
}
