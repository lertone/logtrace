use crate::detection;
use crate::discovery;
use crate::git_guard;
use crate::github;
use crate::injector;
use crate::ledger;
use crate::models::{
    ActionResult, AgentSession, AppInfo, AssistantTaskView, Attachment, CleanupResult, Config,
    DevCleanupItem, DevCleanupResult, DiscoveredProject, GithubConfigView, GithubRepoData,
    GitCommit, GuardResult, HookInstallResult, InjectionRecord, LedgerEntry, ManagerAction,
    ManagerReply, PersonaFile, Project, ProposalState, ScanReport, SkillView, Snapshot, Stats,
    TaskPersona, TodoView,
};
use crate::personas;
use crate::projects;
use crate::security;
use crate::sessions;
use crate::todos;
use crate::paths;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// High-impact commands are only callable from the main window. The desktop

mod depgraph;
mod insights;
mod notes;
mod process;
mod project_contracts;
mod project_lifecycle;
mod project_registry;
mod project_search;
mod search;
mod session_chat;
pub use depgraph::*;
pub use insights::*;
pub use notes::*;
pub(crate) use process::*;
pub use project_contracts::*;
pub use project_lifecycle::*;
pub use project_registry::*;
pub use project_search::*;
pub use search::*;
pub use session_chat::*;
pub(crate) use project_search::search_project_files_blocking;

/// widget is a small always-on-top surface and must not start agents, push,
/// commit or rewrite global configuration.
pub(crate) fn require_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("该操作只能在 Log Trace 主窗口执行".into())
    }
}

fn entry_is_recent(ts: &str, days: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(ts)
        .map(|t| {
            let t = t.with_timezone(&chrono::Local);
            chrono::Local::now().signed_duration_since(t).num_days() < days
        })
        .unwrap_or(false)
}

/// 时间戳是否落在本地今天，用于「今日」统计。
fn entry_is_today(ts: &str) -> bool {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    chrono::DateTime::parse_from_rfc3339(ts)
        .map(|time| {
            time.with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string()
                == today
        })
        .unwrap_or(false)
}

fn ensure_project_allowed(project: &Project) -> Result<(), String> {
    if projects::is_container_blocked(project) {
        Err("这是容器目录，记账/注入/导入已暂停。请在项目页选择「仍然保留」或移除后登记具体子项目。".into())
    } else {
        Ok(())
    }
}

/// 账本短时间连续变化时复用快照，避免每个文件事件都重跑 git / 会话扫描。
fn snapshot_cache() -> &'static Mutex<Option<(Instant, Snapshot)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Snapshot)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// 账本被本进程改写后立刻让快照缓存失效。
pub(crate) fn invalidate_snapshot_cache() {
    if let Ok(mut cache) = snapshot_cache().lock() {
        *cache = None;
    }
    if let Ok(mut cache) = mobile_payload_cache().lock() {
        *cache = None;
    }
}

fn cached_snapshot() -> Result<Snapshot, String> {
    if let Ok(cache) = snapshot_cache().lock() {
        if let Some((at, snapshot)) = cache.as_ref() {
            if at.elapsed() < Duration::from_millis(3000) {
                return Ok(snapshot.clone());
            }
        }
    }
    let snapshot = build_snapshot()?;
    if let Ok(mut cache) = snapshot_cache().lock() {
        *cache = Some((Instant::now(), snapshot.clone()));
    }
    Ok(snapshot)
}

/// 手机端精简快照：去掉手机不消费的字段，并把统一用量账本拆到独立接口按需拉取。
/// 每个数据分区带版本号，手机端据此复用未变化分区的对象引用，避免整页重渲染。
pub(crate) struct MobileSnapshotPayload {
    pub json: String,
    pub version: String,
}

/// 手机端独立拉取的统一用量账本。
pub(crate) struct MobileUsagePayload {
    pub json: String,
    pub version: String,
}

type MobilePayloadCache = Option<(
    Instant,
    std::sync::Arc<MobileSnapshotPayload>,
    std::sync::Arc<MobileUsagePayload>,
)>;

fn mobile_payload_cache() -> &'static Mutex<MobilePayloadCache> {
    static CACHE: OnceLock<Mutex<MobilePayloadCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn build_mobile_payloads() -> Result<(MobileSnapshotPayload, MobileUsagePayload), String> {
    let snapshot = cached_snapshot()?;
    let mut value =
        serde_json::to_value(&snapshot).map_err(|e| format!("序列化快照失败：{e}"))?;
    if let Some(obj) = value.as_object_mut() {
        for key in [
            "usageLedger",
            "modelUsage",
            "tokenDaily",
            "taskUsage",
            "gatewayCalls",
            "skills",
            "ledgerPath",
            "gatewayHijack",
        ] {
            obj.remove(key);
        }
    }
    // 每个分区单独算版本号：未变化的分区手机端直接沿用旧对象，界面不用重算。
    let section_keys = [
        "projects",
        "agents",
        "entries",
        "proposals",
        "todos",
        "stats",
        "config",
        "usage",
        "timing",
        "chatRuns",
        "chatSessionMeta",
        "notifications",
    ];
    let mut versions = serde_json::Map::new();
    let mut combined: u64 = 0xcbf29ce484222325;
    for key in section_keys {
        if let Some(section) = value.get(key) {
            let text = section.to_string();
            let hash = fnv1a64(text.as_bytes());
            versions.insert(
                key.to_string(),
                serde_json::Value::String(format!("{hash:016x}")),
            );
            combined ^= hash;
            combined = combined.wrapping_mul(0x100000001b3);
        }
    }
    if let Some(revision) = value.get("chatRevision").and_then(|v| v.as_u64()) {
        combined ^= revision;
        combined = combined.wrapping_mul(0x100000001b3);
    }
    let version = format!("{combined:016x}");
    if let Some(obj) = value.as_object_mut() {
        obj.insert(
            "sectionVersions".into(),
            serde_json::Value::Object(versions),
        );
        obj.insert(
            "version".into(),
            serde_json::Value::String(version.clone()),
        );
    }
    let json = value.to_string();
    let snapshot_payload = MobileSnapshotPayload { json, version };

    let ledger_json = serde_json::to_string(&snapshot.usage_ledger)
        .map_err(|e| format!("序列化用量账本失败：{e}"))?;
    let usage_version = format!("{:016x}", fnv1a64(ledger_json.as_bytes()));
    let usage_json =
        format!("{{\"version\":\"{usage_version}\",\"ledger\":{ledger_json}}}");
    let usage_payload = MobileUsagePayload {
        json: usage_json,
        version: usage_version,
    };
    Ok((snapshot_payload, usage_payload))
}

fn mobile_payloads(
) -> Result<
    (
        std::sync::Arc<MobileSnapshotPayload>,
        std::sync::Arc<MobileUsagePayload>,
    ),
    String,
> {
    if let Ok(cache) = mobile_payload_cache().lock() {
        if let Some((at, snapshot, usage)) = cache.as_ref() {
            if at.elapsed() < Duration::from_millis(3000) {
                return Ok((std::sync::Arc::clone(snapshot), std::sync::Arc::clone(usage)));
            }
        }
    }
    let (snapshot_payload, usage_payload) = build_mobile_payloads()?;
    let snapshot_payload = std::sync::Arc::new(snapshot_payload);
    let usage_payload = std::sync::Arc::new(usage_payload);
    if let Ok(mut cache) = mobile_payload_cache().lock() {
        *cache = Some((
            Instant::now(),
            std::sync::Arc::clone(&snapshot_payload),
            std::sync::Arc::clone(&usage_payload),
        ));
    }
    Ok((snapshot_payload, usage_payload))
}

pub(crate) fn mobile_snapshot_payload(
) -> Result<std::sync::Arc<MobileSnapshotPayload>, String> {
    Ok(mobile_payloads()?.0)
}

pub(crate) fn mobile_usage_payload() -> Result<std::sync::Arc<MobileUsagePayload>, String> {
    Ok(mobile_payloads()?.1)
}

#[tauri::command]
pub async fn get_snapshot() -> Result<Snapshot, String> {
    // 主窗口、桌面组件、手机端可能同时请求快照；单飞锁保证同一时刻只构建一份，
    // 后续请求等前一份构建完直接命中缓存，不再并发跑多次全量扫描。
    static SNAPSHOT_BUILD_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    // Snapshot building touches git, sessions and every project. Running it on
    // the blocking pool keeps the WebView responsive while the user creates or
    // deletes todos.
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = SNAPSHOT_BUILD_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cached_snapshot()
    })
    .await
    .map_err(|e| format!("读取快照失败：{e}"))?
}

pub(crate) fn build_snapshot() -> Result<Snapshot, String> {
    let entries_all = ledger::load_entries();
    // 逐文件的工作区变更不再作为账本记录展示。累计记录只统计真正的任务汇总、
    // 用户速记、提交结果和安全事件，避免账本被文件级事件淹没。
    let entries_visible: Vec<LedgerEntry> = entries_all
        .iter()
        .filter(|e| {
            !matches!(
                e.kind.as_str(),
                "workspace_change"
                    | "injection"
                    | "todo_update"
                    | "git_commit"
                    | "commit_result"
                    | "commit_proposal"
                    | "usage_event"
            )
        })
        .cloned()
        .collect();
    let config = ledger::load_config();
    let projects_list = projects::load_projects();
    let proposals = ledger::build_proposals(&projects_list, &entries_all, &config);
    let project_views = projects::project_views(&entries_visible, &proposals);
    let agents = detection::detect_all_cached();
    let mut todos = todos::build(&entries_all);
    for todo in &mut todos {
        if let Some(project) = projects_list.iter().find(|p| p.name == todo.project) {
            todo.executor_agent = project.executor_agent.clone();
        }
    }
    let usage = crate::usage::project_summaries();
    let timing = build_timings(&projects_list, &todos, &entries_all);
    let today_minutes = today_active_minutes(&entries_all);

    let start = entries_visible.len().saturating_sub(800);
    let entries = entries_visible[start..].to_vec();

    let stats = Stats {
        total_projects: projects_list.len(),
        total_entries: entries_visible.len(),
        entries_last7d: entries_visible
            .iter()
            .filter(|e| entry_is_recent(&e.timestamp, 7))
            .count(),
        pending_proposals: proposals.iter().filter(|p| p.status == "pending").count(),
        security_events: entries_visible
            .iter()
            .filter(|e| e.kind == "security_event")
            .count(),
        installed_agents: agents.iter().filter(|a| a.installed).count(),
        today_minutes,
    };

    Ok(Snapshot {
        projects: project_views,
        agents,
        entries,
        proposals,
        todos,
        stats,
        config,
        ledger_path: paths::ledger_file().to_string_lossy().into_owned(),
        usage,
        model_usage: crate::usage::model_summaries(),
        token_daily: crate::usage::token_daily(120),
        timing,
        task_usage: crate::usage::task_summaries(),
        gateway_calls: crate::usage::recent_calls(30),
        usage_ledger: crate::usage::ledger(),
        gateway_hijack: crate::gateway_hijack::status(),
        chat_runs: crate::commands::running_chats(),
        chat_revision: crate::commands::chat_revision(),
        skills: crate::skills::list(),
        chat_session_meta: crate::commands::chat_session_metas(),
        notifications: crate::notifications::list(),
    })
}

/// Side effects that used to run inside `build_snapshot`. Snapshot reads (the
/// phone polls them every few seconds) must stay pure: writing Agent context
/// files and syncing todo inboxes now happen on a slow background tick and
/// after explicit mutations instead.
pub fn background_sync() {
    let agents = detection::detect_all_cached();
    let mut context_ids: Vec<String> = agents
        .iter()
        .filter(|agent| agent.installed)
        .map(|agent| agent.id.clone())
        .collect();
    context_ids.push("__universal__".to_string());
    crate::injector::refresh_agent_contexts(&context_ids);
    let projects_list = projects::load_projects();
    let view = todos::build(&ledger::load_entries());
    todos::sync_all(&projects_list, &view);
    // 外部 Agent 按契约写进项目的 todo-<id>.json（doing/done/failed）在这里合并。
    for project in &projects_list {
        if !projects::is_container_blocked(project) {
            consume_external_todo_results(project);
        }
    }
    // 桌面重启、手机提前退出或 watcher 被杀时，完成文件可能没人消费。
    // 慢速 tick 兜底扫一次，避免待办永远停在 doing。
    for todo in view
        .iter()
        .filter(|t| t.status == "open" || t.status == "doing")
    {
        if let Some(project) = projects_list.iter().find(|p| p.name == todo.project) {
            consume_project_result(&todo.id, &project.path, &project.name);
        }
    }
    // 飞书接入已移除，这里不再做额外同步。
}

/// 外部 Agent（用户直接在终端 / IDE 里启动，不是 Log Trace 派发）按契约 v6 在
/// 项目 `.logtrace/todo-<id>.json` 写入进度/结果；慢速 tick 扫一遍合并进账本。
fn consume_external_todo_results(project: &Project) -> usize {
    let dir = Path::new(&project.path).join(".logtrace");
    let Ok(entries) = fs::read_dir(&dir) else {
        return 0;
    };
    let mut merged = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("todo-") || !name.ends_with(".json") {
            continue;
        }
        let todo_id = name["todo-".len()..name.len() - ".json".len()].to_string();
        if todo_id.is_empty() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let status = value
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("done");
        if !matches!(status, "doing" | "done" | "failed") {
            continue;
        }
        let current = todos::build(&ledger::load_entries())
            .into_iter()
            .find(|t| t.id == todo_id);
        let Some(todo) = current else {
            continue;
        };
        if status == "done" || status == "failed" {
            if status == "done" && todo.status == "done" {
                let _ = fs::remove_file(&path);
                continue;
            }
            if consume_project_result(&todo_id, &project.path, &project.name) {
                merged += 1;
            }
            continue;
        }
        // doing：只记一条进度；已在进行中则不重复写账本，文件消费后删除避免每分钟刷屏。
        let agent = value
            .get("agent")
            .and_then(|v| v.as_str())
            .unwrap_or("Agent")
            .to_string();
        let summary = value
            .get("summary")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(120)
            .collect::<String>();
        if todo.status != "doing" {
            let update = LedgerEntry {
                kind: "todo_update".into(),
                timestamp: paths::now_iso(),
                project: project.name.clone(),
                agent: agent.clone(),
                todo_id: todo_id.clone(),
                status: "doing".into(),
                summary: summary.clone(),
                source: "workbench".into(),
                ..Default::default()
            };
            if ledger::append_entry(&update).is_ok() {
                merged += 1;
            } else {
                continue;
            }
        }
        if !summary.trim().is_empty() && todo.status != "doing" {
            let record = LedgerEntry {
                kind: "agent_record".into(),
                timestamp: paths::now_iso(),
                project: project.name.clone(),
                agent,
                summary: summary.chars().take(80).collect(),
                source: "workbench".into(),
                ..Default::default()
            };
            let _ = ledger::append_entry(&record);
        }
        let _ = fs::remove_file(&path);
        let _ = crate::companion::notify_change();
    }
    merged
}

/// Todo cycle time per project: created_at -> done. This is derivable from the
/// ledger, so it works for every project without extra instrumentation.
/// Session work time is separate: it is the summed duration of local Agent
/// session logs whose cwd is inside the project.
/// Parallel Agent sessions used to be summed one by one, so two sessions in
/// the same project double-counted the overlapping hours. Scale the per-session
/// active minutes by the union/naive interval ratio; sessions that do not
/// overlap keep their original total.
fn dedup_session_minutes(spans: &[&crate::sessions::SessionWork]) -> i64 {
    let weight: i64 = spans.iter().map(|span| span.minutes.max(0)).sum();
    if spans.len() <= 1 {
        return weight;
    }
    let mut intervals: Vec<(i64, i64)> = spans
        .iter()
        .filter(|span| span.end_at > span.start_at)
        .map(|span| (span.start_at, span.end_at))
        .collect();
    if intervals.is_empty() {
        return weight;
    }
    intervals.sort_unstable();
    let mut union = 0i64;
    let (mut start, mut end) = intervals[0];
    for (next_start, next_end) in intervals.into_iter().skip(1) {
        if next_start <= end {
            end = end.max(next_end);
        } else {
            union += end - start;
            start = next_start;
            end = next_end;
        }
    }
    union += end - start;
    let naive: i64 = spans
        .iter()
        .map(|span| (span.end_at - span.start_at).max(0))
        .sum();
    if naive > 0 && union < naive {
        (weight as f64 * (union as f64 / naive as f64)).round() as i64
    } else {
        weight
    }
}

fn build_timings(
    projects: &[Project],
    todos: &[crate::models::TodoView],
    entries: &[LedgerEntry],
) -> Vec<crate::models::ProjectTiming> {
    let work = crate::sessions::work_spans_cached();
    let mut out = Vec::new();
    for project in projects {
        let mut open = 0usize;
        let mut doing = 0usize;
        let mut done = 0usize;
        let mut total_minutes = 0i64;
        let mut counted = 0i64;
        let mut last_at = String::new();
        let mut last_minutes = 0i64;
        for todo in todos.iter().filter(|t| t.project == project.name) {
            match todo.status.as_str() {
                "open" => open += 1,
                "doing" => doing += 1,
                "done" => done += 1,
                _ => {}
            }
            if todo.status != "done" {
                continue;
            }
            let (Ok(created), Ok(updated)) = (
                chrono::DateTime::parse_from_rfc3339(&todo.created_at),
                chrono::DateTime::parse_from_rfc3339(&todo.updated_at),
            ) else {
                continue;
            };
            let minutes = (updated - created).num_minutes().max(0);
            total_minutes += minutes;
            counted += 1;
            if todo.updated_at > last_at {
                last_at = todo.updated_at.clone();
                last_minutes = minutes;
            }
        }
        let base = project
            .path
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        let spans: Vec<&crate::sessions::SessionWork> = work
            .iter()
            .filter(|s| {
                let cwd = s.cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
                (!cwd.is_empty()
                    && (cwd == base || cwd.starts_with(&format!("{base}\\"))))
                    || (!s.project.is_empty() && s.project == project.name)
            })
            .collect();
        let session_count = spans.len();
        let session_minutes = dedup_session_minutes(&spans);
        let mut last_session_at = String::new();
        for span in spans {
            if span.updated_at > last_session_at {
                last_session_at = span.updated_at.clone();
            }
        }
        let ledger_minutes = ledger_active_minutes_iter(
            entries
                .iter()
                .filter(|entry| entry.project == project.name),
        );
        let today_minutes = ledger_active_minutes_iter(
            entries
                .iter()
                .filter(|entry| entry.project == project.name && entry_is_today(&entry.timestamp)),
        );
        if open + doing + done == 0 && session_count == 0 && ledger_minutes == 0 {
            continue;
        }
        out.push(crate::models::ProjectTiming {
            project: project.name.clone(),
            project_id: project.id.clone(),
            open_todos: open,
            doing_todos: doing,
            done_todos: done,
            avg_minutes: if counted > 0 { total_minutes / counted } else { 0 },
            last_done_at: last_at,
            last_minutes,
            session_minutes,
            session_count,
            last_session_at,
            ledger_minutes,
            today_minutes,
        });
    }
    out.sort_by(|a, b| {
        b.doing_todos
            .cmp(&a.doing_todos)
            .then(b.open_todos.cmp(&a.open_todos))
            .then(b.session_minutes.cmp(&a.session_minutes))
            .then(b.avg_minutes.cmp(&a.avg_minutes))
    });
    out
}

/// Estimated active time from ledger rhythm: consecutive records within
/// 10 minutes count as work; longer gaps are away time. This is the fallback
/// for Agents whose local session logs cannot be parsed (Trae, Cursor chats).
/// Kinds that describe work the Agent actually did. Imported Git history,
/// contract injection and push bookkeeping are backfill, not active time;
/// workspace_change is a live watcher event, so it counts as work.
fn counts_as_active_time(kind: &str) -> bool {
    !matches!(kind, "injection" | "git_commit" | "push_result")
}

fn ledger_active_minutes_iter<'a>(entries: impl Iterator<Item = &'a LedgerEntry>) -> i64 {
    let mut times: Vec<i64> = entries
        .filter(|entry| counts_as_active_time(&entry.kind))
        .filter_map(|entry| {
            chrono::DateTime::parse_from_rfc3339(&entry.timestamp)
                .ok()
                .map(|time| time.timestamp())
        })
        .collect();
    if times.is_empty() {
        return 0;
    }
    times.sort_unstable();
    let mut seconds = 0i64;
    // 10 分钟内的连续记录算作同一段专注时间，和 Agent 会话的判定一致。
    let mut clusters = 1i64;
    for pair in times.windows(2) {
        let gap = pair[1] - pair[0];
        if gap > 0 && gap <= 10 * 60 {
            seconds += gap;
        } else if gap > 10 * 60 {
            clusters += 1;
        }
    }
    (seconds / 60 + clusters).max(1)
}

/// 保留原有切片签名给文件尾部既有单测使用，避免运行期再为每个项目深拷贝账本。
#[cfg(test)]
fn ledger_active_minutes(entries: &[LedgerEntry]) -> i64 {
    ledger_active_minutes_iter(entries.iter())
}

fn today_active_minutes(entries: &[LedgerEntry]) -> i64 {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut count = 0usize;
    let minutes = ledger_active_minutes_iter(entries.iter().filter(|entry| {
        if !counts_as_active_time(&entry.kind) {
            return false;
        }
        let is_today = chrono::DateTime::parse_from_rfc3339(&entry.timestamp)
            .map(|time| {
                time.with_timezone(&chrono::Local)
                    .format("%Y-%m-%d")
                    .to_string()
                    == today
            })
            .unwrap_or(false);
        if is_today {
            count += 1;
        }
        is_today
    }));
    if minutes == 0 && count > 0 {
        1
    } else {
        minutes
    }
}



#[tauri::command]
pub async fn scan_agent_sessions(fresh: Option<bool>) -> Vec<AgentSession> {
    // Claude/Codex/WorkBuddy logs can be large; keep the blocking file walk
    // off the IPC worker and await it asynchronously.
    let force = fresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if force {
            sessions::scan_fresh()
        } else {
            sessions::scan()
        }
    })
    .await
    .unwrap_or_default()
}

/// 用户显式点「重新检测」时才询问支持 session/list 的 ACP CLI；
/// 打开工作台、后台未读轮询等路径只读本地缓存，不启动 CLI。
#[tauri::command]
pub async fn refresh_acp_sessions() -> Vec<AgentSession> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::acp_sessions::refresh_listed_sessions();
        sessions::scan_fresh()
    })
    .await
    .unwrap_or_default()
}

fn recent_project_agent(project_path: &str) -> Option<String> {
    let base = project_path
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    if base.is_empty() {
        return None;
    }
    sessions::scan()
        .into_iter()
        .filter(|s| {
            let cwd = s.cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
            !cwd.is_empty() && (cwd == base || cwd.starts_with(&format!("{base}\\")))
        })
        .max_by(|a, b| a.updated_at.cmp(&b.updated_at))
        .map(|s| s.agent_id)
}

/// GUI agents paste plain text, not a file. Keep it to the task plus the two
/// completion writes so the clipboard never carries the full contract/persona.
fn copy_text_to_clipboard(text: &str) {
    let _ = crate::platform::copy_text(text);
}

fn clipboard_task_text(
    todo: &TodoView,
    project: &Project,
    todo_id: &str,
    extra: &str,
) -> String {
    format!(
        "Log Trace 待办 todo:{id}\n项目：{project}\n目录：{path}\n{extra}\n任务：{content}\n\n完成后：\n1. 在项目根目录写 .logtrace/todo-{id}.json，内容 {{\"status\":\"done\",\"summary\":\"一句话结果\"}}\nLog Trace 会自动把它合并成 todo_update；不要重复写 ledger.jsonl，也不要 commit / push。",
        id = todo_id,
        project = project.name,
        path = project.path,
        content = todo.content.replace('\n', " "),
    )
}

