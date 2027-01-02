//! Per-call token usage store.
//!
//! Every request that passes the local gateway becomes one line in
//! `~/.agent-ledger/llm-calls.jsonl`. Attribution is keyed by project, so a
//! handover between agents never breaks the running total; `agent` is only a
//! dimension used for breakdowns. Calls whose provider response carried no
//! usage are kept with `observed = false` instead of being dropped, so reports
//! can surface "unmetered" instead of silently under-reporting.

use crate::models::{AgentUsage, ProjectUsage, UsagePoint};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

pub const SCHEMA_VERSION: u32 = 1;

/// Keep snapshot reads bounded even if the file grows for years.
const TAIL_LIMIT: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LlmCall {
    #[serde(default)]
    pub schema_version: u32,
    #[serde(default)]
    pub call_id: String,
    #[serde(default)]
    pub timestamp: String,
    /// Canonical project name (folder name), the attribution key.
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub run_id: String,
    /// Agent dimension, inferred from user-agent or an explicit header.
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub stream: bool,
    #[serde(default)]
    pub input_tokens: i64,
    #[serde(default)]
    pub output_tokens: i64,
    #[serde(default)]
    pub total_tokens: i64,
    /// Provider returned a usage object.
    #[serde(default)]
    pub observed: bool,
    /// Recorded without provider usage; kept out of authoritative totals.
    #[serde(default)]
    pub estimated: bool,
    #[serde(default)]
    pub provider_request_id: String,
    #[serde(default)]
    pub status: u16,
    #[serde(default)]
    pub latency_ms: u64,
    #[serde(default)]
    pub todo_id: String,
    /// "gateway" (default) or "native" when merged from an Agent session log.
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub cache_read_tokens: i64,
    #[serde(default)]
    pub cache_write_tokens: i64,
}

pub fn calls_file() -> PathBuf {
    paths::ledger_home().join("llm-calls.jsonl")
}

fn ledger_cache(
) -> &'static std::sync::Mutex<Option<(std::time::Instant, crate::models::UsageLedger)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<Option<(std::time::Instant, crate::models::UsageLedger)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

/// 对话结束后立刻让下一次快照重算用量账本，而不是等 15 秒缓存过期。
pub fn invalidate_ledger_cache() {
    if let Ok(mut guard) = ledger_cache().lock() {
        *guard = None;
    }
}

/// 记录一次通过 Log Trace 对话页完成的回复用量。
///
/// 豆包 / MiniMax / iFlow / Cursor / Gemini 等 ACP CLI 的会话文件里没有可解析的
/// usage，但它们在 ACP 响应里上报了本轮 token；这里把它写进本地账本
/// （source = "chat"），让所有对话页的消耗都进入统一统计。
/// 已能从本地日志解析用量的 CLI（Claude / Codex / Copilot / OpenCode / WorkBuddy /
/// Qwen Code / Kimi Code / CodeBuddy Code / Qoder CLI / Trae CLI）跳过，避免重复计数。
pub fn record_chat_run(
    agent_id: &str,
    cwd: &str,
    session_id: &str,
    run_id: &str,
    model: &str,
    input: i64,
    output: i64,
) {
    if input <= 0 && output <= 0 {
        return;
    }
    if matches!(
        agent_id,
        "claude-code"
            | "codex"
            | "opencode"
            | "copilot-cli"
            | "workbuddy"
            | "workbuddy-ai"
            | "cindy"
            | "qwen-code"
            | "kimi-cli"
            | "codebuddy-code"
            | "qoder-cli"
            | "trae-cli"
    ) {
        return;
    }
    let known = crate::projects::load_projects();
    let (project, project_id) = match project_for_path(cwd, &known) {
        Some(item) => (item.name.clone(), item.id.clone()),
        None => {
            let fallback = std::path::Path::new(cwd)
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name.trim().to_string())
                .unwrap_or_default();
            (
                if fallback.is_empty() {
                    "未归属".to_string()
                } else {
                    fallback
                },
                String::new(),
            )
        }
    };
    let mut call = new_call();
    call.source = "chat".into();
    call.agent = crate::detection::agent_name(agent_id);
    call.provider = agent_id.to_string();
    call.model = if model.trim().is_empty() {
        "未记录模型".into()
    } else {
        model.trim().to_string()
    };
    call.project = project;
    call.project_id = project_id;
    call.run_id = if session_id.trim().is_empty() {
        run_id.to_string()
    } else {
        format!("{session_id}:{run_id}")
    };
    call.input_tokens = input;
    call.output_tokens = output;
    call.total_tokens = input + output;
    call.observed = true;
    call.estimated = false;
    append(&call);
    invalidate_ledger_cache();
}

fn next_call_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!(
        "{}-{:06}",
        chrono::Local::now().format("%Y%m%d%H%M%S%3f"),
        seq
    )
}

pub fn new_call() -> LlmCall {
    LlmCall {
        schema_version: SCHEMA_VERSION,
        call_id: next_call_id(),
        timestamp: paths::now_iso(),
        ..Default::default()
    }
}

pub fn append(call: &LlmCall) {
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(calls_file())
    else {
        return;
    };
    if let Ok(line) = serde_json::to_string(call) {
        let _ = writeln!(file, "{line}");
    }
}

/// Read the tail of the store. A partially cut first line fails to parse and
/// is skipped by `load_calls`, which is acceptable for an append-only log.
fn read_tail() -> String {
    let Ok(mut file) = File::open(calls_file()) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len > TAIL_LIMIT {
        let _ = file.seek(SeekFrom::Start(len - TAIL_LIMIT));
    }
    let mut text = String::new();
    let _ = file.read_to_string(&mut text);
    text
}

pub fn load_calls() -> Vec<LlmCall> {
    read_tail()
        .lines()
        .filter_map(|line| serde_json::from_str::<LlmCall>(line).ok())
        .collect()
}

/// Parsing the tail of `llm-calls.jsonl` on every snapshot is the single most
/// expensive read in the UI refresh path. Cache the parsed calls and invalidate
/// on file size/mtime change; the file is append-only.
fn load_calls_cached() -> Vec<LlmCall> {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<Option<(u64, u64, Vec<LlmCall>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    let (len, modified) = std::fs::metadata(calls_file())
        .map(|meta| {
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_micros() as u64)
                .unwrap_or(0);
            (meta.len(), modified)
        })
        .unwrap_or((0, 0));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_len, cached_modified, calls)) = guard.as_ref() {
            if *cached_len == len && *cached_modified == modified {
                return calls.clone();
            }
        }
    }
    let calls = load_calls();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((len, modified, calls.clone()));
    }
    calls
}

pub fn today() -> (usize, i64, usize) {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut requests = 0usize;
    let mut tokens = 0i64;
    let mut estimated = 0usize;
    for call in load_calls_cached() {
        if !call.timestamp.starts_with(&today) {
            continue;
        }
        requests += 1;
        tokens += call.total_tokens.max(call.input_tokens + call.output_tokens);
        if call.estimated {
            estimated += 1;
        }
    }
    (requests, tokens, estimated)
}

fn project_id_of(name: &str, known: &[(String, String)]) -> String {
    let mut matches = known
        .iter()
        .filter(|(project_name, _)| project_name == name)
        .map(|(_, id)| id.clone());
    match (matches.next(), matches.next()) {
        // Duplicate project names exist (two "new-chat" folders). Without a
        // path there is no safe way to pick one, so leave the id empty rather
        // than attributing the same usage to several cards.
        (Some(id), None) => id,
        _ => String::new(),
    }
}

fn normalize_path(raw: &str) -> String {
    raw.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// Native sessions only know their cwd. Resolve it to a registered project by
/// longest path prefix so a Codex/Claude session inside a project is attributed
/// to that project's canonical name and id, not to a colliding folder name.
fn project_for_path<'a>(
    cwd: &str,
    known: &'a [crate::models::Project],
) -> Option<&'a crate::models::Project> {
    let cwd_norm = normalize_path(cwd);
    if cwd_norm.is_empty() {
        return None;
    }
    known
        .iter()
        .filter(|project| {
            let base = normalize_path(&project.path);
            !base.is_empty()
                && (cwd_norm == base || cwd_norm.starts_with(&format!("{base}\\")))
        })
        .max_by_key(|project| normalize_path(&project.path).len())
}

