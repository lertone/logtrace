use crate::models::{
    ChangeScale, Config, LedgerEntry, Project, ProposalState, ProposalView,
};
use crate::paths;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

type EntriesCache = Option<(SystemTime, u64, Vec<LedgerEntry>)>;

fn entries_cache() -> &'static Mutex<EntriesCache> {
    static CACHE: OnceLock<Mutex<EntriesCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn invalidate_entries_cache() {
    if let Ok(mut cache) = entries_cache().lock() {
        *cache = None;
    }
    crate::commands::invalidate_snapshot_cache();
}

/// Serialize ledger writes inside this process. External Agents append with
/// O_APPEND and can still interleave with a rewrite, but the workbench's own
/// delete/update/append operations no longer read-modify-write concurrently.
fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn lock_writes() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    write_lock()
        .lock()
        .map_err(|_| "账本写入锁不可用".to_string())
}

/// Replace the ledger atomically so a crash mid-write cannot truncate it.
/// Falls back to a direct write when rename fails (for example when another
/// process holds the file open without delete sharing).
fn replace_ledger(content: &str) -> Result<(), String> {
    let target = paths::ledger_file();
    let tmp = target.with_extension("jsonl.tmp");
    let replaced = fs::write(&tmp, content).and_then(|_| fs::rename(&tmp, &target));
    if replaced.is_err() {
        let _ = fs::remove_file(&tmp);
        fs::write(&target, content).map_err(|e| format!("写入账本失败：{e}"))?;
    }
    invalidate_entries_cache();
    Ok(())
}

pub fn load_entries() -> Vec<LedgerEntry> {
    let file = paths::ledger_file();
    let meta = fs::metadata(&file).ok();
    let stamp = meta.as_ref().and_then(|m| m.modified().ok());
    let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    if let Some(stamp) = stamp {
        if let Ok(cache) = entries_cache().lock() {
            if let Some((c_stamp, c_len, entries)) = cache.as_ref() {
                if *c_stamp == stamp && *c_len == len {
                    return entries.clone();
                }
            }
        }
    }

    let Ok(content) = fs::read_to_string(&file) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for line in content.trim_start_matches('\u{feff}').lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<LedgerEntry>(line) {
            Ok(mut entry) => {
                if entry.kind.is_empty() {
                    entry.kind = "agent_record".into();
                }
                if entry.id.trim().is_empty() {
                    entry.id = derived_id_for(line, &mut occurrences);
                }
                out.push(entry);
            }
            Err(_) => continue, // tolerate malformed lines
        }
    }
    if let Some(stamp) = stamp {
        if let Ok(mut cache) = entries_cache().lock() {
            *cache = Some((stamp, len, out.clone()));
        }
    }
    out
}

fn derive_id(raw: &str, occurrence: usize) -> String {
    let mut h = DefaultHasher::new();
    raw.hash(&mut h);
    if occurrence > 0 {
        // Identical lines are rare; keep their ids distinct without depending
        // on the line number, so deleting an earlier line never shifts them.
        occurrence.hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

/// Derive an id for a line that has no explicit id. The occurrence counter
/// must follow the same order as `load_entries`, otherwise delete/update would
/// compute a different id for duplicate lines (the old bug).
fn derived_id_for(raw: &str, occurrences: &mut HashMap<String, usize>) -> String {
    let occurrence = occurrences.entry(raw.to_string()).or_insert(0);
    let id = derive_id(raw, *occurrence);
    *occurrence += 1;
    id
}

/// Stable id written together with new entries. Derived ids remain supported
/// for records written by Agents (they follow the contract and don't add an
/// id), but Log Trace's own records must keep the same id even if an earlier
/// ledger line is deleted — todo_update回写依赖这个稳定性。
fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:016x}")
}

/// Append one ledger line and return the derived id of the saved entry.
/// Ids are hashes of the raw line + line index, so they only exist after the
/// line has been written; callers that immediately act on the entry (for
/// example "create todo then run it") need this id.
pub fn append_entry(entry: &LedgerEntry) -> Result<String, String> {
    let _guard = lock_writes()?;
    let id = if entry.id.trim().is_empty() {
        new_id()
    } else {
        entry.id.clone()
    };
    let mut value = serde_json::to_value(entry).map_err(|e| e.to_string())?;
    if let Some(obj) = value.as_object_mut() {
        obj.insert("id".into(), serde_json::json!(id));
        obj.remove("source");
        if entry.kind.is_empty() {
            obj.insert("type".into(), serde_json::json!("agent_record"));
        }
    }
    let line = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(paths::ledger_file())
        .map_err(|e| format!("无法打开账本：{e}"))?;
    writeln!(file, "{line}").map_err(|e| format!("写入账本失败：{e}"))?;
    invalidate_entries_cache();
    // 账本变化后唤醒手机端长轮询；桌面侧完成待办、Agent 回写都靠这一下。
    crate::companion::notify_change();
    Ok(id)
}