/// Agents that cannot write `~/.agent-ledger` (sandboxed IDE chats) can still
/// write inside the project. This turns `.logtrace/todo-<id>.json` into the
/// missing todo_update so completion does not depend on home-directory access.
fn consume_project_result(todo_id: &str, project_path: &str, project_name: &str) -> bool {
    // Two watchers (manual + supervisor) may race on the same result file.
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    let _guard = LOCK.get_or_init(|| Mutex::new(())).lock();
    let file = Path::new(project_path)
        .join(".logtrace")
        .join(format!("todo-{todo_id}.json"));
    let Ok(raw) = fs::read_to_string(&file) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let status = value
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("done");
    if status != "done" && status != "failed" {
        return false;
    }
    let agent = value
        .get("agent")
        .and_then(|v| v.as_str())
        .unwrap_or("Agent");
    let summary = value
        .get("summary")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let update = crate::models::LedgerEntry {
        kind: "todo_update".into(),
        timestamp: paths::now_iso(),
        project: project_name.to_string(),
        agent: agent.to_string(),
        todo_id: todo_id.to_string(),
        status: status.to_string(),
        summary: summary.clone(),
        source: "workbench".into(),
        ..Default::default()
    };
    if ledger::append_entry(&update).is_err() {
        return false;
    }
    if !summary.trim().is_empty() {
        let record = crate::models::LedgerEntry {
            kind: "agent_record".into(),
            timestamp: paths::now_iso(),
            project: project_name.to_string(),
            agent: agent.to_string(),
            summary: summary.chars().take(80).collect(),
            source: "workbench".into(),
            ..Default::default()
        };
        let _ = ledger::append_entry(&record);
    }
    let _ = todos::update(todo_id, if status == "done" { "done" } else { "failed" }, None);
    let _ = fs::remove_file(&file);
    true
}

/// Emit one completion toast per todo. Manual and AI-supervised watchers can
/// both observe the same todo_update, so duplicates are filtered here.
fn emit_todo_done(app: &tauri::AppHandle, todo_id: &str, project: &str, content: &str) {
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let seen = SEEN.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut set) = seen.lock() {
        if !set.insert(todo_id.to_string()) {
            return;
        }
    }
    let _ = app.emit(
        "todo-done",
        serde_json::json!({ "id": todo_id, "project": project, "content": content }),
    );
    let title = format!("待办已完成 · {}", project);
    let body: String = content.chars().take(120).collect();
    crate::notifications::push_and_notify(
        Some(app),
        Some(&format!("todo:done:{todo_id}")),
        "todo_done",
        &title,
        &body,
        "",
        "",
        "/todos",
    );
}

/// Watch the project result file for GUI agents (Copilot, Doubao, IDE chats)
/// that never get a CLI exit marker. Stops as soon as the todo is done.
fn watch_project_result(
    app: tauri::AppHandle,
    todo_id: String,
    project_path: String,
    project_name: String,
) {
    std::thread::spawn(move || {
        for _ in 0..1800 {
            std::thread::sleep(std::time::Duration::from_secs(4));
            let entries = ledger::load_entries();
            match todos::build(&entries).into_iter().find(|t| t.id == todo_id) {
                Some(t) if t.status == "done" => {
                    emit_todo_done(&app, &todo_id, &project_name, &t.content);
                    return;
                }
                None => return,
                _ => {}
            }
            if consume_project_result(&todo_id, &project_path, &project_name) {
                if let Some(t) = todos::build(&ledger::load_entries())
                    .into_iter()
                    .find(|t| t.id == todo_id)
                {
                    emit_todo_done(&app, &todo_id, &project_name, &t.content);
                }
                let _ = app.emit("ledger-changed", ());
                return;
            }
        }
    });
}

#[tauri::command]
pub fn gateway_status() -> crate::gateway::GatewayStatus {
    crate::gateway::status()
}

#[tauri::command]
pub fn gateway_hijack_status() -> crate::gateway_hijack::HijackStatus {
    crate::gateway_hijack::status()
}

#[tauri::command]
pub fn gateway_hijack_enable(
    window: tauri::WebviewWindow,
    port: Option<u16>,
) -> Result<crate::gateway_hijack::HijackStatus, String> {
    require_main_window(&window)?;
    let config = ledger::load_config();
    let port = port.unwrap_or(config.gateway_port);
    if !crate::gateway::status().running {
        crate::gateway::start(port)?;
    }
    crate::gateway_hijack::enable(port)
}

#[tauri::command]
pub fn gateway_hijack_disable(
    window: tauri::WebviewWindow,
) -> Result<crate::gateway_hijack::HijackStatus, String> {
    require_main_window(&window)?;
    crate::gateway_hijack::disable()
}

/// Ask Windows for an elevated one-shot firewall rule for the companion port.
#[tauri::command]
pub fn open_companion_firewall(window: tauri::WebviewWindow) -> Result<String, String> {
    // 非 Windows 平台不使用 netsh/UAC，引导用户按系统方式放行端口。
    #[cfg(not(windows))]
    return {
        let _ = &window;
        Ok(if cfg!(target_os = "macos") {
            "macOS 首次监听局域网时会由系统弹窗询问网络权限；若手机仍无法访问，请在「系统设置 → 网络 → 防火墙」中允许 Log Trace。".into()
        } else {
            format!(
                "Linux 不会自动修改防火墙。请按发行版放行伴侣端口，例如：sudo ufw allow {}/tcp",
                ledger::load_config().companion_port
            )
        })
    };
    #[cfg(windows)]
    {
        require_main_window(&window)?;
        // The companion can fall back to the next free port when another process
        // owns the configured one; open the port it actually bound.
        let status = crate::companion::status();
        let port = if status.running && status.port > 0 {
            status.port
        } else {
            ledger::load_config().companion_port
        };
        let scripts = paths::ledger_home().join("scripts");
        fs::create_dir_all(&scripts).map_err(|e| format!("创建脚本目录失败：{e}"))?;
        let script_path = scripts.join("allow-companion-firewall.ps1");
        let script = format!(
            "$name = 'Log Trace Companion ({port})'\nRemove-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue\nNew-NetFirewallRule -DisplayName $name -Direction Inbound -LocalPort {port} -Protocol TCP -Action Allow -Profile Private\nWrite-Host 'Log Trace 防火墙规则已添加' -ForegroundColor Green\nStart-Sleep -Seconds 2\n"
        );
        crate::platform::write_script(&script_path, &script).map_err(|e| format!("写入防火墙脚本失败：{e}"))?;
        let escaped = script_path.to_string_lossy().replace('\'', "''");
        let mut cmd = std::process::Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-Command",
            &format!(
                "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','{escaped}'"
            ),
        ]);
        crate::platform::hide_console(&mut cmd);
        cmd.spawn().map_err(|e| format!("请求管理员权限失败：{e}"))?;
        Ok("已请求管理员权限；请在 UAC 弹窗中允许，规则只对专用网络开放伴侣端口".into())
    }
}

#[tauri::command]
pub fn companion_status() -> crate::companion::CompanionStatus {
    crate::companion::status()
}

#[tauri::command]
pub fn companion_restart(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<crate::companion::CompanionStatus, String> {
    require_main_window(&window)?;
    crate::companion::stop();
    let config = ledger::load_config();
    if config.companion_enabled {
        crate::companion::start(app, config.companion_port, config.companion_lan)?;
    }
    Ok(crate::companion::status())
}

#[tauri::command]
pub fn companion_devices(
    window: tauri::WebviewWindow,
) -> Result<Vec<crate::companion::DeviceView>, String> {
    require_main_window(&window)?;
    Ok(crate::companion::devices())
}

/// Generate a short-lived pairing QR. The secret lives only in the QR payload
/// and in the device record; nothing is copied into URLs or global tokens.
#[tauri::command]
pub fn companion_pair_device(
    window: tauri::WebviewWindow,
    name: Option<String>,
    scopes: Option<Vec<String>>,
    mode: Option<String>,
) -> Result<crate::companion::PairingInfo, String> {
    require_main_window(&window)?;
    crate::companion::create_pairing(name, scopes, mode)
}

#[tauri::command]
pub fn companion_revoke_device(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    require_main_window(&window)?;
    crate::companion::revoke_device(&id)
}

#[tauri::command]
pub fn companion_rotate_device(
    window: tauri::WebviewWindow,
    id: String,
    mode: Option<String>,
) -> Result<crate::companion::PairingInfo, String> {
    require_main_window(&window)?;
    crate::companion::rotate_device(&id, mode)
}

#[tauri::command]
pub fn gateway_restart() -> Result<crate::gateway::GatewayStatus, String> {
    let config = ledger::load_config();
    crate::gateway::stop();
    if config.gateway_enabled {
        crate::gateway::start(config.gateway_port)?;
    }
    Ok(crate::gateway::status())
}

#[tauri::command]
pub fn relay_status() -> crate::relay::RelayStatus {
    crate::relay::status()
}

/// 公共中继的连接状态：地址来自配置，连接状态来自后台线程。
#[tauri::command]
pub fn remote_relay_status() -> crate::relay_remote::RemoteRelayStatus {
    crate::relay_remote::status()
}

/// 改完中继域名后立即重连，不用重启应用。这是一个显式动作：同时打开
/// 「公共中继」开关并落盘，之后启动才会自动连接。
#[tauri::command]
pub fn remote_relay_restart() -> Result<crate::relay_remote::RemoteRelayStatus, String> {
    crate::relay_remote::stop();
    let mut config = ledger::load_config();
    let custom = config.relay_remote_base.trim();
    let base = if custom.is_empty() {
        crate::DEFAULT_RELAY_BASE.to_string()
    } else {
        custom.trim_end_matches('/').to_string()
    };
    if base.is_empty() {
        return Ok(crate::relay_remote::status());
    }
    if !config.relay_remote_enabled {
        config.relay_remote_enabled = true;
        let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        fs::write(paths::config_file(), json).map_err(|e| format!("保存配置失败：{e}"))?;
    }
    if config.companion_enabled {
        let url = crate::relay_remote::ensure_room(&base)?;
        crate::relay_remote::start(&url)?;
    }
    Ok(crate::relay_remote::status())
}

#[tauri::command]
pub fn relay_restart(
    window: tauri::WebviewWindow,
) -> Result<crate::relay::RelayStatus, String> {
    require_main_window(&window)?;
    crate::relay::stop();
    let config = ledger::load_config();
    if config.relay_enabled {
        crate::relay::start(&config)?;
    }
    Ok(crate::relay::status())
}

#[tauri::command]
pub fn autostart_status() -> bool {
    crate::platform::autostart_status()
}

#[tauri::command]
pub fn autostart_set(enabled: bool) -> Result<bool, String> {
    crate::platform::autostart_set(enabled)
}

struct RunTodoOutcome {
    message: String,
    agent: String,
    /// "cli" | "gui" | "folder"
    mode: &'static str,
    /// Written by the launcher script when the CLI agent exits, so AI
    /// supervision can stop waiting instead of polling for 24 hours.
    exit_marker: Option<String>,
    project_path: String,
    project_name: String,
}

fn assistant_task_registry() -> &'static Mutex<Vec<AssistantTaskView>> {
    static TASKS: OnceLock<Mutex<Vec<AssistantTaskView>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(Vec::new()))
}

fn assistant_task_upsert(app: &tauri::AppHandle, task: AssistantTaskView) {
    if let Ok(mut list) = assistant_task_registry().lock() {
        if let Some(existing) = list.iter_mut().find(|t| t.id == task.id) {
            *existing = task;
        } else {
            if list.len() >= 30 {
                list.remove(0);
            }
            list.push(task);
        }
    }
    let _ = app.emit("assistant-task-changed", ());
}

fn assistant_task_update(
    app: &tauri::AppHandle,
    task_id: &str,
    stage: &str,
    agent: Option<&str>,
    message: &str,
) {
    if let Ok(mut list) = assistant_task_registry().lock() {
        if let Some(task) = list.iter_mut().find(|t| t.id == task_id) {
            task.stage = stage.to_string();
            if let Some(agent) = agent {
                task.agent = agent.to_string();
            }
            task.message = message.chars().take(160).collect();
            task.updated_at = paths::now_iso();
        }
    }
    let _ = app.emit("assistant-task-changed", ());
}

/// Live view of AI-dispatched tasks, used by the assistant side panel.
#[tauri::command]
pub fn list_assistant_tasks() -> Vec<AssistantTaskView> {
    let mut list = assistant_task_registry()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    list.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    list
}

/// Detected Agent id from the newest ledger record of this project. Used as
/// the default executor after the "自动" option was removed from the UI.
fn last_ledger_agent_id(project: &Project) -> Option<String> {
    let entries = ledger::load_entries();
    let last = entries
        .iter()
        .filter(|e| {
            e.project == project.name
                && (e.kind == "agent_record" || e.kind == "commit_result")
        })
        .max_by(|a, b| a.timestamp.cmp(&b.timestamp))?;
    if last.agent.trim().is_empty()
        || last.agent == "Log Trace"
        || last.agent == "通用契约"
    {
        return None;
    }
    detection::AGENTS
        .iter()
        .find(|a| {
            a.name.eq_ignore_ascii_case(&last.agent)
                || a.id.eq_ignore_ascii_case(&last.agent)
        })
        .map(|a| a.id.to_string())
}

/// Resolve the Agent that would execute this project's todo, without launching.
fn choose_todo_agent(
    project: &Project,
    agent_id: Option<String>,
    prefer_cli: bool,
) -> Option<crate::models::DetectedAgent> {
    fn push_candidate(candidates: &mut Vec<String>, id: String) {
        if !id.is_empty() && id != "__universal__" && !candidates.contains(&id) {
            candidates.push(id);
        }
    }
    let agents = detection::detect_all_cached();
    // An agent id passed by the caller is absolute, even when it is a GUI
    // agent. The project executor is only a preference: phone-triggered runs
    // may move a GUI executor behind installed CLIs so work actually starts.
    let mut explicit: Vec<String> = Vec::new();
    if let Some(id) = agent_id {
        push_candidate(&mut explicit, id);
    }

    let mut fallback: Vec<String> = Vec::new();
    push_candidate(&mut fallback, project.executor_agent.clone());
    // Agents the user explicitly attached during project registration come
    // next; then the one that actually has the newest session in this folder.
    // Otherwise a previous one-off OpenCode run could outrank the IDE the user
    // really works in.
    for id in &project.agents {
        push_candidate(&mut fallback, id.clone());
    }
    if let Some(id) = recent_project_agent(&project.path) {
        push_candidate(&mut fallback, id);
    }
    if let Some(id) = last_ledger_agent_id(project) {
        push_candidate(&mut fallback, id);
    }
    // Fallbacks are appended, not gated on "project has an agent": a declared
    // executor can be installed-but-not-launchable (Doubao before its shortcut
    // was detected), and that must not dead-end the todo.
    let lower_path = project.path.to_lowercase();
    if lower_path.contains("\\doubao\\chats\\") || lower_path.contains("/doubao/chats/") {
        push_candidate(&mut fallback, "doubao".to_string());
    }
    for id in detection::project_hints(&project.path) {
        push_candidate(&mut fallback, id);
    }
    for id in detection::running_agent_ids() {
        push_candidate(&mut fallback, id);
    }
    for id in [
        "doubao",
        "trae-cn",
        "trae",
        "cursor",
        "windsurf",
        "qoder-cn",
        "qoder",
        "codebuddy",
        "codex",
        "claude-code",
        "gemini-cli",
        "opencode",
        "aider",
    ] {
        push_candidate(&mut fallback, id.to_string());
    }
    fallback.retain(|id| !explicit.contains(id));

    let mut candidates = explicit;
    if candidates.is_empty() {
        // The project's declared executor is a user decision, not a transient
        // preference. Keep it ahead of the CLI partition even for phone-triggered
        // runs, otherwise a Doubao project silently opens OpenCode.
        let declared = project.executor_agent.trim().to_string();
        if !declared.is_empty() {
            fallback.retain(|id| *id != declared);
            candidates.push(declared);
        }
        if prefer_cli {
            // GUI agents can only receive a clipboard prompt, so try installed
            // CLIs next for unattended runs.
            let (cli, gui): (Vec<String>, Vec<String>) = fallback
                .into_iter()
                .partition(|id| {
                    agents
                        .iter()
                        .any(|agent| &agent.id == id && agent.installed && agent.command.is_some())
                });
            candidates.extend(cli);
            candidates.extend(gui);
        } else {
            candidates.extend(fallback);
        }
    }

    candidates.iter().find_map(|id| {
        let agent = agents.iter().find(|a| &a.id == id && a.installed)?;
        let can_cli = agent.command.is_some();
        let can_gui = detection::launcher_for(agent).is_some();
        if can_cli || can_gui {
            Some(agent.clone())
        } else {
            None
        }
    })
}

#[tauri::command]
pub fn preview_todo_agent(todo_id: String) -> Result<String, String> {
    let entries = ledger::load_entries();
    let todo = todos::build(&entries)
        .into_iter()
        .find(|t| t.id == todo_id)
        .ok_or("待办不存在")?;
    let project = projects::load_projects()
        .into_iter()
        .find(|p| p.name == todo.project)
        .ok_or("待办对应的项目未登记")?;
    Ok(match choose_todo_agent(&project, None, false) {
        Some(agent) => format!(
            "{}（{}）",
            agent.name,
            if agent.command.is_some() { "CLI" } else { "IDE" }
        ),
        None => "未检测到可启动的项目 Agent".to_string(),
    })
}

#[tauri::command]
pub async fn run_todo(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    todo_id: String,
    agent_id: Option<String>,
) -> Result<String, String> {
    require_main_window(&window)?;
    // Desktop runs honour the Agent the user actually works with, including
    // IDEs. Preferring CLIs here used to open OpenCode for a Trae project.
    // 视觉派单包含多次截图与模型请求，放到阻塞线程池，避免冻结主窗口。
    tauri::async_runtime::spawn_blocking(move || run_todo_with(app, todo_id, agent_id, false))
        .await
        .map_err(|e| format!("派发线程异常：{e}"))?
}

/// Same launch path without the main-window check, used by the mobile
/// companion. Only capture/run/stop are exposed there; no arbitrary shell.
pub(crate) fn run_todo_remote_agent(
    app: tauri::AppHandle,
    todo_id: String,
    agent_id: Option<String>,
) -> Result<String, String> {
    // Phone-triggered runs keep preferring an installed CLI, because nobody is
    // in front of the desktop to paste a clipboard prompt into an IDE.
    run_todo_with(app, todo_id, agent_id, true)
}

fn run_todo_with(
    app: tauri::AppHandle,
    todo_id: String,
    agent_id: Option<String>,
    prefer_cli: bool,
) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let watch_id = todo_id.clone();
    let outcome = run_todo_inner(todo_id, agent_id, None, prefer_cli)?;
    watch_project_result(
        app.clone(),
        watch_id.clone(),
        outcome.project_path.clone(),
        outcome.project_name.clone(),
    );
    if let Some(marker) = outcome.exit_marker.clone() {
        watch_manual_todo_exit(
            app,
            watch_id,
            marker,
            outcome.project_path,
            outcome.project_name,
        );
    }
    Ok(outcome.message)
}

/// Manual executions are not supervised by the AI task panel, but they still
/// need to end visibly when the CLI exits without writing todo_update done.
fn watch_manual_todo_exit(
    app: tauri::AppHandle,
    todo_id: String,
    marker: String,
    project_path: String,
    project_name: String,
) {
    std::thread::spawn(move || {
        for _ in 0..17280 {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let entries = ledger::load_entries();
            match todos::build(&entries)
                .into_iter()
                .find(|t| t.id == todo_id)
            {
                Some(t) if t.status == "done" => {
                    emit_todo_done(&app, &todo_id, &project_name, &t.content);
                    return;
                }
                None => return,
                _ => {}
            }
            // A sandboxed agent may only be able to write inside the project.
            if consume_project_result(&todo_id, &project_path, &project_name) {
                if let Some(t) = todos::build(&ledger::load_entries())
                    .into_iter()
                    .find(|t| t.id == todo_id)
                {
                    emit_todo_done(&app, &todo_id, &project_name, &t.content);
                }
                let _ = app.emit("ledger-changed", ());
                return;
            }
            if !Path::new(&marker).exists() {
                continue;
            }
            // Agents may exit before their ledger append is flushed. Poll for
            // up to 30 seconds instead of failing on the first 2-second check;
            // this was marking successful OpenCode runs as failed.
            for _ in 0..15 {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let entries = ledger::load_entries();
                if let Some(t) = todos::build(&entries).into_iter().find(|t| t.id == todo_id) {
                    if t.status == "done" {
                        emit_todo_done(&app, &todo_id, &project_name, &t.content);
                        return;
                    }
                }
                if consume_project_result(&todo_id, &project_path, &project_name) {
                    if let Some(t) = todos::build(&ledger::load_entries())
                        .into_iter()
                        .find(|t| t.id == todo_id)
                    {
                        emit_todo_done(&app, &todo_id, &project_name, &t.content);
                    }
                    let _ = app.emit("ledger-changed", ());
                    return;
                }
            }
            let code = fs::read_to_string(&marker)
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| "?".into());
            let _ = todos::record_failure(
                &todo_id,
                &format!("Agent 退出码 {code}，且未回写完成"),
            );
            let _ = app.emit(
                "todo-failed",
                serde_json::json!({ "id": todo_id, "exitCode": code }),
            );
            crate::notifications::push_and_notify(
                Some(&app),
                Some(&format!("todo:failed:{todo_id}:exit:{code}")),
                "todo_failed",
                "待办执行失败",
                &format!("{project_name}：Agent 退出码 {code}"),
                "",
                "",
                "/todos",
            );
            let content = todos::build(&ledger::load_entries())
                .into_iter()
                .find(|t| t.id == todo_id)
                .map(|t| t.content)
                .unwrap_or_default();
            let _ = content;
            let _ = app.emit("ledger-changed", ());
            return;
        }
    });
}

