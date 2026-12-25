// E2E 专用替身：浏览器里没有 Tauri 运行时，用一份空快照让界面完整渲染，
// 只用于 Playwright 冒烟（脚本命令、真实数据都由 Rust 端在桌面运行时提供）。
const config = {
  autoAllowMaxLines: 200,
  autoAllowMaxFiles: 20,
  splitAboveLines: 400,
  splitAboveFiles: 100,
  maxCommitsPerHour: 6,
  blockPush: true,
  watchWorkspace: true,
  backupKeep: 40,
  autoRegisterSessionProjects: true,
  autoCommit: false,
  assistantEnabled: false,
  assistantBaseUrl: "",
  assistantModel: "",
  gatewayEnabled: false,
  gatewayPort: 8787,
  gatewayOpenaiUpstream: "",
  gatewayAnthropicUpstream: "",
  companionEnabled: false,
  companionPort: 9410,
  companionLan: false,
  relayEnabled: false,
  relayHost: "",
  relayUser: "",
  relayKey: "",
  relayRemotePort: 22,
  relayPublicUrl: "",
  meshUrl: "",
  widgetMini: false,
};

const snapshot = {
  projects: [],
  agents: [],
  entries: [],
  proposals: [],
  todos: [],
  stats: {
    totalProjects: 0,
    totalEntries: 0,
    entriesLast7d: 0,
    pendingProposals: 0,
    securityEvents: 0,
    installedAgents: 0,
    todayMinutes: 0,
  },
  config,
  ledgerPath: "C:\\Users\\HP\\.agent-ledger\\ledger.jsonl",
  usage: [],
  timing: [],
  taskUsage: [],
  gatewayCalls: [],
  gatewayHijack: { enabled: false, files: [], entries: 0 },
};

export async function invoke<T = unknown>(command: string): Promise<T> {
  if (command === "get_snapshot") return snapshot as T;
  if (command === "get_permissions") {
    return {
      read: true,
      manage: true,
      execute: true,
      git: true,
    } as T;
  }
  if (command === "scan_agent_sessions") {
    return [
      {
        id: "demo-session",
        agentId: "claude-code",
        agent: "Claude Code",
        title: "演示会话：整理构建流程",
        project: "Log Trace",
        cwd: "C:\\Users\\HP\\Desktop\\Log Trace",
        updatedAt: new Date().toISOString(),
        messageCount: 2,
        source: "C:\\demo\\session.jsonl",
        tokens: 0,
      },
    ] as T;
  }
  if (command === "get_session_messages") {
    return [
      { role: "user", text: "帮我看一下这个项目的构建流程" },
      { role: "assistant", text: "先看 package.json 的 scripts：build 走 tsc + vite build。" },
    ] as T;
  }
  if (command === "cli_catalog") {
    return [
      {
        id: "claude-code",
        name: "Claude Code",
        vendor: "Anthropic",
        region: "global",
        description: "Anthropic 官方终端 Agent",
        chat: true,
        installed: true,
        path: "C:\\npm\\claude.cmd",
        version: "1.0.0",
        installKind: "npm",
        installPackage: "@anthropic-ai/claude-code",
        loginHint: "运行 claude 后按提示登录",
        loginCommand: "claude",
        authState: "ok",
        authDetail: "已登录",
        docs: "https://docs.anthropic.com/claude-code",
      },
      {
        id: "gemini-cli",
        name: "Gemini CLI",
        vendor: "Google",
        region: "global",
        description: "Google 官方终端 Agent",
        chat: true,
        installed: true,
        path: "C:\\npm\\gemini.cmd",
        version: "0.74.1",
        installKind: "npm",
        installPackage: "@google/gemini-cli",
        loginHint: "运行 gemini 完成 Google 登录",
        loginCommand: "gemini",
        authState: "logged_out",
        authDetail: "未登录",
        docs: "https://github.com/google-gemini/gemini-cli",
      },
    ] as T;
  }
  if (command === "login_cli_agent") return "claude auth login" as T;
  if (command === "resolve_chat_permission") return undefined as T;
  if (command === "list_chat_permissions") return [] as T;
  if (command === "search_chat_text") return [] as T;
  if (command === "send_session_message") return "run-demo" as T;
  if (command === "stop_session_chat") return null as T;
  if (command === "list_history") return [] as T;
  if (command === "get_usage_report") return [] as T;
  if (command === "list_skills") return [] as T;
  if (command === "list_persona_pools") return [] as T;
  if (command === "companion_devices") return [] as T;
  if (command === "github_config") {
    return {
      tokenSet: false,
      tokenHint: "",
      syncRepo: "",
      login: "",
      mode: "",
      ghAvailable: false,
      ghLogin: "",
    } as T;
  }
  return null as T;
}

export function convertFileSrc(path: string): string {
  return path;
}
