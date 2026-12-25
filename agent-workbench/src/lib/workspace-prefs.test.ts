import { describe, expect, it } from "vitest";
import type { AgentSession } from "./types";
import { countWorkspaceUnread, sessionKey } from "./workspace-prefs";

function session(id: string, updatedAt: string): AgentSession {
  return {
    id,
    agentId: "claude-code",
    agent: "Claude Code",
    title: `会话 ${id}`,
    project: "logtrace",
    cwd: "C:/work/logtrace",
    updatedAt,
    messageCount: 2,
    source: "C:/sessions/claude-code/a.jsonl",
    tokens: 0,
  };
}

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const hoursAhead = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();

describe("workspace unread counting", () => {
  it("does not count backlog sessions older than the first-run baseline", () => {
    const baseline = hoursAgo(0);
    const backlog = [session("old-1", hoursAgo(20)), session("old-2", hoursAgo(48))];
    expect(countWorkspaceUnread(backlog, {}, [], baseline)).toBe(0);
  });

  it("counts never-opened sessions updated after the baseline as unread", () => {
    const baseline = hoursAgo(2);
    const recent = [session("new-1", hoursAgo(0.5))];
    expect(countWorkspaceUnread(recent, {}, [], baseline)).toBe(1);
    // 第 4 参默认空串时保持旧行为：从未点开的会话算未读。
    expect(countWorkspaceUnread(recent, {}, [])).toBe(1);
  });

  it("prefers explicit seen timestamps over the baseline", () => {
    const baseline = hoursAgo(72);
    const opened = session("opened", hoursAgo(3));
    const replied = session("replied", hoursAgo(0.25));
    const seen = {
      [sessionKey(opened)]: hoursAgo(1),
      [sessionKey(replied)]: hoursAgo(2),
    };
    const sessions = [opened, replied];
    expect(countWorkspaceUnread(sessions, seen, [], baseline)).toBe(1);
    expect(countWorkspaceUnread(sessions, seen, [], baseline, undefined)).toBe(1);
    expect(countWorkspaceUnread([opened], seen, [], hoursAhead(1))).toBe(0);
  });
});