/// Shared launcher used by the plain "执行" button and by AI dispatch.
fn run_todo_inner(
    todo_id: String,
    agent_id: Option<String>,
    ai_brief: Option<String>,
    prefer_cli: bool,
) -> Result<RunTodoOutcome, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let entries = ledger::load_entries();
    let todo = todos::build(&entries)
        .into_iter()
        .find(|t| t.id == todo_id)
        .ok_or("待办不存在")?;
    if !todo.blocked_by.is_empty() {
        return Err(format!(
            "待办被依赖阻塞：先完成 {}（或调整依赖）",
            todo.blocked_by.join(", ")
        ));
    }
    let project = projects::load_projects()
        .into_iter()
        .find(|p| p.name == todo.project)
        .ok_or("待办对应的项目未登记")?;
    ensure_project_allowed(&project)?;
    if !std::path::Path::new(&project.path).is_dir() {
        return Err("项目目录不存在".into());
    }

    // The project's declared Agent always wins; a stray recent Claude Code
    // session must never hijack another project.
    let chosen = choose_todo_agent(&project, agent_id, prefer_cli);
    // IDE / desktop / extension agents are always opened through their
    // launcher. Detection may also expose a `cursor`/`trae` shell command, but
    // running it in a terminal just exits immediately and marks the todo
    // failed, so only `cli` agents use the terminal path.
    let is_gui = chosen
        .as_ref()
        .map(|agent| agent.category != "cli")
        .unwrap_or(false);
    // 桌面助手（豆包 / WorkBuddy / Cindy 等）不一定会打开项目目录，读不到项目内
    // 任务文件，只能走剪贴板/聊天框内联文本；CLI、IDE 与 IDE 扩展可以读项目文件。
    let project_file_capable = chosen
        .as_ref()
        .map(|agent| agent.category != "desktop")
        .unwrap_or(false);
    let safe_id: String = todo_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let stem = if safe_id.is_empty() { "task" } else { &safe_id };

    // 常驻人设/技能已经由 Log Trace 写进 Agent 会自动读取的全局指令、原生技能目录
    // 或项目规则文件；只有在目标 Agent 没有任何文件入口（例如桌面助手）时，才把
    // 常驻人设内联进任务提示，避免同一份人设在提示词里重复出现。
    let context_on_files = chosen
        .as_ref()
        .map(|agent| injector::resident_context_on_files(&agent.id, &project.path))
        .unwrap_or(false);
    let runtime_persona = if context_on_files {
        String::new()
    } else {
        chosen
            .as_ref()
            .map(|agent| injector::runtime_persona(&agent.id))
            .unwrap_or_default()
    };
    let agent_skills = if context_on_files {
        String::new()
    } else {
        chosen
            .as_ref()
            .map(|agent| injector::runtime_skill_index(&agent.id))
            .unwrap_or_default()
    };

    let mut contract_files: Vec<String> = Vec::new();
    for id in &project.agents {
        for file in injector::instructions_for(id) {
            if !contract_files.contains(&file) {
                contract_files.push(file);
            }
        }
    }
    let contract_hint = if contract_files.is_empty() {
        "项目契约（AGENTS.md / CLAUDE.md）".to_string()
    } else {
        format!("项目契约（{}）", contract_files.join(" / "))
    };
    let brief_block = ai_brief
        .as_deref()
        .map(|brief| format!("\nAI 助理拆解（供参考，不必逐字复述）：\n{brief}\n"))
        .unwrap_or_default();
    let task_persona = crate::task_personas::get(&todo_id);
    let task_skills = crate::skills::by_ids(&task_persona.skill_ids);
    // 任务级人设与技能只作用于当前待办，不写进常驻规则文件；可读文件的 Agent
    // 改读项目内 .logtrace/todo-<id>.persona.md / .skills.md，提示词里只留文件指针。
    // 读不到文件的桌面助手才退回内联文本。
    let task_dir = Path::new(&project.path).join(".logtrace");
    if project_file_capable && (!task_persona.content.trim().is_empty() || !task_skills.is_empty()) {
        fs::create_dir_all(&task_dir).map_err(|e| format!("创建任务目录失败：{e}"))?;
    }
    let task_block = if task_persona.content.trim().is_empty() {
        String::new()
    } else if project_file_capable {
        let file = task_dir.join(format!("todo-{stem}.persona.md"));
        let body = format!(
            "# 本次任务专属人设（仅本次任务，优先于项目通用偏好，但不得违反共享身份）\n\n{}\n",
            task_persona.content.trim()
        );
        fs::write(&file, body).map_err(|e| format!("写入任务人设失败：{e}"))?;
        format!(
            "\n本次任务专属人设：先读取 `{}` 并遵循（仅本次任务，优先于项目通用偏好，但不得违反共享身份）。\n",
            file.display()
        )
    } else {
        format!(
            "\n任务人设（仅本次任务，优先于项目通用偏好，但不得违反共享身份）：\n{}\n",
            task_persona.content
        )
    };
    let skill_block = if task_skills.is_empty() {
        String::new()
    } else if project_file_capable {
        let file = task_dir.join(format!("todo-{stem}.skills.md"));
        let mut body = String::from("# 本次任务专属技能（完整内容在本文件内，按需读取执行）\n\n");
        for skill in &task_skills {
            body.push_str(&format!(
                "## {}\n- 来源：{}\n\n{}\n\n---\n\n",
                skill.name,
                skill.path,
                crate::skills::excerpt(&skill.content, 4000)
            ));
        }
        fs::write(&file, body).map_err(|e| format!("写入任务技能失败：{e}"))?;
        format!(
            "\n本任务专属技能：先读取 `{}`（已包含技能说明与正文）。\n",
            file.display()
        )
    } else if is_gui {
        // 无文件入口的 GUI 助手只能接收纯文本，给精简版技能说明。
        let mut out = String::from("\n本任务技能（精简版；完整内容在 Log Trace 技能库）：\n");
        let mut budget = 2400usize;
        for skill in &task_skills {
            if budget == 0 {
                break;
            }
            let text = crate::skills::excerpt(&skill.content, budget.min(1200));
            budget = budget.saturating_sub(text.chars().count());
            out.push_str(&format!("\n【{}】\n{}\n", skill.name, text));
        }
        out
    } else {
        let mut out = String::from("\n本任务技能（按需读取对应文件，不要全文抄进回答）：\n");
        for skill in &task_skills {
            out.push_str(&format!("- {}：{}\n", skill.name, skill.path));
        }
        out
    };
    let attachment_block = if todo.attachments.is_empty() {
        String::new()
    } else {
        let mut out = String::from("\n本任务附件（本地绝对路径，按需读取/查看）：\n");
        for item in &todo.attachments {
            out.push_str(&format!(
                "- {}（{}，{} 字节）：{}\n",
                item.name, item.kind, item.size, item.path
            ));
        }
        out
    };
    let prompt = format!(
        "执行 Log Trace 待办 {id}：{content}\n项目：{name}\n工作目录：{path}\n{brief_block}{runtime_persona}{task_block}{skill_block}{attachment_block}\n完成标准：完成工作并检查改动；按{contract_hint}，只在项目根目录写 .logtrace/todo-{id}.json（Log Trace 会自动合并为 todo_update，不要重复写账本）；不要自行 commit / push。",
        id = todo.id,
        content = todo.content.replace('\n', " "),
        name = project.name,
        path = project.path,
    );

    let scripts = paths::ledger_home().join("scripts");
    fs::create_dir_all(&scripts).map_err(|e| format!("创建脚本目录失败：{e}"))?;
    let prompt_file = scripts.join(format!("todo-{stem}.md"));
    fs::write(&prompt_file, &prompt).map_err(|e| format!("写入任务文件失败：{e}"))?;

    // 非 CLI 且能读项目文件的 Agent（IDE / 扩展）：把完整任务写进项目内
    // .logtrace/todo-<id>.task.md，只往聊天框/剪贴板放文件指针，不把
    // 长提示词和人设重复塞进输入框。
    let project_task_file = if is_gui && project_file_capable {
        let dir = Path::new(&project.path).join(".logtrace");
        fs::create_dir_all(&dir).map_err(|e| format!("创建任务目录失败：{e}"))?;
        let file = dir.join(format!("todo-{stem}.task.md"));
        fs::write(&file, &prompt).map_err(|e| format!("写入任务文件失败：{e}"))?;
        Some(file)
    } else {
        None
    };
    let gui_extra = format!(
        "{runtime_persona}{agent_skills}{task_block}{skill_block}{attachment_block}"
    );
    let clipboard_text = if let Some(file) = &project_task_file {
        format!(
            "Log Trace 待办 todo:{todo_id}\n项目：{name}\n目录：{path}\n请读取项目内任务文件 `{rel}`（绝对路径：{abs}）并按其中要求执行。\n完成后：在项目根目录写 .logtrace/todo-{todo_id}.json，内容 {{\"status\":\"done\",\"summary\":\"一句话结果\"}}；不要 commit / push。",
            name = project.name,
            path = project.path,
            rel = format!(".logtrace/todo-{stem}.task.md"),
            abs = file.display(),
        )
    } else {
        clipboard_task_text(&todo, &project, &todo_id, &gui_extra)
    };

    let Some(agent) = chosen else {
        // Nothing runnable: never jump to Explorer on its own. Mark the todo
        // failed so it is visible instead of silently staying "doing".
        copy_text_to_clipboard(&clipboard_text);
        let _ = todos::record_failure(&todo_id, "项目没有可启动的 Agent");
        let _ = todos::record_dispatch(&todo_id, "", "未派单：没有可启动的 Agent");
        return Ok(RunTodoOutcome {
            message: format!(
                "项目「{}」没有可启动的 Agent。任务已复制到剪贴板（也保存在 {}）；请先在项目页指定执行 Agent，或把待办放到代码项目。",
                project.name,
                prompt_file.to_string_lossy()
            ),
            agent: String::new(),
            mode: "folder",
            exit_marker: None,
            project_path: project.path.clone(),
            project_name: project.name.clone(),
        });
    };

    if agent.category == "cli" {
    if let Some(exe) = &agent.command {
        prepare_cli_project_trust(&agent.id, &project.path);
        let marker = scripts.join(format!("todo-{stem}.exit"));
        let pid_file = scripts.join(format!("todo-{stem}.pid"));
        let _ = fs::remove_file(&marker);
        let _ = fs::remove_file(&pid_file);
        acquire_project_lock(&project.id, &todo_id)?;
        let invocation = interactive_invocation(&agent.id, &prompt_file.to_string_lossy());
        // Todos run in a real terminal window: the CLI is a full-screen TUI
        // whose cursor control cannot be rendered inside Log Trace. Known CLIs
        // start their interactive session with a short pointer to the task
        // file, so the conversation stays open for follow-up work.
        // 非 Windows 启动脚本需要的环境变量：只注入当前进程里还没设置的那些，
        // 避免覆盖用户自己的 Base URL。
        let mut posix_env: Vec<(String, String)> = Vec::new();
        if let Some((openai, anthropic)) = crate::gateway::agent_env(&project.name) {
            for (key, value) in [
                ("OPENAI_BASE_URL", openai.clone()),
                ("OPENAI_API_BASE", openai),
                ("ANTHROPIC_BASE_URL", anthropic),
            ] {
                if value.is_empty() {
                    continue;
                }
                let already_set = std::env::var_os(key)
                    .map(|value| !value.is_empty())
                    .unwrap_or(false);
                if !already_set {
                    posix_env.push((key.to_string(), value));
                }
            }
            posix_env.push((
                "LOGTRACE_REPORT_TOKEN".to_string(),
                crate::gateway::report_token().to_string(),
            ));
        }
        let script = if cfg!(windows) {
            let exe = exe.replace('\'', "''");
            let prompt_path = prompt_file.to_string_lossy().replace('\'', "''");
            let (invoke, start) = if let Some(args) = invocation.as_ref() {
                // Pre-quote every argument: `Start-Process -ArgumentList` joins
                // an array with plain spaces, which used to split the prompt
                // into multiple argv entries (OpenCode then showed its help).
                let argline = args
                    .iter()
                    .map(|arg| process::win_quote_arg(arg))
                    .collect::<Vec<_>>()
                    .join(" ");
                let start = format!(
                    "$proc = Start-Process -FilePath '{exe}' -ArgumentList '{}' -NoNewWindow -PassThru\n",
                    argline.replace('\'', "''")
                );
                (String::new(), start)
            } else {
                // Unknown CLI: never pass the prompt as an argument and never type
                // into the screen. The task file path is shown in the terminal and
                // the full task is on the clipboard.
                copy_text_to_clipboard(&clipboard_text);
                let invoke = format!(
                    "Write-Host 'Log Trace · 任务文件：{prompt_path}' -ForegroundColor Yellow\nWrite-Host '任务已复制到剪贴板，可在 Agent 中粘贴；完成后按契约回写 todo done。' -ForegroundColor DarkGray\n"
                );
                let start = format!(
                    "$proc = Start-Process -FilePath '{exe}' -NoNewWindow -PassThru\n"
                );
                (invoke, start)
            };
            let marker_lit = marker.to_string_lossy().replace('\'', "''");
            let pid_lit = pid_file.to_string_lossy().replace('\'', "''");
            let lock_lit = project_lock_path(&project.id)
                .to_string_lossy()
                .replace('\'', "''");
            let mut env_block = format!(
                "$env:LOGTRACE_TODO_ID = '{id}'\n$env:LOGTRACE_PROJECT = '{project}'\n",
                id = todo_id.replace('\'', "''"),
                project = project.name.replace('\'', "''"),
            );
            if let Some((openai, anthropic)) = crate::gateway::agent_env(&project.name) {
                // Keep the user's own base URL; the local gateway is only a default.
                for (key, value) in [
                    ("OPENAI_BASE_URL", openai.clone()),
                    ("OPENAI_API_BASE", openai),
                    ("ANTHROPIC_BASE_URL", anthropic),
                ] {
                    if value.is_empty() {
                        continue;
                    }
                    let already_set = std::env::var_os(key)
                        .map(|value| !value.is_empty())
                        .unwrap_or(false);
                    if !already_set {
                        env_block.push_str(&format!(
                            "if (-not $env:{key}) {{ $env:{key} = '{}' }}\n",
                            value.replace('\'', "''")
                        ));
                    }
                }
                // Hooks started by the agent can authenticate /logtrace/report.
                env_block.push_str(&format!(
                    "$env:LOGTRACE_REPORT_TOKEN = '{}'\n",
                    crate::gateway::report_token()
                ));
            }
            format!(
                "$ErrorActionPreference = 'Continue'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$OutputEncoding = [System.Text.Encoding]::UTF8\nSet-Location -LiteralPath '{path}'\n{env_block}Write-Host 'Log Trace · 正在启动 {name}' -ForegroundColor Cyan\n{invoke}{start}Set-Content -LiteralPath '{pid}' -Value $proc.Id -Encoding ASCII\n$proc.WaitForExit()\n$code = if ($null -ne $proc.ExitCode) {{ $proc.ExitCode }} else {{ 0 }}\nSet-Content -LiteralPath '{marker}' -Value $code -Encoding ASCII\nRemove-Item -LiteralPath '{pid}' -ErrorAction SilentlyContinue\nRemove-Item -LiteralPath '{lock}' -ErrorAction SilentlyContinue\nWrite-Host \"Log Trace · Agent 已退出（exit $code）；待办是否完成以账本中的 todo_update 为准。\" -ForegroundColor DarkGray\n",
                path = project.path.replace('\'', "''"),
                name = agent.name.replace('\'', "''"),
                marker = marker_lit,
                pid = pid_lit,
                lock = lock_lit,
                env_block = env_block,
                invoke = invoke,
                start = start,
            )
        } else {
            if invocation.is_none() {
                copy_text_to_clipboard(&clipboard_text);
            }
            crate::platform::posix_launcher(&crate::platform::LauncherSpec {
                exe,
                args: invocation.as_deref(),
                cwd: &project.path,
                agent_name: &agent.name,
                todo_id: &todo_id,
                project_name: &project.name,
                env: &posix_env,
                prompt_file: &prompt_file.to_string_lossy(),
                pid_file: &pid_file,
                marker: &marker,
                lock_file: &project_lock_path(&project.id),
            })
        };
        let script_path = scripts.join(format!(
            "todo-{stem}.{}",
            crate::platform::script_extension()
        ));
        crate::platform::write_script(&script_path, &script)
            .map_err(|e| format!("写入执行脚本失败：{e}"))?;
        if let Err(error) =
            spawn_system_terminal(&script_path, &format!("Log Trace · {}", agent.name), &project.path)
        {
            release_project_lock(&project.id, &todo_id);
            let _ = fs::remove_file(&pid_file);
            return Err(error);
        }
        let _ = todos::update(&todo_id, "doing", None);
        let _ = todos::record_dispatch(&todo_id, &agent.name, "已启动（终端）");
        return Ok(RunTodoOutcome {
            message: format!(
                "已在系统终端启动 {}。任务文件：{}；终端里可直接操作，关闭终端即中断。回写 todo done 后待办自动结束。",
                agent.name,
                prompt_file.to_string_lossy()
            ),
            agent: agent.name.clone(),
            mode: "terminal",
            exit_marker: Some(marker.to_string_lossy().into_owned()),
            project_path: project.path.clone(),
            project_name: project.name.clone(),
        });
    }
    }

    // GUI / IDE agent: open the project, put the task on the clipboard.
    let launcher = detection::launcher_for(&agent);
    let desktop = agent.category == "desktop";
    let opened = match launcher {
        // Desktop assistants (Doubao) take no project argument. Passing the
        // folder made the vendor browser open a file:// listing instead of the
        // chat window, so launch them bare.
        #[cfg(windows)]
        Some(path) if desktop && !shell_unsafe(&path) => std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .is_ok(),
        #[cfg(windows)]
        Some(path)
            if path.to_lowercase().ends_with(".lnk")
                && !shell_unsafe(&project.path)
                && !shell_unsafe(&path) =>
        {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &path, &project.path])
                .spawn()
                .is_ok()
        }
        Some(path) => std::process::Command::new(path)
            .arg(&project.path)
            .spawn()
            .is_ok(),
        None => false,
    };
    copy_text_to_clipboard(&clipboard_text);
    let _ = todos::update(&todo_id, "doing", None);
    // IDE 暴露了聊天输入框时，直接把任务送进去；否则沿用「打开项目 +
    // 复制到剪贴板」，绝不在代码编辑器里盲贴。
    // 项目可读时只发送项目内任务文件指针：完整任务、任务人设与技能留在文件里，
    // 不再把长提示词或人设整段粘进聊天框。
    let ide_text = if project_task_file.is_some() {
        format!(
            "Log Trace 待办 todo:{todo_id}\n项目：{name}\n目录：{path}\n请读取项目内任务文件 .logtrace/todo-{stem}.task.md 并执行。完成后在项目根目录写 .logtrace/todo-{todo_id}.json（{{\"status\":\"done\",\"summary\":\"一句话结果\"}}）；不要 commit / push。",
            name = project.name,
            path = project.path,
        )
    } else {
        // 桌面助手 / 无项目任务文件的场景：使用与剪贴板一致的完整任务文本
        // （含任务级人设、技能与附件指针），视觉派单或用户手动粘贴都能直接执行。
        clipboard_text.clone()
    };
    let dispatched = if opened {
        // 窗口标题通常带项目名，用它避免多开时把任务发到另一个窗口的会话。
        crate::ide_dispatch::dispatch(&agent.id, &ide_text, &project.name, 12, 1500)
    } else {
        crate::ide_dispatch::DispatchOutcome::NoWindow
    };
    // 派单阶段落库：界面按真实阶段显示，读不到输入框就明确写「已回退」，
    // 不会把「按了回车」当成派单成功。
    let stage = dispatched.stage();
    let detail = dispatched.detail();
    let _ = todos::record_dispatch_detail(&todo_id, &agent.name, stage, &detail);
    // 只有「已确认接收」才是 ide 模式；其余都要在文案里点明未确认或已回退。
    let mode = if dispatched.delivered() { "ide" } else { "gui" };
    let message = match dispatched {
        crate::ide_dispatch::DispatchOutcome::Confirmed => format!(
            "已把任务发到 {} 的对话框并确认输入框已清空（已确认接收）；它跑完后按契约回写 todo done 就会结束这条待办。任务同时留在剪贴板。",
            agent.name
        ),
        crate::ide_dispatch::DispatchOutcome::VisionConfirmed => format!(
            "已通过桌面视觉定位把任务写入 {} 的聊天输入框并点击发送，且视觉复核确认输入框已清空；它跑完后按契约回写 todo done 就会结束这条待办。任务同时留在剪贴板。",
            agent.name
        ),
        crate::ide_dispatch::DispatchOutcome::VisionSent => format!(
            "已通过桌面视觉定位把任务写入 {} 的聊天输入框并点击发送，但视觉复核未能确认输入框已清空；请看一眼 {} 是否已发出，若还没发出请手动点发送。任务也在剪贴板。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, agent.name, todo_id
        ),
        crate::ide_dispatch::DispatchOutcome::Sent => format!(
            "已把任务写入 {} 的输入框并按了回车，但 5 秒内没读到输入框清空：可能对方正在生成上一条回复、任务在排队等待结束后自动发送，也可能需要你在 {} 里手动再按一次回车或点发送。任务也在剪贴板。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, agent.name, todo_id
        ),
        crate::ide_dispatch::DispatchOutcome::Filled => format!(
            "已把任务写入 {} 的对话框，但没能发送（可能输入框失焦）。任务也在剪贴板，手动回车或粘贴发送即可。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, todo_id
        ),
        crate::ide_dispatch::DispatchOutcome::NoEditor if opened => format!(
            "已切到 {} 并把任务复制到剪贴板：这个版本的 {} 没有向系统暴露可自动写入的聊天输入框（UI Automation 读不到），请在 {} 里按 Ctrl+V 粘贴发送。任务同时保存在 {}；完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name,
            agent.name,
            agent.name,
            prompt_file.to_string_lossy(),
            todo_id
        ),
        crate::ide_dispatch::DispatchOutcome::Unsupported if opened => format!(
            "已在 {} 打开项目并把任务复制到剪贴板：Log Trace 目前不支持自动写入 {} 的聊天框，请在 {} 里按 Ctrl+V 粘贴发送。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, agent.name, agent.name, todo_id
        ),
        crate::ide_dispatch::DispatchOutcome::Failed(err) if opened => format!(
            "已在 {} 打开项目，任务在剪贴板（自动派单失败：{}）。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, err, todo_id
        ),
        _ if opened => format!(
            "已在 {} 打开项目并把任务复制到剪贴板；到对话框粘贴发送即可。完成后写 .logtrace/todo-{}.json 或 todo_update done 都会结束待办。",
            agent.name, todo_id
        ),
        _ => format!(
            "未找到 {} 的启动入口。任务已复制到剪贴板（也保存在 {}）；请手动打开该 Agent 并粘贴，或在项目页改选执行 Agent。",
            agent.name,
            prompt_file.to_string_lossy()
        ),
    };
    Ok(RunTodoOutcome {
        message,
        agent: agent.name.clone(),
        mode,
        exit_marker: None,
        project_path: project.path.clone(),
        project_name: project.name.clone(),
    })
}

