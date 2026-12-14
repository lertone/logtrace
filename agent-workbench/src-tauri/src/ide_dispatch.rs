//! 把待办直接送进 IDE / 桌面助手的 Agent 对话框。
//!
//! GUI 类 Agent 没有 CLI，只能走界面：脚本会聚焦目标程序、用 UI Automation
//! 找到聊天输入框、粘贴任务并回车。找不到输入框时返回 `NoEditor`，调用方
//! 再退回「打开项目 + 复制到剪贴板」，绝不在代码编辑器里盲贴。

use std::path::PathBuf;
use std::process::Stdio;

/// IDE 自动派单的结果。
#[derive(Debug, PartialEq)]
pub enum DispatchOutcome {
    /// 任务已经进入对话输入框并提交。
    Sent,
    /// 目标程序没在运行（或窗口还没出来）。
    NoWindow,
    /// 程序在跑，但没有暴露可写的聊天输入框。
    NoEditor,
    Failed(String),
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
    std::fs::write(&path, include_str!("ide_dispatch.ps1"))
        .map_err(|e| format!("写入 IDE 派单脚本失败：{e}"))?;
    Ok(path)
}

/// 最多等 `wait_windows` 轮（每轮间隔 `interval_ms`），覆盖 IDE 冷启动。
pub fn dispatch(agent_id: &str, text: &str, wait_windows: usize, interval_ms: u64) -> DispatchOutcome {
    let Some(name) = process_name(agent_id) else {
        return DispatchOutcome::NoEditor;
    };
    #[cfg(not(windows))]
    {
        let _ = (name, text, wait_windows, interval_ms);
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
                std::process::Command::new("powershell")
                    .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                    .arg(&script)
                    .arg("-ProcName")
                    .arg(name)
                    .arg("-TextFile")
                    .arg(&task_file)
                    .creation_flags(0x0800_0000)
                    .stderr(Stdio::null())
                    .output()
            };
            let Ok(output) = output else {
                outcome = DispatchOutcome::Failed("无法启动 PowerShell".into());
                break;
            };
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.contains("RESULT=UIA_OK") {
                outcome = DispatchOutcome::Sent;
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
        assert_eq!(process_name("claude-code"), None);
    }
}
