const KEY = "logtrace.recent.projects.v1";
const LIMIT = 24;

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
  } catch {
    // Recent ordering is a convenience; storage failure must not block work.
  }
}

export function recentRank(projectId: string, recent = readRecentProjects()): number {
  const index = recent.indexOf(projectId);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}
