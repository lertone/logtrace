//! Per-call token usage store.
//!
//! Every request that passes the local gateway becomes one line in
//! `~/.agent-ledger/llm-calls.jsonl`. Attribution is keyed by project, so a
//! handover between agents never breaks the running total; `agent` is only a
//! dimension used for breakdowns. Calls whose provider response carried no
//! usage are kept with `observed = false` instead of being dropped, so reports
//! can surface "unmetered" instead of silently under-reporting.

use crate::models::{AgentUsage, CostGroup, ProjectUsage, UsagePoint};
use crate::paths;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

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
    let mut bytes = Vec::new();
    let _ = file.read_to_end(&mut bytes);
    String::from_utf8(bytes)
        .unwrap_or_else(|err| String::from_utf8_lossy(err.as_bytes()).into_owned())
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
fn load_calls_cached() -> Arc<Vec<LlmCall>> {
    use std::sync::{Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<Option<(u64, u64, Arc<Vec<LlmCall>>)>>> = OnceLock::new();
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
    let calls = Arc::new(load_calls());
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
    for call in load_calls_cached().iter() {
        if !call.timestamp.starts_with(&today) {
            continue;
        }
        requests += 1;
        tokens += call
            .total_tokens
            .max(call.input_tokens + call.output_tokens);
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
    if raw.as_bytes().get(1) == Some(&b':') || raw.starts_with(r"\\") {
        raw.replace('/', "\\").trim_end_matches('\\').to_lowercase()
    } else {
        raw.trim_end_matches('/').to_string()
    }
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
                && (cwd_norm == base
                    || cwd_norm.strip_prefix(&base).is_some_and(|rest| {
                        rest.starts_with(if base.starts_with('/') { '/' } else { '\\' })
                    }))
        })
        .max_by_key(|project| normalize_path(&project.path).len())
}

fn summarize<'a>(
    calls: impl Iterator<Item = &'a LlmCall>,
    days: i64,
    with_costs: bool,
) -> (Vec<ProjectUsage>, Vec<CostGroup>) {
    let known: Vec<(String, String)> = crate::projects::load_projects()
        .into_iter()
        .map(|p| (p.name, p.id))
        .collect();
    let mut map = HashMap::new();
    let mut costs = HashMap::new();
    let mut ids = HashMap::new();
    let today = chrono::Local::now().date_naive();
    let dates: Vec<_> = (0..days)
        .rev()
        .map(|offset| {
            (today - chrono::Duration::days(offset))
                .format("%Y-%m-%d")
                .to_string()
        })
        .collect();
    let date_index: HashMap<_, _> = dates
        .iter()
        .enumerate()
        .map(|(index, date)| (date.as_str(), index))
        .collect();
    for call in calls {
        let project = if call.project.trim().is_empty() {
            "未归属"
        } else {
            &call.project
        };
        let project_id = if call.project_id.is_empty() {
            ids.entry(project)
                .or_insert_with(|| project_id_of(project, &known))
                .clone()
        } else {
            call.project_id.clone()
        };
        let entry = map
            .entry((project, project_id.clone()))
            .or_insert_with(|| ProjectUsage {
                project_id,
                project: project.to_string(),
                series: dates
                    .iter()
                    .map(|date| UsagePoint {
                        date: date.clone(),
                        ..Default::default()
                    })
                    .collect(),
                ..Default::default()
            });
        let total = call
            .total_tokens
            .max(call.input_tokens + call.output_tokens);
        if let Some(index) = call
            .timestamp
            .get(..10)
            .and_then(|date| date_index.get(date))
        {
            entry.series[*index].tokens += total;
            entry.series[*index].calls += 1;
        }
        if with_costs {
            let key = (
                project,
                entry.project_id.clone(),
                &call.agent,
                &call.provider,
                &call.model,
            );
            let group = costs.entry(key).or_insert_with(|| CostGroup {
                project: project.to_string(),
                project_id: entry.project_id.clone(),
                agent: call.agent.clone(),
                provider: call.provider.clone(),
                model: call.model.clone(),
                ..Default::default()
            });
            if !call.observed
                || call.estimated
                || !(200..300).contains(&call.status)
                || [
                    call.input_tokens,
                    call.output_tokens,
                    call.cache_read_tokens,
                    call.cache_write_tokens,
                ]
                .iter()
                .any(|tokens| *tokens < 0)
            {
                group.unmetered += 1;
            } else {
                group.calls += 1;
                group.input += call.input_tokens;
                group.output += call.output_tokens;
                group.cache_read += call.cache_read_tokens;
                group.cache_write += call.cache_write_tokens;
                group.cached_input += call.cache_read_tokens.min(call.input_tokens);
            }
        }
        entry.total_tokens += total;
        entry.gateway_tokens += total;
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
            existing.gateway_tokens += total;
            existing.calls += 1;
        } else {
            entry.agents.push(AgentUsage {
                agent,
                tokens: total,
                gateway_tokens: total,
                native_tokens: 0,
                calls: 1,
            });
        }
    }
    let mut out: Vec<ProjectUsage> = map.into_values().collect();
    for usage in &mut out {
        usage.agents.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    }
    out.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
    (out, costs.into_values().collect())
}

pub fn project_summaries() -> Vec<ProjectUsage> {
    let calls = load_calls_cached();
    let (mut out, _) = summarize(calls.iter(), 30, false);
    merge_native_usage(&mut out, None);
    out
}

