use crate::detection;
use crate::models::{InjectedFile, InjectionRecord, Project};
use crate::paths;
use crate::personas;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const MARKER_CURRENT: &str = "<!-- agent-ledger:contract v4 -->";
pub const MARKER_PREFIX: &str = "<!-- agent-ledger:contract";
pub const MARKER_END: &str = "<!-- /agent-ledger:contract -->";
const LEGACY_TAIL: &str = "没有实质性产出时不要写记录，不要编造未发生的操作。";

/// Byte range of the managed contract block. New contracts have an explicit
/// end marker. Older contracts used "marker to EOF"; for those we stop after
/// the known final sentence so user text appended after the contract survives.
fn managed_range(content: &str) -> Option<(usize, usize)> {
    let start = content.find(MARKER_PREFIX)?;
    if let Some(rel) = content[start..].find(MARKER_END) {
        return Some((start, start + rel + MARKER_END.len()));
    }
    if let Some(rel) = content[start..].find(LEGACY_TAIL) {
        return Some((start, start + rel + LEGACY_TAIL.len()));
    }
    Some((start, content.len()))
}

#[derive(Clone)]
pub struct Target {
    pub id: String,
    pub name: String,
    pub instruction: String,
    pub mdc: bool,
}

pub fn target(agent_id: &str) -> Option<Target> {
    if agent_id == "__universal__" {
        return Some(Target {
            id: "__universal__".into(),
            name: "通用契约".into(),
            instruction: "AGENTS.md".into(),
            mdc: false,
        });
    }
    if let Some(a) = detection::find(agent_id) {
        return Some(Target {
            id: a.id.to_string(),
            name: a.name.to_string(),
            instruction: a.instruction.to_string(),
            mdc: a.instruction.ends_with(".mdc"),
        });
    }
    // Dynamically discovered agents have no vendor-specific instruction file;
    // fall back to the widely supported AGENTS.md so they can still be injected.
    if agent_id.starts_with("found-") {
        return Some(Target {
            id: agent_id.to_string(),
            name: detection::agent_name(agent_id),
            instruction: "AGENTS.md".into(),
            mdc: false,
        });
    }
    None
}

/// Some Agents support more than one instruction location. Qoder in particular
/// is often asked about AGENTS.md, so write both its native rules file and the
/// widely supported AGENTS.md.
pub fn targets(agent_id: &str) -> Vec<Target> {
    let Some(primary) = target(agent_id) else {
        return Vec::new();
    };
    let mut out = vec![primary.clone()];
    if matches!(agent_id, "qoder" | "qoder-cn") && primary.instruction != "AGENTS.md" {
        out.push(Target {
            id: primary.id.clone(),
            name: primary.name.clone(),
            instruction: "AGENTS.md".into(),
            mdc: false,
        });
    }
    out
}

pub fn instructions_for(agent_id: &str) -> Vec<String> {
    targets(agent_id).into_iter().map(|t| t.instruction).collect()
}

fn persona_excerpt(path: &str) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return None;
    }
    let limit = 4000usize;
    let mut text: String = trimmed.chars().take(limit).collect();
    if trimmed.chars().count() > limit {
        text.push_str("\n\n…（内容过长已截断，请直接打开文件读取剩余部分）");
    }
    Some(text)
}

