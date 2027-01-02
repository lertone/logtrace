use crate::git_guard;
use crate::models::{
    Config, GuardResult, HookInstallResult, Project, ScanHit, ScanReport,
};
use crate::paths;
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const PATTERNS: &[(&str, &str)] = &[
    (
        "private-key",
        r"-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY-----",
    ),
    ("aws-access-key", r"\bAKIA[0-9A-Z]{16}\b"),
    ("github-token", r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"),
    ("github-pat", r"\bgithub_pat_[A-Za-z0-9_]{22,}\b"),
    ("anthropic-key", r"\bsk-ant-[A-Za-z0-9_-]{20,}\b"),
    ("openai-key", r"\bsk-[A-Za-z0-9]{20,}\b"),
    ("google-api-key", r"\bAIza[0-9A-Za-z_-]{35}\b"),
    ("slack-token", r"\bxox[baprs]-[0-9A-Za-z-]{10,}\b"),
    ("stripe-key", r"\bsk_live_[0-9A-Za-z]{10,}\b"),
    (
        "generic-secret",
        r#"(?i)(api[_-]?key|secret|token|password|passwd|access[_-]?key)\s*[:=]\s*["'][A-Za-z0-9_\-./+=]{16,}["']"#,
    ),
];

fn is_sensitive_file(name: &str) -> bool {
    let lower = name.to_lowercase();
    let base = lower
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(lower.as_str())
        .to_string();
    if matches!(
        base.as_str(),
        ".env.example" | ".env.sample" | ".env.template" | ".env.local.example"
    ) {
        return false;
    }
    base == ".env"
        || base.starts_with(".env.")
        || base.ends_with(".pem")
        || base.ends_with(".key")
        || base.ends_with(".p12")
        || base.ends_with(".pfx")
        || base.ends_with(".keystore")
        || base == "id_rsa"
        || base == "id_ed25519"
}

fn mask(preview: &str) -> String {
    if preview.chars().count() <= 96 {
        preview.to_string()
    } else {
        let cut: String = preview.chars().take(96).collect();
        format!("{cut}…")
    }
}

/// Compiled once: scanning diffs calls `scan_line` for every added line, and
/// compiling ten regexes per line dominated large scans.
fn compiled_patterns() -> &'static [(&'static str, Regex)] {
    static REGEXES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    REGEXES.get_or_init(|| {
        PATTERNS
            .iter()
            .filter_map(|(rule, pattern)| Regex::new(pattern).ok().map(|re| (*rule, re)))
            .collect()
    })
}

pub fn scan_line(line: &str) -> Option<(&'static str, String)> {
    for (rule, re) in compiled_patterns() {
        if let Some(m) = re.find(line) {
            let matched = m.as_str();
            let head: String = matched.chars().take(6).collect();
            let safe = format!("{head}{}", "*".repeat(matched.chars().count().saturating_sub(6).min(24)));
            let preview = line.replace(matched, &safe);
            return Some((rule, mask(&preview)));
        }
    }
    None
}

pub fn scan_diff(diff: &str) -> Vec<ScanHit> {
    let mut hits = Vec::new();
    let mut file = String::new();
    let mut new_line = 0usize;
    for raw in diff.lines() {
        if let Some(rest) = raw.strip_prefix("+++ ") {
            let name = rest.trim();
            file = name.strip_prefix("b/").unwrap_or(name).to_string();
            new_line = 0;
            continue;
        }
        if raw.starts_with("@@") {
            if let Some(plus) = raw.split_whitespace().find(|s| s.starts_with('+')) {
                let start = plus
                    .trim_start_matches('+')
                    .split(',')
                    .next()
                    .unwrap_or("0");
                new_line = start.parse::<usize>().unwrap_or(0).saturating_sub(1);
            }
            continue;
        }
        if raw.starts_with('+') && !raw.starts_with("+++") {
            new_line += 1;
            if let Some((rule, preview)) = scan_line(&raw[1..]) {
                hits.push(ScanHit {
                    file: file.clone(),
                    line: new_line,
                    rule: rule.to_string(),
                    preview,
                });
            }
        } else if raw.starts_with(' ') {
            new_line += 1;
        }
    }
    hits
}

