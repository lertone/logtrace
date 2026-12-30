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

const records = [
  ["Log Trace", "claude-code", "Claude Code", "完成远程派单回执与待办同步", "doing"],
  ["Atlas API", "codex", "Codex", "核对请求缓存和模型用量归属", "failed"],
  ["Orbit Web", "", "Claude Code", "调整项目列表在平板上的布局", "open"],
  ["Cloud Notes", "codex", "Codex", "离线速记合并已完成", "done"],
];
const projects = records.map(([name, executorAgent, lastAgent, lastSummary], index) => ({
  id: `project-${index}`, name, path: `/workspace/${name}`, executorAgent, lastAgent, lastSummary,
  agents: [], injected: [], agentHints: [], isGit: true, branch: "main", currentVersion: `v0.${index + 1}.0`,
  entryCount: 48 - index * 6, tokens: 0, guardInstalled: index !== 1, dirty: index === 0,
}));
const entries = projects.map((project, index) => ({
  id: `entry-${index}`, project: project.name, agent: project.lastAgent,
  kind: index === 0 ? "remote_control" : "agent_record", summary: index === 0 ? "手机派单 · 已启动（终端） · 待办 0001" : project.lastSummary,
  timestamp: new Date(Date.now() - index * 600000).toISOString(),
}));
const costs = projects.map((project, index) => ({
  project: project.name, projectId: project.id, agent: project.lastAgent, provider: "example.test", model: "Demo-1",
  input: (4 - index) * 100000, output: (4 - index) * 10000, calls: 4 - index, unmetered: 0,
  cacheRead: 0, cacheWrite: 0, cachedInput: 0,
}));
const usage = costs.map(group => ({
  ...group, totalTokens: group.input + group.output, gatewayTokens: group.input + group.output, unobservedCalls: 0,
  agents: [{ agent: group.agent, tokens: group.input + group.output, calls: group.calls }],
  series: [{ date: new Date().toISOString().slice(0, 10), tokens: group.input + group.output, calls: group.calls }],
}));
const demo = new URLSearchParams(location.search).has("workspace");

export async function invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (command === "get_snapshot") return (demo ? structuredClone({
    ...snapshot, projects, entries, usage,
    stats: { ...snapshot.stats, totalProjects: 4, installedAgents: 2, totalEntries: 156, entriesLast7d: 25, todayMinutes: 103 },
    agents: records.slice(0, 2).map(([, id, name]) => ({ id, name, installed: true })),
    todos: records.map(([project, , , content, status], index) => ({ id: `todo-${index}`, project, content, status, updatedAt: entries[index].timestamp })),
  }) : snapshot) as T;
  if (command === "set_project_executor" && demo) {
    const project = projects.find(item => item.id === args?.projectId);
    if (project) project.executorAgent = String(args?.agentId ?? "");
    return undefined as T;
  }
  if (command === "usage_report" && demo) return { projects: usage, providers: ["example.test"], models: ["Demo-1"], costs, truncated: false } as T;
  if (command === "search_project_files") return [] as T;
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
  if (command === "usage_report") return { projects: [], providers: [], models: [], costs: [], truncated: false } as T;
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
