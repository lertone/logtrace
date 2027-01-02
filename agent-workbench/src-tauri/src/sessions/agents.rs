use super::*;

fn claude_total_tokens(path: &Path) -> i64 {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, u64, i64)>>> = OnceLock::new();
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    let Ok(modified) = meta.modified() else {
        return 0;
    };
    let stamp = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let len = meta.len();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, total)) = map.get(path) {
            if *m == stamp && *l == len {
                return *total;
            }
        }
    }
    let Ok(file) = File::open(path) else {
        return 0;
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    // 同一条 assistant 消息在流式日志里会写成多行，而且每行都带整段 usage；
    // 按 message.id 只保留一条，否则 token 会被重复累加成几倍。
    let mut usage_by_message: HashMap<String, i64> = HashMap::new();
    let mut anonymous = 0i64;
    while reader.read_line(&mut line).ok().unwrap_or(0) > 0 {
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let tokens = usage_tokens(&v);
            match v.pointer("/message/id").and_then(|x| x.as_str()) {
                Some(id) if tokens > 0 => {
                    usage_by_message.insert(id.to_string(), tokens);
                }
                Some(_) => {}
                None => anonymous += tokens,
            }
        }
        line.clear();
    }
    let total = anonymous + usage_by_message.values().sum::<i64>();
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, total));
    }
    total
}

/// 许多 AI 工具（Cindy、豆包、OpenMotion 等）底层走 Claude Agent SDK，
/// 日志也写进 `~/.claude/projects`。按 cwd 识别真实来源，避免全算到 Claude Code 头上。
fn claude_agent_for(cwd: &str) -> (&'static str, &'static str) {
    let lower = cwd.replace('/', "\\").to_lowercase();
    if lower.contains("\\appdata\\roaming\\cindy")
        || lower.contains("\\appdata\\local\\programs\\cindy")
    {
        ("cindy", "Cindy")
    } else if lower.contains("\\doubao\\") {
        ("doubao", "豆包")
    } else if lower.contains("openmotion") {
        ("openmotion", "OpenMotion")
    } else if lower.contains("\\tencent\\marvis") {
        ("marvis", "Marvis")
    } else if lower.contains("deepseekharness") {
        ("deepseek-harness", "DeepSeek Harness")
    } else {
        ("claude-code", "Claude Code")
    }
}

pub(super) fn parse_claude_file(path: &Path) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut seen_messages: HashSet<String> = HashSet::new();
    let mut line = String::new();
    let mut lines = 0;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 400 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                if cwd.is_empty() {
                    cwd = c.to_string();
                }
            }
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if typ == "user" || typ == "assistant" {
                // 流式日志里同一条消息会出现多行，消息数也要按 id 去重。
                if let Some(mid) = v.pointer("/message/id").and_then(|x| x.as_str()) {
                    if !seen_messages.insert(mid.to_string()) {
                        line.clear();
                        continue;
                    }
                }
                count += 1;
                if typ == "user" && title.is_empty() {
                    if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
                        if let Some(text) = text_of(content) {
                            let t = clean_title(&text);
                            if !t.is_empty()
                                && !t.contains("system-reminder")
                                && !t.contains("local-command")
                            {
                                title = t;
                            }
                        }
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            path.parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
    let (agent_id, agent_name) = claude_agent_for(&cwd);
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() { "（无标题会话）".into() } else { title },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens: claude_total_tokens(path),
    })
}

fn parse_qoder_file(path: &Path, agent_id: &str, agent_name: &str) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut tokens = 0i64;
    let mut lines = 0usize;
    let mut line = String::new();
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 200 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            tokens += usage_tokens(&v);
            if typ == "workspace-directories" && cwd.is_empty() {
                if let Some(dir) = v
                    .get("directories")
                    .and_then(|d| d.as_array())
                    .and_then(|a| a.first())
                    .and_then(|x| x.as_str())
                {
                    cwd = dir.to_string();
                }
            }
            if cwd.is_empty() {
                if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                    cwd = c.to_string();
                }
            }
            if typ == "user" || typ == "assistant" {
                count += 1;
            }
            if typ == "user" && title.is_empty() {
                if let Some(text) = v
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(text_of)
                {
                    let t = clean_title(&text);
                    if !t.is_empty() && !t.contains("system-reminder") {
                        title = t;
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() {
            "（无标题会话）".into()
        } else {
            title
        },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens,
    })
}

/// 递归收集 `dir` 下最新的 `ext` 文件（按 mtime 倒序，最多 `limit` 个）。
///
/// 以前的实现里内置了 `files.len() > 600` 的硬上限：目录里会话文件超过 600
/// 个时，遍历会提前停止，后面的旧文件（以及最近 600 个之外的所有会话）永远
/// 不会被读到，表现为「154 个会话只统计到 101 个」。现在上限只由调用方的
/// `limit` 控制，目录遍历本身不再截断；`MAX_SCAN_FILES` 只是一个防失控的
/// 保险丝（正常机器远达不到）。
pub(super) fn newest_files(dir: &Path, ext: &str, limit: usize) -> Vec<PathBuf> {
    const MAX_SCAN_FILES: usize = 20_000;
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = stack.pop() {
        if depth > 4 || files.len() > MAX_SCAN_FILES {
            continue;
        }
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push((p, depth + 1));
            } else if p.extension().map(|x| x == ext).unwrap_or(false) {
                if let Ok(meta) = e.metadata() {
                    if let Ok(t) = meta.modified() {
                        files.push((t, p));
                    }
                }
            }
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.into_iter().take(limit).map(|(_, p)| p).collect()
}

/// Cache a full-file token sum by mtime+size. WorkBuddy and Cindy record usage
/// on every step, so the head-only metadata scan cannot produce a total.
fn cached_file_total(path: &Path, compute: fn(&Path) -> i64) -> i64 {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, u64, i64)>>> = OnceLock::new();
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    let Ok(modified) = meta.modified() else {
        return 0;
    };
    let stamp = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let len = meta.len();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, total)) = map.get(path) {
            if *m == stamp && *l == len {
                return *total;
            }
        }
    }
    let total = compute(path);
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, total));
    }
    total
}

fn each_jsonl(path: &Path, mut visit: impl FnMut(&Value)) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let reader = BufReader::new(file);
    for line in reader.lines().flatten() {
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            visit(&value);
        }
    }
}

pub(super) fn sum_workbuddy_tokens(path: &Path) -> i64 {
    let mut total = 0i64;
    each_jsonl(path, |value| {
        let Some(provider) = value.get("providerData") else {
            return;
        };
        let usage_total = provider
            .get("usage")
            .and_then(|usage| usage.get("totalTokens"))
            .and_then(|x| x.as_i64());
        let raw_total = provider
            .get("rawUsage")
            .and_then(|usage| usage.get("total_tokens"))
            .and_then(|x| x.as_i64());
        // WorkBuddy writes the session's cumulative counter on every step, so
        // the last value is the session total. Summing lines multiplied one
        // 200k-token session into billions of fake tokens.
        total = total.max(usage_total.or(raw_total).unwrap_or(0));
    });
    total
}

pub(super) fn sum_cindy_tokens(path: &Path) -> i64 {
    let mut total = 0i64;
    each_jsonl(path, |value| {
        let usage = value
            .get("message")
            .and_then(|message| message.get("usage"))
            .or_else(|| value.get("usage"));
        let Some(usage) = usage else { return };
        let total_tokens = usage.get("totalTokens").and_then(|x| x.as_i64());
        total += total_tokens.unwrap_or_else(|| {
            usage.get("input").and_then(|x| x.as_i64()).unwrap_or(0)
                + usage.get("output").and_then(|x| x.as_i64()).unwrap_or(0)
        });
    });
    total
}

