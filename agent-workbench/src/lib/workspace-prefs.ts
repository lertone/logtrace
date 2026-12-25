import { useEffect, useState } from "react";
import { api } from "./api";
import type { AgentSession, ChatSessionMeta } from "./types";

/** 工作台本地偏好：已读时间、别名、隐藏列表。 */
export const WORKSPACE_SEEN_KEY = "workspace-seen.v1";
export const WORKSPACE_SEEN_BASELINE_KEY = "workspace-seen-baseline.v1";
export const WORKSPACE_ALIAS_KEY = "workspace-alias.v1";
export const WORKSPACE_HIDDEN_KEY = "workspace-hidden.v1";

/**
 * 不同 CLI 或不同项目可能生成相同的会话 id（甚至空串/短 id），
 * 所有前端状态键都必须带 agentId，避免 Codex/Gemini 或不同项目互相串会话。
 */
export function sessionKey(session: { agentId: string; id: string }): string {
  return `${session.agentId}:${session.id}`;
}

/** 电脑与手机共享的会话元数据键，与后端、companion 保持一致。 */
export function sessionMetaKey(session: { agentId: string; id: string }): string {
  return `${session.agentId}|${session.id}`;
}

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

/**
 * 首次启用未读基线时写入当前时间作为基线，之后保持不变：
 * 从未点开过的会话以基线为“已读时间”，避免历史积压会话被全部算成未读。
 */
export function readWorkspaceSeenBaseline(): string {
  try {
    const existing = localStorage.getItem(WORKSPACE_SEEN_BASELINE_KEY);
    if (existing) return existing;
    const now = new Date().toISOString();
    localStorage.setItem(WORKSPACE_SEEN_BASELINE_KEY, now);
    return now;
  } catch {
    return "";
  }
}

export function readWorkspaceHidden(): string[] {
  return readJson<string[]>(WORKSPACE_HIDDEN_KEY, []);
}

/** 有消息但还没点开过的会话数量；空会话和超过一周的旧会话不提醒。 */
export function countWorkspaceUnread(
  sessions: AgentSession[],
  seen: Record<string, string>,
  hidden: string[],
  fallbackSeenIso = "",
  meta?: Record<string, ChatSessionMeta>,
): number {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  return sessions.filter((session) => {
    const key = sessionKey(session);
    const shared = meta?.[sessionMetaKey(session)];
    return (
      !hidden.includes(key) &&
      !shared?.hidden &&
      (session.messageCount > 0 || Boolean(session.source)) &&
      (session.updatedAt || "") >= since &&
      (seen[key] ?? fallbackSeenIso) < (session.updatedAt || "")
    );
  }).length;
}

/** 工作台入口上的消息数徽标：打开工作台时暂停轮询，关闭后自动刷新。 */
export function useWorkspaceUnread(
  active: boolean,
  meta?: Record<string, ChatSessionMeta>,
): number {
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
          setCount(
            countWorkspaceUnread(
              list,
              readWorkspaceSeen(),
              readWorkspaceHidden(),
              readWorkspaceSeenBaseline(),
              meta,
            ),
          );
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
  }, [active, meta]);
  return count;
}
