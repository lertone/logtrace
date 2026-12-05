use crate::detection;
use crate::models::{InjectedFile, InjectionRecord, Project};
use crate::paths;
use crate::personas;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const MARKER_CURRENT: &str = "<!-- agent-ledger:contract v5 -->";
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

/// Memory files start as a template with empty bullets. Copying that template
/// into every prompt costs tokens and tells the Agent nothing, so only real
/// entries are returned. Files without the stock template are kept as-is.
fn meaningful_memory(path: &str) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    let bullets: Vec<&str> = content
        .lines()
        .map(|line| line.trim())
        .filter(|line| line.starts_with("- ") || line.starts_with("* "))
        .filter(|line| !line[2..].trim().is_empty())
        .collect();
    if !bullets.is_empty() {
        return Some(bullets.join("\n"));
    }
    let stock = content.contains("本文件只记录") || content.contains("共享人设优先级更高");
    if stock {
        return None;
    }
    let trimmed = content.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn persona_section(agent_id: &str) -> String {
    if agent_id == "__universal__" {
        return "**通用契约不携带具体人设**：AGENTS.md 常被多个 Agent 共用，这里不写人设，避免多个「优先级最高」互相冲突。\n".into();
    }
    let links = personas::links_for(agent_id);
    if links.is_empty() {
        return "- 暂无分配的人设池。不要自行编造人设。\n".into();
    }
    let mut out = String::new();
    for link in links {
        out.push_str(&format!("### 公共池「{}」\n\n", link.pool_name));
        if !link.shared_files.is_empty() {
            out.push_str("**共享人设（优先级最高）**\n\n");
            for file in &link.shared_files {
                out.push_str(&format!("- `{file}`\n"));
                if let Some(text) = persona_excerpt(file) {
                    out.push_str(&format!(
                        "<persona-file path=\"{file}\">\n{text}\n</persona-file>\n\n"
                    ));
                }
            }
        }
        let memories: Vec<String> = link
            .own_files
            .iter()
            .filter_map(|file| {
                meaningful_memory(file).map(|text| format!("- `{file}`\n{text}\n"))
            })
            .collect();
        if !memories.is_empty() {
            out.push_str("**专属记忆（只读自己这一份）**\n\n");
            for text in memories {
                out.push_str(&text);
                out.push('\n');
            }
        }
        if !link.attachment_files.is_empty() {
            out.push_str("**人设附件（仅任务需要时读取，不要全盘搜索）**\n\n");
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
        "**技能索引（只列分配给你的技能；触发匹配时再打开对应文件，不要全量加载）**\n\n",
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

/// Compact persona for GUI agents that cannot read files. Shared persona text
/// is kept, but empty memory templates and boilerplate are dropped, and the
/// whole block is capped so a long persona cannot dominate the task prompt.
pub fn runtime_persona(agent_id: &str) -> String {
    let links = personas::links_for(agent_id);
    let mut parts: Vec<String> = Vec::new();
    for link in links {
        for file in &link.shared_files {
            if let Some(text) = persona_excerpt(file) {
                parts.push(text);
            }
        }
        for file in &link.own_files {
            if let Some(text) = meaningful_memory(file) {
                parts.push(format!("长期记忆：{text}"));
            }
        }
    }
    if parts.is_empty() {
        return String::new();
    }
    let body = crate::skills::excerpt(&parts.join("\n\n"), 1000);
    redact_secrets(&format!(
        "\n本次任务人设（来自 Log Trace，优先于项目通用偏好）：\n{body}\n"
    ))
}

/// Skill index for GUI agents. Only names/descriptions/paths are included;
/// the full SKILL.md is never pasted into the task prompt.
pub fn runtime_skill_index(agent_id: &str) -> String {
    let list = crate::skills::for_agent(agent_id);
    if list.is_empty() {
        return String::new();
    }
    let mut out = String::from("\n已分配技能（按需使用；完整内容在文件里，不要一次加载全部）：\n");
    for skill in list {
        out.push_str(&format!(
            "- {}：{}（{}）\n",
            skill.name,
            if skill.description.is_empty() {
                "无描述"
            } else {
                &skill.description
            },
            skill.path
        ));
    }
    redact_secrets(&out)
}

fn global_skills_root(agent_id: &str) -> Option<PathBuf> {
    let home = paths::home();
    let root = match agent_id {
        "claude-code" => home.join(".claude").join("skills"),
        "codex" => home.join(".codex").join("skills"),
        "opencode" => home.join(".config").join("opencode").join("skills"),
        "codebuddy" => home.join(".codebuddy").join("skills"),
        // Vendors without a documented user-level skill directory are not
        // guessed at; their tasks receive a compact skill index instead.
        _ => return None,
    };
    // Only write into config roots the vendor already created. Never invent a
    // directory for an Agent that is not installed.
    root.parent().filter(|dir| dir.is_dir())?;
    Some(root)
}

const MANAGED_SKILL_MARKER: &str = ".logtrace-managed";

/// Copy assigned skills into the Agent's own user-level skills directory.
/// Each copy is marked as managed, so unassigning a skill removes only the
/// files Log Trace created and never touches user-authored skills.
pub fn sync_global_skills(agent_ids: &[String]) -> usize {
    let mut written = 0;
    let mut seen = std::collections::HashSet::new();
    for id in agent_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let Some(root) = global_skills_root(id) else {
            continue;
        };
        let assigned = crate::skills::for_agent(id);
        let names: std::collections::HashSet<String> = assigned
            .iter()
            .map(|skill| format!("logtrace-{}", paths::safe_name(&skill.id)))
            .collect();
        if fs::create_dir_all(&root).is_err() {
            continue;
        }
        for skill in &assigned {
            let dir = root.join(format!("logtrace-{}", paths::safe_name(&skill.id)));
            if fs::create_dir_all(&dir).is_err() {
                continue;
            }
            let file = dir.join("SKILL.md");
            let next = format!(
                "<!-- logtrace:managed-skill v1 -->\n{}",
                fs::read_to_string(&skill.path).unwrap_or_default()
            );
            if fs::read_to_string(&file).unwrap_or_default() != next
                && fs::write(&file, &next).is_ok()
            {
                written += 1;
            }
            let _ = fs::write(dir.join(MANAGED_SKILL_MARKER), id);
        }
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.starts_with("logtrace-") || names.contains(&name) {
                    continue;
                }
                if path.join(MANAGED_SKILL_MARKER).is_file() {
                    let _ = fs::remove_dir_all(&path);
                }
            }
        }
    }
    written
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

/// Global instruction files for Agents with a documented user-level path.
/// Log Trace only appends a managed pointer block, never persona text, and
/// skips Agents whose config directory does not exist.
fn global_instruction_path(agent_id: &str) -> Option<PathBuf> {
    let home = paths::home();
    let path = match agent_id {
        "claude-code" => home.join(".claude").join("CLAUDE.md"),
        "codex" => home.join(".codex").join("AGENTS.md"),
        "gemini-cli" => home.join(".gemini").join("GEMINI.md"),
        "opencode" => home.join(".config").join("opencode").join("AGENTS.md"),
        "qwen" => home.join(".qwen").join("QWEN.md"),
        _ => return None,
    };
    path.parent().filter(|dir| dir.is_dir())?;
    Some(path)
}

const GLOBAL_MARKER_START: &str = "<!-- logtrace:global-persona v1 -->";
const GLOBAL_MARKER_END: &str = "<!-- /logtrace:global-persona -->";

fn global_persona_block(agent_id: &str) -> String {
    let context = paths::agents_dir().join(format!("{}.md", paths::safe_name(agent_id)));
    format!(
        "{GLOBAL_MARKER_START}\n## Log Trace 人设与技能（自动生成）\n\n> 由 Log Trace 维护，修改人设后下一次会话生效；不要编辑或提交本段。\n\n会话开始时读取 `{}`；只有任务需要时再打开里面列出的技能文件。\n{GLOBAL_MARKER_END}",
        context.display()
    )
}

/// Write the pointer block into each Agent's global instruction file, keeping
/// the user's own content and backing the file up before every change. Agents
/// with no persona and no skill get no pointer at all: an unconditional
/// "read this file" line is pure fixed overhead for them.
fn sync_global_instructions(agent_ids: &[String]) -> usize {
    let pool_agents: std::collections::HashSet<String> = personas::list_pools()
        .into_iter()
        .flat_map(|pool| pool.agents)
        .collect();
    let skill_agents: std::collections::HashSet<String> = crate::skills::list()
        .into_iter()
        .flat_map(|skill| skill.agents)
        .collect();
    let mut written = 0;
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for id in agent_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let Some(file) = global_instruction_path(id) else {
            continue;
        };
        let has_context = pool_agents.contains(id) || skill_agents.contains(id);
        let existing = fs::read_to_string(&file).unwrap_or_default();
        let block = if has_context {
            global_persona_block(id)
        } else {
            String::new()
        };
        let updated = if let Some(start) = existing.find(GLOBAL_MARKER_START) {
            let end = existing[start..]
                .find(GLOBAL_MARKER_END)
                .map(|rel| start + rel + GLOBAL_MARKER_END.len())
                .unwrap_or(existing.len());
            let mut text = existing[..start].trim_end().to_string();
            if !block.is_empty() {
                if !text.is_empty() {
                    text.push_str("\n\n");
                }
                text.push_str(&block);
            }
            let suffix = existing[end..].trim_start();
            if !suffix.is_empty() {
                if !text.is_empty() {
                    text.push_str("\n\n");
                }
                text.push_str(suffix);
            }
            text
        } else if block.is_empty() {
            continue;
        } else if existing.trim().is_empty() {
            block
        } else {
            format!("{}\n\n{}", existing.trim_end(), block)
        };
        if updated == existing {
            continue;
        }
        if !existing.trim().is_empty() {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
            let _ = fs::create_dir_all(paths::backups_dir());
            let _ = fs::copy(
                &file,
                paths::backups_dir().join(format!(
                    "global-{}-{stamp}.bak",
                    paths::safe_name(id)
                )),
            );
        }
        let result = if updated.trim().is_empty() {
            fs::remove_file(&file)
        } else {
            fs::write(&file, updated)
        };
        if result.is_ok() {
            written += 1;
        }
    }
    written
}