fn parse_workbuddy_file(path: &Path, agent_id: &str, agent_name: &str) -> Option<AgentSession> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file.take(256 * 1024));
    let mut title = String::new();
    let mut cwd = String::new();
    let mut count = 0usize;
    let mut line = String::new();
    let mut lines = 0;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 400 {
            break;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("");
            // CodeBuddy Code 把 cwd 写在每条记录顶层；即使第一条是注入记录也要取到。
            if cwd.is_empty() {
                if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                    cwd = c.to_string();
                }
            }
            if typ == "message" {
                // CodeBuddy Code 的注入/压缩记录不算真实对话。
                let skip = v
                    .get("providerData")
                    .and_then(|p| p.get("skipRun"))
                    .and_then(|x| x.as_bool())
                    == Some(true)
                    || v.get("isMeta").and_then(|x| x.as_bool()) == Some(true)
                    || v.get("isCompacted").and_then(|x| x.as_bool()) == Some(true)
                    || v.get("isSummary").and_then(|x| x.as_bool()) == Some(true);
                if skip {
                    line.clear();
                    continue;
                }
                if role == "user" || role == "assistant" {
                    count += 1;
                }
                if role == "user" && title.is_empty() {
                    if let Some(content) = v.get("content") {
                        if let Some(text) = text_of(content) {
                            if let Some(idx) = text.find("Workspace Folder:") {
                                let rest = &text[idx + "Workspace Folder:".len()..];
                                cwd = rest.lines().next().unwrap_or("").trim().to_string();
                            }
                            // WorkBuddy 把身份/环境塞在 <system-reminder> 里，真实用户输入
                            // 位于 <user_query> 标签内；CodeBuddy Code 则可能有命令/通知标签。
                            let cleaned = super::messages::clean_chat_text(&text, "user");
                            let body = if cleaned.trim().is_empty() {
                                let body = if let Some(start) = text.find("<user_query>") {
                                    let rest = &text[start + "<user_query>".len()..];
                                    match rest.find("</user_query>") {
                                        Some(end) => &rest[..end],
                                        None => rest,
                                    }
                                } else {
                                    match text.rfind("</system-reminder>") {
                                        Some(pos) => &text[pos + "</system-reminder>".len()..],
                                        None => text.as_str(),
                                    }
                                };
                                body.to_string()
                            } else {
                                cleaned
                            };
                            let t = clean_title(&body);
                            if !t.is_empty() {
                                title = t;
                            }
                        }
                    }
                }
            }
        }
        line.clear();
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let id = path.file_stem()?.to_string_lossy().into_owned();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            path.parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() { "（无标题会话）".into() } else { title },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens: 0,
    })
}

pub(super) fn scan_workbuddy(out: &mut Vec<AgentSession>, dir: PathBuf, agent_id: &str, agent_name: &str) {
    if !dir.is_dir() {
        return;
    }
    // Token totals require a full-file scan, so only the newest sessions pay
    // that cost; older entries keep metadata but report 0.
    for (index, file) in newest_files(&dir, "jsonl", 80).into_iter().enumerate() {
        if let Some(mut session) = parse_workbuddy_file(&file, agent_id, agent_name) {
            if index < 24 {
                session.tokens = cached_file_total(&file, sum_workbuddy_tokens);
            }
            out.push(session);
        }
    }
}

fn read_head(path: &Path, bytes: u64) -> String {
    let Ok(file) = File::open(path) else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = file.take(bytes).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn read_tail(path: &Path, bytes: u64) -> String {
    let Ok(mut file) = File::open(path) else {
        return String::new();
    };
    let Ok(meta) = file.metadata() else {
        return String::new();
    };
    let start = meta.len().saturating_sub(bytes);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = file.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    if start == 0 {
        return text;
    }
    // Drop the first line: the byte offset may land in the middle of a UTF-8
    // character or a JSON line.
    text.split_once('\n')
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_default()
}

/// Codex records cumulative thread usage in `token_usage_record` lines. We
/// only read the file head (for cwd) and tail (for the last cumulative total),
/// so a 50 MB rollout does not get parsed line by line.
fn codex_usage_map() -> HashMap<String, (String, i64)> {
    let mut map: HashMap<String, (String, i64)> = HashMap::new();
    let dir = paths::home().join(".codex").join("sessions");
    // 48 个上限同样会漏掉较老的会话；Codex 会话通常一人几百个以内。
    for file in newest_files(&dir, "jsonl", 600) {
        // session_meta includes the full base instructions and routinely
        // exceeds 12 KB; read enough to keep that first JSON line complete.
        let head = read_head(&file, 128 * 1024);
        let mut cwd = String::new();
        let mut ids: Vec<String> = Vec::new();
        for line in head.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if v.get("type").and_then(|x| x.as_str()) != Some("session_meta") {
                continue;
            }
            let payload = v.get("payload").cloned().unwrap_or_default();
            if let Some(c) = payload.get("cwd").and_then(|x| x.as_str()) {
                cwd = c.to_string();
            }
            for key in ["session_id", "id"] {
                if let Some(id) = payload.get(key).and_then(|x| x.as_str()) {
                    if !id.is_empty() && !ids.iter().any(|x| x == id) {
                        ids.push(id.to_string());
                    }
                }
            }
            break;
        }
        if ids.is_empty() {
            continue;
        }
        let tail = read_tail(&file, 512 * 1024);
        let mut total = 0i64;
        let mut usage_ids: Vec<String> = Vec::new();
        for line in tail.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if v.get("type").and_then(|x| x.as_str()) != Some("token_usage_record") {
                continue;
            }
            let Some(payload) = v.get("payload") else { continue };
            let usage = payload
                .get("thread_token_usage")
                .or_else(|| payload.get("turn_token_usage"))
                .or_else(|| payload.get("usage"));
            if let Some(usage) = usage {
                total = usage
                    .get("total_tokens")
                    .and_then(|x| x.as_i64())
                    .unwrap_or_else(|| {
                        usage.get("input_tokens").and_then(|x| x.as_i64()).unwrap_or(0)
                            + usage.get("output_tokens").and_then(|x| x.as_i64()).unwrap_or(0)
                    });
            }
            for key in ["thread_id", "session_id"] {
                if let Some(id) = payload.get(key).and_then(|x| x.as_str()) {
                    if !id.is_empty() && !usage_ids.iter().any(|x| x == id) {
                        usage_ids.push(id.to_string());
                    }
                }
            }
        }
        for id in ids.iter().chain(usage_ids.iter()) {
            map.entry(id.clone())
                .and_modify(|(known_cwd, known_total)| {
                    if total > *known_total {
                        *known_total = total;
                    }
                    if known_cwd.is_empty() {
                        *known_cwd = cwd.clone();
                    }
                })
                .or_insert_with(|| (cwd.clone(), total));
        }
    }
    map
}

pub(super) fn scan_codex(out: &mut Vec<AgentSession>) {
    let path = paths::home().join(".codex").join("session_index.jsonl");
    let usage = codex_usage_map();
    let mut known: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Ok(file) = File::open(&path) {
        let reader = BufReader::new(file.take(2 * 1024 * 1024));
        for line in reader.lines().flatten().take(400) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
            let title = v
                .get("thread_name")
                .and_then(|x| x.as_str())
                .unwrap_or("（无标题会话）");
            let updated = v
                .get("updated_at")
                .and_then(|x| x.as_str())
                .unwrap_or("");
            if id.is_empty() {
                continue;
            }
            let (cwd, tokens) = usage.get(id).cloned().unwrap_or_default();
            let project = Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            known.insert(id.to_string());
            out.push(AgentSession {
                id: id.to_string(),
                agent_id: "codex".into(),
                agent: "Codex".into(),
                title: title.to_string(),
                project,
                cwd,
                updated_at: updated.to_string(),
                message_count: 0,
                source: path.to_string_lossy().into_owned(),
                tokens,
            });
        }
    }
    // 兜底：`codex exec` / 部分非交互运行不会写 session_index.jsonl，只把会话
    // rollout 写到 ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl。这里扫描这些
    // rollout 文件补回漏记的会话；已出现在索引里的 id 跳过。
    let dir = paths::home().join(".codex").join("sessions");
    for file in newest_files(&dir, "jsonl", 600) {
        let Some((id, cwd, updated)) = codex_rollout_meta(&file) else {
            continue;
        };
        if known.contains(&id) {
            continue;
        }
        known.insert(id.clone());
        let tokens = usage.get(&id).map(|(_, total)| *total).unwrap_or(0);
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "codex".into(),
            agent: "Codex".into(),
            title: "（无标题会话）".into(),
            project,
            cwd,
            updated_at: updated,
            message_count: 0,
            source: file.to_string_lossy().into_owned(),
            tokens,
        });
    }
}

/// 读取一个 Codex rollout 文件的 session_meta：返回 (会话 id, cwd, 更新时间)。
/// 只读文件头 128KB，避免把几十 MB 的 rollout 整文件解析。
fn codex_rollout_meta(file: &Path) -> Option<(String, String, String)> {
    let head = read_head(file, 128 * 1024);
    for line in head.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("type").and_then(|x| x.as_str()) != Some("session_meta") {
            continue;
        }
        let payload = v.get("payload").cloned().unwrap_or_default();
        let id = payload
            .get("id")
            .or_else(|| payload.get("session_id"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if id.is_empty() {
            continue;
        }
        let cwd = payload
            .get("cwd")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let updated = v
            .get("timestamp")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string())
            .unwrap_or_else(|| {
                let meta = std::fs::metadata(file).ok();
                meta.and_then(|m| m.modified().ok())
                    .map(|t| {
                        let secs = t
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0);
                        chrono::DateTime::from_timestamp(secs, 0)
                            .map(|d| d.to_rfc3339())
                            .unwrap_or_default()
                    })
                    .unwrap_or_default()
            });
        return Some((id, cwd, updated));
    }
    None
}

