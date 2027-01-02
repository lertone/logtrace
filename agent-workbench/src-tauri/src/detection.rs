use crate::models::DetectedAgent;
use crate::paths;
use std::collections::HashMap;
use std::env;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// Static definition of a supported Agent / AI coding platform.
pub struct AgentDef {
    pub id: &'static str,
    pub name: &'static str,
    pub vendor: &'static str,
    /// "cn" | "global"
    pub region: &'static str,
    /// "cli" | "ide" | "extension" | "desktop" | "cloud"
    pub category: &'static str,
    pub description: &'static str,
    pub config_paths: &'static [&'static str],
    pub commands: &'static [&'static str],
    /// Project-relative instruction file that this agent reads.
    pub instruction: &'static str,
    pub supports_hooks: bool,
}

macro_rules! agent {
    ($id:expr, $name:expr, $vendor:expr, $region:expr, $cat:expr, $desc:expr, $paths:expr, $cmds:expr, $instr:expr, $hooks:expr) => {
        AgentDef {
            id: $id,
            name: $name,
            vendor: $vendor,
            region: $region,
            category: $cat,
            description: $desc,
            config_paths: $paths,
            commands: $cmds,
            instruction: $instr,
            supports_hooks: $hooks,
        }
    };
}

/// Detection registry. Domestic and international agents, modelled after the
/// agent coverage of Magpie (喜鹊), with instruction-file conventions per vendor.
pub const AGENTS: &[AgentDef] = &[
    // ---------------- International ----------------
    agent!(
        "claude-code", "Claude Code", "Anthropic", "global", "cli",
        "Anthropic 官方终端编程 Agent，支持 PreToolUse hooks。",
        &["~/.claude"], &["claude"], "CLAUDE.md", true
    ),
    agent!(
        "codex", "Codex CLI", "OpenAI", "global", "cli",
        "OpenAI 终端编程 Agent，读取 AGENTS.md。",
        &["~/.codex"], &["codex"], "AGENTS.md", false
    ),
    agent!(
        "gemini-cli", "Gemini CLI", "Google", "global", "cli",
        "Google 开源终端 Agent，读取 GEMINI.md。",
        &["~/.gemini"], &["gemini"], "GEMINI.md", false
    ),
    agent!(
        "cursor", "Cursor", "Anysphere", "global", "ide",
        "AI 优先编辑器，项目规则位于 .cursor/rules。",
        &["~/.cursor", "%APPDATA%/Cursor"], &["cursor", "cursor-agent"],
        ".cursor/rules/agent-ledger.mdc", false
    ),
    agent!(
        "windsurf", "Windsurf", "Windsurf", "global", "ide",
        "Codeium 出品的 AI IDE，使用 .windsurf/rules。",
        &["~/.codeium/windsurf", "~/.windsurf", "%APPDATA%/Windsurf"],
        &["windsurf"], ".windsurf/rules/agent-ledger.md", false
    ),
    agent!(
        "cline", "Cline", "Cline", "global", "extension",
        "VS Code 高频扩展，规则写入 .clinerules。",
        &["~/.cline", "%APPDATA%/Code/User/globalStorage/saoudrizwan.claude-dev",
          "%APPDATA%/Cursor/User/globalStorage/saoudrizwan.claude-dev"],
        &[], ".clinerules/agent-ledger.md", false
    ),
    agent!(
        "roo-code", "Roo Code", "Roo", "global", "extension",
        "Cline 分支扩展，规则位于 .roo/rules。",
        &["%APPDATA%/Code/User/globalStorage/rooveterinaryinc.roo-cline",
          "%APPDATA%/Cursor/User/globalStorage/rooveterinaryinc.roo-cline"],
        &[], ".roo/rules/agent-ledger.md", false
    ),
    agent!(
        "kilo-code", "Kilo Code", "Kilo", "global", "extension",
        "开源 VS Code Agent 扩展，规则位于 .kilocode/rules。",
        &["%APPDATA%/Code/User/globalStorage/kilocode.kilo-code",
          "%APPDATA%/Cursor/User/globalStorage/kilocode.kilo-code"],
        &[], ".kilocode/rules/agent-ledger.md", false
    ),
    agent!(
        "continue", "Continue", "Continue", "global", "extension",
        "开源 IDE 助手，规则位于 .continue/rules。",
        &["~/.continue", "%APPDATA%/Continue"], &[], ".continue/rules/agent-ledger.md", false
    ),
    agent!(
        "copilot-cli", "GitHub Copilot CLI", "GitHub", "global", "cli",
        "Copilot 终端/桌面 Agent，会话与配置位于 ~/.copilot。",
        &["~/.copilot", "~/.copilot/session-store.db",
          "%LOCALAPPDATA%/Programs/GitHub Copilot", "%APPDATA%/GitHub Copilot",
          "%LOCALAPPDATA%/GitHub Copilot"],
        &["copilot"], ".github/copilot-instructions.md", false
    ),
    agent!(
        "aider", "Aider", "Aider", "global", "cli",
        "开源配对编程 CLI，读取 CONVENTIONS.md。",
        &["~/.aider.conf.yml", "~/.aider"], &["aider"], "CONVENTIONS.md", false
    ),
    agent!(
        "opencode", "OpenCode", "SST", "global", "cli",
        "开源终端 Agent，读取 AGENTS.md。",
        &["~/.config/opencode", "~/.opencode", "%LOCALAPPDATA%/opencode"],
        &["opencode"], "AGENTS.md", false
    ),
    agent!(
        "goose", "Goose", "Block", "global", "cli",
        "Block 开源本地 Agent，读取 .goosehints。",
        &["~/.config/goose", "%APPDATA%/Block/goose"], &["goose"], ".goosehints", false
    ),
    agent!(
        "amp", "Amp", "Sourcegraph", "global", "cli",
        "Sourcegraph 终端 Agent，读取 AGENTS.md。",
        &["~/.config/amp", "~/.amp"], &["amp"], "AGENTS.md", false
    ),
    agent!(
        "kiro", "Kiro", "AWS", "global", "ide",
        "AWS 规格驱动 IDE，steering 规则位于 .kiro/steering。",
        &["~/.kiro", "%LOCALAPPDATA%/Kiro"], &["kiro"],
        ".kiro/steering/agent-ledger.md", false
    ),
    agent!(
        "junie", "Junie", "JetBrains", "global", "ide",
        "JetBrains 编码 Agent，项目指南位于 .junie/guidelines.md。",
        &["~/.junie"], &["junie"], ".junie/guidelines.md", false
    ),
    agent!(
        "warp", "Warp", "Warp", "global", "cli",
        "AI 终端，项目规则使用 WARP.md。",
        &["~/.warp", "%LOCALAPPDATA%/warp"], &["warp"], "WARP.md", false
    ),
    agent!(
        "zed", "Zed", "Zed", "global", "ide",
        "高性能协作编辑器，项目规则使用 .rules。",
        &["~/.config/zed", "%LOCALAPPDATA%/Zed"], &["zed"], ".rules", false
    ),
    agent!(
        "augment", "Augment Code", "Augment", "global", "extension",
        "企业级编码助手，使用 .augment-guidelines。",
        &["~/.augment"], &["auggie"], ".augment-guidelines", false
    ),
    agent!(
        "auggie", "Auggie", "Augment", "global", "cli",
        "Augment 终端 Agent（Auggie），支持 ACP。",
        &["~/.augment"], &["auggie"], "AGENTS.md", false
    ),
    agent!(
        "amazon-q", "Amazon Q Developer", "AWS", "global", "cli",
        "AWS 编码 Agent，读取 AGENTS.md。",
        &["~/.aws/amazonq"], &["q"], "AGENTS.md", false
    ),
    agent!(
        "factory-droid", "Droid", "Factory", "global", "cli",
        "Factory 终端 Agent，读取 AGENTS.md。",
        &["~/.factory"], &["droid"], "AGENTS.md", false
    ),
    agent!(
        "openhands", "OpenHands", "All Hands AI", "global", "cli",
        "开源软件工程 Agent，微代理位于 .openhands/microagents。",
        &["~/.openhands"], &["openhands"],
        ".openhands/microagents/agent-ledger.md", false
    ),
    agent!(
        "crush", "Crush", "Charm", "global", "cli",
        "Charm 终端 Agent，读取 CRUSH.md。",
        &["~/.config/crush"], &["crush"], "CRUSH.md", false
    ),
    agent!(
        "antigravity", "Antigravity", "Google", "global", "ide",
        "Google Agent-first IDE，读取 AGENTS.md。",
        &[
            "~/.antigravity",
            "~/.gemini/antigravity",
            "%LOCALAPPDATA%/Programs/Antigravity",
        ],
        &["antigravity"],
        "AGENTS.md",
        false
    ),
    agent!(
        "devin", "Devin", "Cognition", "global", "cloud",
        "云端软件工程 Agent，本地存在配置时纳入账本视图。",
        &["~/.devin"], &["devin"], "AGENTS.md", false
    ),
    agent!(
        "mistral-vibe", "Mistral Vibe", "Mistral", "global", "cli",
        "Mistral 终端 Agent，读取 AGENTS.md。",
        &["~/.vibe"], &["vibe"], "AGENTS.md", false
    ),
    // ---------------- Domestic ----------------
    agent!(
        "trae", "Trae", "字节跳动", "cn", "ide",
        "字节 AI IDE，项目规则位于 .trae/rules。",
        &["~/.trae", "%APPDATA%/Trae", "%LOCALAPPDATA%/Programs/Trae"], &["trae"],
        ".trae/rules/agent-ledger.md", false
    ),
    agent!(
        "trae-cn", "Trae CN", "字节跳动", "cn", "ide",
        "Trae 国内版，规则位于 .trae/rules。",
        &["%APPDATA%/Trae CN", "%LOCALAPPDATA%/Programs/Trae CN"], &["trae-cn"],
        ".trae/rules/agent-ledger.md", false
    ),
    agent!(
        "trae-cli", "Trae CLI", "字节跳动", "cn", "cli",
        "TRAE 命令行 Agent，支持 ACP 与 Codex 风格 rollout 会话，读取 AGENTS.md。",
        &["~/.trae/cli", "%LOCALAPPDATA%/TraeCLI", "%LOCALAPPDATA%/Programs/TraeCLI"],
        &["traecli", "traex"], "AGENTS.md", false
    ),
    agent!(
        "workbuddy", "WorkBuddy", "腾讯", "cn", "desktop",
        "腾讯桌面 AI 助手，会话位于 ~/.workbuddy/projects；与 CodeBuddy IDE 分开统计。",
        &["~/.workbuddy", "%APPDATA%/WorkBuddy", "%LOCALAPPDATA%/Programs/WorkBuddy"],
        &["workbuddy", "work-buddy"], "AGENTS.md", false
    ),
    agent!(
        "workbuddy-ai", "WorkBuddy AI", "WorkBuddy", "global", "desktop",
        "WorkBuddy 国际版，会话位于 ~/.workbuddy-ai/projects。",
        &["~/.workbuddy-ai"], &["workbuddy-ai"], "AGENTS.md", false
    ),
    agent!(
        "doubao", "豆包", "字节跳动", "cn", "desktop",
        "豆包桌面助手：读取本机安装、~/Doubao/chats 导出目录；聊天正文多在云端。",
        &["%LOCALAPPDATA%/Doubao", "%APPDATA%/Doubao", "~/Doubao", "~/.doubao",
          "%PUBLIC%/Desktop/豆包.lnk", "~/Desktop/豆包.lnk"],
        &["doubao"], "AGENTS.md", false
    ),
    agent!(
        "marscode", "豆包 MarsCode", "字节跳动", "cn", "ide",
        "字节豆包旗下 AI 编程助手（Trae 前身），读取 AGENTS.md。",
        &["~/.marscode", "%APPDATA%/MarsCode"], &["marscode"],
        "AGENTS.md", false
    ),
    agent!(
        "qoder", "Qoder", "阿里巴巴", "cn", "ide",
        "阿里 Agentic 编程平台，规则位于 .qoder/rules。",
        &["~/.qoder", "%LOCALAPPDATA%/Programs/Qoder"], &["qoder"],
        ".qoder/rules/agent-ledger.md", false
    ),
    agent!(
        "qoder-cn", "Qoder CN", "阿里巴巴", "cn", "ide",
        "Qoder 国内版，会话位于 ~/.qoder-cn/projects，规则位于 .qoder/rules。",
        &["~/.qoder-cn", "%LOCALAPPDATA%/Programs/Qoder CN"], &["qoder-cn", "qoder cn"],
        ".qoder/rules/agent-ledger.md", false
    ),
    agent!(
        "qoder-cli", "Qoder CLI", "阿里巴巴", "cn", "cli",
        "Qoder 命令行 Agent，支持 ACP，会话保存在 ~/.qoder/projects。",
        &["~/.qoder", "%LOCALAPPDATA%/Programs/QoderCLI"],
        &["qodercli", "qoder"], "AGENTS.md", false
    ),
    agent!(
        "qwen-code", "Qwen Code", "阿里巴巴", "cn", "cli",
        "通义千问终端 Agent，读取 QWEN.md。",
        &["~/.qwen"], &["qwen"], "QWEN.md", false
    ),
    agent!(
        "tongyi-lingma", "通义灵码", "阿里巴巴", "cn", "ide",
        "阿里云智能编码助手，项目规则使用 .lingma/rules。",
        &["~/.lingma", "%APPDATA%/Lingma"], &["lingma"],
        ".lingma/rules/agent-ledger.md", false
    ),
    agent!(
        "codebuddy", "CodeBuddy", "腾讯云", "cn", "ide",
        "腾讯云 AI 编程助手，读取 CODEBUDDY.md。",
        &["~/.codebuddy", "%LOCALAPPDATA%/CodeBuddy"], &["codebuddy"],
        "CODEBUDDY.md", false
    ),
    agent!(
        "codebuddy-code", "CodeBuddy Code", "腾讯云", "cn", "cli",
        "腾讯 CodeBuddy Code 终端 Agent，支持 ACP 与本地项目会话，读取 CODEBUDDY.md。",
        &["~/.codebuddy", "%LOCALAPPDATA%/Programs/CodeBuddy Code"],
        &["codebuddy", "cbc"], "CODEBUDDY.md", false
    ),
    agent!(
        "comate", "文心快码 Comate", "百度", "cn", "ide",
        "百度智能编码助手，通过 AGENTS.md 约定记录契约。",
        &["~/.comate", "%LOCALAPPDATA%/Comate"], &["comate"], "AGENTS.md", false
    ),
    agent!(
        "iflow", "iFlow CLI", "心流", "cn", "cli",
        "心流终端 Agent，读取 IFLOW.md。",
        &["~/.iflow"], &["iflow"], "IFLOW.md", false
    ),
    agent!(
        "kimi-cli", "Kimi CLI", "月之暗面", "cn", "cli",
        "Moonshot 终端 Agent，读取 AGENTS.md。",
        &["~/.kimi", "~/.kimi-code"], &["kimi", "kimi-cli"], "AGENTS.md", false
    ),
    agent!(
        "minimax-code", "MiniMax Code", "MiniMax", "cn", "cli",
        "MiniMax 终端编程 Agent，读取 AGENTS.md。",
        &["~/.minimax", "~/.minimax-code"], &["minimax"], "AGENTS.md", false
    ),
    agent!(
        "mimo-code", "MiMo Code", "小米", "cn", "cli",
        "小米 MiMo 终端 Agent，读取 AGENTS.md。",
        &["~/.mimo", "~/.mimo-code"], &["mimo"], "AGENTS.md", false
    ),
    agent!(
        "zcode", "ZCode", "智谱", "cn", "cli",
        "智谱终端编程 Agent，读取 AGENTS.md。",
        &["~/.zcode"], &["zcode"], "AGENTS.md", false
    ),
    agent!(
        "codegeex", "CodeGeeX", "智谱", "cn", "extension",
        "智谱开源编程助手，读取 AGENTS.md。",
        &["~/.codegeex"], &["codegeex"], "AGENTS.md", false
    ),
    agent!(
        "deepseek-cli", "DeepSeek Harness", "深度求索", "cn", "cli",
        "DeepSeek 终端 Agent 运行时，读取 AGENTS.md。",
        &["~/.deepseek", "~/.dsh"], &["deepseek"], "AGENTS.md", false
    ),
    agent!(
        "cindy", "Cindy", "Cindy", "cn", "desktop",
        "桌面 Agent 工作台，可运行 Claude Code / Codex / Pi；会话位于 %APPDATA%/Cindy。",
        &["%APPDATA%/Cindy", "%APPDATA%/CindyGlobal"], &["cindy"], "AGENTS.md", false
    ),
    agent!(
        "iflycode", "iFlyCode", "科大讯飞", "cn", "ide",
        "讯飞智能编程助手，读取 AGENTS.md。",
        &["~/.iflycode"], &[], "AGENTS.md", false
    ),
    agent!(
        "deveco-code", "DevEco Code", "华为", "cn", "ide",
        "鸿蒙生态 AI 编程助手，读取 AGENTS.md。",
        &["~/.deveco", "%LOCALAPPDATA%/Huawei/DevEcoStudio"], &[], "AGENTS.md", false
    ),
    agent!(
        "grok-build", "Grok Build", "xAI", "global", "cli",
        "xAI 终端构建 Agent，读取 AGENTS.md。",
        &["~/.grok"], &["grok"], "AGENTS.md", false
    ),
    agent!(
        "pi", "Pi", "Pi", "global", "cli",
        "轻量终端 Agent，读取 AGENTS.md。",
        &["~/.pi"], &["pi"], "AGENTS.md", false
    ),
    agent!(
        "hermes-agent", "Hermes Agent", "Hermes", "global", "cli",
        "开源终端 Agent，读取 AGENTS.md。",
        &["~/.hermes"], &["hermes"], "AGENTS.md", false
    ),
    agent!(
        "muse-code", "Muse Code", "Muse", "global", "cli",
        "终端编程 Agent，读取 AGENTS.md。",
        &["~/.muse"], &["muse"], "AGENTS.md", false
    ),
    agent!(
        "command-code", "Command Code", "Command", "global", "cli",
        "命令式编程 Agent，读取 AGENTS.md。",
        &["~/.command-code"], &["command-code"], "AGENTS.md", false
    ),
    agent!(
        "omo", "OmO", "OmO", "global", "cli",
        "开源终端 Agent，读取 AGENTS.md。",
        &["~/.omo"], &["omo"], "AGENTS.md", false
    ),
    agent!(
        "craft", "Craft Agents", "Craft", "global", "cli",
        "Craft 系列 Agent，读取 AGENTS.md。",
        &["~/.craft"], &["craft"], "AGENTS.md", false
    ),
    agent!(
        "morph", "Mister Morph", "Morph", "global", "cli",
        "终端 Agent，读取 AGENTS.md。",
        &["~/.morph"], &["morph"], "AGENTS.md", false
    ),
    agent!(
        "snow", "Snow CLI", "Snow", "cn", "cli",
        "Snow 终端 Agent，读取 AGENTS.md。",
        &["~/.snow"], &["snow"], "AGENTS.md", false
    ),
    agent!(
        "qwenpaw", "QwenPaw", "QwenPaw", "cn", "cli",
        "QwenPaw 终端 Agent，读取 AGENTS.md。",
        &["~/.qwenpaw"], &["qwenpaw"], "AGENTS.md", false
    ),
    agent!(
        "alma", "Alma", "Alma", "global", "cli",
        "Alma 终端 Agent，读取 AGENTS.md。",
        &["~/.alma"], &["alma"], "AGENTS.md", false
    ),
    agent!(
        "shelley", "Shelley", "Shelley", "global", "cli",
        "Shelley 终端 Agent，读取 AGENTS.md。",
        &["~/.shelley"], &["shelley"], "AGENTS.md", false
    ),
    agent!(
        "paimon", "Paimon", "Paimon", "global", "cli",
        "Paimon 终端 Agent，读取 AGENTS.md。",
        &["~/.paimon"], &["paimon"], "AGENTS.md", false
    ),
    agent!(
        "miniq", "miniQ", "miniQ", "cn", "cli",
        "miniQ 终端 Agent，读取 AGENTS.md。",
        &["~/.miniq"], &["miniq"], "AGENTS.md", false
    ),
    agent!(
        "empryo", "Empryo", "Empryo", "global", "cli",
        "Empryo 终端 Agent，读取 AGENTS.md。",
        &["~/.empryo"], &["empryo"], "AGENTS.md", false
    ),
    agent!(
        "nanobot", "nanobot", "nanobot", "global", "cli",
        "nanobot 终端 Agent，读取 AGENTS.md。",
        &["~/.nanobot"], &["nanobot"], "AGENTS.md", false
    ),
    agent!(
        "bub", "Bub", "Bub", "global", "cli",
        "Bub 终端 Agent，读取 AGENTS.md。",
        &["~/.bub"], &["bub"], "AGENTS.md", false
    ),
    agent!(
        "oi", "oi", "oi", "global", "cli",
        "oi 终端 Agent，读取 AGENTS.md。",
        &["~/.oi"], &["oi"], "AGENTS.md", false
    ),
    agent!(
        "kigi", "Kigi", "Kigi", "global", "cli",
        "Kigi 终端 Agent，读取 AGENTS.md。",
        &["~/.kigi"], &["kigi"], "AGENTS.md", false
    ),
    agent!(
        "atomcode", "AtomCode", "AtomCode", "cn", "cli",
        "AtomCode 终端 Agent，读取 AGENTS.md。",
        &["~/.atomcode"], &["atomcode"], "AGENTS.md", false
    ),
    agent!(
        "openhanako", "OpenHanako", "OpenHanako", "cn", "cli",
        "OpenHanako 终端 Agent，读取 AGENTS.md。",
        &["~/.hanako"], &["hanako"], "AGENTS.md", false
    ),
];

