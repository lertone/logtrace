const KEY = "logtrace.recent.projects.v1";
const TIMES_KEY = "logtrace.recent.projects.at.v1";
const CHAT_KEY = "logtrace.recent.chat.projects.v1";
const LIMIT = 24;

export interface RecentChatProject {
  key: string;
  at: number;
}

export function readRecentProjects(): string[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

/** 最近打开/操作过的项目时间戳，用于把刚聊过、刚点开的项目排在最前。 */
export function readProjectOpenTimes(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(TIMES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Persist a manual drag order as the recent order so both pages agree. */
export function setRecentOrder(ids: string[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(ids.slice(0, 200)));
  } catch {
    // Recent ordering is a convenience; storage failure must not block work.
  }
}

export function markProjectOpened(projectId: string): void {
  if (!projectId) return;
  try {
    const next = [projectId, ...readRecentProjects().filter((id) => id !== projectId)].slice(
      0,
      LIMIT,
    );
    window.localStorage.setItem(KEY, JSON.stringify(next));
    const times = readProjectOpenTimes();
    times[projectId] = Date.now();
    window.localStorage.setItem(TIMES_KEY, JSON.stringify(times));
  } catch {
    // Recent ordering is a convenience; storage failure must not block work.
  }
}

export function recentRank(projectId: string, recent = readRecentProjects()): number {
  const index = recent.indexOf(projectId);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function normalizePath(value: string): string {
  return value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function readRecentChatProjects(): RecentChatProject[] {
  try {
    const raw = window.localStorage.getItem(CHAT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentChatProject =>
          Boolean(item) &&
          typeof (item as RecentChatProject).key === "string" &&
          typeof (item as RecentChatProject).at === "number",
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, 60);
  } catch {
    return [];
  }
}

/** 记下刚聊过的工作目录/项目名，项目列表据此把它提前。 */
export function markProjectChatted(key: string): void {
  const value = key.trim();
  if (!value) return;
  try {
    const normalized = normalizePath(value);
    const rest = readRecentChatProjects().filter(
      (item) => normalizePath(item.key) !== normalized && item.key !== value,
    );
    const next = [{ key: value, at: Date.now() }, ...rest].slice(0, 60);
    window.localStorage.setItem(CHAT_KEY, JSON.stringify(next));
  } catch {
    // Recent ordering is a convenience; storage failure must not block work.
  }
}

/** 某个项目最近的对话时间：按工作目录或项目名匹配。 */
export function projectChatTime(
  project: { path?: string; name?: string },
  chats = readRecentChatProjects(),
): number {
  const path = project.path ? normalizePath(project.path) : "";
  const name = project.name?.trim() ?? "";
  let latest = 0;
  for (const item of chats) {
    if (
      (path && normalizePath(item.key) === path) ||
      (name && item.key === name)
    ) {
      if (item.at > latest) latest = item.at;
    }
  }
  return latest;
}
