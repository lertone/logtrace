use super::*;

/// One local session's wall-clock duration, used for project work-time totals.
#[derive(Clone)]
pub struct SessionWork {
    pub project: String,
    pub cwd: String,
    /// 会话来源文件，用量页据此把活跃时长对齐到具体会话。
    pub source: String,
    pub minutes: i64,
    pub updated_at: String,
    /// Wall-clock window of the session file, used to avoid counting parallel
    /// sessions twice in project work-time totals.
    pub start_at: i64,
    pub end_at: i64,
}

/// Project processing time is the sum of local Agent session durations, not
/// the todo lifecycle. File creation time marks the session start; modification
/// time marks the last write. Database-backed sessions are skipped because the
/// DB file is shared by many sessions and would overstate the span.
pub fn work_spans_fast() -> Vec<SessionWork> {
    work_spans_from(scan_fast())
}

/// 带 Agent 与会话起止时间的活跃时段，供「今天」的 Agent 时间线和用量页的
/// 每日时长分布使用（与项目时长共用同一套活跃分钟算法与缓存）。
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSpan {
    pub agent_id: String,
    pub agent_name: String,
    pub project: String,
    pub cwd: String,
    #[serde(default)]
    pub source: String,
    pub start_at: i64,
    pub end_at: i64,
    pub minutes: i64,
}

pub fn agent_spans() -> Vec<AgentSpan> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for session in scan_fast() {
        let path = Path::new(&session.source);
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "db" | "sqlite" | "sqlite3" | "vscdb") {
            continue;
        }
        let key = path.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        let (Ok(created), Ok(modified)) = (meta.created(), meta.modified()) else {
            continue;
        };
        let Ok(span) = modified.duration_since(created) else {
            continue;
        };
        let minutes = (span.as_secs() / 60) as i64;
        if !(1..=720).contains(&minutes) {
            continue;
        }
        let minutes = active_minutes(path, minutes);
        let start_at = created
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let end_at = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        out.push(AgentSpan {
            agent_id: session.agent_id,
            agent_name: session.agent,
            project: session.project,
            cwd: session.cwd,
            source: session.source,
            start_at,
            end_at,
            minutes,
        });
    }
    out
}

/// 账本事件会频繁触发快照；工作时长 20 秒内复用，避免反复解析大会话文件。
pub fn work_spans_cached() -> Vec<SessionWork> {
    fn cache() -> &'static Mutex<Option<(Instant, Vec<SessionWork>)>> {
        static CACHE: OnceLock<Mutex<Option<(Instant, Vec<SessionWork>)>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(None))
    }
    if let Ok(guard) = cache().lock() {
        if let Some((at, spans)) = guard.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(20) {
                return spans.clone();
            }
        }
    }
    let spans = work_spans_fast();
    if let Ok(mut guard) = cache().lock() {
        *guard = Some((Instant::now(), spans.clone()));
    }
    spans
}

/// A gap longer than this is treated as away-from-keyboard and not counted.
const IDLE_GAP_SECONDS: i64 = 600;
/// Parsed session files are cached by (mtime, size) because snapshot builds
/// happen often and transcripts can be large.
fn work_cache() -> &'static Mutex<HashMap<String, (u64, u64, i64)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (u64, u64, i64)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn timestamp_of(line: &str) -> Option<i64> {
    for key in ["timestamp", "created_at", "createdAt", "time", "updated_at"] {
        let pattern = format!("\"{key}\"");
        let Some(pos) = line.find(&pattern) else {
            continue;
        };
        let rest = &line[pos + pattern.len()..];
        let Some(rest) = rest.trim_start().strip_prefix(':') else {
            continue;
        };
        let Some(rest) = rest.trim_start().strip_prefix('"') else {
            continue;
        };
        let Some(end) = rest.find('"') else {
            continue;
        };
        let raw = &rest[..end];
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
            return Some(dt.timestamp());
        }
        for shape in [
            "%Y-%m-%dT%H:%M:%S%.f",
            "%Y-%m-%d %H:%M:%S%.f",
            "%Y-%m-%dT%H:%M:%S",
            "%Y-%m-%d %H:%M:%S",
        ] {
            if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(raw, shape) {
                return Some(dt.and_utc().timestamp());
            }
        }
    }
    None
}

/// Count only active minutes: merge messages that are at most 10 minutes apart
/// and drop the gaps in between. A file without readable timestamps keeps its
/// wall-clock span so unknown formats still produce a number.
pub(super) fn active_minutes(path: &Path, span_minutes: i64) -> i64 {
    if span_minutes <= 0 {
        return 0;
    }
    let Ok(meta) = fs::metadata(path) else {
        return span_minutes;
    };
    let size = meta.len();
    let stamp = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let key = path.to_string_lossy().to_string();
    if let Ok(cache) = work_cache().lock() {
        if let Some((cached_stamp, cached_size, minutes)) = cache.get(&key) {
            if *cached_stamp == stamp && *cached_size == size {
                return *minutes;
            }
        }
    }
    let minutes = if size == 0 || size > 64 * 1024 * 1024 {
        span_minutes
    } else {
        let mut stamps: Vec<i64> = Vec::new();
        if let Ok(file) = File::open(path) {
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                if let Some(value) = timestamp_of(&line) {
                    stamps.push(value);
                    if stamps.len() > 200_000 {
                        break;
                    }
                }
            }
        }
        if stamps.len() < 2 {
            span_minutes
        } else {
            stamps.sort_unstable();
            let mut active = 0i64;
            let mut clusters = 1i64;
            let mut cluster_start = stamps[0];
            let mut previous = stamps[0];
            for current in stamps.iter().skip(1).copied() {
                if current - previous > IDLE_GAP_SECONDS {
                    active += (previous - cluster_start).max(0);
                    clusters += 1;
                    cluster_start = current;
                }
                previous = current;
            }
            active += (previous - cluster_start).max(0);
            // One minute of credit per active cluster keeps short prompts from
            // collapsing to zero without inflating long conversations.
            let total = active / 60 + clusters;
            total.clamp(1, span_minutes.min(720))
        }
    };
    if let Ok(mut cache) = work_cache().lock() {
        cache.insert(key, (stamp, size, minutes));
        if cache.len() > 2000 {
            cache.clear();
        }
    }
    minutes
}

fn work_spans_from(sessions: Vec<AgentSession>) -> Vec<SessionWork> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for session in sessions {
        let path = Path::new(&session.source);
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if matches!(ext.as_str(), "db" | "sqlite" | "sqlite3" | "vscdb") {
            continue;
        }
        let key = path.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        let (Ok(created), Ok(modified)) = (meta.created(), meta.modified()) else {
            continue;
        };
        let Ok(span) = modified.duration_since(created) else {
            continue;
        };
        let minutes = (span.as_secs() / 60) as i64;
        // A session file copied from elsewhere can report days; ignore those
        // outliers instead of inflating the project total.
        if !(1..=720).contains(&minutes) {
            continue;
        }
        let minutes = active_minutes(path, minutes);
        let start_at = created
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let end_at = modified
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        out.push(SessionWork {
            project: session.project,
            cwd: session.cwd,
            source: session.source,
            minutes,
            updated_at: session.updated_at,
            start_at,
            end_at,
        });
    }
    out
}
