use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChangeScale {
    #[serde(default)]
    pub lines: i64,
    #[serde(default)]
    pub files: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub size: u64,
    /// "image" | "video" | "file"
    #[serde(default)]
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    /// Derived stable id (not stored by agents).
    #[serde(default)]
    pub id: String,
    /// "agent_record" | "commit_proposal" | "quick_note" | "todo" | "security_event" | "commit_result" | "injection"
    #[serde(default, alias = "type")]
    pub kind: String,
    #[serde(default)]
    pub timestamp: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default, alias = "version_tag")]
    pub version_tag: String,
    #[serde(default, alias = "files_touched")]
    pub files_touched: Vec<String>,
    #[serde(default, alias = "next_step")]
    pub next_step: String,
    #[serde(default, alias = "change_scale")]
    pub change_scale: Option<ChangeScale>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub content: String,
    /// Files imported into `~/.agent-ledger/attachments` for this entry.
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default, alias = "todo_id")]
    pub todo_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub source: String,
    /// Todo ids that must finish before this todo can run.
    #[serde(default, alias = "depends_on")]
    pub depends_on: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl LedgerEntry {
    /// Remote ledger lines are imported for history only; they must never
    /// enter the local execution/approval flow.
    pub fn trusted(&self) -> bool {
        self.extra
            .get("trusted")
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub added_at: String,
    #[serde(default)]
    pub agents: Vec<String>,
    /// Agent the user explicitly chose for running this project's todos.
    /// Empty means "auto". Kept separate from `agents` so changing the
    /// executor never changes which contracts are injected.
    #[serde(default)]
    pub executor_agent: String,
    /// User-facing display label. `name` stays the canonical folder name so
    /// ledger/todo matching never breaks when the user renames a project.
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub allow_container: bool,
    /// 用户手动卸载过 Git 守卫。启动时不再自动重装，只有用户重新点「安装」
    /// 或重新登记项目才会装回来。
    #[serde(default)]
    pub guard_disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InjectedFile {
    pub agent_id: String,
    pub agent_name: String,
    pub file: String,
    pub exists: bool,
    pub injected: bool,
    pub outdated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub entry_count: usize,
    pub last_summary: String,
    pub last_activity: String,
    /// Display name of the Agent that last wrote a record for this project.
    #[serde(default)]
    pub last_agent: String,
    /// Detected Agent id for the logo; empty when the name is unknown.
    #[serde(default)]
    pub last_agent_id: String,
    pub current_version: String,
    pub is_git: bool,
    pub branch: String,
    pub dirty: bool,
    pub injected: Vec<InjectedFile>,
    pub pending_proposals: usize,
    pub guard_installed: bool,
    pub guard_state: String,
    pub container_warning: String,
    pub container_blocked: bool,
    pub agent_hints: Vec<String>,
    pub remote: String,
    pub brief_exists: bool,
    /// Tokens read from local agent session logs whose cwd is this project.
    #[serde(default)]
    pub tokens: i64,
    #[serde(default)]
    pub token_sessions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredProject {
    pub path: String,
    pub name: String,
    pub source: String,
    pub markers: Vec<String>,
    pub is_git: bool,
    pub registered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DetectedAgent {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub region: String,
    pub category: String,
    pub installed: bool,
    pub evidence: Vec<String>,
    pub command: Option<String>,
    pub instruction_file: String,
    pub supports_hooks: bool,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    pub agent: String,
    pub tokens: i64,
    pub calls: usize,
    /// Tokens counted by the local gateway.
    #[serde(default)]
    pub gateway_tokens: i64,
    /// Tokens read from the Agent's own session log (not through the gateway).
    #[serde(default)]
    pub native_tokens: i64,
}

/// Token usage aggregated by model/provider across all recorded calls.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    pub model: String,
    pub provider: String,
    pub tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    #[serde(default)]
    pub cache_read_tokens: i64,
    #[serde(default)]
    pub cache_write_tokens: i64,
    pub calls: usize,
}

/// Accumulated gateway usage for one project. Attribution is by project, so
/// switching agents mid-project keeps adding to the same total.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsagePoint {
    pub date: String,
    pub tokens: i64,
    pub calls: usize,
}

/// Filtered usage report plus the provider/model facets the filter bar needs.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    pub projects: Vec<ProjectUsage>,
    pub providers: Vec<String>,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUsage {
    pub project: String,
    pub project_id: String,
    pub total_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub calls: usize,
    /// Calls recorded without provider usage.
    pub estimated_calls: usize,
    pub unobserved_calls: usize,
    pub agents: Vec<AgentUsage>,
    pub last_at: String,
    /// Daily tokens for the last 30 days, oldest first.
    pub series: Vec<UsagePoint>,
    /// Tokens counted by the local gateway.
    #[serde(default)]
    pub gateway_tokens: i64,
    /// Tokens read from native session logs instead of the gateway.
    #[serde(default)]
    pub native_tokens: i64,
    /// Number of native-log entries merged into this project.
    #[serde(default)]
    pub native_calls: usize,
    /// Gateway-prompt cache tokens, shown separately from input/output.
    #[serde(default)]
    pub cache_read_tokens: i64,
    #[serde(default)]
    pub cache_write_tokens: i64,
}

/// 统一用量账本：把网关实测、本地 CLI 日志实测、文本粗估与未计量会话
/// 全部摊开，按 Agent / 模型 / 项目 / 会话 / 日期聚合，每条都标明来源。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageLedger {
    pub generated_at: String,
    pub total_tokens: i64,
    pub observed_tokens: i64,
    pub estimated_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub total_calls: usize,
    pub total_sessions: usize,
    pub unmetered_sessions: usize,
    /// 按内置模型价格表估算的美元金额（未匹配价格的模型不计入）。
    #[serde(default)]
    pub estimated_cost_usd: f64,
    pub active_minutes: i64,
    pub gateway_latency_ms: i64,
    pub sources: Vec<UsageSourceRow>,
    pub agents: Vec<UsageAgentRow>,
    pub models: Vec<UsageModelRow>,
    pub projects: Vec<UsageProjectRow>,
    pub sessions: Vec<UsageSessionRow>,
    pub daily: Vec<UsageDayRow>,
    pub recent: Vec<UsageCallRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageSourceRow {
    pub id: String,
    pub label: String,
    pub tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub calls: usize,
    pub sessions: usize,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageAgentRow {
    pub agent_id: String,
    pub agent: String,
    pub tokens: i64,
    pub observed_tokens: i64,
    pub estimated_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub calls: usize,
    pub sessions: usize,
    pub minutes: i64,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageModelRow {
    pub model: String,
    pub provider: String,
    pub tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub calls: usize,
    pub agents: Vec<String>,
    pub sources: Vec<String>,
    /// 该模型按天汇总的用量（只包含有消耗的日期，用于折线图）。
    #[serde(default)]
    pub daily: Vec<UsageDayRow>,
    /// 按内置价格表估算的美元金额。
    #[serde(default)]
    pub estimated_cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageProjectRow {
    pub project: String,
    pub project_id: String,
    pub tokens: i64,
    pub observed_tokens: i64,
    pub estimated_tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub calls: usize,
    pub sessions: usize,
    pub unmetered_sessions: usize,
    pub minutes: i64,
    pub last_at: String,
    pub agents: Vec<UsageAgentRow>,
    /// 按内置价格表估算的美元金额。
    #[serde(default)]
    pub estimated_cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageSessionRow {
    pub session_id: String,
    pub agent_id: String,
    pub agent: String,
    pub project: String,
    pub cwd: String,
    pub title: String,
    pub tokens: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub calls: usize,
    pub model: String,
    pub estimated: bool,
    pub metered: bool,
    pub source: String,
    pub updated_at: String,
    pub minutes: i64,
    pub message_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageDayRow {
    pub date: String,
    pub tokens: i64,
    pub observed_tokens: i64,
    pub estimated_tokens: i64,
    pub calls: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageCallRow {
    pub timestamp: String,
    pub source: String,
    pub agent: String,
    pub agent_id: String,
    pub project: String,
    pub model: String,
    pub provider: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub tokens: i64,
    pub observed: bool,
    pub estimated: bool,
    pub calls: usize,
    pub latency_ms: i64,
    pub duration_ms: i64,
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTiming {
    pub project: String,
    pub project_id: String,
    pub open_todos: usize,
    pub doing_todos: usize,
    pub done_todos: usize,
    /// Average created_at -> done time for completed todos, in minutes.
    pub avg_minutes: i64,
    pub last_done_at: String,
    pub last_minutes: i64,
    /// Sum of local Agent session durations for this project's directory.
    #[serde(default)]
    pub session_minutes: i64,
    #[serde(default)]
    pub session_count: usize,
    #[serde(default)]
    pub last_session_at: String,
    /// Active minutes estimated from the rhythm of this project's ledger
    /// records. Used when the Agent has no readable local session log (Trae,
    /// Cursor, IDE chats), so the card still shows a useful number.
    #[serde(default)]
    pub ledger_minutes: i64,
    /// 今天在这个项目上的活跃分钟（按账本记录节奏估算，含文件变更）。
    #[serde(default)]
    pub today_minutes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_projects: usize,
    pub total_entries: usize,
    pub entries_last7d: usize,
    pub pending_proposals: usize,
    pub security_events: usize,
    pub installed_agents: usize,
    /// Estimated active minutes today (ledger rhythm + completed todos).
    #[serde(default)]
    pub today_minutes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileHit {
    pub project_id: String,
    pub project_name: String,
    pub path: String,
    pub relative: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub auto_allow_max_lines: i64,
    pub auto_allow_max_files: i64,
    pub split_above_lines: i64,
    pub split_above_files: i64,
    pub max_commits_per_hour: i64,
    pub block_push: bool,
    #[serde(default = "default_true")]
    pub watch_workspace: bool,
    #[serde(default = "default_backup_keep")]
    pub backup_keep: i64,
    /// Unattended auto-commit for proposals whose decision is "auto".
    #[serde(default)]
    pub auto_commit: bool,
    /// Startup-only: register recent session cwds of persona-assigned agents.
    /// Default off so starting the app never writes into third-party repos.
    #[serde(default)]
    pub auto_register_session_projects: bool,
    #[serde(default)]
    pub assistant_enabled: bool,
    #[serde(default = "default_assistant_base")]
    pub assistant_base_url: String,
    #[serde(default)]
    pub assistant_model: String,
    /// AI 助手专属文档目录（笔记、资料）。留空用默认
    /// `~/.agent-ledger/assistant/docs`，不混进用户项目。
    #[serde(default)]
    pub assistant_notes_dir: String,
    /// AI 助手专属工作目录（执行命令、临时文件的 cwd）。留空用默认
    /// `~/.agent-ledger/assistant/work`。
    #[serde(default)]
    pub assistant_work_dir: String,
    /// Local usage gateway. On by default so every install can meter agents.
    #[serde(default = "default_true")]
    pub gateway_enabled: bool,
    #[serde(default = "default_gateway_port")]
    pub gateway_port: u16,
    #[serde(default = "default_openai_upstream")]
    pub gateway_openai_upstream: String,
    #[serde(default = "default_anthropic_upstream")]
    pub gateway_anthropic_upstream: String,
    /// Mobile companion HTTP service. Localhost only unless LAN is opted in.
    #[serde(default = "default_true")]
    pub companion_enabled: bool,
    #[serde(default = "default_companion_port")]
    pub companion_port: u16,
    /// 是否允许局域网访问。默认只监听 127.0.0.1；只有用户在「连接手机」里
    /// 显式开启后才监听 0.0.0.0，避免一安装就把伴侣服务暴露给整个局域网。
    #[serde(default)]
    pub companion_lan: bool,
    /// Optional SSH reverse tunnel so the phone can reach this desktop through
    /// a shared relay server. Off by default.
    #[serde(default)]
    pub relay_enabled: bool,
    #[serde(default)]
    pub relay_host: String,
    #[serde(default)]
    pub relay_user: String,
    #[serde(default)]
    pub relay_key: String,
    #[serde(default = "default_relay_remote_port")]
    pub relay_remote_port: u16,
    #[serde(default)]
    pub relay_public_url: String,
    /// True when the relay slot is managed by the built-in official relay.
    /// Host, port and key are still stored, but the UI only shows a switch.
    #[serde(default)]
    pub relay_official: bool,
    /// Optional private mesh address (Tailscale / WireGuard / ZeroTier).
    /// Included in the pairing QR so remote phones can connect without a relay.
    #[serde(default)]
    pub mesh_url: String,
    /// 公共中继房间地址：`https://<relay>/v1/room/<room>/<token>`。
    /// 桌面端会主动连出，手机把它当成普通 companion 地址使用。
    #[serde(default)]
    pub relay_remote_url: String,
    /// 是否启用公共中继。默认关闭：首次启动不会生成房间地址，也不会主动
    /// 连接任何外部中继；用户在「连接手机」或设置里显式开启后才建房并连接。
    /// 老版本配置里已有房间地址（`relay_remote_url` 非空）时视为已开启，
    /// 否则升级后公网配对会静默失效（0.14.1 回归）。
    #[serde(default)]
    pub relay_remote_enabled: bool,
    /// 公共中继服务地址（可留空）。留空用构建内置的官方地址；
    /// 填自己的自定义域名可以绕开 workers.dev 在部分地区被 DNS 污染的问题。
    #[serde(default)]
    pub relay_remote_base: String,
    /// 桌面组件上次是否处于迷你模式；显示/启动时沿用。
    #[serde(default)]
    pub widget_mini: bool,
    /// 收到提醒（对话结束、待办完成等）时播放提示音。默认开启。
    #[serde(default = "default_true")]
    pub notification_sound: bool,
    /// AI 助手与 Agent 对话回复是否用 TTS 朗读。默认关闭。
    #[serde(default)]
    pub tts_enabled: bool,
    /// TTS 朗读语速（0.5–2.0），默认 1.0。
    #[serde(default = "default_tts_rate")]
    pub tts_rate: f32,
}

fn default_companion_port() -> u16 {
    8789
}

fn default_relay_remote_port() -> u16 {
    19000
}

fn default_gateway_port() -> u16 {
    8787
}

fn default_openai_upstream() -> String {
    "https://api.openai.com".into()
}

fn default_anthropic_upstream() -> String {
    "https://api.anthropic.com".into()
}

fn default_assistant_base() -> String {
    "https://api.openai.com/v1".into()
}

fn default_true() -> bool {
    true
}

fn default_tts_rate() -> f32 {
    1.0
}

fn default_backup_keep() -> i64 {
    5
}

impl Default for Config {
    fn default() -> Self {
        Self {
            auto_allow_max_lines: 30,
            auto_allow_max_files: 3,
            split_above_lines: 150,
            split_above_files: 10,
            max_commits_per_hour: 6,
            block_push: true,
            watch_workspace: true,
            backup_keep: 5,
            auto_commit: false,
            auto_register_session_projects: false,
            assistant_enabled: false,
            assistant_base_url: default_assistant_base(),
            assistant_model: String::new(),
            assistant_notes_dir: String::new(),
            assistant_work_dir: String::new(),
            gateway_enabled: true,
            gateway_port: 8787,
            gateway_openai_upstream: default_openai_upstream(),
            gateway_anthropic_upstream: default_anthropic_upstream(),
            companion_enabled: true,
            companion_port: 8789,
            // 默认只监听回环地址；需要手机通过同一 Wi-Fi 连接时由用户显式开启。
            companion_lan: false,
            relay_enabled: false,
            relay_host: String::new(),
            relay_user: String::new(),
            relay_key: String::new(),
            relay_remote_port: 19000,
            relay_public_url: String::new(),
            relay_official: false,
            mesh_url: String::new(),
            relay_remote_url: String::new(),
            relay_remote_enabled: false,
            relay_remote_base: String::new(),
            widget_mini: false,
            notification_sound: true,
            tts_enabled: false,
            tts_rate: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TodoView {
    pub id: String,
    pub project: String,
    pub content: String,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    /// "open" | "doing" | "done"
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
    /// "user" | "agent"
    pub source: String,
    /// Dispatched by the AI assistant and being supervised.
    #[serde(default)]
    pub supervised: bool,
    /// Project-level executor; empty means Log Trace auto-selects one.
    #[serde(default)]
    pub executor_agent: String,
    /// Todo ids this task depends on.
    #[serde(default)]
    pub depends_on: Vec<String>,
    /// Dependencies that are not done yet; empty means runnable.
    #[serde(default)]
    pub blocked_by: Vec<String>,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub last_error: String,
    /// 最近一次派单到哪一步（已确认接收 / 已发送，未确认 / 找不到输入框，已回退…）。
    #[serde(default)]
    pub dispatch_stage: String,
    #[serde(default)]
    pub dispatch_agent: String,
    #[serde(default)]
    pub dispatch_at: String,
    /// 最近一次派单失败的详细原因（视觉/UIA 返回的具体错误）。
    #[serde(default)]
    pub dispatch_detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManagerAction {
    pub tool: String,
    pub summary: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ManagerReply {
    pub reply: String,
    #[serde(default)]
    pub thinking: Vec<String>,
    pub actions: Vec<ManagerAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SkillFile {
    pub name: String,
    pub size: u64,
    pub path: String,
    /// 附件是文件夹时以整个目录作为一项挂载（递归统计大小）。
    #[serde(default)]
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SkillView {
    pub id: String,
    pub name: String,
    pub description: String,
    /// Comma separated "when to use" hints shown in the contract index.
    pub triggers: String,
    /// Agent ids that should see this skill in their project contract.
    pub agents: Vec<String>,
    pub content: String,
    pub path: String,
    pub updated_at: String,
    /// 技能目录里的附件（模板、示例、脚本）。默认空，兼容旧数据。
    #[serde(default)]
    pub files: Vec<SkillFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskPersona {
    pub content: String,
    pub skill_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssistantTaskView {
    pub id: String,
    pub todo_id: String,
    pub project: String,
    pub content: String,
    /// Agent that actually received the task (empty while planning).
    pub agent: String,
    /// "planning" | "launching" | "running" | "waiting" | "done" | "failed" | "timeout"
    pub stage: String,
    pub message: String,
    pub started_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TodoState {
    pub status: String,
    pub content: String,
    pub updated_at: String,
    #[serde(default)]
    pub supervised: bool,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub last_error: String,
    /// 最近一次派单阶段；空表示还没派过。
    #[serde(default)]
    pub dispatch_stage: String,
    #[serde(default)]
    pub dispatch_agent: String,
    #[serde(default)]
    pub dispatch_at: String,
    #[serde(default)]
    pub dispatch_detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersonaFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: String,
    /// "persona" | "attachment"
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersonaPool {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub agents: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersonaPoolView {
    pub id: String,
    pub name: String,
    pub agents: Vec<String>,
    pub dir: String,
    pub files: Vec<PersonaFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersonaPoolsConfig {
    #[serde(default)]
    pub pools: Vec<PersonaPool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssistantStatus {
    pub enabled: bool,
    pub key_present: bool,
    pub base_url: String,
    pub model: String,
    pub detail: String,
    /// "memory" | "env" | "local" | "none"
    #[serde(default)]
    pub key_source: String,
    /// AI 助手专属文档目录（实际解析后的路径）。
    #[serde(default)]
    pub notes_dir: String,
    /// AI 助手专属工作目录（实际解析后的路径）。
    #[serde(default)]
    pub work_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AclStatus {
    pub protected: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GithubConfigView {
    pub token_set: bool,
    pub token_hint: String,
    pub sync_repo: String,
    pub login: String,
    /// "token" | "gh" | ""
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub gh_available: bool,
    #[serde(default)]
    pub gh_login: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GithubCommit {
    pub sha: String,
    pub short: String,
    pub message: String,
    pub author: String,
    pub date: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GithubIssue {
    pub number: i64,
    pub title: String,
    pub state: String,
    pub user: String,
    pub url: String,
    pub is_pr: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GithubRepoData {
    pub owner: String,
    pub repo: String,
    pub url: String,
    pub stars: i64,
    pub default_branch: String,
    pub open_issues: i64,
    pub commits: Vec<GithubCommit>,
    pub issues: Vec<GithubIssue>,
    pub pulls: Vec<GithubIssue>,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub data_size: u64,
    pub backup_count: usize,
    pub backup_size: u64,
    pub agent_count: usize,
    pub tauri_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub agent_id: String,
    pub agent: String,
    pub title: String,
    pub project: String,
    pub cwd: String,
    pub updated_at: String,
    pub message_count: usize,
    pub source: String,
    /// Tokens recorded by the agent itself in its local session log.
    #[serde(default)]
    pub tokens: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanupResult {
    pub removed: usize,
    pub freed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DevCleanupItem {
    pub label: String,
    pub path: String,
    pub size: u64,
    pub removed: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DevCleanupResult {
    pub removed: usize,
    pub freed: u64,
    pub notes: Vec<String>,
    #[serde(default)]
    pub items: Vec<DevCleanupItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProposalView {
    pub id: String,
    pub project: String,
    pub project_path: String,
    pub message: String,
    pub summary: String,
    pub source_agent: String,
    pub created_at: String,
    pub lines: i64,
    pub files: i64,
    /// "auto" | "confirm" | "block"
    pub decision: String,
    /// "pending" | "approved" | "rejected" | "executed" | "failed" | "split"
    pub status: String,
    pub commit_hash: String,
    pub file_list: Vec<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProposalState {
    pub status: String,
    pub decided_at: String,
    pub commit_hash: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanHit {
    pub file: String,
    pub line: usize,
    pub rule: String,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub project: String,
    pub files: i64,
    pub lines: i64,
    pub hits: Vec<ScanHit>,
    pub clean: bool,
    pub scanned_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InjectionRecord {
    pub agent_id: String,
    pub agent_name: String,
    pub file: String,
    pub action: String,
    pub detail: String,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GuardResult {
    pub project: String,
    pub hook_path: String,
    pub action: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HookInstallResult {
    pub settings_path: String,
    pub installed: bool,
    pub scripts: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub short: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

/// 任务结束/失败等需要通知用户的共享事件；手机端按 id 去重后弹系统通知。
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppNotification {
    pub id: String,
    /// chat_done / chat_failed / todo_done / todo_failed
    pub kind: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub session_id: String,
    /// 手机点通知后要跳转的应用内路径，例如 /chat?sessionId=...
    #[serde(default)]
    pub url: String,
}

/// 电脑与手机共用的会话元数据：改名、从两端列表移除（不删除 CLI 原始会话文件）。
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatSessionMeta {
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub projects: Vec<ProjectView>,
    pub agents: Vec<DetectedAgent>,
    pub entries: Vec<LedgerEntry>,
    pub proposals: Vec<ProposalView>,
    pub todos: Vec<TodoView>,
    pub stats: Stats,
    pub config: Config,
    pub ledger_path: String,
    /// Per-project accumulated gateway usage.
    #[serde(default)]
    pub usage: Vec<ProjectUsage>,
    /// Token usage aggregated by model/provider across all recorded calls.
    #[serde(default)]
    pub model_usage: Vec<ModelUsage>,
    /// Daily token totals (oldest first) for the usage heatmap.
    #[serde(default)]
    pub token_daily: Vec<UsagePoint>,
    /// Per-project todo cycle time.
    #[serde(default)]
    pub timing: Vec<ProjectTiming>,
    /// Reversible Agent-config redirect to the local gateway.
    #[serde(default)]
    pub gateway_hijack: crate::gateway_hijack::HijackStatus,
    /// Gateway usage attributed to a specific todo via the `x-logtrace-todo`
    /// header. Used for per-task cost estimates on the usage page.
    #[serde(default)]
    pub task_usage: Vec<TaskUsage>,
    /// Most recent gateway calls with agent/model attribution, newest first.
    #[serde(default)]
    pub gateway_calls: Vec<crate::usage::LlmCall>,
    /// 统一用量账本（本地日志 + 网关 + 估算 + 未计量）。
    #[serde(default)]
    pub usage_ledger: UsageLedger,
    /// 正在流式回复的 Agent 会话；手机上退出对话页后靠它显示状态。
    #[serde(default)]
    pub chat_runs: Vec<ChatRunView>,
    /// 对话事件版本号：变化说明有会话产生了新消息，另一端据此重读会话文件。
    #[serde(default)]
    pub chat_revision: u64,
    /// 技能库（含附件清单）；手机端直接跟随快照同步，离线也能查看。
    #[serde(default)]
    pub skills: Vec<SkillView>,
    /// 会话改名 / 移除等共享元数据，键为 `agentId|sessionId`。
    #[serde(default)]
    pub chat_session_meta: std::collections::HashMap<String, ChatSessionMeta>,
    /// 最近的任务完成/失败通知事件（按时间升序），手机端据此弹通知并去重。
    #[serde(default)]
    pub notifications: Vec<AppNotification>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatRunView {
    pub run_id: String,
    pub agent_id: String,
    pub session_id: String,
    /// 该会话最近一段回复已经输出的文字（用于状态预览，最多 200 字）。
    pub text: String,
    /// 本轮用户发出的消息，供另一端在回复过程中就对齐显示用户气泡。
    #[serde(default)]
    pub prompt: String,
    /// 远程端是否有事件缓冲区：为 true 时手机重进对话页可以接着拉取。
    pub remote: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskUsage {
    pub todo_id: String,
    pub tokens: i64,
    pub calls: usize,
    pub last_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub ok: bool,
    pub message: String,
    pub commit_hash: String,
}