/// Usage report for the filter bar. `days` = 0 means all time; provider and
/// model are exact matches, empty means no filter. Native session tokens are
/// only merged when no provider/model filter is active, because session logs do
/// not carry those dimensions.
pub fn report(days: i64, provider: &str, model: &str) -> crate::models::UsageReport {
    let all = load_calls_cached();
    let days = days.clamp(0, 366);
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
    let filtered = all.iter().filter(|call| {
        if let Some(min) = cutoff.as_deref() {
            if call.timestamp.get(0..10).is_none_or(|date| date < min) {
                return false;
            }
        }
        if !filter_provider.is_empty() && call.provider.to_lowercase() != filter_provider {
            return false;
        }
        if !filter_model.is_empty() && call.model.to_lowercase() != filter_model {
            return false;
        }
        true
    });

    let mut providers: Vec<String> = Vec::new();
    let mut models: Vec<String> = Vec::new();
    for call in all.iter() {
        if !call.provider.trim().is_empty() && !providers.contains(&call.provider) {
            providers.push(call.provider.clone());
        }
        if !call.model.trim().is_empty() && call.model != "unknown" && !models.contains(&call.model)
        {
            models.push(call.model.clone());
        }
    }
    providers.sort();
    models.sort();

    let (mut projects, costs) = summarize(filtered, if days > 0 { days } else { 90 }, true);
    if filter_provider.is_empty() && filter_model.is_empty() {
        merge_native_usage(&mut projects, cutoff.as_deref());
    }
    crate::models::UsageReport {
        projects,
        providers,
        models,
        costs,
        truncated: std::fs::metadata(calls_file()).is_ok_and(|meta| meta.len() > TAIL_LIMIT),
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
    let mut gateway_keys = std::collections::HashSet::new();
    for usage in out.iter() {
        for agent in &usage.agents {
            if agent.gateway_tokens > 0 {
                gateway_keys.insert((
                    usage.project_id.clone(),
                    usage.project.clone(),
                    agent.agent.clone(),
                ));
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
        if gateway_keys.contains(&(project_id.clone(), project.clone(), agent.clone())) {
            continue;
        }
        let index = match out
            .iter()
            .position(|usage| usage.project == project && usage.project_id == project_id)
        {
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
    let calls = load_calls_cached();
    let mut recent: Vec<_> = calls.iter().collect();
    let newest = |left: &&LlmCall, right: &&LlmCall| right.timestamp.cmp(&left.timestamp);
    if recent.len() > limit {
        recent.select_nth_unstable_by(limit, newest);
        recent.truncate(limit);
    }
    recent.sort_by(newest);
    recent.into_iter().cloned().collect()
}

/// Token totals per todo, using the `x-logtrace-todo` attribution header the
/// launcher adds when it starts a supervised task. Requests without a todo id
/// stay in the project-level totals only.
pub fn task_summaries() -> Vec<crate::models::TaskUsage> {
    let mut map: HashMap<String, crate::models::TaskUsage> = HashMap::new();
    for call in load_calls_cached().iter() {
        if call.todo_id.trim().is_empty() {
            continue;
        }
        let entry = map
            .entry(call.todo_id.clone())
            .or_insert_with(|| crate::models::TaskUsage {
                todo_id: call.todo_id.clone(),
                ..Default::default()
            });
        entry.tokens += call
            .total_tokens
            .max(call.input_tokens + call.output_tokens);
        entry.calls += 1;
        if call.timestamp > entry.last_at {
            entry.last_at = call.timestamp.clone();
        }
    }
    map.into_values().collect()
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
    fn summary_keeps_project_totals_across_agent_handover() {
        let calls = vec![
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
        let (summary, _) = summarize(calls.iter(), 30, false);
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
    fn costs_and_series_separate_namesakes_and_exclude_failed_calls() {
        let mut first = call("demo", "Codex", 100, 8, true);
        first.timestamp = paths::now_iso();
        first.project_id = "a".into();
        first.cache_read_tokens = 70;
        let second = LlmCall {
            project_id: "b".into(),
            ..first.clone()
        };
        let failed = LlmCall {
            status: 503,
            ..first.clone()
        };
        let missing = LlmCall {
            estimated: true,
            ..first.clone()
        };
        let (projects, costs) =
            summarize([&first, &second, &failed, &missing].into_iter(), 1, true);
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].series[0].calls, 3);
        assert_eq!(projects[1].series[0].tokens, 108);
        assert_eq!(costs.len(), 2);
        let group = costs.iter().find(|group| group.project_id == "a").unwrap();
        assert_eq!((group.calls, group.unmetered), (1, 2));
        assert_eq!(
            (group.input, group.output, group.cached_input),
            (100, 8, 70)
        );
    }

    #[test]
    fn posix_paths_preserve_case_and_directory_boundaries() {
        let projects = vec![project("a", "Demo", "/home/user/Demo")];
        assert!(project_for_path("/home/user/Demo/src", &projects).is_some());
        assert!(project_for_path("/home/user/demo/src", &projects).is_none());
        assert!(project_for_path("/home/user/Demo2/src", &projects).is_none());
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
            project(
                "p1",
                "new-chat",
                r"C:\Users\HP\Doubao\chats\2026-11-13\new-chat",
            ),
            project(
                "p2",
                "new-chat",
                r"C:\Users\HP\Doubao\chats\2026-11-08\new-chat",
            ),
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
}
