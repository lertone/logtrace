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

/// 用系统默认程序直接打开文件（等价于在资源管理器里双击）。
pub fn open_file(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("rundll32");
        cmd.arg("url.dll,FileProtocolHandler").arg(path);
        hide_console(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        cmd.arg(path);
        cmd.spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前平台不支持打开文件".into())
}

/// 在系统终端里运行一个脚本文件。
pub fn spawn_terminal(script: &Path, title: &str, cwd: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let script = script.to_string_lossy().into_owned();
        let mut wt = Command::new("wt.exe");
        // `-w new` 强制新开一个可见窗口。旧实现用 `-w 0` 把任务塞进已有
        // 窗口的新标签页，窗口最小化或在别的虚拟桌面时看起来像“没启动”。
        wt.args([
            "-w", "new", "new-tab", "--title", title, "-d", cwd, "powershell.exe", "-NoProfile",
            "-NoExit", "-ExecutionPolicy", "Bypass", "-File", &script,
        ]);
        // 不能给 wt.exe 加 CREATE_NO_WINDOW：Windows Terminal 是 GUI 应用，
        // 带上隐藏标志时新窗口可能不显示。它本身不会闪黑框。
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
        return Command::new("open")
            .args(["-a", "Terminal", &script.to_string_lossy()])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开 Terminal 失败：{e}"));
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
        return Err(format!("没有可用的图形终端（{last}）"));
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

/// 写启动脚本。Windows PowerShell 5.1 读取无 BOM 的 .ps1 时按系统 ANSI
/// （中文系统是 GBK）解码，脚本里的中文会乱码甚至报「字符串缺少终止符」，
/// 所以 .ps1 一律带 UTF-8 BOM 写盘；其他脚本保持原样。
pub fn write_script(path: &Path, content: &str) -> std::io::Result<()> {
    let is_ps1 = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("ps1"))
        .unwrap_or(false);
    if !is_ps1 {
        return std::fs::write(path, content);
    }
    let mut bytes = Vec::with_capacity(content.len() + 3);
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(content.as_bytes());
    std::fs::write(path, bytes)
}

/// 生成任务启动脚本所需的跨平台参数。
pub struct LauncherSpec<'a> {
    pub exe: &'a str,
    /// Some = 已知 CLI 的交互式参数；None = 未知 CLI，只打印任务文件提示。
    pub args: Option<&'a [String]>,
    pub cwd: &'a str,
    pub agent_name: &'a str,
    pub todo_id: &'a str,
    pub project_name: &'a str,
    pub env: &'a [(String, String)],
    pub prompt_file: &'a str,
    pub pid_file: &'a Path,
    pub marker: &'a Path,
    pub lock_file: &'a Path,
}

#[cfg(unix)]
fn sh_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// POSIX sh 版任务启动脚本：等价于 Windows 的 PowerShell 包装器，
/// 负责记录 PID、等待退出、回写 exit marker 并清理项目锁。
#[cfg(unix)]
pub fn posix_launcher(spec: &LauncherSpec<'_>) -> String {
    let mut script = String::from("#!/bin/sh\n");
    script.push_str(&format!("cd {} || exit 1\n", sh_quote(spec.cwd)));
    script.push_str(&format!(
        "export LOGTRACE_TODO_ID={}\n",
        sh_quote(spec.todo_id)
    ));
    script.push_str(&format!(
        "export LOGTRACE_PROJECT={}\n",
        sh_quote(spec.project_name)
    ));
    for (key, value) in spec.env {
        script.push_str(&format!("export {key}={}\n", sh_quote(value)));
    }
    script.push_str(&format!(
        "echo \"Log Trace · 正在启动 {}\"\n",
        spec.agent_name.replace('"', "")
    ));
    match spec.args {
        Some(args) => {
            script.push_str(spec.exe);
            for arg in args {
                script.push_str(&format!(" {}", sh_quote(arg)));
            }
            script.push_str(" &\n");
        }
        None => {
            script.push_str(&format!(
                "echo \"Log Trace · 任务文件：{}\"\n",
                spec.prompt_file.replace('"', "")
            ));
            script.push_str("echo \"任务已复制到剪贴板，可在 Agent 中粘贴；完成后按契约回写 todo done。\"\n");
            script.push_str(&format!("{} &\n", spec.exe));
        }
    }
    script.push_str("proc=$!\n");
    script.push_str(&format!(
        "echo $proc > {}\n",
        sh_quote(&spec.pid_file.to_string_lossy())
    ));
    script.push_str("wait $proc\n");
    script.push_str("code=$?\n");
    script.push_str(&format!(
        "echo $code > {}\n",
        sh_quote(&spec.marker.to_string_lossy())
    ));
    script.push_str(&format!(
        "rm -f {} {}\n",
        sh_quote(&spec.pid_file.to_string_lossy()),
        sh_quote(&spec.lock_file.to_string_lossy())
    ));
    script.push_str("echo \"Log Trace · Agent 已退出（exit $code）；待办是否完成以账本中的 todo_update 为准。\"\n");
    script
}

/// Windows 走 PowerShell 分支，这个函数不会被调用，仅保证符号存在。
#[cfg(windows)]
pub fn posix_launcher(_spec: &LauncherSpec<'_>) -> String {
    String::new()
}

/// 复制文本到系统剪贴板；失败返回 false。
pub fn copy_text(text: &str) -> bool {
    #[cfg(windows)]
    {
        let tmp = std::env::temp_dir().join("logtrace-clipboard.txt");
        if std::fs::write(&tmp, text).is_err() {
            return false;
        }
        let escaped = tmp.to_string_lossy().replace('\'', "''");
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &format!("Get-Content -Raw -Encoding UTF8 -LiteralPath '{escaped}' | Set-Clipboard"),
        ]);
        hide_console(&mut cmd);
        return cmd.status().map(|s| s.success()).unwrap_or(false);
    }
    #[cfg(target_os = "macos")]
    {
        use std::io::Write;
        let Ok(mut child) = Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
        else {
            return false;
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        return child.wait().map(|s| s.success()).unwrap_or(false);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::io::Write;
        for (program, args) in [
            ("wl-copy", vec![]),
            ("xclip", vec!["-selection", "clipboard"]),
            ("xsel", vec!["--clipboard", "--input"]),
        ] {
            let Ok(mut child) = Command::new(program)
                .args(&args)
                .stdin(std::process::Stdio::piped())
                .spawn()
            else {
                continue;
            };
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            if child.wait().map(|s| s.success()).unwrap_or(false) {
                return true;
            }
        }
        return false;
    }
    #[allow(unreachable_code)]
    false
}

/// 在 Agent 的 hooks 配置里执行本地脚本所需的命令行。
pub fn script_command(script: &Path) -> String {
    if cfg!(windows) {
        format!(
            "powershell -NoProfile -ExecutionPolicy Bypass -File \"{}\"",
            script.display()
        )
    } else {
        format!("bash \"{}\"", script.display())
    }
}

/// 让脚本文件可执行；非 Unix 平台是空操作。
pub fn make_executable(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            perms.set_mode(perms.mode() | 0o755);
            let _ = std::fs::set_permissions(path, perms);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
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