fn ms_to_iso(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

/// OpenCode and ZCode share the same session schema (ZCode is a fork).
pub(super) fn scan_opencode_db(
    out: &mut Vec<AgentSession>,
    db_path: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let mut counts: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT session_id, COUNT(*) FROM message GROUP BY session_id") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                counts.insert(row.0, row.1);
            }
        }
    }
    // OpenCode/ZCode keep per-session token counters. Missing columns in older
    // schemas simply fall back to 0. `tokens_cache_read` repeats the same cached
    // context on every turn, so it is excluded from the session's consumption;
    // otherwise a long conversation reads as millions of tokens.
    let mut tokens_map: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, COALESCE(tokens_input,0)+COALESCE(tokens_output,0)+COALESCE(tokens_reasoning,0)+COALESCE(tokens_cache_write,0) FROM session",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                tokens_map.insert(row.0, row.1);
            }
        }
    }
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, COALESCE(parent_id, ''), directory, title, time_created, time_updated \
         FROM session ORDER BY time_updated DESC LIMIT 200",
    ) else {
        return;
    };
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, i64>(5)?,
        ))
    });
    let Ok(rows) = rows else { return };
    for row in rows.flatten() {
        let (id, _parent, directory, title, created, updated) = row;
        let project = Path::new(&directory)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id: id.clone(),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title: if title.trim().is_empty() {
                format!("{agent_name} 会话")
            } else {
                title
            },
            project,
            cwd: directory,
            updated_at: ms_to_iso(updated.max(created)),
            message_count: counts.get(&id).copied().unwrap_or(0) as usize,
            source: db_path.to_string_lossy().into_owned(),
            tokens: tokens_map.get(&id).copied().unwrap_or(0),
        });
    }
}

/// 去掉 Windows 扩展路径前缀（`\\?\C:\...`）并统一分隔符。
fn clean_windows_path(raw: &str) -> String {
    let mut value = raw.trim().trim_matches('"').trim_matches('\'');
    if let Some(rest) = value.strip_prefix(r"\\?\") {
        value = rest;
    } else if let Some(rest) = value.strip_prefix("//?/") {
        value = rest;
    }
    value.replace('/', "\\")
}

fn yaml_value(lines: &[String], key: &str) -> String {
    let prefix = format!("{key}:");
    for line in lines {
        if let Some(rest) = line.strip_prefix(&prefix) {
            return rest.trim().trim_matches('"').trim_matches('\'').to_string();
        }
    }
    String::new()
}

#[derive(Clone, Default)]
pub(crate) struct CopilotStateSummary {
    pub(crate) cwd: String,
    pub(crate) user_count: usize,
    pub(crate) tokens: i64,
    pub(crate) first_user: String,
    pub(crate) last_at: String,
}

/// 新版 GitHub Copilot CLI 把每个会话写在 `~/.copilot/session-state/<id>/events.jsonl`，
/// 同目录 workspace.yaml 记录 cwd/标题/更新时间。旧版 session-store.db 里的 turns 早已
/// 不更新，所以这里按 mtime+size 缓存解析结果，供扫描与用量统计共用。
pub(crate) fn copilot_state_summary(path: &Path) -> CopilotStateSummary {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, u64, CopilotStateSummary)>>> =
        OnceLock::new();
    let Ok(meta) = fs::metadata(path) else {
        return CopilotStateSummary::default();
    };
    let stamp = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let len = meta.len();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(map) = cache.lock() {
        if let Some((m, l, summary)) = map.get(path) {
            if *m == stamp && *l == len {
                return summary.clone();
            }
        }
    }
    let mut summary = CopilotStateSummary::default();
    let Ok(file) = File::open(path) else {
        return summary;
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        let interesting = line.contains("\"user.message\"")
            || line.contains("\"session.usage_record\"")
            || line.contains("\"session.start\"")
            || line.contains("\"session.resume\"");
        if interesting {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                let at = v
                    .get("timestamp")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                if !at.is_empty() {
                    summary.last_at = at;
                }
                match kind {
                    "session.start" | "session.resume" => {
                        if summary.cwd.is_empty() {
                            if let Some(cwd) = v
                                .pointer("/data/context/cwd")
                                .and_then(|x| x.as_str())
                            {
                                summary.cwd = clean_windows_path(cwd);
                            }
                        }
                    }
                    "user.message" => {
                        summary.user_count += 1;
                        if summary.first_user.is_empty() {
                            if let Some(text) =
                                v.pointer("/data/content").and_then(|x| x.as_str())
                            {
                                let title = clean_title(text);
                                if !title.is_empty() {
                                    summary.first_user = title;
                                }
                            }
                        }
                    }
                    "session.usage_record" => {
                        if let Some(usage) = v.pointer("/data/usage") {
                            let pick = |key: &str| {
                                usage.get(key).and_then(|x| x.as_i64()).unwrap_or(0)
                            };
                            // Copilot 的 inputTokens 已包含缓存命中/写入部分，
                            // 不能再把 cache* 加一遍，否则会翻倍。
                            summary.tokens += pick("inputTokens") + pick("outputTokens");
                        }
                    }
                    _ => {}
                }
            }
        }
        line.clear();
    }
    if let Ok(mut map) = cache.lock() {
        map.insert(path.to_path_buf(), (stamp, len, summary.clone()));
    }
    summary
}

/// 扫描新版 Copilot session-state 目录；旧 session-store.db 作为历史兜底。
pub(super) fn scan_copilot_state(out: &mut Vec<AgentSession>) {
    let root = paths::home().join(".copilot").join("session-state");
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let events = dir.join("events.jsonl");
        let Ok(meta) = fs::metadata(&events) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 {
            continue;
        }
        let summary = copilot_state_summary(&events);
        if summary.user_count == 0 && summary.tokens == 0 {
            continue;
        }
        let yaml_text = fs::read_to_string(dir.join("workspace.yaml")).unwrap_or_default();
        let yaml_lines: Vec<String> = yaml_text.lines().map(|l| l.to_string()).collect();
        let id = {
            let value = yaml_value(&yaml_lines, "id");
            if value.is_empty() {
                name.clone()
            } else {
                value
            }
        };
        let mut cwd = clean_windows_path(&yaml_value(&yaml_lines, "cwd"));
        if cwd.is_empty() {
            cwd = summary.cwd.clone();
        }
        let mut title = yaml_value(&yaml_lines, "name");
        if title.is_empty() || title.eq_ignore_ascii_case("new session") {
            title = if summary.first_user.is_empty() {
                "Copilot 会话".to_string()
            } else {
                summary.first_user.clone()
            };
        }
        let updated_at = {
            let value = yaml_value(&yaml_lines, "updated_at");
            if !value.is_empty() {
                value
            } else if !summary.last_at.is_empty() {
                summary.last_at.clone()
            } else {
                iso_mtime(&events)
            }
        };
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "copilot-cli".into(),
            agent: "GitHub Copilot".into(),
            title,
            project,
            cwd,
            updated_at,
            message_count: summary.user_count,
            source: events.to_string_lossy().into_owned(),
            tokens: summary.tokens,
        });
    }
}

#[cfg(test)]
mod copilot_state_tests {
    use super::*;

    #[test]
    fn copilot_state_summary_reads_usage_and_title() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-copilot-state-{}.jsonl",
            std::process::id()
        ));
        let body = concat!(
            "{\"type\":\"session.start\",\"data\":{\"context\":{\"cwd\":\"\\\\\\\\?\\\\C:\\\\Users\\\\HP\\\\Desktop\\\\Log Trace\"}},\"timestamp\":\"2027-01-01T01:00:00Z\"}\n",
            "{\"type\":\"user.message\",\"data\":{\"content\":\"修复登录页\"},\"timestamp\":\"2027-01-01T01:00:01Z\"}\n",
            "{\"type\":\"session.usage_record\",\"data\":{\"usage\":{\"inputTokens\":100,\"outputTokens\":20,\"cacheReadTokens\":80,\"cacheWriteTokens\":10}},\"timestamp\":\"2027-01-01T01:00:02Z\"}\n",
            "{\"type\":\"session.usage_record\",\"data\":{\"usage\":{\"inputTokens\":50,\"outputTokens\":5}},\"timestamp\":\"2027-01-01T01:00:03Z\"}\n"
        );
        fs::write(&path, body).unwrap();
        let summary = copilot_state_summary(&path);
        let _ = fs::remove_file(&path);
        assert_eq!(summary.user_count, 1);
        // input 已含缓存读写，不能再叠加 cacheRead/cacheWrite。
        assert_eq!(summary.tokens, 175);
        assert_eq!(summary.first_user, "修复登录页");
        assert_eq!(summary.cwd, r"C:\Users\HP\Desktop\Log Trace");
        assert_eq!(summary.last_at, "2027-01-01T01:00:03Z");
    }
}

