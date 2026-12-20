//! 把待办直接送进 IDE / 桌面助手的 Agent 对话框。
//!
//! GUI 类 Agent 没有稳定 CLI，只能走界面：脚本会聚焦目标程序、用 UI Automation
//! 找到聊天输入框、粘贴任务并回车。每一步都会回报阶段，调用方据此显示
//! 「准备中 → 已定位窗口 → 已写入 → 已发送 → 已确认接收」；
//! 读不到输入框就返回 `NoEditor`，调用方退回「打开项目 + 复制到剪贴板」，
//! 绝不在代码编辑器里盲贴。

use std::path::PathBuf;
use std::process::Stdio;

/// IDE 自动派单的结果。能否确认接收单独成档，避免把「按了回车」当成成功。
#[derive(Debug, PartialEq, Eq, Clone)]
pub enum DispatchOutcome {
    /// 已回车，且输入框随后被清空：可以认为消息已被提交。
    Confirmed,
    /// 已回车，但读不到输入框状态，无法确认是否被接收。
    Sent,
    /// 文字已写入输入框，但没能发送。
    Filled,
    /// 目标程序没在运行（或窗口还没出来）。
    NoWindow,
    /// 程序在跑，但没有暴露可写的聊天输入框（UI Automation 读不到）。
    NoEditor,
    /// 这个 Agent 没有可自动输入的窗口（无进程映射，或不支持 UI Automation）。
    Unsupported,
    /// 视觉模型定位到聊天输入框，写入后点击发送并复核输入框已清空。
    VisionConfirmed,
    /// 视觉模型完成了写入与点击发送，但复核未能确认输入框已清空。
    VisionSent,
    Failed(String),
}

impl DispatchOutcome {
    /// 落库/展示用的阶段名，和界面上的状态文案一一对应。
    pub fn stage(&self) -> &'static str {
        match self {
            DispatchOutcome::Confirmed => "已确认接收",
            DispatchOutcome::Sent => "已按回车，未确认",
            DispatchOutcome::Filled => "已写入，未发送",
            DispatchOutcome::NoWindow => "未找到窗口",
            DispatchOutcome::NoEditor => "未暴露可写入的输入框，已复制到剪贴板",
            DispatchOutcome::Unsupported => "不支持自动输入，已复制到剪贴板",
            DispatchOutcome::VisionConfirmed => "已确认接收（视觉）",
            DispatchOutcome::VisionSent => "已发送，未确认（视觉）",
            DispatchOutcome::Failed(_) => "派单失败，已回退",
        }
    }

    /// 只有确认接收才算真正派单成功。
    pub fn delivered(&self) -> bool {
        matches!(
            self,
            DispatchOutcome::Confirmed | DispatchOutcome::VisionConfirmed
        )
    }
}
/// Agent id → Windows 进程名。只列确实有本地界面程序的 Agent。
pub fn process_name(agent_id: &str) -> Option<&'static str> {
    Some(match agent_id {
        "trae-cn" => "Trae CN",
        "trae" => "Trae",
        "qoder-cn" => "Qoder CN",
        "qoder" => "Qoder",
        "codebuddy" => "CodeBuddy CN",
        "minimax-code" => "MiniMax Code",
        "doubao" => "Doubao",
        "workbuddy" => "WorkBuddy-app",
        "cursor" => "Cursor",
        "windsurf" => "Windsurf",
        _ => return None,
    })
}

fn script_path() -> PathBuf {
    crate::paths::ledger_home()
        .join("scripts")
        .join("ide-dispatch.ps1")
}

fn write_script() -> Result<PathBuf, String> {
    let path = script_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建脚本目录失败：{e}"))?;
    }
    crate::platform::write_script(&path, include_str!("ide_dispatch.ps1"))
        .map_err(|e| format!("写入 IDE 派单脚本失败：{e}"))?;
    Ok(path)
}

fn vision_script_path() -> PathBuf {
    crate::paths::ledger_home()
        .join("scripts")
        .join("vision-dispatch.ps1")
}

