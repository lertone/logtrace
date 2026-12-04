import { useEffect, useMemo, useState } from "react";
import {
  FolderOpen,
  ListPlus,
  MessageSquare,
  RefreshCw,
  Search,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import type { AgentSession, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import { AgentIcon } from "../components/AgentIcon";
import { categoryLabel, fmtDateTime, fmtTokens, timeAgo } from "../lib/format";

export function Sessions({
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
  const [query, setQuery] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      setSessions(await api.scanSessions());
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const agents = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const s of sessions) {
      const cur = map.get(s.agentId) ?? { id: s.agentId, name: s.agent, count: 0 };
      cur.count += 1;
      map.set(s.agentId, cur);
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [sessions]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions
      .filter((s) => (agent === "all" ? true : s.agentId === agent))
      .filter((s) =>
        q
          ? `${s.title} ${s.project} ${s.cwd} ${s.agent}`.toLowerCase().includes(q)
          : true,
      );
  }, [sessions, agent, query]);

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

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="chip accent">{sessions.length} 个会话</span>
          <span className="chip muted">{agents.length} 个 Agent</span>
          <span className="chip">
            筛选：{agent === "all" ? "全部" : agents.find((a) => a.id === agent)?.name ?? agent}
          </span>
          <span className="hint">只读扫描 Agent 自己的会话文件，不调用 Agent</span>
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
              style={{ width: 250, paddingLeft: 29, paddingTop: 7, paddingBottom: 7 }}
              placeholder="搜索任务 / 项目 / 路径"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="btn sm" onClick={load} disabled={loading}>
            <RefreshCw size={12} className={loading ? "spin" : ""} /> 刷新会话
          </button>
        </div>
      </div>

      <div className="sessions-layout">
        <aside className="panel sessions-agents">
          <div className="panel-head">
            <div className="panel-title">
              <MessageSquare size={14} /> Agent
            </div>
          </div>
          <div className="panel-body" style={{ padding: 8 }}>
            <button
              className={`session-agent${agent === "all" ? " active" : ""}`}
              onClick={() => setAgent("all")}
            >
              <span className="session-agent-icon all">ALL</span>
              <span>全部</span>
              <em>{sessions.length}</em>
            </button>
            {agents.map((a) => (
              <button
                key={a.id}
                className={`session-agent${agent === a.id ? " active" : ""}`}
                onClick={() => setAgent(a.id)}
              >
                <AgentIcon id={a.id} name={a.name} size={22} />
                <span>{a.name}</span>
                <em>{a.count}</em>
              </button>
            ))}
            {agents.length === 0 && !loading && (
              <div className="muted small" style={{ padding: 10 }}>
                没有找到可读取的会话文件。
              </div>
            )}
          </div>
        </aside>

        <div className="sessions-main">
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
              <h3>没有匹配的会话</h3>
              <p>Agent 产生新会话后，这里会自动出现。也可以切换 Agent 或清空搜索。</p>
            </div>
          ) : (
            <div className="session-list" key={agent}>
              {list.map((s) => (
                <div className="session-row" key={`${s.agentId}-${s.id}`}>
                  <AgentIcon id={s.agentId} name={s.agent} size={30} />
                  <div className="session-main">
                    <div className="session-title">{s.title}</div>
                    <div className="session-meta">
                      <span>{s.agent}</span>
                      {(() => {
                        const category = snapshot.agents.find((a) => a.id === s.agentId)?.category;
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
                      <span>· {timeAgo(s.updatedAt)}</span>
                      {s.messageCount > 0 && <span>· {s.messageCount} 条消息</span>}
                      {s.tokens > 0 && (
                        <span className="chip violet">{fmtTokens(s.tokens)} tok</span>
                      )}
                    </div>
                  </div>
                  <div className="session-actions">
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