pub fn scan_staged(project_path: &str, project_name: &str) -> ScanReport {
    let diff = git_guard::staged_diff(project_path);
    let mut hits = scan_diff(&diff);
    let files = git_guard::staged_files(project_path);
    for f in &files {
        if is_sensitive_file(f) {
            hits.push(ScanHit {
                file: f.clone(),
                line: 0,
                rule: "sensitive-file".into(),
                preview: format!("敏感文件：{f}"),
            });
        }
    }
    let scale = git_guard::staged_scale(project_path);
    ScanReport {
        project: project_name.to_string(),
        files: scale.files,
        lines: scale.lines,
        clean: hits.is_empty(),
        hits,
        scanned_at: paths::now_iso(),
    }
}

/// Scan everything that would be committed: staged changes, or unstaged + untracked
/// when nothing is staged yet.
pub fn scan_pending(project_path: &str, project_name: &str) -> ScanReport {
    let staged = git_guard::staged_files(project_path);
    if !staged.is_empty() {
        return scan_staged(project_path, project_name);
    }
    let diff = git_guard::unstaged_diff(project_path);
    let mut hits = scan_diff(&diff);
    let mut files = git_guard::unstaged_files(project_path);
    let mut lines = git_guard::unstaged_scale(project_path).lines;
    let untracked = git_guard::untracked_files(project_path);
    for rel in &untracked {
        files.push(rel.clone());
        let full = Path::new(project_path).join(rel);
        if full.is_file() {
            if let Ok(content) = fs::read_to_string(&full) {
                if content.len() <= 512 * 1024 {
                    for (idx, line) in content.lines().enumerate() {
                        lines += 1;
                        if let Some((rule, preview)) = scan_line(line) {
                            hits.push(ScanHit {
                                file: rel.clone(),
                                line: idx + 1,
                                rule: rule.to_string(),
                                preview,
                            });
                        }
                    }
                }
            }
        }
    }
    for f in &files {
        if is_sensitive_file(f) {
            hits.push(ScanHit {
                file: f.clone(),
                line: 0,
                rule: "sensitive-file".into(),
                preview: format!("敏感文件：{f}"),
            });
        }
    }
    ScanReport {
        project: project_name.to_string(),
        files: files.len() as i64,
        lines,
        clean: hits.is_empty(),
        hits,
        scanned_at: paths::now_iso(),
    }
}

/// Scan commits that would be pushed (upstream range, or last 20 commits when no upstream).
pub fn scan_push_range(project_path: &str, project_name: &str) -> ScanReport {
    let has_upstream = git_guard::git(
        project_path,
        &["rev-parse", "--abbrev-ref", "--symbolic", "@{u}"],
    )
    .map(|s| !s.is_empty())
    .unwrap_or(false);

    let (diff, files) = if has_upstream {
        (
            git_guard::git(
                project_path,
                &["diff", "@{u}..HEAD", "--no-color", "--unified=0"],
            )
            .unwrap_or_default(),
            git_guard::git(project_path, &["diff", "--name-only", "@{u}..HEAD"])
                .map(|s| s.lines().filter(|l| !l.trim().is_empty()).map(|l| l.to_string()).collect::<Vec<_>>())
                .unwrap_or_default(),
        )
    } else {
        (
            git_guard::git(
                project_path,
                &["log", "-p", "-n", "20", "--no-color", "--unified=0"],
            )
            .unwrap_or_default(),
            git_guard::git(
                project_path,
                &["log", "--name-only", "-n", "20", "--pretty=format:"],
            )
            .map(|s| s.lines().filter(|l| !l.trim().is_empty()).map(|l| l.to_string()).collect::<Vec<_>>())
            .unwrap_or_default(),
        )
    };

    let mut hits = scan_diff(&diff);
    let mut unique: Vec<String> = Vec::new();
    for f in files {
        if !unique.iter().any(|u| u.eq_ignore_ascii_case(&f)) {
            unique.push(f);
        }
    }
    for f in &unique {
        if is_sensitive_file(f) {
            hits.push(ScanHit {
                file: f.clone(),
                line: 0,
                rule: "sensitive-file".into(),
                preview: format!("敏感文件：{f}"),
            });
        }
    }
    let lines = diff
        .lines()
        .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        .count() as i64;
    ScanReport {
        project: project_name.to_string(),
        files: unique.len() as i64,
        lines,
        clean: hits.is_empty(),
        hits,
        scanned_at: paths::now_iso(),
    }
}