/// CodeBuddy CN stores conversation metadata (not message bodies) in a small
/// SQLite ItemTable. WorkBuddy uses a different store (~/.workbuddy), so this
/// keeps the two products from being merged into one list.
/// GitHub Copilot CLI/Desktop stores sessions, turns and usage in one SQLite
/// file. This is where the local conversation history and token totals live.
pub(super) fn scan_copilot(out: &mut Vec<AgentSession>) {
    use rusqlite::OpenFlags;
    let db_path = paths::home().join(".copilot").join("session-store.db");
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(500));
    let mut counts: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT session_id, COUNT(*) FROM turns GROUP BY session_id") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                counts.insert(row.0, row.1);
            }
        }
    }
    let mut tokens_map: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT session_id, COALESCE(SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)+COALESCE(cache_read_tokens,0)+COALESCE(cache_write_tokens,0)+COALESCE(reasoning_tokens,0)),0) FROM assistant_usage_events GROUP BY session_id",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for row in rows.flatten() {
                tokens_map.insert(row.0, row.1);
            }
        }
    }
    let Ok(mut stmt) =
        conn.prepare("SELECT id, cwd, COALESCE(summary,''), updated_at FROM sessions ORDER BY updated_at DESC LIMIT 120")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    }) else {
        return;
    };
    for row in rows.flatten() {
        let (id, cwd, summary, updated_at) = row;
        if id.is_empty() || cwd.is_empty() {
            continue;
        }
        let cwd = clean_windows_path(&cwd);
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let message_count = counts.get(&id).copied().unwrap_or(0) as usize;
        let tokens = tokens_map.get(&id).copied().unwrap_or(0);
        out.push(AgentSession {
            id,
            agent_id: "copilot-cli".into(),
            agent: "GitHub Copilot".into(),
            title: if summary.trim().is_empty() {
                "Copilot 会话".into()
            } else {
                summary
            },
            project,
            cwd,
            updated_at,
            message_count,
            source: db_path.to_string_lossy().into_owned(),
            tokens,
        });
    }
}

pub(super) fn scan_codebuddy_db(
    out: &mut Vec<AgentSession>,
    db_path: PathBuf,
    seen_ids: &mut HashSet<String>,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let Ok(mut stmt) =
        conn.prepare("SELECT value FROM ItemTable WHERE key LIKE 'session:%' LIMIT 200")
    else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
        return;
    };
    for value in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&value) else {
            continue;
        };
        let cwd = v.get("cwd").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            continue;
        }
        let id = v
            .get("conversationId")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            continue;
        }
        let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").trim();
        let updated = v.get("updatedAt").and_then(|x| x.as_i64()).unwrap_or(0);
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "codebuddy".into(),
            agent: "CodeBuddy".into(),
            title: if title.is_empty() {
                "CodeBuddy 会话".into()
            } else {
                title.to_string()
            },
            project,
            cwd,
            updated_at: ms_to_iso(updated),
            message_count: 0,
            source: db_path.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

