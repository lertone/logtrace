use super::*;

/// 登记项目。默认只写账本目录里的项目记录，不改动项目内的任何文件：
/// Git 钩子与记账契约都必须由用户在登记界面显式勾选后才写入。此前版本
/// 静默安装 pre-commit/pre-push 钩子，导致用户终端里的提交和推送被直接拦截。
#[tauri::command]
pub fn add_project(
    path: String,
    install_guard: Option<bool>,
    inject_contract: Option<bool>,
) -> Result<Project, String> {
    crate::permissions::require(crate::permissions::Capability::Manage)?;
    let mut project = projects::add_project(&path)?;
    // 已安装的旧钩子：未勾选时不动它（不替用户卸载，保持可预期）。
    if install_guard.unwrap_or(false)
        && git_guard::is_git(&project.path)
        && !project.guard_disabled
        && !projects::is_container_blocked(&project)
    {
        let _ = security::install_precommit_hook(&project);
    }
    if inject_contract.unwrap_or(false) && !projects::is_container_blocked(&project) {
        let mut ids = detection::project_hints(&project.path);
        if ids.is_empty() {
            ids.push("__universal__".to_string());
        }
        if let Ok(records) = injector::inject(&project, &ids, true) {
            let injected: Vec<String> = records
                .iter()
                .filter(|record| record.action != "skipped")
                .map(|record| record.agent_id.clone())
                .collect();
            if !injected.is_empty() {
                project.agents = injected.clone();
                let mut all = projects::load_projects();
                if let Some(item) = all.iter_mut().find(|item| item.id == project.id) {
                    item.agents = injected;
                }
                let _ = projects::save_projects(&all);
            }
        }
    }
    Ok(project)
}

/// Background tick for unattended auto-commit. Only proposals already judged
/// "auto" by the threshold engine are executed; everything else stays pending.
pub fn auto_commit_tick() -> usize {
    let config = ledger::load_config();
    if !config.auto_commit {
        return 0;
    }
    let projects_list = projects::load_projects();
    let entries = ledger::load_entries();
    let proposals = ledger::build_proposals(&projects_list, &entries, &config);
    let mut done = 0;
    for proposal in proposals
        .iter()
        .filter(|p| p.status == "pending" && p.decision == "auto")
    {
        let Some(project) = projects_list.iter().find(|p| p.name == proposal.project) else {
            continue;
        };
        if projects::is_container_blocked(project) {
            continue;
        }
        if git_guard::execute_proposal(project, proposal, &config, None, true).is_ok() {
            done += 1;
        }
    }
    done
}

