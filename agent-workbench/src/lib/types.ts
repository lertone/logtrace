export interface ChangeScale {
  lines: number;
  files: number;
}

export interface Attachment {
  name: string;
  path: string;
  mime: string;
  size: number;
  kind: "image" | "video" | "file" | string;
}

export interface LedgerEntry {
  id: string;
  kind: string;
  timestamp: string;
  project: string;
  agent: string;
  summary: string;
  versionTag: string;
  filesTouched: string[];
  nextStep: string;
  changeScale: ChangeScale | null;
  message: string;
  content: string;
  attachments?: Attachment[];
  source: string;
  [key: string]: unknown;
}

export interface InjectedFile {
  agentId: string;
  agentName: string;
  file: string;
  exists: boolean;
  injected: boolean;
  outdated: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  agents: string[];
  executorAgent?: string;
  alias?: string;
  note: string;
}

export interface ProjectView {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  agents: string[];
  executorAgent?: string;
  alias?: string;
  note: string;
  entryCount: number;
  lastSummary: string;
  lastActivity: string;
  lastAgent?: string;
  lastAgentId?: string;
  currentVersion: string;
  isGit: boolean;
  branch: string;
  dirty: boolean;
  injected: InjectedFile[];
  pendingProposals: number;
  guardInstalled: boolean;
  guardState: string;
  /** 用户手动卸载过守卫：重启后不会再自动安装。 */
  guardDisabled?: boolean;
  containerWarning: string;
  containerBlocked: boolean;
  agentHints: string[];
  remote: string;
  briefExists: boolean;
  tokens: number;
  tokenSessions: number;
}

export interface AgentUsage {
  agent: string;
  tokens: number;
  calls: number;
  gatewayTokens?: number;
  nativeTokens?: number;
}

export interface UsagePoint {
  date: string;
  tokens: number;
  calls: number;
}

export interface ModelUsage {
  model: string;
  provider: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  calls: number;
}

export interface UsageReport {
  projects: ProjectUsage[];
  providers: string[];
  models: string[];
}