fn write_vision_script() -> Result<PathBuf, String> {
    let path = vision_script_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建脚本目录失败：{e}"))?;
    }
    crate::platform::write_script(&path, include_str!("vision_dispatch.ps1"))
        .map_err(|e| format!("写入视觉派单脚本失败：{e}"))?;
    Ok(path)
}

fn vision_temp(tag: &str) -> PathBuf {
    std::env::temp_dir().join(format!("logtrace-vision-{}-{tag}", std::process::id()))
}

/// 实测 UI Automation 读不到输入框、直接走视觉定位更快的聊天类桌面应用。
/// 其它 GUI Agent 先走 UIA，UIA 返回 NoEditor 时也会再尝试视觉兜底。
fn vision_first(agent_id: &str) -> bool {
    matches!(agent_id, "workbuddy" | "trae-cn" | "trae")
}

#[cfg(windows)]
fn run_vision_script(
    script: &PathBuf,
    action: &str,
    proc_name: &str,
    title_hint: &str,
    text_file: Option<&PathBuf>,
    x: f64,
    y: f64,
    out: &PathBuf,
) -> bool {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new("powershell");
    command
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(script)
        .arg("-Action")
        .arg(action)
        .arg("-ProcName")
        .arg(proc_name)
        .arg("-OutFile")
        .arg(out)
        .arg("-X")
        .arg(format!("{x:.5}"))
        .arg("-Y")
        .arg(format!("{y:.5}"));
    if !title_hint.trim().is_empty() {
        command.arg("-TitleHint").arg(title_hint);
    }
    if let Some(file) = text_file {
        command.arg("-TextFile").arg(file);
    }
    let Ok(output) = command
        .creation_flags(0x0800_0000)
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    String::from_utf8_lossy(&output.stdout).contains("RESULT=OK")
}

fn ask_vision(prompt: &str, image: &PathBuf) -> Result<String, String> {
    let config = crate::ledger::load_config();
    if !config.assistant_enabled || config.assistant_model.trim().is_empty() {
        return Err("视觉定位需要启用 API 助理并配置模型".into());
    }
    let meta = std::fs::metadata(image).map_err(|e| format!("读取截图失败：{e}"))?;
    let messages = vec![crate::models::AssistantMessage {
        role: "user".into(),
        content: prompt.to_string(),
        attachments: vec![crate::models::Attachment {
            name: "window.png".into(),
            path: image.to_string_lossy().into_owned(),
            mime: "image/png".into(),
            size: meta.len(),
            kind: "image".into(),
        }],
    }];
    let handle = std::thread::spawn(move || {
        tauri::async_runtime::block_on(crate::assistant::chat_with_system(
            &messages,
            &config,
            "你是 Log Trace 的桌面视觉定位模块，只输出严格 JSON，不要 Markdown 代码块。",
        ))
    });
    handle.join().map_err(|_| "视觉定位线程异常".to_string())?
}

fn extract_json(text: &str) -> Option<serde_json::Value> {
    let trimmed = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return Some(value);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]).ok()
}

fn norm_coord(value: &serde_json::Value, key: &str) -> Option<f64> {
    let n = value.get(key)?.as_f64()?;
    if n.is_finite() && (0.0..=1.0).contains(&n) {
        Some(n)
    } else {
        None
    }
}

fn cleanup_vision_files(paths: &[PathBuf]) {
    for path in paths {
        let _ = std::fs::remove_file(path);
    }
}

