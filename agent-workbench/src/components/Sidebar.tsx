import {
  Bot,
  FolderCog,
  LayoutDashboard,
  LineChart,
  ListTodo,
  MessageSquare,
  RefreshCw,
  Rocket,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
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
  | "approvals"
  | "agents"
  | "personas"
  | "assistant"
  | "projects"
  | "settings";

const NAV: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "项目总览", icon: LayoutDashboard },
  { id: "sessions", label: "Agent 会话", icon: MessageSquare },
  { id: "progress", label: "进度折线", icon: LineChart },
  { id: "todos", label: "待办事项", icon: ListTodo },
  { id: "approvals", label: "审批闸门", icon: ShieldCheck },
  { id: "agents", label: "Agent 检测", icon: Bot },
  { id: "personas", label: "人设记忆", icon: Users },
  { id: "assistant", label: "AI 助理", icon: Sparkles },
  { id: "projects", label: "项目与注入", icon: FolderCog },
  { id: "settings", label: "设置", icon: Settings2 },
];

export function Sidebar({
  page,
  snapshot,
  onNavigate,
  onRefresh,
  onCleanup,
}: {
  page: Page;
  snapshot: Snapshot;
  onNavigate: (p: Page) => void;
  onRefresh: () => void;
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

      <div className="nav-label">工作台</div>
      <nav className="nav">
        {NAV.map((item) => {
          const Icon = item.icon;
          const badge =
            item.id === "approvals" && pending > 0
              ? pending
              : item.id === "agents"
                ? snapshot.stats.installedAgents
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

      <AssistantDock onOpen={() => onNavigate("assistant")} />

      <div className="sidebar-footer">
        <div>
          <div className="nav-label" style={{ padding: "0 0 6px" }}>
            本地账本
          </div>
          <div className="ledger-path" title={snapshot.ledgerPath}>
            {shortPath(snapshot.ledgerPath, 40)}
          </div>
        </div>
        <div className="sidebar-actions">
          <button
            className="mini-btn"
            onClick={() => api.openPath(snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, ""))}
          >
            <Terminal size={12} /> 数据目录
          </button>
          <button className="mini-btn" onClick={onRefresh}>
            <RefreshCw size={12} /> 刷新
          </button>
        </div>
        <button className="rocket-btn" onClick={onCleanup}>
          <Rocket size={14} />
          清理加速
          <span>释放编译缓存</span>
        </button>
      </div>
    </aside>
  );
}