export interface ProjectUsage {
  project: string;
  projectId: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  estimatedCalls: number;
  unobservedCalls: number;
  agents: AgentUsage[];
  lastAt: string;
  series?: UsagePoint[];
  gatewayTokens?: number;
  nativeTokens?: number;
  nativeCalls?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ProjectTiming {
  project: string;
  projectId: string;
  openTodos: number;
  doingTodos: number;
  doneTodos: number;
  avgMinutes: number;
  lastDoneAt: string;
  lastMinutes: number;
  sessionMinutes: number;
  sessionCount: number;
  lastSessionAt: string;
  ledgerMinutes?: number;
  /** 今天在这个项目上的活跃分钟（账本节奏估算）。 */
  todayMinutes?: number;
}

export interface ProjectFileHit {
  projectId: string;
  projectName: string;
  path: string;
  relative: string;
  name: string;
}

export interface DiscoveredProject {
  path: string;
  name: string;
  source: string;
  markers: string[];
  isGit: boolean;
  registered: boolean;
}

export type AdapterFamily = "claude" | "codex" | "acp";

export interface AdapterCapabilities {
  chat: boolean;
  oneShot: boolean;
  listSessions: boolean;
  nativeUsage: boolean;
  instructionFile: boolean;
  hooks: boolean;
}

export interface AgentAdapter {
  agentId: string;
  name: string;
  vendor: string;
  family: AdapterFamily;
  commands: string[];
  args: string[];
  capabilities: AdapterCapabilities;
  cataloged: boolean;
}

export interface DetectedAgent {
  id: string;
  name: string;
  vendor: string;
  region: "cn" | "global" | "local";
  category: string;
  installed: boolean;
  evidence: string[];
  command: string | null;
  instructionFile: string;
  supportsHooks: boolean;
  description: string;
}

/** 工作台「发现 / 安装 CLI」目录条目。 */
export interface CliCatalogItem {
  id: string;
  name: string;
  vendor: string;
  region: string;
  description: string;
  chat: boolean;
  installed: boolean;
  path: string | null;
  version: string | null;
  installKind: "npm" | "manual" | null;
  installPackage: string | null;
  loginHint: string;
  loginCommand: string | null;
  authState: "logged_in" | "logged_out" | "unknown";
  authDetail: string;
  docs: string | null;
}

export interface CliInstallProgress {
  id: string;
  stage: "running" | "done" | "error";
  message: string;
}

export interface ProposalView {
  id: string;
  project: string;
  projectPath: string;
  message: string;
  summary: string;
  sourceAgent: string;
  createdAt: string;
  lines: number;
  files: number;
  decision: "auto" | "confirm" | "block";
  status: "pending" | "approved" | "rejected" | "executed" | "failed" | "split";
  commitHash: string;
  fileList: string[];
  note: string;
}

export interface Stats {
  totalProjects: number;
  totalEntries: number;
  entriesLast7d: number;
  pendingProposals: number;
  securityEvents: number;
  installedAgents: number;
  todayMinutes?: number;
}

export interface Config {
  autoAllowMaxLines: number;
  autoAllowMaxFiles: number;
  splitAboveLines: number;
  splitAboveFiles: number;
  maxCommitsPerHour: number;
  blockPush: boolean;
  watchWorkspace: boolean;
  backupKeep: number;
  autoRegisterSessionProjects: boolean;
  autoCommit: boolean;
  assistantEnabled: boolean;
  assistantBaseUrl: string;
  assistantModel: string;
  /** AI 助手专属文档目录；留空用默认 `~/.agent-ledger/assistant/docs`。 */
  assistantNotesDir: string;
  /** AI 助手专属工作目录；留空用默认 `~/.agent-ledger/assistant/work`。 */
  assistantWorkDir: string;
  gatewayEnabled: boolean;
  gatewayPort: number;
  gatewayOpenaiUpstream: string;
  gatewayAnthropicUpstream: string;
  companionEnabled: boolean;
  companionPort: number;
  companionLan: boolean;
  relayEnabled: boolean;
  relayHost: string;
  relayUser: string;
  relayKey: string;
  relayRemotePort: number;
  relayPublicUrl: string;
  relayOfficial: boolean;
  relayRemoteUrl: string;
  relayRemoteEnabled: boolean;
  relayRemoteBase: string;
  meshUrl: string;
  widgetMini: boolean;
  notificationSound: boolean;
  /** AI 助手与 Agent 对话回复是否用 TTS 朗读。默认关闭。 */
  ttsEnabled: boolean;
  /** TTS 朗读语速（0.5–2.0）。 */
  ttsRate: number;
}

export interface CompanionStatus {
  running: boolean;
  port: number;
  lan: boolean;
  urls: string[];
}

export interface CompanionDevice {
  id: string;
  name: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  revoked: boolean;
  paired: boolean;
  scopes: string[];
  lastPeer?: string;
}

export interface PairingInfo {
  deviceId: string;
  deviceName: string;
  secret: string;
  expiresAt: number;
  urls: string[];
  qrPayload: string;
  qrSvg: string;
}

export interface Permissions {
  read: boolean;
  manage: boolean;
  execute: boolean;
  git: boolean;
}

export interface HistoryEntry {
  name: string;
  original: string;
  createdAt: string;
  size: number;
}

export interface RelayStatus {
  enabled: boolean;
  running: boolean;
  host: string;
  user: string;
  remotePort: number;
  localPort: number;
  publicUrl: string;
  detail: string;
  official: boolean;
}

export interface GatewayStatus {
  running: boolean;
  port: number;
  openaiBase: string;
  anthropicBase: string;
  openaiUpstream: string;
  anthropicUpstream: string;
  requestsToday: number;
  tokensToday: number;
  estimatedToday: number;
  detail: string;
}

export interface GatewayHijackStatus {
  enabled: boolean;
  files: string[];
  entries: number;
}

export interface AssistantStatus {
  enabled: boolean;
  keyPresent: boolean;
  baseUrl: string;
  model: string;
  detail: string;
  keySource: "memory" | "keyring" | "env" | "local" | "none";
  notesDir?: string;
  workDir?: string;
}

export interface ManagerAction {
  tool: string;
  summary: string;
  ok: boolean;
}

export interface ManagerReply {
  reply: string;
  thinking: string[];
  actions: ManagerAction[];
}

export interface AssistantChatMessage {
  role: "user" | "assistant";
  content: string;
  attachments?: Attachment[];
  thinking?: string[];
  actions?: ManagerAction[];
  elapsedMs?: number;
  error?: boolean;
}

export interface AssistantConversation {
  id: string;
  title: string;
  messages: AssistantChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface SkillFile {
  name: string;
  size: number;
  path: string;
  /// 整个文件夹作为附件。
  isDir?: boolean;
}

export interface SkillView {
  id: string;
  name: string;
  description: string;
  triggers: string;
  agents: string[];
  content: string;
  path: string;
  updatedAt: string;
  /// 技能目录里的附件（模板、示例、脚本）。
  files?: SkillFile[];
}

export interface TaskPersona {
  content: string;
  skillIds: string[];
}

export type AssistantMode = "read" | "manage" | "execute";

export interface AssistantTask {
  id: string;
  todoId: string;
  project: string;
  content: string;
  agent: string;
  stage: "planning" | "launching" | "running" | "waiting" | "done" | "failed" | "timeout";
  message: string;
  startedAt: string;
  updatedAt: string;
}

export interface AclStatus {
  protected: boolean;
  detail: string;
}

export interface TodoView {
  id: string;
  project: string;
  content: string;
  attachments?: Attachment[];
  status: "open" | "doing" | "done" | "failed";
  createdAt: string;
  updatedAt: string;
  source: "user" | "agent";
  supervised: boolean;
  executorAgent?: string;
  dependsOn?: string[];
  blockedBy?: string[];
  ready?: boolean;
  attempts?: number;
  lastError?: string;
  /** 最近一次派单阶段（已确认接收 / 已发送，未确认 / 找不到输入框，已回退…）。 */
  dispatchStage?: string;
  dispatchAgent?: string;
  dispatchAt?: string;
  dispatchDetail?: string;
}

export interface PersonaFile {
  name: string;
  path: string;
  size: number;
  modified: string;
  kind: "persona" | "attachment";
}

export interface PersonaPoolView {
  id: string;
  name: string;
  agents: string[];
  dir: string;
  files: PersonaFile[];
}

export interface GithubConfigView {
  tokenSet: boolean;
  tokenHint: string;
  syncRepo: string;
  login: string;
  mode: "token" | "gh" | "";
  ghAvailable: boolean;
  ghLogin: string;
}

/// 同步仓库体检：判断它是不是项目代码仓库，避免账本提交混进代码历史。
export interface SyncRepoInfo {
  fullName: string;
  private: boolean;
  hasCode: boolean;
  hasLedger: boolean;
  hint: string;
}

/// 公共中继（零配置远程连接）状态。
export interface RemoteRelayStatus {
  url: string;
  connected: boolean;
  enabled?: boolean;
  detail: string;
}

export interface GithubCommit {
  sha: string;
  short: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

export interface GithubIssue {
  number: number;
  title: string;
  state: string;
  user: string;
  url: string;
  isPr: boolean;
  updatedAt: string;
}

export interface GithubRepoData {
  owner: string;
  repo: string;
  url: string;
  stars: number;
  defaultBranch: string;
  openIssues: number;
  commits: GithubCommit[];
  issues: GithubIssue[];
  pulls: GithubIssue[];
  fetchedAt: string;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  dataSize: number;
  backupCount: number;
  backupSize: number;
  agentCount: number;
  tauriVersion: string;
}

export interface CleanupResult {
  removed: number;
  freed: number;
}

export interface DevCleanupItem {
  label: string;
  path: string;
  size: number;
  removed: boolean;
  note: string;
}

export interface DevCleanupResult {
  removed: number;
  freed: number;
  notes: string[];
  items: DevCleanupItem[];
}

/** 全局搜索命中：项目、待办、账本或某个 Agent 会话。 */
export interface SearchHit {
  kind: "project" | "todo" | "entry" | "session" | string;
  title: string;
  subtitle: string;
  project: string;
  sessionId: string;
  agentId: string;
  source: string;
  projectId: string;
  todoId?: string;
  entryId?: string;
}

export interface ChatPermissionQuestion {
  id: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: ModelOption[];
}

/** Agent 请求工具审批或向用户提问：用户在对话页里选择允许 / 拒绝 / 回答。 */
export interface ChatPermissionRequest {
  permissionId: string;
  agentId: string;
  sessionId: string;
  title: string;
  kind: string;
  detail: string;
  options: { optionId: string; kind: string; name: string }[];
  questions?: ChatPermissionQuestion[];
}

/** 会话正文检索命中。 */
export interface ChatSearchHit {
  agentId: string;
  agent: string;
  sessionId: string;
  title: string;
  project: string;
  updatedAt: string;
  snippet: string;
  matches: number;
}

export interface AgentSession {
  id: string;
  agentId: string;
  agent: string;
  title: string;
  project: string;
  cwd: string;
  updatedAt: string;
  messageCount: number;
  source: string;
  tokens: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  /** 原始日志里的时间戳（ISO 字符串，可能为空）。 */
  at?: string;
}

export interface SessionChatEvent {
  runId: string;
  kind: "delta" | "tool" | "tool-result" | "final" | "error" | "done";
  text: string;
  sessionId: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelOption {
  value: string;
  label: string;
  description?: string;
}

/** 模型之外的原生会话选项：思考强度、子 Agent、ACP 模式/权限等。 */
export interface SessionOptionInfo {
  id: string;
  label: string;
  kind: "effort" | "subagent" | "mode" | "select" | string;
  current: string;
  selected: string;
  options: ModelOption[];
  note?: string;
  editable?: boolean;
}

export interface SessionModelInfo {
  agentId: string;
  current: string;
  selected: string;
  models: ModelOption[];
  note?: string;
  editable?: boolean;
  options?: SessionOptionInfo[];
}

export interface AppUpdate {
  current: string;
  latest: string;
  hasUpdate: boolean;
  url: string;
  notes: string;
  publishedAt: string;
  assetUrl: string;
  sha256: string;
  assetName: string;
}

export interface Snapshot {
  projects: ProjectView[];
  agents: DetectedAgent[];
  entries: LedgerEntry[];
  proposals: ProposalView[];
  todos: TodoView[];
  stats: Stats;
  config: Config;
  ledgerPath: string;
  usage: ProjectUsage[];
  modelUsage?: ModelUsage[];
  tokenDaily?: UsagePoint[];
  timing: ProjectTiming[];
  gatewayHijack: GatewayHijackStatus;
  taskUsage?: TaskUsage[];
  gatewayCalls?: GatewayCall[];
  chatRuns?: ChatRunView[];
  /// 对话事件版本号：变化说明有会话产生了新回复。
  chatRevision?: number;
  /// 电脑与手机共享的会话改名 / 移除元数据，键为 `agentId|sessionId`。
  chatSessionMeta?: Record<string, ChatSessionMeta>;
  /// 最近的任务完成/失败通知事件（按时间升序）。
  notifications?: AppNotification[];
  /// 统一用量账本：本地日志实测 + 网关实测 + 文本粗估 + 未计量会话。
  usageLedger?: UsageLedger;
}

export interface UsageSourceRow {
  id: string;
  label: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  sessions: number;
  note: string;
}

export interface UsageAgentRow {
  agentId: string;
  agent: string;
  tokens: number;
  observedTokens: number;
  estimatedTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  sessions: number;
  minutes: number;
  sources: string[];
}

export interface UsageModelRow {
  model: string;
  provider: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  agents: string[];
  sources: string[];
  /** 该模型按天汇总的用量（稀疏：只包含有消耗的日期），用于折线图。 */
  daily?: UsageDayRow[];
  /** 按内置模型价格表估算的美元金额；0 表示未匹配到价格。 */
  estimatedCostUsd?: number;
}

export interface UsageProjectRow {
  project: string;
  projectId: string;
  tokens: number;
  observedTokens: number;
  estimatedTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  sessions: number;
  unmeteredSessions: number;
  minutes: number;
  lastAt: string;
  agents: UsageAgentRow[];
  /** 按内置模型价格表估算的美元金额；0 表示未匹配到价格。 */
  estimatedCostUsd?: number;
}

export interface UsageSessionRow {
  sessionId: string;
  agentId: string;
  agent: string;
  project: string;
  cwd: string;
  title: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
  model: string;
  estimated: boolean;
  metered: boolean;
  source: string;
  updatedAt: string;
  minutes: number;
  messageCount: number;
}

export interface UsageDayRow {
  date: string;
  tokens: number;
  observedTokens: number;
  estimatedTokens: number;
  calls: number;
}

export interface UsageCallRow {
  timestamp: string;
  source: string;
  agent: string;
  agentId: string;
  project: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  tokens: number;
  observed: boolean;
  estimated: boolean;
  calls: number;
  latencyMs: number;
  durationMs: number;
  sessionId: string;
}

export interface UsageLedger {
  generatedAt: string;
  totalTokens: number;
  observedTokens: number;
  estimatedTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalCalls: number;
  totalSessions: number;
  unmeteredSessions: number;
  /** 按内置模型价格表估算的美元金额；0 表示未匹配到价格。 */
  estimatedCostUsd?: number;
  activeMinutes: number;
  gatewayLatencyMs: number;
  sources: UsageSourceRow[];
  agents: UsageAgentRow[];
  models: UsageModelRow[];
  projects: UsageProjectRow[];
  sessions: UsageSessionRow[];
  daily: UsageDayRow[];
  recent: UsageCallRow[];
}

/** 任务结束/失败等共享通知事件；手机端按 id 去重后弹系统通知。 */
export interface AppNotification {
  id: string;
  kind: "chat_done" | "chat_failed" | "todo_done" | "todo_failed" | string;
  title: string;
  body: string;
  createdAt?: string;
  agentId?: string;
  sessionId?: string;
  url?: string;
}

/** 会话改名、从两端列表移除等共享元数据（不删除 CLI 原始会话文件）。 */
export interface ChatSessionMeta {
  alias: string;
  hidden: boolean;
  updatedAt: string;
}

/// 正在流式回复的会话；退出对话窗口后仍可在列表里看到状态。
export interface ChatRunView {
  runId: string;
  agentId: string;
  sessionId: string;
  text: string;
  /// 本轮用户消息，手机端发起时桌面端也能立刻对齐显示用户气泡。
  prompt?: string;
  /// 是否有远程事件缓冲区（手机发起）。
  remote?: boolean;
}

export interface GatewayCall {
  callId: string;
  timestamp: string;
  project: string;
  agent: string;
  provider: string;
  model: string;
  stream: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  observed: boolean;
  estimated: boolean;
  status: number;
  latencyMs: number;
  todoId: string;
}

export interface TaskUsage {
  todoId: string;
  tokens: number;
  calls: number;
  lastAt: string;
}

export interface ScanHit {
  file: string;
  line: number;
  rule: string;
  preview: string;
}

export interface ScanReport {
  project: string;
  files: number;
  lines: number;
  hits: ScanHit[];
  clean: boolean;
  scannedAt: string;
}

export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}

export interface InjectionRecord {
  agentId: string;
  agentName: string;
  file: string;
  action: string;
  detail: string;
  timestamp: string;
}

export interface GuardResult {
  project: string;
  hookPath: string;
  action: string;
  message: string;
}

export interface HookInstallResult {
  settingsPath: string;
  installed: boolean;
  scripts: string[];
  message: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  commitHash: string;
}