pub fn summarize(calls: &[LlmCall]) -> Vec<ProjectUsage> {
    let known: Vec<(String, String)> = crate::projects::load_projects()
        .into_iter()
        .map(|p| (p.name, p.id))
        .collect();
    let mut map: HashMap<String, ProjectUsage> = HashMap::new();
    for call in calls {
        let project = if call.project.trim().is_empty() {
            "未归属".to_string()
        } else {
            call.project.clone()
        };
        let entry = map.entry(project.clone()).or_insert_with(|| ProjectUsage {
            project_id: if call.project_id.is_empty() {
                project_id_of(&project, &known)
            } else {
                call.project_id.clone()
            },
            project,
            ..Default::default()
        });
        let total = call.total_tokens.max(call.input_tokens + call.output_tokens);
        // 对话页里 CLI 上报的用量（source = "chat"）计入原生日志实测，而不是网关。
        let is_chat = call.source == "chat";
        entry.total_tokens += total;
        if is_chat {
            entry.native_tokens += total;
            entry.native_calls += 1;
        } else {
            entry.gateway_tokens += total;
        }
        entry.input_tokens += call.input_tokens;
        entry.output_tokens += call.output_tokens;
        entry.cache_read_tokens += call.cache_read_tokens;
        entry.cache_write_tokens += call.cache_write_tokens;
        entry.calls += 1;
        if call.estimated {
            entry.estimated_calls += 1;
        }
        if !call.observed && call.status < 400 {
            entry.unobserved_calls += 1;
        }
        if call.timestamp > entry.last_at {
            entry.last_at = call.timestamp.clone();
        }
        let agent = if call.agent.trim().is_empty() {
            "未知".to_string()
        } else {
            call.agent.clone()
        };
        if let Some(existing) = entry.agents.iter_mut().find(|a| a.agent == agent) {
            existing.tokens += total;
            if is_chat {
                existing.native_tokens += total;
            } else {
                existing.gateway_tokens += total;
            }
            existing.calls += 1;
        } else {
            entry.agents.push(AgentUsage {
                agent,
                tokens: total,
                gateway_tokens: if is_chat { 0 } else { total },
                native_tokens: if is_chat { total } else { 0 },
                calls: 1,
            });
        }
    }
    let mut out: Vec<ProjectUsage> = map.into_values().collect();
    for usage in &mut out {
        usage.agents.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    }
    out.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
    out
}

pub fn project_summaries() -> Vec<ProjectUsage> {
    let calls = load_calls_cached();
    let mut out = summarize(&calls);
    merge_native_usage(&mut out, None);
    attach_series(&mut out, &calls, 30);
    out
}

/// Usage report for the filter bar. `days` = 0 means all time; provider and
/// model are exact matches, empty means no filter. Native session tokens are
/// only merged when no provider/model filter is active, because session logs do
/// not carry those dimensions.
pub fn report(days: i64, provider: &str, model: &str) -> crate::models::UsageReport {
    let all = load_calls();
    let cutoff = if days > 0 {
        Some(
            (chrono::Local::now().date_naive() - chrono::Duration::days(days - 1))
                .format("%Y-%m-%d")
                .to_string(),
        )
    } else {
        None
    };
    let filter_provider = provider.trim().to_lowercase();
    let filter_model = model.trim().to_lowercase();
    let filtered: Vec<LlmCall> = all
        .iter()
        .filter(|call| {
            if let Some(min) = cutoff.as_deref() {
                if call.timestamp.get(0..10).map(|d| d < min).unwrap_or(false) {
                    return false;
                }
            }
            if !filter_provider.is_empty()
                && call.provider.to_lowercase() != filter_provider
            {
                return false;
            }
            if !filter_model.is_empty() && call.model.to_lowercase() != filter_model {
                return false;
            }
            true
        })
        .cloned()
        .collect();

    let mut providers: Vec<String> = Vec::new();
    let mut models: Vec<String> = Vec::new();
    for call in &all {
        if !call.provider.trim().is_empty() && !providers.contains(&call.provider) {
            providers.push(call.provider.clone());
        }
        if !call.model.trim().is_empty()
            && call.model != "unknown"
            && !models.contains(&call.model)
        {
            models.push(call.model.clone());
        }
    }
    providers.sort();
    models.sort();

    let mut projects = summarize(&filtered);
    if filter_provider.is_empty() && filter_model.is_empty() {
        merge_native_usage(&mut projects, cutoff.as_deref());
    }
    attach_series(&mut projects, &filtered, if days > 0 { days } else { 90 });
    crate::models::UsageReport {
        projects,
        providers,
        models,
    }
}

/// Fill in tokens from Agent session logs for project/agent pairs that the
/// gateway never saw. This is a fallback, not an addition: when the gateway
/// already counted the same agent in the same project we skip the session
/// total so the two sources cannot double count.
fn merge_native_usage(out: &mut Vec<ProjectUsage>, min_date: Option<&str>) {
    let sessions = crate::sessions::scan_fast();
    if sessions.is_empty() {
        return;
    }
    let mut gateway_keys: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    for usage in out.iter() {
        for agent in &usage.agents {
            if agent.gateway_tokens > 0 {
                gateway_keys.insert((usage.project.clone(), agent.agent.clone()));
            }
        }
    }
    let known = crate::projects::load_projects();
    let mut added = false;
    for session in sessions {
        if session.tokens <= 0 {
            continue;
        }
        if let Some(min) = min_date {
            if session
                .updated_at
                .get(0..10)
                .map(|date| date < min)
                .unwrap_or(false)
            {
                continue;
            }
        }
        // Prefer the registered project that owns this cwd. Falling back to the
        // folder's leaf name is only safe when no path match exists, because
        // duplicate names (e.g. two "new-chat" folders) would otherwise make
        // every same-named card claim the same session total.
        let (project, project_id) = match project_for_path(&session.cwd, &known) {
            Some(item) => (item.name.clone(), item.id.clone()),
            None => {
                let fallback = if !session.project.trim().is_empty() {
                    session.project.clone()
                } else if !session.cwd.trim().is_empty() {
                    std::path::Path::new(&session.cwd)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                (fallback, String::new())
            }
        };
        if project.is_empty() {
            continue;
        }
        let agent = if session.agent.trim().is_empty() {
            "未知".to_string()
        } else {
            session.agent.clone()
        };
        if gateway_keys.contains(&(project.clone(), agent.clone())) {
            continue;
        }
        let index = match out.iter().position(|usage| usage.project == project) {
            Some(index) => index,
            None => {
                out.push(ProjectUsage {
                    project: project.clone(),
                    project_id,
                    ..Default::default()
                });
                out.len() - 1
            }
        };
        let entry = &mut out[index];
        entry.total_tokens += session.tokens;
        entry.native_tokens += session.tokens;
        entry.native_calls += 1;
        if session.updated_at > entry.last_at {
            entry.last_at = session.updated_at.clone();
        }
        if let Some(existing) = entry.agents.iter_mut().find(|item| item.agent == agent) {
            existing.tokens += session.tokens;
            existing.native_tokens += session.tokens;
            existing.calls += 1;
        } else {
            entry.agents.push(AgentUsage {
                agent,
                tokens: session.tokens,
                calls: 1,
                gateway_tokens: 0,
                native_tokens: session.tokens,
            });
        }
        added = true;
    }
    if added {
        for usage in out.iter_mut() {
            usage.agents.sort_by(|a, b| b.tokens.cmp(&a.tokens));
        }
        out.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
    }
}

/// Newest calls first, for the usage page's attribution table. The UI needs to
/// answer "which model/agent spent these tokens", not just a project total.
pub fn recent_calls(limit: usize) -> Vec<LlmCall> {
    let mut calls = load_calls_cached();
    calls.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    calls.truncate(limit);
    calls
}

/// Token totals grouped by model/provider across every recorded call, so the
/// usage page can show which model actually spent the tokens.
pub fn model_summaries() -> Vec<crate::models::ModelUsage> {
    let mut map: HashMap<(String, String), crate::models::ModelUsage> = HashMap::new();
    for call in load_calls_cached() {
        let raw_model = call.model.trim();
        let model = if raw_model.is_empty() || raw_model == "unknown" {
            "未知模型".to_string()
        } else {
            raw_model.to_string()
        };
        let provider = call.provider.trim().to_string();
        let entry = map
            .entry((provider.clone(), model.clone()))
            .or_insert_with(|| crate::models::ModelUsage {
                model,
                provider,
                ..Default::default()
            });
        let total = call.total_tokens.max(call.input_tokens + call.output_tokens);
        entry.tokens += total;
        entry.input_tokens += call.input_tokens;
        entry.output_tokens += call.output_tokens;
        entry.cache_read_tokens += call.cache_read_tokens;
        entry.cache_write_tokens += call.cache_write_tokens;
        entry.calls += 1;
    }
    let mut out: Vec<_> = map.into_values().collect();
    out.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    out
}

/// Zero-filled daily token totals for the last `days` days (oldest first),
/// used by the usage page's token heatmap.
pub fn token_daily(days: i64) -> Vec<crate::models::UsagePoint> {
    use std::collections::BTreeMap;

    let days = days.clamp(1, 366);
    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(days - 1);
    let mut by_day: BTreeMap<String, (i64, usize)> = BTreeMap::new();
    for call in load_calls_cached() {
        let Some(date) = call.timestamp.get(0..10) else {
            continue;
        };
        let Ok(day) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
            continue;
        };
        if day < start || day > today {
            continue;
        }
        let total = call.total_tokens.max(call.input_tokens + call.output_tokens);
        let slot = by_day.entry(date.to_string()).or_insert((0, 0));
        slot.0 += total;
        slot.1 += 1;
    }
    let mut out = Vec::with_capacity(days as usize);
    let mut day = start;
    while day <= today {
        let key = day.format("%Y-%m-%d").to_string();
        let (tokens, calls) = by_day.get(&key).copied().unwrap_or((0, 0));
        out.push(crate::models::UsagePoint {
            date: key,
            tokens,
            calls,
        });
        day += chrono::Duration::days(1);
    }
    out
}

