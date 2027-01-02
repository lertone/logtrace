import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  AclStatus,
  ActionResult,
  AgentAdapter,
  AgentSession,
  AppInfo,
  AppUpdate,
  AssistantStatus,
  AssistantChatMessage,
  ChatMessage,
  AssistantMode,
  AssistantTask,
  Attachment,
  SearchHit,
  SessionChatEvent,
  SessionModelInfo,
  SkillView,
  TaskPersona,
  CleanupResult,
  CompanionDevice,
  CompanionStatus,
  Config,
  PairingInfo,
  RelayStatus,
  RemoteRelayStatus,
  DetectedAgent,
  CliCatalogItem,
  ChatPermissionRequest,
  ChatSearchHit,
  DevCleanupResult,
  DiscoveredProject,
  GatewayStatus,
  GatewayHijackStatus,
  GitCommit,
  GithubConfigView,
  GithubRepoData,
  SyncRepoInfo,
  GuardResult,
  HookInstallResult,
  InjectionRecord,
  LedgerEntry,
  UsageReport,
  ManagerReply,
  PersonaFile,
  PersonaPoolView,
  Project,
  ProjectFileHit,
  Permissions,
  HistoryEntry,
  TodoView,
  ScanReport,
  Snapshot,
  ChatSessionMeta,
} from "./types";