pub fn find(id: &str) -> Option<&'static AgentDef> {
    AGENTS.iter().find(|a| a.id == id)
}

fn detection_cache() -> &'static std::sync::Mutex<Option<(std::time::Instant, Vec<DetectedAgent>)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<Option<(std::time::Instant, Vec<DetectedAgent>)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn detect_all_cached() -> Vec<DetectedAgent> {
    if let Ok(cache) = detection_cache().lock() {
        if let Some((at, agents)) = cache.as_ref() {
            if at.elapsed().as_secs() < 120 {
                return agents.clone();
            }
        }
    }
    let agents = detect_all();
    if let Ok(mut cache) = detection_cache().lock() {
        *cache = Some((std::time::Instant::now(), agents.clone()));
    }
    agents
}

pub fn invalidate_detection_cache() {
    if let Ok(mut cache) = detection_cache().lock() {
        *cache = None;
    }
    invalidate_discovery_cache();
}

/// Project-level markers that indicate which agents a project already uses.
/// Used to pre-select sensible injection targets instead of all installed agents.
const PROJECT_HINTS: &[(&str, &[&str])] = &[
    ("claude-code", &["CLAUDE.md", ".claude"]),
    ("cursor", &[".cursor", ".cursorrules"]),
    ("trae", &[".trae"]),
    ("marscode", &[".marscode"]),
    ("qoder", &[".qoder"]),
    ("codebuddy", &["CODEBUDDY.md", ".codebuddy"]),
    ("continue", &[".continue"]),
    ("cline", &[".clinerules"]),
    ("roo-code", &[".roo"]),
    ("kilo-code", &[".kilocode"]),
    ("windsurf", &[".windsurf", ".windsurfrules"]),
    ("gemini-cli", &["GEMINI.md", ".gemini"]),
    ("qwen-code", &["QWEN.md"]),
    ("iflow", &["IFLOW.md"]),
    ("crush", &["CRUSH.md"]),
    ("goose", &[".goosehints"]),
    ("aider", &["CONVENTIONS.md", ".aider.conf.yml"]),
    ("kiro", &[".kiro"]),
    ("junie", &[".junie"]),
    ("openhands", &[".openhands"]),
    ("copilot-cli", &[".github/copilot-instructions.md"]),
    ("opencode", &[".opencode"]),
];

