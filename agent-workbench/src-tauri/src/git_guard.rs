use crate::ledger;
use crate::models::{
    ActionResult, ChangeScale, Config, GitCommit, LedgerEntry, Project, ProposalView, ProposalState,
};
use crate::paths;
use std::collections::{HashMap, HashSet};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Default)]
pub struct GitMeta {
    pub is_git: bool,
    pub branch: String,
    pub head: String,
    pub dirty: bool,
    pub remote: String,
    pub git_dir: String,
    at: Option<Instant>,
}

fn meta_cache() -> &'static Mutex<HashMap<String, GitMeta>> {
    static CACHE: OnceLock<Mutex<HashMap<String, GitMeta>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn git(project: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(project).args(args);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd.output().map_err(|e| format!("无法调用 git：{e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            "git 命令执行失败".to_string()
        } else {
            err
        })
    }
}

fn git_meta_uncached(project: &str) -> GitMeta {
    let Ok(inside) = git(project, &["rev-parse", "--is-inside-work-tree"]) else {
        return GitMeta::default();
    };
    if inside != "true" {
        return GitMeta::default();
    }
    let status = git(
        project,
        &["status", "--porcelain=v1", "--branch", "--untracked-files=no"],
    )
    .unwrap_or_default();
    let mut lines = status.lines();
    let head = lines.next().unwrap_or("");
    let branch = if let Some((left, _)) = head.trim_start_matches("## ").split_once("...") {
        left.to_string()
    } else if let Some(rest) = head.trim_start_matches("## ").split_once("No commits yet on ") {
        rest.1.trim().to_string()
    } else {
        head.trim_start_matches("## ")
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_string()
    };
    let dirty = lines.any(|l| !l.trim().is_empty());
    let git_dir = git(project, &["rev-parse", "--absolute-git-dir"]).unwrap_or_default();
    let remote = git(project, &["remote"])
        .ok()
        .and_then(|remotes| remotes.lines().next().map(|r| r.to_string()))
        .and_then(|name| git(project, &["remote", "get-url", &name]).ok())
        .unwrap_or_default();
    GitMeta {
        is_git: true,
        branch,
        head: git(project, &["rev-parse", "--short", "HEAD"]).unwrap_or_default(),
        dirty,
        remote,
        git_dir,
        at: Some(Instant::now()),
    }
}

pub fn git_meta(project: &str) -> GitMeta {
    if let Ok(cache) = meta_cache().lock() {
        if let Some(meta) = cache.get(project) {
            if meta.at.map(|t| t.elapsed() < Duration::from_secs(60)).unwrap_or(false) {
                return meta.clone();
            }
        }
    }
    let mut meta = git_meta_uncached(project);
    if meta.at.is_none() {
        // Cache negative results too; otherwise every snapshot re-spawns git
        // for non-repository directories.
        meta.at = Some(Instant::now());
    }
    if let Ok(mut cache) = meta_cache().lock() {
        cache.insert(project.to_string(), meta.clone());
    }
    meta
}

pub fn invalidate_git_meta(project: &str) {
    if let Ok(mut cache) = meta_cache().lock() {
        cache.remove(project);
    }
}

pub fn is_git(project: &str) -> bool {
    git_meta(project).is_git
}

pub fn branch(project: &str) -> String {
    git_meta(project).branch
}

pub fn head_short(project: &str) -> String {
    let meta = git_meta(project);
    if !meta.head.is_empty() {
        return meta.head;
    }
    git(project, &["rev-parse", "--short", "HEAD"]).unwrap_or_default()
}

pub fn remote_url(project: &str) -> String {
    git_meta(project).remote
}

pub fn is_dirty(project: &str) -> bool {
    git_meta(project).dirty
}

pub fn staged_scale(project: &str) -> ChangeScale {
    let mut scale = ChangeScale::default();
    let Ok(output) = git(project, &["diff", "--cached", "--numstat"]) else {
        return scale;
    };
    for line in output.lines() {
        let mut parts = line.split('\t');
        let added = parts.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        let deleted = parts.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        if parts.next().is_some() {
            scale.lines += added + deleted;
            scale.files += 1;
        }
    }
    scale
}

