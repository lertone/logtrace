use crate::models::{GithubCommit, GithubConfigView, GithubIssue, GithubRepoData, Project};
use crate::paths;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct GithubConfig {
    /// Runtime-only token; never serialized to github.json.
    #[serde(skip)]
    token: String,
    /// Old plaintext field, read once and migrated into the OS credential store.
    #[serde(default, rename = "token", skip_serializing)]
    legacy_token: String,
    #[serde(default)]
    sync_repo: String,
    #[serde(default)]
    login: String,
    /// "token" | "gh" | "" (auto)
    #[serde(default)]
    mode: String,
}

const KEYRING_SERVICE: &str = "com.agentledger.workbench";
const KEYRING_USER: &str = "github-token";

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|e| format!("无法访问系统凭据管理器：{e}"))
}

fn load() -> GithubConfig {
    let mut cfg = fs::read_to_string(paths::github_config_file())
        .ok()
        .and_then(|c| serde_json::from_str::<GithubConfig>(&c).ok())
        .unwrap_or_default();
    if let Ok(entry) = keyring_entry() {
        if let Ok(token) = entry.get_password() {
            cfg.token = token;
        }
    }
    if !cfg.legacy_token.is_empty() {
        // Migrate the old plaintext token once, then rewrite github.json
        // without it. If the credential store is unavailable, keep using the
        // in-memory token but do not silently delete the only copy.
        cfg.token = cfg.legacy_token.clone();
        if let Ok(entry) = keyring_entry() {
            if entry.set_password(&cfg.token).is_ok() {
                cfg.legacy_token.clear();
                let _ = save(&cfg);
            }
        }
    }
    cfg
}

fn save(cfg: &GithubConfig) -> Result<(), String> {
    if !cfg.token.is_empty() {
        let entry = keyring_entry()?;
        entry
            .set_password(&cfg.token)
            .map_err(|e| format!("保存 GitHub Token 到系统凭据管理器失败：{e}"))?;
    }
    let mut stored = cfg.clone();
    stored.token.clear();
    stored.legacy_token.clear();
    let json = serde_json::to_string_pretty(&stored).map_err(|e| e.to_string())?;
    fs::write(paths::github_config_file(), json).map_err(|e| format!("保存 GitHub 配置失败：{e}"))
}

fn gh_command() -> Command {
    let mut cmd = Command::new("gh");
    crate::platform::hide_console(&mut cmd);
    cmd
}

