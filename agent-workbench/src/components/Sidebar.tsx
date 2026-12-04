import {
  Bot,
  FolderCog,
  LayoutDashboard,
  LineChart,
  ListTodo,
  MessageSquare,
  Rocket,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Timer,
  Users,
} from "lucide-react";
import type { Snapshot } from "../lib/types";
import { api } from "../lib/api";
import { shortPath } from "../lib/format";
import { AssistantDock } from "./AssistantDock";

export type Page =
  | "overview"
  | "sessions"
  | "progress"
  | "todos"
  | "usage"
  | "approvals"
  | "agents"
  | "personas"
  | "assistant"
  | "projects"
  | "settings";

const NAV_GROUPS: {
  label: string;
  items: { id: Page; label: string; icon: typeof LayoutDashboard }[];
}[] = [
  {
    label: "工作台",
    items: [{ id: "overview", label: "总览", icon: LayoutDashboard }],
  },
  {
    label: "项目",
    items: [
      { id: "projects", label: "项目", icon: FolderCog },
      { id: "todos", label: "待办", icon: ListTodo },
      { id: "progress", label: "进度", icon: LineChart },
      { id: "usage", label: "用量与耗时", icon: Timer },
      { id: "approvals", label: "审批", icon: ShieldCheck },
    ],
  },
  {
    label: "Agent",
    items: [
      { id: "agents", label: "Agent 检测", icon: Bot },
      { id: "sessions", label: "Agent 会话", icon: MessageSquare },
    ],
  },
  {
    label: "记忆",
    items: [{ id: "personas", label: "人设与技能", icon: Users }],
  },
  {
    label: "AI",
    items: [{ id: "assistant", label: "AI 助手", icon: Sparkles }],
  },
  {
    label: "系统",
    items: [{ id: "settings", label: "设置", icon: Settings2 }],
  },
];

export function Sidebar({
  page,
  snapshot,
  onNavigate,
  onCleanup,
}: {
  page: Page;
  snapshot: Snapshot;
  onNavigate: (p: Page) => void;
  onCleanup: () => void;
}) {
  const pending = snapshot.stats.pendingProposals;
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M4 15.5V11" stroke="white" strokeWidth="2" strokeLinecap="round" />
            <path d="M10 15.5V7" stroke="white" strokeWidth="2" strokeLinecap="round" />
            <path d="M16 15.5V4" stroke="white" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        <div className="brand-text">
          <strong>Log Trace</strong>
          <span>Agent Ledger</span>
        </div>
      </div>

      <div className="sidebar-nav">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="nav-label">{group.label}</div>
            <nav className="nav">
              {group.items.map((item) => {
                const Icon = item.icon;
                const badge =
                  item.id === "approvals" && pending > 0
                    ? pending
                    : item.id === "todos"
                      ? snapshot.todos.filter((t) => t.status !== "done").length
                      : null;
                return (
                  <button
                    key={item.id}
                    className={`nav-item${page === item.id ? " active" : ""}`}
                    onClick={() => onNavigate(item.id)}
                  >
                    <Icon size={16} strokeWidth={1.8} />
                    {item.label}
                    {badge !== null && badge > 0 && (
                      <span className={`nav-count${item.id === "approvals" ? " hot" : ""}`}>
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      <div className="sidebar-dock">
        <AssistantDock onOpen={() => onNavigate("assistant")} />

      <div className="sidebar-footer">
        <div>
          <div className="nav-label" style={{ padding: "0 0 6px" }}>
            本地账本
          </div>
          <div className="ledger-path" title={snapshot.ledgerPath}>
            {shortPath(snapshot.ledgerPath, 34)}
          </div>
        </div>
        <div className="sidebar-actions">
          <button
            className="mini-btn"
            onClick={() => api.openPath(snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""))}
          >
            <Terminal size={12} /> 数据目录
          </button>
          <button
            className="mini-btn rocket"
            onClick={onCleanup}
            title="源码构建缓存与旧备份；安装版只清旧备份"
          >
            <Rocket size={12} /> 清理
          </button>
        </div>
      </div>
      </div>
    </aside>
  );
}