pub fn project_hints(project_path: &str) -> Vec<String> {
    let base = std::path::Path::new(project_path);
    PROJECT_HINTS
        .iter()
        .filter(|(_, markers)| markers.iter().any(|m| base.join(m).exists()))
        .map(|(id, _)| id.to_string())
        .collect()
}

fn dynamic_names() -> &'static Mutex<HashMap<String, String>> {
    static NAMES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    NAMES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn agent_name(id: &str) -> String {
    if let Some(def) = find(id) {
        return def.name.to_string();
    }
    if let Ok(map) = dynamic_names().lock() {
        if let Some(name) = map.get(id) {
            return name.clone();
        }
    }
    id.to_string()
}

// ---------------------------------------------------------------------------
// Dynamic discovery
//
// A static registry can never cover every agent a user installed. Besides the
// registry above we scan the local machine (Start Menu shortcuts, uninstall
// entries, Programs/AppData folders, home dot-dirs and running processes) and
// merge whatever looks like an AI coding agent into the detected list. Unknown
// apps become "found-*" agents instead of being silently ignored.
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct DiscoveredApp {
    name: String,
    path: String,
    source: &'static str,
}

fn normalize_name(raw: &str) -> String {
    raw.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn slug(raw: &str) -> String {
    let mut out = String::new();
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if !trimmed.is_empty() {
        return trimmed.chars().take(40).collect();
    }
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    raw.hash(&mut h);
    format!("{:x}", h.finish())
}

/// Distinctive words that almost always mean an AI coding agent / assistant.
const AGENT_WORDS: &[&str] = &[
    "claude", "codex", "copilot", "cursor", "windsurf", "cline", "kilo code",
    "aider", "opencode", "open code", "goose", "kiro", "junie", "warp", "augment", "amazon q",
    "openhands", "crush", "devin", "mistral vibe", "trae", "workbuddy", "work buddy",
    "codebuddy", "marscode", "mars code", "doubao", "豆包", "qoder", "qwen", "通义", "lingma",
    "灵码", "comate", "文心", "iflow", "心流", "kimi", "minimax", "mimo", "zcode", "codegeex",
    "deepseek", "cindy", "iflycode", "讯飞", "deveco", "grok", "hermes", "muse code",
    "atomcode", "nanobot", "shelley", "paimon", "miniq", "empryo", "hanako",
    "智能体", "编程助手", "代码助手", "ai coding", "ai code", "ai ide", "ai agent",
];

fn looks_like_agent(name: &str) -> bool {
    let n = normalize_name(name);
    if n.is_empty() {
        return false;
    }
    AGENT_WORDS.iter().any(|word| n.contains(word))
}

fn is_noise(name: &str) -> bool {
    let n = name.to_lowercase();
    [
        "uninstall", "unins", "updater", "update ", "update.exe", "redistributable",
        "runtime", "driver", "service", "crash", "reporter", "webview", "node.js",
        "python", "sdk", "library", "documentation", "readme", "卸载", "管理工具",
        "report", "problem", "installer", " hub",
    ]
    .iter()
    .any(|w| n.contains(w))
}

fn clean_app_name(raw: &str) -> String {
    let mut s = raw
        .trim()
        .trim_end_matches(" (User)")
        .trim_end_matches(" (x64)")
        .to_string();
    loop {
        let mut parts: Vec<&str> = s.split_whitespace().collect();
        if parts.len() < 2 {
            break;
        }
        let last = parts[parts.len() - 1];
        let version = last.trim_start_matches(['v', 'V']);
        let looks_version = !version.is_empty()
            && version.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
            && version
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_');
        if !looks_version {
            break;
        }
        parts.pop();
        s = parts.join(" ");
    }
    s
}

fn is_neutral_token(token: &str) -> bool {
    matches!(
        token,
        "cli" | "code" | "cn" | "global" | "ai" | "app" | "desktop" | "ide" | "editor"
            | "studio" | "build" | "cowork" | "coding" | "assistant" | "terminal" | "tool"
            | "tools" | "beta" | "stable" | "dev" | "preview" | "x64" | "official"
    )
}

/// Match a local app name against the static registry. Longest name wins so
/// "Trae CN" does not get folded into "Trae".
fn match_static(name: &str) -> Option<&'static AgentDef> {
    let n = normalize_name(name);
    if n.is_empty() {
        return None;
    }
    let padded = format!(" {n} ");
    let tokens: Vec<&str> = n.split(' ').collect();
    let mut best: Option<(&'static AgentDef, usize)> = None;
    for def in AGENTS {
        let mut score = 0usize;
        let dn = normalize_name(def.name);
        if dn == n {
            score = score.max(dn.chars().count() + 3);
        }
        if dn.chars().count() >= 4 && padded.contains(&format!(" {dn} ")) {
            score = score.max(dn.chars().count());
        }
        // "GitHub Copilot" (Start Menu) is the same product as
        // "GitHub Copilot CLI" in the registry.
        if n.chars().count() >= 4 && dn.starts_with(&format!("{n} ")) {
            let rest = &dn[n.len() + 1..];
            if rest.split(' ').filter(|t| !t.is_empty()).all(is_neutral_token) {
                score = score.max(n.chars().count());
            }
        }
        for cmd in def.commands {
            let c = normalize_name(cmd);
            if c.is_empty() {
                continue;
            }
            let hit = if c.chars().count() <= 3 {
                tokens.iter().any(|t| *t == c)
            } else if n == c {
                true
            } else {
                // "Trae CN" / "Qoder CN" are the same product, but "Grok Bot"
                // is a different app from "Grok Build": require neutral extras.
                let extra_ok = |rest: &str| {
                    rest.split(' ')
                        .filter(|t| !t.is_empty())
                        .all(is_neutral_token)
                };
                (n.starts_with(&format!("{c} ")) && extra_ok(&n[c.len() + 1..]))
                    || (n.ends_with(&format!(" {c}")) && extra_ok(&n[..n.len() - c.len() - 1]))
            };
            if hit {
                score = score.max(c.chars().count() + 2);
            }
        }
        if score > 0 && best.as_ref().map(|(_, s)| score > *s).unwrap_or(true) {
            best = Some((def, score));
        }
    }
    best.map(|(def, _)| def)
}

fn run_capture(program: &str, args: &[&str]) -> String {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    crate::platform::hide_console(&mut cmd);
    match cmd.output() {
        Ok(out) => String::from_utf8_lossy(&out.stdout).into_owned(),
        Err(_) => String::new(),
    }
}

/// 从 .lnk 里读出真实目标路径。
///
/// 开始菜单里的快捷方式只是入口，真正能启动的是它指向的 exe。这里不引
/// COM 依赖，直接扫 ShellLink 里的 UTF-16LE / ANSI 字符串，挑第一个磁盘上
/// 真实存在的可执行文件；解析失败就退回 .lnk 本身。
fn resolve_lnk_target(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let mut candidates: Vec<String> = Vec::new();
    // UTF-16LE：按偶数和奇数偏移各扫一遍，避免字符串起始位错开。
    for offset in [0usize, 1usize] {
        let mut current: Vec<u16> = Vec::new();
        let mut i = offset;
        while i + 1 < bytes.len() {
            let unit = u16::from_le_bytes([bytes[i], bytes[i + 1]]);
            if (0x20..0x7f).contains(&unit) {
                current.push(unit);
            } else {
                if current.len() >= 6 {
                    candidates.push(String::from_utf16_lossy(&current));
                }
                current.clear();
            }
            i += 2;
        }
        if current.len() >= 6 {
            candidates.push(String::from_utf16_lossy(&current));
        }
    }
    // ANSI：老安装包偶尔只写窄字符路径。
    let mut ascii = String::new();
    for byte in &bytes {
        if (0x20..0x7f).contains(byte) {
            ascii.push(*byte as char);
        } else {
            if ascii.len() >= 8 {
                candidates.push(ascii.clone());
            }
            ascii.clear();
        }
    }
    if ascii.len() >= 8 {
        candidates.push(ascii);
    }

    for candidate in candidates {
        let trimmed = candidate.trim().trim_matches('\u{0}');
        let lower = trimmed.to_ascii_lowercase();
        if !lower.ends_with(".exe") {
            continue;
        }
        let expanded = paths::expand(trimmed);
        if expanded.is_file() {
            return Some(expanded.to_string_lossy().into_owned());
        }
    }
    None
}

fn collect_shortcuts(dir: &Path, out: &mut Vec<DiscoveredApp>, depth: usize) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_shortcuts(&path, out, depth + 1);
        } else if path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            if looks_like_agent(&name) {
                // 只有指向真实可执行文件的快捷方式才算应用。指向文件夹的
                // 快捷方式多半是项目入口（例如桌面上「claude做的火柴人.lnk」
                // 指向项目目录），按文件名匹配会把项目名误当成 Agent。
                let Some(target) = resolve_lnk_target(&path) else {
                    continue;
                };
                out.push(DiscoveredApp {
                    name,
                    path: target,
                    source: "开始菜单",
                });
            }
        }
    }
}