fn persona_section(agent_id: &str) -> String {
    if agent_id == "__universal__" {
        return "**通用契约不携带具体人设**：AGENTS.md 常被多个 Agent 共用，而不同 Agent 可能属于不同人设池。这里不写任何人设，避免多个“优先级最高”的人设互相冲突。请给具体 Agent 注入各自的契约，或在 Log Trace 启动任务时由运行时注入人设。\n".into();
    }
    let links = personas::links_for(agent_id);
    if links.is_empty() {
        return "- 暂无分配的人设池。如果你确定用户拖入过 Agent，请提醒用户在 Log Trace 里重新分配或点「同步人设到最近项目」，不要自行编造人设。\n".into();
    }
    let mut out = String::new();
    out.push_str("**启动检查（不可跳过）**：先读完下面的共享人设全文，再读你的专属记忆；不要只读 inbox，也不要凭记忆认为池为空。若下面没有全文，立即重新打开本文件并告知用户「人设未注入」，不要跳过。\n\n");
    out.push_str("**路径规则**：人设、记忆和附件都已给出绝对路径。只读取下面明确列出的文件，禁止在用户目录或全盘搜索 `persona`、`人设`、`SKILL.md` 之类的文件；附件只在任务确实需要时读取。\n\n");
    for link in links {
        out.push_str(&format!("### 公共池「{}」", link.pool_name));
        if !link.agents.is_empty() {
            out.push_str(&format!("（成员：{}）", link.agents.join("、")));
        }
        out.push_str("\n\n");
        if link.shared_files.is_empty() && link.own_files.is_empty() {
            out.push_str("- 暂无文件\n");
            continue;
        }
        if !link.shared_files.is_empty() {
            out.push_str("**共享人设（所有成员必须全部读取，优先级最高）**\n\n");
            for file in &link.shared_files {
                out.push_str(&format!("- `{file}`\n"));
                if let Some(text) = persona_excerpt(file) {
                    out.push_str(&format!("<persona-file path=\"{file}\">\n{text}\n</persona-file>\n\n"));
                } else {
                    out.push_str("  - 文件为空或无法读取，请直接打开该路径确认。\n");
                }
            }
        }
        if !link.own_files.is_empty() {
            out.push_str("**你的专属记忆（只读自己这一份，不要读取其他 agent-*.md）**\n\n");
            for file in &link.own_files {
                out.push_str(&format!("- `{file}`\n"));
                if let Some(text) = persona_excerpt(file) {
                    out.push_str(&format!("<persona-file path=\"{file}\">\n{text}\n</persona-file>\n\n"));
                }
            }
        }
        if !link.attachment_files.is_empty() {
            out.push_str("**人设附件（按需读取，禁止全盘搜索）**\n\n");
            out.push_str("这些文件属于当前人设池。只有任务确实需要图片/文档内容时才读取对应路径；不要递归扫描整个目录。\n\n");
            for file in &link.attachment_files {
                out.push_str(&format!("- `{file}`\n"));
            }
            out.push('\n');
        }
    }
    out
}

fn skills_section(agent_id: &str) -> String {
    // Only skills assigned to this exact Agent. The universal AGENTS.md used to
    // list every skill, which let one Agent pick up another Agent's skill.
    let list = crate::skills::for_agent(agent_id);
    if list.is_empty() {
        return if agent_id == "__universal__" {
            "**技能索引**：通用契约不绑定专属技能。按任务需要读取即可，不要一次性展开全部。\n\n".into()
        } else {
            "**技能索引**：当前没有分配专属技能。确有必要时可以读取其他 SKILL.md，但不要默认加载全部。\n\n".into()
        };
    }
    let mut out = String::from(
        "**技能索引（下列技能分配给你；触发条件匹配时按对应 SKILL.md 执行。其他技能确有必要可以读取，但不要默认加载全部，也不要把别的 Agent 的专属技能当成自己的）**\n\n",
    );
    for skill in list {
        out.push_str(&format!(
            "- **{}**：{}（触发：{}）\n  - `{}`\n",
            skill.name,
            if skill.description.is_empty() {
                "无描述"
            } else {
                &skill.description
            },
            if skill.triggers.is_empty() {
                "按任务需要"
            } else {
                &skill.triggers
            },
            skill.path
        ));
    }
    out.push('\n');
    out
}

/// Persona text injected into the task prompt at launch time. This is the
/// fallback for agents that do not reload project instruction files, and for
/// GUI/desktop agents that never read AGENTS.md at all.
pub fn runtime_persona(agent_id: &str) -> String {
    let links = personas::links_for(agent_id);
    if links.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        "\n本次运行的人设（来自 Log Trace 人设池，优先于项目通用偏好，但不得违反共享身份）：\n",
    );
    for link in links {
        out.push_str(&format!("\n## 人设池「{}」\n", link.pool_name));
        for file in link.shared_files.iter().chain(link.own_files.iter()) {
            if let Some(text) = persona_excerpt(file) {
                out.push_str(&format!("\n{text}\n"));
            }
        }
        if !link.attachment_files.is_empty() {
            out.push_str("\n附件路径（按需读取）：\n");
            for file in &link.attachment_files {
                out.push_str(&format!("- `{file}`\n"));
            }
        }
    }
    redact_secrets(&out)
}

