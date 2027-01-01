import { useEffect, useState } from "react";
import {
  Bot,
  Brain,
  ChartNoAxesCombined,
  ChevronDown,
  Fish,
  FolderCog,
  LayoutDashboard,
  ListTodo,
  ShieldCheck,
  Sparkles,
  Timer,
  Users,
} from "lucide-react";
import type { Snapshot } from "../lib/types";
import { api } from "../lib/api";

export type Page =
  | "overview"
  | "progress"
  | "todos"
  | "usage"
  | "approvals"
  | "agents"
  | "personas"
  | "skills"
  | "assistant"
  | "projects"
  | "settings";

type Icon = typeof LayoutDashboard;
type NavItem = { id: Page; label: string; icon: Icon };

const TOP_ITEMS: NavItem[] = [{ id: "overview", label: "总览", icon: LayoutDashboard }];

const PROJECT_ITEMS: NavItem[] = [
  { id: "projects", label: "项目", icon: FolderCog },
  { id: "progress", label: "进度", icon: ChartNoAxesCombined },
  { id: "todos", label: "待办", icon: ListTodo },
  { id: "usage", label: "用量与耗时", icon: Timer },
  { id: "approvals", label: "审批", icon: ShieldCheck },
];

const MEMORY_ITEMS: NavItem[] = [
  { id: "personas", label: "人设池", icon: Users },
  { id: "skills", label: "技能库", icon: Fish },
];

const AGENT_ITEMS: NavItem[] = [
  { id: "agents", label: "检测", icon: Bot },
  { id: "assistant", label: "AI 助手", icon: Sparkles },
];

export function Sidebar({
  page,
  snapshot,
  onNavigate,
}: {
  page: Page;
  snapshot: Snapshot;
  onNavigate: (p: Page) => void;
}) {
  const pending = snapshot.stats.pendingProposals;
  const openTodos = snapshot.todos.filter((t) => t.status !== "done").length;
  const memoryActive = page === "personas" || page === "skills";
  const [memoryOpen, setMemoryOpen] = useState(true);
  const [version, setVersion] = useState("");

  useEffect(() => {
    if (memoryActive) setMemoryOpen(true);
  }, [memoryActive]);

  useEffect(() => {
    api
      .appInfo()
      .then((info) => setVersion(info.version))
      .catch(() => {});
  }, []);

  const badgeFor = (id: Page) => {
    if (id === "approvals") return pending;
    if (id === "todos") return openTodos;
    return null;
  };

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const badge = badgeFor(item.id);
    return (
      <button
        key={item.id}
        className={`nav-item${page === item.id ? " active" : ""}`}
        onClick={() => onNavigate(item.id)}
      >
        <Icon size={16} strokeWidth={1.8} />
        {item.label}
        {badge !== null && badge > 0 && (
          <span className={`nav-count${item.id === "approvals" ? " hot" : ""}`}>{badge}</span>
        )}
      </button>
    );
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
            <path d="M4 15.5V11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M10 15.5V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M16 15.5V4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        <div className="brand-text">
          <strong>Log Trace</strong>
          <span>{version ? `V${version}` : "V—"}</span>
        </div>
      </div>

      <div className="sidebar-nav">
        <nav className="nav">{TOP_ITEMS.map(renderItem)}</nav>

        <div className="nav-group">
          <div className="nav-label">项目</div>
          <nav className="nav">
            {PROJECT_ITEMS.map(renderItem)}

            <button
              className={`nav-item nav-parent${memoryActive ? " has-active" : ""}`}
              onClick={() => setMemoryOpen((open) => !open)}
              aria-expanded={memoryOpen}
            >
              <Brain size={16} strokeWidth={1.8} />
              记忆与技能
              <ChevronDown size={14} className={`nav-caret${memoryOpen ? " open" : ""}`} />
            </button>

            <div
              className={`nav-sub${memoryOpen ? " open" : ""}`}
              aria-hidden={!memoryOpen}
              inert={!memoryOpen}
            >
              <div className="nav-sub-inner">
                {MEMORY_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      className={`nav-sub-item${page === item.id ? " active" : ""}`}
                      onClick={() => onNavigate(item.id)}
                    >
                      <Icon size={14} strokeWidth={1.8} />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </nav>
        </div>

        <div className="nav-group">
          <div className="nav-label">Agent</div>
          <nav className="nav">{AGENT_ITEMS.map(renderItem)}</nav>
        </div>

        <nav className="nav nav-group nav-divider">
          {renderItem(SETTINGS_ITEM)}
          <button
            type="button"
            className="sidebar-ledger-path"
            title={snapshot.ledgerPath}
            onClick={() => api.openPath(dataDir)}
          >
            {shortPath(snapshot.ledgerPath, 30)}
          </button>
        </nav>
      </div>

      <div className="sidebar-dock">
        <AssistantDock onOpen={() => onNavigate("assistant")} />

        <div className="widget-dock">
          <div className="widget-dock-head">
            <MonitorUp size={12} />
            <strong>桌面组件</strong>
            <span className="assistant-dock-state">常驻置顶</span>
          </div>
          <div className="widget-dock-actions">
            <button
              className="mini-btn"
              onClick={() => setWidgetVisible(true)}
              disabled={widgetBusy}
            >
              显示
            </button>
            <button
              className="mini-btn"
              onClick={() => setWidgetVisible(false)}
              disabled={widgetBusy}
            >
              隐藏
            </button>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-actions">
            <button className="mini-btn" onClick={() => api.openPath(dataDir)}>
              <Terminal size={12} /> 数据目录
            </button>
            <button
              className="mini-btn"
              onClick={runCleanup}
              disabled={cleaning}
              title="源码构建缓存与旧备份；安装版只清旧备份"
            >
              <Rocket size={12} /> {cleaning ? "清理中" : "清理"}
            </button>
            {cleaning && (
              <span className="cleanup-fx" aria-hidden="true">
                <span className="cleanup-launch">
                  <Rocket size={15} />
                  <i className="cleanup-flame" />
                </span>
                <i className="cleanup-ring" />
                <i className="cleanup-smoke p1" />
                <i className="cleanup-smoke p2" />
                <i className="cleanup-smoke p3" />
                <i className="cleanup-spark s1" />
                <i className="cleanup-spark s2" />
                <i className="cleanup-spark s3" />
              </span>
            )}
            {cleanupFreed !== null && (
              <span className="cleanup-bubble">
                {cleanupFreed > 0
                  ? `释放 ${fmtSize(cleanupFreed)}`
                  : cleanupFreed === 0
                    ? "已清理，无缓存"
                    : "清理失败"}
              </span>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}