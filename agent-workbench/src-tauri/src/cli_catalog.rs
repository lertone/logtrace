//! 工作台的 CLI Agent 目录：发现已安装/未安装的 CLI，支持一键安装与登录引导。
//! 安装只跑各官方 npm 包，不碰用户已有配置；状态探测结果短暂缓存。

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogItem {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub region: String,
    pub description: String,
    pub chat: bool,
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub install_kind: Option<String>,
    pub install_package: Option<String>,
    pub login_hint: String,
    pub login_command: Option<String>,
    /// logged_in / logged_out / unknown
    pub auth_state: String,
    pub auth_detail: String,
    pub docs: Option<String>,
}

struct CatalogDef {
    id: &'static str,
    name: &'static str,
    vendor: &'static str,
    region: &'static str,
    description: &'static str,
    binaries: &'static [&'static str],
    npm: Option<&'static str>,
    npm_scripts: &'static [&'static str],
    login_args: Option<&'static [&'static str]>,
    login_hint: &'static str,
    docs: Option<&'static str>,
}

const CATALOG: &[CatalogDef] = &[
    CatalogDef {
        id: "claude-code", name: "Claude Code", vendor: "Anthropic", region: "global",
        description: "Anthropic 官方终端编程 Agent，支持 hooks 与 skills。",
        binaries: &["claude"], npm: Some("@anthropic-ai/claude-code"), npm_scripts: &[],
        login_args: Some(&["auth", "login"]), login_hint: "点「登录」在终端完成 Anthropic 账号登录，或配置 ANTHROPIC_API_KEY",
        docs: Some("https://docs.anthropic.com/en/docs/claude-code"),
    },
    CatalogDef {
        id: "codex", name: "Codex CLI", vendor: "OpenAI", region: "global",
        description: "OpenAI 终端编程 Agent，读取 AGENTS.md。",
        binaries: &["codex"], npm: Some("@openai/codex"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」在终端完成 ChatGPT 账号登录",
        docs: Some("https://github.com/openai/codex"),
    },
    CatalogDef {
        id: "opencode", name: "OpenCode", vendor: "SST", region: "global",
        description: "开源终端 Agent，支持 ACP 与多模型供应商。",
        binaries: &["opencode"], npm: Some("opencode-ai"), npm_scripts: &[],
        login_args: Some(&["auth", "login"]), login_hint: "点「登录」配置模型供应商与 API Key",
        docs: Some("https://opencode.ai/docs"),
    },
    CatalogDef {
        id: "copilot-cli", name: "GitHub Copilot CLI", vendor: "GitHub", region: "global",
        description: "GitHub 官方终端 Agent，支持 ACP。",
        binaries: &["copilot"], npm: Some("@github/copilot"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」完成 GitHub Copilot 设备码授权",
        docs: Some("https://docs.github.com/copilot/how-tos/use-copilot-agents/use-copilot-cli"),
    },
    CatalogDef {
        id: "gemini-cli", name: "Gemini CLI", vendor: "Google", region: "global",
        description: "Google 开源终端 Agent，支持 ACP。",
        binaries: &["gemini"], npm: Some("@google/gemini-cli"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示选择 Google 账号登录，或配置 GEMINI_API_KEY",
        docs: Some("https://geminicli.com/docs/"),
    },
    CatalogDef {
        id: "qwen-code", name: "Qwen Code", vendor: "阿里巴巴", region: "cn",
        description: "通义千问终端 Agent，支持 ACP 与 OpenAI 兼容模型。",
        binaries: &["qwen"], npm: Some("@qwen-code/qwen-code"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示完成通义账号或 API Key 配置",
        docs: Some("https://qwenlm.github.io/qwen-code-docs/"),
    },
    CatalogDef {
        id: "cursor", name: "Cursor CLI", vendor: "Anysphere", region: "global",
        description: "Cursor 命令行 Agent，原生支持 ACP。",
        binaries: &["cursor-agent"], npm: None, npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」完成 Cursor 账号授权",
        docs: Some("https://cursor.com/docs/cli"),
    },
    CatalogDef {
        id: "kimi-cli", name: "Kimi Code CLI", vendor: "月之暗面", region: "cn",
        description: "Kimi 终端编程 Agent，支持 ACP 与 wire 会话。",
        binaries: &["kimi", "kimi-cli"], npm: Some("@moonshot-ai/kimi-code"), npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」通过设备码授权 Kimi 账号",
        docs: Some("https://www.kimi.com/code/docs/"),
    },
    CatalogDef {
        id: "iflow", name: "iFlow CLI", vendor: "心流", region: "cn",
        description: "心流终端 Agent，支持 ACP 与 OpenAI 兼容端点。",
        binaries: &["iflow"], npm: Some("@iflow-ai/iflow-cli"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示完成心流账号或 API Key 配置",
        docs: Some("https://platform.iflow.cn/"),
    },
    CatalogDef {
        id: "doubao", name: "豆包 CLI", vendor: "字节跳动", region: "cn",
        description: "豆包官方终端 Agent，支持 ACP、会话列表/恢复与本地工具。",
        binaries: &["doubao"], npm: Some("@bytedance/doubao-cli"), npm_scripts: &["@bytedance/doubao-cli"],
        login_args: Some(&["login"]), login_hint: "点「登录」后在新终端用豆包/飞书 App 扫码",
        docs: Some("https://www.doubao.com/work/docs/zh-cn/doubao-cli"),
    },
    CatalogDef {
        id: "minimax-code", name: "MiniMax Code", vendor: "MiniMax", region: "cn",
        description: "MiniMax 终端 Agent（mcode），支持 ACP。",
        binaries: &["mcode"], npm: Some("@minimax-ai/code"),
        npm_scripts: &["@minimax-ai/code", "better-sqlite3", "koffi"],
        login_args: Some(&["login"]), login_hint: "点「登录」或运行 mcode login 完成登录",
        docs: Some("https://agent.minimaxi.com/docs/cli/features"),
    },
    CatalogDef {
        id: "qoder-cli", name: "Qoder CLI", vendor: "阿里巴巴", region: "cn",
        description: "Qoder 命令行 Agent，支持 ACP，会话保存在 ~/.qoder/projects。",
        binaries: &["qodercli", "qoder"], npm: Some("@qoder-ai/qodercli"),
        npm_scripts: &["@qoder-ai/qodercli", "better-sqlite3", "koffi"],
        login_args: Some(&["login"]), login_hint: "点「登录」在终端完成 Qoder 账号登录",
        docs: Some("https://docs.qoder.com/cli/acp"),
    },
    CatalogDef {
        id: "codebuddy-code", name: "CodeBuddy Code", vendor: "腾讯云", region: "cn",
        description: "腾讯 CodeBuddy Code 终端 Agent，支持 ACP 与本地项目会话。",
        binaries: &["codebuddy", "cbc"], npm: Some("@tencent-ai/codebuddy-code"), npm_scripts: &[],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，在 CodeBuddy 里按提示登录（微信/Google/企业域）",
        docs: Some("https://www.codebuddy.ai/docs/cli/acp"),
    },
    CatalogDef {
        id: "trae-cli", name: "Trae CLI", vendor: "字节跳动", region: "cn",
        description: "TRAE 命令行 Agent，支持 ACP 与 Codex 风格 rollout 会话。",
        binaries: &["traecli", "traex"], npm: None, npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "点「登录」在终端完成 TRAE 账号登录，或设置 TRAECLI_PERSONAL_ACCESS_TOKEN",
        docs: Some("https://docs.trae.cn/cli_agent-client-protocol"),
    },
    CatalogDef {
        id: "cline", name: "Cline CLI", vendor: "Cline", region: "global",
        description: "Cline 终端 Agent，原生支持 ACP。",
        binaries: &["cline"], npm: Some("cline"), npm_scripts: &["cline"],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示登录 Cline 或配置模型 API Key",
        docs: Some("https://docs.cline.bot/"),
    },
    CatalogDef {
        id: "kilo-code", name: "Kilo Code CLI", vendor: "Kilo", region: "global",
        description: "Kilo Code 终端 Agent，原生支持 ACP。",
        binaries: &["kilo", "kilocode"], npm: Some("@kilocode/cli"), npm_scripts: &["@kilocode/cli"],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示登录 Kilo 或配置 API Key",
        docs: Some("https://kilocode.ai/docs"),
    },
    CatalogDef {
        id: "auggie", name: "Augment Code (Auggie)", vendor: "Augment", region: "global",
        description: "Augment 终端 Agent，原生支持 ACP。",
        binaries: &["auggie"], npm: Some("@augmentcode/auggie"), npm_scripts: &["@augmentcode/auggie"],
        login_args: Some(&[]), login_hint: "点「登录」打开终端，按提示完成 Augment 账号登录",
        docs: Some("https://docs.augmentcode.com/cli/overview"),
    },
    CatalogDef {
        id: "goose", name: "Goose", vendor: "Block", region: "global",
        description: "Block 开源本地 Agent，支持 ACP。",
        binaries: &["goose"], npm: None, npm_scripts: &[],
        login_args: Some(&[]), login_hint: "按官网安装 goose 后点「登录」打开终端配置模型供应商",
        docs: Some("https://block.github.io/goose/docs/getting-started/installation"),
    },
    CatalogDef {
        id: "openhands", name: "OpenHands", vendor: "All Hands AI", region: "global",
        description: "开源软件工程 Agent，支持 ACP。",
        binaries: &["openhands"], npm: None, npm_scripts: &[],
        login_args: Some(&["login"]), login_hint: "按官网安装 OpenHands CLI 后点「登录」完成账号登录，或打开终端配置模型",
        docs: Some("https://docs.all-hands.dev/"),
    },
];

fn def(id: &str) -> Option<&'static CatalogDef> {
    CATALOG.iter().find(|item| item.id == id)
}

fn cache() -> &'static Mutex<Option<(Instant, Vec<CliCatalogItem>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<CliCatalogItem>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn clear_cache() {
    if let Ok(mut guard) = cache().lock() {
        *guard = None;
    }
}

/// 探测子进程的统一启动方式：完全不创建控制台窗口，也不接受任何交互输入。
///
/// 之前只设了 `CREATE_NO_WINDOW`，某些 CLI 在被探测时会自己再拉起一个
/// 交互式登录/TUI 子进程，窗口就冒出来了。这里额外：
/// - 加 `DETACHED_PROCESS`，父子进程都没有控制台；
/// - 把 `CI` / `TERM=dumb` / `GH_PROMPT_DISABLED` 这类变量设上，让 CLI 走非交互分支；
/// - 结束探测时杀整棵进程树，避免残留的登录子进程挂在桌面上。
const NO_WINDOW_FLAGS: u32 = 0x0800_0000 | 0x0000_0008;

fn probe_command(target: &std::path::Path, kind: crate::commands::CliKind) -> Command {
    let mut cmd = crate::commands::cli_target_command(target, kind);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("CI", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .env("BROWSER", "none")
        .env("NO_BROWSER", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // `.cmd` 走 `cmd /C`：带 DETACHED_PROCESS 时 cmd 会把子进程输出丢掉
        // （Trae CLI 的 `--version`、`login status` 会返回空），只加 CREATE_NO_WINDOW。
        let flags = if kind == crate::commands::CliKind::Shell {
            0x0800_0000
        } else {
            NO_WINDOW_FLAGS
        };
        cmd.creation_flags(flags);
    }
    cmd
}

/// 超时后杀掉整棵进程树：只 kill 父进程会留下 CLI 自己拉起的登录子进程。
fn kill_probe_tree(child: &mut std::process::Child) {
    let pid = child.id().to_string();
    if !crate::platform::kill_process_tree(&pid) {
        let _ = child.kill();
    }
    let _ = child.wait();
}

/// 探测结果落盘缓存：打开工作台直接读缓存，不再逐个起 CLI 探测；
/// 需要最新版本/登录状态时由用户点「重新检测」显式触发。
#[derive(Serialize, Deserialize)]
struct DiskCatalogCache {
    updated_at: u64,
    items: Vec<CliCatalogItem>,
}

fn disk_cache_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("cli-catalog-cache.json")
}

fn read_disk_cache() -> Option<DiskCatalogCache> {
    let text = std::fs::read_to_string(disk_cache_file()).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_disk_cache(items: &[CliCatalogItem]) {
    let payload = DiskCatalogCache {
        updated_at: now_secs(),
        items: items.to_vec(),
    };
    if let Ok(text) = serde_json::to_string(&payload) {
        let _ = std::fs::create_dir_all(crate::paths::ledger_home());
        let _ = std::fs::write(disk_cache_file(), text);
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn probe_version(def: &CatalogDef) -> (Option<String>, Option<String>) {
    let Some((_, target, kind)) = crate::commands::resolve_cli_any(def.binaries) else {
        return (None, None);
    };
    let path = target.to_string_lossy().into_owned();
    let mut cmd = probe_command(&target, kind);
    cmd.arg("--version");
    let Ok(mut child) = cmd.spawn() else {
        return (Some(path), None);
    };
    let started = Instant::now();
    let mut status = None;
    while started.elapsed() < Duration::from_secs(3) {
        match child.try_wait() {
            Ok(Some(code)) => {
                status = Some(code);
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    if status.is_none() {
        kill_probe_tree(&mut child);
        return (Some(path), None);
    }
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    if let Some(mut stderr) = child.stderr.take() {
        let mut err = String::new();
        let _ = stderr.read_to_string(&mut err);
        if out.trim().is_empty() {
            out = err;
        }
    }
    let version = out
        .lines()
        .map(|line| line.trim())
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(80).collect::<String>());
    (Some(path), version)
}

fn run_cli_text(def: &CatalogDef, args: &[&str], timeout: Duration) -> Option<(bool, String)> {
    let (_, target, kind) = crate::commands::resolve_cli_any(def.binaries)?;
    let mut cmd = probe_command(&target, kind);
    cmd.args(args);
    let mut child = cmd.spawn().ok()?;
    let started = Instant::now();
    let mut status = None;
    while started.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(code)) => {
                status = Some(code);
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    if status.is_none() {
        kill_probe_tree(&mut child);
        return None;
    }
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_string(&mut out);
    }
    if let Some(mut stderr) = child.stderr.take() {
        let mut err = String::new();
        let _ = stderr.read_to_string(&mut err);
        if out.trim().is_empty() {
            out = err;
        } else if !err.trim().is_empty() {
            out.push('\n');
            out.push_str(&err);
        }
    }
    Some((status.map(|s| s.success()).unwrap_or(false), out))
}

fn env_nonempty(key: &str) -> bool {
    std::env::var(key)
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
}

fn auth_cache_file() -> std::path::PathBuf {
    crate::paths::ledger_home().join("cli-auth-cache.json")
}

fn read_auth_cache() -> std::collections::HashMap<String, String> {
    std::fs::read_to_string(auth_cache_file())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// 某些 CLI 没有登录状态命令（如 CodeBuddy Code），对话成功一次即可视为已登录。
pub fn record_auth_success(agent_id: &str) {
    if agent_id.trim().is_empty() {
        return;
    }
    let mut map = read_auth_cache();
    map.insert(agent_id.to_string(), crate::paths::now_iso());
    if let Some(parent) = auth_cache_file().parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&map) {
        let _ = std::fs::write(auth_cache_file(), text);
    }
}

fn cached_auth(agent_id: &str) -> Option<String> {
    read_auth_cache().get(agent_id).cloned()
}

fn home_text(rel: &str) -> Option<String> {
    std::fs::read_to_string(crate::paths::home().join(rel)).ok()
}

fn creds_count(text: &str, noun: &str) -> usize {
    text.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if !trimmed.to_lowercase().contains(noun) {
                return None;
            }
            trimmed
                .split_whitespace()
                .find_map(|word| word.parse::<usize>().ok())
        })
        .sum()
}

/// 探测 CLI 登录状态。能调官方状态命令的走命令，其余看本机配置/凭据文件。
/// 返回 (state, detail)，state 为 logged_in / logged_out / unknown。
fn probe_auth(def: &CatalogDef, installed: bool) -> (String, String) {
    if !installed {
        return ("unknown".into(), String::new());
    }
    let log = |state: &str, detail: &str| (state.to_string(), detail.to_string());
    match def.id {
        "claude-code" => {
            if let Some((_, text)) = run_cli_text(def, &["auth", "status"], Duration::from_secs(3)) {
                if text.contains("\"loggedIn\": true") || text.contains("\"loggedIn\":true") {
                    return log("logged_in", "已登录 Anthropic 账号");
                }
                if text.contains("\"loggedIn\": false") || text.contains("\"loggedIn\":false") {
                    return log("logged_out", "未登录");
                }
            }
            if env_nonempty("ANTHROPIC_API_KEY") {
                return log("logged_in", "已配置 API Key");
            }
            log("unknown", "登录状态未知")
        }
        "codex" => {
            let status = run_cli_text(def, &["login", "status"], Duration::from_secs(3));
            if let Some((_, text)) = &status {
                if text.to_lowercase().contains("logged in") && !text.to_lowercase().contains("not logged in") {
                    return log("logged_in", "已登录");
                }
            }
            let key_in_file = home_text(".codex/auth.json")
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .map(|value| {
                    ["OPENAI_API_KEY", "openai_api_key", "CODEX_API_KEY"]
                        .iter()
                        .any(|key| {
                            value
                                .get(*key)
                                .and_then(|v| v.as_str())
                                .map(|s| !s.trim().is_empty())
                                .unwrap_or(false)
                        })
                })
                .unwrap_or(false);
            if key_in_file || env_nonempty("OPENAI_API_KEY") {
                return log("logged_in", "已配置 API Key");
            }
            if let Some((_, text)) = status {
                if text.to_lowercase().contains("not logged in") {
                    return log("logged_out", "未登录");
                }
            }
            log("unknown", "登录状态未知")
        }
        "opencode" => {
            if let Some((_, text)) = run_cli_text(def, &["auth", "list"], Duration::from_secs(3)) {
                let creds = creds_count(&text, "credential");
                let envs = creds_count(&text, "environment");
                if creds > 0 || envs > 0 {
                    return log("logged_in", "已配置模型/凭据");
                }
                if text.to_lowercase().contains("credential") {
                    return log("logged_out", "未配置凭据");
                }
            }
            log("unknown", "登录状态未知")
        }
        "doubao" => {
            if let Some((_, text)) = run_cli_text(def, &["auth", "status"], Duration::from_secs(3)) {
                if text.contains("登录成功") || text.contains("已登录") || text.contains("logged in") {
                    return log("logged_in", "已登录");
                }
                if text.contains("未登录") || text.to_lowercase().contains("not logged in") {
                    return log("logged_out", "未登录");
                }
            }
            log("unknown", "登录状态未知")
        }
        "trae-cli" => {
            if env_nonempty("TRAECLI_PERSONAL_ACCESS_TOKEN") {
                return log("logged_in", "已配置个人访问令牌");
            }
            // traecli 首次启动要初始化本地状态，冷启动可能超过 3 秒，给足时间再判定。
            if let Some((ok, text)) = run_cli_text(def, &["login", "status"], Duration::from_secs(6)) {
                let lower = text.to_lowercase();
                if ok && !text.trim().is_empty() {
                    return log("logged_in", "已登录 TRAE 账号");
                }
                if text.contains("没有本地")
                    || text.contains("未登录")
                    || text.contains("没有登录")
                    || lower.contains("not logged in")
                {
                    return log("logged_out", "未登录（点「登录」完成 TRAE 账号登录）");
                }
            }
            log("unknown", "登录状态未知")
        }
        "qoder-cli" => {
            // qodercli 冷启动本身较慢，网络不好时还会更久；给 8 秒上限，避免拖慢整个重新检测。
            if let Some((_, text)) = run_cli_text(def, &["status", "-o", "json"], Duration::from_secs(8)) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(text.trim()) {
                    match value.get("logged_in").and_then(|v| v.as_bool()) {
                        Some(true) => return log("logged_in", "已登录 Qoder 账号"),
                        Some(false) => return log("logged_out", "未登录"),
                        None => {}
                    }
                }
                if text.contains("\"logged_in\": true") || text.contains("\"logged_in\":true") {
                    return log("logged_in", "已登录 Qoder 账号");
                }
                if text.contains("\"logged_in\": false") || text.contains("\"logged_in\":false") {
                    return log("logged_out", "未登录");
                }
            }
            log("unknown", "登录状态未知")
        }
        "gemini-cli" => {
            let file_ok = home_text(".gemini/oauth_creds.json")
                .map(|t| t.len() > 2)
                .unwrap_or(false);
            if file_ok || env_nonempty("GEMINI_API_KEY") {
                log("logged_in", "已配置 Google 登录/API Key")
            } else {
                log("logged_out", "未登录")
            }
        }
        "qwen-code" => {
            let mut configured = env_nonempty("DASHSCOPE_API_KEY")
                || env_nonempty("OPENAI_API_KEY")
                || env_nonempty("QWEN_API_KEY");
            if let Some(text) = home_text(".qwen/settings.json") {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                    let selected = value
                        .pointer("/security/auth/selectedType")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let env_ok = value
                        .get("env")
                        .and_then(|v| v.as_object())
                        .map(|map| {
                            map.values()
                                .any(|item| item.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false))
                        })
                        .unwrap_or(false);
                    configured = configured || !selected.trim().is_empty() || env_ok;
                }
            }
            if configured {
                log("logged_in", "已配置模型/凭据")
            } else {
                log("logged_out", "未配置登录或 API Key")
            }
        }
        "iflow" => {
            let mut configured = false;
            if let Some(text) = home_text(".iflow/settings.json") {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                    let key_ok = value
                        .get("apiKey")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    let auth_ok = value
                        .get("selectedAuthType")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    configured = key_ok || auth_ok;
                }
            }
            if configured {
                log("logged_in", "已配置登录/API Key")
            } else {
                log("logged_out", "未配置登录或 API Key")
            }
        }
        "kimi-cli" => {
            let mut configured = env_nonempty("MOONSHOT_API_KEY");
            if let Some(text) = home_text(".kimi-code/config.toml") {
                for line in text.lines() {
                    if let Some((key, value)) = line.split_once('=') {
                        if key.trim() == "api_key" {
                            let value = value.trim().trim_matches('"');
                            if !value.is_empty() {
                                configured = true;
                            }
                        }
                    }
                }
            }
            if configured {
                log("logged_in", "已配置模型/凭据")
            } else {
                log("logged_out", "未配置登录或 API Key")
            }
        }
        "minimax-code" => {
            let auth_ok = home_text(".minimax/auth/prod/cn/mcode-public/auth.json")
                .map(|t| t.len() > 2)
                .unwrap_or(false)
                || env_nonempty("MINIMAX_API_KEY");
            if auth_ok {
                log("logged_in", "已登录 MiniMax 账号")
            } else {
                log("logged_out", "未登录")
            }
        }
        "copilot-cli" => {
            if env_nonempty("GH_TOKEN")
                || env_nonempty("GITHUB_TOKEN")
                || std::process::Command::new("gh")
                    .args(["auth", "status"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            {
                log("logged_in", "已检测到 GitHub 登录")
            } else {
                log("unknown", "登录状态未知")
            }
        }
        _ => {
            if let Some(at) = cached_auth(def.id) {
                let date = at.get(0..10).unwrap_or("").to_string();
                return log("logged_in", &format!("最近对话成功（{date}）"));
            }
            log("unknown", "登录状态未知")
        }
    }
}

fn build_item(def: &CatalogDef) -> CliCatalogItem {
    let (path, version) = probe_version(def);
    let (auth_state, auth_detail) = probe_auth(def, path.is_some());
    let login_command = def.login_args.map(|args| {
        let mut parts = vec![def.binaries.first().copied().unwrap_or(def.id)];
        parts.extend_from_slice(args);
        parts.join(" ")
    });
    CliCatalogItem {
        id: def.id.to_string(),
        name: def.name.to_string(),
        vendor: def.vendor.to_string(),
        region: def.region.to_string(),
        description: def.description.to_string(),
        chat: true,
        installed: path.is_some(),
        path,
        version,
        install_kind: Some(if def.npm.is_some() { "npm" } else { "manual" }.to_string()),
        install_package: def.npm.map(|s| s.to_string()),
        login_hint: def.login_hint.to_string(),
        login_command,
        auth_state,
        auth_detail,
        docs: def.docs.map(|s| s.to_string()),
    }
}

fn empty_item(def: &CatalogDef) -> CliCatalogItem {
    CliCatalogItem {
        id: def.id.to_string(),
        name: def.name.to_string(),
        vendor: def.vendor.to_string(),
        region: def.region.to_string(),
        description: def.description.to_string(),
        chat: true,
        installed: false,
        path: None,
        version: None,
        install_kind: Some(if def.npm.is_some() { "npm" } else { "manual" }.to_string()),
        install_package: def.npm.map(|s| s.to_string()),
        login_hint: def.login_hint.to_string(),
        login_command: def.login_command(),
        auth_state: "unknown".into(),
        auth_detail: String::new(),
        docs: def.docs.map(|s| s.to_string()),
    }
}

impl CatalogDef {
    fn login_command(&self) -> Option<String> {
        self.login_args.map(|args| {
            let mut parts = vec![self.binaries.first().copied().unwrap_or(self.id)];
            parts.extend_from_slice(args);
            parts.join(" ")
        })
    }
}

/// 不启动任何子进程的轻量目录：只按 PATH/npm 目录确认是否已安装。
/// 版本与登录状态留给用户点「重新检测」时显式探测。
fn build_cheap_item(def: &CatalogDef) -> CliCatalogItem {
    let path = crate::commands::resolve_cli_any(def.binaries)
        .map(|(_, target, _)| target.to_string_lossy().into_owned());
    let mut item = empty_item(def);
    item.installed = path.is_some();
    item.path = path;
    item.auth_detail = if item.installed {
        "点「重新检测」查看登录状态".into()
    } else {
        String::new()
    };
    item
}

fn collect_catalog(force: bool) -> Vec<CliCatalogItem> {
    if !force {
        if let Ok(guard) = cache().lock() {
            if let Some((at, list)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(20) {
                    return list.clone();
                }
            }
        }
        // 打开工作台永远不探测 CLI：有磁盘缓存就直接用（即使过期），
        // 没有缓存也只做不启动进程的轻量识别。
        if let Some(cached) = read_disk_cache() {
            if let Ok(mut guard) = cache().lock() {
                *guard = Some((Instant::now(), cached.items.clone()));
            }
            return cached.items;
        }
        let list: Vec<CliCatalogItem> = CATALOG.iter().map(build_cheap_item).collect();
        if let Ok(mut guard) = cache().lock() {
            *guard = Some((Instant::now(), list.clone()));
        }
        write_disk_cache(&list);
        return list;
    }
    // 显式「重新检测」才起子进程探测版本与登录状态；并行避免逐个排队。
    let list: Vec<CliCatalogItem> = std::thread::scope(|scope| {
        let handles: Vec<_> = CATALOG
            .iter()
            .map(|def| scope.spawn(move || build_item(def)))
            .collect();
        handles
            .into_iter()
            .zip(CATALOG.iter())
            .map(|(handle, def)| handle.join().unwrap_or_else(|_| empty_item(def)))
            .collect()
    });
    if let Ok(mut guard) = cache().lock() {
        *guard = Some((Instant::now(), list.clone()));
    }
    write_disk_cache(&list);
    list
}

/// 安装/登录后同步更新磁盘缓存，避免下次打开工作台又读到旧的未安装状态。
fn upsert_disk_cache_item(item: &CliCatalogItem) {
    let mut items = read_disk_cache()
        .map(|cache| cache.items)
        .unwrap_or_else(|| CATALOG.iter().map(build_cheap_item).collect());
    if let Some(existing) = items.iter_mut().find(|entry| entry.id == item.id) {
        *existing = item.clone();
    } else {
        items.push(item.clone());
    }
    write_disk_cache(&items);
    if let Ok(mut guard) = cache().lock() {
        *guard = Some((Instant::now(), items));
    }
}

#[tauri::command]
pub async fn cli_catalog(force: Option<bool>) -> Vec<CliCatalogItem> {
    let force = force.unwrap_or(false);
    if force {
        clear_cache();
    }
    tauri::async_runtime::spawn_blocking(move || collect_catalog(force))
        .await
        .unwrap_or_default()
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

/// 一键安装 CLI：只执行 npm 官方包安装，并把输出实时推给前端。
/// 放到阻塞线程执行，npm 跑几分钟也不会卡住 Tauri 主线程和进度事件。
#[tauri::command]
pub async fn install_cli_agent(app: tauri::AppHandle, id: String) -> Result<CliCatalogItem, String> {
    tauri::async_runtime::spawn_blocking(move || install_cli_agent_sync(app, id))
        .await
        .map_err(|e| format!("安装任务异常结束：{e}"))?
}

fn install_cli_agent_sync(app: tauri::AppHandle, id: String) -> Result<CliCatalogItem, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let def = def(&id).ok_or_else(|| format!("未知的 CLI：{id}"))?;
    if crate::commands::resolve_cli_any(def.binaries).is_some() {
        clear_cache();
        let item = build_item(def);
        upsert_disk_cache_item(&item);
        return Ok(item);
    }
    let Some(package) = def.npm else {
        return Err(format!(
            "{} 没有内置一键安装包，请按「{}」里的官方步骤手动安装",
            def.name,
            def.docs.unwrap_or("官网文档")
        ));
    };
    let (name, target, kind) = crate::commands::resolve_cli_any(&["npm"])
        .ok_or_else(|| "没有找到 npm，请先安装 Node.js（npm 会随 Node 一起安装）".to_string())?;
    let _ = name;
    let mut cmd = crate::commands::cli_target_command(&target, kind);
    cmd.arg("install").arg("-g").arg(package);
    cmd.arg("--registry=https://registry.npmjs.org/");
    cmd.arg("--no-audit").arg("--no-fund");
    if !def.npm_scripts.is_empty() {
        // npm 11 默认拦截依赖的安装脚本，需显式放行该包自己的脚本。
        cmd.arg("--allow-scripts").arg(def.npm_scripts.join(","));
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 npm 安装失败：{e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let pipe = |reader: Option<Box<dyn Read + Send>>, tx: std::sync::mpsc::Sender<String>| {
        if let Some(mut reader) = reader {
            std::thread::spawn(move || {
                let mut buf = [0u8; 2048];
                let mut carry = Vec::new();
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            carry.extend_from_slice(&buf[..n]);
                            while let Some(pos) = carry.iter().position(|b| *b == b'\n' || *b == b'\r') {
                                let line: Vec<u8> = carry.drain(..=pos).collect();
                                let text = String::from_utf8_lossy(&line).trim().to_string();
                                if !text.is_empty() && tx.send(text).is_err() {
                                    return;
                                }
                            }
                        }
                    }
                }
                let tail = String::from_utf8_lossy(&carry).trim().to_string();
                if !tail.is_empty() {
                    let _ = tx.send(tail);
                }
            });
        }
    };
    pipe(
        stdout.map(|s| Box::new(s) as Box<dyn Read + Send>),
        tx.clone(),
    );
    pipe(stderr.map(|s| Box::new(s) as Box<dyn Read + Send>), tx.clone());
    drop(tx);
    let mut log = String::new();
    let mut last_emit = Instant::now();
    let mut pending = String::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(120)) {
            Ok(line) => {
                log.push_str(&line);
                log.push('\n');
                pending.push_str(&line);
                pending.push('\n');
                if last_emit.elapsed() > Duration::from_millis(150) {
                    let _ = app.emit(
                        "cli-install-progress",
                        serde_json::json!({ "id": id, "stage": "running", "message": last_lines(&pending, 3) }),
                    );
                    pending.clear();
                    last_emit = Instant::now();
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(_)) = child.try_wait() {
                    // 再给读取线程一点时间把最后几行送出来。
                    while let Ok(line) = rx.recv_timeout(Duration::from_millis(80)) {
                        log.push_str(&line);
                        log.push('\n');
                        pending.push_str(&line);
                        pending.push('\n');
                    }
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let status = child
        .wait()
        .map_err(|e| format!("等待 npm 安装结束失败：{e}"))?;
    if !pending.trim().is_empty() {
        let _ = app.emit(
            "cli-install-progress",
            serde_json::json!({ "id": id, "stage": "running", "message": last_lines(&pending, 4) }),
        );
    }
    if !status.success() {
        let _ = app.emit(
            "cli-install-progress",
            serde_json::json!({ "id": id, "stage": "error", "message": last_lines(&log, 4) }),
        );
        return Err(format!(
            "安装 {} 失败：{}",
            def.name,
            last_lines(&log, 4)
        ));
    }
    clear_cache();
    let item = build_item(def);
    upsert_disk_cache_item(&item);
    if !item.installed {
        // 有些包安装后命令名不同或需要重开终端刷新 PATH；给出明确提示。
        let _ = app.emit(
            "cli-install-progress",
            serde_json::json!({ "id": id, "stage": "done", "message": "安装完成，但暂时没找到可执行命令，可点刷新重试" }),
        );
    } else {
        let _ = app.emit(
            "cli-install-progress",
            serde_json::json!({ "id": id, "stage": "done", "message": format!("{} 已安装", def.name) }),
        );
    }
    Ok(item)
}



/// 打开系统终端完成 CLI 登录。
/// 不内置终端窗口：只把 `claude auth login` 这类命令交给 Windows Terminal / conhost 执行，
/// 登录态由 CLI 自己落盘，完成后前端刷新目录即可看到「已登录」。
#[tauri::command]
pub fn login_cli_agent(id: String) -> Result<String, String> {
    crate::permissions::require(crate::permissions::Capability::Execute)?;
    let def = def(&id).ok_or_else(|| format!("未知的 CLI：{id}"))?;
    let (name, _, _) = crate::commands::resolve_cli_any(def.binaries)
        .ok_or_else(|| format!("{} 还没有安装，请先一键安装", def.name))?;
    let args = def.login_args.unwrap_or(&[]);
    let command = if args.is_empty() {
        name.to_string()
    } else {
        format!("{name} {}", args.join(" "))
    };
    open_login_terminal(&command, def.name)?;
    Ok(command)
}

/// 在新终端窗口里执行登录命令，并停在窗口里方便用户看提示。
fn open_login_terminal(command: &str, agent_name: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // cmd /k 会保留窗口；start 让命令在独立控制台里跑，不阻塞 Tauri。
        let mut cmd = Command::new("cmd");
        cmd.arg("/C")
            .arg("start")
            .arg("")
            .arg("cmd")
            .arg("/k")
            .arg(command)
            .current_dir(home_dir())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        cmd.creation_flags(0x0800_0000);
        cmd.spawn()
            .map_err(|e| format!("打开终端失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (command, agent_name);
        Err("当前系统暂不支持一键打开登录终端".into())
    }
}

fn home_dir() -> std::path::PathBuf {
    std::env::var("USERPROFILE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_ids_are_unique_and_cover_existing_agents() {
        let mut seen = std::collections::HashSet::new();
        for item in CATALOG {
            assert!(seen.insert(item.id), "duplicate catalog id {}", item.id);
            assert!(!item.binaries.is_empty());
        }
        for id in ["claude-code", "codex", "opencode", "copilot-cli", "gemini-cli", "qwen-code", "kimi-cli", "iflow", "doubao"] {
            let item = def(id).unwrap_or_else(|| panic!("missing {id}"));
            assert!(item.login_args.is_some(), "{id} missing login entry");
        }
    }
}