fn collect_children(dir: &Path, source: &'static str, out: &mut Vec<DiscoveredApp>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if looks_like_agent(&name) && !is_noise(&name) {
            out.push(DiscoveredApp {
                name,
                path: entry.path().to_string_lossy().into_owned(),
                source,
            });
        }
    }
}

/// 把 `reg query <root> /s` 的输出拆成「注册表键 → 值表」。
fn parse_reg_blocks(text: &str) -> Vec<(String, std::collections::HashMap<String, String>)> {
    let mut out = Vec::new();
    let mut key = String::new();
    let mut values = std::collections::HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("HKEY") {
            if !key.is_empty() {
                out.push((std::mem::take(&mut key), std::mem::take(&mut values)));
            } else {
                values.clear();
            }
            key = trimmed.to_string();
            continue;
        }
        let Some(pos) = trimmed.find("REG_") else {
            continue;
        };
        let name = trimmed[..pos].trim();
        // 类型标记之后才是值；不能按字母裁剪，否则 C:\ 开头的路径会被吃掉首字母。
        let rest = &trimmed[pos..];
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let value = rest[end..].trim();
        if !name.is_empty() && !value.is_empty() {
            values.insert(name.to_lowercase(), value.to_string());
        }
    }
    if !key.is_empty() {
        out.push((key, values));
    }
    out
}