/// Start an AI dispatch in the background: the chat stays usable while the
/// model writes the brief, the Agent launches, and supervision polls the ledger.
fn spawn_assistant_dispatch(app: tauri::AppHandle, todo_id: String) -> Result<String, String> {
    let entries = ledger::load_entries();
    let todo = todos::build(&entries)
        .into_iter()
        .find(|t| t.id == todo_id)
        .ok_or("待办不存在")?;
    let project = projects::load_projects()
        .into_iter()
        .find(|p| p.name == todo.project)
        .ok_or("待办对应的项目未登记")?;
    ensure_project_allowed(&project)?;

    let task_id = format!(
        "task-{}-{}",
        chrono::Local::now().format("%Y%m%d%H%M%S%3f"),
        todo_id
    );
    let now = paths::now_iso();
    assistant_task_upsert(
        &app,
        AssistantTaskView {
            id: task_id.clone(),
            todo_id: todo_id.clone(),
            project: project.name.clone(),
            content: todo.content.clone(),
            agent: String::new(),
            stage: "planning".into(),
            message: "AI 正在拆解任务…".into(),
            started_at: now.clone(),
            updated_at: now,
        },
    );

    let app_bg = app.clone();
    let task_id_bg = task_id.clone();
    let todo_id_bg = todo_id.clone();
    let project_name = project.name.clone();
    let project_path = project.path.clone();
    let todo_content = todo.content.clone();
    let todo_attachments = todo
        .attachments
        .iter()
        .map(|item| format!("- {}（{}）：{}", item.name, item.kind, item.path))
        .collect::<Vec<_>>()
        .join("\n");
    tauri::async_runtime::spawn(async move {
        let config = ledger::load_config();
        let project_brief = fs::read_to_string(paths::project_brief_file(&project_name))
            .unwrap_or_default();
        let brief_excerpt: String = project_brief.trim().chars().take(3000).collect();
        // AI 助手负责把待办拆成执行 Agent 可直接照做的任务说明；人设和技能已经
        // 由 Log Trace 写进规则文件/任务文件，不在简报里重复复述。
        let system = "你是 Log Trace 的内部 AI 助手，负责把待办拆解成可直接交给执行 Agent 的任务说明。\n只输出纯文本执行说明（最多 20 行），包含：目标、具体步骤、边界与禁止项、验收标准、完成后回写 .logtrace/todo-<id>.json（status 与一句话 summary）。\n人设、长期记忆与技能由 Log Trace 通过全局指令、项目规则或任务文件下发给执行 Agent，不要在说明里复述或改写人设内容；不要寒暄，不要 Markdown 代码块，不要编造项目里不存在的文件。";
        let ask = format!(
            "项目：{project_name}\n工作目录：{project_path}\n待办：{todo_content}\n{attachments}{brief}\n请为这条待办生成给执行 Agent 的任务说明。",
            attachments = if todo_attachments.trim().is_empty() {
                String::new()
            } else {
                format!("附件：\n{todo_attachments}\n")
            },
            brief = if brief_excerpt.is_empty() {
                String::new()
            } else {
                format!("项目简报（节选）：\n{brief_excerpt}\n")
            },
        );
        let ask_messages = vec![crate::models::AssistantMessage {
            role: "user".into(),
            content: ask,
            attachments: Vec::new(),
        }];
        let brief = match crate::assistant::chat_with_system(&ask_messages, &config, system).await {
            Ok(text) => text.trim().chars().take(1600).collect::<String>(),
            Err(_) => "1. 阅读项目契约与当前待办；\n2. 在项目目录内完成待办描述的工作；\n3. 自测并检查改动；\n4. 在项目根目录写 .logtrace/todo-<id>.json 回写 status/summary。".to_string(),
        };
        assistant_task_update(
            &app_bg,
            &task_id_bg,
            "launching",
            None,
            "正在选择项目原 Agent…",
        );
        match run_todo_inner(todo_id_bg.clone(), None, Some(brief), false) {
            Ok(outcome) => {
                let stage = if outcome.mode == "cli" { "running" } else { "waiting" };
                assistant_task_update(
                    &app_bg,
                    &task_id_bg,
                    stage,
                    Some(&outcome.agent),
                    &outcome.message,
                );
                let _ = todos::set_supervised(&todo_id_bg, true);
                start_todo_supervisor(
                    app_bg,
                    task_id_bg,
                    todo_id_bg,
                    project_name,
                    todo_content,
                    outcome.agent,
                    outcome.exit_marker,
                    outcome.project_path,
                );
            }
            Err(err) => {
                assistant_task_update(&app_bg, &task_id_bg, "failed", None, &err);
            }
        }
    });

    Ok(format!(
        "AI 已接手：正在拆解「{}」。左侧任务面板会同步阶段、实际执行 Agent 和监督结果，你现在可以继续对话。",
        todo.content.chars().take(40).collect::<String>()
    ))
}

/// AI assistant takes a todo, asks the configured model for a short execution
/// brief, dispatches it to the project's own Agent, and supervises completion.
#[tauri::command]
pub async fn assistant_dispatch_todo(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    todo_id: String,
) -> Result<String, String> {
    require_main_window(&window)?;
    spawn_assistant_dispatch(app, todo_id)
}

/// 手机端发起「AI 拆解并派发」：与桌面走同一套拆解简报 + 监督流程。
pub(crate) fn assistant_dispatch_todo_remote(
    app: tauri::AppHandle,
    todo_id: String,
) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    spawn_assistant_dispatch(app, todo_id)
}

fn start_todo_supervisor(
    app: tauri::AppHandle,
    task_id: String,
    todo_id: String,
    project_name: String,
    content: String,
    agent: String,
    exit_marker: Option<String>,
    project_path: String,
) {
    std::thread::spawn(move || {
        // Poll for up to 24 hours. Completion is still decided only by the
        // Agent's todo_update done record, never by process exit codes. When
        // the launcher writes an exit marker, stop waiting and report that the
        // agent exited without writing the ledger instead of hanging.
        let mut exited_checks = 0;
        for _ in 0..17280 {
            std::thread::sleep(std::time::Duration::from_secs(5));
            consume_project_result(&todo_id, &project_path, &project_name);
            let entries = ledger::load_entries();
            let todo = todos::build(&entries).into_iter().find(|t| t.id == todo_id);
            match todo {
                Some(t) if t.status == "done" => {
                    let _ = todos::set_supervised(&todo_id, false);
                    assistant_task_update(
                        &app,
                        &task_id,
                        "done",
                        Some(&agent),
                        "已按契约回写 todo_update done",
                    );
                    let _ = app.emit(
                        "todo-supervised-done",
                        serde_json::json!({
                            "id": todo_id,
                            "project": project_name,
                            "content": content,
                            "agent": agent
                        }),
                    );
                    crate::notifications::push_and_notify(
                        Some(&app),
                        Some(&format!("todo:done:{todo_id}")),
                        "todo_done",
                        "待办已完成",
                        &format!("{project_name}：{content}"),
                        &agent,
                        "",
                        "/todos",
                    );
                    return;
                }
                None => {
                    let _ = todos::set_supervised(&todo_id, false);
                    assistant_task_update(&app, &task_id, "failed", None, "待办已被删除");
                    return;
                }
                _ => {}
            }
            if let Some(marker) = &exit_marker {
                if Path::new(marker).exists() {
                    exited_checks += 1;
                    // Give the agent one extra poll to flush a ledger write.
                    if exited_checks >= 2 {
                        let code = fs::read_to_string(marker)
                            .map(|s| s.trim().to_string())
                            .unwrap_or_else(|_| "?".into());
                        let _ = todos::set_supervised(&todo_id, false);
                        let _ = todos::record_failure(
                            &todo_id,
                            &format!("Agent 退出码 {code}，且未回写完成"),
                        );
                        assistant_task_update(
                            &app,
                            &task_id,
                            "failed",
                            Some(&agent),
                            &format!(
                                "Agent 已退出（exit {code}），但没有回写 todo_update done；请查看终端输出或改为手动执行。"
                            ),
                        );
                        crate::notifications::push_and_notify(
                            Some(&app),
                            Some(&format!("todo:failed:{todo_id}:exit:{code}")),
                            "todo_failed",
                            "待办执行失败",
                            &format!("{project_name}：{content}（Agent 退出码 {code}，未回写完成）"),
                            &agent,
                            "",
                            "/todos",
                        );
                        let _ = app.emit("ledger-changed", ());
                        return;
                    }
                }
            }
        }
        let _ = todos::set_supervised(&todo_id, false);
        assistant_task_update(
            &app,
            &task_id,
            "timeout",
            None,
            "24 小时内没有收到 todo_update done",
        );
        crate::notifications::push_and_notify(
            Some(&app),
            Some(&format!("todo:failed:{todo_id}:timeout")),
            "todo_failed",
            "待办执行超时",
            &format!("{project_name}：{content}（24 小时内没有回写完成）"),
            &agent,
            "",
            "/todos",
        );
    });
}

#[tauri::command]
pub fn cleanup_dev_artifacts(window: tauri::WebviewWindow) -> DevCleanupResult {
    let mut result = DevCleanupResult::default();
    if window.label() != "main" {
        result.notes.push("清理只能在主窗口执行".into());
        return result;
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let exe_string = exe.to_string_lossy().to_lowercase();
    let Some(mut root) = exe.parent().map(|p| p.to_path_buf()) else {
        result.notes.push("无法确定应用目录".into());
        return result;
    };
    if matches!(
        root.file_name().and_then(|n| n.to_str()),
        Some("debug") | Some("release")
    ) {
        root = root.parent().map(|p| p.to_path_buf()).unwrap_or(root);
    }
    if root.file_name().and_then(|n| n.to_str()) == Some("target") {
        root = root.parent().map(|p| p.to_path_buf()).unwrap_or(root);
    }
    if root.file_name().and_then(|n| n.to_str()) == Some("src-tauri") {
        root = root.parent().map(|p| p.to_path_buf()).unwrap_or(root);
    }
    // Only clean when this really is the Log Trace source checkout. This keeps
    // a portable exe placed inside some other project from deleting its `dist`.
    let config_path = root.join("src-tauri").join("tauri.conf.json");
    let package_path = root.join("package.json");
    let is_source_checkout = fs::read_to_string(&config_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("identifier")
                .and_then(|v| v.as_str())
                .map(|v| v == "com.agentledger.workbench")
        })
        .unwrap_or(false)
        && fs::read_to_string(&package_path)
            .map(|text| text.contains("\"log-trace\""))
            .unwrap_or(false);
    if !is_source_checkout {
        result.notes.push(
            "当前不是 Log Trace 源码目录（或缺少 tauri.conf.json / package.json），只清理旧备份，不删除任何项目文件。"
                .into(),
        );
    }
    let targets = if is_source_checkout {
        vec![
            ("src-tauri/target/debug", "Debug 编译缓存"),
            (
                "src-tauri/target/release/build",
                "Release 旧构建脚本缓存（保留 exe）",
            ),
            (
                "src-tauri/target/release/deps",
                "Release 依赖编译缓存（保留 exe）",
            ),
            ("node_modules/.vite", "Vite 依赖缓存"),
            ("dist", "前端构建产物（可重新生成）"),
        ]
    } else {
        Vec::new()
    };
    let targets: Vec<(&str, &str)> = targets;
    for (rel, label) in targets {
        let path = root.join(rel);
        if !path.exists() {
            continue;
        }
        let size = dir_size(&path);
        if rel.contains("target/debug") && exe_string.contains("\\target\\debug\\") {
            result.notes.push(format!("{label}：当前正运行 Debug 版，跳过"));
            result.items.push(DevCleanupItem {
                label: label.to_string(),
                path: path.to_string_lossy().into_owned(),
                size,
                removed: false,
                note: "当前正运行 Debug 版，跳过".into(),
            });
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(_) => {
                result.removed += 1;
                result.freed += size;
                result.items.push(DevCleanupItem {
                    label: label.to_string(),
                    path: path.to_string_lossy().into_owned(),
                    size,
                    removed: true,
                    note: String::new(),
                });
            }
            Err(e) => {
                result.notes.push(format!("{label}：删除失败 {e}"));
                result.items.push(DevCleanupItem {
                    label: label.to_string(),
                    path: path.to_string_lossy().into_owned(),
                    size,
                    removed: false,
                    note: format!("删除失败：{e}"),
                });
            }
        }
    }
    // 旧备份也纳入同一枚火箭：保留最近 N 份（设置里的备份保留数），
    // 其余删除。账本/注入备份与编译缓存一起释放，避免两处各点一次。
    let keep = ledger::load_config().backup_keep.clamp(1, 50) as usize;
    let backup_dir = paths::backups_dir();
    if backup_dir.exists() {
        let before = dir_size(&backup_dir);
        let cleaned = injector::cleanup_backups(keep);
        if cleaned.removed > 0 {
            result.removed += 1;
            result.freed += cleaned.freed;
            result.items.push(DevCleanupItem {
                label: format!("旧备份（保留最近 {keep} 份）"),
                path: backup_dir.to_string_lossy().into_owned(),
                size: cleaned.freed,
                removed: true,
                note: format!("删除 {} 个旧备份文件", cleaned.removed),
            });
        } else {
            result.items.push(DevCleanupItem {
                label: format!("旧备份（保留最近 {keep} 份）"),
                path: backup_dir.to_string_lossy().into_owned(),
                size: before,
                removed: false,
                note: "没有超过保留数量的旧备份".into(),
            });
        }
    }
    if result.removed == 0 {
        result.notes.push("没有可清理的缓存或旧备份（或文件正被占用）".into());
    }
    result
}

#[tauri::command]
pub fn uninstall_guard(
    window: tauri::WebviewWindow,
    project_id: String,
) -> Result<GuardResult, String> {
    require_main_window(&window)?;
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    let result = security::uninstall_hooks(&project)?;
    // 记下用户的显式选择，否则下次启动会被自动重装覆盖掉。
    projects::set_guard_disabled(&project_id, true)?;
    Ok(GuardResult {
        message: format!("{}（重启后不会再自动安装）", result.message),
        ..result
    })
}

#[tauri::command]
pub fn acl_status() -> crate::models::AclStatus {
    security::acl_status()
}

#[tauri::command]
pub fn harden_data_acl() -> Result<String, String> {
    security::harden_data_acl()
}

#[tauri::command]
pub fn relax_data_acl() -> Result<String, String> {
    security::relax_data_acl()
}

#[tauri::command]
pub fn usage_report(
    days: i64,
    provider: String,
    model: String,
) -> crate::models::UsageReport {
    crate::usage::report(days, &provider, &model)
}

#[tauri::command]
pub fn assistant_status() -> crate::models::AssistantStatus {
    crate::assistant::status(&ledger::load_config())
}

/// Store an API key in memory only (never on disk). Passing None clears it.
#[tauri::command]
pub fn assistant_set_key(key: Option<String>) -> crate::models::AssistantStatus {
    crate::assistant::set_key(key);
    crate::assistant::status(&ledger::load_config())
}

#[tauri::command]
pub async fn assistant_chat(
    messages: Vec<crate::models::AssistantMessage>,
) -> Result<String, String> {
    let config = ledger::load_config();
    let entries = ledger::load_entries();
    let projects_list = projects::load_projects();
    let todos = todos::build(&entries);
    let mut context = String::new();
    context.push_str("项目：\n");
    for project in &projects_list {
        let blocked = projects::is_container_blocked(project);
        context.push_str(&format!(
            "- {}（{}{}）\n",
            project.name,
            project.path,
            if blocked { "，容器目录已暂停" } else { "" }
        ));
    }
    context.push_str("\n未完成待办：\n");
    for todo in todos.iter().filter(|t| t.status != "done").take(25) {
        context.push_str(&format!(
            "- [{}] {} · {}\n",
            if todo.status == "doing" { "进行中" } else { "未开始" },
            todo.project,
            todo.content.replace('\n', " ")
        ));
    }
    context.push_str("\n最近账本记录：\n");
    for entry in entries
        .iter()
        .rev()
        .filter(|e| {
            !matches!(
                e.kind.as_str(),
                "workspace_change"
                    | "injection"
                    | "todo_update"
                    | "git_commit"
                    | "commit_result"
                    | "commit_proposal"
                    | "usage_event"
            )
        })
        .take(25)
    {
        context.push_str(&format!(
            "- {} · {} · {}\n",
            entry.project, entry.agent, entry.summary
        ));
    }
    crate::assistant::chat(&messages, &config, &context).await
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\").to_lowercase()
}

fn forbidden_local_path(path: &Path) -> bool {
    let text = path_text(path);
    [
        "\\.ssh\\",
        "\\.aws\\",
        "\\.gnupg\\",
        "\\.config\\gcloud\\",
        "\\.git\\",
        "\\appdata\\local\\microsoft\\",
        "\\node_modules\\",
        "\\target\\debug\\",
        "\\target\\release\\",
        "\\$recycle.bin\\",
        "\\system volume information\\",
        "\\appdata\\local\\google\\chrome\\",
        "\\appdata\\local\\microsoft\\edge\\",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

fn access_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = projects::load_projects()
        .iter()
        .map(|p| PathBuf::from(&p.path))
        .collect();
    roots.extend(skill_roots());
    roots.push(paths::personas_dir());
    roots.push(paths::personas_assets_dir());
    let cfg = ledger::load_config();
    roots.push(crate::assistant::notes_dir(&cfg));
    roots.push(crate::assistant::work_dir(&cfg));
    roots
}

fn under_root(path: &Path, root: &Path) -> bool {
    let Ok(path) = fs::canonicalize(path) else {
        return false;
    };
    let Ok(root) = fs::canonicalize(root) else {
        return false;
    };
    path == root || path.starts_with(&root)
}

fn allowed_local_path(path: &Path) -> bool {
    if forbidden_local_path(path) {
        return false;
    }
    access_roots().iter().any(|root| under_root(path, root))
}

fn walk_files<F: Fn(&Path) -> bool>(
    dir: &Path,
    depth: usize,
    out: &mut Vec<PathBuf>,
    limit: usize,
    predicate: &F,
) {
    if depth > 5 || out.len() >= limit {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if out.len() >= limit {
            break;
        }
        let path = entry.path();
        if path.is_dir() {
            if forbidden_local_path(&path) {
                continue;
            }
            walk_files(&path, depth + 1, out, limit, predicate);
        } else if predicate(&path) {
            out.push(path);
        }
    }
}

fn skill_roots() -> Vec<PathBuf> {
    let home = paths::home();
    let mut roots = vec![
        home.join(".agent-ledger").join("skills"),
        home.join(".claude").join("skills"),
        home.join(".claude").join("plugins"),
        home.join(".codex").join("skills"),
        home.join(".codex").join("plugins"),
        home.join(".qoder").join("skills"),
        home.join(".qoder-cn").join("skills"),
        home.join(".trae").join("skills"),
        home.join(".windsurf").join("skills"),
        home.join(".cursor").join("skills"),
        home.join(".config").join("opencode").join("skills"),
        home.join(".workbuddy"),
        home.join(".workbuddy").join("skills"),
        home.join(".workbuddy-ai").join("skills"),
        paths::expand("%APPDATA%/WorkBuddy"),
        paths::expand("%APPDATA%/WorkBuddy").join("skills"),
    ];
    for project in projects::load_projects() {
        for rel in [
            ".trae/skills",
            ".claude/skills",
            ".agent/skills",
            ".workbuddy/skills",
        ] {
            roots.push(Path::new(&project.path).join(rel));
        }
    }
    roots
}

fn skill_meta(path: &Path) -> String {
    let head = fs::read_to_string(path)
        .unwrap_or_default()
        .chars()
        .take(1200)
        .collect::<String>();
    let mut name = String::new();
    let mut description = String::new();
    for line in head.lines() {
        let line = line.trim();
        if let Some(value) = line.strip_prefix("name:") {
            name = value.trim().trim_matches('"').to_string();
        } else if let Some(value) = line.strip_prefix("description:") {
            description = value.trim().trim_matches('"').to_string();
        }
        if !name.is_empty() && !description.is_empty() {
            break;
        }
    }
    if name.is_empty() {
        name = path
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
    }
    format!(
        "{} | {} | {}",
        name,
        path.to_string_lossy(),
        description.chars().take(160).collect::<String>()
    )
}

fn search_skill_files(query: &str) -> String {
    let needle = query.trim().to_lowercase();
    let mut files: Vec<PathBuf> = Vec::new();
    for root in skill_roots() {
        if !root.is_dir() {
            continue;
        }
        walk_files(&root, 0, &mut files, 120, &|path| {
            path.file_name()
                .map(|n| n.eq_ignore_ascii_case("SKILL.md"))
                .unwrap_or(false)
                || path
                    .extension()
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
                    && path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_lowercase().contains("skill"))
                        .unwrap_or(false)
        });
    }
    let mut lines: Vec<String> = Vec::new();
    for path in files {
        let meta = skill_meta(&path);
        if needle.is_empty() || meta.to_lowercase().contains(&needle) {
            lines.push(meta);
        }
        if lines.len() >= 40 {
            break;
        }
    }
    if lines.is_empty() {
        "没有找到技能包。已搜索 Log Trace、Claude、Codex、Qoder、Trae、Windsurf、Cursor、OpenCode 及已登记项目的 skills 目录。"
            .to_string()
    } else {
        lines.join("\n")
    }
}

fn search_local_files(query: &str, root: Option<String>) -> Result<String, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Err("缺少 query".into());
    }
    let roots: Vec<PathBuf> = match root.filter(|r| !r.trim().is_empty()) {
        Some(raw) => {
            let root_path = PathBuf::from(raw);
            if !root_path.is_dir() || !allowed_local_path(&root_path) {
                return Err("只能搜索已登记项目、技能库或人设目录".into());
            }
            vec![root_path]
        }
        None => access_roots().into_iter().filter(|r| r.is_dir()).collect(),
    };
    let mut files: Vec<PathBuf> = Vec::new();
    for root_path in roots {
        if files.len() >= 60 {
            break;
        }
        walk_files(&root_path, 0, &mut files, 60, &|path| {
            allowed_local_path(path)
                && path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_lowercase().contains(&needle))
                    .unwrap_or(false)
        });
    }
    if files.is_empty() {
        return Ok(format!("在已登记项目、技能库和人设目录下没有找到「{query}」"));
    }
    Ok(files
        .iter()
        .take(60)
        .map(|p| p.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("\n"))
}

fn read_local_text(path: &str) -> Result<String, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_file() || !allowed_local_path(&path) {
        return Err("只能读取已登记项目、技能库或人设目录内的文件".into());
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if name.starts_with(".env")
        || [
            "id_rsa",
            "id_ed25519",
            "id_ecdsa",
            "credentials",
            "github.json",
            ".netrc",
            ".npmrc",
            "hosts.yml",
            "config.json",
        ]
        .iter()
        .any(|needle| name == *needle)
        || ["token", "secret", "credential", ".pem", ".key", ".kdbx"]
            .iter()
            .any(|needle| name.contains(needle))
    {
        return Err("该文件可能包含凭据，已拒绝读取".into());
    }
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 200 * 1024 {
        return Err("文件超过 200 KB，请先缩小范围".into());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("读取失败：{e}"))?;
    // Never forward obvious secrets to the configured model.
    let redacted: String = text
        .lines()
        .map(|line| match crate::security::scan_line(line) {
            Some((rule, _)) => format!("[已脱敏：{rule}]"),
            None => line.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(redacted.chars().take(20000).collect())
}

fn looks_secret_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    name.starts_with(".env")
        || [
            "id_rsa",
            "id_ed25519",
            "id_ecdsa",
            "credentials",
            "github.json",
            ".netrc",
            ".npmrc",
            "hosts.yml",
            "config.json",
        ]
        .iter()
        .any(|needle| name == *needle)
        || ["token", "secret", "credential", ".pem", ".key", ".kdbx"]
            .iter()
            .any(|needle| name.contains(needle))
}

/// Canonicalize the longest existing ancestor and re-attach the rest. A plain
/// `canonicalize` fails for files that don't exist yet; a plain string prefix
/// check lets `..`, junctions and symlinks escape the allow-list.
fn resolve_existing_prefix(path: &Path) -> Result<PathBuf, String> {
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut probe = path.to_path_buf();
    loop {
        if probe.exists() {
            let mut resolved =
                fs::canonicalize(&probe).map_err(|e| format!("路径无法解析：{e}"))?;
            for part in tail.iter().rev() {
                if part == ".." {
                    resolved.pop();
                } else if part != "." {
                    resolved.push(part);
                }
            }
            return Ok(resolved);
        }
        match (probe.parent(), probe.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                probe = parent.to_path_buf();
            }
            _ => return Err("路径无效".into()),
        }
    }
}

/// Files an Agent must never rewrite through the manager write tool:
/// Log Trace's own configuration/registry/guards and Git hooks inside projects.
fn is_protected_write_target(path: &Path) -> bool {
    let data_dir = fs::canonicalize(paths::ledger_home())
        .unwrap_or_else(|_| paths::ledger_home());
    if let Ok(rel) = path.strip_prefix(&data_dir) {
        let text = rel.to_string_lossy().replace('\\', "/").to_lowercase();
        return text == "config.json"
            || text == "projects.json"
            || text == "github.json"
            || text == "todos.json"
            || text == "task-personas.json"
            || text.starts_with("hooks/")
            || text == "proposals/state.json"
            || text == "injected/injections.json";
    }
    let comps: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
        .collect();
    comps.windows(3).any(|w| w[0] == ".git" && w[1] == "hooks")
}