pub(super) fn scan_dsh(out: &mut Vec<AgentSession>) {
    let dir = paths::home()
        .join(".dsh")
        .join("storages")
        .join("session_projcache")
        .join("sessions");
    for file in newest_files(&dir, "json", 80) {
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
        let record = v.get("record");
        let identity = record.and_then(|r| r.get("identity"));
        let cwd = identity
            .and_then(|i| i.get("cwd"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let created = identity
            .and_then(|i| i.get("createdAt"))
            .and_then(|x| x.as_i64())
            .unwrap_or(0);
        let rows = record.and_then(|r| r.get("rows"));
        let title = rows
            .and_then(|r| r.get("title"))
            .and_then(|r| r.get("val"))
            .and_then(|x| {
                x.as_str().or_else(|| x.get("text").and_then(|t| t.as_str()))
            })
            .or_else(|| {
                rows.and_then(|r| r.get("titleInput"))
                    .and_then(|r| r.get("val"))
                    .and_then(|r| r.get("first"))
                    .and_then(|x| {
                        x.as_str().or_else(|| x.get("text").and_then(|t| t.as_str()))
                    })
            })
            .unwrap_or("")
            .to_string();
        let id = file
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "deepseek-cli".into(),
            agent: "DeepSeek Harness".into(),
            title: if title.trim().is_empty() {
                "DeepSeek Harness 会话".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at: if iso_mtime(&file).is_empty() {
                ms_to_iso(created)
            } else {
                iso_mtime(&file)
            },
            message_count: 0,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

pub(super) fn scan_cindy(out: &mut Vec<AgentSession>) {
    let dirs = [
        paths::expand("%APPDATA%/Cindy/pi-agent-home/sessions"),
        paths::expand("%APPDATA%/CindyGlobal/pi-agent-home/sessions"),
    ];
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        for (index, file) in newest_files(&dir, "jsonl", 80).into_iter().enumerate() {
            let Ok(file_handle) = File::open(&file) else { continue };
            let reader = BufReader::new(file_handle.take(256 * 1024));
            let mut cwd = String::new();
            let mut title = String::new();
            let mut count = 0usize;
            let mut lines = 0;
            for line in reader.lines().flatten() {
                lines += 1;
                if lines > 500 {
                    break;
                }
                let Ok(v) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if typ == "session" {
                    cwd = v
                        .get("cwd")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                }
                if typ == "message" {
                    let role = v
                        .get("message")
                        .and_then(|m| m.get("role"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    if role == "user" {
                        count += 1;
                        if title.is_empty() {
                            if let Some(content) = v
                                .get("message")
                                .and_then(|m| m.get("content"))
                            {
                                if let Some(text) = text_of(content) {
                                    let body = if let Some(start) = text.find("<user_query>") {
                                        let rest = &text[start + "<user_query>".len()..];
                                        rest.split("</user_query>").next().unwrap_or(rest)
                                    } else {
                                        text.as_str()
                                    };
                                    title = clean_title(body);
                                }
                            }
                        }
                    } else if role == "assistant" {
                        count += 1;
                    }
                }
            }
            if title.is_empty() && count == 0 {
                continue;
            }
            let id = file
                .file_stem()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let project = Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            out.push(AgentSession {
                id,
                agent_id: "cindy".into(),
                agent: "Cindy".into(),
                title: if title.is_empty() {
                    "（无标题会话）".into()
                } else {
                    title
                },
                project,
                cwd,
                updated_at: iso_mtime(&file),
                message_count: count,
                source: file.to_string_lossy().into_owned(),
                tokens: if index < 24 {
                    cached_file_total(&file, sum_cindy_tokens)
                } else {
                    0
                },
            });
        }
    }
}

fn cursor_slug_path(slug: &str) -> String {
    // Cursor encodes C:\Users\HP\proj as c-Users-HP-proj; hyphens inside folder
    // names are ambiguous, so only trust the decode when the path exists.
    let mut chars = slug.chars();
    let Some(drive) = chars.next() else {
        return String::new();
    };
    if !drive.is_ascii_alphabetic() {
        return String::new();
    }
    let rest: String = chars.collect();
    let candidate = format!(
        "{}:\\{}",
        drive.to_ascii_uppercase(),
        rest.trim_start_matches('-').replace('-', "\\")
    );
    if Path::new(&candidate).exists() {
        candidate
    } else {
        String::new()
    }
}

pub(super) fn scan_cursor(out: &mut Vec<AgentSession>) {
    let root = paths::home().join(".cursor").join("projects");
    for file in newest_files(&root, "jsonl", 80) {
        let Ok(file_handle) = File::open(&file) else { continue };
        let reader = BufReader::new(file_handle.take(256 * 1024));
        let mut title = String::new();
        let mut count = 0usize;
        let mut lines = 0;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 500 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("");
            if role == "user" || role == "assistant" {
                count += 1;
            }
            if role == "user" && title.is_empty() {
                if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
                    if let Some(text) = text_of(content) {
                        let body = if let Some(start) = text.find("<user_query>") {
                            let rest = &text[start + "<user_query>".len()..];
                            rest.split("</user_query>").next().unwrap_or(rest)
                        } else {
                            text.as_str()
                        };
                        title = clean_title(body);
                    }
                }
            }
        }
        if title.is_empty() && count == 0 {
            continue;
        }
        let slug = file
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let cwd = cursor_slug_path(&slug);
        let project = if cwd.is_empty() {
            slug
        } else {
            Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        let id = file
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: "cursor".into(),
            agent: "Cursor".into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at: iso_mtime(&file),
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

/// 把 Claude Code 风格的目录名还原成真实路径（`C--Users-HP-proj` → `C:\Users\HP\proj`）。
/// 连字符既可能是分隔符也可能是文件夹名的一部分，按目录是否存在回溯尝试。
fn decode_claude_slug(slug: &str) -> String {
    let mut chars = slug.chars();
    let Some(drive) = chars.next() else {
        return String::new();
    };
    if !drive.is_ascii_alphabetic() {
        return String::new();
    }
    let rest: String = chars.collect();
    let body = rest.trim_start_matches('-');
    if body.is_empty() {
        return String::new();
    }
    fn walk(prefix: &str, rest: &str, depth: usize) -> Option<String> {
        if rest.is_empty() {
            return None;
        }
        let whole = format!("{prefix}{rest}");
        if Path::new(&whole).exists() {
            return Some(whole);
        }
        if depth == 0 {
            return None;
        }
        for (idx, ch) in rest.char_indices() {
            if ch == '-' && idx > 0 {
                let dir = format!("{prefix}{}", &rest[..idx]);
                if Path::new(&dir).is_dir() {
                    if let Some(found) =
                        walk(&format!("{dir}\\"), &rest[idx + 1..], depth - 1)
                    {
                        return Some(found);
                    }
                }
            }
        }
        None
    }
    walk(&format!("{}:\\", drive.to_ascii_uppercase()), body, 8).unwrap_or_default()
}

/// Gemini / Qwen 在 `projects.json` 里记录了「工作目录 → 项目 hash」的映射。
fn gemini_projects_map(root: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(text) = fs::read_to_string(root.join("projects.json")) else {
        return map;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return map;
    };
    let Some(obj) = value.as_object() else {
        return map;
    };
    for (key, val) in obj {
        if let Some(id) = val.as_str() {
            map.insert(id.to_string(), key.clone());
        } else if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
            map.insert(id.to_string(), key.clone());
        } else if let Some(id) = val.get("projectId").and_then(|v| v.as_str()) {
            map.insert(id.to_string(), key.clone());
        }
    }
    map
}

fn parse_gemini_session_file(
    file: &Path,
    fallback_cwd: &str,
    agent_id: &str,
    agent_name: &str,
) -> Option<AgentSession> {
    let meta = fs::metadata(file).ok()?;
    if meta.len() > 16 * 1024 * 1024 {
        return None;
    }
    let extension = file
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut count = 0usize;

    let mut visit_message = |item: &Value| {
        if let Some(c) = item.get("cwd").and_then(|v| v.as_str()) {
            if cwd.is_empty() && Path::new(c).is_dir() {
                cwd = c.to_string();
            }
        }
        let Some((role, text)) = super::messages::gemini_like_message(item) else {
            return;
        };
        // 先清掉 system-reminder / session_context 等注入块，再计数和取标题，
        // 否则 Gemini 的工作区快照会被当成第一条用户消息。
        let text = super::messages::clean_chat_text(&text, &role);
        if text.is_empty() {
            return;
        }
        count += 1;
        if role == "user" && title.is_empty() {
            let cleaned = clean_title(&text);
            if !cleaned.is_empty() {
                title = cleaned;
            }
        }
    };

    if extension == "json" {
        let text = fs::read_to_string(file).ok()?;
        let value: Value = serde_json::from_str(&text).ok()?;
        if let Some(id) = value.get("sessionId").and_then(|v| v.as_str()) {
            session_id = id.to_string();
        }
        if let Some(messages) = value.get("messages").and_then(|v| v.as_array()) {
            for item in messages {
                visit_message(item);
            }
        } else {
            visit_message(&value);
        }
    } else {
        let Ok(handle) = File::open(file) else {
            return None;
        };
        let reader = BufReader::new(handle.take(1024 * 1024));
        let mut lines = 0usize;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 1200 {
                break;
            }
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if session_id.is_empty() {
                if let Some(id) = value.get("sessionId").and_then(|v| v.as_str()) {
                    session_id = id.to_string();
                }
            }
            if let Some(messages) = value.get("messages").and_then(|v| v.as_array()) {
                for item in messages {
                    visit_message(item);
                }
            } else if value.get("type").is_some() || value.get("message").is_some() {
                visit_message(&value);
            }
        }
    }
    if count == 0 {
        return None;
    }
    if cwd.is_empty() {
        cwd = fallback_cwd.to_string();
    }
    let id = if session_id.trim().is_empty() {
        file.file_stem()?.to_string_lossy().into_owned()
    } else {
        session_id
    };
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(AgentSession {
        id,
        agent_id: agent_id.into(),
        agent: agent_name.into(),
        title: if title.is_empty() {
            "（无标题会话）".into()
        } else {
            title
        },
        project,
        cwd,
        updated_at: iso_mtime(file),
        message_count: count,
        source: file.to_string_lossy().into_owned(),
        tokens: 0,
    })
}

fn scan_chat_folder(
    out: &mut Vec<AgentSession>,
    chats: &Path,
    fallback_cwd: &str,
    agent_id: &str,
    agent_name: &str,
) {
    if !chats.is_dir() {
        return;
    }
    let mut files: Vec<PathBuf> = Vec::new();
    files.extend(newest_files(chats, "jsonl", 80));
    files.extend(newest_files(chats, "json", 80));
    files.sort_by(|a, b| {
        let at = fs::metadata(a).and_then(|m| m.modified()).ok();
        let bt = fs::metadata(b).and_then(|m| m.modified()).ok();
        bt.cmp(&at)
    });
    files.dedup();
    for file in files.into_iter().take(80) {
        if let Some(session) =
            parse_gemini_session_file(&file, fallback_cwd, agent_id, agent_name)
        {
            out.push(session);
        }
    }
}

/// Gemini CLI / Qwen Code / iFlow 的会话目录：`tmp/<project_hash>/chats/`
/// 与新版 `projects/<encoded_cwd>/chats/` 两种布局都扫。
pub(super) fn scan_gemini_like(
    out: &mut Vec<AgentSession>,
    root: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    let projects = gemini_projects_map(&root);
    let tmp = root.join("tmp");
    if let Ok(entries) = fs::read_dir(&tmp) {
        for entry in entries.flatten().take(200) {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let chats = dir.join("chats");
            if !chats.is_dir() {
                continue;
            }
            let mut cwd = fs::read_to_string(dir.join(".project_root"))
                .unwrap_or_default()
                .trim()
                .to_string();
            if cwd.is_empty() {
                if let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
                    cwd = projects.get(name).cloned().unwrap_or_default();
                    if cwd.is_empty() {
                        cwd = decode_claude_slug(name);
                    }
                }
            }
            scan_chat_folder(out, &chats, &cwd, agent_id, agent_name);
        }
    }
    let project_root = root.join("projects");
    if let Ok(entries) = fs::read_dir(&project_root) {
        for entry in entries.flatten().take(200) {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let chats = dir.join("chats");
            if !chats.is_dir() {
                continue;
            }
            let cwd = dir
                .file_name()
                .and_then(|n| n.to_str())
                .map(decode_claude_slug)
                .unwrap_or_default();
            scan_chat_folder(out, &chats, &cwd, agent_id, agent_name);
        }
    }
}

/// iFlow 新版把会话写成 Claude Code 形状的 `~/.iflow/projects/<slug>/session-*.jsonl`。
fn scan_claude_shaped(
    out: &mut Vec<AgentSession>,
    root: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    for file in newest_files(&root, "jsonl", 80) {
        let Ok(handle) = File::open(&file) else { continue };
        let reader = BufReader::new(handle.take(512 * 1024));
        let mut cwd = String::new();
        let mut title = String::new();
        let mut count = 0usize;
        let mut lines = 0usize;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 600 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if cwd.is_empty() {
                if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
                    if Path::new(c).is_dir() {
                        cwd = c.to_string();
                    }
                }
            }
            let role = v
                .get("type")
                .and_then(|x| x.as_str())
                .or_else(|| v.get("role").and_then(|x| x.as_str()))
                .or_else(|| v.pointer("/message/role").and_then(|x| x.as_str()))
                .unwrap_or("");
            if role != "user" && role != "assistant" {
                continue;
            }
            let content = v
                .get("content")
                .or_else(|| v.pointer("/message/content"))
                .or_else(|| v.get("message"));
            let Some(content) = content else { continue };
            let Some(text) = text_of(content) else { continue };
            let cleaned = super::messages::clean_chat_text(&text, role);
            if cleaned.is_empty() {
                continue;
            }
            count += 1;
            if role == "user" && title.is_empty() {
                let t = clean_title(&cleaned);
                if !t.is_empty() {
                    title = t;
                }
            }
        }
        if title.is_empty() && count == 0 {
            continue;
        }
        if cwd.is_empty() {
            let slug = file
                .parent()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            cwd = decode_claude_slug(&slug);
        }
        let id = file
            .file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id,
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at: iso_mtime(&file),
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

pub(super) fn scan_iflow(out: &mut Vec<AgentSession>) {
    let root = paths::home().join(".iflow");
    scan_gemini_like(out, root.clone(), "iflow", "iFlow CLI");
    scan_claude_shaped(out, root.join("projects"), "iflow", "iFlow CLI");
    scan_claude_shaped(out, root.join("conversations"), "iflow", "iFlow CLI");
    scan_iflow_acp(out, &root.join("acp").join("sessions"));
}

/// iFlow CLI 的 ACP 会话：`~/.iflow/acp/sessions/<sessionId>.json`，
/// `chatHistory` 与 Gemini 的 parts 形状一致，附带 cwd / lastActivity。
fn scan_iflow_acp(out: &mut Vec<AgentSession>, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten().take(200) {
        let file = entry.path();
        if !file.is_file() || file.extension().map(|e| e != "json").unwrap_or(true) {
            continue;
        }
        let Ok(text) = fs::read_to_string(&file) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let cwd = value
            .get("cwd")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace('/', "\\");
        let mut title = String::new();
        let mut count = 0usize;
        if let Some(history) = value.get("chatHistory").and_then(|v| v.as_array()) {
            for item in history {
                let Some((role, raw)) = super::messages::gemini_like_message(item) else {
                    continue;
                };
                let cleaned = super::messages::clean_chat_text(&raw, &role);
                if cleaned.is_empty() {
                    continue;
                }
                count += 1;
                if role == "user" && title.is_empty() {
                    let t = clean_title(&cleaned);
                    if !t.is_empty() {
                        title = t;
                    }
                }
            }
        }
        if count == 0 {
            continue;
        }
        let id = value
            .get("sessionId")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                file.file_stem()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
        let project = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let updated_at = value
            .get("lastActivity")
            .or_else(|| value.get("updatedAt"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| iso_mtime(&file));
        out.push(AgentSession {
            id,
            agent_id: "iflow".into(),
            agent: "iFlow CLI".into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project,
            cwd,
            updated_at,
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

/// Kimi Code CLI：`~/.kimi-code/sessions/<workDirKey>/<sessionId>/state.json`
/// 记录标题与工作目录，正文在 `agents/main/wire.jsonl`。
pub(super) fn scan_kimi(out: &mut Vec<AgentSession>) {
    scan_kimi_root(out, &paths::home().join(".kimi-code").join("sessions"));
}

fn scan_kimi_root(out: &mut Vec<AgentSession>, root: &Path) {
    let Ok(workspaces) = fs::read_dir(root) else {
        return;
    };
    for workspace in workspaces.flatten().take(120) {
        let ws_dir = workspace.path();
        if !ws_dir.is_dir() {
            continue;
        }
        let Ok(sessions) = fs::read_dir(&ws_dir) else {
            continue;
        };
        for session in sessions.flatten().take(200) {
            let dir = session.path();
            if !dir.is_dir() {
                continue;
            }
            let state_path = dir.join("state.json");
            let wire = dir.join("agents").join("main").join("wire.jsonl");
            if !wire.is_file() {
                continue;
            }
            let state = fs::read_to_string(&state_path)
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .unwrap_or(Value::Null);
            // 旧版 state.json 用 workDir，Kimi Code 2.x 实际写入的是 cwd。
            let cwd = state
                .get("workDir")
                .or_else(|| state.get("cwd"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .replace('/', "\\");
            let mut title = state
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            if title.is_empty() {
                title = state
                    .get("lastPrompt")
                    .and_then(|v| v.as_str())
                    .map(|s| clean_title(s))
                    .unwrap_or_default();
            }
            let mut count = 0usize;
            let Ok(handle) = File::open(&wire) else { continue };
            let reader = BufReader::new(handle.take(512 * 1024));
            let mut lines = 0usize;
            for line in reader.lines().flatten() {
                lines += 1;
                if lines > 1200 {
                    break;
                }
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some((role, text)) = super::messages::kimi_wire_message(&value) {
                    let cleaned = super::messages::clean_chat_text(&text, &role);
                    if cleaned.is_empty() {
                        continue;
                    }
                    count += 1;
                    if role == "user" && title.is_empty() {
                        let t = clean_title(&cleaned);
                        if !t.is_empty() {
                            title = t;
                        }
                    }
                }
            }
            if count == 0 && title.is_empty() {
                continue;
            }
            let id = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let project = Path::new(&cwd)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let updated_at = match state.get("updatedAt") {
                Some(Value::String(value)) => value.clone(),
                Some(value) if value.as_i64().is_some() => ms_to_iso(value.as_i64().unwrap()),
                _ => iso_mtime(&wire),
            };
            out.push(AgentSession {
                id,
                agent_id: "kimi-cli".into(),
                agent: "Kimi CLI".into(),
                title: if title.is_empty() {
                    "（无标题会话）".into()
                } else {
                    title
                },
                project,
                cwd,
                updated_at,
                message_count: count,
                source: wire.to_string_lossy().into_owned(),
                tokens: 0,
            });
        }
    }
}

pub(super) fn scan_antigravity(out: &mut Vec<AgentSession>) {    let root = paths::home()
        .join(".gemini")
        .join("antigravity")
        .join("brain");
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for entry in entries.flatten().take(80) {
        let conv = entry.path();
        if !conv.is_dir() {
            continue;
        }
        let file = conv
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if !file.is_file() {
            continue;
        }
        let Ok(file_handle) = File::open(&file) else { continue };
        let reader = BufReader::new(file_handle.take(256 * 1024));
        let mut title = String::new();
        let mut count = 0usize;
        let mut lines = 0;
        for line in reader.lines().flatten() {
            lines += 1;
            if lines > 400 {
                break;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let typ = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if typ == "USER_INPUT" {
                count += 1;
                if title.is_empty() {
                    let content = v.get("content").and_then(|x| x.as_str()).unwrap_or("");
                    let body = if let Some(start) = content.find("<USER_REQUEST>") {
                        let rest = &content[start + "<USER_REQUEST>".len()..];
                        rest.split("</USER_REQUEST>").next().unwrap_or(rest)
                    } else {
                        content
                    };
                    title = clean_title(body);
                }
            } else if typ == "PLANNER_RESPONSE" {
                count += 1;
            }
        }
        if title.is_empty() && count == 0 {
            continue;
        }
        let id = conv
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        out.push(AgentSession {
            id: id.clone(),
            agent_id: "antigravity".into(),
            agent: "Antigravity".into(),
            title: if title.is_empty() {
                "（无标题会话）".into()
            } else {
                title
            },
            project: id.chars().take(8).collect(),
            cwd: String::new(),
            updated_at: iso_mtime(&file),
            message_count: count,
            source: file.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

fn modified_iso(path: &Path) -> String {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Local> = t.into();
            dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_default()
}

/// MiniMax Code 的会话通过 ACP `session/list` 与 `session/load` 接入（见
/// `scan_acp_sessions`）；Doubao 的聊天同样走 ACP，不再把本地产出目录当作会话。
pub(super) fn scan_qoder(out: &mut Vec<AgentSession>) {
    // Qoder CLI 把会话写在 ~/.qoder/projects/<project>/<uuid>.jsonl（Claude 形状）；
    // .qoder-cn 仍按 Qoder CN 记录。
    for (home_dir, id, name) in [
        (".qoder-cn", "qoder-cn", "Qoder CN"),
        (".qoder", "qoder-cli", "Qoder CLI"),
    ] {
        let root = paths::home().join(home_dir).join("projects");
        for file in newest_files(&root, "jsonl", 80) {
            if let Some(s) = parse_qoder_file(&file, id, name) {
                out.push(s);
            }
        }
    }
}

/// Trae CLI 2.0 把会话写成 Codex 风格 rollout：
/// `~/.trae/cli/sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl`（也可能是 .zst）。
pub(super) fn scan_trae_cli(out: &mut Vec<AgentSession>) {
    let trae_home = std::env::var("TRAE_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| paths::home().join(".trae"));
    let cli_dir = std::env::var("TRAECLI_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| trae_home.join("cli"));
    let root = cli_dir.join("sessions");
    for file in newest_files(&root, "jsonl", 60) {
        if let Some(session) = parse_trae_cli_rollout(&file) {
            out.push(session);
        }
    }
}

fn parse_trae_cli_rollout(path: &Path) -> Option<AgentSession> {
    let handle = File::open(path).ok()?;
    let mut reader = BufReader::new(handle.take(512 * 1024));
    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut count = 0usize;
    let mut line = String::new();
    let mut lines = 0usize;
    while reader.read_line(&mut line).unwrap_or(0) > 0 {
        lines += 1;
        if lines > 800 {
            break;
        }
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            if let Some(payload) = value.get("payload") {
                let typ = payload.get("type").and_then(|x| x.as_str()).unwrap_or("");
                match typ {
                    "session_meta" => {
                        if session_id.is_empty() {
                            if let Some(id) = payload
                                .get("id")
                                .or_else(|| payload.get("session_id"))
                                .and_then(|x| x.as_str())
                            {
                                session_id = id.to_string();
                            }
                        }
                        if cwd.is_empty() {
                            if let Some(c) = payload.get("cwd").and_then(|x| x.as_str()) {
                                cwd = c.to_string();
                            }
                        }
                    }
                    "message" => {
                        let role = payload.get("role").and_then(|x| x.as_str()).unwrap_or("");
                        if role == "user" || role == "assistant" {
                            count += 1;
                        }
                        if role == "user" && title.is_empty() {
                            if let Some(text) = payload.get("content").and_then(text_of) {
                                let cleaned = super::messages::clean_chat_text(&text, "user");
                                // TRAE 会把环境/进程限制提示也写成 user response_item；
                                // 取不到可读标题时继续等真正的 event_msg 用户消息。
                                let t = clean_title(&cleaned);
                                if !t.is_empty() && !t.contains("<environment_context>") {
                                    title = t;
                                }
                            }
                        }
                    }
                    "user_message" => {
                        // event_msg 里的 user_message 才是真实用户输入。
                        let text = payload
                            .get("message")
                            .and_then(|m| m.as_str().or_else(|| m.get("text").and_then(|x| x.as_str())))
                            .or_else(|| payload.get("text").and_then(|x| x.as_str()))
                            .unwrap_or("");
                        if !text.trim().is_empty() {
                            count += 1;
                            if title.is_empty() {
                                let t = clean_title(&super::messages::clean_chat_text(text, "user"));
                                if !t.is_empty() {
                                    title = t;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        line.clear();
    }
    let id = if session_id.trim().is_empty() {
        path.file_stem()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    } else {
        session_id
    };
    if cwd.is_empty() || id.is_empty() {
        return None;
    }
    if title.is_empty() && count == 0 {
        return None;
    }
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(AgentSession {
        id,
        agent_id: "trae-cli".into(),
        agent: "Trae CLI".into(),
        title: if title.is_empty() {
            format!("新会话 · {project}")
        } else {
            title
        },
        project,
        cwd,
        updated_at: iso_mtime(path),
        message_count: count,
        source: path.to_string_lossy().into_owned(),
        tokens: trae_rollout_tokens(path),
    })
}

/// Trae CLI 的 rollout 里会写 Codex 风格的累计用量（`token_count` 的
/// `info.total_token_usage` 或 `token_usage_record` 的 `thread_token_usage`）。
/// 只扫文件尾部找最后一个累计总量，避免把长 rollout 全量读一遍。
fn trae_rollout_tokens(path: &Path) -> i64 {
    let tail = read_tail(path, 512 * 1024);
    let mut total = 0i64;
    for line in tail.lines() {
        if !line.contains("token_usage") && !line.contains("token_count") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let payload = value.get("payload").unwrap_or(&value);
        let usage = payload
            .get("thread_token_usage")
            .or_else(|| payload.get("turn_token_usage"))
            .or_else(|| payload.get("usage"))
            .or_else(|| payload.pointer("/info/total_token_usage"));
        let Some(usage) = usage else { continue };
        let pick = |key: &str| usage.get(key).and_then(|v| v.as_i64()).unwrap_or(0);
        let current = pick("total_tokens").max(pick("input_tokens") + pick("output_tokens"));
        if current > total {
            total = current;
        }
    }
    total
}

fn acp_display_name(agent_id: &str) -> &'static str {
    match agent_id {
        "doubao" => "豆包 CLI",
        "minimax-code" => "MiniMax Code",
        "qoder-cli" => "Qoder CLI",
        "codebuddy-code" => "CodeBuddy Code",
        "trae-cli" => "Trae CLI",
        "cline" => "Cline",
        "kilo-code" => "Kilo Code",
        "auggie" => "Augment Code (Auggie)",
        "goose" => "Goose",
        "openhands" => "OpenHands",
        _ => "ACP Agent",
    }
}

fn acp_meta_to_session(meta: &crate::acp_sessions::AcpSessionMeta, name: &str) -> AgentSession {
    let cwd = meta.cwd.trim().to_string();
    let project = Path::new(&cwd)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    AgentSession {
        id: meta.session_id.clone(),
        agent_id: meta.agent_id.clone(),
        agent: name.to_string(),
        title: if meta.title.trim().is_empty() {
            "（无标题会话）".to_string()
        } else {
            meta.title.clone()
        },
        project,
        cwd,
        updated_at: meta.updated_at.clone(),
        message_count: 0,
        source: format!("acp://{}", meta.agent_id),
        tokens: 0,
    }
}

/// ACP 会话列表：只读本地元数据索引与上次显式同步的落盘结果，不在这里启动任何 CLI。
/// 外部会话同步由用户在「发现 CLI → 重新检测」里显式触发。
pub(super) fn scan_acp_sessions(out: &mut Vec<AgentSession>) {
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for meta in crate::acp_sessions::listed_sessions() {
        if meta.cwd.trim().is_empty() {
            continue;
        }
        if !seen.insert((meta.agent_id.clone(), meta.session_id.clone())) {
            continue;
        }
        let name = acp_display_name(&meta.agent_id);
        out.push(acp_meta_to_session(&meta, name));
    }
    for meta in crate::acp_sessions::recorded_sessions() {
        if !crate::acp_sessions::tracks_metadata(&meta.agent_id) || meta.cwd.trim().is_empty() {
            continue;
        }
        if !seen.insert((meta.agent_id.clone(), meta.session_id.clone())) {
            continue;
        }
        let name = acp_display_name(&meta.agent_id);
        out.push(acp_meta_to_session(&meta, name));
    }
}

fn decode_file_uri(raw: &str) -> String {
    let trimmed = raw
        .strip_prefix("file://")
        .unwrap_or(raw)
        .trim_start_matches('/');
    let bytes = trimmed.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let text = String::from_utf8_lossy(&out).into_owned();
    #[cfg(windows)]
    {
        text.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        text
    }
}

/// Trae keeps chat responses on its server, but each workspace has a local
/// `state.vscdb` with the input history. We surface one entry per workspace
/// using the latest user input, clearly labelled as a workspace.
pub(super) fn scan_trae(
    out: &mut Vec<AgentSession>,
    root: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    let Ok(entries) = fs::read_dir(&root) else { return };
    for entry in entries.flatten() {
        let folder = entry.path();
        if !folder.is_dir() {
            continue;
        }
        let workspace_file = folder.join("workspace.json");
        let Ok(workspace_text) = fs::read_to_string(&workspace_file) else {
            continue;
        };
        let Ok(workspace) = serde_json::from_str::<Value>(&workspace_text) else {
            continue;
        };
        let raw_path = workspace
            .get("folder")
            .or_else(|| workspace.get("workspace"))
            .and_then(|x| x.as_str())
            .unwrap_or("");
        let cwd = decode_file_uri(raw_path);
        if cwd.is_empty() || !Path::new(&cwd).is_dir() {
            continue;
        }
        let state_db = folder.join("state.vscdb");
        let mut title = String::new();
        let mut count = 0usize;
        if state_db.is_file() {
            if let Ok(conn) = rusqlite::Connection::open_with_flags(
                &state_db,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                let _ = conn.busy_timeout(Duration::from_millis(300));
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT value FROM ItemTable WHERE key='icube-ai-agent-storage-input-history'",
                ) {
                    if let Ok(row) = stmt.query_row([], |r| r.get::<_, String>(0)) {
                        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&row) {
                            count = items.len();
                            if let Some(last) = items.last() {
                                if let Some(text) =
                                    last.get("inputText").and_then(|x| x.as_str())
                                {
                                    title = clean_title(text);
                                }
                            }
                        }
                    }
                }
            }
        }
        let folder_name = Path::new(&cwd)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if title.is_empty() {
            title = format!("{agent_name} 工作区 · {folder_name}");
        }
        let updated = if state_db.is_file() {
            modified_iso(&state_db)
        } else {
            modified_iso(&folder)
        };
        out.push(AgentSession {
            id: folder
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title,
            project: folder_name,
            cwd,
            updated_at: updated,
            message_count: count,
            source: state_db.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

/// Trae records recently opened folders both in `workspaceStorage` and in its
/// trust model. The trust list is the only local source for solo/temp
/// workspaces (for example `E:\Trae-CN\temp_*`), so merge it in instead of
/// pretending they do not exist.
pub(super) fn scan_trae_trust(
    out: &mut Vec<AgentSession>,
    seen: &mut HashSet<String>,
    db_path: PathBuf,
    agent_id: &str,
    agent_name: &str,
) {
    use rusqlite::OpenFlags;
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_millis(400));
    let Ok(raw) = conn.query_row(
        "SELECT value FROM ItemTable WHERE key='content.trust.model.key'",
        [],
        |r| r.get::<_, String>(0),
    ) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let Some(items) = value.get("uriTrustInfo").and_then(|x| x.as_array()) else {
        return;
    };
    let home = paths::home();
    let desktop = home.join("Desktop");
    let mut folders: Vec<PathBuf> = Vec::new();
    for item in items {
        let Some(uri) = item.get("uri") else {
            continue;
        };
        let mut raw_path = uri
            .get("fsPath")
            .and_then(|x| x.as_str())
            .or_else(|| uri.get("path").and_then(|x| x.as_str()))
            .unwrap_or("");
        if raw_path.starts_with('/') && raw_path.chars().nth(2) == Some(':') {
            raw_path = &raw_path[1..];
        }
        if raw_path.is_empty() {
            continue;
        }
        let path = PathBuf::from(raw_path);
        if !path.is_dir()
            || path == home
            || path == desktop
            || path.parent().is_none()
            || path.to_string_lossy().contains("Trae CN\\ProjectWorkspaces")
            || path.starts_with(home.join(".trae-cn"))
            || path.starts_with(home.join(".trae"))
        {
            continue;
        }
        folders.push(path);
    }
    folders.sort_by(|a, b| {
        let ma = fs::metadata(a).and_then(|m| m.modified()).ok();
        let mb = fs::metadata(b).and_then(|m| m.modified()).ok();
        mb.cmp(&ma)
    });
    folders.truncate(40);
    for path in folders {
        let key = path
            .to_string_lossy()
            .replace('/', "\\")
            .to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let folder = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut hash: u64 = 0xcbf29ce484222325;
        for byte in path.to_string_lossy().bytes() {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        out.push(AgentSession {
            id: format!("trust-{hash:x}"),
            agent_id: agent_id.into(),
            agent: agent_name.into(),
            title: format!("{agent_name} 工作区 · {folder}"),
            project: folder,
            cwd: path.to_string_lossy().into_owned(),
            updated_at: iso_mtime(&path),
            message_count: 0,
            source: db_path.to_string_lossy().into_owned(),
            tokens: 0,
        });
    }
}

#[cfg(test)]
mod more_cli_tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "logtrace-{tag}-{}-{}",
            std::process::id(),
            chrono::Local::now().timestamp_millis()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn gemini_like_scanner_reads_project_root_and_history() {
        let root = temp_dir("gemini-root");
        let project = temp_dir("gemini-project");
        let chats = root.join("tmp").join("abc123").join("chats");
        fs::create_dir_all(&chats).unwrap();
        fs::write(
            root.join("tmp").join("abc123").join(".project_root"),
            project.to_string_lossy().as_bytes(),
        )
        .unwrap();
        fs::write(
            chats.join("session-1.jsonl"),
            concat!(
                "{\"sessionId\":\"g-1\",\"startTime\":\"2026-07-17T09:00:00Z\"}\n",
                "{\"type\":\"user\",\"content\":\"修一下配置\"}\n",
                "{\"type\":\"gemini\",\"content\":[{\"text\":\"改好了。\"}]}\n"
            ),
        )
        .unwrap();
        let mut out = Vec::new();
        scan_gemini_like(&mut out, root.clone(), "gemini-cli", "Gemini CLI");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&project);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "g-1");
        assert_eq!(out[0].title, "修一下配置");
        assert_eq!(out[0].message_count, 2);
    }

    #[test]
    fn kimi_scanner_reads_state_and_wire() {
        let root = temp_dir("kimi-root");
        let project = temp_dir("kimi-project");
        let session = root.join("wd_demo").join("sess-1");
        fs::create_dir_all(session.join("agents").join("main")).unwrap();
        let state = serde_json::json!({
            "title": "连接池调整",
            "cwd": project.to_string_lossy(),
            "updatedAt": 1782903605000i64,
        });
        fs::write(
            session.join("state.json"),
            serde_json::to_string(&state).unwrap(),
        )
        .unwrap();
        fs::write(
            session.join("agents").join("main").join("wire.jsonl"),
            concat!(
                "{\"type\":\"metadata\",\"protocol_version\":\"1.4\"}\n",
                "{\"type\":\"context.append_message\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"把连接池调到 40\"}]}}\n",
                "{\"type\":\"context.append_loop_event\",\"event\":{\"type\":\"content.part\",\"part\":{\"type\":\"text\",\"text\":\"已调整。\"}}}\n"
            ),
        )
        .unwrap();
        let mut out = Vec::new();
        scan_kimi_root(&mut out, &root);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&project);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "sess-1");
        assert_eq!(out[0].agent_id, "kimi-cli");
        assert_eq!(out[0].title, "连接池调整");
        assert_eq!(out[0].message_count, 2);
        assert!(out[0].updated_at.starts_with("2026-"));
    }

    #[test]
    fn iflow_acp_sessions_are_scanned_and_cleaned() {
        let root = temp_dir("iflow-root");
        let project = temp_dir("iflow-project");
        let dir = root.join("acp").join("sessions");
        fs::create_dir_all(&dir).unwrap();
        let value = serde_json::json!({
            "sessionId": "if-1",
            "cwd": project.to_string_lossy(),
            "lastActivity": "2026-12-21T11:38:15.156Z",
            "chatHistory": [
                {"role": "user", "parts": [{"text": "<session_context>snapshot</session_context>"}, {"text": "你好"}]},
                {"role": "model", "parts": [{"thought": true, "text": "思考"}, {"text": "你好呀"}]}
            ]
        });
        fs::write(dir.join("if-1.json"), serde_json::to_string(&value).unwrap()).unwrap();
        let mut out = Vec::new();
        scan_iflow_acp(&mut out, &dir);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&project);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "if-1");
        assert_eq!(out[0].title, "你好");
        assert_eq!(out[0].message_count, 2);
    }

    #[test]
    fn trae_cli_rollout_reads_cumulative_token_usage() {
        let root = temp_dir("trae-cli-rollout");
        let project = temp_dir("trae-cli-project");
        let file = root.join("rollout-1.jsonl");
        let lines = [
            serde_json::json!({"payload":{"type":"session_meta","id":"trae-1","cwd":project.to_string_lossy()}}).to_string(),
            serde_json::json!({"payload":{"type":"user_message","message":"修一下构建"}}).to_string(),
            serde_json::json!({"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1200,"output_tokens":80,"total_tokens":1280}}}}).to_string(),
            serde_json::json!({"type":"token_usage_record","payload":{"thread_token_usage":{"input_tokens":3000,"output_tokens":200,"total_tokens":3200}}}).to_string(),
        ];
        fs::write(&file, lines.join("\n") + "\n").unwrap();
        let session = parse_trae_cli_rollout(&file).expect("session parsed");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&project);
        assert_eq!(session.id, "trae-1");
        assert_eq!(session.agent_id, "trae-cli");
        assert_eq!(session.tokens, 3200);
    }
}
