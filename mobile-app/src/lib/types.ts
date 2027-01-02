export interface Attachment {
  name: string;
  path: string;
  mime: string;
  size: number;
  kind: 'image' | 'video' | 'file' | string;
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
  message: string;
  content: string;
  attachments?: Attachment[];
  source: string;
  [key: string]: unknown;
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

export interface ProjectView extends Project {
  entryCount: number;
  lastSummary: string;
  lastActivity: string;
  lastAgent?: string;
  lastAgentId?: string;
  currentVersion: string;
  isGit: boolean;
  branch: string;
  dirty: boolean;
  pendingProposals: number;
  tokens: number;
  tokenSessions: number;
}

export type TodoStatus = 'open' | 'doing' | 'done' | 'failed';

export interface TodoView {
  id: string;
  project: string;
  content: string;
  attachments?: Attachment[];
  status: TodoStatus;
  createdAt: string;
  updatedAt: string;
  source: 'user' | 'agent' | string;
  supervised?: boolean;
  executorAgent?: string;
  dependsOn?: string[];
  blockedBy?: string[];
  ready?: boolean;
  attempts?: number;
  lastError?: string;
  dispatchStage?: string;
  dispatchAgent?: string;
  dispatchAt?: string;
  dispatchDetail?: string;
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
  decision: 'auto' | 'confirm' | 'block' | string;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'split' | string;
  commitHash: string;
  fileList: string[];
  note: string;
}

export interface AgentUsage {
  agent: string;
  tokens: number;
  calls: number;
}

export interface ProjectUsage {
  project: string;
  projectId: string;
  totalTokens: number;
  gatewayTokens?: number;
  nativeTokens?: number;
  nativeCalls?: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  estimatedCalls: number;
  unobservedCalls: number;
  agents: AgentUsage[];
  lastAt: string;
  series?: { date: string; tokens: number; calls: number }[];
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
  todayMinutes?: number;
}

export interface DetectedAgent {
  id: string;
  name: string;
  vendor: string;
  region: 'cn' | 'global' | 'local' | string;
  category: string;
  installed: boolean;
  instructionFile: string;
  description: string;
  /** Present when the Agent can be launched from a terminal. */
  command?: string | null;
}

export interface Stats {
  totalProjects: number;
  totalEntries: number;
  entriesLast7d: number;
  pendingProposals: number;
  securityEvents: number;
  installedAgents: number;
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
  gatewayEnabled: boolean;
  gatewayPort: number;
  gatewayOpenaiUpstream: string;
  gatewayAnthropicUpstream: string;
  companionEnabled: boolean;
  companionPort: number;
  companionLan: boolean;
  widgetMini: boolean;
  notificationSound?: boolean;
}

export interface GatewayHijackStatus {
  enabled: boolean;
  files: string[];
  entries: number;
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
  usage?: ProjectUsage[];
  timing?: ProjectTiming[];
  gatewayHijack?: GatewayHijackStatus;
  chatRuns?: ChatRunView[];
  /** 对话事件版本号：变化说明有会话产生了新回复，另一端据此重读会话文件。 */
  chatRevision?: number;
  /** 技能库（含附件清单），随快照同步更新。 */
  skills?: SkillView[];
  /** 电脑与手机共享的会话改名 / 移除元数据，键为 `agentId|sessionId`。 */
  chatSessionMeta?: Record<string, ChatSessionMeta>;
  /** 最近的任务完成/失败通知事件（按时间升序），手机按 id 去重后弹系统通知。 */
  notifications?: AppNotification[];
  /** 统一用量账本：本地日志实测 + 网关实测 + 文本粗估 + 未计量会话。 */
  usageLedger?: UsageLedger;
  /** 桌面端生成的整份快照版本号：一致时手机跳过处理。 */
  version?: string;
  /** 各分区版本号：未变化的分区沿用旧对象，减少界面重渲染。 */
  sectionVersions?: Record<string, string>;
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

/** 任务结束/失败等共享通知事件。 */
export interface AppNotification {
  id: string;
  kind: string;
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

/// 桌面端正在流式回复的会话；退出对话页后仍能看到状态。
export interface ChatRunView {
  runId: string;
  agentId: string;
  sessionId: string;
  text: string;
  /// 本轮用户消息，电脑端发起回复时手机端先对齐显示用户气泡。
  prompt?: string;
  /// 是否有远程事件缓冲区，重进对话页可以继续拉取。
  remote?: boolean;
}

export interface PersonaFile {
  name: string;
  path: string;
  size: number;
  modified: string;
  kind: 'persona' | 'attachment' | string;
}

export interface PersonaPoolView {
  id: string;
  name: string;
  agents: string[];
  dir: string;
  files: PersonaFile[];
}

export interface SkillFile {
  name: string;
  size: number;
  path: string;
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
  files?: SkillFile[];
}

export interface AgentRef {
  id: string;
  name: string;
  installed: boolean;
  category: string;
}

/** 全局搜索命中：项目、待办、账本或某个 Agent 会话。 */
export interface SearchHit {
  kind: 'project' | 'todo' | 'entry' | 'session' | string;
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
  role: 'user' | 'assistant' | string;
  text: string;
  /** 原始日志里的时间戳（ISO 字符串，可能为空）。 */
  at?: string;
}

export interface ModelOption {
  value: string;
  label: string;
  description?: string;
}

export interface SessionOptionInfo {
  id: string;
  label: string;
  kind: string;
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

export interface ChatPermissionQuestion {
  id: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: ModelOption[];
}

export interface ChatPermissionRequest {
  permissionId: string;
  agentId?: string;
  sessionId?: string;
  title?: string;
  kind?: string;
  detail?: string;
  options: { optionId: string; kind?: string; name?: string }[];
  questions?: ChatPermissionQuestion[];
}

export interface ChatEvent {
  runId: string;
  kind: 'delta' | 'tool' | 'tool-result' | 'final' | 'error' | 'done';
  text: string;
  sessionId: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
}