/// Skills embedded into the task prompt for GUI agents that cannot open the
/// skill files. Only this Agent's assigned skills are included.
pub fn runtime_skills(agent_id: &str) -> String {
    let list = crate::skills::for_agent(agent_id);
    if list.is_empty() {
        return String::new();
    }
    let mut out =
        String::from("\n本次运行分配给你的技能（触发匹配时按需使用；其他技能确有必要可以读取，但不要默认加载全部）：\n");
    let mut budget = 12_000usize;
    for skill in list {
        if budget == 0 {
            break;
        }
        let text = crate::skills::excerpt(&skill.content, 3000);
        budget = budget.saturating_sub(text.chars().count());
        out.push_str(&format!(
            "\n<skill name=\"{}\" path=\"{}\">\n{}\n</skill>\n",
            skill.name, skill.path, text
        ));
    }
    redact_secrets(&out)
}

/// Persona files may contain tokens or keys. They must never be copied into a
/// project repository or the generated context files verbatim.
fn redact_secrets(text: &str) -> String {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})",
        )
        .expect("secret regex")
    });
    re.replace_all(text, "[REDACTED]").into_owned()
}

fn agent_context(agent_id: &str) -> String {
    let name = if agent_id == "__universal__" {
        "通用".to_string()
    } else {
        let detected = detection::agent_name(agent_id);
        if detected.is_empty() {
            agent_id.to_string()
        } else {
            detected
        }
    };
    let mut out = format!(
        "# Agent 上下文 · {name}\n\n> 由 Log Trace 自动生成，请勿编辑，也不要提交到项目仓库。\n> 人设、记忆或技能变更后会自动重写本文件。\n\n"
    );
    out.push_str(&persona_section(agent_id));
    out.push('\n');
    out.push_str(&skills_section(agent_id));
    redact_secrets(&out)
}

/// Regenerate `~/.agent-ledger/agents/*.md` and INDEX.md from the current
/// persona/skill configuration. Project contracts only point at these files,
/// so editing a persona never leaves a stale snapshot inside a repository.
pub fn refresh_agent_contexts(agent_ids: &[String]) -> usize {
    let dir = paths::agents_dir();
    if fs::create_dir_all(&dir).is_err() {
        return 0;
    }
    let mut written = 0;
    let mut index = String::from(
        "# Agent 上下文索引\n\n> 由 Log Trace 生成。先按你的产品名找到对应文件，再完整读取；不要提交到项目仓库。\n\n| Agent | 文件 |\n|---|---|\n",
    );
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for id in agent_ids {
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let file = format!("{}.md", paths::safe_name(id));
        let path = dir.join(&file);
        let content = agent_context(id);
        if fs::read_to_string(&path).unwrap_or_default() != content {
            if fs::write(&path, &content).is_ok() {
                written += 1;
            }
        }
        let name = if id == "__universal__" {
            "通用".to_string()
        } else {
            let detected = detection::agent_name(id);
            if detected.is_empty() {
                id.clone()
            } else {
                detected
            }
        };
        index.push_str(&format!("| {} (`{}`) | `{}` |\n", name, id, path.display()));
    }
    index.push_str("\n匹配不到时只使用项目契约，不要猜测或读取其他 Agent 的文件。\n");
    let index_path = dir.join("INDEX.md");
    if fs::read_to_string(&index_path).unwrap_or_default() != index {
        if fs::write(&index_path, index).is_ok() {
            written += 1;
        }
    }
    written
}