fn hook_script(config: &Config) -> String {
    format!(
        r#"#!/bin/sh
# >>> agent-ledger guard v1 >>>
# Installed by Log Trace. Do not edit this block manually.
MAX_LINES={max_lines}
MAX_FILES={max_files}
BACKUP="$(git rev-parse --git-path hooks/pre-commit.agentledger-backup 2>/dev/null)"
# 依赖锁文件由包管理器生成，行数天然巨大，不参与 diff budget；
# 它们仍会经过下面的敏感文件/密钥扫描。
BUDGET='. :(exclude)*package-lock.json :(exclude)*pnpm-lock.yaml :(exclude)*yarn.lock :(exclude)*Cargo.lock :(exclude)*npm-shrinkwrap.json'

FILES_CHANGED=$(git diff --cached --name-only -- $BUDGET | wc -l | tr -d ' ')
STAT=$(git diff --cached --shortstat -- $BUDGET)
INSERTIONS=$(printf '%s' "$STAT" | sed -n 's/.* \([0-9][0-9]*\) insertion.*/\1/p')
DELETIONS=$(printf '%s' "$STAT" | sed -n 's/.* \([0-9][0-9]*\) deletion.*/\1/p')
CHANGED_LINES=$(( ${{INSERTIONS:-0}} + ${{DELETIONS:-0}} ))

if [ "$CHANGED_LINES" -gt "$MAX_LINES" ] || [ "$FILES_CHANGED" -gt "$MAX_FILES" ]; then
  echo "" >&2
  echo "[Log Trace] 提交被阻断：规模超出 diff budget（${{CHANGED_LINES}} 行 / ${{FILES_CHANGED}} 文件，阈值 ${{MAX_LINES}} 行 / ${{MAX_FILES}} 文件）。" >&2
  echo "[Log Trace] 请拆分为单一意图的小提交后重试。" >&2
  exit 1
fi

FILES_LIST="${{TMPDIR:-/tmp}}/logtrace-staged.$$"
git diff --cached --name-only > "$FILES_LIST"
while IFS= read -r f; do
  [ -z "$f" ] && continue
  base=$(basename "$f" | tr 'A-Z' 'a-z')
  case "$base" in
    .env.example|.env.sample|.env.template) ;;
    .env|.env.*|*.pem|*.key|*.p12|*.pfx|*.keystore|id_rsa|id_ed25519)
      echo "" >&2
      echo "[Log Trace] 提交被阻断：检测到敏感文件 $f。请移出暂存区或加入 .gitignore。" >&2
      rm -f "$FILES_LIST"
      exit 1
      ;;
  esac
done < "$FILES_LIST"
rm -f "$FILES_LIST"

ADDED=$(git diff --cached --unified=0 --no-color | grep '^+' | grep -v '^+++')
if printf '%s' "$ADDED" | grep -Eq 'BEGIN (RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY|AKIA[0-9A-Z]{{16}}|gh[pousr]_[A-Za-z0-9]{{36,}}|github_pat_[A-Za-z0-9_]{{22,}}|sk-ant-[A-Za-z0-9_-]{{20,}}|sk-[A-Za-z0-9]{{20,}}|AIza[0-9A-Za-z_-]{{35}}|xox[baprs]-[0-9A-Za-z-]{{10,}}|sk_live_[0-9A-Za-z]{{10,}}'; then
  echo "" >&2
  echo "[Log Trace] 提交被阻断：暂存内容疑似包含密钥 / Token。请清理后再提交。" >&2
  exit 1
fi

if [ -f "$BACKUP" ]; then
  if [ -x "$BACKUP" ]; then "$BACKUP" "$@" || exit $?; else sh "$BACKUP" "$@" || exit $?; fi
fi
exit 0
# <<< agent-ledger guard v1 <<<
"#,
        max_lines = config.split_above_lines,
        max_files = config.split_above_files,
    )
}