pub fn staged_files(project: &str) -> Vec<String> {
    git(project, &["diff", "--cached", "--name-only"])
        .map(|s| {
            s.lines()
                .filter(|l| !l.trim().is_empty())
                .map(|l| l.to_string())
                .collect()
        })
        .unwrap_or_default()
}

pub fn staged_diff(project: &str) -> String {
    git(project, &["diff", "--cached", "--no-color", "--unified=0"]).unwrap_or_default()
}

pub fn unstaged_scale(project: &str) -> ChangeScale {
    let mut scale = ChangeScale::default();
    let Ok(output) = git(project, &["diff", "--numstat"]) else {
        return scale;
    };
    for line in output.lines() {
        let mut parts = line.split('\t');
        let added = parts.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        let deleted = parts.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        if parts.next().is_some() {
            scale.lines += added + deleted;
            scale.files += 1;
        }
    }
    scale
}

pub fn unstaged_files(project: &str) -> Vec<String> {
    git(project, &["diff", "--name-only"])
        .map(|s| s.lines().filter(|l| !l.trim().is_empty()).map(|l| l.to_string()).collect())
        .unwrap_or_default()
}

pub fn unstaged_diff(project: &str) -> String {
    git(project, &["diff", "--no-color", "--unified=0"]).unwrap_or_default()
}

pub fn untracked_files(project: &str) -> Vec<String> {
    git(project, &["ls-files", "--others", "--exclude-standard"])
        .map(|s| s.lines().filter(|l| !l.trim().is_empty()).map(|l| l.to_string()).collect())
        .unwrap_or_default()
}

pub fn recent_commits(project: &str, limit: usize) -> Vec<GitCommit> {
    let n = format!("-{limit}");
    let Ok(output) = git(
        project,
        &["log", &n, "--date=iso", "--pretty=format:%H|%h|%an|%ad|%s"],
    ) else {
        return Vec::new();
    };
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(5, '|');
            Some(GitCommit {
                hash: parts.next()?.to_string(),
                short: parts.next()?.to_string(),
                author: parts.next()?.to_string(),
                date: parts.next()?.to_string(),
                subject: parts.next()?.to_string(),
            })
        })
        .collect()
}

/// Import existing Git commits into the ledger as progress nodes (idempotent by short hash).
pub fn import_git_history(project: &Project, limit: usize) -> Result<usize, String> {
    if !is_git(&project.path) {
        return Err("该项目不是 Git 仓库。".into());
    }
    let limit = limit.clamp(1, 500);
    let output = git(
        &project.path,
        &[
            "log",
            &format!("-{limit}"),
            "--date=iso-strict",
            "--pretty=format:%h%x1f%an%x1f%ad%x1f%s",
        ],
    )?;

    let existing: HashSet<String> = ledger::load_entries()
        .into_iter()
        .filter(|e| e.project == project.name)
        .map(|e| e.version_tag)
        .filter(|v| !v.is_empty())
        .collect();

    let mut imported = 0usize;
    for line in output.lines() {
        let mut parts = line.splitn(4, '\x1f');
        let short = parts.next().unwrap_or("").trim().to_string();
        let author = parts.next().unwrap_or("").to_string();
        let date = parts.next().unwrap_or("").to_string();
        let subject = parts.next().unwrap_or("").to_string();
        if short.is_empty() || existing.contains(&short) {
            continue;
        }
        let stat = git(
            &project.path,
            &["show", "--numstat", "--format=", &short],
        )
        .unwrap_or_default();
        let mut scale = ChangeScale::default();
        let mut files: Vec<String> = Vec::new();
        for row in stat.lines() {
            let mut cols = row.split('\t');
            let added = cols.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
            let deleted = cols.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
            if let Some(file) = cols.next() {
                scale.lines += added + deleted;
                scale.files += 1;
                if files.len() < 50 {
                    files.push(file.to_string());
                }
            }
        }
        let entry = LedgerEntry {
            id: String::new(),
            kind: "git_commit".into(),
            timestamp: date,
            project: project.name.clone(),
            agent: if author.is_empty() {
                "Git".into()
            } else {
                author
            },
            summary: subject,
            version_tag: short,
            files_touched: files,
            change_scale: Some(scale),
            source: "git-history".into(),
            ..Default::default()
        };
        ledger::append_entry(&entry)?;
        imported += 1;
    }
    Ok(imported)
}