pub fn append_quick_note(project: &str, kind: &str, content: &str) -> Result<LedgerEntry, String> {
    append_quick_note_with(project, kind, content, Vec::new())
}

pub fn append_quick_note_with(
    project: &str,
    kind: &str,
    content: &str,
    attachments: Vec<crate::models::Attachment>,
) -> Result<LedgerEntry, String> {
    let mut entry = LedgerEntry {
        id: String::new(),
        kind: kind.to_string(),
        timestamp: paths::now_iso(),
        project: project.to_string(),
        agent: "Log Trace".into(),
        summary: content.to_string(),
        attachments,
        source: "workbench".into(),
        ..Default::default()
    };
    entry.id = append_entry(&entry)?;
    Ok(entry)
}

pub fn append_commit_result(
    project: &str,
    message: &str,
    hash: &str,
    scale: &ChangeScale,
    files: &[String],
) -> Result<(), String> {
    let entry = LedgerEntry {
        id: String::new(),
        kind: "commit_result".into(),
        timestamp: paths::now_iso(),
        project: project.to_string(),
        agent: "Log Trace".into(),
        summary: message.to_string(),
        message: message.to_string(),
        version_tag: hash.to_string(),
        files_touched: files.to_vec(),
        change_scale: Some(scale.clone()),
        source: "workbench".into(),
        ..Default::default()
    };
    append_entry(&entry).map(|_| ())
}

pub fn delete_entry(id: &str) -> Result<LedgerEntry, String> {
    let _guard = lock_writes()?;
    let content = fs::read_to_string(paths::ledger_file()).map_err(|e| e.to_string())?;
    let mut kept: Vec<String> = Vec::new();
    let mut found: Option<LedgerEntry> = None;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut entry) = serde_json::from_str::<LedgerEntry>(line) else {
            kept.push(raw.to_string());
            continue;
        };
        if entry.kind.is_empty() {
            entry.kind = "agent_record".into();
        }
        if entry.id.trim().is_empty() {
            entry.id = derived_id_for(line, &mut occurrences);
        }
        if entry.id == id && found.is_none() {
            found = Some(entry);
        } else {
            kept.push(raw.to_string());
        }
    }
    let Some(entry) = found else {
        return Err("记录不存在".into());
    };
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
    let _ = fs::copy(paths::ledger_file(), backup);
    let mut out = kept.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    replace_ledger(&out)?;
    Ok(entry)
}

/// Delete several entries with a single ledger backup. Used by bulk todo
/// cleanup so deleting 50 done items does not create 50 backup files.
pub fn delete_entries(ids: &std::collections::HashSet<String>) -> Result<usize, String> {
    let _guard = lock_writes()?;
    if ids.is_empty() {
        return Ok(0);
    }
    let content = fs::read_to_string(paths::ledger_file()).map_err(|e| e.to_string())?;
    let mut kept: Vec<String> = Vec::new();
    let mut removed = 0usize;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut entry) = serde_json::from_str::<LedgerEntry>(line) else {
            kept.push(raw.to_string());
            continue;
        };
        if entry.kind.is_empty() {
            entry.kind = "agent_record".into();
        }
        if entry.id.trim().is_empty() {
            entry.id = derived_id_for(line, &mut occurrences);
        }
        if ids.contains(&entry.id) {
            removed += 1;
        } else {
            kept.push(raw.to_string());
        }
    }
    if removed == 0 {
        return Ok(0);
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
    let _ = fs::copy(paths::ledger_file(), backup);
    let mut out = kept.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    replace_ledger(&out)?;
    Ok(removed)
}

/// Remove every ledger line belonging to a project after taking one backup.
/// Used by the project trash bin, where the user explicitly asked to drop the
/// project's history as well as its registration.
pub fn purge_project(project_name: &str) -> Result<usize, String> {
    let _guard = lock_writes()?;
    let content = fs::read_to_string(paths::ledger_file()).unwrap_or_default();
    let mut kept: Vec<String> = Vec::new();
    let mut removed = 0usize;
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<LedgerEntry>(line) {
            Ok(entry) if entry.project == project_name => removed += 1,
            _ => kept.push(raw.to_string()),
        }
    }
    if removed > 0 {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let _ = fs::create_dir_all(paths::backups_dir());
        let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
        let _ = fs::copy(paths::ledger_file(), backup);
        let mut out = kept.join("\n");
        if !out.is_empty() {
            out.push('\n');
        }
        replace_ledger(&out)?;
    }
    Ok(removed)
}