pub fn install_precommit_hook(project: &Project) -> Result<GuardResult, String> {
    // 用户手动关过守卫：任何「自动安装」都不能覆盖这个选择。显式安装命令会
    // 先清掉标记再调用，因此这里直接拒绝是安全的。
    if project.guard_disabled {
        return Ok(GuardResult {
            project: project.name.clone(),
            hook_path: String::new(),
            action: "disabled".into(),
            message: "该项目已关闭 Git 守卫，未自动安装".into(),
        });
    }
    if !git_guard::is_git(&project.path) {
        return Err("该项目不是 Git 仓库，无法安装 Git 守卫。".into());
    }
    let git_dir = git_guard::git(&project.path, &["rev-parse", "--absolute-git-dir"])?;
    let hooks_dir = Path::new(git_dir.trim()).join("hooks");
    fs::create_dir_all(&hooks_dir).map_err(|e| format!("创建 hooks 目录失败：{e}"))?;
    let hook_path = hooks_dir.join("pre-commit");
    let backup_path = hooks_dir.join("pre-commit.agentledger-backup");

    let mut action = "installed";
    if hook_path.exists() {
        let existing = fs::read_to_string(&hook_path).unwrap_or_default();
        if existing.contains("agent-ledger guard") {
            action = "updated";
        } else {
            if !backup_path.exists() {
                fs::copy(&hook_path, &backup_path)
                    .map_err(|e| format!("备份已有 hook 失败：{e}"))?;
            }
            action = "chained";
        }
    }

    fs::write(&hook_path, hook_script(&crate::ledger::load_config()))
        .map_err(|e| format!("写入 pre-commit 失败：{e}"))?;
    crate::platform::make_executable(&hook_path);

    // pre-push guard: deterministic for every agent / terminal, not only Claude.
    let push_path = hooks_dir.join("pre-push");
    let push_backup = hooks_dir.join("pre-push.agentledger-backup");
    if push_path.exists() {
        let existing = fs::read_to_string(&push_path).unwrap_or_default();
        if !existing.contains("agent-ledger push guard") && !push_backup.exists() {
            let _ = fs::copy(&push_path, &push_backup);
        }
    }
    fs::write(&push_path, push_hook_script(crate::ledger::load_config().block_push))
        .map_err(|e| format!("写入 pre-push 失败：{e}"))?;
    crate::platform::make_executable(&push_path);

    let message = match action {
        "chained" => "已安装 pre-commit + pre-push 守卫，并保留原有 pre-commit（链式调用）".to_string(),
        "updated" => "已更新 pre-commit + pre-push 守卫；其他 Agent 与终端同样受推送拦截".to_string(),
        _ => "已安装 pre-commit + pre-push 守卫；所有 Agent 的提交与推送都会经过检查".to_string(),
    };
    Ok(GuardResult {
        project: project.name.clone(),
        hook_path: hook_path.to_string_lossy().into_owned(),
        action: action.to_string(),
        message,
    })
}

/// 钩子必须读配置而不是只看环境变量：设置页改了「推送拦截策略」之后，
/// 已经装好的 pre-push 如果不重写，就仍然按旧开关拦截（用户改完配置
/// 依然推不上去）。这里把配置值写死进脚本，改配置时重装即可生效。
fn push_hook_script(block_push: bool) -> String {
    format!(
        r#"#!/bin/sh
# >>> agent-ledger push guard v1 >>>
# Installed by Log Trace. Do not edit this block manually.
# BLOCK_PUSH=1 表示只允许工作台受控推送；=0 表示放行所有推送。
BLOCK_PUSH={block}
if [ "$BLOCK_PUSH" = "1" ] && [ "$LOGTRACE_ALLOW_PUSH" != "1" ]; then
  echo "" >&2
  echo "[Log Trace] push 被阻断：请在工作台的「项目与注入」中使用受控推送。" >&2
  echo "[Log Trace] 该守卫对所有 Agent、IDE 和终端一致生效。" >&2
  exit 1
fi
BACKUP="$(git rev-parse --git-path hooks/pre-push.agentledger-backup 2>/dev/null)"
if [ -f "$BACKUP" ]; then
  if [ -x "$BACKUP" ]; then "$BACKUP" "$@" || exit $?; else sh "$BACKUP" "$@" || exit $?; fi
fi
exit 0
# <<< agent-ledger push guard v1 <<<
"#,
        block = if block_push { 1 } else { 0 }
    )
}

const BASH_GUARD: &str = r#"# Log Trace PreToolUse guard (Bash)
$ErrorActionPreference = "SilentlyContinue"
$raw = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
try { $payload = $raw | ConvertFrom-Json } catch { exit 0 }
$cmd = [string]$payload.tool_input.command
if ([string]::IsNullOrWhiteSpace($cmd)) { exit 0 }

function Deny($reason) {
  $out = @{ hookSpecificOutput = @{ hookEventName = "PreToolUse"; permissionDecision = "deny"; permissionDecisionReason = $reason } }
  $out | ConvertTo-Json -Compress -Depth 5
  exit 0
}