fn commits_last_hour() -> usize {
    let now = chrono::Local::now();
    ledger::load_entries()
        .iter()
        .filter(|e| e.kind == "commit_result")
        .filter(|e| {
            chrono::DateTime::parse_from_rfc3339(&e.timestamp)
                .map(|t| {
                    let t = t.with_timezone(&chrono::Local);
                    now.signed_duration_since(t).num_minutes() < 60
                })
                .unwrap_or(false)
        })
        .count()
}

pub fn execute_proposal(
    project: &Project,
    proposal: &ProposalView,
    config: &Config,
    message_override: Option<String>,
    automatic: bool,
) -> Result<ActionResult, String> {
    if proposal.decision == "block" {
        return Err(format!(
            "变更规模超出阈值（{} 行 / {} 文件），已被阈值引擎阻断。请拆分后重新提交建议。",
            proposal.lines, proposal.files
        ));
    }
    if !is_git(&project.path) {
        return Err("该项目不是 Git 仓库，无法执行提交。".into());
    }
    if commits_last_hour() >= config.max_commits_per_hour as usize {
        return Err(format!(
            "已触发频率上限（每小时最多 {} 次提交），请稍后再试。",
            config.max_commits_per_hour
        ));
    }

    // Refuse to mix in changes the user already staged for something else.
    let before_staged = staged_files(&project.path);
    if !before_staged.is_empty() {
        return Err(
            "暂存区已有其他改动。请先提交或取消暂存，再审批这条建议，避免把无关文件混进提交。"
                .into(),
        );
    }
    let base = std::path::Path::new(&project.path);
    let mut scoped: Vec<&str> = Vec::new();
    for raw in &proposal.file_list {
        let relative = raw.trim().replace('/', std::path::MAIN_SEPARATOR_STR);
        if relative.is_empty() || relative.starts_with('-') {
            return Err(format!("提交建议包含非法路径：{raw}"));
        }
        let target = base.join(&relative);
        let canonical_base = std::fs::canonicalize(base).unwrap_or_else(|_| base.to_path_buf());
        let canonical_target = match std::fs::canonicalize(&target) {
            Ok(path) => path,
            // Deleted files cannot be canonicalized; validate their parent.
            Err(_) => {
                let parent = target.parent().unwrap_or(base);
                let name = target.file_name().map(|n| n.to_owned());
                match (std::fs::canonicalize(parent), name) {
                    (Ok(parent), Some(name)) => parent.join(name),
                    _ => target.clone(),
                }
            }
        };
        if !canonical_target.starts_with(&canonical_base) {
            return Err(format!("提交建议路径越出项目目录：{raw}"));
        }
        scoped.push(raw.trim());
    }
    if scoped.is_empty() {
        return Err("提交建议没有文件列表，已拒绝暂存（不会退回 git add -A）。".into());
    }
    let mut args: Vec<&str> = vec!["add", "-A", "--"];
    args.extend(scoped.iter().copied());
    git(&project.path, &args).map_err(|e| format!("暂存变更失败：{e}"))?;
    let files = staged_files(&project.path);
    if files.is_empty() {
        return Err("暂存区没有可提交的变更。".into());
    }
    let scale = staged_scale(&project.path);
    let actual = ledger::threshold_decision(scale.lines, scale.files, config);
    if actual == "block" {
        let _ = git(&project.path, &["reset", "-q"]);
        return Err(format!(
            "实际暂存规模 {} 行 / {} 文件，超过拆分阈值（{} 行 / {} 文件），已阻断。",
            scale.lines, scale.files, config.split_above_lines, config.split_above_files
        ));
    }
    if automatic && actual != "auto" {
        let _ = git(&project.path, &["reset", "-q"]);
        let note = format!(
            "实际规模 {} 行 / {} 文件，超出自动阈值，已转为人工确认",
            scale.lines, scale.files
        );
        let _ = ledger::set_proposal_state(
            &proposal.id,
            ProposalState {
                status: "pending".into(),
                note: note.clone(),
                ..Default::default()
            },
        );
        return Err(note);
    }

    let report = crate::security::scan_staged(&project.path, &project.name);
    if !report.clean {
        let rules: Vec<String> = report
            .hits
            .iter()
            .take(5)
            .map(|h| format!("{}:{} {}", h.file, h.line, h.rule))
            .collect();
        let detail = format!("提交前敏感扫描命中 {} 处：{}", report.hits.len(), rules.join("；"));
        let _ = ledger::append_security_event(&project.name, "提交被安全扫描阻断", &detail);
        let _ = ledger::set_proposal_state(
            &proposal.id,
            ProposalState {
                status: "pending".into(),
                decided_at: paths::now_iso(),
                commit_hash: String::new(),
                note: detail.clone(),
            },
        );
        return Err(detail);
    }

    let message = message_override
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| proposal.message.clone());
    let message = if message.trim().is_empty() {
        "chore: agent ledger checkpoint".to_string()
    } else {
        message
    };

    git(&project.path, &["commit", "-m", &message]).map_err(|e| format!("提交失败：{e}"))?;
    invalidate_git_meta(&project.path);
    let hash = head_short(&project.path);
    let _ = ledger::append_commit_result(&project.name, &message, &hash, &scale, &files);
    let _ = ledger::set_proposal_state(
        &proposal.id,
        ProposalState {
            status: "executed".into(),
            decided_at: paths::now_iso(),
            commit_hash: hash.clone(),
            note: format!("已提交 {} 行 / {} 文件", scale.lines, scale.files),
        },
    );
    Ok(ActionResult {
        ok: true,
        message: format!("已受控提交 {hash}（{} 行 / {} 文件）", scale.lines, scale.files),
        commit_hash: hash,
    })
}