fn registry_apps() -> Vec<DiscoveredApp> {
    #[cfg(not(windows))]
    {
        return Vec::new();
    }
    #[cfg(windows)]
    {
        let roots = [
            r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        ];
        // Three independent `reg query` invocations run in parallel; on a
        // typical machine this keeps first detection under ~1s.
        std::thread::scope(|scope| {
            let handles: Vec<_> = roots
                .iter()
                .map(|root| {
                    scope.spawn(move || {
                        let mut found = Vec::new();
                        let text = run_capture("reg", &["query", root, "/s"]);
                        for (key, values) in parse_reg_blocks(&text) {
                            let Some(name) = values.get("displayname") else {
                                continue;
                            };
                            if name.len() < 2 || !looks_like_agent(name) || is_noise(name) {
                                continue;
                            }
                            // InstallLocation 才是真正的安装目录；只读 DisplayName
                            // 会得到「知道叫什么、不知道装在哪」。
                            let location = values
                                .get("installlocation")
                                .filter(|value| !value.trim().is_empty())
                                .cloned();
                            let icon = values
                                .get("displayicon")
                                .map(|value| value.trim().trim_matches('"').to_string());
                            let mut path = location
                                .clone()
                                .unwrap_or_else(|| key.clone());
                            if let Some(icon) = icon {
                                let expanded = paths::expand(&icon);
                                if expanded.is_file() {
                                    path = expanded.to_string_lossy().into_owned();
                                }
                            }
                            found.push(DiscoveredApp {
                                name: name.trim().to_string(),
                                path,
                                source: "注册表卸载项",
                            });
                        }
                        found
                    })
                })
                .collect();
            let mut out = Vec::new();
            for handle in handles {
                if let Ok(mut items) = handle.join() {
                    out.append(&mut items);
                }
            }
            out
        })
    }
}

