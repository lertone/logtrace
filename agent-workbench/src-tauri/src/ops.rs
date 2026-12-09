//! 运行期可靠性：崩溃日志、前端错误收集、诊断包导出与应用更新检查。
//!
//! 设计原则：全部本地优先。崩溃与错误只写本机 `~/.agent-ledger/logs`，
//! 不上传任何数据；用户主动导出诊断包后再自行附到 Issue 里。

use crate::ledger;
use crate::paths;
use std::fs;
use std::io::Write;

const REPO: &str = "lertone/logtrace";

fn logs_dir() -> std::path::PathBuf {
    paths::ledger_home().join("logs")
}

fn ensure_logs_dir() -> Result<std::path::PathBuf, String> {
    let dir = logs_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败：{e}"))?;
    Ok(dir)
}

fn append_log(file: &str, text: &str) {
    let Ok(dir) = ensure_logs_dir() else { return };
    let Ok(mut handle) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(file))
    else {
        return;
    };
    let _ = writeln!(handle, "{text}");
}

fn describe_payload(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(text) = payload.downcast_ref::<&str>() {
        (*text).to_string()
    } else if let Some(text) = payload.downcast_ref::<String>() {
        text.clone()
    } else {
        "未知 panic 载荷".to_string()
    }
}

/// 安装 panic 钩子：任何 Rust 线程崩溃都会落一条本地日志，并保留默认的
/// stderr 输出，方便开发时仍然看到终端崩溃信息。
pub fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "未知位置".into());
        let message = describe_payload(info.payload());
        let backtrace = std::backtrace::Backtrace::force_capture();
        let record = format!(
            "[{}] panic {message} @ {location}\nthread: {:?}\nversion: {}\nos: {}\n{backtrace}\n",
            paths::now_iso(),
            std::thread::current().name().unwrap_or("unnamed"),
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
        );
        append_log("crash.log", &record);
        default_hook(info);
    }));
}

/// 前端未捕获异常（渲染错误、未处理的 Promise 拒绝）也写进同一目录，
/// 这样用户报障时日志是完整的，而不是只有 Rust 侧的崩溃。
#[tauri::command]
pub fn log_frontend_error(message: String, stack: Option<String>) -> Result<(), String> {
    let record = format!(
        "[{}] frontend error: {message}\n{}\nversion: {}\n",
        paths::now_iso(),
        stack.unwrap_or_default().lines().take(40).collect::<Vec<_>>().join("\n"),
        env!("CARGO_PKG_VERSION"),
    );
    append_log("frontend-errors.log", &record);
    Ok(())
}

#[tauri::command]
pub fn logs_dir_path() -> String {
    logs_dir().to_string_lossy().into_owned()
}

/// 把用户主目录与常见密钥模式替换掉，降低诊断包被贴到公开 Issue 时的泄露面。
fn scrub(text: &str) -> String {
    use std::sync::OnceLock;
    static SECRETS: OnceLock<regex::Regex> = OnceLock::new();
    let regex = SECRETS.get_or_init(|| {
        regex::Regex::new(
            r"(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,}|sk_live_[0-9A-Za-z]{10,})",
        )
        .expect("valid redaction regex")
    });
    let home = paths::home().to_string_lossy().into_owned();
    let mut out = text.to_string();
    if !home.is_empty() {
        out = out.replace(&home, "~");
        out = out.replace(&home.replace('/', "\\"), "~");
    }
    regex.replace_all(&out, "[已脱敏]").into_owned()
}