pub fn update_entry_summary(id: &str, summary: &str) -> Result<(), String> {
    let _guard = lock_writes()?;
    let content = fs::read_to_string(paths::ledger_file()).map_err(|e| e.to_string())?;
    let mut out: Vec<String> = Vec::new();
    let mut found = false;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<serde_json::Value>(line) else {
            out.push(raw.to_string());
            continue;
        };
        let entry_id = match value
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            Some(id) => id.to_string(),
            None => derived_id_for(line, &mut occurrences),
        };
        if entry_id == id && !found {
            found = true;
            value["summary"] = serde_json::Value::String(summary.to_string());
            out.push(serde_json::to_string(&value).map_err(|e| e.to_string())?);
        } else {
            out.push(raw.to_string());
        }
    }
    if !found {
        return Err("记录不存在".into());
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
    let _ = fs::copy(paths::ledger_file(), backup);
    let mut text = out.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    replace_ledger(&text)?;
    Ok(())
}

/// 给已有速记/待办追加附件；按 path 去重，并从备份后整体重写账本。
pub fn append_attachments(
    id: &str,
    additions: Vec<crate::models::Attachment>,
) -> Result<(), String> {
    if additions.is_empty() {
        return Ok(());
    }
    let _guard = lock_writes()?;
    let content = fs::read_to_string(paths::ledger_file()).map_err(|e| e.to_string())?;
    let mut out: Vec<String> = Vec::new();
    let mut found = false;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<serde_json::Value>(line) else {
            out.push(raw.to_string());
            continue;
        };
        let entry_id = match value
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            Some(id) => id.to_string(),
            None => derived_id_for(line, &mut occurrences),
        };
        if entry_id == id && !found {
            found = true;
            let mut list = value
                .get("attachments")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for item in &additions {
                let exists = list.iter().any(|current| {
                    current.get("path").and_then(|v| v.as_str()) == Some(item.path.as_str())
                });
                if !exists {
                    list.push(serde_json::to_value(item).map_err(|e| e.to_string())?);
                }
            }
            value["attachments"] = serde_json::Value::Array(list);
            out.push(serde_json::to_string(&value).map_err(|e| e.to_string())?);
        } else {
            out.push(raw.to_string());
        }
    }
    if !found {
        return Err("记录不存在".into());
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
    let _ = fs::copy(paths::ledger_file(), backup);
    let mut text = out.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    replace_ledger(&text)?;
    invalidate_entries_cache();
    crate::companion::notify_change();
    Ok(())
}

/// 编辑附件：`keep` 是保留的已有附件路径白名单，`additions` 是本次新增。
/// 返回最终附件列表，方便前端刷新但不用重开面板。
pub fn update_attachments(
    id: &str,
    keep: &[String],
    additions: Vec<crate::models::Attachment>,
) -> Result<Vec<crate::models::Attachment>, String> {
    let _guard = lock_writes()?;
    let content = fs::read_to_string(paths::ledger_file()).map_err(|e| e.to_string())?;
    let mut out: Vec<String> = Vec::new();
    let mut found = false;
    let mut final_items: Vec<crate::models::Attachment> = Vec::new();
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<serde_json::Value>(line) else {
            out.push(raw.to_string());
            continue;
        };
        let entry_id = match value
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            Some(id) => id.to_string(),
            None => derived_id_for(line, &mut occurrences),
        };
        if entry_id == id && !found {
            found = true;
            let existing: Vec<crate::models::Attachment> = value
                .get("attachments")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let mut list: Vec<crate::models::Attachment> = existing
                .into_iter()
                .filter(|item| keep.iter().any(|path| path == &item.path))
                .collect();
            for item in additions.iter() {
                if !list.iter().any(|current| current.path == item.path) {
                    list.push(item.clone());
                }
            }
            final_items = list.clone();
            value["attachments"] =
                serde_json::to_value(&list).map_err(|e| e.to_string())?;
            out.push(serde_json::to_string(&value).map_err(|e| e.to_string())?);
        } else {
            out.push(raw.to_string());
        }
    }
    if !found {
        return Err("记录不存在".into());
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let backup = paths::backups_dir().join(format!("ledger-{stamp}.jsonl.bak"));
    let _ = fs::copy(paths::ledger_file(), backup);
    let mut text = out.join("\n");
    if !text.is_empty() {
        text.push('\n');
    }
    replace_ledger(&text)?;
    invalidate_entries_cache();
    crate::companion::notify_change();
    Ok(final_items)
}

pub fn append_security_event(project: &str, summary: &str, detail: &str) -> Result<(), String> {
    let entry = LedgerEntry {
        id: String::new(),
        kind: "security_event".into(),
        timestamp: paths::now_iso(),
        project: project.to_string(),
        agent: "Log Trace".into(),
        summary: summary.to_string(),
        content: detail.to_string(),
        source: "workbench".into(),
        ..Default::default()
    };
    append_entry(&entry).map(|_| ())
}