fn process_apps() -> Vec<DiscoveredApp> {
    let text = run_capture("tasklist", &["/FO", "CSV", "/NH"]);
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix('"') else {
            continue;
        };
        let Some(end) = rest.find('"') else {
            continue;
        };
        let file = &rest[..end];
        let stem = file
            .strip_suffix(".exe")
            .or_else(|| file.strip_suffix(".EXE"))
            .unwrap_or(file);
        if looks_like_agent(stem) && !is_noise(stem) {
            out.push(DiscoveredApp {
                name: stem.to_string(),
                path: format!("process:{file}"),
                source: "运行进程",
            });
        }
    }
    out
}

/// 桌面客户端不生成 `~/.xxx`，最稳的锚点是 `%LOCALAPPDATA%\<标识>` 数据目录。
/// 这里只登记能确认产品身份的目录名，避免把缓存目录当成 Agent。
const LOCALAPPDATA_APPS: &[(&str, &str)] = &[
    ("Qianwen", "千问"),
    ("com.tencent.yuanbao", "元宝"),
    ("Doubao", "豆包"),
    ("kimi-desktop", "Kimi"),
    ("Moonshot", "Kimi"),
];

fn data_dir_apps() -> Vec<DiscoveredApp> {
    let Ok(local) = env::var("LOCALAPPDATA") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (folder, name) in LOCALAPPDATA_APPS {
        let path = Path::new(&local).join(folder);
        if path.is_dir() {
            out.push(DiscoveredApp {
                name: (*name).to_string(),
                path: path.to_string_lossy().into_owned(),
                source: "数据目录",
            });
        }
    }
    out
}

fn discovery_cache() -> &'static Mutex<Option<(Instant, Vec<DiscoveredApp>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<DiscoveredApp>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn discover_local_apps() -> Vec<DiscoveredApp> {
    if let Ok(cache) = discovery_cache().lock() {
        if let Some((at, apps)) = cache.as_ref() {
            if at.elapsed().as_secs() < 600 {
                return apps.clone();
            }
        }
    }

    let mut out: Vec<DiscoveredApp> = Vec::new();
    if let Ok(appdata) = env::var("APPDATA") {
        collect_shortcuts(
            &Path::new(&appdata).join(r"Microsoft\Windows\Start Menu\Programs"),
            &mut out,
            0,
        );
        collect_children(Path::new(&appdata), "AppData", &mut out);
    }
    if let Ok(programdata) = env::var("PROGRAMDATA") {
        collect_shortcuts(
            &Path::new(&programdata).join(r"Microsoft\Windows\Start Menu\Programs"),
            &mut out,
            0,
        );
    }
    // Desktop shortcuts are how many domestic desktop agents (豆包, Copilot)
    // are actually launched; without this, detection saw the install path but
    // could not open the app.
    for base in [env::var("PUBLIC").ok(), env::var("USERPROFILE").ok()]
        .into_iter()
        .flatten()
    {
        collect_shortcuts(&Path::new(&base).join("Desktop"), &mut out, 0);
    }
    if let Ok(local) = env::var("LOCALAPPDATA") {
        collect_children(&Path::new(&local).join("Programs"), "安装目录", &mut out);
    }
    if let Ok(home) = env::var("USERPROFILE") {
        if let Ok(entries) = std::fs::read_dir(&home) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if path.is_dir() && name.starts_with('.') && looks_like_agent(&name) {
                    out.push(DiscoveredApp {
                        name: name.trim_start_matches('.').to_string(),
                        path: path.to_string_lossy().into_owned(),
                        source: "用户目录",
                    });
                }
            }
        }
    }
    out.extend(registry_apps());
    out.extend(data_dir_apps());
    out.extend(process_apps());

    // Deduplicate identical paths so evidence stays readable.
    let mut seen = std::collections::HashSet::new();
    out.retain(|app| seen.insert(format!("{}|{}", app.name.to_lowercase(), app.path)));

    if let Ok(mut cache) = discovery_cache().lock() {
        *cache = Some((Instant::now(), out.clone()));
    }
    out
}