export const api = {
  snapshot: () => invoke<Snapshot>("get_snapshot"),
  addProject: (
    path: string,
    options?: { installGuard?: boolean; injectContract?: boolean },
  ) =>
    invoke<Project>("add_project", {
      path,
      installGuard: options?.installGuard ?? false,
      injectContract: options?.injectContract ?? false,
    }),
  discoverProjects: () => invoke<DiscoveredProject[]>("discover_projects"),
  agentAdapters: () => invoke<AgentAdapter[]>("agent_adapters"),
  addAcpAdapter: (input: {
    agentId: string;
    name: string;
    vendor?: string;
    command: string;
    args?: string[];
    listSessions?: boolean;
  }) =>
    invoke<AgentAdapter[]>("add_acp_adapter", {
      agentId: input.agentId,
      name: input.name,
      vendor: input.vendor ?? "",
      command: input.command,
      args: input.args ?? [],
      listSessions: input.listSessions ?? false,
    }),
  removeAcpAdapter: (agentId: string) =>
    invoke<AgentAdapter[]>("remove_acp_adapter", { agentId }),
  searchProjectFiles: (query: string, limit = 80) =>
    invoke<ProjectFileHit[]>("search_project_files", { query, limit }),
  removeContract: (projectId: string, agentId: string) =>
    invoke<InjectionRecord>("remove_contract", { projectId, agentId }),
  removeAllContracts: (projectId: string) =>
    invoke<number>("remove_all_contracts", { projectId }),
  contractTemplate: (projectName?: string) =>
    invoke<string>("get_contract_template", { projectName }),
  getBrief: (projectId: string) => invoke<string>("get_project_brief", { projectId }),
  saveBrief: (projectId: string, content: string) =>
    invoke<string>("save_project_brief", { projectId, content }),
  appendBrief: (projectId: string, content: string) =>
    invoke<string>("append_project_brief", { projectId, content }),
  pushProject: (projectId: string) => invoke<ActionResult>("push_project", { projectId }),
  setWidgetVisible: (visible: boolean) => invoke<void>("set_widget_visible", { visible }),
  setWidgetPinned: (pinned: boolean) => invoke<void>("set_widget_pinned", { pinned }),
  setWidgetMini: (mini: boolean) => invoke<void>("set_widget_mini", { mini }),
  setWidgetClickThrough: (enabled: boolean) =>
    invoke<void>("set_widget_click_through", { enabled }),
  setWidgetExpanded: (expanded: boolean) =>
    invoke<void>("set_widget_expanded", { expanded }),
  setWidgetHeight: (height: number) => invoke<void>("set_widget_height", { height }),
  showMain: () => invoke<void>("show_main"),
  removeProject: (id: string) => invoke<void>("remove_project", { id }),
  trashProject: (id: string, deleteFiles: boolean) =>
    invoke<string>("trash_project", { id, deleteFiles }),
  exportProjectConversations: (projectId: string) =>
    invoke<string>("export_project_conversations", { projectId }),
  injectContract: (projectId: string, agentIds: string[], force: boolean) =>
    invoke<InjectionRecord[]>("inject_contract", { projectId, agentIds, force }),
  appendNote: (
    projectId: string,
    kind: "todo" | "quick_note",
    content: string,
    attachments?: Attachment[],
  ) => invoke<LedgerEntry>("append_note", { projectId, kind, content, attachments }),
  setNoteStatus: (id: string, done: boolean) =>
    invoke<void>("set_note_status", { id, done }),
  importAttachments: (paths: string[]) =>
    invoke<Attachment[]>("import_attachments", { paths }),
  importAttachmentData: (name: string, mime: string, data: string) =>
    invoke<Attachment>("import_attachment_data", { name, mime, data }),
  dropPaths: (paths: string[]) => invoke<string[]>("drop_paths", { paths }),
  updateTodo: (
    id: string,
    status: "open" | "doing" | "done" | "failed",
    content?: string,
  ) =>
    invoke<void>("update_todo", { id, status, content }),
  setProjectExecutor: (projectId: string, agentId: string | null) =>
    invoke<void>("set_project_executor", { projectId, agentId }),
  updateProjectLabel: (projectId: string, alias: string, note: string) =>
    invoke<void>("update_project_label", { projectId, alias, note }),
  deleteEntry: (entryId: string) =>
    invoke<LedgerEntry | null>("delete_entry", { entryId }),
  restoreEntry: (entry: LedgerEntry) => invoke<void>("restore_entry", { entry }),
  updateNote: (entryId: string, content: string) =>
    invoke<void>("update_note", { entryId, content }),
  entryAttachments: (entryId: string) =>
    invoke<Attachment[]>("entry_attachments", { entryId }),
  updateEntryAttachments: (entryId: string, keep: string[], add: string[]) =>
    invoke<Attachment[]>("update_entry_attachments", { entryId, keep, add }),
  editTodoContent: (id: string, content: string) =>
    invoke<void>("edit_todo_content", { id, content }),
  deleteTodo: (id: string) => invoke<LedgerEntry | null>("delete_todo", { id }),
  cleanupTodos: (status: "done" | "failed") =>
    invoke<number>("cleanup_todos", { status }),
  runTodo: (todoId: string, agentId?: string) =>
    invoke<string>("run_todo", { todoId, agentId }),
  stopTodo: (todoId: string) => invoke<string>("stop_todo", { todoId }),
  setTodoDependencies: (todoId: string, dependsOn: string[]) =>
    invoke<TodoView[]>("set_todo_dependencies", { todoId, dependsOn }),
  retryTodo: (todoId: string) => invoke<string>("retry_todo", { todoId }),
  retryFailedTodos: (maxAttempts = 3) =>
    invoke<number>("retry_failed_todos", { maxAttempts }),
  getPermissions: () => invoke<Permissions>("get_permissions"),
  setPermission: (capability: string, allowed: boolean) =>
    invoke<Permissions>("set_permission", { capability, allowed }),
  listHistory: (limit = 50) => invoke<HistoryEntry[]>("list_history", { limit }),
  restoreHistory: (name: string) => invoke<string>("restore_history", { name }),
  gatewayStatus: () => invoke<GatewayStatus>("gateway_status"),
  gatewayRestart: () => invoke<GatewayStatus>("gateway_restart"),
  gatewayHijackStatus: () => invoke<GatewayHijackStatus>("gateway_hijack_status"),
  gatewayHijackEnable: (port?: number) =>
    invoke<GatewayHijackStatus>("gateway_hijack_enable", { port }),
  gatewayHijackDisable: () => invoke<GatewayHijackStatus>("gateway_hijack_disable"),
  openCompanionFirewall: () => invoke<string>("open_companion_firewall"),
  companionStatus: () => invoke<CompanionStatus>("companion_status"),
  companionRestart: () => invoke<CompanionStatus>("companion_restart"),
  companionDevices: () => invoke<CompanionDevice[]>("companion_devices"),
  companionPairDevice: (name?: string, scopes?: string[], mode?: string) =>
    invoke<PairingInfo>("companion_pair_device", {
      name: name ?? null,
      scopes: scopes ?? null,
      mode: mode ?? null,
    }),
  companionRevokeDevice: (id: string) =>
    invoke<void>("companion_revoke_device", { id }),
  companionRotateDevice: (id: string, mode?: string) =>
    invoke<PairingInfo>("companion_rotate_device", { id, mode: mode ?? null }),
  relayStatus: () => invoke<RelayStatus>("relay_status"),
  remoteRelayStatus: () => invoke<RemoteRelayStatus>("remote_relay_status"),
  remoteRelayRestart: () => invoke<RemoteRelayStatus>("remote_relay_restart"),
  relayRestart: () => invoke<RelayStatus>("relay_restart"),
  officialRelayAvailable: () => invoke<boolean>("official_relay_available"),
  officialRelayEnable: () => invoke<RelayStatus>("official_relay_enable"),
  officialRelayDisable: () => invoke<RelayStatus>("official_relay_disable"),
  autostartStatus: () => invoke<boolean>("autostart_status"),
  autostartSet: (enabled: boolean) => invoke<boolean>("autostart_set", { enabled }),
  assistantDispatchTodo: (todoId: string) =>
    invoke<string>("assistant_dispatch_todo", { todoId }),
  scanSessions: (fresh = false) =>
    invoke<AgentSession[]>("scan_agent_sessions", { fresh }),
  refreshAcpSessions: () => invoke<AgentSession[]>("refresh_acp_sessions"),
  globalSearch: (query: string, limit = 40) =>
    invoke<SearchHit[]>("global_search", { query, limit }),
  getSessionMessages: (
    agentId: string,
    sessionId: string,
    source: string,
    limit = 400,
  ) =>
    invoke<ChatMessage[]>("get_session_messages", {
      agentId,
      sessionId,
      source,
      limit,
    }),
  sendSessionMessage: (params: {
    agentId: string;
    sessionId: string;
    cwd: string;
    text: string;
    readOnly: boolean;
    attachments?: string[];
  }) => invoke<string>("send_session_message", params),
  pollSessionChat: (runId: string, since = 0, waitMs = 0) =>
    invoke<{ events: SessionChatEvent[]; done: boolean }>("poll_session_chat", {
      runId,
      since,
      waitMs,
    }),
  stopSessionChat: (runId: string) =>
    invoke<void>("stop_session_chat", { runId }),
  getSessionModels: (params: { agentId: string; sessionId: string; cwd: string }) =>
    invoke<SessionModelInfo>("get_session_models", params),
  setSessionModel: (params: {
    agentId: string;
    sessionId: string;
    cwd: string;
    model: string;
  }) => invoke<SessionModelInfo>("set_session_model", params),
  setSessionOption: (params: {
    agentId: string;
    sessionId: string;
    cwd: string;
    optionId: string;
    value: string;
  }) => invoke<SessionModelInfo>("set_session_option", params),
  setChatSessionMeta: (params: {
    agentId: string;
    sessionId: string;
    alias?: string;
    hidden?: boolean;
  }) => invoke<Record<string, ChatSessionMeta>>("set_chat_session_meta", params),
  cleanupDevArtifacts: () => invoke<DevCleanupResult>("cleanup_dev_artifacts"),
  rescanAgents: () => invoke<DetectedAgent[]>("rescan_agents"),
  cliCatalog: (force = false) =>
    invoke<CliCatalogItem[]>("cli_catalog", { force }),
  installCliAgent: (id: string) => invoke<CliCatalogItem>("install_cli_agent", { id }),
  loginCliAgent: (id: string) => invoke<string>("login_cli_agent", { id }),
  resolveChatPermission: (permissionId: string, optionId: string) =>
    invoke<void>("resolve_chat_permission", { permissionId, optionId }),
  listChatPermissions: () => invoke<ChatPermissionRequest[]>("list_chat_permissions"),
  searchChatText: (query: string, limit = 30) =>
    invoke<ChatSearchHit[]>("search_chat_text", { query, limit }),
  setContainerPolicy: (projectId: string, allow: boolean) =>
    invoke<void>("set_container_policy", { projectId, allow }),
  uninstallGuard: (projectId: string) =>
    invoke<GuardResult>("uninstall_guard", { projectId }),
  aclStatus: () => invoke<AclStatus>("acl_status"),
  hardenDataAcl: () => invoke<string>("harden_data_acl"),
  relaxDataAcl: () => invoke<string>("relax_data_acl"),
  usageReport: (days: number, provider: string, model: string) =>
    invoke<UsageReport>("usage_report", { days, provider, model }),
  assistantStatus: () => invoke<AssistantStatus>("assistant_status"),
  assistantSetKey: (key: string | null) =>
    invoke<AssistantStatus>("assistant_set_key", { key }),
  assistantChat: (messages: AssistantChatMessage[]) =>
    invoke<string>("assistant_chat", { messages }),
  assistantManage: (messages: AssistantChatMessage[], mode: AssistantMode) =>
    invoke<ManagerReply>("assistant_manage", { messages, mode }),
  listAssistantTasks: () => invoke<AssistantTask[]>("list_assistant_tasks"),
  listSkills: () => invoke<SkillView[]>("list_skills"),
  readSkill: (id: string) => invoke<SkillView>("read_skill", { id }),
  saveSkill: (skill: SkillView) => invoke<SkillView>("save_skill", { skill }),
  deleteSkill: (id: string) => invoke<void>("delete_skill", { id }),
  assignSkillAgent: (id: string, agentId: string, attached: boolean) =>
    invoke<SkillView>("assign_skill_agent", { id, agentId, attached }),
  attachSkillFile: (id: string, path: string) =>
    invoke<SkillView>("attach_skill_file", { id, path }),
  removeSkillFile: (id: string, name: string) =>
    invoke<SkillView>("remove_skill_file", { id, name }),
  getTaskPersona: (todoId: string) =>
    invoke<TaskPersona>("get_task_persona", { todoId }),
  saveTaskPersona: (todoId: string, persona: TaskPersona) =>
    invoke<TaskPersona>("save_task_persona", { todoId, persona }),
  suggestCommitMessage: (projectId: string) =>
    invoke<string>("suggest_commit_message", { projectId }),
  importGitHistory: (projectId: string, limit = 100) =>
    invoke<number>("import_git_history", { projectId, limit }),
  cleanupBackups: (keep: number) => invoke<CleanupResult>("cleanup_backups", { keep }),
  updateConfig: (config: Config) => invoke<Config>("update_config", { config }),
  appInfo: () => invoke<AppInfo>("get_app_info"),
  setWindowTheme: (theme: "dark" | "light") =>
    invoke<void>("set_window_theme", { theme }),
  listPersonas: () => invoke<PersonaFile[]>("list_personas"),
  readPersona: (name: string) => invoke<string>("read_persona", { name }),
  savePersona: (name: string, content: string) =>
    invoke<PersonaFile>("save_persona", { name, content }),
  deletePersona: (name: string) => invoke<void>("delete_persona", { name }),
  attachPersona: (source: string) => invoke<PersonaFile>("attach_persona", { source }),
  listPersonaPools: () => invoke<PersonaPoolView[]>("list_persona_pools"),
  createPersonaPool: (name: string) => invoke<PersonaPoolView>("create_persona_pool", { name }),
  renamePersonaPool: (poolId: string, name: string) =>
    invoke<PersonaPoolView>("rename_persona_pool", { poolId, name }),
  deletePersonaPool: (poolId: string) => invoke<void>("delete_persona_pool", { poolId }),
  assignPersonaPool: (agentId: string, poolId: string | null) =>
    invoke<PersonaPoolView[]>("assign_persona_pool", { agentId, poolId }),
  syncPersonaProjects: () => invoke<number>("sync_persona_projects"),
  readPoolPersona: (poolId: string, name: string) =>
    invoke<string>("read_pool_persona", { poolId, name }),
  savePoolPersona: (poolId: string, name: string, content: string, base?: string) =>
    invoke<PersonaFile>("save_pool_persona", { poolId, name, content, base }),
  deletePoolPersona: (poolId: string, name: string) =>
    invoke<void>("delete_pool_persona", { poolId, name }),
  attachPoolPersona: (poolId: string, source: string) =>
    invoke<PersonaFile>("attach_pool_persona", { poolId, source }),
  githubConfig: () => invoke<GithubConfigView>("github_config"),
  githubSave: (token?: string, syncRepo?: string) =>
    invoke<GithubConfigView>("github_save", { token, syncRepo }),
  githubUseGh: () => invoke<GithubConfigView>("github_use_gh"),
  githubTest: () => invoke<string>("github_test"),
  githubInspectSyncRepo: (repo: string) =>
    invoke<SyncRepoInfo>("github_inspect_sync_repo", { repo }),
  githubRepo: (projectId: string) => invoke<GithubRepoData>("github_repo", { projectId }),
  githubSync: () => invoke<string>("github_sync"),
  githubPull: () => invoke<number>("github_pull"),
  githubCheckUpdate: () => invoke<string>("github_check_update"),
  checkAppUpdate: () => invoke<AppUpdate>("check_app_update"),
  installAppUpdate: (url: string, sha256: string) =>
    invoke<string>("install_app_update", { url, sha256 }),
  quitApp: () => invoke<void>("quit_app"),
  quitGracefully: () => invoke<void>("quit_gracefully"),
  exportDiagnostics: () => invoke<string>("export_diagnostics"),
  logsDir: () => invoke<string>("logs_dir_path"),
  logFrontendError: (message: string, stack?: string) =>
    invoke<void>("log_frontend_error", { message, stack }),
  decideProposal: (proposalId: string, action: "approve" | "reject" | "split", message?: string) =>
    invoke<ActionResult>("decide_proposal", { proposalId, action, message }),
  rejectSupersededProposals: () => invoke<number>("reject_superseded_proposals"),
  sendProposalToAgent: (proposalId: string, requirement?: string) =>
    invoke<ActionResult>("send_proposal_to_agent", { proposalId, requirement }),
  scan: (projectId: string) => invoke<ScanReport>("run_secret_scan", { projectId }),
  installGuard: (projectId: string) => invoke<GuardResult>("install_guard", { projectId }),
  installClaudeGuard: () => invoke<HookInstallResult>("install_claude_guard"),
  commits: (projectId: string, limit = 20) =>
    invoke<GitCommit[]>("get_commits", { projectId, limit }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  openFile: (path: string) => invoke<void>("open_file", { path }),
  homeDir: () => invoke<string>("home_dir"),
  openUrl: (url: string) => openUrl(url),
};

export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return "未知错误";
  }
}