fn manager_write_path(raw: &str) -> Result<PathBuf, String> {
    if raw.trim().is_empty() {
        return Err("路径为空".into());
    }
    let mut path = PathBuf::from(raw.trim());
    if !path.is_absolute() {
        // 相对路径落到 AI 助手自己的工作目录，不再散落到用户主目录。
        path = crate::assistant::work_dir(&ledger::load_config()).join(path);
    }
    let path = resolve_existing_prefix(&path)?;
    if looks_secret_path(&path) {
        return Err("该路径可能包含凭据，已拒绝写入".into());
    }
    if is_protected_write_target(&path) {
        return Err("Log Trace 的配置、守卫或状态文件不允许由 Agent 改写".into());
    }
    let home = fs::canonicalize(paths::home()).unwrap_or_else(|_| paths::home());
    if path.starts_with(&home) {
        return Ok(path);
    }
    let inside_project = projects::load_projects().iter().any(|p| {
        fs::canonicalize(&p.path)
            .map(|root| path.starts_with(root))
            .unwrap_or(false)
    });
    if inside_project {
        return Ok(path);
    }
    Err("只能写入用户目录或已登记项目".into())
}

fn run_shell_command(
    command: &str,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<String, String> {
    let limit_secs = timeout_secs.unwrap_or(300).clamp(10, 600);
    let lower = command.to_lowercase();
    for blocked in [
        ".ssh",
        "id_rsa",
        "id_ed25519",
        "credentials",
        "github.json",
        ".npmrc",
        ".netrc",
        ".agent-ledger\\config.json",
        ".agent-ledger/config.json",
        ".agent-ledger\\projects.json",
        ".agent-ledger/projects.json",
        ".agent-ledger\\hooks",
        ".agent-ledger/hooks",
        "core.hookspath",
        "format c:",
        "shutdown",
        "restart-computer",
        "remove-item -recurse c:\\",
        "rmdir /s c:\\",
    ] {
        if lower.contains(blocked) {
            return Err(format!("命令包含受保护内容「{blocked}」，已拒绝执行"));
        }
    }
    let dir = cwd
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| {
            // 没指定 cwd 时用 AI 助手自己的工作目录，不再借用第一个项目。
            let work = crate::assistant::work_dir(&ledger::load_config());
            if work.is_dir() {
                work
            } else {
                paths::home()
            }
        });
    let mut cmd = crate::platform::shell_command(command);
    cmd.current_dir(&dir)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("启动命令失败：{e}"))?;
    let started = std::time::Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if started.elapsed() > std::time::Duration::from_secs(limit_secs) {
            let _ = child.kill();
            return Err(format!(
                "命令超时（{limit_secs} 秒）已终止；请拆分命令、缩小扫描范围，或调大 timeout 后重试"
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    };
    use std::io::Read;
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    let mut err = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut err);
    }
    let mut text = out;
    if !err.trim().is_empty() {
        text.push_str("\n[stderr]\n");
        text.push_str(&err);
    }
    let trimmed = text.trim();
    let body = if trimmed.is_empty() {
        format!("命令已执行（exit {}），无输出。", status.code().unwrap_or(-1))
    } else {
        trimmed.to_string()
    };
    Ok(body.chars().take(16000).collect())
}

fn fetch_url_text(url: &str) -> Result<String, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("只允许 http/https URL".into());
    }
    let mut last = String::new();
    for exe in ["curl.exe", "curl"] {
        let mut cmd = Command::new(exe);
        cmd.args(["-L", "--max-time", "30", "-sS", url]);
        crate::platform::hide_console(&mut cmd);
        match cmd.output() {
            Ok(out) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout).into_owned();
                return Ok(text.chars().take(200000).collect());
            }
            Ok(out) => last = String::from_utf8_lossy(&out.stderr).into_owned(),
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("下载失败：{last}"))
}

fn manager_context() -> String {
    let mut out = String::new();
    let cfg = ledger::load_config();
    let notes = crate::assistant::notes_dir(&cfg);
    let work = crate::assistant::work_dir(&cfg);
    out.push_str(&format!(
        "AI 助手专属目录（与用户项目分开）：\n- 文档目录：{}（放笔记、资料、方案；相对路径 write_file 也落到工作目录）\n- 工作目录：{}（run_shell 不传 cwd 时的默认目录）\n",
        notes.display(),
        work.display()
    ));
    let projects_list = projects::load_projects();
    out.push_str("项目（id | 名称 | 显示名/别名 | 路径 | 执行 Agent | 契约 Agent）：\n");
    for p in projects_list.iter().take(60) {
        let display = if p.alias.trim().is_empty() {
            "-"
        } else {
            p.alias.trim()
        };
        out.push_str(&format!(
            "- {} | {} | {} | {} | executor={} | contracts={}\n",
            p.id,
            p.name,
            display,
            p.path,
            if p.executor_agent.is_empty() {
                "auto"
            } else {
                &p.executor_agent
            },
            p.agents.join(",")
        ));
    }
    let all = ledger::load_entries();
    let todo_list = todos::build(&all);
    out.push_str("\n待办（id | 项目 | 状态 | 监督 | 内容）：\n");
    for t in todo_list.iter().take(40) {
        out.push_str(&format!(
            "- {} | {} | {} | {} | {}\n",
            t.id,
            t.project,
            t.status,
            t.supervised,
            t.content.replace('\n', " ")
        ));
    }
    out.push_str("\n已安装 Agent：\n");
    for a in detection::detect_all_cached().iter().filter(|a| a.installed).take(40) {
        out.push_str(&format!(
            "- {} | {} | {}\n",
            a.id,
            a.name,
            injector::instructions_for(&a.id).join(",")
        ));
    }
    out.push_str("\n人设池：\n");
    for p in personas::list_pools() {
        let files: Vec<String> = p.files.iter().map(|f| f.name.clone()).collect();
        out.push_str(&format!(
            "- {} | {} | agents={} | files={}\n",
            p.id,
            p.name,
            p.agents.join(","),
            files.join(",")
        ));
    }
    out.push_str("\n技能库（id | 名称 | 分配 Agent | 描述）：\n");
    for s in crate::skills::list() {
        out.push_str(&format!(
            "- {} | {} | agents={} | {}\n",
            s.id,
            s.name,
            s.agents.join(","),
            s.description
        ));
    }
    out.push_str("\n最近 Agent 会话（Agent | 项目 | cwd | 标题）：\n");
    for s in sessions::scan().iter().take(20) {
        let title: String = s.title.replace('\n', " ").chars().take(50).collect();
        out.push_str(&format!(
            "- {} | {} | {} | {}\n",
            s.agent, s.project, s.cwd, title
        ));
    }
    out
}