/// Aggregate locally readable sessions for one project into a Markdown file.
/// Remote-only agents (Trae cloud chats, Doubao cloud history) contribute
/// metadata only; the export states that explicitly instead of inventing text.
/// 除了对话正文，还汇总项目概况、Git 提交、待办、工作区改动与账本事件，
/// 这样对「对话不落本地」的 Agent（如 Trae CN）导出后也有可读内容。
#[tauri::command]
pub fn export_project_conversations(project_id: String) -> Result<String, String> {
    let project = projects::get_project(&project_id).ok_or("项目不存在")?;
    let base = project.path.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let sessions: Vec<_> = sessions::scan()
        .into_iter()
        .filter(|s| {
            let cwd = s.cwd.replace('/', "\\").trim_end_matches('\\').to_lowercase();
            (!cwd.is_empty() && (cwd == base || cwd.starts_with(&format!("{base}\\"))))
                || s.project == project.name
        })
        .collect();
    let entries = ledger::load_entries();
    let title = if project.alias.trim().is_empty() {
        project.name.clone()
    } else {
        project.alias.clone()
    };
    let mut text = format!(
        "# {} · 项目记录\n\n导出时间：{}\n项目路径：{}\n\n",
        title,
        paths::now_iso(),
        project.path
    );

    // 1. 项目概况：备注、Agent、Git 状态。
    text.push_str("## 项目概况\n\n");
    if !project.note.trim().is_empty() {
        text.push_str(&format!("- 备注：{}\n", project.note.replace('\n', " ")));
    }
    if !project.agents.is_empty() {
        text.push_str(&format!("- 注入的 Agent：{}\n", project.agents.join("、")));
    }
    text.push_str(&format!("- 登记时间：{}\n", project.added_at));
    let is_git = git_guard::is_git(&project.path);
    if is_git {
        let commits = git_guard::recent_commits(&project.path, 30);
        text.push_str(&format!("- Git 提交（最近 {} 条）：\n\n", commits.len()));
        for c in &commits {
            text.push_str(&format!(
                "  - {} · {} · {} · {}\n",
                c.short, c.date, c.author, c.subject
            ));
        }
    } else {
        text.push_str("- 不是 Git 仓库（没有提交历史）。\n");
    }

    // 2. 待办：状态、内容、更新时间。
    let todos: Vec<_> = crate::todos::build(&entries)
        .into_iter()
        .filter(|t| t.project == project.name)
        .collect();
    text.push_str(&format!("\n## 待办（{} 条）\n\n", todos.len()));
    if todos.is_empty() {
        text.push_str("这个项目还没有待办。\n");
    } else {
        let label = |s: &str| match s {
            "done" => "已完成",
            "doing" => "进行中",
            "failed" => "失败",
            _ => "待处理",
        };
        for t in &todos {
            text.push_str(&format!(
                "- [{}] {}（{}，更新于 {}）\n",
                label(&t.status),
                t.content.replace('\n', " "),
                t.id,
                t.updated_at
            ));
        }
    }

    // 3. 工作区改动：按文件汇总，避免逐条列出上千条 watcher 记录。
    let mut changes: std::collections::BTreeMap<String, (usize, String, String)> =
        std::collections::BTreeMap::new();
    let mut change_total = 0usize;
    for e in entries
        .iter()
        .filter(|e| e.project == project.name && e.kind == "workspace_change")
    {
        change_total += 1;
        let files: Vec<String> = if e.files_touched.is_empty() {
            vec!["（未知文件）".to_string()]
        } else {
            e.files_touched.clone()
        };
        for f in files {
            let slot = changes.entry(f).or_insert_with(|| (0, e.timestamp.clone(), e.timestamp.clone()));
            slot.0 += 1;
            if e.timestamp < slot.1 {
                slot.1 = e.timestamp.clone();
            }
            if e.timestamp > slot.2 {
                slot.2 = e.timestamp.clone();
            }
        }
    }
    text.push_str(&format!("\n## 工作区改动（{} 次，涉及 {} 个文件）\n\n", change_total, changes.len()));
    if changes.is_empty() {
        text.push_str("还没有记录到文件改动。\n");
    } else {
        for (file, (count, first, last)) in &changes {
            text.push_str(&format!(
                "- {} · {} 次 · 首次 {} · 最近 {}\n",
                file, count, first, last
            ));
        }
    }

    // 4. 账本事件：对话/备注/提交等有语义的记录（不含高频 watcher 事件）。
    text.push_str("\n## 账本事件（最近 40 条）\n\n");
    let skipped = [
        "injection",
        "workspace_change",
        "todo_update",
        "usage_event",
        "git_commit",
        "commit_proposal",
    ];
    let mut count = 0;
    for e in entries
        .iter()
        .rev()
        .filter(|e| e.project == project.name && !skipped.contains(&e.kind.as_str()))
        .take(40)
    {
        count += 1;
        text.push_str(&format!(
            "- {} · {} · {} · {}\n",
            e.timestamp,
            if e.agent.is_empty() { "—" } else { &e.agent },
            e.kind,
            e.summary.replace('\n', " ")
        ));
    }
    if count == 0 {
        text.push_str("暂无账本记录。\n");
    }

    // 5. 会话正文：只导出本地可读的；云端会话明确标注。
    text.push_str(&format!("\n## 会话正文（{} 条）\n\n", sessions.len()));
    if sessions.is_empty() {
        text.push_str("没有找到可读的本地会话。Trae 云端会话与豆包云端聊天不会写入本地，只能看到元数据。\n\n");
    }
    let mut budget = 400_000usize;
    for s in sessions.iter().take(30) {
        text.push_str(&format!(
            "### {} · {}\n\n- 更新时间：{}\n- 消息数：{}\n- Token：{}\n- 目录：{}\n\n",
            s.agent, s.title, s.updated_at, s.message_count, s.tokens, s.cwd
        ));
        if budget == 0 {
            text.push_str("> 导出内容已达上限，后续会话省略。\n\n");
            break;
        }
        let messages = crate::sessions::read_messages(s, 150);
        if messages.is_empty() {
            text.push_str("> 该 Agent 的对话正文不落本地（仅在云端，或本地只有工作区元数据）。\n\n");
            continue;
        }
        for message in messages {
            if budget == 0 {
                text.push_str("> 导出内容已达上限，后续消息省略。\n\n");
                break;
            }
            let body: String = message.text.chars().take(budget).collect();
            budget = budget.saturating_sub(body.chars().count());
            let label = if message.role == "user" { "用户" } else { "AI" };
            text.push_str(&format!("**{}**\n\n{}\n\n---\n\n", label, body));
        }
    }
    let safe: String = project
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let dir = paths::ledger_home().join("exports");
    fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let file = dir.join(format!("{safe}-conversations.md"));
    fs::write(&file, text).map_err(|e| format!("写入整合文件失败：{e}"))?;
    Ok(file.to_string_lossy().into_owned())
}