pub fn invalidate_discovery_cache() {
    if let Ok(mut cache) = discovery_cache().lock() {
        *cache = None;
    }
}

/// Agent ids whose process is currently running (IDE/desktop agents first).
pub fn running_agent_ids() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for app in process_apps() {
        if let Some(def) = match_static(&app.name) {
            if !out.iter().any(|id| id == def.id) {
                out.push(def.id.to_string());
            }
        }
    }
    out.sort_by_key(|id| match find(id).map(|d| d.category) {
        Some("ide") | Some("desktop") => 0,
        _ => 1,
    });
    out
}

fn find_exe_in(dir: &Path, tokens: &[String], depth: usize) -> Option<String> {
    if depth > 3 {
        return None;
    }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            dirs.push(path);
            continue;
        }
        let file = entry.file_name().to_string_lossy().into_owned();
        let lower = file.to_lowercase();
        if !lower.ends_with(".exe") || is_noise(&lower) {
            continue;
        }
        let stem = normalize_name(lower.trim_end_matches(".exe"));
        if tokens.iter().any(|t| stem.contains(t)) {
            return Some(path.to_string_lossy().into_owned());
        }
    }
    for sub in dirs {
        if let Some(found) = find_exe_in(&sub, tokens, depth + 1) {
            return Some(found);
        }
    }
    None
}

/// Resolve a GUI launcher (exe or Start Menu shortcut) for an agent.
pub fn find_launcher(agent_id: &str) -> Option<String> {
    let def = find(agent_id)?;
    let mut index = HashMap::new();
    index_path(&mut index);
    for cmd in def.commands {
        if let Some(path) = index.get(&cmd.to_lowercase()) {
            // Vendor "browsers" (e.g. 豆包浏览器) register the same stem as the
            // desktop app. Opening one with a project path just browses a
            // file:// directory, so never treat it as the Agent launcher.
            let lower = path.to_lowercase();
            if !lower.contains("browser") && !path.contains("浏览器") {
                return Some(path.clone());
            }
        }
    }
    let apps = discover_local_apps();
    let mut dirs = Vec::new();
    let mut shortcuts = Vec::new();
    for app in &apps {
        if match_static(&app.name).map(|d| d.id) != Some(def.id) {
            continue;
        }
        let path = Path::new(&app.path);
        if path.is_dir() {
            dirs.push(app.path.clone());
        } else if path
            .extension()
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            shortcuts.push(app.path.clone());
        }
    }
    let tokens: Vec<String> = normalize_name(def.name)
        .split(' ')
        .filter(|t| t.chars().count() >= 3)
        .map(|t| t.to_string())
        .collect();
    for dir in dirs {
        if let Some(exe) = find_exe_in(Path::new(&dir), &tokens, 0) {
            return Some(exe);
        }
    }
    shortcuts.retain(|p| {
        let name = Path::new(p)
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        !name.contains("浏览器") && !name.contains("browser")
    });
    shortcuts.into_iter().next()
}

/// 国内发行版（Trae CN / Qoder / WorkBuddy AI 等）的显示名和静态 Agent id
/// 常常对不上，静态表找不到入口时按检测到的名字再匹配一次快捷方式/exe。
pub fn find_launcher_by_name(name: &str) -> Option<String> {
    let tokens: Vec<String> = normalize_name(name)
        .split(' ')
        .filter(|token| token.chars().count() >= 3)
        .map(|token| token.to_string())
        .collect();
    if tokens.is_empty() {
        return None;
    }
    let mut best: Option<(usize, String)> = None;
    for app in discover_local_apps() {
        if app.path.to_lowercase().contains("browser") || app.path.contains("浏览器") {
            continue;
        }
        let hay = normalize_name(&format!("{} {}", app.name, app.path));
        let score = tokens
            .iter()
            .filter(|token| hay.contains(token.as_str()))
            .count();
        if score == 0 {
            continue;
        }
        if best.as_ref().map(|(value, _)| score > *value).unwrap_or(true) {
            best = Some((score, app.path.clone()));
        }
    }
    best.map(|(_, path)| path)
}

/// 先走静态 id 表，再按显示名兜底；待办执行用它判断 GUI Agent 能否启动。
pub fn launcher_for(agent: &crate::models::DetectedAgent) -> Option<String> {
    find_launcher(&agent.id).or_else(|| find_launcher_by_name(&agent.name))
}

/// One directory listing per PATH entry, instead of probing every command in
/// every directory (which made the first snapshot take seconds on Windows).
fn index_path(index: &mut std::collections::HashMap<String, String>) {
    let Some(path) = env::var_os("PATH") else {
        return;
    };
    let exts: Vec<String> = env::var("PATHEXT")
        .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string())
        .split(';')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect();
    for dir in env::split_paths(&path) {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            let Some(ext) = path.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())) else {
                continue;
            };
            if !exts.contains(&ext) {
                continue;
            }
            let stem = name.trim_end_matches(ext.as_str()).to_string();
            index.entry(stem).or_insert_with(|| path.to_string_lossy().into_owned());
            index.entry(name).or_insert_with(|| path.to_string_lossy().into_owned());
        }
    }
}