/// Token totals per todo, using the `x-logtrace-todo` attribution header the
/// launcher adds when it starts a supervised task. Requests without a todo id
/// stay in the project-level totals only.
pub fn task_summaries() -> Vec<crate::models::TaskUsage> {
    let mut map: HashMap<String, crate::models::TaskUsage> = HashMap::new();
    for call in load_calls_cached() {
        if call.todo_id.trim().is_empty() {
            continue;
        }
        let entry = map
            .entry(call.todo_id.clone())
            .or_insert_with(|| crate::models::TaskUsage {
                todo_id: call.todo_id.clone(),
                ..Default::default()
            });
        entry.tokens += call.total_tokens.max(call.input_tokens + call.output_tokens);
        entry.calls += 1;
        if call.timestamp > entry.last_at {
            entry.last_at = call.timestamp.clone();
        }
    }
    map.into_values().collect()
}

/// Attach a zero-filled daily series (oldest first) so the UI can draw a
/// compact usage-over-time chart without another command.
fn attach_series(out: &mut [ProjectUsage], calls: &[LlmCall], days: i64) {
    use std::collections::BTreeMap;

    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(days.saturating_sub(1));
    let mut per_project: HashMap<String, BTreeMap<String, (i64, usize)>> = HashMap::new();
    for call in calls {
        let Some(date) = call.timestamp.get(0..10) else {
            continue;
        };
        let Ok(day) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else {
            continue;
        };
        if day < start || day > today {
            continue;
        }
        let project = if call.project.trim().is_empty() {
            "未归属".to_string()
        } else {
            call.project.clone()
        };
        let total = call.total_tokens.max(call.input_tokens + call.output_tokens);
        let slot = per_project
            .entry(project)
            .or_default()
            .entry(date.to_string())
            .or_insert((0, 0));
        slot.0 += total;
        slot.1 += 1;
    }
    for usage in out.iter_mut() {
        let by_day = per_project.get(&usage.project);
        let mut series = Vec::with_capacity(days as usize);
        let mut day = start;
        while day <= today {
            let key = day.format("%Y-%m-%d").to_string();
            let (tokens, calls) = by_day
                .and_then(|map| map.get(&key))
                .copied()
                .unwrap_or((0, 0));
            series.push(UsagePoint {
                date: key,
                tokens,
                calls,
            });
            day += chrono::Duration::days(1);
        }
        usage.series = series;
    }
}

// ---------------------------------------------------------------------------
// 统一用量账本：网关实测 + 本地 CLI 日志实测 + 文本粗估 + 未计量会话
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct LedgerCall {
    timestamp: String,
    source: String,
    agent_id: String,
    agent: String,
    project: String,
    project_id: String,
    model: String,
    provider: String,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    tokens: i64,
    observed: bool,
    estimated: bool,
    calls: usize,
    latency_ms: i64,
    duration_ms: i64,
    session_id: String,
    /// 估算美元金额（0 = 模型无内置价格）。
    cost_usd: f64,
}

fn agent_id_for_name(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    if lower.is_empty() || lower == "未标注 agent" || lower == "gateway" {
        return String::new();
    }
    if lower.contains("claude") {
        return "claude-code".into();
    }
    if lower.contains("copilot") {
        return "copilot-cli".into();
    }
    if lower.contains("codex") {
        return "codex".into();
    }
    if lower.contains("opencode") {
        return "opencode".into();
    }
    if lower.contains("豆包") || lower.contains("doubao") {
        return "doubao".into();
    }
    if lower.contains("trae") {
        return "trae-cn".into();
    }
    if lower.contains("gemini") {
        return "gemini-cli".into();
    }
    if lower.contains("qwen") {
        return "qwen-code".into();
    }
    if lower.contains("kimi") {
        return "kimi-cli".into();
    }
    if lower.contains("cursor") {
        return "cursor".into();
    }
    if lower.contains("minimax") {
        return "minimax-code".into();
    }
    if lower.contains("iflow") {
        return "iflow".into();
    }
    if lower.contains("zcode") {
        return "zcode".into();
    }
    if lower.contains("workbuddy") {
        return "workbuddy".into();
    }
    if lower.contains("cindy") {
        return "cindy".into();
    }
    if lower.contains("qoder") {
        return "qoder-cli".into();
    }
    String::new()
}

fn display_agent(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("gateway") {
        "未标注 Agent".to_string()
    } else {
        trimmed.to_string()
    }
}

fn file_stamp(path: &std::path::Path) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let stamp = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    Some((stamp, meta.len()))
}

/// GitHub Copilot CLI 的 events.jsonl：每条 session.usage_record 是一次真实模型调用。
fn copilot_native_calls(
    path: &std::path::Path,
    session_id: &str,
    project: &str,
    project_id: &str,
) -> Vec<LedgerCall> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Entry = (u64, u64, Vec<LedgerCall>);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let Some((stamp, len)) = file_stamp(path) else {
        return Vec::new();
    };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, calls)) = map.get(path) {
            if *m == stamp && *l == len {
                return calls
                    .iter()
                    .cloned()
                    .map(|mut call| {
                        call.project = project.to_string();
                        call.project_id = project_id.to_string();
                        call
                    })
                    .collect();
            }
        }
    }
    let mut out = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        use std::io::BufRead;
        for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("\"session.usage_record\"") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(usage) = value.pointer("/data/usage") else {
                continue;
            };
            let pick = |key: &str| usage.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
            let input = pick("inputTokens");
            let output = pick("outputTokens");
            let cache_read = pick("cacheReadTokens");
            let cache_write = pick("cacheWriteTokens");
            let tokens = unified_tokens(input, output, cache_read, cache_write);
            if tokens <= 0 {
                continue;
            }
            let model = usage
                .get("model")
                .and_then(|v| v.as_str())
                .filter(|v| !v.trim().is_empty())
                .or_else(|| usage.get("modelDisplayName").and_then(|v| v.as_str()))
                .unwrap_or("未记录模型")
                .to_string();
            let provider = usage
                .pointer("/provider/label")
                .and_then(|v| v.as_str())
                .unwrap_or("GitHub Copilot")
                .to_string();
            let timestamp = value
                .get("timestamp")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            out.push(LedgerCall {
                timestamp,
                source: "native".into(),
                agent_id: "copilot-cli".into(),
                agent: "GitHub Copilot".into(),
                project: project.to_string(),
                project_id: project_id.to_string(),
                cost_usd: estimate_cost(&model, input, output, cache_read, cache_write),
                model,
                provider,
                input,
                output,
                cache_read,
                cache_write,
                tokens,
                observed: true,
                estimated: false,
                calls: 1,
                latency_ms: 0,
                duration_ms: pick("duration"),
                session_id: session_id.to_string(),
            });
        }
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, out.clone()));
    }
    out
}

/// Claude Code 及其同源 CLI（Cindy/豆包等写入 ~/.claude/projects 的日志）：
/// 按 message.id 去重，每条 assistant 消息的 usage 就是一次真实调用。
fn claude_native_calls(
    path: &std::path::Path,
    session_id: &str,
    agent: &str,
    project: &str,
    project_id: &str,
) -> Vec<LedgerCall> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    type Entry = (u64, u64, Vec<LedgerCall>);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let Some((stamp, len)) = file_stamp(path) else {
        return Vec::new();
    };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, calls)) = map.get(path) {
            if *m == stamp && *l == len {
                return calls
                    .iter()
                    .cloned()
                    .map(|mut call| {
                        call.project = project.to_string();
                        call.project_id = project_id.to_string();
                        call
                    })
                    .collect();
            }
        }
    }
    let mut ordered: Vec<LedgerCall> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    if let Ok(file) = std::fs::File::open(path) {
        use std::io::BufRead;
        for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("\"usage\"") || !line.contains("\"assistant\"") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            if value.get("type").and_then(|v| v.as_str()) != Some("assistant") {
                continue;
            }
            let Some(usage) = value.pointer("/message/usage") else {
                continue;
            };
            let pick = |key: &str| usage.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
            let input = pick("input_tokens");
            let output = pick("output_tokens");
            let cache_write = pick("cache_creation_input_tokens");
            let cache_read = pick("cache_read_input_tokens");
            // 统一口径：总量 = 输入 + 输出 + 缓存读 + 缓存写（与 Codex 一致）。
            let tokens = unified_tokens(input, output, cache_read, cache_write);
            if tokens <= 0 {
                continue;
            }
            let model = value
                .pointer("/message/model")
                .and_then(|v| v.as_str())
                .unwrap_or("未记录模型")
                .to_string();
            let timestamp = value
                .get("timestamp")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let call = LedgerCall {
                timestamp,
                source: "native".into(),
                agent_id: String::new(),
                agent: agent.to_string(),
                project: project.to_string(),
                project_id: project_id.to_string(),
                cost_usd: estimate_cost(&model, input, output, cache_read, cache_write),
                model,
                provider: agent.to_string(),
                input,
                output,
                cache_read,
                cache_write,
                tokens,
                observed: true,
                estimated: false,
                calls: 1,
                latency_ms: 0,
                duration_ms: 0,
                session_id: session_id.to_string(),
            };
            let key = value
                .pointer("/message/id")
                .and_then(|v| v.as_str())
                .map(|v| v.to_string())
                .unwrap_or_else(|| format!("anon-{}", ordered.len()));
            if let Some(pos) = index.get(&key).copied() {
                ordered[pos] = call;
            } else {
                index.insert(key, ordered.len());
                ordered.push(call);
            }
        }
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, ordered.clone()));
    }
    ordered
}