fn gh_available() -> bool {
    gh_command()
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn gh_output(args: &[&str]) -> Result<String, String> {
    let out = gh_command()
        .args(args)
        .output()
        .map_err(|e| format!("无法运行 GitHub CLI（gh）：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "gh 命令失败：{}",
            err.trim().chars().take(240).collect::<String>()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn gh_json(endpoint: &str) -> Result<serde_json::Value, String> {
    let text = gh_output(&["api", endpoint])?;
    serde_json::from_str(&text).map_err(|e| format!("解析 gh 响应失败：{e}"))
}

fn gh_json_body(
    method: &str,
    endpoint: &str,
    body: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut child = gh_command()
        .args(["api", "--method", method, endpoint, "--input", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法运行 GitHub CLI（gh）：{e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let payload = serde_json::to_vec(body).map_err(|e| e.to_string())?;
        stdin
            .write_all(&payload)
            .map_err(|e| format!("写入 gh stdin 失败：{e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("等待 gh 失败：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "gh 命令失败：{}",
            err.trim().chars().take(240).collect::<String>()
        ));
    }
    serde_json::from_slice(&out.stdout).map_err(|e| format!("解析 gh 响应失败：{e}"))
}

fn gh_login() -> Option<String> {
    if !gh_available() {
        return None;
    }
    let text = gh_output(&["api", "user", "--jq", ".login"]).ok()?;
    let login = text.trim().to_string();
    if login.is_empty() {
        None
    } else {
        Some(login)
    }
}

fn active_mode(cfg: &GithubConfig) -> &'static str {
    if cfg.mode == "gh" {
        "gh"
    } else if !cfg.token.is_empty() {
        "token"
    } else if gh_available() {
        "gh"
    } else {
        ""
    }
}

fn endpoint_of(url: &str) -> String {
    url.trim()
        .trim_start_matches("https://api.github.com/")
        .trim_start_matches("http://api.github.com/")
        .to_string()
}

pub fn view() -> GithubConfigView {
    let cfg = load();
    let available = gh_available();
    let login = if available { gh_login().unwrap_or_default() } else { String::new() };
    let mode = active_mode(&cfg).to_string();
    GithubConfigView {
        token_set: !cfg.token.is_empty(),
        token_hint: {
            let tail: String = cfg.token.chars().rev().take(4).collect::<Vec<_>>()
                .into_iter().rev().collect();
            if cfg.token.chars().count() >= 4 {
                format!("••••{tail}")
            } else {
                String::new()
            }
        },
        sync_repo: cfg.sync_repo,
        login: if cfg.login.is_empty() { login.clone() } else { cfg.login },
        mode,
        gh_available: available,
        gh_login: login,
    }
}

pub fn save_config(
    token: Option<String>,
    sync_repo: Option<String>,
) -> Result<GithubConfigView, String> {
    let mut cfg = load();
    if let Some(t) = token {
        let trimmed = t.trim().to_string();
        if !trimmed.is_empty() {
            cfg.token = trimmed;
            cfg.login.clear();
            cfg.mode = "token".into();
        }
    }
    if let Some(r) = sync_repo {
        cfg.sync_repo = r.trim().to_string();
    }
    save(&cfg)?;
    Ok(view())
}

/// Switch to the locally logged-in GitHub CLI. No token is read or stored.
pub fn use_gh() -> Result<GithubConfigView, String> {
    if !gh_available() {
        return Err("没有检测到 GitHub CLI。先安装 gh（https://cli.github.com/），再运行 gh auth login".into());
    }
    let login = gh_login()
        .ok_or("gh 还没有登录。请在终端运行 gh auth login，完成后再点一次「使用 gh 登录」")?;
    let mut cfg = load();
    cfg.mode = "gh".into();
    cfg.login = login;
    save(&cfg)?;
    Ok(view())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("LogTrace/0.4 (+local desktop)")
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

async fn get_json(token: &str, url: &str) -> Result<serde_json::Value, String> {
    let res = client()?
        .get(url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("请求 GitHub 失败：{e}"))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "GitHub API {}：{}",
            status.as_u16(),
            text.chars().take(240).collect::<String>()
        ));
    }
    serde_json::from_str(&text).map_err(|e| format!("解析 GitHub 响应失败：{e}"))
}

async fn api_json(cfg: &GithubConfig, url: &str) -> Result<serde_json::Value, String> {
    match active_mode(cfg) {
        "gh" => gh_json(&endpoint_of(url)),
        "token" => get_json(&cfg.token, url).await,
        _ => Err("请先在设置中配置 GitHub Token，或使用本机已登录的 gh".into()),
    }
}

pub fn parse_remote(url: &str) -> Option<(String, String)> {
    let mut s = url.trim().to_string();
    if let Some(idx) = s.find("github.com") {
        s = s[idx + "github.com".len()..].to_string();
    } else {
        return None;
    }
    let s = s.trim_start_matches([':', '/']).trim_end_matches(".git");
    let mut parts = s.split('/');
    let owner = parts.next()?.trim().to_string();
    let repo = parts.next()?.trim().to_string();
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    Some((owner, repo))
}

pub async fn test_connection() -> Result<String, String> {
    let cfg = load();
    match active_mode(&cfg) {
        "gh" => {
            let login = gh_login().ok_or("gh 还没有登录：在终端运行 gh auth login")?;
            let mut next = cfg;
            next.login = login.clone();
            next.mode = "gh".into();
            save(&next)?;
            Ok(login)
        }
        "token" => {
            let user = get_json(&cfg.token, "https://api.github.com/user").await?;
            let login = user
                .get("login")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            let mut next = cfg;
            next.login = login.clone();
            save(&next)?;
            Ok(login)
        }
        _ => Err("尚未配置 GitHub：粘贴 Token，或安装并登录 gh 后点「使用 gh 登录」".into()),
    }
}

pub async fn repo_data(project: &Project) -> Result<GithubRepoData, String> {
    let cfg = load();
    if active_mode(&cfg).is_empty() {
        return Err("请先在设置中配置 GitHub Token，或使用本机已登录的 gh".into());
    }
    let remote = crate::git_guard::remote_url(&project.path);
    let (owner, repo) = parse_remote(&remote)
        .ok_or("该项目的 remote 不是 GitHub 仓库（或无法解析 owner/repo）")?;

    let base = format!("https://api.github.com/repos/{owner}/{repo}");
    let info = api_json(&cfg, &base).await?;
    let commits_json = api_json(&cfg, &format!("{base}/commits?per_page=15"))
        .await
        .unwrap_or(serde_json::Value::Array(vec![]));
    let pulls_json = api_json(
        &cfg,
        &format!("{base}/pulls?state=all&per_page=10&sort=updated"),
    )
    .await
    .unwrap_or(serde_json::Value::Array(vec![]));
    let issues_json = api_json(
        &cfg,
        &format!("{base}/issues?state=open&per_page=10&sort=updated"),
    )
    .await
    .unwrap_or(serde_json::Value::Array(vec![]));

    let commits = commits_json
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let sha = c.get("sha")?.as_str()?.to_string();
                    let short = sha.chars().take(7).collect::<String>();
                    let commit = c.get("commit")?;
                    let message = commit
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or("")
                        .lines()
                        .next()
                        .unwrap_or("")
                        .to_string();
                    let date = commit
                        .get("author")
                        .and_then(|a| a.get("date"))
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_string();
                    let author = c
                        .get("author")
                        .and_then(|a| a.get("login"))
                        .and_then(|l| l.as_str())
                        .map(|s| s.to_string())
                        .or_else(|| {
                            commit
                                .get("author")
                                .and_then(|a| a.get("name"))
                                .and_then(|n| n.as_str())
                                .map(|s| s.to_string())
                        })
                        .unwrap_or_else(|| "unknown".into());
                    Some(GithubCommit {
                        url: c
                            .get("html_url")
                            .and_then(|u| u.as_str())
                            .unwrap_or("")
                            .to_string(),
                        sha,
                        short,
                        message,
                        author,
                        date,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let map_issues = |value: &serde_json::Value, is_pr: bool| -> Vec<GithubIssue> {
        value
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter(|i| is_pr || i.get("pull_request").is_none())
                    .filter_map(|i| {
                        Some(GithubIssue {
                            number: i.get("number")?.as_i64()?,
                            title: i.get("title")?.as_str()?.to_string(),
                            state: i.get("state")?.as_str()?.to_string(),
                            user: i
                                .get("user")
                                .and_then(|u| u.get("login"))
                                .and_then(|l| l.as_str())
                                .unwrap_or("")
                                .to_string(),
                            url: i
                                .get("html_url")
                                .and_then(|u| u.as_str())
                                .unwrap_or("")
                                .to_string(),
                            is_pr,
                            updated_at: i
                                .get("updated_at")
                                .and_then(|d| d.as_str())
                                .unwrap_or("")
                                .to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    };

    Ok(GithubRepoData {
        owner,
        repo,
        url: info
            .get("html_url")
            .and_then(|u| u.as_str())
            .unwrap_or("")
            .to_string(),
        stars: info
            .get("stargazers_count")
            .and_then(|v| v.as_i64())
            .unwrap_or(0),
        default_branch: info
            .get("default_branch")
            .and_then(|v| v.as_str())
            .unwrap_or("main")
            .to_string(),
        open_issues: info
            .get("open_issues_count")
            .and_then(|v| v.as_i64())
            .unwrap_or(0),
        commits,
        issues: map_issues(&issues_json, false),
        pulls: map_issues(&pulls_json, true),
        fetched_at: paths::now_iso(),
    })
}

fn version_parts(text: &str) -> Vec<u64> {
    text.trim()
        .trim_start_matches(['v', 'V'])
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<u64>().ok())
        .collect()
}

fn remote_is_newer(remote: &str, current: &str) -> bool {
    let a = version_parts(remote);
    let b = version_parts(current);
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

/// Check the configured publishing repo (the same repo used for GitHub sync).
/// `/releases/latest` returns 404 for repos that only use tags, so use the
/// list endpoint and fall back to tags instead of surfacing a scary 404.
pub async fn check_update() -> Result<String, String> {
    let cfg = load();
    if active_mode(&cfg).is_empty() {
        return Err("请先配置 GitHub Token 或使用 gh 登录".into());
    }
    let repo = cfg.sync_repo.trim();
    if repo.split('/').count() != 2 {
        return Err("请先在设置中填写发布仓库（owner/repo）".into());
    }
    let current = env!("CARGO_PKG_VERSION");
    let releases_url = format!("https://api.github.com/repos/{repo}/releases?per_page=1");
    match api_json(&cfg, &releases_url).await {
        Ok(value) => {
            if let Some(release) = value.as_array().and_then(|list| list.first()) {
                let tag = release
                    .get("tag_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let url = release
                    .get("html_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                return Ok(if remote_is_newer(tag, current) {
                    format!("发现新版本 {tag}（当前 {current}）：{url}")
                } else {
                    format!("已是最新：{tag}（当前 {current}）{url}")
                });
            }
        }
        Err(err) => {
            if !err.contains("404") {
                return Err(err);
            }
            return Ok(format!(
                "仓库 {repo} 不存在或不可访问，无法检查更新（当前 {current}）。"
            ));
        }
    }

    let tags_url = format!("https://api.github.com/repos/{repo}/tags?per_page=1");
    match api_json(&cfg, &tags_url).await {
        Ok(value) => {
            if let Some(tag) = value
                .as_array()
                .and_then(|list| list.first())
                .and_then(|t| t.get("name"))
                .and_then(|v| v.as_str())
            {
                Ok(if remote_is_newer(tag, current) {
                    format!("仓库还没有 Release；最新 Tag {tag} 高于当前 {current}。")
                } else {
                    format!("仓库还没有 Release；最新 Tag {tag}（当前 {current}）。")
                })
            } else {
                Ok(format!("仓库 {repo} 还没有 Release 或 Tag（当前 {current}）。"))
            }
        }
        Err(err) => {
            if err.contains("404") {
                Ok(format!("仓库 {repo} 还没有 Release 或 Tag（当前 {current}）。"))
            } else {
                Err(err)
            }
        }
    }
}

/// Pull ledger files from the sync repository and merge missing lines locally.
pub async fn pull_ledger() -> Result<usize, String> {
    let cfg = load();
    if active_mode(&cfg).is_empty() {
        return Err("请先配置 GitHub Token 或使用 gh 登录".into());
    }
    if cfg.sync_repo.split('/').count() != 2 {
        return Err("同步仓库需填写 owner/repo".into());
    }
    let dir_url = format!(
        "https://api.github.com/repos/{}/contents/ledger",
        cfg.sync_repo.trim()
    );
    let listing = api_json(&cfg, &dir_url).await?;
    let files = listing
        .as_array()
        .ok_or("远程 ledger 目录不存在或为空")?;

    let existing = fs::read_to_string(paths::ledger_file()).unwrap_or_default();
    let mut seen: std::collections::HashSet<String> = existing
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let mut added = 0usize;
    for file in files {
        let name = file.get("name").and_then(|n| n.as_str()).unwrap_or("");
        if !name.ends_with(".jsonl") {
            continue;
        }
        let Some(content_url) = file.get("url").and_then(|u| u.as_str()) else {
            continue;
        };
        let detail = api_json(&cfg, content_url).await?;
        let Some(content) = detail.get("content").and_then(|c| c.as_str()) else {
            continue;
        };
        let cleaned: String = content.chars().filter(|c| !c.is_whitespace()).collect();
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(cleaned) else {
            continue;
        };
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || seen.contains(line) {
                continue;
            }
            // Remote rows are history only: mark them untrusted so todos and
            // commit proposals pulled from another device never enter the
            // local execution/approval flow. Malformed rows are skipped.
            let Ok(mut value) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            if let Some(obj) = value.as_object_mut() {
                obj.insert("source".into(), serde_json::json!("remote"));
                obj.insert("trusted".into(), serde_json::json!(false));
            }
            let marked = serde_json::to_string(&value).unwrap_or_else(|_| line.to_string());
            if seen.contains(&marked) {
                continue;
            }
            seen.insert(line.to_string());
            seen.insert(marked.clone());
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(paths::ledger_file())
                .map_err(|e| format!("写入本地账本失败：{e}"))?;
            writeln!(f, "{marked}").map_err(|e| format!("写入本地账本失败：{e}"))?;
            added += 1;
        }
    }
    Ok(added)
}

/// 仓库根目录出现这些名字，基本可以判定是项目代码仓库而不是账本仓库。
const CODE_MARKERS: [&str; 6] = [
    "agent-workbench",
    "mobile-app",
    "src",
    "Cargo.toml",
    "package.json",
    "build.gradle",
];

fn code_markers_in(names: &[String]) -> Vec<String> {
    names
        .iter()
        .filter(|name| {
            CODE_MARKERS
                .iter()
                .any(|marker| name.eq_ignore_ascii_case(marker))
        })
        .cloned()
        .collect()
}

async fn repo_root_names(cfg: &GithubConfig, repo: &str) -> Vec<String> {
    api_json(cfg, &format!("https://api.github.com/repos/{repo}/contents/"))
        .await
        .ok()
        .and_then(|listing| {
            listing.as_array().map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("name").and_then(|n| n.as_str()))
                    .map(|name| name.to_string())
                    .collect()
            })
        })
        .unwrap_or_default()
}

/// Push the local ledger JSONL to the configured private sync repository.
pub async fn sync_ledger() -> Result<String, String> {    let cfg = load();
    if active_mode(&cfg).is_empty() {
        return Err("请先配置 GitHub Token 或使用 gh 登录".into());
    }
    let content = fs::read_to_string(paths::ledger_file()).unwrap_or_default();
    if content.len() > 900_000 {
        return Err("账本超过 900KB，GitHub Contents API 单文件限制，建议后续拆分同步".into());
    }
    let device = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "device".into())
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect::<String>();
    let repo = cfg.sync_repo.trim();
    if repo.split('/').count() != 2 {
        return Err("同步仓库需填写 owner/repo".into());
    }
    // 账本写进代码仓库会混进代码历史，公开仓库还会把速记一起公开。
    // 这里直接拒绝，避免「清理完又被自动同步回去」。
    let root_names = repo_root_names(&cfg, repo).await;
    let markers = code_markers_in(&root_names);
    if !markers.is_empty() {
        return Err(format!(
            "「{repo}」看起来是项目代码仓库（根目录有 {}）。账本会写进 ledger/<设备>.jsonl，混进代码历史，已阻止本次同步。请在设置里换一个独立的私有仓库。",
            markers.join("、")
        ));
    }
    let path = format!("ledger/{device}.jsonl");
    let url = format!("https://api.github.com/repos/{repo}/contents/{path}");
    let encoded = base64::engine::general_purpose::STANDARD.encode(content.as_bytes());

    if active_mode(&cfg) == "gh" {
        let endpoint = endpoint_of(&url);
        let mut sha: Option<String> = None;
        if let Ok(existing) = gh_json(&endpoint) {
            sha = existing
                .get("sha")
                .and_then(|s| s.as_str())
                .map(|s| s.to_string());
        }
        let mut body = serde_json::json!({
            "message": format!("chore(logtrace): sync ledger from {device}"),
            "content": encoded,
        });
        if let Some(sha) = sha {
            body["sha"] = serde_json::Value::String(sha);
        }
        let v = gh_json_body("PUT", &endpoint, &body)?;
        return Ok(v
            .get("commit")
            .and_then(|c| c.get("html_url"))
            .and_then(|u| u.as_str())
            .unwrap_or("已推送（gh）")
            .to_string());
    }

    let client = client()?;
    let existing = client
        .get(&url)
        .bearer_auth(&cfg.token)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("读取远程账本失败：{e}"))?;
    let mut sha: Option<String> = None;
    if existing.status().is_success() {
        if let Ok(v) = existing.json::<serde_json::Value>().await {
            sha = v.get("sha").and_then(|s| s.as_str()).map(|s| s.to_string());
        }
    }

    let mut body = serde_json::json!({
        "message": format!("chore(logtrace): sync ledger from {device}"),
        "content": encoded,
    });
    if let Some(sha) = sha {
        body["sha"] = serde_json::Value::String(sha);
    }
    let res = client
        .put(&url)
        .bearer_auth(&cfg.token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("推送账本失败：{e}"))?;
    let status = res.status();
    let text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "推送账本失败（{}）：{}",
            status.as_u16(),
            text.chars().take(240).collect::<String>()
        ));
    }
    let v: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    Ok(v.get("commit")
        .and_then(|c| c.get("html_url"))
        .and_then(|u| u.as_str())
        .unwrap_or("已推送")
        .to_string())
}