pub fn detect_all() -> Vec<DetectedAgent> {
    let mut path_index = std::collections::HashMap::new();
    index_path(&mut path_index);
    let mut list: Vec<DetectedAgent> = AGENTS
        .iter()
        .map(|def| {
            let mut evidence: Vec<String> = Vec::new();
            for raw in def.config_paths {
                let p = paths::expand(raw);
                if p.exists() {
                    evidence.push(p.to_string_lossy().into_owned());
                }
            }
            let command = def
                .commands
                .iter()
                .find_map(|c| path_index.get(&c.to_lowercase()).cloned());
            // 只有配置目录（例如别的工具顺手创建的 ~/.omp、~/.trae）不能说明真的装好了：
            // 必须有可执行命令，或证据里出现真实的程序/快捷方式/安装目录，避免把残留目录
            // 误报成已安装的 Agent。
            let strong_evidence = evidence.iter().any(|path| {
                let lower = path.to_lowercase();
                lower.ends_with(".exe")
                    || lower.ends_with(".lnk")
                    || lower.ends_with(".cmd")
                    || lower.ends_with(".bat")
                    || lower.ends_with(".app")
                    || lower.contains("programs")
                    || lower.contains("program files")
            });
            let installed = command.is_some() || strong_evidence;
            DetectedAgent {
                id: def.id.to_string(),
                name: def.name.to_string(),
                vendor: def.vendor.to_string(),
                region: def.region.to_string(),
                category: def.category.to_string(),
                installed,
                evidence: evidence.into_iter().take(3).collect(),
                command,
                instruction_file: def.instruction.to_string(),
                supports_hooks: def.supports_hooks,
                description: def.description.to_string(),
            }
        })
        .collect();

    // Merge everything that was found on this machine but is not covered by
    // the static registry. Unknown apps become first-class "found-*" agents.
    let mut names: HashMap<String, String> = HashMap::new();
    for app in discover_local_apps() {
        let normalized = normalize_name(&app.name);
        let exact_static = AGENTS.iter().find(|def| {
            normalize_name(def.name) == normalized
                || def
                    .commands
                    .iter()
                    .any(|c| normalize_name(c) == normalized)
        });
        if let Some(def) = match_static(&app.name).or(exact_static) {
            if let Some(agent) = list.iter_mut().find(|a| a.id == def.id) {
                agent.installed = true;
                if !agent.evidence.contains(&app.path) && agent.evidence.len() < 5 {
                    agent.evidence.push(app.path.clone());
                }
            }
            continue;
        }
        // Only user-facing sources create new agents. AppData folders and
        // running processes are full of helpers (hub/host/service/bot) and
        // reverse-domain identifiers; they are useful as evidence, not as apps.
        if !matches!(
            app.source,
            "开始菜单" | "安装目录" | "注册表卸载项" | "数据目录"
        ) {
            continue;
        }
        if !looks_like_agent(&app.name) || is_noise(&app.name) {
            continue;
        }
        let display: String = clean_app_name(&app.name).chars().take(40).collect();
        if display.is_empty() {
            continue;
        }
        let id = format!("found-{}", slug(&display));
        if let Some(existing) = list.iter_mut().find(|a| a.id == id) {
            if !existing.evidence.contains(&app.path) && existing.evidence.len() < 5 {
                existing.evidence.push(app.path.clone());
            }
            continue;
        }
        names.insert(id.clone(), display.clone());
        list.push(DetectedAgent {
            id,
            name: display,
            vendor: "本机发现".into(),
            region: "local".into(),
            category: "desktop".into(),
            installed: true,
            evidence: vec![app.path],
            command: None,
            instruction_file: "AGENTS.md".into(),
            supports_hooks: false,
            description: if app.source == "数据目录" {
                "本机动态发现（数据目录）。桌面客户端通常没有规则落点，目前支持推送人设与任务，不要当作已注入契约。".into()
            } else {
                format!(
                    "本机动态发现（{}），不在静态注册表中。可以像其他 Agent 一样分配人设、注入契约。",
                    app.source
                )
            },
        });
    }
    // 动态发现的应用如果和静态 Agent 指向同一个可执行文件或同名的已安装 Agent，
    // 就不再重复列一个 found-* 条目（例如 TraeCode CN / WorkBuddyAI 重复项）。
    let static_exes: Vec<String> = list
        .iter()
        .filter(|agent| !agent.id.starts_with("found-"))
        .flat_map(|agent| agent.evidence.iter())
        .map(|path| path.to_lowercase().replace('/', "\\"))
        .filter(|path| path.ends_with(".exe"))
        .collect();
    let static_names: std::collections::HashSet<String> = list
        .iter()
        .filter(|agent| !agent.id.starts_with("found-"))
        .map(|agent| normalize_name(&agent.name))
        .collect();
    list.retain(|agent| {
        if !agent.id.starts_with("found-") {
            return true;
        }
        if static_names.contains(&normalize_name(&agent.name)) {
            return false;
        }
        !agent.evidence.iter().any(|path| {
            let lower = path.to_lowercase().replace('/', "\\");
            static_exes.iter().any(|exe| {
                exe == &lower
                    || exe
                        .strip_prefix(&format!("{lower}\\"))
                        .is_some()
            })
        })
    });

    // User-declared profiles are first-class agents even when the static
    // registry and local app discovery do not know them. This is the escape
    // hatch for Agents that only exist on another machine.
    for profile in crate::agent_profiles::user_profiles() {
        if list.iter().any(|agent| agent.id == profile.id) {
            continue;
        }
        let evidence: Vec<String> = profile
            .detect_paths
            .iter()
            .filter_map(|raw| crate::agent_profiles::expand_path(raw))
            .filter(|path| path.exists())
            .map(|path| path.display().to_string())
            .collect();
        let configured = !profile.global_instructions.is_empty()
            || !profile.project_rules.is_empty()
            || !profile.skills_dirs.is_empty();
        if evidence.is_empty() && !configured {
            continue;
        }
        list.push(DetectedAgent {
            id: profile.id.clone(),
            name: profile.name.clone(),
            vendor: "自定义档案".into(),
            region: "local".into(),
            category: "custom".into(),
            installed: true,
            evidence: if evidence.is_empty() {
                vec![crate::agent_profiles::profiles_file().display().to_string()]
            } else {
                evidence
            },
            command: None,
            instruction_file: profile
                .project_rules
                .first()
                .cloned()
                .or_else(|| profile.global_instructions.first().cloned())
                .unwrap_or_else(|| "AGENTS.md".into()),
            supports_hooks: false,
            description: if profile.notes.trim().is_empty() {
                "用户自定义 Agent 档案（agent-profiles.json）".into()
            } else {
                profile.notes.clone()
            },
        });
    }
    if let Ok(mut cache) = dynamic_names().lock() {
        *cache = names;
    }
    list
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_names_and_false_positives_are_stable() {
        assert_eq!(match_static("豆包").map(|d| d.id), Some("doubao"));
        assert_ne!(match_static("Qoder CN").map(|d| d.id), Some("continue"));
        assert_eq!(match_static("Trae CN").map(|d| d.id), Some("trae-cn"));
        assert!(match_static("Tuanjie 1.6.12").is_none());
    }

    #[test]
    fn registry_blocks_keep_install_location() {
        // 真实 `reg query /s` 输出的缩进和类型标记要能正确拆分。
        let text = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Uninstall\\Yuanbao\r\n    DisplayName    REG_SZ    元宝\r\n    InstallLocation    REG_SZ    D:\\HRSoftstore\\Install\\yuanbao\r\n\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Uninstall\\Other\r\n    DisplayName    REG_SZ    C:\\Tools\\Other\r\n";
        let blocks = parse_reg_blocks(text);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].1.get("displayname").map(String::as_str), Some("元宝"));
        assert_eq!(
            blocks[0].1.get("installlocation").map(String::as_str),
            Some(r"D:\HRSoftstore\Install\yuanbao")
        );
        // 值以字母开头时不能被类型解析吃掉首字母。
        assert_eq!(
            blocks[1].1.get("displayname").map(String::as_str),
            Some(r"C:\Tools\Other")
        );
    }
}