/// Regenerate `~/.agent-ledger/agents/*.md` and INDEX.md from the current
/// persona/skill configuration. Project contracts only point at these files,
/// so editing a persona never leaves a stale snapshot inside a repository.
///
/// Called from every snapshot build, so a cheap fingerprint of the inputs
/// short-circuits the expensive part: reading and hashing every persona and
/// skill file on each refresh.
pub fn refresh_agent_contexts(agent_ids: &[String]) -> usize {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<Option<(u64, Vec<PathBuf>)>>,
    > = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    // Agents assigned to a persona pool need a context file even if no project
    // currently injects a contract for them.
    let mut ids: Vec<String> = Vec::new();
    for id in agent_ids {
        if !id.is_empty() && !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    for pool in personas::list_pools() {
        for agent in pool.agents {
            if !agent.is_empty() && !ids.contains(&agent) {
                ids.push(agent);
            }
        }
    }
    // Keep previously generated contexts in the loop so removing a persona
    // assignment rewrites the file instead of leaving stale persona text.
    if let Ok(entries) = fs::read_dir(paths::agents_dir()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let Some(stem) = path.file_stem().map(|s| s.to_string_lossy().into_owned()) else {
                continue;
            };
            if stem == "INDEX" || ids.iter().any(|id| paths::safe_name(id) == stem) {
                continue;
            }
            ids.push(stem);
        }
    }
    let signature = contexts_signature(&ids);
    if let Ok(guard) = cache.lock() {
        if let Some((sig, files)) = guard.as_ref() {
            if *sig == signature && files.iter().all(|p| p.is_file()) {
                sync_global_skills(&ids);
                sync_global_instructions(&ids);
                return 0;
            }
        }
    }
    let (written, files) = write_agent_contexts(&ids);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((signature, files));
    }
    sync_global_skills(&ids);
    sync_global_instructions(&ids);
    written
}

