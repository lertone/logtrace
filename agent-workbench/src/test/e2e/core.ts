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
