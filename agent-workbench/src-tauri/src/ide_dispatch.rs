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

    /// 失败时的详细原因，写入待办状态方便手机端和日志复查。
    pub fn detail(&self) -> String {
        match self {
            DispatchOutcome::Failed(err) => err.trim().to_string(),
            _ => String::new(),
        }
    }
}

fn log_dispatch(message: &str) {
    use std::io::Write;
    let path = crate::paths::ledger_home()
        .join("scripts")
        .join("dispatch.log");
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(
            file,
            "{} {}",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
            message
        );
    }
}
/// Agent id → Windows 进程名。只列确实有本地界面程序的 Agent。
/// 多个候选进程名用英文逗号分隔（兼容新旧安装包，例如 WorkBuddy 的 `WorkBuddy.exe` 与旧版 `WorkBuddy-app`）。
pub fn process_name(agent_id: &str) -> Option<&'static str> {
    Some(match agent_id {
        "trae-cn" => "Trae CN",
        "trae" => "Trae",
        "qoder-cn" => "Qoder CN",
        "qoder" => "Qoder",
        "codebuddy" => "CodeBuddy CN",
        "minimax-code" => "MiniMax Code",
        "doubao" => "Doubao",
        "workbuddy" => "WorkBuddy,WorkBuddy-app",
        "workbuddy-ai" => "WorkBuddyAI",
        "cursor" => "Cursor",
        "windsurf" => "Windsurf",
        "antigravity" => "Antigravity",
        "cindy" => "Cindy",
        "zed" => "Zed",
        "kiro" => "Kiro",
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

/// 所有非 CLI 的 GUI Agent（含 Qoder CN / CodeBuddy / Trae / 豆包 / WorkBuddy 等）
/// 都优先用视觉模型定位聊天输入框并复核写入；视觉不可用或没定位到时再退回 UIA。
fn vision_first(agent_id: &str) -> bool {
    process_name(agent_id).is_some()
}

/// UIA 没能把任务送进输入框（读不到输入框或脚本失败）时，所有 GUI Agent 都尝试视觉兜底。
/// 已发送/已写入的情况不再走视觉，避免重复粘贴一遍任务。
fn should_try_vision_after(outcome: &DispatchOutcome) -> bool {
    matches!(outcome, DispatchOutcome::NoEditor | DispatchOutcome::Failed(_))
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
) -> Result<String, String> {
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
    let output = command
        .creation_flags(0x0800_0000)
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("无法启动视觉派单脚本：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if stdout.contains("RESULT=OK") {
        Ok(stdout)
    } else {
        let detail = stdout
            .lines()
            .find(|line| line.starts_with("RESULT="))
            .unwrap_or("视觉派单脚本没有返回结果")
            .to_string();
        Err(detail)
    }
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

/// 从 capture 脚本输出（`RESULT=OK RECT=left,top,WxH`）解析窗口像素宽高。
fn parse_capture_size(output: &str) -> Option<(u32, u32)> {
    let line = output.lines().find(|line| line.starts_with("RESULT=OK"))?;
    let size = line.split("RECT=").nth(1)?.rsplit(',').next()?.trim();
    let (w, h) = size.split_once('x')?;
    let w: u32 = w.trim().parse().ok()?;
    let h: u32 = h.trim().parse().ok()?;
    (w > 0 && h > 0).then_some((w, h))
}

/// 视觉模型按约定返回 0~1 归一化坐标；个别模型会直接返回像素坐标，
/// 此时按截图宽高换算（传了对应维度才接受）。
fn norm_coord(value: &serde_json::Value, key: &str, dim: Option<u32>) -> Option<f64> {
    let n = value.get(key)?.as_f64()?;
    if !n.is_finite() || n < 0.0 {
        return None;
    }
    if n <= 1.0 {
        return Some(n);
    }
    let dim = dim? as f64;
    if dim > 1.0 && n <= dim {
        Some((n / dim).clamp(0.0, 1.0))
    } else {
        None
    }
}

fn cleanup_vision_files(paths: &[PathBuf]) {
    for path in paths {
        let _ = std::fs::remove_file(path);
    }
}

/// 视觉派单：截窗口 → 视觉模型定位聊天输入框/发送按钮 → 点击并粘贴 → 视觉复核已填入
/// → 点击发送（找不到可信发送按钮时按 Enter 兜底）→ 视觉复核输入框已清空。
/// 失败返回可读原因；一旦文字已确认写入输入框，就不会让调用方再回退重贴。
#[cfg(windows)]
fn vision_dispatch(
    proc_name: &str,
    title_hint: &str,
    text: &str,
    wait_windows: usize,
    interval_ms: u64,
) -> Result<DispatchOutcome, String> {
    if text.trim().is_empty() {
        return Err("任务文本为空".into());
    }
    let script = write_vision_script()?;
    let shot_before = vision_temp("before.png");
    let shot_filled = vision_temp("filled.png");
    let shot_after = vision_temp("after.png");
    let text_file = vision_temp("task.txt");
    let files = [
        shot_before.clone(),
        shot_filled.clone(),
        shot_after.clone(),
        text_file.clone(),
    ];
    let result = vision_dispatch_inner(
        &script,
        proc_name,
        title_hint,
        text,
        wait_windows,
        interval_ms,
        &shot_before,
        &shot_filled,
        &shot_after,
        &text_file,
    );
    cleanup_vision_files(&files);
    result
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn vision_dispatch_inner(
    script: &PathBuf,
    proc_name: &str,
    title_hint: &str,
    text: &str,
    wait_windows: usize,
    interval_ms: u64,
    shot_before: &PathBuf,
    shot_filled: &PathBuf,
    shot_after: &PathBuf,
    text_file: &PathBuf,
) -> Result<DispatchOutcome, String> {
    // IDE 刚被拉起时窗口可能还没出现：和 UIA 一样按轮次等一会儿再截图。
    let mut capture_out = None;
    let mut last_err = String::new();
    for round in 0..wait_windows.max(1) {
        match run_vision_script(
            script,
            "capture",
            proc_name,
            title_hint,
            None,
            0.0,
            0.0,
            shot_before,
        ) {
            Ok(out) => {
                capture_out = Some(out);
                break;
            }
            Err(err) => {
                let retriable = err.contains("NO_WINDOW")
                    || err.contains("BAD_RECT")
                    || err.contains("CAPTURE_FAIL");
                last_err = err;
                if !retriable || round + 1 >= wait_windows.max(1) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(interval_ms));
            }
        }
    }
    let capture_out = capture_out.ok_or_else(|| format!("截图失败（{last_err}）"))?;
    let mut size = parse_capture_size(&capture_out);
    let size_hint = match size {
        Some((w, h)) => format!("图像尺寸 {w}x{h} 像素，"),
        None => String::new(),
    };
    log_dispatch(&format!("vision[{proc_name}] capture ok {size_hint}"));
    let locate_prompt = format!(
        "这是一张桌面应用窗口截图（{size_hint}坐标以整张图左上角为原点、按宽高归一化到 0 到 1）。请找到当前打开的聊天/任务输入框（通常是带占位提示的输入区域，用于向 AI 发送消息；可能在窗口右侧、左侧或底部）。不要选择搜索框、代码编辑区、终端或文件列表。返回严格 JSON：{{\"found\":true/false,\"input_x\":输入框内部中心点x,\"input_y\":输入框内部中心点y,\"send_x\":发送按钮中心x(找不到、不确定、或该按钮是停止/加载/方形图标时填 null，不要选它),\"send_y\":发送按钮中心y,\"reason\":\"简短说明\"}}。坐标宽高归一化到 0-1；如果图中没有打开的聊天输入框或你不确定，found 必须为 false，宁可 false 也不要猜。"
    );
    let mut locate = serde_json::Value::Null;
    let mut last_locate_err = String::new();
    for attempt in 0..2 {
        let locate_raw = match ask_vision(&locate_prompt, shot_before) {
            Ok(raw) => raw,
            Err(e) => {
                last_locate_err = format!("视觉模型调用失败：{e}");
                break;
            }
        };
        log_dispatch(&format!(
            "vision[{proc_name}] locate{}: {}",
            if attempt == 0 { "" } else { " retry" },
            locate_raw.replace('\n', " ").chars().take(320).collect::<String>()
        ));
        let Some(value) = extract_json(&locate_raw) else {
            last_locate_err = "视觉模型返回的不是有效 JSON".to_string();
            if attempt == 0 {
                std::thread::sleep(std::time::Duration::from_millis(800));
            }
            continue;
        };
        if value.get("found").and_then(|v| v.as_bool()) == Some(true) {
            locate = value;
            break;
        }
        let reason = value
            .get("reason")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        last_locate_err = if reason.is_empty() {
            "未在截图中找到聊天输入框".into()
        } else {
            format!("未在截图中找到聊天输入框：{reason}")
        };
        if attempt == 0 {
            // 窗口可能还在加载：重新截图再让视觉模型看一次。
            std::thread::sleep(std::time::Duration::from_millis(900));
            if let Ok(out) = run_vision_script(
                script,
                "capture",
                proc_name,
                title_hint,
                None,
                0.0,
                0.0,
                shot_before,
            ) {
                if let Some(next) = parse_capture_size(&out) {
                    size = Some(next);
                }
            }
        }
    }
    if locate.is_null() {
        return Err(if last_locate_err.is_empty() {
            "未在截图中找到聊天输入框".into()
        } else {
            last_locate_err
        });
    }
    let (Some(ix), Some(iy)) = (
        norm_coord(&locate, "input_x", size.map(|s| s.0)),
        norm_coord(&locate, "input_y", size.map(|s| s.1)),
    ) else {
        return Err("视觉模型给出的输入框坐标无效".into());
    };
    std::fs::write(text_file, text).map_err(|e| format!("写入任务文本失败：{e}"))?;
    let verify_prompt = "这是点击聊天输入框并粘贴任务文字后的窗口截图。请判断：那段待发送的任务文字是否已经出现在聊天输入框里（不是占位提示，也不是贴到代码编辑器、搜索框或其他位置）。只返回严格 JSON：{\"filled\":true/false,\"reason\":\"简短说明\"}。";
    // 第一次点击可能只是激活窗口（Electron 类应用会吞掉激活点击），或焦点
    // 还没落进输入框导致粘贴没生效。视觉复核失败时再试一次：第二次点击时
    // 窗口已在前台，粘贴成功率明显更高。第二次仍失败时再补一刀：很多输入框
    // 点击后光标不一定在正文区，改用 Tab 把焦点推进输入框后再粘贴。
    let mut last_verify_error = String::new();
    let mut pasted = false;
    for attempt in 0..3 {
        let action = if attempt < 2 { "fill" } else { "fill_tab" };
        run_vision_script(
            script,
            action,
            proc_name,
            title_hint,
            Some(text_file),
            ix,
            iy,
            shot_filled,
        )
        .map_err(|e| format!("点击输入框并粘贴失败（{e}）"))?;
        log_dispatch(&format!(
            "vision[{proc_name}] filled at ({ix:.3},{iy:.3}) attempt={attempt}"
        ));
        let filled_raw = ask_vision(verify_prompt, shot_filled)
            .map_err(|e| format!("视觉复核是否写入时调用模型失败：{e}"))?;
        let filled_json = extract_json(&filled_raw);
        let filled = filled_json
            .as_ref()
            .and_then(|v| v.get("filled").and_then(|b| b.as_bool()))
            .unwrap_or(false);
        if filled {
            pasted = true;
            break;
        }
        let reason = filled_json
            .as_ref()
            .and_then(|v| v.get("reason"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        log_dispatch(&format!("vision[{proc_name}] verify failed: {reason}"));
        last_verify_error = if reason.is_empty() {
            "视觉复核未确认任务文字已写入输入框".into()
        } else {
            format!("视觉复核未确认任务文字已写入输入框：{reason}")
        };
        if attempt < 2 {
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }
    if !pasted {
        return Err(last_verify_error);
    }
    // 发送按钮应在输入框附近的右下方向；坐标离谱时不盲点，直接用 Enter 兜底。
    let send = match (
        norm_coord(&locate, "send_x", size.map(|s| s.0)),
        norm_coord(&locate, "send_y", size.map(|s| s.1)),
    ) {
        (Some(sx), Some(sy))
            if sx > ix - 0.02
                && sy > iy - 0.05
                && sx - ix <= 0.48
                && sy - iy <= 0.35 =>
        {
            Some((sx, sy))
        }
        _ => None,
    };
    let cleared_prompt = "这是点击聊天输入框的发送按钮或按下回车之后的窗口截图。请判断：刚才那段待发送的任务文字是否已经不在输入框里（输入框清空并恢复占位提示，或已作为新消息出现在对话中）。只返回严格 JSON：{\"cleared\":true/false,\"reason\":\"简短说明\"}。若不确定返回 false。";
    let check_cleared = |shot: &PathBuf| -> bool {
        ask_vision(cleared_prompt, shot)
            .ok()
            .and_then(|raw| extract_json(&raw))
            .and_then(|v| v.get("cleared").and_then(|b| b.as_bool()))
            .unwrap_or(false)
    };
    let mut sent_by_click = false;
    if let Some((sx, sy)) = send {
        if run_vision_script(
            script,
            "submit",
            proc_name,
            title_hint,
            None,
            sx,
            sy,
            shot_after,
        )
        .is_ok()
        {
            sent_by_click = true;
            if check_cleared(shot_after) {
                return Ok(DispatchOutcome::VisionConfirmed);
            }
        }
    }
    // 点发送按钮没发出去或没找到可信发送按钮时，点回输入框按 Enter 再复核一次。
    // 很多 Agent 输入框用 Enter 发送；视觉派单不再卡在「已写入，未发送」。
    let enter_ok = run_vision_script(
        script,
        "enter",
        proc_name,
        title_hint,
        None,
        ix,
        iy,
        shot_after,
    )
    .is_ok();
    if !enter_ok {
        return Ok(if sent_by_click {
            DispatchOutcome::VisionSent
        } else {
            DispatchOutcome::Filled
        });
    }
    if check_cleared(shot_after) {
        Ok(DispatchOutcome::VisionConfirmed)
    } else {
        Ok(DispatchOutcome::VisionSent)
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
        log_dispatch(&format!(
            "dispatch agent={agent_id} proc={name} title_hint={title_hint} text_len={}",
            text.chars().count()
        ));
        let mut vision_tried = false;
        let mut vision_error: Option<String> = None;
        if vision_first(agent_id) {
            vision_tried = true;
            match vision_dispatch(name, title_hint, text, wait_windows, interval_ms) {
                Ok(outcome) => {
                    log_dispatch(&format!("vision outcome={outcome:?}"));
                    return outcome;
                }
                Err(err) => {
                    log_dispatch(&format!("vision failed: {err}"));
                    vision_error = Some(err);
                }
            }
        }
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
        // UIA 读不到输入框或执行失败时，所有 GUI Agent 都用视觉模型看窗口截图兜底；
        if !vision_tried && should_try_vision_after(&outcome) {
            match vision_dispatch(name, title_hint, text, wait_windows, interval_ms) {
                Ok(vision_outcome) => return vision_outcome,
                Err(err) => vision_error = Some(err),
            }
        }
        // 视觉也失败时，把两边原因合并汇报，便于用户知道为什么没自动发出去。
        if let Some(err) = vision_error {
            let result = match outcome {
                DispatchOutcome::NoEditor => DispatchOutcome::Failed(format!(
                    "未能自动定位聊天输入框：视觉定位未成功（{err}），UI Automation 也读不到可写入的输入框"
                )),
                DispatchOutcome::Failed(uia_err) => DispatchOutcome::Failed(format!(
                    "自动派单失败（UIA：{uia_err}；视觉：{err}）"
                )),
                other => other,
            };
            log_dispatch(&format!("dispatch final={result:?}"));
            return result;
        }
        log_dispatch(&format!("dispatch uia outcome={outcome:?}"));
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
        assert_eq!(process_name("workbuddy"), Some("WorkBuddy,WorkBuddy-app"));
        assert_eq!(process_name("workbuddy-ai"), Some("WorkBuddyAI"));
        assert_eq!(process_name("antigravity"), Some("Antigravity"));
        assert_eq!(process_name("cindy"), Some("Cindy"));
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

    #[test]
    fn all_gui_agents_have_a_dispatch_strategy() {
        for id in [
            "trae-cn",
            "trae",
            "qoder-cn",
            "qoder",
            "codebuddy",
            "minimax-code",
            "doubao",
            "workbuddy",
            "workbuddy-ai",
            "cursor",
            "windsurf",
            "antigravity",
            "cindy",
            "zed",
            "kiro",
        ] {
            assert!(process_name(id).is_some(), "{id} 缺少进程名映射");
            assert!(vision_first(id), "{id} 应视觉优先");
        }
        // 0.13.8：非 CLI 的 GUI Agent 全部视觉优先，确保输入待办走同一套视觉定位/复核。
        for id in [
            "qoder-cn",
            "codebuddy",
            "trae-cn",
            "trae",
            "qoder",
            "minimax-code",
            "doubao",
            "workbuddy",
            "workbuddy-ai",
            "cursor",
            "windsurf",
            "antigravity",
            "cindy",
            "zed",
            "kiro",
        ] {
            assert!(vision_first(id), "{id} 应视觉优先");
        }
        assert!(!vision_first("claude-code"));
        assert!(!vision_first("unknown-agent"));
    }

    #[test]
    fn vision_fallback_only_when_uia_did_not_deliver() {
        assert!(should_try_vision_after(&DispatchOutcome::NoEditor));
        assert!(should_try_vision_after(&DispatchOutcome::Failed(
            "PASTE_EMPTY".into()
        )));
        // 已写入 / 已发送的情况不能再走视觉重贴一遍。
        assert!(!should_try_vision_after(&DispatchOutcome::Confirmed));
        assert!(!should_try_vision_after(&DispatchOutcome::Sent));
        assert!(!should_try_vision_after(&DispatchOutcome::Filled));
        assert!(!should_try_vision_after(&DispatchOutcome::VisionConfirmed));
        assert!(!should_try_vision_after(&DispatchOutcome::NoWindow));
    }

    #[test]
    fn capture_size_is_parsed_from_script_output() {
        assert_eq!(
            parse_capture_size("some log\nRESULT=OK RECT=15,51,1365x963\n"),
            Some((1365, 963))
        );
        assert_eq!(parse_capture_size("RESULT=NO_WINDOW"), None);
        assert_eq!(parse_capture_size("RESULT=OK RECT=0,0,0x0"), None);
        assert_eq!(parse_capture_size("garbage"), None);
    }

    #[test]
    fn vision_coords_accept_normalized_or_pixels() {
        let v = serde_json::json!({
            "input_x": 0.6604,
            "input_y": 810,
            "send_x": 1.2,
            "send_y": null
        });
        assert_eq!(norm_coord(&v, "input_x", Some(1365)), Some(0.6604));
        assert_eq!(norm_coord(&v, "input_y", Some(963)), Some(810.0 / 963.0));
        assert_eq!(
            norm_coord(&v, "send_x", Some(1365)),
            Some(1.2 / 1365.0)
        );
        assert_eq!(norm_coord(&v, "send_y", Some(963)), None);
        // 没有尺寸时，大于 1 的像素坐标不接受。
        assert_eq!(norm_coord(&v, "input_y", None), None);
        assert_eq!(
            norm_coord(&serde_json::json!({"x": -0.2}), "x", Some(100)),
            None
        );
        assert_eq!(
            norm_coord(&serde_json::json!({"x": 5000}), "x", Some(1365)),
            None
        );
    }
}