/// 最多等 `wait_windows` 轮（每轮间隔 `interval_ms`），覆盖 IDE 冷启动。
/// `title_hint` 用来在多个窗口里挑出属于当前项目的那个。
pub fn dispatch(
    agent_id: &str,
    text: &str,
    title_hint: &str,
    wait_windows: usize,
    interval_ms: u64,
) -> DispatchOutcome {
    let Some(name) = process_name(agent_id) else {
        return DispatchOutcome::Unsupported;
    };
    #[cfg(not(windows))]
    {
        let _ = (name, text, title_hint, wait_windows, interval_ms);
        return DispatchOutcome::Failed("当前系统不支持 IDE 自动派单".into());
    }
    #[cfg(windows)]
    {
        let script = match write_script() {
            Ok(path) => path,
            Err(err) => return DispatchOutcome::Failed(err),
        };
        let task_file = script
            .parent()
            .map(|dir| dir.join("ide-task.txt"))
            .unwrap_or_else(|| PathBuf::from("ide-task.txt"));
        if let Err(err) = std::fs::write(&task_file, text) {
            return DispatchOutcome::Failed(format!("写入任务文本失败：{err}"));
        }

        let mut outcome = DispatchOutcome::NoWindow;
        for round in 0..wait_windows.max(1) {
            let output = {
                use std::os::windows::process::CommandExt;
                let mut command = std::process::Command::new("powershell");
                command
                    .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                    .arg(&script)
                    .arg("-ProcName")
                    .arg(name)
                    .arg("-TextFile")
                    .arg(&task_file);
                if !title_hint.trim().is_empty() {
                    command.arg("-TitleHint").arg(title_hint);
                }
                command
                    .creation_flags(0x0800_0000)
                    .stderr(Stdio::null())
                    .output()
            };
            let Ok(output) = output else {
                outcome = DispatchOutcome::Failed("无法启动 PowerShell".into());
                break;
            };
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.contains("RESULT=UIA_CONFIRMED") {
                outcome = DispatchOutcome::Confirmed;
                break;
            }
            if stdout.contains("RESULT=UIA_SENT") {
                outcome = DispatchOutcome::Sent;
                break;
            }
            if stdout.contains("RESULT=UIA_FILLED") {
                outcome = DispatchOutcome::Filled;
                break;
            }
            if stdout.contains("RESULT=NO_EDIT") {
                outcome = DispatchOutcome::NoEditor;
                break;
            }
            if stdout.contains("RESULT=NO_WINDOW") {
                outcome = DispatchOutcome::NoWindow;
                if round + 1 < wait_windows {
                    std::thread::sleep(std::time::Duration::from_millis(interval_ms));
                }
                continue;
            }
            let detail = stdout
                .lines()
                .find(|line| line.starts_with("RESULT="))
                .unwrap_or("IDE 派单脚本没有返回结果")
                .to_string();
            outcome = DispatchOutcome::Failed(detail);
            break;
        }
        let _ = std::fs::remove_file(&task_file);
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_ides_map_to_process_names() {
        assert_eq!(process_name("trae-cn"), Some("Trae CN"));
        assert_eq!(process_name("qoder-cn"), Some("Qoder CN"));
        assert_eq!(process_name("codebuddy"), Some("CodeBuddy CN"));
        assert_eq!(process_name("minimax-code"), Some("MiniMax Code"));
        assert_eq!(process_name("doubao"), Some("Doubao"));
        assert_eq!(process_name("workbuddy"), Some("WorkBuddy-app"));
        assert_eq!(process_name("claude-code"), None);
    }

    #[test]
    fn only_confirmed_counts_as_delivered() {
        assert!(DispatchOutcome::Confirmed.delivered());
        assert!(!DispatchOutcome::Sent.delivered());
        assert!(!DispatchOutcome::Filled.delivered());
        assert!(!DispatchOutcome::NoEditor.delivered());
        assert!(!DispatchOutcome::Unsupported.delivered());
        assert!(DispatchOutcome::VisionConfirmed.delivered());
        assert!(!DispatchOutcome::VisionSent.delivered());
        assert_eq!(DispatchOutcome::Sent.stage(), "已按回车，未确认");
        assert_eq!(DispatchOutcome::VisionConfirmed.stage(), "已确认接收（视觉）");
        assert_eq!(DispatchOutcome::VisionSent.stage(), "已发送，未确认（视觉）");
    }

    #[test]
    fn fallback_stages_are_labelled() {
        assert_eq!(
            DispatchOutcome::NoEditor.stage(),
            "未暴露可写入的输入框，已复制到剪贴板"
        );
        assert_eq!(
            DispatchOutcome::Unsupported.stage(),
            "不支持自动输入，已复制到剪贴板"
        );
        assert_eq!(DispatchOutcome::NoWindow.stage(), "未找到窗口");
        assert_eq!(
            DispatchOutcome::Failed("x".into()).stage(),
            "派单失败，已回退"
        );
    }
}
