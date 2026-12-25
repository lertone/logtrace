/** 能在 Agent 工作台里续聊/新建的 CLI，与后端 `is_chattable` 保持一致。 */
export interface ChatAgent {
  id: string;
  label: string;
}

export const CHAT_AGENTS: ChatAgent[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
  { id: "copilot-cli", label: "GitHub Copilot" },
  { id: "gemini-cli", label: "Gemini CLI" },
  { id: "qwen-code", label: "Qwen Code" },
  { id: "cursor", label: "Cursor CLI" },
  { id: "kimi-cli", label: "Kimi CLI" },
  { id: "iflow", label: "iFlow CLI" },
  { id: "doubao", label: "豆包 CLI" },
  { id: "minimax-code", label: "MiniMax Code" },
  { id: "qoder-cli", label: "Qoder CLI" },
  { id: "codebuddy-code", label: "CodeBuddy Code" },
  { id: "trae-cli", label: "Trae CLI" },
  { id: "cline", label: "Cline CLI" },
  { id: "kilo-code", label: "Kilo Code CLI" },
  { id: "auggie", label: "Augment Code (Auggie)" },
  { id: "goose", label: "Goose" },
  { id: "openhands", label: "OpenHands" },
];

export const CHAT_AGENT_IDS = new Set(CHAT_AGENTS.map((agent) => agent.id));

export function chatAgentLabel(id: string): string {
  return CHAT_AGENTS.find((agent) => agent.id === id)?.label ?? id;
}