fn ms_epoch_to_iso(ms: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ms)
        .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
fn native_ledger_call(
    timestamp: String,
    agent_id: &str,
    agent: &str,
    project: &str,
    project_id: &str,
    model: String,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    tokens: i64,
    session_id: &str,
) -> LedgerCall {
    let cost_usd = estimate_cost(&model, input, output, cache_read, cache_write);
    LedgerCall {
        timestamp,
        source: "native".into(),
        agent_id: agent_id.to_string(),
        agent: agent.to_string(),
        project: project.to_string(),
        project_id: project_id.to_string(),
        model,
        provider: agent.to_string(),
        input,
        output,
        cache_read,
        cache_write,
        tokens,
        observed: true,
        estimated: false,
        calls: 1,
        latency_ms: 0,
        duration_ms: 0,
        session_id: session_id.to_string(),
        cost_usd,
    }
}

/// Qwen Code 把每次模型调用写到 `~/.qwen/usage/token-usage-YYYY-MM.jsonl`：
/// 每条记录带 sessionId / model / inputTokens / outputTokens / timestamp，
/// 这里按会话归组，交给账本挂到对应会话与项目上。
fn qwen_native_calls() -> HashMap<String, Vec<LedgerCall>> {
    let mut out: HashMap<String, Vec<LedgerCall>> = HashMap::new();
    let dir = paths::home().join(".qwen").join("usage");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return out;
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("jsonl"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        for line in text.lines() {
            if !line.contains("inputTokens") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            let pick = |key: &str| value.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
            let input = pick("inputTokens");
            let output = pick("outputTokens");
            let cache_read = pick("cachedTokens");
            let tokens = pick("totalTokens").max(input + output);
            if tokens <= 0 {
                continue;
            }
            let session_id = value
                .get("sessionId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let timestamp = value
                .get("timestamp")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let model = value
                .get("model")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("未记录模型")
                .to_string();
            let call = native_ledger_call(
                timestamp,
                "qwen-code",
                "Qwen Code",
                "",
                "",
                model,
                input,
                output,
                cache_read,
                0,
                tokens,
                &session_id,
            );
            out.entry(session_id).or_default().push(call);
        }
    }
    out
}

/// Kimi Code 在 `wire.jsonl` 里以 `usage.record` 记录每次模型调用
/// （inputOther / output / inputCacheRead / inputCacheCreation）。
fn kimi_native_calls(
    path: &std::path::Path,
    session_id: &str,
    agent: &str,
    project: &str,
    project_id: &str,
) -> Vec<LedgerCall> {
    type Entry = (u64, u64, Vec<LedgerCall>);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let Some((stamp, len)) = file_stamp(path) else {
        return Vec::new();
    };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, calls)) = map.get(path) {
            if *m == stamp && *l == len {
                return calls
                    .iter()
                    .cloned()
                    .map(|mut call| {
                        call.agent = agent.to_string();
                        call.project = project.to_string();
                        call.project_id = project_id.to_string();
                        call.session_id = session_id.to_string();
                        call
                    })
                    .collect();
            }
        }
    }
    let mut calls: Vec<LedgerCall> = Vec::new();
    if let Ok(file) = File::open(path) {
        use std::io::BufRead;
        for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("usage.record") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            if value.get("type").and_then(|v| v.as_str()) != Some("usage.record") {
                continue;
            }
            let Some(usage) = value.get("usage") else {
                continue;
            };
            let pick = |key: &str| usage.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
            let input = pick("inputOther");
            let output = pick("output");
            let cache_write = pick("inputCacheCreation");
            let cache_read = pick("inputCacheRead");
            let tokens = unified_tokens(input, output, cache_read, cache_write);
            if tokens <= 0 {
                continue;
            }
            let model = value
                .get("model")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("未记录模型")
                .to_string();
            let timestamp = value
                .get("time")
                .and_then(|v| v.as_i64())
                .map(ms_epoch_to_iso)
                .unwrap_or_default();
            calls.push(native_ledger_call(
                timestamp,
                "kimi-cli",
                agent,
                project,
                project_id,
                model,
                input,
                output,
                cache_read,
                cache_write,
                tokens,
                session_id,
            ));
        }
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, calls.clone()));
    }
    calls
}

/// CodeBuddy Code 把每次模型请求的用量写在 `providerData.rawUsage`
/// （prompt_tokens / completion_tokens / prompt_cache_hit_tokens），同一 messageId
/// 的多条分片记录只算一次。
fn codebuddy_native_calls(
    path: &std::path::Path,
    session_id: &str,
    agent: &str,
    project: &str,
    project_id: &str,
) -> Vec<LedgerCall> {
    type Entry = (u64, u64, Vec<LedgerCall>);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let Some((stamp, len)) = file_stamp(path) else {
        return Vec::new();
    };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, calls)) = map.get(path) {
            if *m == stamp && *l == len {
                return calls
                    .iter()
                    .cloned()
                    .map(|mut call| {
                        call.agent = agent.to_string();
                        call.project = project.to_string();
                        call.project_id = project_id.to_string();
                        call.session_id = session_id.to_string();
                        call
                    })
                    .collect();
            }
        }
    }
    let mut ordered: Vec<LedgerCall> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    if let Ok(file) = File::open(path) {
        use std::io::BufRead;
        for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
            if !line.contains("rawUsage") {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(provider) = value.get("providerData") else {
                continue;
            };
            let Some(raw) = provider.get("rawUsage") else {
                continue;
            };
            let pick = |key: &str| raw.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
            let input = pick("prompt_tokens");
            let output = pick("completion_tokens");
            let cache_read = pick("prompt_cache_hit_tokens");
            let cache_write = pick("prompt_cache_write_tokens");
            let tokens = pick("total_tokens").max(input + output);
            if tokens <= 0 {
                continue;
            }
            let model = provider
                .get("model")
                .or_else(|| provider.get("requestModelName"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("未记录模型")
                .to_string();
            let timestamp = value
                .get("timestamp")
                .and_then(|v| {
                    v.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| v.as_i64().map(ms_epoch_to_iso))
                })
                .unwrap_or_default();
            let call = native_ledger_call(
                timestamp,
                "codebuddy-code",
                agent,
                project,
                project_id,
                model,
                input,
                output,
                cache_read,
                cache_write,
                tokens,
                session_id,
            );
            let key = provider
                .get("messageId")
                .or_else(|| provider.get("conversationRequestId"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("anon-{}", ordered.len()));
            if let Some(pos) = index.get(&key).copied() {
                ordered[pos] = call;
            } else {
                index.insert(key, ordered.len());
                ordered.push(call);
            }
        }
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, ordered.clone()));
    }
    ordered
}

fn estimate_text_tokens(text: &str) -> i64 {
    let mut cjk = 0f64;
    let mut other = 0f64;
    for ch in text.chars() {
        let code = ch as u32;
        if (0x4E00..=0x9FFF).contains(&code)
            || (0x3000..=0x303F).contains(&code)
            || (0xFF00..=0xFFEF).contains(&code)
        {
            cjk += 1.0;
        } else if !ch.is_whitespace() {
            other += 1.0;
        }
    }
    (cjk * 0.75 + other * 0.28).ceil() as i64
}

/// 没有原生 usage 记录的 JSONL 会话：按可见正文粗估（不含上下文重发）。
fn estimate_session_calls(session: &crate::models::AgentSession) -> Option<(i64, i64, usize)> {
    use std::sync::{Mutex, OnceLock};
    type Entry = (u64, u64, Option<(i64, i64, usize)>);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let path = std::path::Path::new(&session.source);
    if session.source.is_empty() || !path.is_file() {
        return None;
    }
    let Some((stamp, len)) = file_stamp(path) else {
        return None;
    };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, value)) = map.get(path) {
            if *m == stamp && *l == len {
                return *value;
            }
        }
    }
    let messages = crate::sessions::read_messages(session, 80);
    let mut input = 0i64;
    let mut output = 0i64;
    for message in &messages {
        let tokens = estimate_text_tokens(&message.text);
        if message.role == "user" {
            input += tokens;
        } else {
            output += tokens;
        }
    }
    let value = if messages.is_empty() || input + output <= 0 {
        None
    } else {
        Some((input, output, messages.len()))
    };
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, value));
    }
    value
}

fn ledger_date_key(timestamp: &str) -> String {
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(timestamp) {
        return dt
            .with_timezone(&chrono::Local)
            .format("%Y-%m-%d")
            .to_string();
    }
    let head: String = timestamp.chars().take(10).collect();
    if head.len() == 10 && head.chars().nth(4) == Some('-') && head.chars().nth(7) == Some('-') {
        head
    } else {
        String::new()
    }
}