$rules = @(
  @{ p = '(?i)\bgit\s+push\b'; r = 'git push 必须经 Log Trace 审批闸门执行。' },
  @{ p = '(?i)\bgit\s+reset\s+--hard\b'; r = 'git reset --hard 会丢弃工作区变更，已被阻断。' },
  @{ p = '(?i)\bgit\s+clean\s+-[a-z]*f'; r = 'git clean -f 会删除未跟踪文件，已被阻断。' },
  @{ p = '(?i)\bgit\s+commit\s+-[a-z]*a[a-z]*\b'; r = '提交必须经 Log Trace 阈值引擎与审批闸门。' },
  @{ p = '(?i)\bgit\s+filter-branch\b'; r = '禁止改写 Git 历史。' }
)
foreach ($rule in $rules) {
  if ($cmd -match $rule.p) { Deny "Log Trace 守卫：$($rule.r)" }
}
exit 0
"#;

const WRITE_GUARD: &str = r#"# Log Trace PreToolUse guard (Write/Edit)
$ErrorActionPreference = "SilentlyContinue"
$raw = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
try { $payload = $raw | ConvertFrom-Json } catch { exit 0 }
$path = [string]$payload.tool_input.file_path
if ([string]::IsNullOrWhiteSpace($path)) { exit 0 }

function Deny($reason) {
  $out = @{ hookSpecificOutput = @{ hookEventName = "PreToolUse"; permissionDecision = "deny"; permissionDecisionReason = $reason } }
  $out | ConvertTo-Json -Compress -Depth 5
  exit 0
}

$target = [System.IO.Path]::GetFullPath($path).ToLowerInvariant()
$ledgerHome = (Join-Path $env:USERPROFILE ".agent-ledger").ToLowerInvariant()
$temp = [System.IO.Path]::GetTempPath().ToLowerInvariant()
$sep = [System.IO.Path]::DirectorySeparatorChar

if ($target.StartsWith($ledgerHome) -or $target.StartsWith($temp)) { exit 0 }

$projects = @()
try { $projects = Get-Content (Join-Path $env:USERPROFILE ".agent-ledger\projects.json") -Raw | ConvertFrom-Json } catch { }
foreach ($p in $projects) {
  $root = ([string]$p.path).ToLowerInvariant()
  if ($target.StartsWith($root + $sep) -or $target -eq $root) { exit 0 }
}

Deny "Log Trace 守卫：写入目标不在已登记的项目白名单内（$path）。请先在 Log Trace 中登记该项目。"
"#;

