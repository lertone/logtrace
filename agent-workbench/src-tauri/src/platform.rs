//! 平台抽象层：把 Windows / macOS / Linux 差异收敛到一处。
//!
//! 这一层只暴露「动作」而不是「实现」：隐藏黑窗、杀进程树、打开终端、
//! 移入回收站、开机自启、执行一段 shell 命令。业务代码不应再直接出现
//! `taskkill`、`powershell`、`creation_flags` 之类的系统细节。

use std::path::Path;
use std::process::Command;

/// 隐藏 Windows 子进程控制台窗口；其他平台是空操作。
pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// 结束进程及其子进程树。找不到进程时返回 false。
pub fn kill_process_tree(pid: &str) -> bool {
    if pid.is_empty() || !pid.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", pid, "/T", "/F"]);
        hide_console(&mut cmd);
        return cmd
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false);
    }
    #[cfg(unix)]
    {
        // 子进程是会话组首进程时，负号表示整组一起终止；失败再退回单进程。
        let group = Command::new("kill").args(["-TERM", &format!("-{pid}")]).status();
        if matches!(group, Ok(status) if status.success()) {
            return true;
        }
        return Command::new("kill")
            .args(["-TERM", pid])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
    }
    #[allow(unreachable_code)]
    false
}

/// 把目录或文件移入系统回收站（不是直接删除）。
pub fn move_to_trash(path: &Path) -> Result<(), String> {
    let raw = path.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        let escaped = raw.replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('{escaped}','OnlyErrorDialogs','SendToRecycleBin')"
        );
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script]);
        hide_console(&mut cmd);
        let out = cmd.output().map_err(|e| format!("调用回收站失败：{e}"))?;
        if out.status.success() {
            return Ok(());
        }
        return Err(format!(
            "移入回收站失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    #[cfg(target_os = "macos")]
    {
        let escaped = raw.replace('"', "\\\"");
        let script = format!(r#"tell application "Finder" to delete POSIX file "{escaped}""#);
        let out = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("调用 Finder 回收站失败：{e}"))?;
        if out.status.success() {
            return Ok(());
        }
        return Err(format!(
            "移入回收站失败：{}（请在系统设置里允许 Log Trace 控制 Finder）",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for program in ["gio", "trash-put"] {
            let args: Vec<&str> = if program == "gio" {
                vec!["trash", raw.as_str()]
            } else {
                vec![raw.as_str()]
            };
            match Command::new(program).args(&args).output() {
                Ok(out) if out.status.success() => return Ok(()),
                Ok(out) => {
                    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if program == "trash-put" && !err.is_empty() {
                        return Err(format!("移入回收站失败：{err}"));
                    }
                }
                Err(_) => continue,
            }
        }
        return Err("未找到可用的回收站工具（需要 gio 或 trash-cli）".into());
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持移入回收站".into())
}

/// 打开路径；`select` 为 true 时尽量在文件管理器中选中该项。
pub fn open_path(path: &Path, select: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        if path.is_dir() {
            cmd.arg(path);
        } else if select {
            cmd.arg(format!("/select,{}", path.display()));
        } else {
            cmd.arg(path.parent().unwrap_or(path));
        }
        hide_console(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if select {
            let p = path.to_string_lossy().into_owned();
            cmd.args(["-R", p.as_str()]);
        } else {
            cmd.arg(path);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().unwrap_or(path).to_path_buf()
        };
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持打开路径".into())
}

/// 在系统终端里运行一个脚本文件。
pub fn spawn_terminal(script: &Path, title: &str, cwd: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let script = script.to_string_lossy().into_owned();
        let mut wt = Command::new("wt.exe");
        wt.args([
            "-w", "0", "new-tab", "--title", title, "-d", cwd, "powershell.exe", "-NoProfile",
            "-NoExit", "-ExecutionPolicy", "Bypass", "-File", &script,
        ]);
        hide_console(&mut wt);
        if wt.spawn().is_ok() {
            return Ok(());
        }
        let mut cmd = Command::new("cmd");
        cmd.args([
            "/C", "start", "", "powershell.exe", "-NoProfile", "-NoExit",
            "-ExecutionPolicy", "Bypass", "-File", &script,
        ])
        .current_dir(cwd);
        hide_console(&mut cmd);
        return cmd
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Windows Terminal 与 cmd 都无法启动：{e}"));
    }
    #[cfg(target_os = "macos")]
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(script, std::fs::Permissions::from_mode(0o755));
        }
        Command::new("open")
            .args(["-a", "Terminal", &script.to_string_lossy()])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开 Terminal 失败：{e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(script, std::fs::Permissions::from_mode(0o755));
        }
        let script_lit = script.to_string_lossy().into_owned();
        let candidates: [(&str, Vec<&str>); 4] = [
            ("x-terminal-emulator", vec!["-e", "sh", script_lit.as_str()]),
            ("gnome-terminal", vec!["--", "sh", script_lit.as_str()]),
            ("konsole", vec!["-e", "sh", script_lit.as_str()]),
            ("xterm", vec!["-e", "sh", script_lit.as_str()]),
        ];
        let mut last = String::new();
        for (program, args) in candidates {
            match Command::new(program).args(&args).spawn() {
                Ok(_) => return Ok(()),
                Err(e) => last = format!("{program}: {e}"),
            }
        }
        Err(format!("没有可用的图形终端（{last}）"))
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持打开终端".into())
}

/// 执行一条命令并返回 stdout；调用方负责超时与输出裁剪。
pub fn shell_command(command: &str) -> Command {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        hide_console(&mut cmd);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", command]);
        cmd
    }
}

/// 开机自启的脚本/配置扩展名，供任务启动脚本选择模板。
pub fn script_extension() -> &'static str {
    if cfg!(windows) {
        "ps1"
    } else {
        "sh"
    }
}

const AUTOSTART_NAME: &str = "Log Trace";

fn autostart_target() -> Result<std::path::PathBuf, String> {
    #[cfg(windows)]
    return Ok(std::path::PathBuf::from(
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
    ));
    #[cfg(target_os = "macos")]
    return Ok(crate::paths::home().join("Library/LaunchAgents/com.agentledger.logtrace.plist"));
    #[cfg(all(unix, not(target_os = "macos")))]
    return Ok(crate::paths::home().join(".config/autostart/log-trace.desktop"));
    #[allow(unreachable_code)]
    Err("当前平台不支持开机自启".into())
}

pub fn autostart_status() -> bool {
    #[cfg(windows)]
    return {
        let key = autostart_target()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let mut cmd = Command::new("reg");
        cmd.args(["query", key.as_str(), "/v", AUTOSTART_NAME]);
        hide_console(&mut cmd);
        matches!(cmd.output(), Ok(out) if out.status.success())
    };
    #[cfg(not(windows))]
    return autostart_target().map(|p| p.exists()).unwrap_or(false);
}

pub fn autostart_set(enabled: bool) -> Result<bool, String> {
    let target = autostart_target()?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        let key = target.to_string_lossy().into_owned();
        let value = format!("\"{}\"", exe.display());
        let mut cmd = Command::new("reg");
        if enabled {
            cmd.args([
                "add",
                key.as_str(),
                "/v",
                AUTOSTART_NAME,
                "/t",
                "REG_SZ",
                "/d",
                value.as_str(),
                "/f",
            ]);
        } else {
            cmd.args(["delete", key.as_str(), "/v", AUTOSTART_NAME, "/f"]);
        }
        hide_console(&mut cmd);
        let out = cmd.output().map_err(|e| e.to_string())?;
        if enabled && !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        return Ok(autostart_status());
    }
    #[cfg(target_os = "macos")]
    {
        if !enabled {
            let _ = std::fs::remove_file(&target);
            return Ok(false);
        }
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let esc = exe.to_string_lossy().replace('&', "&amp;").replace('<', "&lt;");
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict>\n<key>Label</key><string>com.agentledger.logtrace</string>\n<key>ProgramArguments</key><array><string>{esc}</string></array>\n<key>RunAtLoad</key><true/>\n</dict></plist>\n"
        );
        std::fs::write(&target, plist).map_err(|e| e.to_string())?;
        return Ok(true);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if !enabled {
            let _ = std::fs::remove_file(&target);
            return Ok(false);
        }
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let desktop = format!(
            "[Desktop Entry]\nType=Application\nName=Log Trace\nExec=\"{}\"\nX-GNOME-Autostart-enabled=true\n",
            exe.display()
        );
        std::fs::write(&target, desktop).map_err(|e| e.to_string())?;
        return Ok(true);
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持开机自启".into())
}