/// Fingerprint of every file that can change a generated context: persona
/// pool metadata, persona files, assignments and skill frontmatter. Only file
/// names plus size/mtime are hashed, not contents.
fn contexts_signature(agent_ids: &[String]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    agent_ids.hash(&mut hasher);
    let mut files: Vec<PathBuf> = vec![paths::personas_dir().join("pools.json")];
    collect_meta_files(&paths::personas_dir().join("pools"), 3, &mut files);
    if let Ok(entries) = fs::read_dir(paths::skills_dir()) {
        for entry in entries.flatten() {
            let path = entry.path().join("SKILL.md");
            if path.is_file() {
                files.push(path);
            }
        }
    }
    files.sort();
    for path in files {
        path.hash(&mut hasher);
        if let Ok(meta) = fs::metadata(&path) {
            meta.len().hash(&mut hasher);
            if let Ok(modified) = meta.modified() {
                modified.hash(&mut hasher);
            }
        }
    }
    hasher.finish()
}

fn collect_meta_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_meta_files(&path, depth - 1, out);
        } else {
            out.push(path);
        }
    }
}

fn write_agent_contexts(agent_ids: &[String]) -> (usize, Vec<PathBuf>) {
    let dir = paths::agents_dir();
    if fs::create_dir_all(&dir).is_err() {
        return (0, Vec::new());
    }
    let mut written = 0;
    let mut outputs: Vec<PathBuf> = Vec::new();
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
        outputs.push(path.clone());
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
    outputs.push(index_path.clone());
    if fs::read_to_string(&index_path).unwrap_or_default() != index {
        if fs::write(&index_path, index).is_ok() {
            written += 1;
        }
    }
    (written, outputs)
}