/// 统一的 Token 口径（用于展示总量）：输入 + 输出 + 缓存读 + 缓存写。
///
/// 0.14.0 之前 Claude 的 `claude_native_calls` 用 `input + output + cache_write`
/// 作为总量，不含缓存读；而 Codex 的 `total_tokens` 含缓存读。两者对比时会
/// 出现「同一次调用 Codex 数字更大」的错觉。这里把口径统一为包含缓存读，
/// 并且在各明细行里仍然保留 input/output/cacheRead/cacheWrite 四项拆分。
pub(crate) fn unified_tokens(input: i64, output: i64, cache_read: i64, cache_write: i64) -> i64 {
    input + output + cache_read + cache_write
}

/// 每 100 万 token 的美元单价（输入 / 输出 / 缓存读 / 缓存写）。
struct ModelPrice {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
}

/// 内置模型价格表（USD / 1M tokens），用于在没有用户自定义价格时估算金额。
/// 只覆盖常见模型，匹配不到时返回 None，不瞎猜。
fn model_price(model: &str) -> Option<ModelPrice> {
    let m = model.trim().to_lowercase();
    if m.is_empty() || m == "未记录模型" || m == "unknown" {
        return None;
    }
    // 按最长前缀匹配，避免 gpt-4o-mini 被 gpt-4o 先命中。
    const TABLE: &[(&str, f64, f64, f64, f64)] = &[
        ("claude-opus-4", 15.0, 75.0, 1.5, 18.75),
        ("claude-sonnet-4", 3.0, 15.0, 0.3, 3.75),
        ("claude-haiku-4", 1.0, 5.0, 0.1, 1.25),
        ("claude-3-7-sonnet", 3.0, 15.0, 0.3, 3.75),
        ("claude-3-5-sonnet", 3.0, 15.0, 0.3, 3.75),
        ("claude-3-5-haiku", 0.8, 4.0, 0.08, 1.0),
        ("claude-3-opus", 15.0, 75.0, 1.5, 18.75),
        ("gpt-4o-mini", 0.15, 0.6, 0.075, 0.0),
        ("gpt-4o", 2.5, 10.0, 1.25, 0.0),
        ("gpt-4.1-mini", 0.4, 1.6, 0.1, 0.0),
        ("gpt-4.1", 2.0, 8.0, 0.5, 0.0),
        ("o4-mini", 1.1, 4.4, 0.275, 0.0),
        ("o3-mini", 1.1, 4.4, 0.55, 0.0),
        ("o3", 2.0, 8.0, 0.5, 0.0),
        ("deepseek-chat", 0.27, 1.1, 0.07, 0.0),
        ("deepseek-reasoner", 0.55, 2.19, 0.14, 0.0),
        ("gemini-2.5-pro", 1.25, 10.0, 0.31, 0.0),
        ("gemini-2.5-flash", 0.3, 2.5, 0.075, 0.0),
        ("gemini-2.0-flash", 0.1, 0.4, 0.025, 0.0),
        ("qwen-max", 1.6, 6.4, 0.0, 0.0),
        ("qwen-plus", 0.4, 1.2, 0.0, 0.0),
        ("kimi-k2", 0.6, 2.5, 0.15, 0.0),
        ("glm-4.5", 0.6, 2.2, 0.11, 0.0),
        ("glm-4.6", 0.6, 2.2, 0.11, 0.0),
    ];
    let mut best: Option<(&str, f64, f64, f64, f64)> = None;
    for &(prefix, input, output, cache_read, cache_write) in TABLE {
        if m.starts_with(prefix) {
            if best.map(|b| prefix.len() > b.0.len()).unwrap_or(true) {
                best = Some((prefix, input, output, cache_read, cache_write));
            }
        }
    }
    best.map(|(_, input, output, cache_read, cache_write)| ModelPrice {
        input,
        output,
        cache_read,
        cache_write,
    })
}

/// 估算一次调用的美元金额。模型没有内置价格时返回 0（不估算）。
pub(crate) fn estimate_cost(
    model: &str,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
) -> f64 {
    let Some(price) = model_price(model) else {
        return 0.0;
    };
    let per_million = 1_000_000.0;
    (input as f64 * price.input
        + output as f64 * price.output
        + cache_read as f64 * price.cache_read
        + cache_write as f64 * price.cache_write)
        / per_million
}

/// 会话日志里去掉缓存读与网关记录的近似匹配键：
/// (agent 显示名, 时间窗口(10 秒), 输入 token, 输出 token)。
/// 用来识别「同一次调用既被网关记了一笔、又被本地日志解析了一遍」。
fn dedup_key(agent: &str, timestamp: &str, input: i64, output: i64) -> Option<(String, i64, i64, i64)> {
    let agent = agent.trim().to_lowercase();
    if agent.is_empty() || (input <= 0 && output <= 0) {
        return None;
    }
    let dt = chrono::DateTime::parse_from_rfc3339(timestamp).ok()?;
    let bucket = dt.timestamp() / 10;
    Some((agent, bucket, input, output))
}

fn push_source_unique(list: &mut Vec<String>, value: &str) {
    if !value.is_empty() && !list.iter().any(|item| item == value) {
        list.push(value.to_string());
    }
}

