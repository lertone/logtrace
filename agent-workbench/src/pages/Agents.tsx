import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  ChevronDown,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  ListPlus,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import type { AgentSession, DetectedAgent, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import { categoryLabel, fmtDateTime, timeAgo } from "../lib/format";
import { CHAT_AGENTS } from "../lib/chatAgents";
import { projectChatTime, readRecentChatProjects } from "../lib/recent-projects";
import { AgentIcon } from "../components/AgentIcon";
import { SelectMenu } from "../components/SelectMenu";
import { SessionChat } from "../components/SessionChat";
import { Modal } from "../components/Modal";

type Region = "all" | "cn" | "global" | "local";

const REGION_OPTIONS: { value: Region; label: string }[] = [
  { value: "all", label: "全部地区" },
  { value: "cn", label: "国内" },
  { value: "global", label: "国际" },
  { value: "local", label: "本机发现" },
];

const REGION_LABEL: Record<string, string> = {
  cn: "国内",
  global: "国际",
  local: "本机发现",
};

type RailAgent = DetectedAgent & { sessionCount: number; lastActive: string };

export function Agents({
  snapshot,
  refresh,
  notify,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [agent, setAgent] = useState("all");
  const [region, setRegion] = useState<Region>("all");
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [visibleCount, setVisibleCount] = useState(120);
  const [showUndetected, setShowUndetected] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [frozenHeight, setFrozenHeight] = useState<number | null>(null);
  const [installingHooks, setInstallingHooks] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [chat, setChat] = useState<AgentSession | null>(null);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newAgent, setNewAgent] = useState("claude-code");
  const [newProject, setNewProject] = useState(snapshot.projects[0]?.id ?? "");
  // 新建对话的项目选项：刚聊过的项目排最前，默认也选它。
  const orderedProjects = useMemo(() => {
    const chats = readRecentChatProjects();
    return [...snapshot.projects].sort(
      (a, b) => projectChatTime(b, chats) - projectChatTime(a, chats),
    );
  }, [snapshot.projects]);
  const pageRef = useRef<HTMLDivElement>(null);
  const sessionsRef = useRef<HTMLDivElement>(null);

  // Expanding the notes lets the page scroll instead of squeezing the two
  // panels above, so freeze their current height while the notes are open.
  const toggleNotes = () => {
    if (notesOpen) {
      setNotesOpen(false);
      setFrozenHeight(null);
      return;
    }
    const height = sessionsRef.current?.getBoundingClientRect().height;
    setFrozenHeight(height && height > 1 ? height : null);
    setNotesOpen(true);
  };

  useEffect(() => {
    const content = pageRef.current?.closest<HTMLElement>(".content");
    content?.classList.toggle("content-page-scroll", notesOpen);
    return () => content?.classList.remove("content-page-scroll");
  }, [notesOpen]);

  const claude = snapshot.agents.find((a) => a.id === "claude-code");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSessions(await api.scanSessions());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const railAgents = useMemo<RailAgent[]>(() => {
    const map = new Map<string, RailAgent>();
    for (const a of snapshot.agents) {
      map.set(a.id, { ...a, sessionCount: 0, lastActive: "" });
    }
    for (const s of sessions) {
      let a = map.get(s.agentId);
      if (!a) {
        a = {
          id: s.agentId,
          name: s.agent,
          vendor: "本机会话",
          region: "local",
          category: "",
          installed: true,
          evidence: [],
          command: null,
          instructionFile: "",
          supportsHooks: false,
          description: "",
          sessionCount: 0,
          lastActive: "",
        };
        map.set(a.id, a);
      }
      a.sessionCount += 1;
      if (s.updatedAt > a.lastActive) a.lastActive = s.updatedAt;
    }
    return [...map.values()];
  }, [snapshot.agents, sessions]);

  const regionAgents = useMemo(
    () => railAgents.filter((a) => region === "all" || a.region === region),
    [railAgents, region],
  );

  const visibleAgents = useMemo(
    () =>
      regionAgents
        .filter((a) => showUndetected || a.installed || a.sessionCount > 0)
        .sort((a, b) => {
          if ((a.sessionCount > 0) !== (b.sessionCount > 0)) {
            return a.sessionCount > 0 ? -1 : 1;
          }
          if (a.sessionCount !== b.sessionCount) return b.sessionCount - a.sessionCount;
          if (a.installed !== b.installed) return a.installed ? -1 : 1;
          return a.name.localeCompare(b.name, "zh-CN");
        }),
    [regionAgents, showUndetected],
  );

  useEffect(() => {
    if (agent !== "all" && !visibleAgents.some((a) => a.id === agent)) {
      setAgent("all");
    }
  }, [agent, visibleAgents]);

  const hiddenUndetected = regionAgents.filter(
    (a) => !a.installed && a.sessionCount === 0,
  ).length;

  const activeAgent = agent === "all" ? undefined : visibleAgents.find((a) => a.id === agent);
  const activeId = activeAgent?.id ?? "all";

  const regionById = useMemo(
    () => new Map(railAgents.map((a) => [a.id, a.region])),
    [railAgents],
  );

  const categoryByAgentId = useMemo(
    () => new Map(snapshot.agents.map((a) => [a.id, a.category])),
    [snapshot.agents],
  );

  const list = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return sessions
      .filter((s) =>
        activeId === "all"
          ? region === "all" || regionById.get(s.agentId) === region
          : s.agentId === activeId,
      )
      .filter((s) =>
        q ? `${s.title} ${s.project} ${s.cwd} ${s.agent}`.toLowerCase().includes(q) : true,
      );
  }, [sessions, activeId, region, regionById, deferredQuery]);

  const visibleSessions = list.slice(0, visibleCount);

  useEffect(() => {
    setVisibleCount(120);
  }, [activeId, region, query]);

  const agentSessionTotal =
    activeId === "all" ? 0 : sessions.filter((s) => s.agentId === activeId).length;
  const activeAgentCount = railAgents.filter((a) => a.sessionCount > 0).length;
  const runningChats = new Set(
    (snapshot.chatRuns ?? []).map((run) => `${run.agentId}:${run.sessionId}`),
  );

  const findProject = (s: AgentSession) => {
    const cwd = s.cwd.replace(/\//g, "\\").toLowerCase();
    return snapshot.projects.find(
      (p) =>
        (cwd && (p.path.toLowerCase() === cwd || cwd.startsWith(`${p.path.toLowerCase()}\\`))) ||
        (s.project && p.name === s.project),
    );
  };

  const toTodo = async (s: AgentSession) => {
    const project = findProject(s);
    if (!project) {
      notify("info", "该项目还未登记，先点「登记」或到「项目与注入」里添加对应目录");
      return;
    }
    try {
      await api.appendNote(project.id, "todo", `继续：${s.title}`);
      notify("ok", "已从会话创建待办");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const openFolder = async (s: AgentSession) => {
    if (!s.cwd) {
      notify("info", "该会话没有记录工作目录");
      return;
    }
    try {
      await api.openPath(s.cwd);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const pickFolder = async (): Promise<string> => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择具体的项目目录",
      });
      return typeof picked === "string" ? picked : "";
    } catch (e) {
      notify("error", errText(e));
      return "";
    }
  };

  const register = async (s: AgentSession) => {
    let path = s.cwd.trim();
    if (!path) {
      notify("info", "该会话没有记录工作目录，请选择具体的项目目录");
      path = await pickFolder();
      if (!path) return;
    }
    try {
      const project = await api.addProject(path);
      notify("ok", `已登记项目「${project.name}」`);
      await refresh();
    } catch (e) {
      const message = errText(e);
      if (
        message.includes("系统目录") ||
        message.includes("用户根目录") ||
        message.includes("容器目录")
      ) {
        notify("info", "这个目录不能作为单个项目，请选择具体的项目子目录");
        const picked = await pickFolder();
        if (!picked) return;
        try {
          const project = await api.addProject(picked);
          notify("ok", `已登记项目「${project.name}」`);
          await refresh();
        } catch (inner) {
          notify("error", errText(inner));
        }
      } else {
        notify("error", message);
      }
    }
  };

  const installHooks = async () => {
    setInstallingHooks(true);
    try {
      const r = await api.installClaudeGuard();
      notify(r.installed ? "ok" : "info", r.message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setInstallingHooks(false);
    }
  };

  const rescan = async () => {
    setScanning(true);
    try {
      await api.rescanAgents();
      await refresh();
      await load();
      notify("ok", "已重新扫描本机 Agent 与会话");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className={`agents-page${notesOpen ? " notes-open" : ""}`} ref={pageRef}>
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="chip accent">{sessions.length} 个会话</span>
          <span className="chip muted">{activeAgentCount} 个 Agent</span>
        </div>
        <div className="toolbar-right">
          <div style={{ position: "relative" }}>
            <Search
              size={13}
              style={{
                position: "absolute",
                left: 10,
                top: 9,
                color: "var(--text-3)",
                pointerEvents: "none",
              }}
            />
            <input
              className="input"
              style={{ width: 230, paddingLeft: 29, paddingTop: 7, paddingBottom: 7 }}
              placeholder="搜索任务 / 项目 / 路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            className="btn ghost sm"
            onClick={installHooks}
            disabled={installingHooks || !claude?.installed}
            title={
              claude?.installed
                ? "向 ~/.claude/settings.json 合并 PreToolUse 守卫"
                : "未检测到 Claude Code"
            }
          >
            <ShieldCheck size={12} /> {installingHooks ? "安装中…" : "Claude 守卫"}
          </button>
          <button
            className="btn sm"
            onClick={() => {
              setNewProject(orderedProjects[0]?.id ?? snapshot.projects[0]?.id ?? "");
              setNewChatOpen(true);
            }}
          >
            <Plus size={12} /> 新对话
          </button>
          <button className="btn sm" onClick={rescan} disabled={scanning || loading}>
            <RefreshCw size={12} className={scanning || loading ? "spin" : ""} /> 重新扫描
          </button>
        </div>
      </div>

      <div
        className="sessions-layout agents-merged"
        ref={sessionsRef}
        style={frozenHeight ? { height: frozenHeight } : undefined}
      >
        <aside className="panel sessions-agents agents-rail">
          <div className="panel-head">
            <div className="panel-title">
              <Bot size={14} /> Agent
            </div>
            <span className="hint">{visibleAgents.length}</span>
          </div>
          <div className="agents-scope">
            <SelectMenu
              value={region}
              options={REGION_OPTIONS}
              onChange={(value) => {
                setRegion(value as Region);
                setAgent("all");
              }}
              width="100%"
              title="按地区筛选 Agent"
            />
          </div>
          <div className="agents-rail-list">
            {visibleAgents.map((a) => (
              <button
                key={a.id}
                className={`rail-agent${activeId === a.id ? " active" : ""}${
                  a.installed ? "" : " uninstalled"
                }`}
                onClick={() => setAgent(a.id)}
                title={a.description || a.name}
              >
                <AgentIcon id={a.id} name={a.name} size={44} />
                <span className="rail-agent-copy">
                  <strong>{a.name}</strong>
                  <span>
                    {a.sessionCount > 0
                      ? [a.vendor, a.lastActive ? timeAgo(a.lastActive) : ""]
                          .filter(Boolean)
                          .join(" · ")
                      : a.installed
                        ? "已安装 · 暂无会话"
                        : "未检测到"}
                  </span>
                </span>
                {a.sessionCount > 0 && <em>{a.sessionCount}</em>}
              </button>
            ))}
            {visibleAgents.length === 0 && !loading && (
              <div className="muted small" style={{ padding: 12 }}>
                没有匹配的 Agent。
              </div>
            )}
          </div>
          {hiddenUndetected > 0 && (
            <div className="agents-rail-foot">
              <button onClick={() => setShowUndetected((v) => !v)}>
                {showUndetected ? <EyeOff size={12} /> : <Eye size={12} />}
                {showUndetected
                  ? "隐藏未检测到的 Agent"
                  : `显示未检测到的 Agent（${hiddenUndetected}）`}
              </button>
            </div>
          )}
        </aside>

        <div className="sessions-main agents-main">
          {activeAgent ? (
            <div className="agent-detail">
              <AgentIcon id={activeAgent.id} name={activeAgent.name} size={38} />
              <div className="agent-detail-main">
                <div className="agent-detail-title">
                  <strong>{activeAgent.name}</strong>
                  {activeAgent.installed ? (
                    <span className="chip ok">
                      <span className="dot ok" /> 已安装
                    </span>
                  ) : (
                    <span className="chip muted">未检测到</span>
                  )}
                  <span className="chip muted">
                    {REGION_LABEL[activeAgent.region] ?? activeAgent.region}
                  </span>
                  {activeAgent.category && (
                    <span className="chip muted">{categoryLabel(activeAgent.category)}</span>
                  )}
                  {activeAgent.supportsHooks ? (
                    <span className="chip accent">Hooks</span>
                  ) : (
                    <span className="chip muted">契约</span>
                  )}
                </div>
                <div className="agent-detail-sub" title={activeAgent.description}>
                  {agentSessionTotal} 个会话 · {activeAgent.vendor || "本机会话"}
                  {activeAgent.description ? ` · ${activeAgent.description}` : ""}
                </div>
                <div className="agent-detail-meta">
                  {activeAgent.instructionFile && (
                    <span className="mono" title={activeAgent.instructionFile}>
                      <TerminalSquare size={10} /> 指令 {activeAgent.instructionFile}
                    </span>
                  )}
                  {activeAgent.evidence[0] && (
                    <span className="mono" title={activeAgent.evidence.join("  |  ")}>
                      <FolderOpen size={10} /> {activeAgent.evidence[0]}
                    </span>
                  )}
                </div>
              </div>
              </div>
          ) : (
            <div className="agents-main-head">
              <div className="panel-title">
                <MessageSquare size={14} /> 全部会话
                <span className="chip muted">{list.length}</span>
              </div>
              <span className="hint">按最近更新排序 · 列表只读扫描，点「对话」可直接续聊</span>
            </div>
          )}

          {loading ? (
            <div className="empty" style={{ padding: 40 }}>
              <div className="empty-icon">
                <RefreshCw size={20} className="spin" />
              </div>
              <h3>正在扫描 Agent 会话…</h3>
              <p>读取本机 Agent 的本地会话索引，只读；Trae 以工作区最近输入代替会话。</p>
            </div>
          ) : list.length === 0 ? (
            <div className="empty" style={{ padding: 40 }}>
              <div className="empty-icon">
                <MessageSquare size={20} />
              </div>
              <h3>
                {query.trim()
                  ? "没有匹配的会话"
                  : activeAgent
                    ? "这个 Agent 还没有会话"
                    : "还没有可读取的会话"}
              </h3>
              <p>
                {query.trim()
                  ? "换个关键词，或清空搜索；也可以切换左侧 Agent 与地区。"
                  : "Agent 产生新会话后，这里会自动出现；点「重新扫描」可立即刷新。"}
              </p>
            </div>
          ) : (
            <div className="session-list">
              {visibleSessions.map((s) => (
                <div className="session-row" key={`${s.agentId}-${s.id}`}>
                  <AgentIcon id={s.agentId} name={s.agent} size={30} />
                  <div className="session-main">
                    <div className="session-title">{s.title}</div>
                    <div className="session-meta">
                      <span>{s.agent}</span>
                      {(() => {
                        const category = categoryByAgentId.get(s.agentId);
                        return category ? (
                          <span className="chip muted">{categoryLabel(category)}</span>
                        ) : null;
                      })()}
                      {s.project && (
                        <span className="chip muted" title={s.project}>
                          {findProject(s)?.alias || s.project}
                        </span>
                      )}
                      {s.cwd && (
                        <span className="mono" title={s.cwd}>
                          {s.cwd}
                        </span>
                      )}
                      {runningChats.has(`${s.agentId}:${s.id}`) ? (
                        <span className="chip accent">回复中</span>
                      ) : null}
                      <span>· {timeAgo(s.updatedAt)}</span>
                      {s.messageCount > 0 && <span>· {s.messageCount} 条消息</span>}
                    </div>
                  </div>
                  <div className="session-actions">
                    {CHAT_AGENTS.some((a) => a.id === s.agentId) && (
                      <button
                        className="btn ghost sm"
                        onClick={() => setChat(s)}
                        title="在 Log Trace 里继续这个会话"
                      >
                        <MessageSquare size={12} /> 对话
                      </button>
                    )}
                    {findProject(s) ? (
                      <button
                        className="btn ghost sm"
                        onClick={() => toTodo(s)}
                        title="以该会话创建待办"
                      >
                        <ListPlus size={12} /> 待办
                      </button>
                    ) : (
                      <button
                        className="btn ghost sm"
                        onClick={() => register(s)}
                        title="把这个工作目录登记为项目"
                      >
                        <ListPlus size={12} /> 登记
                      </button>
                    )}
                    <button
                      className="btn ghost sm"
                      onClick={() => openFolder(s)}
                      title="打开工作目录"
                    >
                      <FolderOpen size={12} />
                    </button>
                    <span className="session-time" title={fmtDateTime(s.updatedAt)}>
                      {fmtDateTime(s.updatedAt)}
                    </span>
                  </div>
                </div>
              ))}
              {list.length > visibleSessions.length && (
                <div style={{ display: "flex", justifyContent: "center", padding: 12 }}>
                  <button
                    className="btn ghost sm"
                    onClick={() => setVisibleCount((count) => count + 120)}
                  >
                    加载更多（已显示 {visibleSessions.length} / {list.length} 条）
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className={`agents-notes${notesOpen ? " open" : ""}`}>
        <button
          className="agents-notes-toggle"
          onClick={toggleNotes}
          aria-expanded={notesOpen}
        >
          <Info size={13} />
          <strong>检测说明</strong>
          <span className="agents-notes-hint">
            CLI / IDE / Desktop 只代表产品形态；指令文件与三层权限架构
          </span>
          <ChevronDown size={14} className={`agents-notes-caret${notesOpen ? " open" : ""}`} />
        </button>
        {notesOpen && (
          <div className="agents-notes-body">
            <p className="hint" style={{ lineHeight: 1.7, marginTop: 0 }}>
              CLI / IDE / Desktop 只表示产品形态，不代表共享记忆。各产品只读自己的指令文件
              （CLAUDE.md、AGENTS.md、CODEBUDDY.md 等）；Log Trace
              通过同一份人设与账本契约分别注入来对齐，不会把一个产品的私有记忆自动同步给另一个。
            </p>
            <div className="section-head" style={{ margin: "0 0 12px" }}>
              <h2>三层权限架构</h2>
              <span className="hint">第三层 OS ACL 为可选方向，未纳入 MVP</span>
            </div>
            <div className="settings-grid">
              <div className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <ShieldCheck size={14} /> 第一层 · Claude Code PreToolUse
                  </div>
                  <span className={`chip ${claude?.installed ? "ok" : "muted"}`}>
                    {claude?.installed ? "可安装" : "未检测到 Claude Code"}
                  </span>
                </div>
                <div className="panel-body small muted" style={{ lineHeight: 1.75 }}>
                  向 <span className="mono">~/.claude/settings.json</span>{" "}
                  合并守卫：拦截 <span className="mono">git push</span>、
                  <span className="mono">git reset --hard</span>、
                  <span className="mono">git commit -a</span>，并限制 Write/Edit
                  只能写入已登记项目与账本目录。只有 Claude Code 提供成熟的 PreToolUse
                  协议，因此这一层只覆盖 Claude；其余 Agent 由第二层兜底。
                </div>
              </div>
              <div className="panel">
                <div className="panel-head">
                  <div className="panel-title">
                    <ShieldCheck size={14} /> 第二层 · Git 双钩子（跨 Agent）
                  </div>
                  <span className="chip ok">确定性</span>
                </div>
                <div className="panel-body small muted" style={{ lineHeight: 1.75 }}>
                  在每个项目安装 <span className="mono">pre-commit</span>（diff budget +
                  密钥扫描）与 <span className="mono">pre-push</span>
                  （只允许工作台受控推送）。无论提交来自 Claude、Cursor、CodeBuddy
                  还是终端，都必须经过同一套检查，不依赖 Agent 运行时。
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {chat && (
        <SessionChat
          key={`${chat.agentId}:${chat.id}`}
          session={chat}
          onClose={() => setChat(null)}
          notify={notify}
          runs={snapshot.chatRuns ?? []}
          chatRevision={snapshot.chatRevision}
        />
      )}

      {newChatOpen && (
        <Modal
          title="新对话"
          subtitle="选择一个已登记项目作为工作目录；会话会直接由本机 CLI 创建"
          onClose={() => setNewChatOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setNewChatOpen(false)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!newProject}
                onClick={() => {
                  const project = snapshot.projects.find((p) => p.id === newProject);
                  if (!project) return;
                  setNewChatOpen(false);
                  setChat({
                    id: "",
                    agentId: newAgent,
                    agent: CHAT_AGENTS.find((a) => a.id === newAgent)?.label ?? newAgent,
                    title: "新对话",
                    project: project.alias || project.name,
                    cwd: project.path,
                    updatedAt: new Date().toISOString(),
                    messageCount: 0,
                    source: "",
                    tokens: 0,
                  });
                }}
              >
                开始
              </button>
            </>
          }
        >
          {snapshot.projects.length === 0 ? (
            <p className="hint" style={{ lineHeight: 1.8 }}>
              还没有登记项目。先到「项目」页添加一个目录，再回来新建对话。
            </p>
          ) : (
            <>
              <div className="field">
                <label>Agent</label>
                <SelectMenu
                  value={newAgent}
                  options={CHAT_AGENTS.map((a) => ({ value: a.id, label: a.label }))}
                  onChange={setNewAgent}
                  width="100%"
                  title="新建对话使用的 CLI"
                />
              </div>
              <div className="field">
                <label>项目目录</label>
                <SelectMenu
                  value={newProject}
                  options={orderedProjects.map((project) => ({
                    value: project.id,
                    label: project.alias || project.name,
                    title: project.path,
                  }))}
                  onChange={setNewProject}
                  width="100%"
                  title="会话的工作目录"
                />
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}