fn contract_body(project_name: &str, _agent_id: &str, agent_name: &str) -> String {
    let brief_name = paths::project_brief_file(project_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{project_name}.md"));
    let todos_name = paths::project_todos_file(project_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("{project_name}.todos.md"));
    format!(
        r#"{MARKER_CURRENT}
## Agent Ledger 记账契约（自动记录 · v5）

> 本段由 Log Trace 维护，为 `{project_name}` 建立记录契约；请保留标记行。

**会话开始时**

- 只有任务含 `todo:<id>` 或用户明确要求接手时，才读取 `~/.agent-ledger/inbox/{brief_name}` 与 `~/.agent-ledger/inbox/{todos_name}` 各一次；普通对话不读任何文件。
- 人设、记忆和技能已在全局指令或任务提示中给出，不要为找它们搜索用户目录。

**完成时（只写一次）**

- 有 `todo:<id>`：只在项目根目录写 `.logtrace/todo-<id>.json`，内容 `{{"status":"done","summary":"一句话结果"}}`。Log Trace 会自动把它合并成 `todo_update`，不要重复写账本。
- 普通任务：向 `~/.agent-ledger/ledger.jsonl` 追加一行 `{{"type":"agent_record","timestamp":"ISO8601","project":"{project_name}","agent":"{agent_name}","summary":"一句话结果"}}`。
- 账本追加只执行一次；命令没有输出也算成功，不要重复追加，也不要用 Set-Content 覆盖。
- 尽量把任务结果和账本记录放在相邻的两次写入里；不要做额外检查（Test-Path、列目录、读上下文）。
- 版本号、改动行数和文件数由 Log Trace 自动补全；不要为此执行 git 统计命令。
- 不要自行 commit / push / release；不要写入、读取或上传任何密钥。

没有实质产出时不写记录，不要编造未发生的操作。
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
    fn contract_is_short_and_does_not_force_context_reads() {
        let body = contract_body("demo", "claude-code", "Claude Code");
        assert!(!body.contains("<persona-file"));
        assert!(body.contains("contract v5"));
        // A plain chat must not read INDEX/persona/inbox files.
        assert!(!body.contains("INDEX.md"));
        // The expensive git-derived fields are now filled by Log Trace.
        assert!(!body.contains("git rev-parse"));
        assert!(body.contains(".logtrace/todo-<id>.json"));
        assert!(body.len() < 1600, "contract v5 is too long: {}", body.len());
    }
}
