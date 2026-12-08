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

export interface SkillView {
  id: string;
  name: string;
  description: string;
  triggers: string;
  agents: string[];
  content: string;
  path: string;
  updatedAt: string;
}

export interface AgentRef {
  id: string;
  name: string;
  installed: boolean;
  category: string;
}