/// 生成一个可直接附到 Issue 的 Markdown 诊断包：版本、系统、配置开关、
/// 数据规模与最近错误。主目录会替换为 `~`、常见 Token 模式会替换为
/// `[已脱敏]`；但日志上下文仍可能包含项目名等信息，公开前请自行检查。
#[tauri::command]
pub fn export_diagnostics() -> Result<String, String> {
    let dir = ensure_logs_dir()?;
    let config = ledger::load_config();
    let entries = ledger::load_entries();
    let projects = crate::projects::load_projects();
    let todos = crate::todos::build(&entries);
    let agents = crate::detection::detect_all_cached();
    let count = |status: &str| todos.iter().filter(|t| t.status == status).count();

    let tail = |name: &str| -> String {
        let Ok(raw) = fs::read_to_string(dir.join(name)) else {
            return "（无）".into();
        };
        let lines: Vec<&str> = raw.lines().collect();
        let start = lines.len().saturating_sub(120);
        scrub(&lines[start..].join("\n"))
    };
    let ledger_path = scrub(&paths::ledger_file().to_string_lossy());

    let text = format!(
        "# Log Trace 诊断包\n\n\
导出时间：{time}\n\
应用版本：{version}\n\
系统：{os} / {arch}\n\
账本路径：{ledger}\n\n\
> 本文件已把用户主目录替换为 `~`，并替换常见 Token 模式；日志上下文仍可能\n\
> 包含项目名等信息，贴到公开 Issue 前请自行检查。\n\n\
## 数据规模\n\n\
- 项目：{projects}\n\
- 账本记录：{entries}\n\
- 待办：未开始 {open} / 进行中 {doing} / 已完成 {done} / 失败 {failed}\n\
- 已安装 Agent：{agents}\n\n\
## 配置开关（不含密钥）\n\n\
- 自动提交：{auto_commit}\n\
- 工作区监听：{watch}\n\
- 推送守卫：{block_push}\n\
- 手机伴侣：{companion}（端口 {companion_port}，局域网 {companion_lan}）\n\
- 本地网关：{gateway}（端口 {gateway_port}）\n\
- AI 助手：{assistant}\n\n\
## 最近崩溃（crash.log 末尾）\n\n```\n{crash}\n```\n\n\
## 最近前端错误（frontend-errors.log 末尾）\n\n```\n{frontend}\n```\n",
        time = paths::now_iso(),
        version = env!("CARGO_PKG_VERSION"),
        os = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        ledger = ledger_path,
        projects = projects.len(),
        entries = entries.len(),
        open = count("open"),
        doing = count("doing"),
        done = count("done"),
        failed = count("failed"),
        agents = agents.iter().filter(|a| a.installed).count(),
        auto_commit = config.auto_commit,
        watch = config.watch_workspace,
        block_push = config.block_push,
        companion = config.companion_enabled,
        companion_port = config.companion_port,
        companion_lan = config.companion_lan,
        gateway = config.gateway_enabled,
        gateway_port = config.gateway_port,
        assistant = config.assistant_enabled,
        crash = tail("crash.log"),
        frontend = tail("frontend-errors.log"),
    );

    let file = dir.join(format!(
        "diagnostics-{}.md",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    fs::write(&file, text).map_err(|e| format!("写入诊断包失败：{e}"))?;
    Ok(file.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdate {
    pub current: String,
    pub latest: String,
    pub has_update: bool,
    pub url: String,
    pub notes: String,
    pub published_at: String,
}

fn version_parts(text: &str) -> Vec<u64> {
    text.trim()
        .trim_start_matches(['v', 'V'])
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse::<u64>().ok())
        .collect()
}

fn is_newer(remote: &str, current: &str) -> bool {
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

fn fetch_latest_release() -> Result<AppUpdate, String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent(format!("LogTrace/{}", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| format!("创建请求失败：{e}"))?;
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let response = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("连接 GitHub 失败：{e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub 返回 {}（可能是还没有 Release，或网络不可达）",
            response.status().as_u16()
        ));
    }
    let value: serde_json::Value = response
        .json()
        .map_err(|e| format!("解析 Release 失败：{e}"))?;
    let tag = value
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();
    let current = env!("CARGO_PKG_VERSION").to_string();
    Ok(AppUpdate {
        has_update: is_newer(&tag, &current),
        latest: tag,
        current,
        url: value
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        notes: value
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(2000)
            .collect(),
        published_at: value
            .get("published_at")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

/// 读取公开仓库的最新 Release 并与当前版本比较。无需任何 Token，
/// 也不会访问用户的私有仓库。
#[tauri::command]
pub async fn check_app_update() -> Result<AppUpdate, String> {
    tauri::async_runtime::spawn_blocking(fetch_latest_release)
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn version_compare_handles_prefix_and_length() {
        assert!(is_newer("v0.8.0", "0.7.6"));
        assert!(!is_newer("0.7.6", "0.7.6"));
        assert!(!is_newer("v0.7.5", "0.7.6"));
        assert!(is_newer("1.0", "0.9.9"));
        assert!(!is_newer("0.7.6", "0.7.6-beta"));
    }
}