pub fn push_project(project: &Project) -> Result<ActionResult, String> {
    if !is_git(&project.path) {
        return Err("该项目不是 Git 仓库。".into());
    }
    let remote = remote_url(&project.path);
    if remote.is_empty() {
        return Err("该项目没有配置 Git remote，无法推送。".into());
    }
    let report = crate::security::scan_push_range(&project.path, &project.name);
    if !report.clean {
        let detail = format!(
            "推送前扫描命中 {} 处敏感内容：{}",
            report.hits.len(),
            report
                .hits
                .iter()
                .take(3)
                .map(|h| format!("{}:{} {}", h.file, h.line, h.rule))
                .collect::<Vec<_>>()
                .join("；")
        );
        let _ = ledger::append_security_event(&project.name, "推送被安全扫描阻断", &detail);
        return Err(detail);
    }

    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(&project.path);
    let has_upstream = git(&project.path, &["rev-parse", "--abbrev-ref", "--symbolic", "@{u}"])
        .map(|s| !s.is_empty())
        .unwrap_or(false);
    if has_upstream {
        cmd.arg("push");
    } else {
        let branch = branch(&project.path);
        if branch.is_empty() {
            return Err("无法确定当前分支，推送失败。".into());
        }
        cmd.args(["push", "-u", "origin", &branch]);
    }
    cmd.env("LOGTRACE_ALLOW_PUSH", "1");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd.output().map_err(|e| format!("无法调用 git：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "git push 执行失败".to_string()
        } else {
            err
        });
    }
    let hash = head_short(&project.path);
    let _ = ledger::append_push_result(&project.name, &remote, &hash);
    invalidate_git_meta(&project.path);
    Ok(ActionResult {
        ok: true,
        message: format!("已受控推送到 {remote}（{hash}）"),
        commit_hash: hash,
    })
}
