import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, CircleHelp, Loader2, Maximize2, Plus, Settings2 } from "lucide-react";
import type { AgentSession, Snapshot } from "../lib/types";
import { api } from "../lib/api";
import { AgentIcon } from "./AgentIcon";
import { CHAT_AGENT_IDS } from "../lib/chatAgents";
import { isChatWaiting, subscribeChatWaiting } from "../lib/chat-status";
import type { Page } from "./Sidebar";

const DOCK_OPEN_KEY = "ws-dock-open.v1";

function prettyTitle(title: string) {
  const match = /^New session - (\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(title);
  if (!match) return title;
  return `新会话 · ${match[1].slice(5)} ${match[2]}:${match[3]}`;
}

function ago(iso: string) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const diff = Math.max(0, Date.now() - at);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/**
 * 左下角停靠栏：Agent 工作台 + 设置并排。
 * 工作台默认展开，向上弹出最近对话列表，点一条直接进入终端式多标签工作台。
 */
export function WorkspaceDock({
  page,
  snapshot,
  onNavigate,
  onOpenWorkspace,
  workspaceUnread,
}: {
  page: Page;
  snapshot: Snapshot;
  onNavigate: (page: Page) => void;
  /** 传入会话直接打开该标签；传 null 打开工作台；newTab 打开新建标签面板。 */
  onOpenWorkspace: (
    session?: { id: string; agentId: string } | null,
    options?: { newTab?: boolean },
  ) => void;
  workspaceUnread: number;
}) {
  const [open, setOpen] = useState(() => localStorage.getItem(DOCK_OPEN_KEY) !== "0");
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [, refreshWaiting] = useState(0);
  const panelRef = useRef<HTMLElement | null>(null);

  // 某个会话进入「等你确认」（工具授权 / 抉择）时刷新列表，用琥珀色提示图标代替转圈。
  useEffect(() => subscribeChatWaiting(() => refreshWaiting((value) => value + 1)), []);

  // 面板向上展开时把高度告诉侧栏，让导航区自动让出空间，底部菜单不被盖住。
  useEffect(() => {
    const root = document.documentElement;
    if (!open) {
      root.style.setProperty("--ws-dock-panel-h", "0px");
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    const sync = () => {
      root.style.setProperty("--ws-dock-panel-h", `${panel.offsetHeight + 8}px`);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      root.style.setProperty("--ws-dock-panel-h", "0px");
    };
  }, [open]);

  const setPanel = useCallback((next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(DOCK_OPEN_KEY, next ? "1" : "0");
    } catch {
      // 本地偏好写不进去只影响下次启动时的默认展开状态。
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.scanSessions(false);
      setSessions(
        Array.isArray(list)
          ? list.filter((session) => CHAT_AGENT_IDS.has(session.agentId))
          : [],
      );
    } catch {
      // 扫描失败时保留上一次的列表，不打扰用户。
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, 45000);
    return () => window.clearInterval(timer);
  }, [open, load]);

  // 任一端开始/结束回复、或会话版本变化时，列表里的排序和运行状态跟着更新。
  const runKey = (snapshot.chatRuns ?? []).map((run) => run.runId).join(",");
  useEffect(() => {
    if (open) void load();
  }, [open, runKey, snapshot.chatRevision, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanel(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setPanel]);

  const runningKeys = useMemo(
    () => new Set((snapshot.chatRuns ?? []).map((run) => `${run.agentId}:${run.sessionId}`)),
    [snapshot.chatRuns],
  );

  const items = useMemo(() => {
    const meta = snapshot.chatSessionMeta ?? {};
    return sessions
      .filter((session) => session.id && (session.messageCount > 0 || session.source))
      .filter((session) => !meta[`${session.agentId}|${session.id}`]?.hidden)
      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
      .slice(0, 40);
  }, [sessions, snapshot.chatSessionMeta]);

  const titleOf = (session: AgentSession) =>
    snapshot.chatSessionMeta?.[`${session.agentId}|${session.id}`]?.alias?.trim() ||
    prettyTitle(session.title);

  return (
    <div className="ws-dock">
      {open ? (
        <section className="ws-dock-panel" aria-label="Agent 对话列表" ref={panelRef}>
          <header className="ws-dock-head">
            <strong>Agent 对话</strong>
            <div className="ws-dock-head-actions">
              <button
                type="button"
                className="ws-dock-icon"
                title="新建对话标签"
                aria-label="新建对话标签"
                onClick={() => onOpenWorkspace(null, { newTab: true })}
              >
                <Plus size={14} />
              </button>
              <button
                type="button"
                className="ws-dock-icon"
                title="打开完整工作台"
                aria-label="打开完整工作台"
                onClick={() => onOpenWorkspace(null)}
              >
                <Maximize2 size={12} />
              </button>
            </div>
          </header>
          <div className="ws-dock-list">
            {loading && items.length === 0 ? (
              <div className="ws-dock-empty">
                <Loader2 size={13} className="spin" /> 正在读取对话…
              </div>
            ) : items.length === 0 ? (
              <div className="ws-dock-empty">还没有对话，点右上角 + 开始。</div>
            ) : (
              items.map((session) => {
                const key = `${session.agentId}:${session.id}`;
                const running = runningKeys.has(key);
                const waiting = isChatWaiting(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={`ws-dock-item${running ? " is-running" : ""}${
                      waiting ? " is-waiting" : ""
                    }`}
                    title={`${titleOf(session)} · ${session.agent}${
                      waiting ? " · 等你确认" : running ? " · 回复中" : ""
                    }`}
                    onClick={() => onOpenWorkspace({ id: session.id, agentId: session.agentId })}
                  >
                    <AgentIcon id={session.agentId} name={session.agent} size={20} />
                    <span className="ws-dock-item-main">
                      <span className="ws-dock-item-title">{titleOf(session)}</span>
                      <span className="ws-dock-item-sub">
                        {session.agent} · {ago(session.updatedAt)}
                      </span>
                    </span>
                    {waiting ? (
                      <CircleHelp size={15} className="ws-dock-wait-icon" aria-label="等你确认" />
                    ) : running ? (
                      <i className="ws-dock-run" aria-label="回复中" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
          <button
            type="button"
            className="ws-dock-all"
            onClick={() => onOpenWorkspace(null)}
          >
            打开工作台查看全部 <ChevronDown size={12} style={{ transform: "rotate(180deg)" }} />
          </button>
        </section>
      ) : null}

      <div className="ws-dock-bar">
        <button
          type="button"
          className={`ws-dock-btn${open ? " is-open" : ""}`}
          onClick={() => setPanel(!open)}
          aria-expanded={open}
          title="Agent 工作台：展开或收起最近对话"
        >
          <span className="ws-logo" aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>工作台</span>
          {workspaceUnread > 0 ? (
            <span className="ws-dock-badge">{workspaceUnread > 99 ? "99+" : workspaceUnread}</span>
          ) : null}
        </button>
        <button
          type="button"
          className={`ws-dock-btn ws-dock-settings${page === "settings" ? " is-open" : ""}`}
          onClick={() => onNavigate("settings")}
          title="设置"
          aria-label="设置"
        >
          <Settings2 size={16} />
        </button>
      </div>
    </div>
  );
}