pub fn append_push_result(project: &str, remote: &str, hash: &str) -> Result<(), String> {
    let entry = LedgerEntry {
        id: String::new(),
        kind: "push_result".into(),
        timestamp: paths::now_iso(),
        project: project.to_string(),
        agent: "Log Trace".into(),
        summary: format!("受控推送到 {remote}"),
        version_tag: hash.to_string(),
        source: "workbench".into(),
        ..Default::default()
    };
    append_entry(&entry).map(|_| ())
}

pub fn load_config() -> Config {
    match fs::read_to_string(paths::config_file()) {
        Ok(content) => match serde_json::from_str(&content) {
            Ok(config) => config,
            Err(_) => {
                // Keep the broken file so a manual edit typo does not silently
                // erase the user's thresholds/backup settings.
                let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
                let _ = fs::rename(
                    paths::config_file(),
                    paths::config_file().with_extension(format!("broken-{stamp}")),
                );
                Config::default()
            }
        },
        Err(_) => {
            let cfg = Config::default();
            if let Ok(json) = serde_json::to_string_pretty(&cfg) {
                let _ = fs::write(paths::config_file(), json);
            }
            cfg
        }
    }
}

pub fn load_proposal_states() -> HashMap<String, ProposalState> {
    fs::read_to_string(paths::proposal_state_file())
        .ok()
        .and_then(|c| serde_json::from_str(&c).ok())
        .unwrap_or_default()
}

pub fn save_proposal_states(states: &HashMap<String, ProposalState>) -> Result<(), String> {
    let json = serde_json::to_string_pretty(states).map_err(|e| e.to_string())?;
    fs::write(paths::proposal_state_file(), json).map_err(|e| format!("保存审批状态失败：{e}"))
}

pub fn set_proposal_state(id: &str, state: ProposalState) -> Result<(), String> {
    let mut states = load_proposal_states();
    states.insert(id.to_string(), state);
    save_proposal_states(&states)
}

pub fn threshold_decision(lines: i64, files: i64, config: &Config) -> &'static str {
    if lines > config.split_above_lines || files > config.split_above_files {
        "block"
    } else if lines <= config.auto_allow_max_lines && files <= config.auto_allow_max_files {
        "auto"
    } else {
        "confirm"
    }
}

pub fn build_proposals(projects: &[Project], entries: &[LedgerEntry], config: &Config) -> Vec<ProposalView> {
    let states = load_proposal_states();
    let mut out = Vec::new();
    for entry in entries
        .iter()
        .filter(|e| e.kind == "commit_proposal" && e.trusted())
    {
        let id = format!("prop-{}", entry.id);
        let project_path = if entry.project.trim().is_empty() {
            String::new()
        } else {
            projects
                .iter()
                .find(|p| {
                    p.name == entry.project
                        || std::path::Path::new(&p.path)
                            .file_name()
                            .map(|name| name.to_string_lossy() == entry.project)
                            .unwrap_or(false)
                })
                .map(|p| p.path.clone())
                .unwrap_or_default()
        };
        let scale = entry.change_scale.clone().unwrap_or_default();
        let files = if scale.files > 0 {
            scale.files
        } else {
            entry.files_touched.len() as i64
        };
        let mut decision = threshold_decision(scale.lines, files, config).to_string();
        if entry.change_scale.is_none() {
            decision = "confirm".into();
        }
        let state = states.get(&id).cloned().unwrap_or(ProposalState {
            status: "pending".into(),
            ..Default::default()
        });
        out.push(ProposalView {
            id,
            project: entry.project.clone(),
            project_path,
            message: if entry.message.is_empty() {
                entry.summary.clone()
            } else {
                entry.message.clone()
            },
            summary: entry.summary.clone(),
            source_agent: entry.agent.clone(),
            created_at: entry.timestamp.clone(),
            lines: scale.lines,
            files,
            decision,
            status: if state.status.is_empty() {
                "pending".into()
            } else {
                state.status
            },
            commit_hash: state.commit_hash,
            file_list: entry.files_touched.clone(),
            note: state.note,
        });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_lines_keep_stable_occurrence_ids() {
        let mut first = HashMap::new();
        let a = derived_id_for("same", &mut first);
        let b = derived_id_for("same", &mut first);
        assert_ne!(a, b);
        assert_ne!(a, derived_id_for("other", &mut first));
        let mut second = HashMap::new();
        assert_eq!(a, derived_id_for("same", &mut second));
        assert_eq!(b, derived_id_for("same", &mut second));
    }
}