/// 生成统一用量账本；15 秒内复用上次结果，避免手机轮询快照时重复解析日志。
pub fn ledger() -> crate::models::UsageLedger {
    use crate::models::*;
    use std::collections::{BTreeMap, HashMap};

    let cache = ledger_cache();
    if let Ok(guard) = cache.lock() {
        if let Some((at, value)) = guard.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(15) {
                return value.clone();
            }
        }
    }

    let mut all_calls: Vec<LedgerCall> = Vec::new();
    // 0.14.1：记录网关/对话页已记过的调用签名，用来识别「同一次调用既被网关
    // 记了一笔、又被本地 CLI 日志解析了一遍」的重复。Claude Code 经
    // 127.0.0.1:8787 调用时，两条路径都会写 usage，以前 6 次会显示成 8 次。
    let mut gateway_seen: std::collections::HashSet<(String, i64, i64, i64)> =
        std::collections::HashSet::new();
    // 网关调用没有带 /p/<project> 前缀时会被记成「未归属」。用本地会话日志解析
    // 出的同一笔调用（同 agent、同 10 秒窗口、同 input/output）反推它属于哪个
    // 项目，再回填到网关记录里（B06）。
    let mut native_attribution: std::collections::HashMap<(String, i64, i64, i64), (String, String)> =
        std::collections::HashMap::new();
    // 未归属网关记录在 all_calls 中的下标，key 为调用签名。
    let mut unattributed_index: std::collections::HashMap<(String, i64, i64, i64), usize> =
        std::collections::HashMap::new();
    // 1) 网关实测（llm-calls.jsonl）与对话页里 CLI 上报的用量（source = "chat"）。
    for call in load_calls_cached() {
        let is_chat = call.source == "chat";
        let agent = display_agent(&call.agent);
        let model = if call.model.trim().is_empty() || call.model == "unknown" {
            "未记录模型".to_string()
        } else {
            call.model.clone()
        };
        let tokens = call.total_tokens.max(unified_tokens(
            call.input_tokens,
            call.output_tokens,
            call.cache_read_tokens,
            call.cache_write_tokens,
        ));
        let observed = call.observed && !call.estimated;
        let agent_id = if is_chat && !call.provider.trim().is_empty() {
            call.provider.clone()
        } else {
            agent_id_for_name(&agent)
        };
        if let Some(key) = dedup_key(&agent, &call.timestamp, call.input_tokens, call.output_tokens)
        {
            gateway_seen.insert(key.clone());
            // 只记录「未归属」的网关记录位置，等本地日志解析出项目后回填。
            if call.project.trim().is_empty() || call.project == "未归属" {
                unattributed_index.insert(key, all_calls.len());
            }
        }
        let cost_usd = estimate_cost(
            &model,
            call.input_tokens,
            call.output_tokens,
            call.cache_read_tokens,
            call.cache_write_tokens,
        );
        all_calls.push(LedgerCall {
            timestamp: call.timestamp.clone(),
            // 对话页实测与本地 CLI 日志同属「实测」，不再单独新增来源类型。
            source: if is_chat { "native".into() } else { "gateway".into() },
            agent_id,
            agent,
            project: if call.project.trim().is_empty() {
                "未归属".to_string()
            } else {
                call.project.clone()
            },
            project_id: call.project_id.clone(),
            model,
            provider: call.provider.clone(),
            input: call.input_tokens,
            output: call.output_tokens,
            cache_read: call.cache_read_tokens,
            cache_write: call.cache_write_tokens,
            tokens,
            observed,
            estimated: !observed,
            calls: 1,
            latency_ms: call.latency_ms as i64,
            duration_ms: 0,
            session_id: if is_chat { call.run_id.clone() } else { String::new() },
            cost_usd,
        });
    }

    // 2) 本地 CLI 会话日志：有 usage 记录按真实调用拆开，没有就按正文粗估或标未计量。
    let known = crate::projects::load_projects();
    let minutes_by_source: HashMap<String, i64> = crate::sessions::work_spans_cached()
        .into_iter()
        .map(|span| (normalize_path(&span.source), span.minutes))
        .collect();
    let sessions = crate::sessions::scan_fast();
    let mut session_rows: Vec<UsageSessionRow> = Vec::new();
    // Qwen Code 的用量记在全局 token-usage 文件里，按 sessionId 挂回会话行。
    let mut qwen_calls = qwen_native_calls();
    for session in &sessions {
        let (project, project_id) = match project_for_path(&session.cwd, &known) {
            Some(item) => (item.name.clone(), item.id.clone()),
            None => {
                let fallback = if !session.project.trim().is_empty() {
                    session.project.clone()
                } else if !session.cwd.trim().is_empty() {
                    std::path::Path::new(&session.cwd)
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                (fallback, String::new())
            }
        };
        if project.is_empty() {
            continue;
        }
        let source = session.source.to_lowercase().replace('/', "\\");
        let ext = std::path::Path::new(&session.source)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let mut calls: Vec<LedgerCall> = Vec::new();
        if session.agent_id == "copilot-cli" && ext == "jsonl" {
            calls = copilot_native_calls(
                std::path::Path::new(&session.source),
                &session.id,
                &project,
                &project_id,
            );
        } else if ext == "jsonl"
            && (session.agent_id == "claude-code"
                || session.agent_id == "qoder-cli"
                || source.contains("\\.claude\\projects\\"))
        {
            calls = claude_native_calls(
                std::path::Path::new(&session.source),
                &session.id,
                &session.agent,
                &project,
                &project_id,
            );
        } else if ext == "jsonl" && session.agent_id == "kimi-cli" {
            calls = kimi_native_calls(
                std::path::Path::new(&session.source),
                &session.id,
                &session.agent,
                &project,
                &project_id,
            );
        } else if ext == "jsonl" && session.agent_id == "codebuddy-code" {
            calls = codebuddy_native_calls(
                std::path::Path::new(&session.source),
                &session.id,
                &session.agent,
                &project,
                &project_id,
            );
        }
        if calls.is_empty() && session.agent_id == "qwen-code" {
            if let Some(mut list) = qwen_calls.remove(&session.id) {
                for call in &mut list {
                    call.agent = session.agent.clone();
                    call.project = project.clone();
                    call.project_id = project_id.clone();
                    call.session_id = session.id.clone();
                }
                calls = list;
            }
        }
        // 规范化 Agent 字段，再做网关去重：同一次调用如果网关已经记过
        // （同 agent、同 10 秒窗口、同 input/output），本地日志里的这一条丢掉。
        for call in &mut calls {
            if call.agent_id.is_empty() {
                call.agent_id = session.agent_id.clone();
            }
            if call.agent.trim().is_empty() || call.agent == "未标注 Agent" {
                call.agent = session.agent.clone();
            }
        }
        let had_native_calls = !calls.is_empty();
        if !gateway_seen.is_empty() {
            // 记录「本地日志里这笔调用属于哪个项目」，用来给未归属的网关记录回填。
            for call in &calls {
                if let Some(key) = dedup_key(&call.agent, &call.timestamp, call.input, call.output)
                {
                    if unattributed_index.contains_key(&key) {
                        native_attribution
                            .insert(key, (project.clone(), project_id.clone()));
                    }
                }
            }
            calls.retain(|call| {
                match dedup_key(&call.agent, &call.timestamp, call.input, call.output) {
                    Some(key) => !gateway_seen.contains(&key),
                    None => true,
                }
            });
        }
        // 去重把本会话的调用全部消掉时，说明这些调用都已经被网关记过，
        // 不能再走 session.tokens 的兜底把同一笔用量加回来。
        let all_deduped = had_native_calls && calls.is_empty();
        if calls.is_empty() && !all_deduped && session.tokens > 0 {
            calls.push(LedgerCall {
                timestamp: session.updated_at.clone(),
                source: "native".into(),
                agent_id: session.agent_id.clone(),
                agent: session.agent.clone(),
                project: project.clone(),
                project_id: project_id.clone(),
                model: "未记录模型".into(),
                provider: session.agent.clone(),
                input: 0,
                output: 0,
                cache_read: 0,
                cache_write: 0,
                tokens: session.tokens,
                observed: true,
                estimated: false,
                calls: 1,
                latency_ms: 0,
                duration_ms: 0,
                session_id: session.id.clone(),
                cost_usd: 0.0,
            });
        }
        // 没有原生 usage 的本地 JSONL 会话：按可见正文粗估；ACP/IDE 云端会话无法估算。
        if calls.is_empty()
            && ext == "jsonl"
            && !crate::commands::is_acp_agent(&session.agent_id)
            && !matches!(session.agent_id.as_str(), "trae-cn" | "trae")
        {
            if let Some((input, output, count)) = estimate_session_calls(session) {
                calls.push(LedgerCall {
                    timestamp: session.updated_at.clone(),
                    source: "estimate".into(),
                    agent_id: session.agent_id.clone(),
                    agent: session.agent.clone(),
                    project: project.clone(),
                    project_id: project_id.clone(),
                    model: "未记录模型".into(),
                    provider: session.agent.clone(),
                    input,
                    output,
                    cache_read: 0,
                    cache_write: 0,
                    tokens: input + output,
                    observed: false,
                    estimated: true,
                    calls: count.max(1),
                    latency_ms: 0,
                    duration_ms: 0,
                    session_id: session.id.clone(),
                    cost_usd: 0.0,
                });
            }
        }
        let tokens: i64 = calls.iter().map(|c| c.tokens).sum();
        let input: i64 = calls.iter().map(|c| c.input).sum();
        let output: i64 = calls.iter().map(|c| c.output).sum();
        let cache_read: i64 = calls.iter().map(|c| c.cache_read).sum();
        let cache_write: i64 = calls.iter().map(|c| c.cache_write).sum();
        let call_count: usize = calls.iter().map(|c| c.calls).sum();
        let estimated = !calls.is_empty() && calls.iter().all(|c| c.estimated);
        let metered = tokens > 0;
        let mut models: Vec<String> = Vec::new();
        for call in &calls {
            if call.model != "未记录模型" {
                push_source_unique(&mut models, &call.model);
            }
        }
        let model = if models.is_empty() {
            if metered {
                "未记录模型".to_string()
            } else {
                String::new()
            }
        } else if models.len() > 2 {
            format!("{} 等 {} 个", models[0], models.len())
        } else {
            models.join(" / ")
        };
        session_rows.push(UsageSessionRow {
            session_id: session.id.clone(),
            agent_id: session.agent_id.clone(),
            agent: session.agent.clone(),
            project: project.clone(),
            cwd: session.cwd.clone(),
            title: session.title.clone(),
            tokens,
            input_tokens: input,
            output_tokens: output,
            cache_read_tokens: cache_read,
            cache_write_tokens: cache_write,
            calls: call_count,
            model,
            estimated,
            metered,
            source: if !metered {
                "unmetered".into()
            } else if estimated {
                "estimate".into()
            } else {
                "native".into()
            },
            updated_at: session.updated_at.clone(),
            minutes: minutes_by_source
                .get(&normalize_path(&session.source))
                .copied()
                .unwrap_or(0),
            message_count: session.message_count,
        });
        all_calls.extend(calls);
    }

    // Qwen 用量文件里还有已删除会话或后台记忆抽取的调用，没能挂到会话行的也计入整体。
    for (_, mut list) in qwen_calls {
        for call in &mut list {
            if call.project.is_empty() {
                call.project = "未归属".to_string();
            }
        }
        all_calls.extend(list);
    }

    // B06：把「未归属」的网关记录回填到本地日志能证明的项目下。
    for (key, (project, project_id)) in native_attribution {
        if let Some(index) = unattributed_index.get(&key) {
            if let Some(call) = all_calls.get_mut(*index) {
                call.project = project;
                call.project_id = project_id;
            }
        }
    }

    // 3) 聚合：来源 / Agent / 模型 / 项目 / 日期 / 最近调用。
    let mut sources: Vec<UsageSourceRow> = vec![
        UsageSourceRow {
            id: "native".into(),
            label: "本地 CLI 日志".into(),
            note: "Agent 自己记录的 usage（Copilot / Claude 等），逐次调用实测".into(),
            ..Default::default()
        },
        UsageSourceRow {
            id: "gateway".into(),
            label: "本地网关".into(),
            note: "经 Log Trace 网关转发的请求，由上游返回的 usage 实测".into(),
            ..Default::default()
        },
        UsageSourceRow {
            id: "estimate".into(),
            label: "文本粗估".into(),
            note: "日志没有 usage 记录时按可见正文字数估算，不含上下文重发，仅供参考".into(),
            ..Default::default()
        },
        UsageSourceRow {
            id: "unmetered".into(),
            label: "未计量会话".into(),
            note: "Trae IDE / 豆包等云端会话本地拿不到正文或 token，只统计会话数与时长".into(),
            ..Default::default()
        },
    ];
    fn source_pos(sources: &[UsageSourceRow], id: &str) -> Option<usize> {
        sources.iter().position(|s| s.id == id)
    }
    let mut agents: HashMap<String, UsageAgentRow> = HashMap::new();
    let mut models: HashMap<(String, String), UsageModelRow> = HashMap::new();
    let mut model_daily: HashMap<(String, String), BTreeMap<String, UsageDayRow>> = HashMap::new();
    let mut projects: HashMap<String, UsageProjectRow> = HashMap::new();
    let mut daily_map: BTreeMap<String, UsageDayRow> = BTreeMap::new();

    for call in &all_calls {
        if let Some(pos) = source_pos(&sources, &call.source) {
            let row = &mut sources[pos];
            row.tokens += call.tokens;
            row.input_tokens += call.input;
            row.output_tokens += call.output;
            row.cache_read_tokens += call.cache_read;
            row.cache_write_tokens += call.cache_write;
            row.calls += call.calls;
        }
        let agent_key = if call.agent_id.is_empty() {
            call.agent.clone()
        } else {
            call.agent_id.clone()
        };
        let agent_row = agents.entry(agent_key.clone()).or_insert_with(|| UsageAgentRow {
            agent_id: call.agent_id.clone(),
            agent: call.agent.clone(),
            ..Default::default()
        });
        agent_row.tokens += call.tokens;
        if call.estimated {
            agent_row.estimated_tokens += call.tokens;
        } else {
            agent_row.observed_tokens += call.tokens;
        }
        agent_row.input_tokens += call.input;
        agent_row.output_tokens += call.output;
        agent_row.cache_read_tokens += call.cache_read;
        agent_row.cache_write_tokens += call.cache_write;
        agent_row.calls += call.calls;
        push_source_unique(&mut agent_row.sources, &call.source);

        let model_row = models
            .entry((call.model.clone(), call.provider.clone()))
            .or_insert_with(|| UsageModelRow {
                model: call.model.clone(),
                provider: call.provider.clone(),
                ..Default::default()
            });
        model_row.tokens += call.tokens;
        model_row.input_tokens += call.input;
        model_row.output_tokens += call.output;
        model_row.cache_read_tokens += call.cache_read;
        model_row.cache_write_tokens += call.cache_write;
        model_row.calls += call.calls;
        model_row.estimated_cost_usd += call.cost_usd;
        push_source_unique(&mut model_row.agents, &call.agent);
        push_source_unique(&mut model_row.sources, &call.source);
        let model_date = ledger_date_key(&call.timestamp);
        if !model_date.is_empty() {
            let slot = model_daily
                .entry((call.model.clone(), call.provider.clone()))
                .or_default()
                .entry(model_date.clone())
                .or_insert_with(|| UsageDayRow {
                    date: model_date,
                    ..Default::default()
                });
            slot.tokens += call.tokens;
            if call.estimated {
                slot.estimated_tokens += call.tokens;
            } else {
                slot.observed_tokens += call.tokens;
            }
            slot.calls += call.calls;
        }

        let project_row = projects
            .entry(call.project.clone())
            .or_insert_with(|| UsageProjectRow {
                project: call.project.clone(),
                project_id: call.project_id.clone(),
                ..Default::default()
            });
        if project_row.project_id.is_empty() && !call.project_id.is_empty() {
            project_row.project_id = call.project_id.clone();
        }
        project_row.tokens += call.tokens;
        if call.estimated {
            project_row.estimated_tokens += call.tokens;
        } else {
            project_row.observed_tokens += call.tokens;
        }
        project_row.input_tokens += call.input;
        project_row.output_tokens += call.output;
        project_row.cache_read_tokens += call.cache_read;
        project_row.cache_write_tokens += call.cache_write;
        project_row.calls += call.calls;
        project_row.estimated_cost_usd += call.cost_usd;
        if call.timestamp > project_row.last_at {
            project_row.last_at = call.timestamp.clone();
        }
        let nested = project_row
            .agents
            .iter_mut()
            .find(|item| item.agent == call.agent);
        if let Some(existing) = nested {
            existing.tokens += call.tokens;
            if call.estimated {
                existing.estimated_tokens += call.tokens;
            } else {
                existing.observed_tokens += call.tokens;
            }
            existing.input_tokens += call.input;
            existing.output_tokens += call.output;
            existing.cache_read_tokens += call.cache_read;
            existing.cache_write_tokens += call.cache_write;
            existing.calls += call.calls;
            push_source_unique(&mut existing.sources, &call.source);
        } else {
            let mut row = UsageAgentRow {
                agent_id: call.agent_id.clone(),
                agent: call.agent.clone(),
                tokens: call.tokens,
                input_tokens: call.input,
                output_tokens: call.output,
                cache_read_tokens: call.cache_read,
                cache_write_tokens: call.cache_write,
                calls: call.calls,
                ..Default::default()
            };
            if call.estimated {
                row.estimated_tokens = call.tokens;
            } else {
                row.observed_tokens = call.tokens;
            }
            push_source_unique(&mut row.sources, &call.source);
            project_row.agents.push(row);
        }

        let date = ledger_date_key(&call.timestamp);
        if !date.is_empty() {
            let slot = daily_map.entry(date.clone()).or_insert_with(|| UsageDayRow {
                date,
                ..Default::default()
            });
            slot.tokens += call.tokens;
            if call.estimated {
                slot.estimated_tokens += call.tokens;
            } else {
                slot.observed_tokens += call.tokens;
            }
            slot.calls += call.calls;
        }
    }

    // 会话维度的数量/时长也并回 Agent 与项目。
    for session in &session_rows {
        let agent_key = if session.agent_id.is_empty() {
            session.agent.clone()
        } else {
            session.agent_id.clone()
        };
        let agent_row = agents.entry(agent_key).or_insert_with(|| UsageAgentRow {
            agent_id: session.agent_id.clone(),
            agent: session.agent.clone(),
            ..Default::default()
        });
        agent_row.sessions += 1;
        agent_row.minutes += session.minutes;
        let project_row = projects
            .entry(session.project.clone())
            .or_insert_with(|| UsageProjectRow {
                project: session.project.clone(),
                ..Default::default()
            });
        project_row.sessions += 1;
        project_row.minutes += session.minutes;
        if !session.metered {
            project_row.unmetered_sessions += 1;
        }
        if session.updated_at > project_row.last_at {
            project_row.last_at = session.updated_at.clone();
        }
        if let Some(existing) = project_row
            .agents
            .iter_mut()
            .find(|item| item.agent == session.agent)
        {
            existing.sessions += 1;
            existing.minutes += session.minutes;
        } else {
            project_row.agents.push(UsageAgentRow {
                agent_id: session.agent_id.clone(),
                agent: session.agent.clone(),
                sessions: 1,
                minutes: session.minutes,
                ..Default::default()
            });
        }
        if let Some(pos) = source_pos(&sources, &session.source) {
            sources[pos].sessions += 1;
        }
    }

    let mut agent_list: Vec<UsageAgentRow> = agents.into_values().collect();
    agent_list.sort_by(|a, b| b.tokens.cmp(&a.tokens).then(b.sessions.cmp(&a.sessions)));
    let mut model_list: Vec<UsageModelRow> = models.into_values().collect();
    for model in &mut model_list {
        if let Some(map) = model_daily.remove(&(model.model.clone(), model.provider.clone())) {
            model.daily = map.into_values().collect();
        }
    }
    model_list.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    let mut project_list: Vec<UsageProjectRow> = projects.into_values().collect();
    for project in &mut project_list {
        project
            .agents
            .sort_by(|a, b| b.tokens.cmp(&a.tokens).then(b.sessions.cmp(&a.sessions)));
    }
    project_list.sort_by(|a, b| b.tokens.cmp(&a.tokens).then(b.sessions.cmp(&a.sessions)));

    session_rows.sort_by(|a, b| {
        b.tokens
            .cmp(&a.tokens)
            .then(b.updated_at.cmp(&a.updated_at))
    });
    let total_sessions = session_rows.len();
    let unmetered_sessions = session_rows.iter().filter(|s| !s.metered).count();
    session_rows.truncate(200);

    let today = chrono::Local::now().date_naive();
    let start = today - chrono::Duration::days(59);
    let mut daily: Vec<UsageDayRow> = Vec::new();
    let mut day = start;
    while day <= today {
        let key = day.format("%Y-%m-%d").to_string();
        daily.push(daily_map.remove(&key).unwrap_or_else(|| UsageDayRow {
            date: key,
            ..Default::default()
        }));
        day += chrono::Duration::days(1);
    }

    let mut recent_calls = all_calls.clone();
    recent_calls.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    let recent: Vec<UsageCallRow> = recent_calls
        .iter()
        .take(80)
        .map(|call| UsageCallRow {
            timestamp: call.timestamp.clone(),
            source: call.source.clone(),
            agent: call.agent.clone(),
            agent_id: call.agent_id.clone(),
            project: call.project.clone(),
            model: call.model.clone(),
            provider: call.provider.clone(),
            input_tokens: call.input,
            output_tokens: call.output,
            cache_read_tokens: call.cache_read,
            cache_write_tokens: call.cache_write,
            tokens: call.tokens,
            observed: call.observed,
            estimated: call.estimated,
            calls: call.calls,
            latency_ms: call.latency_ms,
            duration_ms: call.duration_ms,
            session_id: call.session_id.clone(),
        })
        .collect();

    let observed_tokens: i64 = all_calls
        .iter()
        .filter(|c| !c.estimated)
        .map(|c| c.tokens)
        .sum();
    let estimated_tokens: i64 = all_calls
        .iter()
        .filter(|c| c.estimated)
        .map(|c| c.tokens)
        .sum();
    let value = UsageLedger {
        generated_at: paths::now_iso(),
        total_tokens: observed_tokens + estimated_tokens,
        observed_tokens,
        estimated_tokens,
        input_tokens: all_calls.iter().map(|c| c.input).sum(),
        output_tokens: all_calls.iter().map(|c| c.output).sum(),
        cache_read_tokens: all_calls.iter().map(|c| c.cache_read).sum(),
        cache_write_tokens: all_calls.iter().map(|c| c.cache_write).sum(),
        total_calls: all_calls.iter().map(|c| c.calls).sum(),
        total_sessions,
        unmetered_sessions,
        estimated_cost_usd: all_calls.iter().map(|c| c.cost_usd).sum(),
        active_minutes: session_rows.iter().map(|s| s.minutes).sum(),
        gateway_latency_ms: all_calls
            .iter()
            .filter(|c| c.source == "gateway")
            .map(|c| c.latency_ms)
            .sum(),
        sources,
        agents: agent_list,
        models: model_list,
        projects: project_list,
        sessions: session_rows,
        daily,
        recent,
    };
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((std::time::Instant::now(), value.clone()));
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(project: &str, agent: &str, input: i64, output: i64, observed: bool) -> LlmCall {
        LlmCall {
            project: project.into(),
            agent: agent.into(),
            input_tokens: input,
            output_tokens: output,
            total_tokens: input + output,
            observed,
            status: 200,
            ..Default::default()
        }
    }

    #[test]
    fn summary_keeps_project_totals_across_agent_handover() {        let calls = vec![
            call("demo", "Claude Code", 100, 50, true),
            call("demo", "Codex", 200, 80, true),
            LlmCall {
                project: "demo".into(),
                agent: "Copilot".into(),
                estimated: true,
                status: 200,
                ..Default::default()
            },
        ];
        let summary = summarize(&calls);
        assert_eq!(summary.len(), 1);
        let demo = &summary[0];
        assert_eq!(demo.total_tokens, 430);
        assert_eq!(demo.calls, 3);
        assert_eq!(demo.estimated_calls, 1);
        assert_eq!(demo.unobserved_calls, 1);
        assert_eq!(demo.agents.len(), 3);
        assert_eq!(demo.agents[0].agent, "Codex");
    }

    fn project(id: &str, name: &str, path: &str) -> crate::models::Project {
        crate::models::Project {
            id: id.into(),
            name: name.into(),
            path: path.into(),
            ..Default::default()
        }
    }

    #[test]
    fn estimate_tokens_handles_cjk_and_ascii() {
        let cjk = estimate_text_tokens("你好世界");
        let ascii = estimate_text_tokens("hello world");
        assert!(cjk >= 3 && cjk <= 5, "cjk={cjk}");
        assert!(ascii >= 2 && ascii <= 5, "ascii={ascii}");
        assert_eq!(estimate_text_tokens(""), 0);
    }

    #[test]
    fn gateway_agent_names_map_to_known_ids() {
        assert_eq!(agent_id_for_name("Claude Code"), "claude-code");
        assert_eq!(agent_id_for_name("GitHub Copilot"), "copilot-cli");
        assert_eq!(agent_id_for_name("Gateway"), "");
        assert_eq!(display_agent("Gateway"), "未标注 Agent");
        assert_eq!(display_agent(""), "未标注 Agent");
        assert_eq!(display_agent("Claude Code"), "Claude Code");
    }

    #[test]
    #[ignore]
    fn dump_real_ledger_for_manual_check() {
        let sessions = crate::sessions::scan();
        let ledger = ledger();
        println!(
            "sessions={} total={} observed={} estimated={} unmetered={} calls={} minutes={}",
            sessions.len(),
            ledger.total_tokens,
            ledger.observed_tokens,
            ledger.estimated_tokens,
            ledger.unmetered_sessions,
            ledger.total_calls,
            ledger.active_minutes
        );
        for source in &ledger.sources {
            println!(
                "SOURCE {} tokens={} calls={} sessions={}",
                source.id, source.tokens, source.calls, source.sessions
            );
        }
        for agent in ledger.agents.iter().take(10) {
            println!(
                "AGENT {} tokens={} observed={} estimated={} sessions={} minutes={} sources={:?}",
                agent.agent,
                agent.tokens,
                agent.observed_tokens,
                agent.estimated_tokens,
                agent.sessions,
                agent.minutes,
                agent.sources
            );
        }
        for project in ledger.projects.iter().take(8) {
            println!(
                "PROJECT {} tokens={} sessions={} unmetered={} agents={}",
                project.project,
                project.tokens,
                project.sessions,
                project.unmetered_sessions,
                project.agents.len()
            );
        }
        for model in ledger.models.iter().take(8) {
            println!(
                "MODEL {} / {} tokens={} calls={} agents={:?}",
                model.model, model.provider, model.tokens, model.calls, model.agents
            );
        }
    }

    #[test]
    fn duplicate_project_names_get_no_name_based_id() {
        let known = vec![
            ("new-chat".to_string(), "p1".to_string()),
            ("new-chat".to_string(), "p2".to_string()),
            ("Log Trace".to_string(), "p3".to_string()),
        ];
        assert_eq!(project_id_of("new-chat", &known), "");
        assert_eq!(project_id_of("Log Trace", &known), "p3");
    }

    #[test]
    fn native_session_is_attributed_by_longest_path() {
        let projects = vec![
            project("p1", "new-chat", r"C:\Users\HP\Doubao\chats\2026-11-13\new-chat"),
            project("p2", "new-chat", r"C:\Users\HP\Doubao\chats\2026-11-08\new-chat"),
            project("p3", "Log Trace", r"C:\Users\HP\Desktop\Log Trace"),
        ];
        let hit = project_for_path(
            r"c:\users\hp\doubao\chats\2026-11-08\new-chat\src",
            &projects,
        )
        .expect("path should resolve");
        assert_eq!(hit.id, "p2");
        assert!(project_for_path(r"C:\Users\HP\Desktop\Other", &projects).is_none());
    }

    #[test]
    fn kimi_wire_usage_records_become_native_calls() {
        let dir = std::env::temp_dir().join(format!("logtrace-kimi-usage-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("wire.jsonl");
        let lines = [
            serde_json::json!({"type":"usage.record","agentId":"main","model":"kimi-k2","usage":{"inputOther":1200,"output":30,"inputCacheRead":400,"inputCacheCreation":10},"time":1798828810551i64}).to_string(),
            serde_json::json!({"type":"turn.ended"}).to_string(),
        ];
        std::fs::write(&file, lines.join("\n")).unwrap();
        let calls = kimi_native_calls(&file, "sess-1", "Kimi CLI", "demo", "p1");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].agent_id, "kimi-cli");
        assert_eq!(calls[0].model, "kimi-k2");
        assert_eq!(calls[0].input, 1200);
        assert_eq!(calls[0].output, 30);
        assert_eq!(calls[0].cache_read, 400);
        // 统一口径：inputOther + output + inputCacheRead + inputCacheCreation
        assert_eq!(calls[0].tokens, 1640);
        assert!(calls[0].observed);
    }

    #[test]
    fn codebuddy_raw_usage_is_deduped_by_message_id() {
        let dir = std::env::temp_dir().join(format!("logtrace-cb-usage-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("session.jsonl");
        let first = serde_json::json!({"type":"message","timestamp":1793178111972i64,"providerData":{"model":"deepseek-v4.1-flash","messageId":"m1","rawUsage":{"prompt_tokens":36593,"completion_tokens":537,"total_tokens":37130,"prompt_cache_hit_tokens":25984}}});
        let second = serde_json::json!({"type":"function_call","timestamp":1793178111972i64,"providerData":{"model":"deepseek-v4.1-flash","messageId":"m1","rawUsage":{"prompt_tokens":36593,"completion_tokens":537,"total_tokens":37130,"prompt_cache_hit_tokens":25984}}});
        let third = serde_json::json!({"type":"message","timestamp":1793178195171i64,"providerData":{"model":"deepseek-v4.1-flash","messageId":"m2","rawUsage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}});
        std::fs::write(&file, [first, second, third].iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n")).unwrap();
        let calls = codebuddy_native_calls(&file, "sess-2", "CodeBuddy Code", "demo", "p2");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].model, "deepseek-v4.1-flash");
        assert_eq!(calls[0].tokens, 37130);
        assert_eq!(calls[0].cache_read, 25984);
        assert_eq!(calls[1].tokens, 120);
        assert_eq!(calls[1].agent_id, "codebuddy-code");
    }
}
