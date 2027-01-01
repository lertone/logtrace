use crate::detection;
use crate::models::{InjectedFile, InjectionRecord, Project};
use crate::paths;
use crate::personas;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const MARKER_CURRENT: &str = "<!-- agent-ledger:contract v6 -->";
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
    // User-declared profiles may not be in the static registry. They still get
    // the accounting contract through the universal AGENTS.md fallback; the
    // profile decides where persona and native skills go.
    if let Some(profile) = crate::agent_profiles::get(agent_id) {
        return Some(Target {
            id: profile.id,
            name: profile.name,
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
    // 人设只保留身份、语气与边界，常驻块越小越好；完整内容留在文件里按需读取。
    let limit = 1200usize;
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

/// A few high-value memory lines stay resident; everything else is read from
/// the memory file on demand. A line is pinned when it sits under `## 置顶` /
/// `## pinned`, or carries a `[pin]` marker.
fn pinned_memory(path: &str, limit: usize) -> Vec<String> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    let mut in_pin_section = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("## ") {
            let title = trimmed.trim_start_matches('#').trim().to_lowercase();
            in_pin_section = title.starts_with("置顶") || title.starts_with("pinned");
            continue;
        }
        let bullet = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .map(str::trim)
            .unwrap_or("");
        if bullet.is_empty() {
            continue;
        }
        let explicitly_pinned = bullet.starts_with("[pin]")
            || bullet.starts_with("【置顶】")
            || bullet.starts_with("(pin)");
        if !in_pin_section && !explicitly_pinned {
            continue;
        }
        let text = bullet
            .trim_start_matches("[pin]")
            .trim_start_matches("【置顶】")
            .trim_start_matches("(pin)")
            .trim();
        if text.is_empty() || text.chars().count() < 4 {
            continue;
        }
        let mut clipped: String = text.chars().take(160).collect();
        if text.chars().count() > 160 {
            clipped.push('…');
        }
        out.push(clipped);
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// Resident memory block: a couple of pinned lines plus a pointer. The full
/// memory stays in the file so it does not inflate every prompt.
fn resident_memory_block(link: &crate::personas::PersonaLink) -> String {
    let mut pins: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    for file in link.memory_files.iter().chain(link.own_files.iter()) {
        files.push(file.clone());
        if pins.len() < 3 {
            for line in pinned_memory(file, 3 - pins.len()) {
                if !pins.contains(&line) {
                    pins.push(line);
                }
            }
        }
    }
    if files.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    if !pins.is_empty() {
        out.push_str("**置顶记忆**\n");
        for line in &pins {
            out.push_str(&format!("- {line}\n"));
        }
    }
    out.push_str("**长期记忆按需读取**（不要全盘搜索）\n");
    for file in &files {
        out.push_str(&format!("- `{file}`\n"));
    }
    out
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
        if !link.memory_files.is_empty() {
            out.push_str("**共享记忆（按需读取，不要整段背下来）**\n\n");
            for file in &link.memory_files {
                out.push_str(&format!("- `{file}`\n"));
                if let Some(text) = meaningful_memory(file) {
                    out.push_str(&format!("{text}\n\n"));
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
            out.push_str("**专属记忆（只读自己这一份，按需读取）**\n\n");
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
        "**技能索引（只列分配给你的技能。任务描述命中下面的触发词时，必须先打开对应 SKILL.md 读取流程再执行；未命中时不要全量加载）**\n\n",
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
        // 技能附件（模板、示例、脚本）也要让 Agent 知道路径，否则等于没加。
        for file in &skill.files {
            out.push_str(&format!("  - 附件 `{}`：`{}`\n", file.name, file.path));
        }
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
        let memory = resident_memory_block(&link);
        if !memory.trim().is_empty() {
            parts.push(memory);
        }
    }
    if parts.is_empty() {
        return String::new();
    }
    let body = crate::skills::excerpt(&parts.join("\n\n"), 1200);
    redact_secrets(&format!(
        "\n本次任务人设（来自 Log Trace；说话方式、决策方式和工作习惯必须遵循，优先于项目通用偏好）：\n{body}\n"
    ))
}

/// Skill index for GUI agents. Only names/descriptions/paths are included;
/// the full SKILL.md is never pasted into the task prompt.
pub fn runtime_skill_index(agent_id: &str) -> String {
    let list = crate::skills::for_agent(agent_id);
    if list.is_empty() {
        return String::new();
    }
    let mut out = String::from("\n已分配技能（任务命中触发词时先读取对应 SKILL.md 再执行；完整内容在文件里，不要一次加载全部）：\n");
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

/// 该 Agent 的常驻人设/技能是否已经落在它默认会读取的文件里：
/// 全局 instructions、原生技能目录，或同步到项目里的 persona 规则文件。
/// 已有文件入口时任务提示不再重复塞常驻人设，避免同一份内容在提示词里重复出现。
pub fn resident_context_on_files(agent_id: &str, project_path: &str) -> bool {
    let has_persona = !personas::links_for(agent_id).is_empty();
    let has_skills = !crate::skills::for_agent(agent_id).is_empty();
    if !has_persona && !has_skills {
        return true;
    }
    if !crate::agent_profiles::global_instruction_paths(agent_id).is_empty() {
        return true;
    }
    let mdc = crate::agent_profiles::rule_format(agent_id) == "mdc";
    let file_name = format!(
        "logtrace-persona-{}.{}",
        paths::safe_name(agent_id),
        if mdc { "mdc" } else { "md" }
    );
    crate::agent_profiles::project_rule_dirs(agent_id)
        .iter()
        .any(|rel| Path::new(project_path).join(rel).join(&file_name).is_file())
}

const MANAGED_SKILL_MARKER: &str = ".logtrace-managed";

fn split_frontmatter(text: &str) -> (Vec<String>, String) {
    let mut rest = text.trim_start();
    let mut blocks = Vec::new();
    while rest.starts_with("---") {
        let after = &rest[3..];
        let Some(pos) = after.find("\n---") else {
            break;
        };
        blocks.push(after[..pos].trim().to_string());
        rest = after[pos + 4..].trim_start_matches('\n');
    }
    (blocks, rest.to_string())
}

fn yaml_field(block: &str, key: &str) -> Option<String> {
    let lines: Vec<&str> = block.lines().collect();
    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix(key) else {
            continue;
        };
        let Some(value) = rest.trim_start().strip_prefix(':') else {
            continue;
        };
        let value = value.trim();
        // YAML block scalars (`description: >-` plus indented lines) are common
        // in imported skills. Treating the indicator as the description would
        // leave native skill loaders with a one-character description and no
        // trigger text, so fold/collect the indented block here.
        if value.is_empty()
            || matches!(value, ">" | ">-" | ">+" | "|" | "|-" | "|+")
        {
            let folded = !value.starts_with('|');
            let mut collected: Vec<String> = Vec::new();
            for next in lines.iter().skip(index + 1) {
                if !next.trim().is_empty()
                    && !next.starts_with(' ')
                    && !next.starts_with('\t')
                {
                    break;
                }
                collected.push(next.trim().to_string());
            }
            let text = if folded {
                collected.join(" ")
            } else {
                collected.join("\n")
            };
            let text = text.trim();
            if !text.is_empty() {
                return Some(text.to_string());
            }
            continue;
        }
        let value = value.trim_matches('"').trim_matches('\'').trim();
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

fn one_line(value: &str) -> String {
    value
        .replace('\r', " ")
        .replace('\n', " ")
        .replace('"', "'")
        .trim()
        .to_string()
}

/// Native skill loaders discover a skill by a single `SKILL.md` frontmatter.
/// Log Trace's own skill file has a metadata block followed by the original
/// skill's block; flatten them so the platform does not see two YAML headers.
fn native_skill_content(skill: &crate::models::SkillView) -> String {
    let raw = fs::read_to_string(&skill.path).unwrap_or_default();
    let normalized = raw.replace("\r\n", "\n");
    let (blocks, body) = split_frontmatter(&normalized);
    let native = blocks.last();
    // Native loaders key the skill by its folder/name and reject punctuation
    // such as `stitch::...` or full-width parentheses. The Log Trace skill id
    // is already a safe folder name, so use it instead of re-exporting an
    // imported display name.
    let name = paths::safe_name(&skill.id);
    let description = native
        .and_then(|block| yaml_field(block, "description"))
        .or_else(|| blocks.first().and_then(|block| yaml_field(block, "description")))
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            if skill.description.trim().is_empty() {
                "Log Trace managed skill".to_string()
            } else {
                skill.description.clone()
            }
        });
    let body_text = if body.trim().is_empty() {
        normalized.trim_start_matches("---").trim().to_string()
    } else {
        body
    };
    let mut out = format!(
        "---\nname: {}\ndescription: \"{}\"\n",
        name.trim(),
        one_line(&description)
    );
    // Preserve extra native fields (license, allowed-tools, ...), but never
    // re-export Log Trace's own bookkeeping keys or the indented continuation
    // lines that belonged to the flattened description block.
    if let Some(block) = blocks.last() {
        let mut skipping_description = false;
        for line in block.lines() {
            if skipping_description {
                if line.trim().is_empty()
                    || line.starts_with(' ')
                    || line.starts_with('\t')
                {
                    continue;
                }
                skipping_description = false;
            }
            let key = line.split(':').next().unwrap_or("").trim();
            if key.is_empty()
                || matches!(key, "name" | "description" | "triggers" | "agents")
            {
                if key == "description" {
                    skipping_description = true;
                }
                continue;
            }
            out.push_str(line.trim_end());
            out.push('\n');
        }
    }
    out.push_str("---\n\n");
    out.push_str(body_text.trim_start_matches('\n'));
    out
}

fn sync_skills_to_root(
    root: &Path,
    agent_id: &str,
    assigned: &[crate::models::SkillView],
) -> usize {
    let mut written = 0;
    let names: std::collections::HashSet<String> = assigned
        .iter()
        .map(|skill| format!("logtrace-{}", paths::safe_name(&skill.id)))
        .collect();
    if fs::create_dir_all(root).is_err() {
        return 0;
    }
    for skill in assigned {
        let dir = root.join(format!("logtrace-{}", paths::safe_name(&skill.id)));
        if fs::create_dir_all(&dir).is_err() {
            continue;
        }
        let file = dir.join("SKILL.md");
        let next = native_skill_content(skill);
        if fs::read_to_string(&file).unwrap_or_default() != next && fs::write(&file, &next).is_ok() {
            written += 1;
        }
        // Sidecar marker, not a comment in SKILL.md, so the frontmatter stays
        // the first thing the native loader sees.
        let _ = fs::write(dir.join(MANAGED_SKILL_MARKER), agent_id);
    }
    if let Ok(entries) = fs::read_dir(root) {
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
    written
}

/// Copy assigned skills into every native user-level skills directory declared
/// by the Agent's capability profile. Adding a new Agent is a profile change,
/// not an injector change.
pub fn sync_global_skills(agent_ids: &[String]) -> usize {
    let mut written = 0;
    let mut seen = std::collections::HashSet::new();
    for id in agent_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let roots = crate::agent_profiles::skills_dirs(id);
        if roots.is_empty() {
            continue;
        }
        let assigned = crate::skills::for_agent(id);
        for root in roots {
            // Never create an Agent's config tree just because it is listed in
            // our profile: only write where the vendor directory already exists.
            let installed = root.exists()
                || root
                    .parent()
                    .map(|parent| parent.exists())
                    .unwrap_or(false);
            if !installed {
                continue;
            }
            written += sync_skills_to_root(&root, id, &assigned);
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

const GLOBAL_MARKER_START: &str = "<!-- logtrace:global-persona v1 -->";
const GLOBAL_MARKER_END: &str = "<!-- /logtrace:global-persona -->";

fn skill_index_markdown(agent_id: &str) -> String {
    let skills = crate::skills::for_agent(agent_id);
    if skills.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        "**已分配技能（优先使用原生技能入口；如果技能列表里没有，任务命中触发词时直接打开下面的 SKILL.md，按其流程执行，不要全量加载）**\n\n",
    );
    for skill in skills {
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
        for file in &skill.files {
            out.push_str(&format!("  - 附件 `{}`：`{}`\n", file.name, file.path));
        }
    }
    out
}

/// Persona text is embedded directly: the platform injects the instruction file
/// on every run, so the Agent no longer has to follow a "read this file"
/// pointer. The full context file remains for memory that is too large or too
/// volatile to inline.
fn global_persona_block(agent_id: &str) -> String {
    let persona = resident_persona(agent_id);
    // Keep a compact index even when the Agent has a native skills directory:
    // some loaders only index their own marketplace, so the instruction file
    // must still point at the assigned SKILL.md files.
    let skills = skill_index_markdown(agent_id);
    if persona.trim().is_empty() && skills.trim().is_empty() {
        return String::new();
    }
    let context = paths::agents_dir().join(format!("{}.md", paths::safe_name(agent_id)));
    let mut out = format!(
        "{GLOBAL_MARKER_START}\n## Log Trace 常驻人设与技能（自动生成）\n\n> 由 Log Trace 维护，拖拽分配后立即生效；不要编辑或提交本段。人设已直接内联，与是否执行 Log Trace 任务无关。\n\n"
    );
    if !persona.trim().is_empty() {
        out.push_str(
            "**以下人设是你的常驻身份与行为准则：说话方式、决策方式和工作习惯都必须遵循；与项目通用偏好冲突时，以人设为准。**\n\n",
        );
        out.push_str(&persona);
        out.push_str("\n\n");
    }
    if !skills.trim().is_empty() {
        out.push_str(&skills);
        out.push('\n');
    }
    out.push_str(&format!(
        "完整上下文与记忆文件：`{}`（需要时再读取）。\n{GLOBAL_MARKER_END}",
        context.display()
    ));
    redact_secrets(&out)
}

fn sync_instruction_file(file: &Path, id: &str, block: &str) -> bool {
    let existing = fs::read_to_string(file).unwrap_or_default();
    let Some(updated) = replace_managed_block(&existing, block) else {
        return false;
    };
    write_managed_file(file, id, &existing, &updated)
}

/// Insert/replace the managed block at the top of a text file. Returns `None`
/// when nothing changes (no block present and nothing to add).
fn replace_managed_block(existing: &str, block: &str) -> Option<String> {
    let updated = if let Some(start) = existing.find(GLOBAL_MARKER_START) {
        let end = existing[start..]
            .find(GLOBAL_MARKER_END)
            .map(|rel| start + rel + GLOBAL_MARKER_END.len())
            .unwrap_or(existing.len());
        let before = existing[..start].trim();
        let after = existing[end..].trim_start();
        // The managed block always sits first: global instruction files such as
        // MEMORY.md are long, and a persona at the end was easy to truncate or
        // ignore. Everything else keeps its original order below.
        let mut text = String::new();
        if !block.is_empty() {
            text.push_str(block);
        }
        if !before.is_empty() {
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(before);
        }
        if !after.is_empty() {
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(after);
        }
        text
    } else if block.is_empty() {
        return None;
    } else if existing.trim().is_empty() {
        block.to_string()
    } else {
        format!("{block}\n\n{}", existing.trim_start())
    };
    if updated == existing {
        None
    } else {
        Some(updated)
    }
}

fn write_managed_file(file: &Path, id: &str, existing: &str, updated: &str) -> bool {
    if !existing.trim().is_empty() {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
        let _ = fs::create_dir_all(paths::backups_dir());
        let backup =
            paths::backups_dir().join(format!("global-{}-{stamp}.bak", paths::safe_name(id)));
        if fs::copy(file, &backup).is_ok() {
            crate::history::record(file, &backup);
        }
    }
    let result = if updated.trim().is_empty() {
        fs::remove_file(file)
    } else {
        if let Some(parent) = file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(file, updated)
    };
    result.is_ok()
}

/// WorkBuddy's SOUL.md starts with YAML frontmatter (`title: SOUL.md`).
/// Prepending the managed block would break that frontmatter, so inject it
/// into the body instead.
fn sync_soul_file(file: &Path, id: &str, block: &str) -> bool {
    let existing = fs::read_to_string(file).unwrap_or_default();
    let (front, body) = split_yaml_frontmatter(&existing);
    let Some(updated_body) = replace_managed_block(body, block) else {
        return false;
    };
    let updated = if front.is_empty() {
        updated_body
    } else if updated_body.trim().is_empty() {
        front.trim_end().to_string()
    } else {
        format!("{}\n\n{}", front.trim_end(), updated_body)
    };
    write_managed_file(file, id, &existing, &updated)
}

fn split_yaml_frontmatter(text: &str) -> (&str, &str) {
    if !text.starts_with("---") {
        return ("", text);
    }
    let Some(rel) = text[3..].find("\n---") else {
        return ("", text);
    };
    let end = 3 + rel + 4;
    (text[..end].trim_end(), text[end..].trim_start_matches('\n'))
}

/// Write the managed persona block into every global instruction file declared
/// by the Agent's profile. Agents without persona/skill get no block; files are
/// backed up before edits.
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
        let files = crate::agent_profiles::global_instruction_paths(id);
        let has_context = pool_agents.contains(id) || skill_agents.contains(id);
        let block = if has_context {
            global_persona_block(id)
        } else {
            String::new()
        };
        for file in &files {
            let is_soul = file
                .file_name()
                .map(|name| name.eq_ignore_ascii_case("SOUL.md"))
                .unwrap_or(false);
            let changed = if is_soul {
                sync_soul_file(file, id, &block)
            } else {
                sync_instruction_file(file, id, &block)
            };
            if changed {
                written += 1;
            }
        }
        // Older builds wrote the persona into surfaces the vendor treats as
        // user memory or working memory. That showed up as "关于你"/memory
        // instead of an instruction, so strip those managed blocks even when
        // the Agent no longer has any global instruction file.
        let legacy: &[&str] = match id.as_str() {
            "minimax-code" => &[
                "~/.minimax/memory/user.md",
                "~/.minimax/agents/mavis/memory/MEMORY.md",
            ],
            "workbuddy" => &["~/.workbuddy/MEMORY.md", "~/.workbuddy-ai/MEMORY.md"],
            "trae" => &["~/.trae/memory/user_profile.md"],
            "trae-cn" => &["~/.trae-cn/memory/user_profile.md"],
            "qoder" => &["~/.qoder/memory/MEMORY.md"],
            "qoder-cn" => &["~/.qoder-cn/memory/MEMORY.md", "~/.qoder-cn/AGENTS.md"],
            _ => &[],
        };
        for legacy_path in legacy {
            let path = paths::expand(legacy_path);
            if path.exists() && sync_instruction_file(&path, id, "") {
                written += 1;
            }
        }
    }
    written
}

fn project_rule_dirs(agent_id: &str) -> Vec<String> {
    crate::agent_profiles::project_rule_dirs(agent_id)
}

/// Resident persona text for rule files. Unlike `runtime_persona`, this is not
/// scoped to a task and carries no "本次任务" wording.
fn resident_persona(agent_id: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for link in personas::links_for(agent_id) {
        // Name the assigned role explicitly. A one-line persona (e.g. a
        // decision rule) was previously indistinguishable from background
        // notes, so agents answered as their default assistant identity.
        if !link.pool_name.trim().is_empty() {
            parts.push(format!("**你的身份：{}**", link.pool_name));
        }
        for file in &link.shared_files {
            if let Some(text) = persona_excerpt(file) {
                parts.push(text);
            }
        }
        let memory = resident_memory_block(&link);
        if !memory.trim().is_empty() {
            parts.push(memory);
        }
    }
    redact_secrets(&crate::skills::excerpt(&parts.join("\n\n"), 1200))
}

const PERSONA_RULE_MARKER: &str = "<!-- logtrace:persona-rule v1 -->";
const PERSONA_RULE_END: &str = "<!-- /logtrace:persona-rule -->";

/// Project rule files are copied into every project, so they only carry the
/// identity plus a pointer. The full persona and memory live in one shared
/// context file; repeating them per project would multiply the token cost.
fn project_persona_pointer(agent_id: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for link in personas::links_for(agent_id) {
        if !link.pool_name.trim().is_empty() {
            parts.push(format!("**你的身份：{}**", link.pool_name));
        }
        for file in &link.shared_files {
            if let Some(text) = persona_excerpt(file) {
                parts.push(text);
            }
        }
    }
    redact_secrets(&crate::skills::excerpt(&parts.join("\n\n"), 400))
}

fn persona_rule_block(agent_id: &str, agent_name: &str) -> String {
    let persona = project_persona_pointer(agent_id);
    let skills = skill_index_markdown(agent_id);
    if persona.trim().is_empty() && skills.trim().is_empty() {
        return String::new();
    }
    let context = paths::agents_dir().join(format!("{}.md", paths::safe_name(agent_id)));
    let mut out = format!(
        "{PERSONA_RULE_MARKER}\n# Log Trace 常驻人设 · {agent_name}\n\n> 由 Log Trace 在拖拽分配时自动写入；与是否执行 Log Trace 任务无关。修改分配后会自动重写，不要提交到项目仓库。\n\n"
    );
    if !persona.trim().is_empty() {
        out.push_str(
            "**以下人设是你的常驻身份与行为准则：说话方式、决策方式和工作习惯都必须遵循；与项目通用偏好冲突时，以人设为准。**\n\n",
        );
        out.push_str(&persona);
        out.push_str("\n\n");
    }
    if !skills.trim().is_empty() {
        out.push_str(&skills);
        out.push('\n');
    }
    out.push_str(&format!(
        "完整上下文与记忆文件：`{}`（需要时再读取）。\n{PERSONA_RULE_END}\n",
        context.display()
    ));
    redact_secrets(&out)
}

/// Write the resident persona into every project rule directory declared by the
/// Agent's profile. `.mdc` platforms (Cursor) get frontmatter; plain `.md`
/// platforms (Trae/Qoder/Lingma) get the block directly. Skills are omitted
/// when the platform has a native skills directory.
pub fn sync_project_persona_rules(agent_id: &str) -> usize {
    let dirs = project_rule_dirs(agent_id);
    if dirs.is_empty() {
        return 0;
    }
    let detected = detection::agent_name(agent_id);
    let name = if detected.is_empty() {
        agent_id.to_string()
    } else {
        detected
    };
    let block = persona_rule_block(agent_id, &name);
    let mdc = crate::agent_profiles::rule_format(agent_id) == "mdc";
    let file_name = format!(
        "logtrace-persona-{}.{}",
        paths::safe_name(agent_id),
        if mdc { "mdc" } else { "md" }
    );
    let content = if mdc && !block.is_empty() {
        format!(
            "---\ndescription: \"Log Trace 常驻人设\"\nalwaysApply: true\n---\n\n{block}"
        )
    } else {
        block.clone()
    };
    let mut written = 0;
    let records = load_records();
    for project in crate::projects::load_projects() {
        if crate::projects::is_container_blocked(&project) {
            continue;
        }
        let prefix = project
            .path
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        // 是否仍有有效契约：优先看项目当前 Agent 列表；历史注入记录只在最新
        // 一条不是 removed 时才算数，避免移除契约后又被旧记录把规则文件写回来。
        let active_record = records
            .iter()
            .rev()
            .filter(|record| {
                record.agent_id == agent_id
                    && record
                        .file
                        .replace('/', "\\")
                        .to_lowercase()
                        .starts_with(&format!("{prefix}\\"))
            })
            .find_map(|record| match record.action.as_str() {
                "skipped" => None,
                "removed" => Some(false),
                _ => Some(true),
            });
        let has_contract = project.agents.iter().any(|a| a == agent_id)
            || active_record.unwrap_or(false);
        for rules_rel in &dirs {
            let dir = Path::new(&project.path).join(rules_rel);
            let file = dir.join(&file_name);
            let existing = fs::read_to_string(&file).unwrap_or_default();
            let remove_stale = content.is_empty() || !has_contract;
            if remove_stale {
                // 人设/技能已移除，或这个项目不再给该 Agent 注入契约时，把
                // 之前生成的常驻规则文件删掉，不能在项目根目录留下过期内容。
                if existing.contains(PERSONA_RULE_MARKER) && fs::remove_file(&file).is_ok() {
                    written += 1;
                }
                continue;
            }
            if existing == content {
                continue;
            }
            if fs::create_dir_all(&dir).is_err() {
                continue;
            }
            if fs::write(&file, &content).is_ok() {
                written += 1;
            }
        }
    }
    written
}

fn sync_global_surfaces(ids: &[String]) -> usize {    let mut written = sync_global_skills(ids);
    written += sync_global_instructions(ids);
    for id in ids {
        written += sync_project_persona_rules(id);
    }
    written
}

/// Fast path for drag-and-drop persona/skill edits: rewrite only the affected
/// Agent's context file, native skills, global instruction block and project
/// persona rules. The full refresh still runs in the background to clean stale
/// files from Agents that were not touched.
pub fn refresh_agent_context_fast(agent_id: &str) -> usize {
    if agent_id.trim().is_empty() {
        return 0;
    }
    let dir = paths::agents_dir();
    let mut written = 0;
    if fs::create_dir_all(&dir).is_ok() {
        let path = dir.join(format!("{}.md", paths::safe_name(agent_id)));
        let content = agent_context(agent_id);
        if fs::read_to_string(&path).unwrap_or_default() != content && fs::write(&path, content).is_ok() {
            written += 1;
        }
    }
    written += sync_global_skills(&[agent_id.to_string()]);
    written += sync_global_instructions(&[agent_id.to_string()]);
    written += sync_project_persona_rules(agent_id);
    written
}

/// Startup migration: rewrite managed persona blocks on the surfaces each
/// Agent actually reads, and strip blocks older builds left on files such as
/// MiniMax's `memory/user.md` ("关于你").
pub fn refresh_all_global_personas() {
    let _ = refresh_agent_contexts(&[]);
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
    // 不同调用方（启动、项目刷新、后台同步、快照）传入的 Agent 列表各不相同；
    // 统一补齐本机已安装的 Agent 与通用契约并排序，保证签名稳定、缓存真正命中，
    // 否则每次都会重写全部上下文与原生技能。
    for agent in detection::detect_all_cached() {
        if agent.installed && !ids.contains(&agent.id) {
            ids.push(agent.id);
        }
    }
    if !ids.iter().any(|id| id == "__universal__") {
        ids.push("__universal__".to_string());
    }
    ids.sort_by(|a, b| paths::safe_name(a).cmp(&paths::safe_name(b)));
    ids.dedup();
    let signature = contexts_signature(&ids);
    if let Ok(guard) = cache.lock() {
        if let Some((sig, files)) = guard.as_ref() {
            if *sig == signature && files.iter().all(|p| p.is_file()) {
                // Cheap refresh only; project persona rule files are written on
                // the full path (assignment/file change), not on every snapshot.
                let _ = sync_global_skills(&ids);
                let _ = sync_global_instructions(&ids);
                return 0;
            }
        }
    }
    let (written, files) = write_agent_contexts(&ids);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((signature, files));
    }
    let _ = sync_global_surfaces(&ids);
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
## Agent Ledger 记账契约（自动记录 · v6）

> 本段由 Log Trace 维护，为 `{project_name}` 建立记录契约；请保留标记行。

**会话开始时**

- 任务含 `todo:<id>`、用户明确要求接手，或上下文已指向某条 Log Trace 待办时，才读取 `~/.agent-ledger/inbox/{brief_name}` 与 `~/.agent-ledger/inbox/{todos_name}` 各一次；普通对话不读任何文件。
- 人设、记忆和技能由 Log Trace 常驻写入全局指令或项目规则，拖拽分配后立即生效，与是否执行 Log Trace 任务无关；不要为找它们搜索用户目录。

**进度与完成（不是 Log Trace 派发的任务也要登记）**

- 在本项目内开始或完成实质工作（即使用户直接在终端/IDE 对话，不是 Log Trace 派发）：开始时向 `~/.agent-ledger/ledger.jsonl` 追加一行 `{{"type":"agent_record","timestamp":"ISO8601","project":"{project_name}","agent":"{agent_name}","summary":"开始：…"}}`，完成时再追加最终结果；没有实质产出不写，不要编造。
- 有 `todo:<id>`，或你正在推进某条已登记待办：开始时在项目根目录写 `.logtrace/todo-<id>.json`，内容 `{{"status":"doing","summary":"当前步骤","agent":"{agent_name}"}}`；完成时改写为 `{{"status":"done","summary":"一句话结果"}}`（失败写 failed）。Log Trace 会自动合并进度与完成，不需要从 Log Trace 派发。
- 普通任务完成后同样要写上面的 `agent_record`，让项目进度可见。
- 账本与结果文件只写一次；命令没有输出也算成功，不要重复追加，也不要用 Set-Content 覆盖 `ledger.jsonl`。
- 版本号、改动行数和文件数由 Log Trace 自动补全；不要为此执行 git 统计命令。
- 不要自行 commit / push / release；不要写入、读取或上传任何密钥。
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
    refresh_existing_contracts(project)
}

/// 只重写项目里已经注入的契约块，不触碰全局 Agent 上下文/技能。
/// 启动时每个项目调用它，避免为 10+ 个项目重复生成整套上下文。
pub fn refresh_existing_contracts(project: &Project) -> usize {
    let mut agent_ids = project.agents.clone();
    let prefix = project.path.replace('/', "\\").to_lowercase();
    for record in load_records() {
        let file = record.file.replace('/', "\\").to_lowercase();
        if file.starts_with(&prefix) && !agent_ids.contains(&record.agent_id) {
            agent_ids.push(record.agent_id);
        }
    }
    agent_ids.push("__universal__".to_string());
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

/// Strip the managed contract block from every instruction file known to the
/// registry, regardless of which Agents are still listed on the project. Used
/// when a project leaves the workbench: a leftover file such as
/// `.trae/rules/agent-ledger.md` would otherwise keep instructing Agents after
/// the project is gone. Empty files are deleted instead of left behind.
pub fn purge_all_contracts(project: &Project) -> usize {
    let mut instructions: Vec<String> = detection::AGENTS
        .iter()
        .map(|agent| agent.instruction.to_string())
        .collect();
    instructions.push("AGENTS.md".into());
    instructions.sort();
    instructions.dedup();

    let mut touched = 0usize;
    for instruction in instructions {
        let file = Path::new(&project.path).join(instruction.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(existing) = fs::read_to_string(&file) else {
            continue;
        };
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
        let ok = if rest.trim().is_empty() {
            fs::remove_file(&file).is_ok()
        } else {
            fs::write(&file, format!("{}\n", rest.trim_end())).is_ok()
        };
        if ok {
            touched += 1;
        }
    }
    touched
}

/// Delete resident persona rule files from every rule directory declared by a
/// known Agent profile. Registered agents, injection records and the profile
/// registry are all scanned, so persona text does not survive project removal.
pub fn purge_persona_rules(project: &Project) -> usize {
    let prefix = project
        .path
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let mut ids: Vec<String> = project.agents.clone();
    for record in load_records() {
        let file = record.file.replace('/', "\\").to_lowercase();
        if file.starts_with(&format!("{prefix}\\")) {
            ids.push(record.agent_id);
        }
    }
    for profile in crate::agent_profiles::all() {
        ids.push(profile.id);
    }
    ids.sort();
    ids.dedup();

    let mut removed = 0usize;
    for id in ids {
        for rel in crate::agent_profiles::project_rule_dirs(&id) {
            for ext in ["md", "mdc"] {
                let file = Path::new(&project.path)
                    .join(&rel)
                    .join(format!("logtrace-persona-{}.{ext}", paths::safe_name(&id)));
                if fs::remove_file(file).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    removed
}

/// 删除某个项目里为指定 Agent 生成的人设规则文件（不动契约段落）。
/// 用于「移除契约 / 移除 Agent」时同步清掉项目根目录残留的人设 Markdown。
pub fn purge_persona_rules_for_agent(project: &Project, agent_id: &str) -> usize {
    let mut dirs: Vec<String> = Vec::new();
    for profile in crate::agent_profiles::all() {
        for rel in profile.project_rules {
            if !dirs.contains(&rel) {
                dirs.push(rel);
            }
        }
    }
    let mut removed = 0usize;
    for rel in dirs {
        for ext in ["md", "mdc"] {
            let file = Path::new(&project.path)
                .join(&rel)
                .join(format!("logtrace-persona-{}.{ext}", paths::safe_name(agent_id)));
            if fs::remove_file(file).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

pub fn cleanup_backups(keep: usize) -> crate::models::CleanupResult {    let keep = keep.max(1);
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
        assert!(body.contains("contract v6"));
        // A plain chat must not read INDEX/persona/inbox files.
        assert!(!body.contains("INDEX.md"));
        // The expensive git-derived fields are now filled by Log Trace.
        assert!(!body.contains("git rev-parse"));
        assert!(body.contains(".logtrace/todo-<id>.json"));
        assert!(body.contains("不是 Log Trace 派发"));
        assert!(body.contains("拖拽分配后立即生效"));
        assert!(body.len() < 2400, "contract v6 is too long: {}", body.len());
    }

    #[test]
    fn ides_without_global_rules_get_a_project_persona_file() {
        assert!(project_rule_dirs("trae-cn").iter().any(|dir| dir == ".trae/rules"));
        assert!(project_rule_dirs("qoder-cn").iter().any(|dir| dir == ".qoder/rules"));
        assert!(project_rule_dirs("claude-code").is_empty());
        assert!(persona_rule_block("__universal__", "通用").is_empty());
    }

    #[test]
    fn native_skill_frontmatter_flattens_block_scalars_and_safe_names() {
        let path = std::env::temp_dir().join(format!(
            "logtrace-skill-test-{}.md",
            std::process::id()
        ));
        fs::write(
            &path,
            "---\nname: stitch::react-components\ndescription: >-\n  Converts Stitch designs\n  into React components.\n---\n\n# Body\n",
        )
        .unwrap();
        let skill = crate::models::SkillView {
            id: "stitch-react-components".into(),
            name: "stitch::react-components".into(),
            path: path.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let out = native_skill_content(&skill);
        let _ = fs::remove_file(&path);
        assert!(out.starts_with("---\nname: stitch-react-components\n"));
        assert!(out.contains("description: \"Converts Stitch designs into React components.\""));
        assert!(out.contains("# Body"));
        assert!(!out.contains("  into React components."));
    }
}