fn extract_json_objects(text: &str) -> Vec<serde_json::Value> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start: Option<usize> = None;
    let mut in_string = false;
    let mut escaped = false;
    for (index, byte) in bytes.iter().enumerate() {
        if in_string {
            if escaped {
                escaped = false;
            } else if *byte == b'\\' {
                escaped = true;
            } else if *byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'{' => {
                if depth == 0 {
                    start = Some(index);
                }
                depth += 1;
            }
            b'}' => {
                if depth > 0 {
                    depth -= 1;
                    if depth == 0 {
                        if let Some(begin) = start.take() {
                            if let Ok(value) = serde_json::from_str(&text[begin..=index]) {
                                out.push(value);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Models sometimes emit two JSON objects in one reply (one with thinking,
/// one with actions) or wrap them in prose. Parsing only the outermost braces
/// used to fail and dump the raw JSON into the chat. Merge every valid object
/// instead, and never show an unparsed action blob to the user.
fn xml_unescape(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

fn tag_attr(tag: &str, key: &str) -> Option<String> {
    let mut from = 0usize;
    while let Some(rel) = tag[from..].find(key) {
        let start = from + rel;
        let before_ok = start == 0
            || !tag.as_bytes()
                .get(start - 1)
                .map(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
                .unwrap_or(false);
        let after = tag[start + key.len()..].trim_start();
        if before_ok {
            if let Some(rest) = after.strip_prefix('=') {
                let rest = rest.trim_start();
                let quote = rest.chars().next();
                if quote == Some('"') || quote == Some('\'') {
                    let q = quote.unwrap();
                    let value = &rest[q.len_utf8()..];
                    if let Some(end) = value.find(q) {
                        return Some(xml_unescape(&value[..end]));
                    }
                }
            }
        }
        from = start + key.len();
    }
    None
}

/// 解析 DeepSeek 系模型在 content 中输出的原生 DSML 工具调用块：
/// <｜DSML｜ calls><｜DSML｜ invoke name="run_shell"><｜DSML｜ parameter ...>...</...>
/// 统一转换为内部 actions JSON，避免整段工具标记被当成普通回复显示给用户。
fn dsml_tag_info(inner: &str) -> Option<(bool, &'static str, String)> {
    let trimmed = inner.trim();
    if !trimmed.contains("DSML") {
        return None;
    }
    let (closing, rest) = match trimmed.strip_prefix('/') {
        Some(value) => (true, value.trim()),
        None => (false, trimmed),
    };
    let sep = rest.rfind(|c| c == '|' || c == '｜');
    let tail = match sep {
        Some(index) => {
            let sep_len = rest[index..].chars().next().map(|c| c.len_utf8()).unwrap_or(0);
            &rest[index + sep_len..]
        }
        None => rest,
    };
    let tail = tail.trim();
    if tail.is_empty() {
        return None;
    }
    let kind_end = tail.find(char::is_whitespace).unwrap_or(tail.len());
    let kind_raw = tail[..kind_end].to_ascii_lowercase();
    let attrs = tail[kind_end..].to_string();
    let kind = match kind_raw.as_str() {
        "calls" | "function_calls" | "tool_calls" => "calls",
        "invoke" => "invoke",
        "parameter" | "param" => "parameter",
        _ => return None,
    };
    Some((closing, kind, attrs))
}

fn parse_dsml_tool_calls(text: &str) -> Option<(String, Vec<serde_json::Value>, bool)> {
    let mut cursor = 0usize;
    let mut pos = 0usize;
    let mut saw_dsml = false;
    let mut malformed = false;
    let mut reply_parts: Vec<String> = Vec::new();
    let mut actions: Vec<serde_json::Value> = Vec::new();
    let mut current_tool: Option<String> = None;
    let mut current_args = serde_json::Map::new();
    let mut current_param: Option<(String, bool)> = None;
    let mut current_value = String::new();

    while let Some(rel) = text[pos..].find('<') {
        let start = pos + rel;
        let Some(end_rel) = text[start..].find('>') else {
            break;
        };
        let end = start + end_rel + 1;
        let inner = &text[start + 1..end - 1];
        let Some((closing, kind, attrs)) = dsml_tag_info(inner) else {
            pos = start + 1;
            continue;
        };
        saw_dsml = true;
        let chunk = &text[cursor..start];
        if current_param.is_some() {
            current_value.push_str(chunk);
        } else if current_tool.is_none() {
            reply_parts.push(chunk.to_string());
        }
        cursor = end;
        pos = end;

        match (kind, closing) {
            ("parameter", false) => {
                if current_tool.is_none() || current_param.is_some() {
                    malformed = true;
                } else if let Some(name) = tag_attr(&attrs, "name") {
                    let is_string = tag_attr(&attrs, "string")
                        .map(|value| value != "false")
                        .unwrap_or(true);
                    current_param = Some((name, is_string));
                    current_value.clear();
                } else {
                    malformed = true;
                }
            }
            ("parameter", true) => {
                match current_param.take() {
                    Some((name, is_string)) if current_tool.is_some() => {
                        let raw = xml_unescape(current_value.trim());
                        let value = if is_string {
                            serde_json::Value::String(raw)
                        } else {
                            serde_json::from_str(&raw)
                                .unwrap_or(serde_json::Value::String(raw))
                        };
                        current_args.insert(name, value);
                        current_value.clear();
                    }
                    _ => malformed = true,
                }
            }
            ("invoke", false) => {
                if current_tool.is_some() || current_param.is_some() {
                    malformed = true;
                } else if let Some(name) = tag_attr(&attrs, "name") {
                    current_tool = Some(name);
                    current_args = serde_json::Map::new();
                } else {
                    malformed = true;
                }
            }
            ("invoke", true) => {
                if let Some(tool) = current_tool.take() {
                    if current_param.is_some() {
                        malformed = true;
                    }
                    actions.push(serde_json::json!({
                        "tool": tool,
                        "args": serde_json::Value::Object(current_args.clone())
                    }));
                    current_args = serde_json::Map::new();
                } else {
                    malformed = true;
                }
            }
            ("calls", _) => {}
            _ => {}
        }
    }

    if !saw_dsml {
        return None;
    }
    let tail = &text[cursor..];
    if current_param.is_some() {
        malformed = true;
    } else if current_tool.is_none() {
        reply_parts.push(tail.to_string());
    } else {
        malformed = true;
    }
    if current_param.is_some() || current_tool.is_some() {
        malformed = true;
    }
    let reply = reply_parts
        .join("")
        .trim()
        .trim_matches('`')
        .trim()
        .to_string();
    Some((reply, actions, malformed))
}

fn manager_parse(text: &str) -> (String, Vec<String>, Vec<serde_json::Value>, bool) {
    let cleaned = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    if let Some((dsml_reply, mut dsml_actions, dsml_bad)) = parse_dsml_tool_calls(cleaned) {
        dsml_actions.retain(|action| {
            action
                .get("tool")
                .and_then(|v| v.as_str())
                .map(|tool| !tool.trim().is_empty())
                .unwrap_or(false)
        });
        dsml_actions.truncate(64);
        if !dsml_bad && !dsml_actions.is_empty() {
            return (dsml_reply, Vec::new(), dsml_actions, false);
        }
        return (
            "模型返回的动作格式不完整，本轮已安全停止；没有执行任何未识别的操作。请再发一次更明确的指令。".into(),
            Vec::new(),
            Vec::new(),
            true,
        );
    }
    let values = if let Ok(value) = serde_json::from_str::<serde_json::Value>(cleaned) {
        vec![value]
    } else {
        extract_json_objects(cleaned)
    };
    let mut reply = String::new();
    let mut thinking: Vec<String> = Vec::new();
    let mut actions: Vec<serde_json::Value> = Vec::new();
    for value in &values {
        if let Some(next) = value.get("reply").and_then(|v| v.as_str()) {
            if !next.trim().is_empty() {
                reply = next.trim().to_string();
            }
        }
        if let Some(list) = value.get("thinking").and_then(|v| v.as_array()) {
            for step in list {
                if let Some(step) = step.as_str() {
                    let step = step.trim();
                    if !step.is_empty() && !thinking.iter().any(|existing| existing == step) {
                        thinking.push(step.to_string());
                    }
                }
            }
        }
        if let Some(list) = value.get("actions").and_then(|v| v.as_array()) {
            actions.extend(list.iter().cloned());
        }
    }
    // Only objects with a real tool name can be executed. A malformed or
    // hallucinated action must never be shown to the user as raw JSON.
    actions.retain(|action| {
        action
            .get("tool")
            .and_then(|v| v.as_str())
            .map(|tool| !tool.trim().is_empty())
            .unwrap_or(false)
    });
    actions.truncate(64);
    if !values.is_empty() && (!reply.trim().is_empty() || !actions.is_empty()) {
        return (reply, thinking, actions, false);
    }
    let looks_like_action_json = cleaned.starts_with('{')
        || cleaned.starts_with('[')
        || cleaned.contains("\"thinking\"")
        || cleaned.contains("\"actions\"")
        || cleaned.contains("\"tool\"");
    if looks_like_action_json || !values.is_empty() {
        // 输出像动作 JSON，但没有可用的 reply 或合法 actions：
        // 通常是 JSON 被截断、格式损坏，或模型只返回了 thinking/空 reply。
        // 保留已提取的 thinking，由调用方决定纠正重试或安全收尾。
        return (
            "模型返回的动作格式不完整，本轮已安全停止；没有执行任何未识别的操作。请再发一次更明确的指令。".into(),
            thinking,
            Vec::new(),
            true,
        );
    }
    (cleaned.to_string(), Vec::new(), Vec::new(), false)
}

/// 模型只说了「我先看看/接下来做…」却没有给出 actions：通常不是任务结束，
/// 而是忘了按严格 JSON 输出工具调用。识别这种半途停下的计划句并让循环追问。
fn looks_like_plan_only(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 220 {
        return false;
    }
    // 已经给出完成结论时不再追问，避免把正常总结当成半途停下。
    let finished = [
        "已完成",
        "已生成",
        "已创建",
        "已写入",
        "已修改",
        "已保存",
        "已安装",
        "已读取",
        "结果如下",
        "处理完成",
    ];
    if finished.iter().any(|needle| trimmed.contains(needle)) {
        return false;
    }
    let intent = [
        "我先",
        "让我先",
        "先确认",
        "先检查",
        "先查看",
        "先读取",
        "先看一下",
        "先查",
        "接下来",
        "然后生成",
        "然后再",
        "再生成",
        "再创建",
        "创建一",
        "我会先",
        "我将",
        "准备先",
        "正在确认",
        "正在读取",
        "正在检查",
    ];
    intent.iter().any(|needle| trimmed.contains(needle))
}

fn manager_arg(args: &serde_json::Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn manager_project(args: &serde_json::Value) -> Result<Project, String> {
    let key = manager_arg(args, "project_id")
        .or_else(|| manager_arg(args, "project"))
        .ok_or("缺少 project/project_id；请先调用 list_projects")?;
    let list = projects::load_projects();
    list.iter()
        .find(|p| p.id == key || p.name == key || (!p.alias.is_empty() && p.alias == key))
        .cloned()
        .ok_or_else(|| format!("找不到项目「{key}」；请先调用 list_projects 获取准确 id"))
}

fn manager_is_read_tool(tool: &str) -> bool {
    matches!(
        tool,
        "list_projects"
            | "search_projects"
            | "list_todos"
            | "list_agents"
            | "list_personas"
            | "list_sessions"
            | "list_skills"
            | "list_entries"
            | "list_dispatch_tasks"
            | "get_task_persona"
            | "read_skill"
            | "read_persona_file"
            | "preview_todo_agent"
            | "search_skills"
            | "search_files"
            | "search_project_files"
            | "read_file"
            | "list_commits"
            | "usage_report"
    )
}

fn manager_is_execute_tool(tool: &str) -> bool {
    matches!(
        tool,
        "dispatch_todo"
            | "run_todo"
            | "run_shell"
            | "write_file"
            | "install_skill_from_url"
    )
}

/// "read" only sees state; "manage" can change todos/personas/skills but not
/// launch processes; "execute" may run IDE/CLI agents.
fn manager_mode_allows(mode: &str, tool: &str) -> bool {
    match mode {
        "read" => manager_is_read_tool(tool),
        "manage" => !manager_is_execute_tool(tool),
        _ => true,
    }
}

fn manager_execute(
    app: &tauri::AppHandle,
    mode: &str,
    tool: &str,
    args: &serde_json::Value,
) -> Result<String, String> {
    if !manager_mode_allows(mode, tool) {
        return Err(format!(
            "当前权限为「{mode}」，不能执行 {tool}。请用户在 AI 助手页切换到更高权限。"
        ));
    }
    match tool {
        "list_projects" => {
            let list = projects::load_projects();
            Ok(list
                .iter()
                .map(|p| {
                    let display = if p.alias.trim().is_empty() {
                        "-"
                    } else {
                        p.alias.trim()
                    };
                    format!(
                        "{} | {} | 显示名={} | {} | executor={} | contracts={}",
                        p.id,
                        p.name,
                        display,
                        p.path,
                        if p.executor_agent.is_empty() {
                            "auto"
                        } else {
                            &p.executor_agent
                        },
                        p.agents.join(",")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "search_projects" => {
            let query = manager_arg(args, "query")
                .unwrap_or_default()
                .to_lowercase();
            let list = projects::load_projects();
            let lines: Vec<String> = list
                .iter()
                .filter(|p| {
                    query.is_empty()
                        || p.id.to_lowercase().contains(&query)
                        || p.name.to_lowercase().contains(&query)
                        || p.alias.to_lowercase().contains(&query)
                        || p.path.to_lowercase().contains(&query)
                })
                .take(60)
                .map(|p| {
                    let display = if p.alias.trim().is_empty() {
                        "-"
                    } else {
                        p.alias.trim()
                    };
                    format!(
                        "{} | {} | 显示名={} | {} | executor={} | contracts={}",
                        p.id,
                        p.name,
                        display,
                        p.path,
                        if p.executor_agent.is_empty() {
                            "auto"
                        } else {
                            &p.executor_agent
                        },
                        p.agents.join(",")
                    )
                })
                .collect();
            if lines.is_empty() {
                Ok("没有匹配的项目；可再用 search_files / search_project_files 按文件名查找".into())
            } else {
                Ok(lines.join("\n"))
            }
        }
        "list_todos" => {
            let list = todos::build(&ledger::load_entries());
            Ok(list
                .iter()
                .take(60)
                .map(|t| {
                    format!(
                        "{} | {} | {} | supervised={} | {}",
                        t.id,
                        t.project,
                        t.status,
                        t.supervised,
                        t.content.replace('\n', " ")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "list_agents" => {
            let list = detection::detect_all_cached();
            Ok(list
                .iter()
                .filter(|a| a.installed)
                .map(|a| {
                    format!(
                        "{} | {} | {}",
                        a.id,
                        a.name,
                        injector::instructions_for(&a.id).join(",")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "list_personas" => {
            let list = personas::list_pools();
            Ok(list
                .iter()
                .map(|p| {
                    let files: Vec<String> = p.files.iter().map(|f| f.name.clone()).collect();
                    format!(
                        "{} | {} | agents={} | files={}",
                        p.id,
                        p.name,
                        p.agents.join(","),
                        files.join(",")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "list_sessions" => {
            let list = sessions::scan();
            Ok(list
                .iter()
                .take(40)
                .map(|s| {
                    let title: String = s.title.replace('\n', " ").chars().take(50).collect();
                    format!("{} | {} | {} | {}", s.agent, s.project, s.cwd, title)
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "create_todo" => {
            let project = manager_project(args)?;
            let content = manager_arg(args, "content").ok_or("缺少 content")?;
            let entry = ledger::append_quick_note(&project.name, "todo", &content)?;
            let view = todos::build(&ledger::load_entries());
            let _ = todos::sync_all(&projects::load_projects(), &view);
            Ok(format!("已创建待办 todo:{}（{}）", entry.id, project.name))
        }
        "list_dispatch_tasks" => {
            let list = list_assistant_tasks();
            if list.is_empty() {
                Ok("当前没有 AI 助手派发的任务".into())
            } else {
                Ok(list
                    .iter()
                    .take(20)
                    .map(|task| {
                        format!(
                            "{} | 待办={} | 项目={} | Agent={} | 阶段={} | {} | 更新={}",
                            task.id,
                            task.todo_id,
                            task.project,
                            if task.agent.is_empty() { "-" } else { &task.agent },
                            task.stage,
                            task.message,
                            task.updated_at
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        "dispatch_todo" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id；请先调用 list_todos")?;
            let message = spawn_assistant_dispatch(app.clone(), todo_id.clone())?;
            Ok(format!("{message}（todo:{todo_id} 已进入 AI 监督）"))
        }
        "set_todo_status" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            let status = manager_arg(args, "status").ok_or("缺少 status")?;
            todos::update(&todo_id, &status, None)?;
            let view = todos::build(&ledger::load_entries());
            let _ = todos::sync_all(&projects::load_projects(), &view);
            Ok(format!("todo:{todo_id} 状态已改为 {status}"))
        }
        "assign_persona" => {
            let agent_id = manager_arg(args, "agent_id").ok_or("缺少 agent_id")?;
            let pool_id = manager_arg(args, "pool_id");
            personas::assign_agent(&agent_id, pool_id.as_deref());
            crate::injector::refresh_agent_context_fast(&agent_id);
            Ok(match pool_id {
                Some(pool) => {
                    format!("已把 {agent_id} 分配到人设池 {pool}，并刷新全局人设与已登记项目规则")
                }
                None => format!("已把 {agent_id} 移出人设池，并刷新人设与项目规则"),
            })
        }
        "create_persona_pool" => {
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            let pool = personas::create_pool(&name)?;
            Ok(format!("已创建人设池「{}」（{}）", pool.name, pool.id))
        }
        "rename_persona_pool" => {
            let pool_id = manager_arg(args, "pool_id").ok_or("缺少 pool_id")?;
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            let pool = personas::rename_pool(&pool_id, &name)?;
            refresh_pool_agents(&pool_id);
            Ok(format!("人设池已改名为「{}」", pool.name))
        }
        "delete_persona_pool" => {
            let pool_id = manager_arg(args, "pool_id").ok_or("缺少 pool_id")?;
            let agents: Vec<String> = personas::list_pools()
                .into_iter()
                .find(|pool| pool.id == pool_id)
                .map(|pool| pool.agents)
                .unwrap_or_default();
            personas::delete_pool(&pool_id)?;
            refresh_agents(&agents);
            Ok(format!("已删除人设池 {pool_id}（文件已移到备份目录）"))
        }
        "read_persona_file" => {
            let pool_id = manager_arg(args, "pool_id").ok_or("缺少 pool_id")?;
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            personas::read_pool_file(&pool_id, &name)
        }
        "save_persona_file" => {
            let pool_id = manager_arg(args, "pool_id").ok_or("缺少 pool_id")?;
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            let content = manager_arg(args, "content").ok_or("缺少 content")?;
            let file = personas::save_pool_file(&pool_id, &name, &content, None)?;
            refresh_pool_agents(&pool_id);
            Ok(format!("已保存人设文件 {}（{}）", file.name, pool_id))
        }
        "delete_persona_file" => {
            let pool_id = manager_arg(args, "pool_id").ok_or("缺少 pool_id")?;
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            personas::delete_pool_file(&pool_id, &name)?;
            refresh_pool_agents(&pool_id);
            Ok(format!("已删除人设文件 {name}（已移到备份目录）"))
        }
        "create_skill" => {
            let name = manager_arg(args, "name").ok_or("缺少 name")?;
            let content = manager_arg(args, "content").ok_or("缺少 content")?;
            let agents = args
                .get("agents")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let skill = SkillView {
                id: String::new(),
                name,
                description: manager_arg(args, "description").unwrap_or_default(),
                triggers: manager_arg(args, "triggers").unwrap_or_default(),
                agents,
                content,
                path: String::new(),
                updated_at: String::new(),
                files: Vec::new(),
            };
            let saved = crate::skills::save(skill)?;
            refresh_agents(&saved.agents);
            Ok(format!("已创建技能「{}」（{}）", saved.name, saved.id))
        }
        "update_skill" => {
            let skill_id = manager_arg(args, "skill_id").ok_or("缺少 skill_id")?;
            let previous_agents = crate::skills::get(&skill_id)
                .map(|skill| skill.agents)
                .unwrap_or_default();
            let mut skill = crate::skills::get(&skill_id).ok_or("技能不存在")?;
            if let Some(name) = manager_arg(args, "name") {
                skill.name = name;
            }
            if let Some(description) = manager_arg(args, "description") {
                skill.description = description;
            }
            if let Some(triggers) = manager_arg(args, "triggers") {
                skill.triggers = triggers;
            }
            if let Some(content) = manager_arg(args, "content") {
                skill.content = content;
            }
            if let Some(agents) = args.get("agents").and_then(|v| v.as_array()) {
                skill.agents = agents
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            let saved = crate::skills::save(skill)?;
            let mut affected = saved.agents.clone();
            for agent in previous_agents {
                if !affected.contains(&agent) {
                    affected.push(agent);
                }
            }
            refresh_agents(&affected);
            Ok(format!("已更新技能「{}」", saved.name))
        }
        "delete_skill" => {
            let skill_id = manager_arg(args, "skill_id").ok_or("缺少 skill_id")?;
            let agents = crate::skills::get(&skill_id)
                .map(|skill| skill.agents)
                .unwrap_or_default();
            crate::skills::delete(&skill_id)?;
            refresh_agents(&agents);
            Ok(format!("已删除技能 {skill_id}（目录已移到备份）"))
        }
        "assign_skill" => {
            let skill_id = manager_arg(args, "skill_id").ok_or("缺少 skill_id")?;
            let agent_id = manager_arg(args, "agent_id").ok_or("缺少 agent_id")?;
            let attached = args
                .get("attached")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let saved = crate::skills::assign(&skill_id, &agent_id, attached)?;
            crate::injector::refresh_agent_context_fast(&agent_id);
            Ok(if attached {
                format!("已把技能「{}」分配给 {agent_id}", saved.name)
            } else {
                format!("已把技能「{}」从 {agent_id} 移除", saved.name)
            })
        }
        "cleanup_backups" => {
            let keep = args
                .get("keep")
                .and_then(|v| v.as_u64())
                .unwrap_or_else(|| ledger::load_config().backup_keep.max(1) as u64)
                as usize;
            let result = injector::cleanup_backups(keep);
            Ok(format!(
                "已清理 {} 个旧备份，释放 {} 字节",
                result.removed, result.freed
            ))
        }
        "list_skills" => {
            let list = crate::skills::list();
            Ok(list
                .iter()
                .map(|s| {
                    format!(
                        "{} | {} | agents={} | {}",
                        s.id, s.name, s.agents.join(","), s.description
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "list_entries" => {
            let entries = ledger::load_entries();
            Ok(entries
                .iter()
                .rev()
                .filter(|e| e.kind != "injection" && e.kind != "workspace_change")
                .take(20)
                .map(|e| {
                    format!(
                        "{} | {} | {} | {}",
                        e.project, e.kind, e.agent, e.summary.replace('\n', " ")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "read_skill" => {
            let id = manager_arg(args, "skill_id")
                .or_else(|| manager_arg(args, "id"))
                .ok_or("缺少 skill_id；请先调用 list_skills")?;
            let skill = crate::skills::get(&id).ok_or("技能不存在")?;
            Ok(format!(
                "{}（{}）\n{}\n\n{}",
                skill.name,
                skill.id,
                skill.description,
                crate::skills::excerpt(&skill.content, 3000)
            ))
        }
        "search_skills" => {
            let query = manager_arg(args, "query").unwrap_or_default();
            Ok(search_skill_files(&query))
        }
        "search_files" => {
            let query = manager_arg(args, "query").ok_or("缺少 query")?;
            search_local_files(&query, manager_arg(args, "root"))
        }
        "search_project_files" => {
            let query = manager_arg(args, "query").ok_or("缺少 query")?;
            let hits = search_project_files_blocking(&query, Some(40));
            if hits.is_empty() {
                Ok("没有匹配的项目内文件".into())
            } else {
                Ok(hits
                    .iter()
                    .map(|hit| format!("{} :: {}", hit.project_name, hit.relative))
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        "list_commits" => {
            let project = manager_project(args)?;
            if !git_guard::is_git(&project.path) {
                return Ok(format!("「{}」不是 Git 仓库", project.name));
            }
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 50) as usize;
            let list = git_guard::recent_commits(&project.path, limit);
            if list.is_empty() {
                Ok("没有 Git 提交记录".into())
            } else {
                Ok(list
                    .iter()
                    .map(|c| {
                        format!("{} | {} | {} | {}", c.short, c.date, c.author, c.subject)
                    })
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        "read_file" => {
            let path = manager_arg(args, "path").ok_or("缺少 path")?;
            read_local_text(&path)
        }
        "run_shell" => {
            let command = manager_arg(args, "command").ok_or("缺少 command")?;
            let timeout = args.get("timeout").and_then(|value| {
                value.as_u64().or_else(|| {
                    value
                        .as_str()
                        .and_then(|text| text.trim().parse::<u64>().ok())
                })
            });
            run_shell_command(&command, manager_arg(args, "cwd"), timeout)
        }
        "write_file" => {
            let path = manager_arg(args, "path").ok_or("缺少 path")?;
            let content = manager_arg(args, "content").ok_or("缺少 content")?;
            let target = manager_write_path(&path)?;
            if content.len() > 1024 * 1024 {
                return Err("文件内容超过 1 MB，请分块写入".into());
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
            }
            fs::write(&target, content).map_err(|e| format!("写入失败：{e}"))?;
            Ok(format!("已写入 {}", target.to_string_lossy()))
        }
        "fetch_url" => {
            let url = manager_arg(args, "url").ok_or("缺少 url")?;
            Ok(fetch_url_text(&url)?
                .chars()
                .take(20000)
                .collect::<String>())
        }
        "install_skill_from_url" => {
            let url = manager_arg(args, "url").ok_or("缺少 url")?;
            let content = fetch_url_text(&url)?;
            if content.trim().is_empty() {
                return Err("下载内容为空".into());
            }
            let fallback = url
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or("downloaded-skill")
                .trim_end_matches(".md")
                .to_string();
            let name = manager_arg(args, "name").unwrap_or(fallback);
            let agents = args
                .get("agents")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let skill = SkillView {
                id: String::new(),
                name,
                description: manager_arg(args, "description")
                    .unwrap_or_else(|| format!("从 {url} 安装")),
                triggers: manager_arg(args, "triggers").unwrap_or_default(),
                agents,
                content,
                path: String::new(),
                updated_at: String::new(),
                files: Vec::new(),
            };
            let saved = crate::skills::save(skill)?;
            Ok(format!("已安装技能「{}」（{}）", saved.name, saved.id))
        }
        "get_task_persona" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            let persona = crate::task_personas::get(&todo_id);
            Ok(format!(
                "任务人设：{}\n技能：{}",
                if persona.content.is_empty() {
                    "（空）"
                } else {
                    &persona.content
                },
                persona.skill_ids.join(",")
            ))
        }
        "save_task_persona" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            let content = manager_arg(args, "content").unwrap_or_default();
            let skill_ids = args
                .get("skill_ids")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let saved = crate::task_personas::save(
                &todo_id,
                TaskPersona {
                    content,
                    skill_ids,
                },
            )?;
            Ok(format!(
                "已保存 todo:{todo_id} 的任务人设与 {} 个技能",
                saved.skill_ids.len()
            ))
        }
        "attach_skill_to_todo" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            let skill_id = manager_arg(args, "skill_id").ok_or("缺少 skill_id")?;
            let mut persona = crate::task_personas::get(&todo_id);
            if !persona.skill_ids.contains(&skill_id) {
                persona.skill_ids.push(skill_id.clone());
            }
            crate::task_personas::save(&todo_id, persona)?;
            Ok(format!("已把技能 {skill_id} 附加到 todo:{todo_id}"))
        }
        "run_todo" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            let agent_id = manager_arg(args, "agent_id");
            let outcome = run_todo_inner(
                todo_id.clone(),
                agent_id,
                Some("由 AI 管理者直接执行；完成后必须回写 todo_update done。".into()),
                true,
            )?;
            Ok(outcome.message)
        }
        "delete_todo" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            delete_todo(todo_id.clone())?;
            crate::task_personas::remove(&todo_id);
            Ok(format!("已删除 todo:{todo_id}（账本先备份）"))
        }
        "update_project_brief" => {
            let project = manager_project(args)?;
            let content = manager_arg(args, "content").ok_or("缺少 content")?;
            save_project_brief(project.id, content)?;
            Ok(format!("已更新项目「{}」的 Inbox 简报", project.name))
        }
        "create_project" => {
            let path = manager_arg(args, "path").ok_or("缺少项目目录 path")?;
            // 只登记到账本，不改动项目内的 Git 钩子与指令文件；用户要注入时
            // 再由 AI 助手单独调用注入动作。
            let project = add_project(path, Some(false), Some(false))?;
            Ok(format!(
                "已登记项目「{}」（{}），未改动项目内文件；需要时可手动注入契约或安装 Git 守卫",
                project.name, project.id
            ))
        }
        "set_project_agent" => {
            let project = manager_project(args)?;
            let agent_id = manager_arg(args, "agent_id").unwrap_or_default();
            projects::set_executor(&project.id, &agent_id)?;
            Ok(if agent_id.is_empty() {
                format!("已把项目「{}」的执行 Agent 恢复为自动选择", project.name)
            } else {
                format!(
                    "已把项目「{}」的执行 Agent 设为 {agent_id}（不影响已注入的契约目标）",
                    project.name
                )
            })
        }
        "rename_project" => {
            let project = manager_project(args)?;
            let alias = manager_arg(args, "alias")
                .or_else(|| manager_arg(args, "name"))
                .ok_or("缺少 alias（新的显示名）")?;
            let note = manager_arg(args, "note").unwrap_or_else(|| project.note.clone());
            projects::set_label(&project.id, &alias, &note)?;
            Ok(format!(
                "已把项目「{}」的显示名改为「{}」（磁盘目录未变）",
                project.name, alias
            ))
        }
        "usage_report" => {
            let projects_list = projects::load_projects();
            let entries = ledger::load_entries();
            let todos = todos::build(&entries);
            let timings = build_timings(&projects_list, &todos, &entries);
            let usage = crate::usage::project_summaries();
            let task_usage = crate::usage::task_summaries();
            let filter = manager_arg(args, "project").map(|value| value.to_lowercase());
            let today = today_active_minutes(&entries);
            let mut lines = vec![format!("今日活动估算：{} 分钟", today)];
            for project in &projects_list {
                if let Some(key) = &filter {
                    let hit = project.name.to_lowercase().contains(key)
                        || project.alias.to_lowercase().contains(key)
                        || project.id.to_lowercase() == *key;
                    if !hit {
                        continue;
                    }
                }
                let gateway = usage
                    .iter()
                    .find(|item| item.project_id == project.id || item.project == project.name);
                let timing = timings
                    .iter()
                    .find(|item| item.project_id == project.id || item.project == project.name);
                let tokens = gateway.map(|item| item.total_tokens).unwrap_or(0);
                let calls = gateway.map(|item| item.calls).unwrap_or(0);
                let minutes = timing
                    .map(|item| {
                        if item.session_minutes > 0 {
                            item.session_minutes
                        } else {
                            item.ledger_minutes
                        }
                    })
                    .unwrap_or(0);
                lines.push(format!(
                    "{} | {} tok | {} 次调用 | {} 分钟 | 待办 {} 完成/{} 进行中/{} 待开始",
                    project.alias.is_empty().then(|| project.name.clone()).unwrap_or_else(|| project.alias.clone()),
                    tokens,
                    calls,
                    minutes,
                    timing.map(|item| item.done_todos).unwrap_or(0),
                    timing.map(|item| item.doing_todos).unwrap_or(0),
                    timing.map(|item| item.open_todos).unwrap_or(0),
                ));
            }
            let mut done: Vec<&crate::models::TodoView> =
                todos.iter().filter(|todo| todo.status == "done").collect();
            done.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
            lines.push("任务级成本（最近 5 条已完成）：".into());
            let mut task_lines = 0;
            for todo in done {
                if let Some(key) = &filter {
                    if !todo.project.to_lowercase().contains(key) {
                        continue;
                    }
                }
                let actual = task_usage.iter().find(|item| item.todo_id == todo.id);
                let minutes = match (
                    chrono::DateTime::parse_from_rfc3339(&todo.created_at),
                    chrono::DateTime::parse_from_rfc3339(&todo.updated_at),
                ) {
                    (Ok(created), Ok(updated)) => (updated - created).num_minutes().max(0),
                    _ => 0,
                };
                lines.push(format!(
                    "- {} | {} | {} 分钟 | {}",
                    todo.project,
                    todo.content.chars().take(42).collect::<String>(),
                    minutes,
                    actual
                        .map(|item| format!("{} tok / {} 次调用（实测）", item.tokens, item.calls))
                        .unwrap_or_else(|| "无网关 todo 归属，Token 不可测".into())
                ));
                task_lines += 1;
                if task_lines >= 5 {
                    break;
                }
            }
            Ok(lines.join("\n"))
        }
        "preview_todo_agent" => {
            let todo_id = manager_arg(args, "todo_id").ok_or("缺少 todo_id")?;
            preview_todo_agent(todo_id)
        }
        other => Err(format!("未知工具「{other}」；可用工具见系统提示")),
    }
}

/// High-privilege Agent manager. The model plans in strict JSON, Log Trace
/// executes whitelisted tools, then the model sees results and continues.
#[tauri::command]
pub async fn assistant_manage(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    messages: Vec<crate::models::AssistantMessage>,
    mode: Option<String>,
) -> Result<ManagerReply, String> {
    require_main_window(&window)?;
    let config = ledger::load_config();
    let context = manager_context();
    let mode = match mode.as_deref() {
        Some("read") => "read",
        Some("execute") => "execute",
        _ => "manage",
    };
    let mode_hint = match mode {
        "read" => "只读：只能查询，不能修改任何东西。",
        "manage" => "管理：可以建/改/删待办、分配人设和技能、写任务人设和项目简报，但不能启动 Agent。",
        _ => "执行：可以完整接管本机。可运行 shell、读写用户目录和项目文件、联网下载、安装技能、启动 IDE/CLI Agent；只有凭据、push、删项目仍受保护。",
    };
    let system = format!(
        r#"你是 Log Trace 的 Agent 管理者。当前权限：{mode}（{mode_hint}）
你可以查看项目/待办/Agent/会话/人设池/技能库，管理待办、人设、技能和任务人设。执行权限下你可以直接操作这台电脑：运行命令、浏览网页、克隆/学习 GitHub 项目、安装技能、修改文件，而不是只给用户列步骤。
你有一个独立于用户项目的专属目录：文档目录放笔记/资料/方案，工作目录是执行命令和落临时文件的默认位置（相对路径写入也会落到这里）。不要把助手的临时文件或笔记散落到用户项目里。
管理类任务（整理/创建技能、修改人设记忆）优先直接调用 create_skill、update_skill、save_persona_file 等工具完成，不要创建待办再派发；只有需要改动项目代码或运行项目任务时才创建待办并派发。
你可以连续多轮调用工具：每一轮拿到结果后继续，直到任务完成或确实需要用户补充信息；不要只做一步就停，也不要把可以自己完成的步骤推给用户。
创建待办时必须显式传 project，项目从用户这句话或最近对话推断；用户没说项目时先 list_projects 并询问，禁止默认选「Log Trace」。执行 Agent 用项目自己的 executor/contracts，不要默认 Trae。
每次回复必须是严格 JSON，不要 Markdown 代码块：
{{"thinking":["一两句简短推理，最多 4 条"],"reply":"用中文说明你做了什么和下一步","actions":[{{"tool":"工具名","args":{{...}}}}]}}
可用工具：
- list_projects / list_todos / list_agents / list_personas / list_sessions / list_skills / list_entries {{}}
- search_projects {{"query":"可选关键词"}}（按已登记项目的 id、名称、显示名/别名与路径查找）
- read_skill {{"skill_id":"..."}}
- create_persona_pool {{"name":"池名"}}
- rename_persona_pool {{"pool_id":"...","name":"新名字"}}
- delete_persona_pool {{"pool_id":"..."}}
- read_persona_file {{"pool_id":"...","name":"PERSONA.md"}}
- save_persona_file {{"pool_id":"...","name":"PERSONA.md","content":"完整内容"}}
- delete_persona_file {{"pool_id":"...","name":"PERSONA.md"}}
- create_skill {{"name":"...","description":"...","triggers":"...","agents":["agent-id"],"content":"SKILL 正文"}}
- update_skill {{"skill_id":"...","name":"可选","description":"可选","triggers":"可选","agents":["agent-id"],"content":"可选"}}
- delete_skill {{"skill_id":"..."}}
- assign_skill {{"skill_id":"...","agent_id":"...","attached":true}}
- search_skills {{"query":"可选关键词"}}（搜索本机 Agent 与项目的 skills / SKILL.md）
- search_files {{"query":"文件名关键词","root":"可选，用户目录或项目路径"}}
- search_project_files {{"query":"文件名关键词"}}（只在已登记项目目录内搜索，用于定位项目文件）
- list_commits {{"project":"项目名或 id","limit":10}}（读取 Git 提交节点，用于解释进度）
- read_file {{"path":"绝对路径"}}（只读，拒绝凭据文件）
- run_shell {{"command":"PowerShell 命令","cwd":"可选目录","timeout":可选超时秒数，默认 300，最大 600}}（执行权限；超时自动终止；大范围扫描请分步或缩小目录）
- write_file {{"path":"绝对路径","content":"文本"}}（执行权限；用户目录或项目内）
- fetch_url {{"url":"https://..."}}（执行权限；抓取网页/API 文本）
- install_skill_from_url {{"url":"https://.../SKILL.md","name":"可选","description":"可选","agents":["agent-id"]}}（下载并安装技能）
- get_task_persona {{"todo_id":"..."}}
- preview_todo_agent {{"todo_id":"..."}}
- set_project_agent {{"project":"项目名或 id","agent_id":"..."}}
- create_todo {{"project":"项目名或 id","content":"..."}}
- set_todo_status {{"todo_id":"...","status":"open|doing|done"}}
- delete_todo {{"todo_id":"..."}}
- save_task_persona {{"todo_id":"...","content":"任务级人设文本","skill_ids":["skill-id"]}}
- attach_skill_to_todo {{"todo_id":"...","skill_id":"..."}}
- assign_persona {{"agent_id":"...","pool_id":"..."}}（pool_id 传 null 表示移出）
- update_project_brief {{"project":"项目名或 id","content":"..."}}
- create_project {{"path":"绝对目录"}}
- rename_project {{"project":"项目名/ID/显示名","alias":"新的显示名","note":"可选备注"}}（只改显示名，不移动磁盘目录）
- usage_report {{"project":"可选项目名"}}（返回今日活动估算、项目 Token、调用次数、用时与待办统计）
- cleanup_backups {{"keep":5}}
- list_dispatch_tasks {{}}（查看 AI 助手派发任务的最新阶段、实际 Agent 与结果）
- dispatch_todo {{"todo_id":"..."}}（AI 自动拆解成执行说明并后台派发、启动监督）
- run_todo {{"todo_id":"...","agent_id":"可选"}}（直接启动项目 Agent）
规则：需要 ID 时先调用 list_* 查询；不要编造 ID；不需要动作时 actions 为空；不要声称执行了未执行的动作。查找项目时，本地上下文与 list_projects 已包含项目名称与显示名/别名，project 参数支持项目 id、名称或显示名/别名；找不到时先调用 search_projects，再按文件名调用 search_project_files / search_files，不要臆测某个项目不存在。项目列表由本机 Agent 会话记录的工作目录聚合而来（例如 Qoder 读取 ~/.qoder-cn/projects 下的会话），名称取目录末段，显示名/别名由用户在项目页设置；不要声称自己做了全盘扫描。本对话的工具已经启用，不要回答「当前对话未启用所需工具」或「无法直接执行该操作」之类的话；如果某个工具需要更高权限（只读/管理模式下需要 run_shell、write_file、fetch_url 等执行权限工具），明确提示用户点击输入框底部权限切换到「执行」，其余允许的查询继续完成。大范围扫盘或耗时命令请拆成轻量分步命令，必要时显式传 timeout。
dispatch_todo / run_todo 只在执行权限可用；用户要求「拆解 / 派发 / 推进执行」待办时，直接由你调用 dispatch_todo（内部会生成执行说明、选择项目 Agent 并启动监督），不要只给用户列操作步骤；派发后可调用 list_dispatch_tasks 查看阶段与结果，再告知用户「任务在后台运行，你可以继续对话」。人设、长期记忆与技能已经写入对应 Agent 的规则或任务文件，不要在建待办/任务人设时把整段人设复制进待办正文。
执行权限下 run_shell 就是你的手：可以用 git clone、npm、python、curl 等完成任务。不要反复向用户确认常规步骤，也不要因为一次命令失败就停下，先读错误再换办法。
凭据文件（.env、.ssh、id_rsa、token 等）禁止读取或写入；git push 由项目守卫强制人工审批，不要尝试绕过。
技能库是 SKILL.md 指令包；任务人设只作用于指定待办，不要写进项目通用契约。
当前 Log Trace 能力：新增项目会自动注入记账契约，移除项目会同步移除契约与人设规则；项目页支持按名称/路径/目录内文件检索和 Agent 筛选；进度页展示账本变更与 Git 提交；用量页提供 Token 方阵、每日 Token 与任务成本（网关带 todo 归属头时为实测，否则标注估算）。

本地上下文：
{context}"#
    );
    // 长任务可能跨越很多轮工具调用：把最近的用户请求固定注入系统提示，
    // 这样即使历史窗口压缩、用户后面只发「继续」，模型也不会忘记原始目标。
    let pinned_prompts: Vec<String> = {
        let mut prompts: Vec<String> = messages
            .iter()
            .filter(|m| {
                m.role != "assistant"
                    && !m.content.trim().is_empty()
                    && !m.content.starts_with("工具 ")
            })
            .map(|m| {
                m.content
                    .trim()
                    .chars()
                    .take(2000)
                    .collect::<String>()
            })
            .collect();
        if prompts.len() > 6 {
            prompts = prompts.split_off(prompts.len() - 6);
        }
        prompts
    };
    let system = if pinned_prompts.is_empty() {
        system
    } else {
        let mut extra = String::from(
            "\n\n最近的用户请求（长循环中始终以这些请求为目标；若已经全部完成再收尾）：",
        );
        for (index, prompt) in pinned_prompts.iter().enumerate() {
            extra.push_str(&format!("\n{}. {}", index + 1, prompt));
        }
        format!("{system}{extra}")
    };
    let mut working = messages;
    let mut actions: Vec<ManagerAction> = Vec::new();
    let mut thinking: Vec<String> = Vec::new();
    let mut reply = String::new();
    let max_rounds = if mode == "execute" {
        240
    } else if mode == "manage" {
        80
    } else {
        40
    };
    let max_actions = if mode == "execute" {
        40
    } else if mode == "manage" {
        20
    } else {
        16
    };
    let max_parse_retries = 2u32;
    let mut parse_retries = 0u32;
    let mut plan_retries = 0u32;
    let mut malformed_stop = false;
    let time_limit_secs: u64 = if mode == "execute" {
        1800
    } else if mode == "manage" {
        900
    } else {
        600
    };
    let started = std::time::Instant::now();
    let mut last_call_key: Option<String> = None;
    let mut repeat_streak = 0u32;
    let mut stalled = false;
    for _round in 0..max_rounds {
        // 长任务保留时间上限：超时先停下并给出“继续对话接着做”的出口，
        // 避免模型或网络卡死时界面一直转圈。
        if started.elapsed() > std::time::Duration::from_secs(time_limit_secs) {
            reply = format!(
                "本轮已运行超过 {} 分钟，先停在这里；可以继续对话让我接着做。",
                time_limit_secs / 60
            );
            break;
        }
        let text = crate::assistant::chat_with_system(&working, &config, &system).await?;
        let (next_reply, next_thinking, planned, malformed) = manager_parse(&text);
        for step in next_thinking {
            if !thinking.contains(&step) && thinking.len() < 24 {
                thinking.push(step);
            }
        }
        let looks_like_refusal = planned.is_empty()
            && !malformed
            && (next_reply.contains("未启用所需工具")
                || next_reply.contains("未启用工具")
                || next_reply.contains("无法直接执行该操作")
                || next_reply.contains("没有可用工具")
                || next_reply.contains("无法调用工具"));
        if looks_like_refusal && parse_retries < max_parse_retries {
            parse_retries += 1;
            // 某些模型会误以为自己没有工具而直接拒绝；提醒它工具已经启用后重试，
            // 避免把本可查询的问题误答成「当前对话未启用所需工具」。
            working.push(crate::models::AssistantMessage {
                role: "assistant".into(),
                content: text.chars().take(2000).collect(),
                attachments: Vec::new(),
            });
            working.push(crate::models::AssistantMessage {
                role: "user".into(),
                content: "工具已经在本对话启用，不要声称未启用工具或无法执行操作。请直接输出 JSON actions 调用当前权限允许的工具（例如 list_projects / search_projects / list_sessions / search_project_files / search_files / read_file）；如果任务确实需要执行权限，请在 reply 中明确提示用户点击输入框底部切到「执行」，其余查询继续完成。".into(),
                attachments: Vec::new(),
            });
            continue;
        }
        if malformed {
            if parse_retries < max_parse_retries {
                parse_retries += 1;
                // 模型偶尔会把 JSON 截断或写坏：把失败输出和纠正要求带回对话，
                // 让它只补一个完整的总结 JSON，不重复已成功的工具调用。
                working.push(crate::models::AssistantMessage {
                    role: "assistant".into(),
                    content: text.chars().take(4000).collect(),
                    attachments: Vec::new(),
                });
                working.push(crate::models::AssistantMessage {
                    role: "user".into(),
                    content: "上一条回复不是完整合法的 JSON（可能被截断或格式错误）。请只输出一个严格 JSON 对象，不要 Markdown 代码块，不要重复调用已经成功的工具，直接总结已完成的结果并给出下一步建议：{\"thinking\":[\"最多 2 条简短推理\"],\"reply\":\"中文总结\",\"actions\":[]}".into(),
                    attachments: Vec::new(),
                });
                continue;
            }
            malformed_stop = true;
            break;
        }
        // 模型只说了一句「我先确认目录结构，再生成…」就停下（没有 actions）：
        // 这通常是偷懒返回普通文本而不是严格 JSON。自动追问并要求立刻调用工具，
        // 避免用户必须手动一次次发「继续」。
        if planned.is_empty() && plan_retries < 3 && looks_like_plan_only(&next_reply) {
            plan_retries += 1;
            working.push(crate::models::AssistantMessage {
                role: "assistant".into(),
                content: text.chars().take(2000).collect(),
                attachments: Vec::new(),
            });
            working.push(crate::models::AssistantMessage {
                role: "user".into(),
                content: "不要停在计划或「我先确认/接下来要做什么」的描述上。请立刻输出严格 JSON 并在 actions 中调用工具执行你刚才说的第一步（例如 list_projects / search_projects / search_files / read_file / run_shell / create_skill / write_file 等，按当前权限选择）；每完成一步根据工具结果继续，直到真正完成。只有任务已全部完成、或确实必须用户补充信息时，才允许 actions 为空并在 reply 中说明。".into(),
                attachments: Vec::new(),
            });
            continue;
        }
        if !next_reply.trim().is_empty() {
            reply = next_reply;
        }
        // Keep the assistant's own plan in the transcript. Without it, local
        // models tend to repeat the same tool call because they cannot see what
        // they just decided.
        if !planned.is_empty() {
            working.push(crate::models::AssistantMessage {
                role: "assistant".into(),
                content: text.clone(),
                attachments: Vec::new(),
            });
        }
        if planned.is_empty() {
            break;
        }
        for action in planned.into_iter().take(max_actions) {
            let tool = action
                .get("tool")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let args = action
                .get("args")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            let call_key = format!("{tool}|{args}");
            if last_call_key.as_deref() == Some(call_key.as_str()) {
                repeat_streak += 1;
            } else {
                last_call_key = Some(call_key);
                repeat_streak = 1;
            }
            if repeat_streak >= 3 {
                reply = format!(
                    "检测到连续重复调用 `{tool}` 且没有进展，已停止本轮。请补充更具体的信息，或让我换一种方式。"
                );
                stalled = true;
                break;
            }
            let (ok, summary) = match manager_execute(&app, mode, &tool, &args) {
                Ok(summary) => (true, summary),
                Err(err) => (false, err),
            };
            actions.push(ManagerAction {
                tool: tool.clone(),
                summary: summary.chars().take(80).collect(),
                ok,
            });
            // Feeding megabytes of shell output back into the model makes the
            // next round slow and often causes it to lose the JSON contract.
            let fed: String = summary.chars().take(6000).collect();
            working.push(crate::models::AssistantMessage {
                role: "user".into(),
                content: format!(
                    "工具 {tool} 执行结果（{}）：{fed}",
                    if ok { "成功" } else { "失败" }
                ),
                attachments: Vec::new(),
            });
        }
        if stalled {
            break;
        }
    }
    if !actions.is_empty() {
        let summary = actions
            .iter()
            .map(|a| format!("{}:{}", a.tool, if a.ok { "ok" } else { "fail" }))
            .collect::<Vec<_>>()
            .join("；");
        let short: String = summary.chars().take(160).collect();
        let _ = ledger::append_quick_note(
            "Log Trace",
            "agent_record",
            &format!("AI 管理者执行：{short}"),
        );
    }
    if malformed_stop {
        if actions.is_empty() {
            reply = "模型返回的动作格式不完整，本轮已安全停止；没有执行任何未识别的操作。请再发一次更明确的指令。".into();
        } else {
            let done: Vec<String> = actions
                .iter()
                .take(6)
                .map(|a| format!("{}·{}", a.tool, if a.ok { "成功" } else { "失败" }))
                .collect();
            reply = format!(
                "本轮已执行 {} 个动作（{}），但模型在汇总阶段返回的格式仍不完整，已安全停止；没有执行任何未识别的操作。可以继续发消息让我接着总结。",
                actions.len(),
                done.join("、")
            );
        }
    } else if reply.trim().is_empty() {
        reply = if actions.is_empty() {
            "我已查看当前状态，没有需要执行的动作。".into()
        } else {
            format!("已执行 {} 个动作，详见下方记录。", actions.len())
        };
    }
    Ok(ManagerReply {
        reply,
        thinking,
        actions,
    })
}

#[tauri::command]
pub async fn suggest_commit_message(project_id: String) -> Result<String, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    ensure_project_allowed(&project)?;
    let config = ledger::load_config();
    crate::assistant::suggest_commit_message(&project.path, &config).await
}

#[tauri::command]
pub async fn import_git_history(
    window: tauri::WebviewWindow,
    project_id: String,
    limit: Option<usize>,
) -> Result<usize, String> {
    require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let project = projects::get_project(&project_id).ok_or("项目不存在")?;
        ensure_project_allowed(&project)?;
        git_guard::import_git_history(&project, limit.unwrap_or(100))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cleanup_backups(keep: usize) -> CleanupResult {
    injector::cleanup_backups(keep)
}

#[tauri::command]
pub fn update_config(config: Config) -> Result<Config, String> {
    let mut config = config;
    if config.auto_allow_max_lines < 0
        || config.auto_allow_max_files < 0
        || config.split_above_lines <= config.auto_allow_max_lines
        || config.split_above_files <= config.auto_allow_max_files
        || config.max_commits_per_hour < 1
    {
        return Err("阈值不合法：拆分阈值必须大于自动放行阈值，频率上限至少为 1".into());
    }
    config.backup_keep = config.backup_keep.clamp(1, 50);
    if config.gateway_port < 1024 {
        config.gateway_port = 8787;
    }
    // 公共中继的房间地址和开关由后端生成/维护，前端只读；若保存设置时
    // 传来的配置里是空的（旧版前端类型没有这两个字段），沿用已落盘的值，
    // 避免保存一次设置就把公网配对地址清掉。
    let existing = ledger::load_config();
    if config.relay_remote_url.trim().is_empty() && !existing.relay_remote_url.trim().is_empty() {
        config.relay_remote_url = existing.relay_remote_url;
        config.relay_remote_enabled = config.relay_remote_enabled || existing.relay_remote_enabled;
    }
    if !config.relay_remote_enabled && !config.relay_remote_url.trim().is_empty() {
        config.relay_remote_enabled = true;
    }
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(paths::config_file(), json).map_err(|e| format!("保存配置失败：{e}"))?;
    // 「推送拦截策略」写在 pre-push 钩子里，改完配置必须重写各项目的钩子，
    // 否则设置页的开关对已经装过守卫的项目不生效。
    for project in projects::load_projects() {
        if project.guard_disabled || projects::is_container_blocked(&project) {
            continue;
        }
        if git_guard::is_git(&project.path) {
            let _ = security::install_precommit_hook(&project);
        }
    }
    Ok(config)
}

fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            total += dir_size(&p);
        } else if let Ok(meta) = entry.metadata() {
            total += meta.len();
        }
    }
    total
}

/// Match the native Windows caption bar to the app's theme instead of letting
/// DWM paint its default dark-gray title bar above the custom palette.
#[tauri::command]
pub fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    require_main_window(&window)?;
    #[cfg(target_os = "windows")]
    {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let light = theme == "light";
        // COLORREF is 0x00BBGGRR.
        let (caption, text, border, dark) = if light {
            (0x00F7F5F4u32, 0x00231D1Au32, 0x00E8E2DFu32, 0i32)
        } else {
            (0x000D0D0Du32, 0x00EDEDEDu32, 0x002B2B2Bu32, 1i32)
        };
        unsafe {
            let _ = DwmSetWindowAttribute(hwnd, 35, &caption as *const u32 as *const _, 4);
            let _ = DwmSetWindowAttribute(hwnd, 36, &text as *const u32 as *const _, 4);
            let _ = DwmSetWindowAttribute(hwnd, 34, &border as *const u32 as *const _, 4);
            let _ = DwmSetWindowAttribute(hwnd, 20, &dark as *const i32 as *const _, 4);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = theme;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[link(name = "dwmapi")]
unsafe extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: isize,
        attribute: u32,
        value: *const core::ffi::c_void,
        size: u32,
    ) -> i32;
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static DATA_SIZE: OnceLock<Mutex<Option<(Instant, u64)>>> = OnceLock::new();
    let cached_size = || -> u64 {
        let cell = DATA_SIZE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cell.lock() {
            if let Some((at, size)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(60) {
                    return *size;
                }
            }
        }
        let size = dir_size(&paths::ledger_home());
        if let Ok(mut guard) = cell.lock() {
            *guard = Some((Instant::now(), size));
        }
        size
    };
    let (backup_count, backup_size) = injector::backup_stats();
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: paths::ledger_home().to_string_lossy().into_owned(),
        data_size: cached_size(),
        backup_count,
        backup_size,
        agent_count: detection::detect_all_cached().iter().filter(|a| a.installed).count(),
        tauri_version: "2".into(),
    }
}

#[tauri::command]
pub fn list_personas() -> Vec<PersonaFile> {
    personas::list()
}

#[tauri::command]
pub fn read_persona(name: String) -> Result<String, String> {
    personas::read(&name)
}

#[tauri::command]
pub fn save_persona(name: String, content: String) -> Result<PersonaFile, String> {
    personas::save(&name, &content)
}

#[tauri::command]
pub fn delete_persona(name: String) -> Result<(), String> {
    personas::delete(&name)
}

#[tauri::command]
pub fn list_persona_pools() -> Vec<crate::models::PersonaPoolView> {
    personas::list_pools()
}

/// Refresh the generated context for every Agent assigned to a pool after a
/// persona file change. Contracts are static, so there is no need to rewrite
/// every project's contract file here.
fn refresh_pool_agents(pool_id: &str) {
    let agents: Vec<String> = personas::list_pools()
        .into_iter()
        .find(|pool| pool.id == pool_id)
        .map(|pool| pool.agents)
        .unwrap_or_default();
    for agent in agents {
        crate::injector::refresh_agent_context_fast(&agent);
    }
}

fn refresh_agents(agents: &[String]) {
    for agent in agents {
        crate::injector::refresh_agent_context_fast(agent);
    }
}

fn refresh_all_contracts() {
    for project in projects::load_projects() {
        if !projects::is_container_blocked(&project) {
            injector::refresh_existing(&project);
        }
    }
}

/// Persona/skill edits used to block the UI while every project contract was
/// rewritten. The targeted Agent context and native skills are written
/// synchronously before this returns; project rules catch up in the
/// background.
fn refresh_all_contracts_async() {
    std::thread::spawn(refresh_all_contracts);
}

#[tauri::command]
pub fn create_persona_pool(name: String) -> Result<crate::models::PersonaPoolView, String> {
    personas::create_pool(&name)
}

#[tauri::command]
pub fn rename_persona_pool(
    pool_id: String,
    name: String,
) -> Result<crate::models::PersonaPoolView, String> {
    let view = personas::rename_pool(&pool_id, &name)?;
    refresh_pool_agents(&pool_id);
    Ok(view)
}

#[tauri::command]
pub fn delete_persona_pool(pool_id: String) -> Result<(), String> {
    let agents: Vec<String> = personas::list_pools()
        .into_iter()
        .find(|pool| pool.id == pool_id)
        .map(|pool| pool.agents)
        .unwrap_or_default();
    personas::delete_pool(&pool_id)?;
    for agent in agents {
        crate::injector::refresh_agent_context_fast(&agent);
    }
    // 删除人设池后做一次全量清扫，确保项目根目录不残留已失效的人设规则文件。
    refresh_all_contracts_async();
    Ok(())
}

#[tauri::command]
pub fn assign_persona_pool(
    agent_id: String,
    pool_id: Option<String>,
) -> Vec<crate::models::PersonaPoolView> {
    let views = personas::assign_agent(&agent_id, pool_id.as_deref());
    // Drag-to-pool must not scan Agent sessions, create projects or inject new
    // contracts. It only rewrites global persona/skill surfaces and project
    // rules for projects that already have a Log Trace contract.
    crate::injector::refresh_agent_context_fast(&agent_id);
    refresh_all_contracts_async();
    views
}

/// Refresh persona rules in already-registered projects that already carry a
/// Log Trace contract. Never creates projects or injects new contracts.
#[tauri::command]
pub fn sync_persona_projects() -> usize {
    let mut changed = 0usize;
    for agent_id in personas::assigned_agents() {
        changed += crate::injector::refresh_agent_context_fast(&agent_id);
    }
    for project in projects::load_projects() {
        if !projects::is_container_blocked(&project) {
            changed += injector::refresh_existing(&project);
        }
    }
    changed
}

#[tauri::command]
pub fn list_skills() -> Vec<SkillView> {
    crate::skills::list()
}

#[tauri::command]
pub fn read_skill(id: String) -> Result<SkillView, String> {
    crate::skills::get(&id).ok_or("技能不存在".into())
}

#[tauri::command]
pub fn save_skill(skill: SkillView) -> Result<SkillView, String> {
    let previous = crate::skills::get(&skill.id)
        .map(|old| old.agents)
        .unwrap_or_default();
    let saved = crate::skills::save(skill)?;
    let mut agents = saved.agents.clone();
    for agent in previous {
        if !agents.contains(&agent) {
            agents.push(agent);
        }
    }
    for agent in agents {
        crate::injector::refresh_agent_context_fast(&agent);
    }
    Ok(saved)
}

#[tauri::command]
pub fn delete_skill(id: String) -> Result<(), String> {
    let agents = crate::skills::get(&id)
        .map(|skill| skill.agents)
        .unwrap_or_default();
    crate::skills::delete(&id)?;
    for agent in agents {
        crate::injector::refresh_agent_context_fast(&agent);
    }
    // 技能删除后全量清扫：移除原生 skills 副本、技能索引与残留的规则文件。
    refresh_all_contracts_async();
    Ok(())
}

#[tauri::command]
pub fn assign_skill_agent(
    id: String,
    agent_id: String,
    attached: bool,
) -> Result<SkillView, String> {
    let saved = crate::skills::assign(&id, &agent_id, attached)?;
    crate::injector::refresh_agent_context_fast(&agent_id);
    refresh_all_contracts_async();
    Ok(saved)
}

/// 给技能添加附件（复制进技能目录），并把引用了该技能的 Agent 上下文刷新一遍。
#[tauri::command]
pub fn attach_skill_file(id: String, path: String) -> Result<SkillView, String> {
    let saved = crate::skills::attach_file(&id, &path)?;
    for agent in &saved.agents {
        crate::injector::refresh_agent_context_fast(agent);
    }
    Ok(saved)
}

#[tauri::command]
pub fn remove_skill_file(id: String, name: String) -> Result<SkillView, String> {
    let saved = crate::skills::remove_file(&id, &name)?;
    for agent in &saved.agents {
        crate::injector::refresh_agent_context_fast(agent);
    }
    Ok(saved)
}

#[tauri::command]
pub fn get_task_persona(todo_id: String) -> TaskPersona {
    crate::task_personas::get(&todo_id)
}

#[tauri::command]
pub fn save_task_persona(
    todo_id: String,
    persona: TaskPersona,
) -> Result<TaskPersona, String> {
    crate::task_personas::save(&todo_id, persona)
}

#[tauri::command]
pub fn read_pool_persona(pool_id: String, name: String) -> Result<String, String> {
    personas::read_pool_file(&pool_id, &name)
}

#[tauri::command]
pub fn save_pool_persona(
    pool_id: String,
    name: String,
    content: String,
    base: Option<String>,
) -> Result<PersonaFile, String> {
    let file = personas::save_pool_file(&pool_id, &name, &content, base.as_deref())?;
    refresh_pool_agents(&pool_id);
    Ok(file)
}

#[tauri::command]
pub fn delete_pool_persona(pool_id: String, name: String) -> Result<(), String> {
    personas::delete_pool_file(&pool_id, &name)?;
    refresh_pool_agents(&pool_id);
    refresh_all_contracts_async();
    Ok(())
}

#[tauri::command]
pub fn attach_pool_persona(pool_id: String, source: String) -> Result<PersonaFile, String> {
    let file = personas::attach_pool_file(&pool_id, &source)?;
    refresh_pool_agents(&pool_id);
    Ok(file)
}

#[tauri::command]
pub fn attach_persona(source: String) -> Result<PersonaFile, String> {
    personas::attach(&source)
}

#[tauri::command]
pub fn github_config() -> GithubConfigView {
    github::view()
}

#[tauri::command]
pub fn github_save(
    token: Option<String>,
    sync_repo: Option<String>,
) -> Result<GithubConfigView, String> {
    github::save_config(token, sync_repo)
}

#[tauri::command]
pub fn github_use_gh() -> Result<GithubConfigView, String> {
    github::use_gh()
}

#[tauri::command]
pub async fn github_test() -> Result<String, String> {
    github::test_connection().await
}

#[tauri::command]
pub async fn github_inspect_sync_repo(repo: String) -> Result<github::SyncRepoInfo, String> {
    github::inspect_sync_repo(repo).await
}

#[tauri::command]
pub async fn github_repo(project_id: String) -> Result<GithubRepoData, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    github::repo_data(&project).await
}

#[tauri::command]
pub async fn github_sync() -> Result<String, String> {
    github::sync_ledger().await
}

#[tauri::command]
pub async fn github_pull() -> Result<usize, String> {
    github::pull_ledger().await
}

#[tauri::command]
pub fn reject_superseded_proposals(window: tauri::WebviewWindow) -> Result<usize, String> {
    require_main_window(&window)?;
    let config = ledger::load_config();
    let projects_list = projects::load_projects();
    let entries = ledger::load_entries();
    let proposals = ledger::build_proposals(&projects_list, &entries, &config);
    let mut newest: HashMap<String, (String, String)> = HashMap::new();
    for p in proposals.iter().filter(|p| p.status == "pending") {
        let replace = newest
            .get(&p.project)
            .map(|(created, _)| p.created_at > *created)
            .unwrap_or(true);
        if replace {
            newest.insert(p.project.clone(), (p.created_at.clone(), p.id.clone()));
        }
    }
    let mut rejected = 0usize;
    for p in proposals.iter().filter(|p| p.status == "pending") {
        let keep = newest
            .get(&p.project)
            .map(|(_, id)| *id == p.id)
            .unwrap_or(false);
        if keep {
            continue;
        }
        ledger::set_proposal_state(
            &p.id,
            ProposalState {
                status: "rejected".into(),
                decided_at: paths::now_iso(),
                commit_hash: String::new(),
                note: "已被更新的同项目建议取代".into(),
            },
        )?;
        rejected += 1;
    }
    Ok(rejected)
}

#[tauri::command]
pub async fn github_check_update() -> Result<String, String> {
    github::check_update().await
}

#[tauri::command]
pub fn decide_proposal(
    window: tauri::WebviewWindow,
    proposal_id: String,
    action: String,
    message: Option<String>,
) -> Result<ActionResult, String> {
    require_main_window(&window)?;
    let config = ledger::load_config();
    let projects_list = projects::load_projects();
    let entries = ledger::load_entries();
    let proposals = ledger::build_proposals(&projects_list, &entries, &config);
    let proposal = proposals
        .iter()
        .find(|p| p.id == proposal_id)
        .ok_or("提交建议不存在")?;

    match action.as_str() {
        "approve" => {
            if proposal.status == "executed" {
                return Err("该建议已执行".into());
            }
            let project = projects_list
                .iter()
                .find(|p| p.path == proposal.project_path)
                .or_else(|| projects_list.iter().find(|p| p.name == proposal.project))
                .ok_or("未找到该建议对应的已登记项目，请先在设置中登记项目")?;
            ensure_project_allowed(project)?;
            git_guard::execute_proposal(project, proposal, &config, message, false)
        }
        "reject" => {
            ledger::set_proposal_state(
                &proposal.id,
                ProposalState {
                    status: "rejected".into(),
                    decided_at: paths::now_iso(),
                    commit_hash: String::new(),
                    note: "人工拒绝".into(),
                },
            )?;
            Ok(ActionResult {
                ok: true,
                message: "已拒绝该提交建议".into(),
                commit_hash: String::new(),
            })
        }
        "split" => {
            ledger::set_proposal_state(
                &proposal.id,
                ProposalState {
                    status: "split".into(),
                    decided_at: paths::now_iso(),
                    commit_hash: String::new(),
                    note: "已要求拆分".into(),
                },
            )?;
            let files = if proposal.file_list.is_empty() {
                "按功能点拆分为多个单一意图的提交".to_string()
            } else {
                proposal.file_list.join("、")
            };
            Ok(ActionResult {
                ok: true,
                message: format!("已标记为待拆分。建议按文件/功能分组提交：{files}"),
                commit_hash: String::new(),
            })
        }
        _ => Err("未知操作".into()),
    }
}

#[tauri::command]
pub fn send_proposal_to_agent(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    proposal_id: String,
    requirement: Option<String>,
) -> Result<ActionResult, String> {
    require_main_window(&window)?;
    let config = ledger::load_config();
    let projects_list = projects::load_projects();
    let entries = ledger::load_entries();
    let proposals = ledger::build_proposals(&projects_list, &entries, &config);
    let proposal = proposals
        .iter()
        .find(|p| p.id == proposal_id)
        .ok_or("提交建议不存在")?;
    let project = projects_list
        .iter()
        .find(|p| p.path == proposal.project_path)
        .or_else(|| projects_list.iter().find(|p| p.name == proposal.project))
        .ok_or("未找到该建议对应的已登记项目")?
        .clone();
    ensure_project_allowed(&project)?;

    let request = requirement.unwrap_or_default().trim().to_string();
    let requirement_text = if request.is_empty() {
        format!(
            "这次改动 {} 行 / {} 文件，超过拆分阈值（{} 行 / {} 文件）。请按功能或目录拆成多个单一意图的小提交，每次不超过 {} 行、{} 文件；不要 push。",
            proposal.lines,
            proposal.files,
            config.split_above_lines,
            config.split_above_files,
            config.split_above_lines,
            config.split_above_files
        )
    } else {
        format!(
            "{request}\n当前拆分阈值：{} 行 / {} 文件；如超过请先拆分再提交。",
            config.split_above_lines, config.split_above_files
        )
    };
    let content = format!(
        "处理提交建议「{}」：{}。要求：{} 完成后回写 todo done；不要自行 push。",
        proposal.message, proposal.summary, requirement_text
    );
    let todo_entry = ledger::append_quick_note(&project.name, "todo", &content)?;
    ledger::set_proposal_state(
        &proposal.id,
        ProposalState {
            status: "split".into(),
            decided_at: paths::now_iso(),
            commit_hash: String::new(),
            note: format!("已交给项目 Agent 处理：{requirement_text}"),
        },
    )?;

    let todo_id = todo_entry.id.clone();
    let outcome = run_todo_inner(todo_id.clone(), None, Some(requirement_text), false)?;
    watch_project_result(
        app.clone(),
        todo_id.clone(),
        outcome.project_path.clone(),
        outcome.project_name.clone(),
    );
    if let Some(marker) = outcome.exit_marker.clone() {
        watch_manual_todo_exit(
            app,
            todo_id.clone(),
            marker,
            outcome.project_path.clone(),
            outcome.project_name.clone(),
        );
    }
    Ok(ActionResult {
        ok: true,
        message: format!(
            "已创建待办 todo:{todo_id} 并交给「{}」处理。完成后待办会自动结束；新的提交建议会回到审批列表。",
            if outcome.agent.is_empty() {
                "项目 Agent"
            } else {
                &outcome.agent
            }
        ),
        commit_hash: String::new(),
    })
}

#[tauri::command]
pub async fn run_secret_scan(
    window: tauri::WebviewWindow,
    project_id: String,
) -> Result<ScanReport, String> {
    require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let project = projects::get_project(&project_id).ok_or("项目不存在")?;
        ensure_project_allowed(&project)?;
        if !git_guard::is_git(&project.path) {
            return Err("该项目不是 Git 仓库".into());
        }
        Ok(security::scan_pending(&project.path, &project.name))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_guard(
    window: tauri::WebviewWindow,
    project_id: String,
) -> Result<GuardResult, String> {
    require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let project = projects::get_project(&project_id).ok_or("项目不存在")?;
        ensure_project_allowed(&project)?;
        // 用户明确点「安装 / 修复」：本次调用绕过关闭标记，成功后再落盘。
        let mut project = project;
        project.guard_disabled = false;
        let result = security::install_precommit_hook(&project)?;
        projects::set_guard_disabled(&project_id, false)?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn push_project(
    window: tauri::WebviewWindow,
    project_id: String,
) -> Result<ActionResult, String> {
    require_main_window(&window)?;
    crate::permissions::require(crate::permissions::Capability::Git)?;
    tauri::async_runtime::spawn_blocking(move || {
        let project = projects::get_project(&project_id).ok_or("项目不存在")?;
        ensure_project_allowed(&project)?;
        git_guard::push_project(&project)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn widget_screen(win: &tauri::WebviewWindow) -> Option<tauri::Monitor> {
    win.current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
}

/// The desktop component is a top-centre dynamic island: a 320×30 pill that
/// expands downward. It is anchored to the top edge of the current monitor.
fn place_widget(win: &tauri::WebviewWindow, _mini: bool) {
    place_widget_sized(win, ISLAND_WIDTH, ISLAND_COLLAPSED);
}

fn place_widget_sized(win: &tauri::WebviewWindow, width: f64, height: f64) {
    let Some(monitor) = widget_screen(win) else { return };
    let scale = monitor.scale_factor();
    // 贴附屏幕顶部：不再留空隙。
    let gap = 0;
    let width_px = (width * scale).round() as i32;
    let _ = win.set_size(tauri::LogicalSize::new(width, height));
    let pos = monitor.position();
    let size = monitor.size();
    let x = pos.x + (size.width as i32 - width_px) / 2;
    let y = pos.y + gap;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
}

pub const ISLAND_WIDTH: f64 = 200.0;
pub const ISLAND_WIDTH_EXPANDED: f64 = 340.0;
pub const ISLAND_COLLAPSED: f64 = 10.0;
pub const ISLAND_EXPANDED: f64 = 360.0;

/// 展开面板被用户拖动后的高度。只保存在本次进程内，重启回到默认值，
/// 符合「自定义暂时的窗口长度」的预期。
static WIDGET_HEIGHT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[tauri::command]
pub fn set_widget_height(app: tauri::AppHandle, height: f64) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    let height = height.clamp(220.0, 720.0);
    WIDGET_HEIGHT.store(height as u32, std::sync::atomic::Ordering::Relaxed);
    place_widget_sized(&win, ISLAND_WIDTH_EXPANDED, height);
    Ok(())
}

pub fn place_widget_top_right(win: &tauri::WebviewWindow) {
    place_widget(win, ledger::load_config().widget_mini);
}

#[tauri::command]
pub fn set_widget_mini(app: tauri::AppHandle, mini: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    let mut config = ledger::load_config();
    config.widget_mini = mini;
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(paths::config_file(), json).map_err(|e| format!("保存组件状态失败：{e}"))?;
    place_widget(&win, mini);
    let _ = win.emit("widget-mini-changed", mini);
    Ok(())
}

#[tauri::command]
pub fn set_widget_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    if visible {
        let mini = ledger::load_config().widget_mini;
        let _ = win.set_ignore_cursor_events(false);
        place_widget(&win, mini);
        win.show().map_err(|e| e.to_string())?;
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
        let _ = win.emit("widget-shown", ());
    } else {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_widget_pinned(app: tauri::AppHandle, pinned: bool) -> Result<(), String> {
    apply_widget_pin(&app, pinned)
}

#[tauri::command]
pub fn set_widget_click_through(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    win.set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())?;
    WIDGET_PINNED.store(enabled, std::sync::atomic::Ordering::Relaxed);
    let _ = win.emit("widget-pin-changed", enabled);
    Ok(())
}

fn apply_widget_pin(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    // Pinned = always on top + the body becomes click-through so the user can
    // operate apps behind it. The top bar stays interactive: a small monitor
    // re-enables hit testing only while the cursor is over that hot zone.
    let _ = win.set_always_on_top(true);
    WIDGET_PINNED.store(enabled, std::sync::atomic::Ordering::SeqCst);
    if enabled {
        let _ = win.set_ignore_cursor_events(true);
        start_pin_monitor(app.clone());
    } else {
        let _ = win.set_ignore_cursor_events(false);
    }
    let _ = win.emit("widget-pin-changed", enabled);
    Ok(())
}

static WIDGET_PINNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static WIDGET_PIN_MONITOR: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn start_pin_monitor(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if WIDGET_PIN_MONITOR.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        while WIDGET_PINNED.load(Ordering::SeqCst) {
            if let Some(win) = app.get_webview_window("widget") {
                let scale = win.scale_factor().unwrap_or(1.0);
                if let (Ok(cursor), Ok(pos), Ok(size)) = (
                    win.cursor_position(),
                    win.outer_position(),
                    win.outer_size(),
                ) {
                    let in_x = cursor.x >= pos.x as f64
                        && cursor.x <= (pos.x + size.width as i32) as f64;
                    let in_y = cursor.y >= pos.y as f64
                        && cursor.y <= (pos.y + size.height as i32) as f64;
                    // Only the header (56 logical px) stays clickable.
                    let hot =
                        in_x && in_y && cursor.y <= pos.y as f64 + 56.0 * scale;
                    let _ = win.set_ignore_cursor_events(!hot);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(80));
        }
        if let Some(win) = app.get_webview_window("widget") {
            let _ = win.set_ignore_cursor_events(false);
        }
        WIDGET_PIN_MONITOR.store(false, Ordering::SeqCst);
    });
}

/// Global hotkey (Ctrl+Alt+L) is kept as an extra escape hatch.
pub fn toggle_widget_pin(app: &tauri::AppHandle) {
    let next = !WIDGET_PINNED.load(std::sync::atomic::Ordering::Relaxed);
    let _ = apply_widget_pin(app, next);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("widget-pin-changed", next);
    }
}

#[tauri::command]
pub fn set_widget_expanded(app: tauri::AppHandle, expanded: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("widget")
        .ok_or("桌面组件窗口未初始化")?;
    // Keep the pill centred while it grows into the panel.
    place_widget_sized(
        &win,
        if expanded {
            ISLAND_WIDTH_EXPANDED
        } else {
            ISLAND_WIDTH
        },
        if expanded {
            let saved = WIDGET_HEIGHT.load(std::sync::atomic::Ordering::Relaxed);
            if saved > 0 {
                saved as f64
            } else {
                ISLAND_EXPANDED
            }
        } else {
            ISLAND_COLLAPSED
        },
    );
    Ok(())
}

#[tauri::command]
pub fn show_main(app: tauri::AppHandle) -> Result<(), String> {
    crate::show_main_window(&app);
    Ok(())
}

#[tauri::command]
pub fn install_claude_guard() -> Result<HookInstallResult, String> {
    security::install_claude_hooks()
}

#[tauri::command]
pub fn get_commits(project_id: String, limit: usize) -> Result<Vec<GitCommit>, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    if !git_guard::is_git(&project.path) {
        return Ok(Vec::new());
    }
    Ok(git_guard::recent_commits(&project.path, limit.clamp(1, 100)))
}

#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    if path.starts_with("\\\\") || path.starts_with("//") {
        return Err("不支持网络路径".into());
    }
    let p = Path::new(&path);
    if !p.exists() {
        return Err("路径不存在".into());
    }
    let canonical = fs::canonicalize(p).map_err(|_| "路径不存在")?;
    let ledger = fs::canonicalize(paths::ledger_home()).unwrap_or_else(|_| paths::ledger_home());
    // User-initiated folder open is safe for any existing local directory
    // (session cwds often are not registered projects). Files stay restricted
    // to registered projects / the ledger data directory.
    let allowed = canonical.is_dir()
        || canonical.starts_with(&ledger)
        || projects::load_projects().iter().any(|project| {
            fs::canonicalize(&project.path)
                .map(|root| canonical.starts_with(root))
                .unwrap_or(false)
        });
    if !allowed {
        return Err("只能打开本地目录、已登记项目或 Log Trace 数据目录".into());
    }
    crate::platform::open_path(&canonical, !canonical.is_dir())?;
    Ok(())
}

/// 双击文件的效果：直接用系统默认程序打开（目录则打开目录）。
#[tauri::command]
pub fn open_file(path: String) -> Result<(), String> {
    if path.starts_with("\\\\") || path.starts_with("//") {
        return Err("不支持网络路径".into());
    }
    let p = Path::new(&path);
    if !p.exists() {
        return Err("路径不存在".into());
    }
    let canonical = fs::canonicalize(p).map_err(|_| "路径不存在")?;
    if canonical.is_dir() {
        return crate::platform::open_path(&canonical, false);
    }
    crate::platform::open_file(&canonical)
}

/// 当前用户主目录：不指定项目的通用 CLI 对话默认在这里启动，和普通终端一致。
#[tauri::command]
pub fn home_dir() -> String {
    crate::paths::home().to_string_lossy().to_string()
}

#[tauri::command]
pub fn get_config() -> Config {
    ledger::load_config()
}

#[tauri::command]
pub fn get_guard_state(project_id: String) -> Result<GuardResult, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    Ok(security::guard_status(&project))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_averages_completed_todos() {
        let project = Project {
            id: "p1".into(),
            name: "demo".into(),
            path: "C:\\demo".into(),
            ..Default::default()
        };
        let todo = |status: &str, created: &str, updated: &str| crate::models::TodoView {
            id: created.into(),
            project: "demo".into(),
            status: status.into(),
            created_at: created.into(),
            updated_at: updated.into(),
            ..Default::default()
        };
        let todos = vec![
            todo("done", "2026-12-04T10:00:00+08:00", "2026-12-04T10:30:00+08:00"),
            todo("done", "2026-12-04T11:00:00+08:00", "2026-12-04T12:30:00+08:00"),
            todo("doing", "2026-12-04T09:00:00+08:00", "2026-12-04T09:00:00+08:00"),
        ];
        let timing = build_timings(&[project], &todos, &[]);
        assert_eq!(timing.len(), 1);
        assert_eq!(timing[0].avg_minutes, 60);
        assert_eq!(timing[0].last_minutes, 90);
        assert_eq!(timing[0].doing_todos, 1);
        assert_eq!(timing[0].done_todos, 2);
    }

    #[test]
    fn malformed_actions_never_leak_raw_json() {
        let (reply, thinking, actions, malformed) =
            manager_parse(r#"{"thinking":["x"],"actions":[{"args":{"path":"C:\\a"}}]}"#);
        assert!(malformed);
        assert!(actions.is_empty());
        assert_eq!(thinking, vec!["x".to_string()]);
        assert!(!reply.contains("thinking"));
        assert!(!reply.contains("actions"));
        assert!(reply.contains("安全停止"));
    }

    #[test]
    fn plain_text_reply_is_not_malformed() {
        let (reply, thinking, actions, malformed) =
            manager_parse("最近 7 天完成 3 个任务，下一步建议先处理两个失败提交。");
        assert!(!malformed);
        assert!(thinking.is_empty());
        assert!(actions.is_empty());
        assert!(reply.contains("最近 7 天完成 3 个任务"));
    }

    #[test]
    fn empty_reply_json_triggers_retry_flag() {
        let (_, thinking, actions, malformed) =
            manager_parse(r#"{"thinking":["先查账本"],"reply":"","actions":[]}"#);
        assert!(malformed);
        assert!(actions.is_empty());
        assert_eq!(thinking, vec!["先查账本".to_string()]);
    }

    #[test]
    fn valid_manager_json_keeps_reply_and_read_actions() {
        let (reply, thinking, actions, malformed) = manager_parse(
            r#"{"thinking":["查项目"],"reply":"我先看一下项目。","actions":[{"tool":"list_projects","args":{}}]}"#,
        );
        assert!(!malformed);
        assert_eq!(reply, "我先看一下项目。");
        assert_eq!(thinking, vec!["查项目".to_string()]);
        assert_eq!(actions.len(), 1);
    }

    #[test]
    fn plan_only_reply_is_detected() {
        assert!(looks_like_plan_only("我先确认素材目录结构，再生成 PDF 和技能。"));
        assert!(looks_like_plan_only("接下来检查项目里的配置文件"));
        assert!(!looks_like_plan_only("已完成 PDF 与技能创建。"));
        assert!(!looks_like_plan_only(""));
    }

    #[test]
    fn dsml_tool_calls_are_parsed_into_actions() {
        let sample = r#"抱歉，前两次扫盘命令应该是超时了（递归深度太大），我换成轻量方式分步来。先确认 shell 正常：
<｜DSML｜ calls>
<｜DSML｜ invoke name="run_shell">
<｜DSML｜ parameter name="command" string="true">Get-ChildItem 'C:\Users\HP\Desktop' -Directory -Force | Select-Object -ExpandProperty Name</｜DSML｜ parameter>
</｜DSML｜ invoke>
</｜DSML｜ calls>"#;
        let (reply, thinking, actions, malformed) = manager_parse(sample);
        assert!(!malformed);
        assert!(thinking.is_empty());
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0]["tool"], "run_shell");
        assert_eq!(
            actions[0]["args"]["command"],
            r"Get-ChildItem 'C:\Users\HP\Desktop' -Directory -Force | Select-Object -ExpandProperty Name"
        );
        assert!(reply.contains("先确认 shell 正常"));
    }

    #[test]
    fn dsml_numeric_and_boolean_params_keep_json_types() {
        let sample = r#"<｜DSML｜ calls><｜DSML｜ invoke name="list_commits"><｜DSML｜ parameter name="project" string="true">Log Trace</｜DSML｜ parameter><｜DSML｜ parameter name="limit" string="false">5</｜DSML｜ parameter></｜DSML｜ invoke></｜DSML｜ calls>"#;
        let (_, _, actions, malformed) = manager_parse(sample);
        assert!(!malformed);
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0]["args"]["project"], "Log Trace");
        assert_eq!(actions[0]["args"]["limit"], 5);
    }

    #[test]
    fn incomplete_dsml_is_malformed() {
        let sample = r#"<｜DSML｜ calls><｜DSML｜ invoke name="run_shell"><｜DSML｜ parameter name="command" string="true">Get-ChildItem"#;
        let (_, _, actions, malformed) = manager_parse(sample);
        assert!(malformed);
        assert!(actions.is_empty());
    }

    #[test]
    fn cli_agents_get_task_pointer_and_ledger_access() {
        let file = "C:/tmp/task.md";
        for agent in ["claude-code", "codex", "opencode", "copilot-cli"] {
            let args = interactive_invocation(agent, file)
                .unwrap_or_else(|| panic!("{agent} has no invocation"));
            assert!(
                args.iter().any(|arg| arg.contains("读取并执行任务文件")),
                "{agent} does not receive the task pointer"
            );
        }
        for agent in ["claude-code", "codex", "copilot-cli"] {
            let args = interactive_invocation(agent, file).unwrap();
            assert!(
                args.iter()
                    .any(|arg| arg == &paths::ledger_home().to_string_lossy()),
                "{agent} cannot read persona/skill files outside the project"
            );
        }
        assert!(interactive_invocation("unknown-agent", file).is_none());
    }

    #[test]
    fn ledger_time_ignores_imported_git_history() {
        let entry = |kind: &str, timestamp: &str| LedgerEntry {
            kind: kind.into(),
            timestamp: timestamp.into(),
            ..Default::default()
        };
        assert_eq!(ledger_active_minutes(&[]), 0);
        assert_eq!(
            ledger_active_minutes(&[entry("agent_record", "2026-12-06T10:00:00+08:00")]),
            1
        );
        // 10 active minutes between the first two records, plus one minute for
        // the second work cluster.
        assert_eq!(
            ledger_active_minutes(&[
                entry("agent_record", "2026-12-06T10:00:00+08:00"),
                entry("agent_record", "2026-12-06T10:10:00+08:00"),
                entry("agent_record", "2026-12-06T11:00:00+08:00"),
            ]),
            12
        );
        // 导入的 Git 历史与契约注入是回填，不算活跃时间。
        assert_eq!(
            ledger_active_minutes(&[
                entry("git_commit", "2026-12-01T10:00:00+08:00"),
                entry("git_commit", "2026-12-02T10:00:00+08:00"),
                entry("injection", "2026-12-03T11:00:00+08:00"),
            ]),
            0
        );
        // workspace_change 是 App 实时写入的工作痕迹（如 Trae CN），计入活跃时间。
        assert_eq!(
            ledger_active_minutes(&[entry(
                "workspace_change",
                "2026-12-03T10:00:00+08:00"
            )]),
            1
        );
    }

    #[test]
    #[ignore]
    fn stop_kills_recorded_process_tree() {
        #[cfg(windows)]
        {
            use std::process::{Command, Stdio};
            let mut child = Command::new("cmd")
                .args(["/C", "ping", "-n", "120", "127.0.0.1"])
                .stdout(Stdio::null())
                .spawn()
                .unwrap();
            let pid = child.id();
            let scripts = paths::ledger_home().join("scripts");
            std::fs::create_dir_all(&scripts).unwrap();
            let pid_file = scripts.join("todo-e2e.pid");
            std::fs::write(&pid_file, pid.to_string()).unwrap();
            let message = stop_todo_process("e2e").unwrap();
            println!("{message}");
            std::thread::sleep(std::time::Duration::from_millis(600));
            let out = Command::new("tasklist")
                .args(["/FI", &format!("PID eq {pid}")])
                .output()
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout);
            assert!(!text.contains(&pid.to_string()), "process still alive");
            let _ = child.kill();
            let _ = std::fs::remove_file(pid_file);
        }
    }
}
