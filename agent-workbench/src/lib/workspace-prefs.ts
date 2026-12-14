import { useEffect, useState } from "react";
import { api } from "./api";
import type { AgentSession } from "./types";

/** 工作台本地偏好：已读时间、别名、隐藏列表。 */
export const WORKSPACE_SEEN_KEY = "workspace-seen.v1";
export const WORKSPACE_ALIAS_KEY = "workspace-alias.v1";
export const WORKSPACE_HIDDEN_KEY = "workspace-hidden.v1";

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) || "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function readWorkspaceSeen(): Record<string, string> {
  return readJson<Record<string, string>>(WORKSPACE_SEEN_KEY, {});
}

export function readWorkspaceHidden(): string[] {
  return readJson<string[]>(WORKSPACE_HIDDEN_KEY, []);
}

/** 有消息但还没点开过的会话数量；空会话和超过一周的旧会话不提醒。 */
export function countWorkspaceUnread(
  sessions: AgentSession[],
  seen: Record<string, string>,
  hidden: string[],
): number {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  return sessions.filter(
    (session) =>
      !hidden.includes(session.id) &&
      (session.messageCount > 0 || Boolean(session.source)) &&
      (session.updatedAt || "") >= since &&
      (seen[session.id] ?? "") < (session.updatedAt || ""),
  ).length;
}

/** 工作台入口上的消息数徽标：打开工作台时暂停轮询，关闭后自动刷新。 */
export function useWorkspaceUnread(active: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (active) return;
    let alive = true;
    let timer = 0;
    const tick = async () => {
      // 后台窗口不做全盘会话扫描；回到前台或下个周期再算。
      if (document.visibilityState !== "hidden") {
        try {
          const list = await api.scanSessions();
          if (!alive) return;
          setCount(countWorkspaceUnread(list, readWorkspaceSeen(), readWorkspaceHidden()));
        } catch {
          // 扫描失败时保留上一次的数字。
        }
      }
      if (alive) timer = window.setTimeout(tick, 120000);
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [active]);
  return count;
}