fn contract_body(project_name: &str, agent_id: &str, agent_name: &str) -> String {
    let brief_name = paths::project_brief_file(project_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{project_name}.md"));
    let todos_name = paths::project_todos_file(project_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{project_name}.todos.md"));
    let context_path = paths::agents_dir().join(format!("{}.md", paths::safe_name(agent_id)));
    let context_hint = if agent_id == "__universal__" {
        "读取 `~/.agent-ledger/agents/INDEX.md`，按你的产品名找到对应文件并完整读取。".to_string()
    } else {
        format!(
            "读取 `~/.agent-ledger/agents/INDEX.md`；本契约对应 `{agent_name}`，通常是 `{}`。如果你实际运行的是别的 Agent，以 INDEX.md 中的文件为准。",
            context_path.display()
        )
    };
    format!(
        r#"{MARKER_CURRENT}
## Agent Ledger 记账契约（自动记录 · v4）

> 本小节由 Log Trace 注入，为 `{project_name}` 项目建立记录契约；请保留标记行。
> 契约版本 v4。Log Trace 启动或刷新时会自动替换本段，不需要手工维护。

**会话开始时**

1. 读取 `~/.agent-ledger/inbox/{brief_name}`（若存在），执行其中未完成的交代。
2. 读取 `~/.agent-ledger/inbox/{todos_name}`（若存在），这是当前待办清单，每条都带有 `todo:<id>`。
3. 读取你的 Agent 上下文文件（人设、专属记忆、技能）。该文件由 Log Trace 维护，会随配置自动更新；不要把它复制进项目，也不要提交到 Git。

**你的 Agent 上下文**

{context_hint}
**待办状态回写**：开始处理某条待办时，追加一条
`{{"timestamp":"ISO8601","project":"{project_name}","agent":"{agent_name}","type":"todo_update","todo_id":"<id>","status":"doing"}}`；
完成后追加同样结构、`status` 为 `"done"` 的记录。不要修改 ledger.jsonl 中已有的行。

**每完成一个任务 / 一条待办时**，向本地账本追加 **一条** JSON 汇总（**只追加，绝不覆盖**）：

`~/.agent-ledger/ledger.jsonl`

> 重要：按「任务执行次数」记录，不要按文件变化逐条记录，也不要每次改文件就写一条。一个任务结束只写一条总结。

字段要求：

- `timestamp`: ISO8601 时间
- `project`: "{project_name}"
- `agent`: "{agent_name}"（或你的实际名称）
- `summary`: 这次任务做了什么、结果如何（一句话，≤80 字）
- `version_tag`: 执行 `git rev-parse --short HEAD` 的结果；没有 commit 填 "unversioned"
- `files_touched`: 本次任务修改的主要文件路径数组
- `next_step`: 用户留下的明确下一步；没有则留空字符串
- `change_scale`: 执行 `git diff --shortstat` 或 `git diff --cached --shortstat`，格式 {{"lines": N, "files": N}}
- `type`: "agent_record"

**版本节点**以 Git 提交为准：一个 commit 对应一个版本节点；不要把文件变动当作版本节点。

**需要提交时**：不要自行执行 commit / push / release，而是追加一条建议记录：

- `type`: "commit_proposal"
- `message`: 建议的 commit message
- `summary`: 变更摘要
- `files_touched`: 涉及文件
- `change_scale`: 同上

安全要求（全局生效，不依赖本文件）：不要写入、读取或上传任何密钥、Token、私钥；Log Trace 会在提交与推送前执行确定性敏感扫描，并阻断超限提交与未授权推送。不要尝试绕过 `.git/hooks`。

没有实质性产出时不要写记录，不要编造未发生的操作。
{MARKER_END}
"#
    )
}

fn contract_block(project_name: &str, t: &Target) -> String {
    let body = contract_body(project_name, &t.id, &t.name);
    if t.mdc {
        format!(
            "---\ndescription: Agent Ledger 自动记账契约（由 Log Trace 注入）\nalwaysApply: true\n---\n\n{body}"
        )
    } else {
        body
    }
}

pub fn contract_preview(project_name: &str) -> String {
    let universal = Target {
        id: "__universal__".into(),
        name: "通用契约".into(),
        instruction: "AGENTS.md".into(),
        mdc: false,
    };
    contract_block(project_name, &universal)
}

fn target_path(project_path: &str, t: &Target) -> PathBuf {
    Path::new(project_path).join(t.instruction.replace('/', std::path::MAIN_SEPARATOR_STR))
}

fn inspect(project_path: &str, t: &Target) -> InjectedFile {
    let file = target_path(project_path, t);
    let exists = file.exists();
    let content = if exists {
        fs::read_to_string(&file).unwrap_or_default()
    } else {
        String::new()
    };
    let injected = content.contains(MARKER_CURRENT);
    let outdated = content.contains(MARKER_PREFIX) && !injected;
    InjectedFile {
        agent_id: t.id.clone(),
        agent_name: t.name.clone(),
        file: file.to_string_lossy().into_owned(),
        exists,
        injected,
        outdated,
    }
}

pub fn is_injected(project_path: &str, agent_id: &str) -> InjectedFile {
    let list = targets(agent_id);
    if list.is_empty() {
        return InjectedFile::default();
    }
    for t in &list {
        let file = inspect(project_path, t);
        if file.injected {
            return file;
        }
    }
    inspect(project_path, &list[0])
}

pub fn load_records() -> Vec<InjectionRecord> {
    fs::read_to_string(paths::injections_file())
        .ok()
        .and_then(|c| serde_json::from_str(&c).ok())
        .unwrap_or_default()
}

fn append_record(record: &InjectionRecord) {
    let mut records = load_records();
    records.push(record.clone());
    if records.len() > 500 {
        let drop = records.len() - 500;
        records.drain(0..drop);
    }
    if let Ok(json) = serde_json::to_string_pretty(&records) {
        let _ = fs::write(paths::injections_file(), json);
    }
}

fn prune_backups(prefix: &str, keep: usize) {
    let Ok(entries) = fs::read_dir(paths::backups_dir()) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(prefix))
        .filter_map(|e| {
            let p = e.path();
            let t = e.metadata().ok()?.modified().ok()?;
            Some((t, p))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = fs::remove_file(p);
    }
}

fn backup(project: &Project, file: &Path) -> Option<String> {
    if !file.exists() {
        return None;
    }
    let name = file
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "instruction".to_string());
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let prefix = format!("{}-{}-", project.name, name);
    let target = paths::backups_dir().join(format!("{prefix}{stamp}.bak"));
    fs::copy(file, &target).ok()?;
    let keep = crate::ledger::load_config().backup_keep.clamp(1, 50) as usize;
    prune_backups(&prefix, keep);
    Some(target.to_string_lossy().into_owned())
}

fn inject_one(project: &Project, t: &Target, force: bool) -> Result<InjectionRecord, String> {
    let file = target_path(&project.path, t);
    let existing = fs::read_to_string(&file).unwrap_or_default();
    let marker_pos = existing.find(MARKER_PREFIX);
    let has_current = existing.contains(MARKER_CURRENT);

    if has_current && !force {
        let rec = InjectionRecord {
            agent_id: t.id.clone(),
            agent_name: t.name.clone(),
            file: file.to_string_lossy().into_owned(),
            action: "skipped".into(),
            detail: "已存在记账契约，跳过（可用强制刷新）".into(),
            timestamp: paths::now_iso(),
        };
        append_record(&rec);
        return Ok(rec);
    }

    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let backup_path = backup(project, &file);
    let block = contract_block(&project.name, t);

    let (prefix, suffix) = match managed_range(&existing) {
        Some((start, end)) => (
            existing[..start].trim_end().to_string(),
            existing[end..].trim_start().to_string(),
        ),
        None if existing.trim().is_empty() => (String::new(), String::new()),
        None => (existing.trim_end().to_string(), String::new()),
    };
    let mut content = String::new();
    if !prefix.is_empty() {
        content.push_str(&prefix);
        content.push_str("\n\n");
    }
    content.push_str(&block);
    if !suffix.is_empty() {
        content.push_str("\n\n");
        content.push_str(&suffix);
    }

    let mut f = fs::File::create(&file).map_err(|e| format!("写入失败：{e}"))?;
    f.write_all(content.as_bytes())
        .map_err(|e| format!("写入失败：{e}"))?;

    let action = if marker_pos.is_some() {
        "updated"
    } else if !existing.is_empty() {
        "appended"
    } else {
        "created"
    };
    let rec = InjectionRecord {
        agent_id: t.id.clone(),
        agent_name: t.name.clone(),
        file: file.to_string_lossy().into_owned(),
        action: action.into(),
        detail: backup_path
            .map(|b| format!("已备份原文件至 {b}"))
            .unwrap_or_else(|| "新建文件".into()),
        timestamp: paths::now_iso(),
    };
    append_record(&rec);
    Ok(rec)
}

pub fn inject(
    project: &Project,
    agent_ids: &[String],
    force: bool,
) -> Result<Vec<InjectionRecord>, String> {
    if !Path::new(&project.path).is_dir() {
        return Err(format!("项目目录不存在：{}", project.path));
    }
    let mut out = Vec::new();
    refresh_agent_contexts(agent_ids);
    for id in agent_ids {
        let list = targets(id);
        if list.is_empty() {
            out.push(InjectionRecord {
                agent_id: id.clone(),
                agent_name: id.clone(),
                file: String::new(),
                action: "skipped".into(),
                detail: "未知 Agent，已忽略".into(),
                timestamp: paths::now_iso(),
            });
            continue;
        }
        for t in &list {
            out.push(inject_one(project, t, force)?);
        }
    }
    Ok(out)
}

/// Refresh already-injected contract blocks in place (contract text upgrades,
/// such as the inbox file-name fix). Only the marker section is replaced; any
/// user content above it is preserved. Files without a marker are untouched.
pub fn refresh_existing(project: &Project) -> usize {
    // Refresh every Agent that was ever injected into this project, not only
    // the ones currently listed on the project. Manual injections otherwise
    // kept an old contract version forever.
    let mut agent_ids = project.agents.clone();
    let prefix = project.path.replace('/', "\\").to_lowercase();
    for record in load_records() {
        let file = record.file.replace('/', "\\").to_lowercase();
        if file.starts_with(&prefix) && !agent_ids.contains(&record.agent_id) {
            agent_ids.push(record.agent_id);
        }
    }
    agent_ids.push("__universal__".to_string());
    refresh_agent_contexts(&agent_ids);
    let mut list: Vec<Target> = agent_ids.iter().flat_map(|id| targets(id)).collect();
    // A project may have injected the universal AGENTS.md without listing
    // "__universal__" in agents; if the block is ours, keep it up to date too.
    list.push(Target {
        id: "__universal__".into(),
        name: "通用契约".into(),
        instruction: "AGENTS.md".into(),
        mdc: false,
    });
    let mut seen_files: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut updated = 0;
    for t in &list {
        // Specific agents win over the universal fallback when they share the
        // same file (e.g. Codex and Doubao both read AGENTS.md).
        let key = t.instruction.replace('/', "\\").to_lowercase();
        if !seen_files.insert(key) {
            continue;
        }
        let file = target_path(&project.path, t);
        let Ok(existing) = fs::read_to_string(&file) else {
            continue;
        };
        let Some((start, end)) = managed_range(&existing) else {
            continue;
        };
        let prefix = existing[..start].trim_end();
        let suffix = existing[end..].trim_start();
        let block = contract_block(&project.name, t);
        let mut next = String::new();
        if !prefix.is_empty() {
            next.push_str(prefix);
            next.push_str("\n\n");
        }
        next.push_str(&block);
        if !suffix.is_empty() {
            next.push_str("\n\n");
            next.push_str(suffix);
        }
        if next != existing {
            let _ = backup(project, &file);
            if fs::write(&file, next).is_ok() {
                updated += 1;
            }
        }
    }
    updated
}

/// Remove the injected contract section (from marker to EOF) for one target file.
/// Returns the instruction path that was cleaned so the caller can detach all agents sharing it.
pub fn remove_contract(project: &Project, agent_id: &str) -> Result<(InjectionRecord, String), String> {
    let list = targets(agent_id);
    if list.is_empty() {
        return Err("未知 Agent".into());
    }
    let mut last: Option<InjectionRecord> = None;
    for t in &list {
        let file = target_path(&project.path, t);
        if !file.exists() {
            continue;
        }
        let existing = fs::read_to_string(&file).map_err(|e| e.to_string())?;
        let Some((start, end)) = managed_range(&existing) else {
            continue;
        };
        let _ = backup(project, &file);
        let before = existing[..start].trim_end();
        let after = existing[end..].trim_start();
        let mut rest = String::new();
        if !before.is_empty() {
            rest.push_str(before);
        }
        if !after.is_empty() {
            if !rest.is_empty() {
                rest.push_str("\n\n");
            }
            rest.push_str(after);
        }
        if rest.trim().is_empty() {
            fs::remove_file(&file).map_err(|e| format!("删除文件失败：{e}"))?;
        } else {
            fs::write(&file, format!("{}\n", rest.trim_end()))
                .map_err(|e| format!("写入失败：{e}"))?;
        }
        let rec = InjectionRecord {
            agent_id: t.id.clone(),
            agent_name: t.name.clone(),
            file: file.to_string_lossy().into_owned(),
            action: "removed".into(),
            detail: "已移除记账契约段落（保留原有内容）".into(),
            timestamp: paths::now_iso(),
        };
        append_record(&rec);
        last = Some(rec);
    }
    last.map(|rec| (rec, list[0].instruction.clone()))
        .ok_or_else(|| "目标指令文件不存在或没有契约标记，已放弃自动删除".into())
}

pub fn cleanup_backups(keep: usize) -> crate::models::CleanupResult {
    let keep = keep.max(1);
    let Ok(entries) = fs::read_dir(paths::backups_dir()) else {
        return crate::models::CleanupResult::default();
    };
    let mut groups: std::collections::HashMap<String, Vec<(std::time::SystemTime, PathBuf, u64)>> =
        std::collections::HashMap::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        // Backup names end with "-YYYYMMDD-HHMMSS.mmm.bak"; strip the last two segments.
        let parts: Vec<&str> = name.split('-').collect();
        let prefix = if parts.len() >= 3 {
            parts[..parts.len() - 2].join("-")
        } else {
            name.clone()
        };
        groups.entry(prefix).or_default().push((
            meta.modified().unwrap_or(std::time::UNIX_EPOCH),
            p,
            meta.len(),
        ));
    }
    let mut removed = 0;
    let mut freed = 0;
    for (_, mut files) in groups {
        files.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, path, size) in files.into_iter().skip(keep) {
            if fs::remove_file(path).is_ok() {
                removed += 1;
                freed += size;
            }
        }
    }
    crate::models::CleanupResult { removed, freed }
}

pub fn backup_stats() -> (usize, u64) {
    let Ok(entries) = fs::read_dir(paths::backups_dir()) else {
        return (0, 0);
    };
    let mut count = 0;
    let mut size = 0;
    for e in entries.flatten() {
        if let Ok(meta) = e.metadata() {
            if meta.is_file() {
                count += 1;
                size += meta.len();
            }
        }
    }
    (count, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_never_reach_generated_context() {
        let fake_pat = format!("github_pat_{}", "1".repeat(30));
        let fake_sk = format!("sk-{}", "a".repeat(26));
        let text = format!("token {fake_pat} and {fake_sk}");
        let redacted = redact_secrets(&text);
        assert!(!redacted.contains(&fake_pat));
        assert!(!redacted.contains(&fake_sk));
        assert!(redacted.contains("[REDACTED]"));
    }

    #[test]
    fn contract_points_to_agent_context_instead_of_embedding_persona() {
        let body = contract_body("demo", "claude-code", "Claude Code");
        assert!(body.contains("agents/INDEX.md"));
        assert!(!body.contains("<persona-file"));
        assert!(body.contains("contract v4"));
    }
}