pub fn install_claude_hooks() -> Result<HookInstallResult, String> {
    let claude_dir = paths::home().join(".claude");
    if !claude_dir.exists() {
        return Err("未检测到 Claude Code（~/.claude 不存在）。".into());
    }
    fs::create_dir_all(paths::hooks_dir()).map_err(|e| format!("创建 hooks 目录失败：{e}"))?;
    let bash_script = paths::hooks_dir().join("claude_bash_guard.ps1");
    let write_script = paths::hooks_dir().join("claude_write_guard.ps1");
    crate::platform::write_script(&bash_script, BASH_GUARD)
        .map_err(|e| format!("写入守卫脚本失败：{e}"))?;
    crate::platform::write_script(&write_script, WRITE_GUARD)
        .map_err(|e| format!("写入守卫脚本失败：{e}"))?;

    let settings_path = claude_dir.join("settings.json");
    let mut settings: serde_json::Value = if settings_path.exists() {
        let raw = fs::read_to_string(&settings_path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).map_err(|e| {
            format!("~/.claude/settings.json 不是合法 JSON，已放弃合并以免破坏配置：{e}")
        })?
    } else {
        serde_json::json!({})
    };

    if settings_path.exists() {
        let target = paths::backups_dir().join(format!(
            "claude-settings-{}.json",
            chrono::Local::now().format("%Y%m%d-%H%M%S%.3f")
        ));
        let _ = fs::copy(&settings_path, target);
    }

    let bash_cmd = crate::platform::script_command(&bash_script);
    let write_cmd = crate::platform::script_command(&write_script);

    let obj = settings
        .as_object_mut()
        .ok_or("settings.json 根节点不是对象")?;
    let hooks = obj
        .entry("hooks".to_string())
        .or_insert_with(|| serde_json::json!({}));
    let hooks_obj = hooks.as_object_mut().ok_or("hooks 字段不是对象")?;
    let pre = hooks_obj
        .entry("PreToolUse".to_string())
        .or_insert_with(|| serde_json::json!([]));
    let pre_arr = pre.as_array_mut().ok_or("PreToolUse 不是数组")?;

    let exists = |arr: &Vec<serde_json::Value>, needle: &str| -> bool {
        arr.iter().any(|entry| {
            entry
                .get("hooks")
                .and_then(|h| h.as_array())
                .map(|hs| {
                    hs.iter().any(|h| {
                        h.get("command")
                            .and_then(|c| c.as_str())
                            .map(|c| c.contains(needle))
                            .unwrap_or(false)
                    })
                })
                .unwrap_or(false)
        })
    };

    let mut added = 0;
    if !exists(pre_arr, "claude_bash_guard.ps1") {
        pre_arr.push(serde_json::json!({
            "matcher": "Bash",
            "hooks": [{ "type": "command", "command": bash_cmd }]
        }));
        added += 1;
    }
    if !exists(pre_arr, "claude_write_guard.ps1") {
        pre_arr.push(serde_json::json!({
            "matcher": "Edit|Write|MultiEdit",
            "hooks": [{ "type": "command", "command": write_cmd }]
        }));
        added += 1;
    }

    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&settings_path, json).map_err(|e| format!("写入 Claude 配置失败：{e}"))?;

    Ok(HookInstallResult {
        settings_path: settings_path.to_string_lossy().into_owned(),
        installed: added > 0,
        scripts: vec![
            bash_script.to_string_lossy().into_owned(),
            write_script.to_string_lossy().into_owned(),
        ],
        message: if added > 0 {
            format!("已向 Claude Code 注入 {added} 条 PreToolUse 守卫（已备份原 settings.json）")
        } else {
            "Claude Code PreToolUse 守卫已存在，无需重复安装".into()
        },
    })
}

pub fn uninstall_hooks(project: &Project) -> Result<GuardResult, String> {
    if !git_guard::is_git(&project.path) {
        return Err("该项目不是 Git 仓库。".into());
    }
    let git_dir = git_guard::git(&project.path, &["rev-parse", "--absolute-git-dir"])?;
    let hooks = Path::new(git_dir.trim()).join("hooks");
    let mut removed = 0;

    for (name, marker, backup_name) in [
        ("pre-commit", "agent-ledger guard", "pre-commit.agentledger-backup"),
        ("pre-push", "agent-ledger push guard", "pre-push.agentledger-backup"),
    ] {
        let hook = hooks.join(name);
        let backup = hooks.join(backup_name);
        let ours = hook.exists()
            && fs::read_to_string(&hook)
                .map(|c| c.contains(marker))
                .unwrap_or(false);
        if !ours {
            continue;
        }
        if backup.exists() {
            fs::copy(&backup, &hook).map_err(|e| format!("恢复原 hook 失败：{e}"))?;
            let _ = fs::remove_file(&backup);
        } else {
            fs::remove_file(&hook).map_err(|e| format!("删除 hook 失败：{e}"))?;
        }
        removed += 1;
    }

    Ok(GuardResult {
        project: project.name.clone(),
        hook_path: hooks.join("pre-commit").to_string_lossy().into_owned(),
        action: "removed".into(),
        message: if removed > 0 {
            format!("已移除 {removed} 个 Log Trace Git 守卫；原有 hook 已恢复")
        } else {
            "该项目没有安装 Log Trace Git 守卫".into()
        },
    })
}

pub fn guard_status(project: &Project) -> GuardResult {
    let meta = git_guard::git_meta(&project.path);
    let (hook_path, push_path): (PathBuf, PathBuf) = if meta.is_git && !meta.git_dir.is_empty() {
        let hooks = Path::new(meta.git_dir.trim()).join("hooks");
        (hooks.join("pre-commit"), hooks.join("pre-push"))
    } else {
        (PathBuf::new(), PathBuf::new())
    };
    let has_commit = hook_path.exists()
        && fs::read_to_string(&hook_path)
            .map(|c| c.contains("agent-ledger guard"))
            .unwrap_or(false);
    let has_push = push_path.exists()
        && fs::read_to_string(&push_path)
            .map(|c| c.contains("agent-ledger push guard"))
            .unwrap_or(false);
    let (action, message) = if !git_guard::is_git(&project.path) {
        ("missing".to_string(), "非 Git 仓库".to_string())
    } else if has_commit && has_push {
        ("installed".to_string(), "pre-commit + pre-push 守卫已安装".to_string())
    } else if has_commit || has_push {
        (
            "partial".to_string(),
            "仅安装了一个守卫，建议重新安装以覆盖提交与推送".to_string(),
        )
    } else {
        ("missing".to_string(), "尚未安装 Git 守卫".to_string())
    };
    GuardResult {
        project: project.name.clone(),
        hook_path: hook_path.to_string_lossy().into_owned(),
        action,
        message,
    }
}

