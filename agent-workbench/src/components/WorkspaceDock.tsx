import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Loader2, Maximize2, Plus, Settings2 } from "lucide-react";
import type { AgentSession, Snapshot } from "../lib/types";
import { api } from "../lib/api";
import { AgentIcon } from "./AgentIcon";
import { CHAT_AGENT_IDS } from "../lib/chatAgents";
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
  const panelRef = useRef<HTMLElement | null>(null);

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