/// 检查同步仓库是不是项目代码仓库。
///
/// 账本同步会往 `ledger/<设备>.jsonl` 提交，如果这个仓库正好是源码仓库，
/// 提交会混进代码历史；公开仓库还会把私人速记一起公开。这里只读检查，
/// 不阻止写入，但把风险明确告诉用户。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRepoInfo {
    pub full_name: String,
    pub private: bool,
    pub has_code: bool,
    pub has_ledger: bool,
    pub hint: String,
}

#[tauri::command]
pub async fn inspect_sync_repo(repo: String) -> Result<SyncRepoInfo, String> {
    let cfg = load();
    if active_mode(&cfg).is_empty() {
        return Err("请先配置 GitHub Token 或使用 gh 登录".into());
    }
    let repo = repo.trim().to_string();
    if repo.split('/').count() != 2 {
        return Err("同步仓库需填写 owner/repo".into());
    }
    let info = api_json(&cfg, &format!("https://api.github.com/repos/{repo}")).await?;
    let private = info
        .get("private")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let names = repo_root_names(&cfg, &repo).await;
    let markers = code_markers_in(&names);
    let has_code = !markers.is_empty();
    let has_ledger = names.iter().any(|name| name == "ledger");
    let hint = if has_code {
        format!(
            "这个仓库根目录有项目源码（{}）。账本会以 ledger/<设备>.jsonl 提交到同一分支：会混进代码历史{}。同步已被阻止，请换一个独立的私有仓库。",
            markers.join("、"),
            if private { "" } else { "，而且它是公开仓库，速记内容会被公开" }
        )
    } else {
        String::new()
    };
    Ok(SyncRepoInfo {
        full_name: repo,
        private,
        has_code,
        has_ledger,
        hint,
    })
}