// ---------- OS ACL (optional hardening) ----------

#[cfg(windows)]
fn run_icacls(args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("icacls");
    cmd.args(args);
    crate::platform::hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("无法调用 icacls：{e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn acl_status() -> crate::models::AclStatus {
    let dir = paths::ledger_home();
    if !dir.exists() {
        return crate::models::AclStatus {
            protected: false,
            detail: "数据目录尚未创建".into(),
        };
    }
    #[cfg(windows)]
    {
        let path = dir.to_string_lossy().into_owned();
        match run_icacls(&[&path]) {
            Ok(list) => {
                // 继承来的 ACE 会带 "(I)"；没有继承项说明目录 ACL 已独立。
                let protected = !list.lines().any(|l| l.contains("(I)"));
                let detail = list
                    .lines()
                    .take(3)
                    .collect::<Vec<_>>()
                    .join(" / ");
                crate::models::AclStatus {
                    protected,
                    detail: if detail.is_empty() {
                        "已读取 ACL".into()
                    } else {
                        detail
                    },
                }
            }
            Err(e) => crate::models::AclStatus {
                protected: false,
                detail: format!("读取 ACL 失败：{e}"),
            },
        }
    }
    #[cfg(not(windows))]
    {
        crate::models::AclStatus {
            protected: false,
            detail: "非 Windows 平台，未实现 ACL 加固".into(),
        }
    }
}

pub fn harden_data_acl() -> Result<String, String> {
    let dir = paths::ledger_home();
    fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
    #[cfg(windows)]
    {
        let path = dir.to_string_lossy().into_owned();
        // Keep inherited ACEs as explicit (do not strip SYSTEM / Administrators),
        // then ensure the current user retains full control.
        let _ = run_icacls(&[&path, "/inheritance:d"]);
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        let grant = format!("{user}:(OI)(CI)F");
        run_icacls(&[&path, "/grant:r", &grant])?;
        Ok("已关闭权限继承并确保当前用户完全控制；注意：这不是拒绝其他本机账号的安全边界".into())
    }
    #[cfg(not(windows))]
    {
        Err("非 Windows 平台，未实现 ACL 加固".into())
    }
}

/// Undo the optional ACL hardening: restore inheritance from the parent folder
/// and drop the explicit ACE added by `harden_data_acl`.
pub fn relax_data_acl() -> Result<String, String> {
    let dir = paths::ledger_home();
    if !dir.exists() {
        return Ok("数据目录尚未创建，无需解除".into());
    }
    #[cfg(windows)]
    {
        let path = dir.to_string_lossy().into_owned();
        run_icacls(&[&path, "/inheritance:e"])?;
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        let grant = format!("{user}:(OI)(CI)F");
        let _ = run_icacls(&[&path, "/remove:g", &grant]);
        Ok("已恢复目录继承并移除显式授权，数据目录回到默认 ACL".into())
    }
    #[cfg(not(windows))]
    {
        Err("非 Windows 平台，未实现 ACL 解除".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(path: &str, guard_disabled: bool) -> Project {
        Project {
            id: "test".into(),
            name: "test".into(),
            path: path.into(),
            added_at: String::new(),
            agents: Vec::new(),
            executor_agent: String::new(),
            alias: String::new(),
            note: String::new(),
            allow_container: false,
            guard_disabled,
        }
    }

    #[test]
    fn disabled_guard_is_never_auto_installed() {
        // 用户关过守卫：任何自动安装路径都必须原样返回，而不是偷偷装回去。
        let result = install_precommit_hook(&sample("C:/definitely/not/a/repo", true)).unwrap();
        assert_eq!(result.action, "disabled");
        assert!(result.message.contains("已关闭"));
    }
}
