//! 外部 Agent 适配器：把「所有受支持的 CLI」收敛成三个适配器族。
//!
//! - **Claude 族**：Anthropic Claude Code。`stream-json` 协议，会话日志在
//!   `~/.claude/projects/<project>/*.jsonl`，有 hooks、支持 skills。
//! - **Codex 族**：OpenAI Codex CLI。`app-server` 协议，rollout 日志在
//!   `~/.codex/sessions/**/rollout-*.jsonl`，读取 AGENTS.md。
//! - **ACP 族**：Agent Client Protocol 的通用适配器。协议是 JSON-RPC over
//!   stdio，任何实现了 ACP 的 CLI（OpenCode / Copilot / Gemini / Qwen /
//!   Kimi / iFlow / Cursor / 豆包 / MiniMax / Qoder / CodeBuddy / Trae /
//!   Cline / Kilo / Auggie / Goose / OpenHands / PI ...）只要登记「命令 + 参数」
//!   即可接入，不需要为每个 CLI 写一套特殊逻辑。
//!
//! 以前各处的 CLI 特判（聊天协议、会话扫描、用量解析、登录检测）分散在
//! `session_chat.rs` / `sessions/agents.rs` / `usage.rs` / `cli_catalog.rs`，
//! 加一个新 CLI 要改四五个地方。现在统一收在这里：适配器族提供能力位
//! （capabilities）与协议元数据，具体实现模块按族分派。

use serde::{Deserialize, Serialize};

/// 适配器族标识。序列化后给前端展示与统计用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AdapterFamily {
    Claude,
    Codex,
    Acp,
}

impl AdapterFamily {
    pub fn as_str(&self) -> &'static str {
        match self {
            AdapterFamily::Claude => "claude",
            AdapterFamily::Codex => "codex",
            AdapterFamily::Acp => "acp",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            AdapterFamily::Claude => "Claude 适配器",
            AdapterFamily::Codex => "Codex 适配器",
            AdapterFamily::Acp => "ACP 通用适配器",
        }
    }
}

/// 适配器能力位。UI 与调用方据此决定是否展示某个入口，不再硬编码 agent_id。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterCapabilities {
    /// 能在工作台里续聊（流式事件）。
    pub chat: bool,
    /// 能一次性执行（非交互进程）。
    pub one_shot: bool,
    /// 支持 ACP `session/list`，可直接向 CLI 要会话列表。
    pub list_sessions: bool,
    /// 能通过本地日志解析出逐次调用的 token。
    pub native_usage: bool,
    /// 支持项目指令文件（CLAUDE.md / AGENTS.md / 等）。
    pub instruction_file: bool,
    /// 支持 hooks（Claude Code 的 PreToolUse）。
    pub hooks: bool,
}

/// 一个外部 Agent 的适配器描述。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAdapter {
    pub agent_id: String,
    pub name: String,
    pub vendor: String,
    pub family: AdapterFamily,
    /// 启动命令候选（按顺序探测 PATH）。
    pub commands: Vec<String>,
    /// 启动参数（ACP 族为 ACP 子命令，Claude/Codex 族为空）。
    pub args: Vec<String>,
    pub capabilities: AdapterCapabilities,
    /// 内置目录里是否已有该 CLI 的安装/登录引导。
    pub cataloged: bool,
}

mod custom;
mod probe;
pub use custom::*;
pub use probe::*;

mod builtin;
pub use builtin::*;
use builtin::ACP_SPECS;

mod resolve;
pub use resolve::*;
