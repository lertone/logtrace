# 外部 Agent 适配器

## 职责

把「所有受支持的 CLI」收敛成**三个适配器族**：

| 族 | 代表 | 协议 | 会话日志 | 指令文件 |
|---|---|---|---|---|
| **Claude 族** | Claude Code | `stream-json` | `~/.claude/projects/<project>/*.jsonl` | CLAUDE.md |
| **Codex 族** | Codex CLI | `app-server` | `~/.codex/sessions/**/rollout-*.jsonl` | AGENTS.md |
| **ACP 族** | OpenCode / Copilot / Gemini / Qwen / Kimi / iFlow / Cursor / 豆包 / MiniMax / Qoder / CodeBuddy / Trae / Cline / Kilo / Auggie / Goose / OpenHands / **PI 等任意 ACP CLI** | JSON-RPC over stdio | 由 CLI 自己上报 | 各自约定 |

实现文件：`agent-workbench/src-tauri/src/adapters/`（`mod.rs` 类型定义 / `builtin.rs` 内置表 /
`custom.rs` 自定义登记 / `probe.rs` 探测与命令 / `resolve.rs` 解析与能力分派）。

以前 CLI 的特判散落在 `session_chat.rs`、`sessions/agents.rs`、`usage.rs`、`cli_catalog.rs`，
新增一个 CLI 要改四五个地方。现在统一在适配器描述里：**能力位 + 命令 + 参数**。

## 对外接口

```rust
pub struct AgentAdapter {
    pub agent_id: String,        // claude-code / codex / opencode / ...
    pub name: String,
    pub vendor: String,
    pub family: AdapterFamily,   // Claude | Codex | Acp
    pub commands: Vec<String>,   // 按顺序探测 PATH
    pub args: Vec<String>,       // ACP 族的子命令（如 ["--acp"]）
    pub capabilities: AdapterCapabilities,
    pub cataloged: bool,         // 内置目录里是否有安装引导
}

pub struct AdapterCapabilities {
    pub chat: bool,          // 能在工作台续聊
    pub one_shot: bool,      // 能一次性执行
    pub list_sessions: bool, // 支持 ACP session/list
    pub native_usage: bool,  // 能从本地日志解析逐次 token
    pub instruction_file: bool, // 支持项目指令文件
    pub hooks: bool,         // 支持 hooks（Claude PreToolUse）
}
```

Tauri 命令：

- `agent_adapters()` → 全部适配器（内置 + 自定义）
- `add_acp_adapter(agent_id, name, vendor?, command, args?, list_sessions?)` → 先探测再落盘
- `remove_acp_adapter(agent_id)`

调用方只问能力，不硬编码 `agent_id`：

```rust
adapters::is_chattable(id)      // 能否在工作台续聊
adapters::acp_launch(id)        // ACP 族的命令与参数
adapters::is_acp(id)            // 是否 ACP 族
adapters::adapter_for(id)       // 完整描述
```

## 通用 ACP 接入（覆盖「CLI 列表不全面」）

内置表 `ACP_SPECS` 覆盖 17 个常见 ACP CLI。对表外的 CLI（例如 **PI**），用户可以：

1. 在「设置 › Agent 适配器」填命令（如 `pi`）与参数（如 `acp`）；
2. Log Trace 用 `probe_acp_command` 启动进程、发送 `initialize` JSON-RPC；
3. 4 秒内收到合法 JSON-RPC 响应即视为 ACP CLI，写入 `~/.agent-ledger/adapters.json`；
4. 之后该 CLI 按 ACP 族统一处理：聊天、会话、检测、用量（对话页上报的 token）。

自定义适配器 id 覆盖内置同名项；移除自定义项即回退内置。

## 数据流

```
前端设置页
  └─ add_acp_adapter() ──► probe_acp_command()
                              └─ 通过 ──► adapters.json
                                           └─ all_adapters_with_custom()
                                                 ├─ session_chat: is_chattable / acp_launch
                                                 ├─ sessions: 扫描（内置族的日志）
                                                 └─ usage: 对话页 token 上报
```

## 失败模式

| 情况 | 表现 | 处理 |
|---|---|---|
| 命令不在 PATH | `probe_acp_command` 返回「没有找到命令」 | 设置页提示，不落盘 |
| 进程不是 ACP | 4 秒超时 / 进程提前退出 | 提示「不是 ACP CLI」，不落盘 |
| 探测进程残留 | `probe_acp_command` 结束会 `kill_process_tree` | 避免留下僵尸进程 |
| 自定义命令改名 | 启动失败提示「没有找到命令」 | 用户重新登记 |

## 设计取舍

- **能力位而不是类型判断**：UI 用 `capabilities.chat` 等决定是否展示入口，新族只需补能力位。
  `supports_one_shot` 也只看 `capabilities.one_shot`；ACP 族里 opencode / copilot-cli 的
  一次性执行能力记在 `ACP_ONE_SHOT`，不再在函数里硬编码 agent_id。
- **探测再落盘**：避免接入一个根本不是 ACP 的命令，聊天时才发现一直失败。
- **内置 + 自定义合并**：自定义 id 覆盖内置，避免「内置没有、用户也无法接」的尴尬；
  解析层 `adapter_for` 同样优先查自定义，否则聊天会落到 Codex 的 `app-server` 分支。
- **解析层与设置页看到的是同一份数据**：`is_acp` / `acp_launch` / `acp_supports_list` 全部
  走 `adapter_for`（含自定义），不再只查内置表。
- **0.14.1 范围**：`adapters/` 是描述层；聊天/会话的既有实现按族分派到原有函数，未重写协议实现。
