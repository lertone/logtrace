import type { ReactNode } from "react";
import { NotebookPen, PanelLeftClose, PanelLeftOpen, QrCode, RefreshCw, Search } from "lucide-react";
import { PhonePresence } from "./PhonePresence";

export function TopBar({
  title,
  subtitle,
  refreshing,
  onRefresh,
  onQuickCapture,
  captureDisabled,
  onOpenWorkspace,
  workspaceUnread = 0,
  sidebarHidden,
  onToggleSidebar,
  onOpenSearch,
  onOpenPhoneConnect,
  onNotify,
}: {
  title: string;
  subtitle: ReactNode;
  refreshing: boolean;
  onRefresh: () => void;
  onQuickCapture: () => void;
  captureDisabled: boolean;
  /** Agent 工作台：顶部栏里的多 CLI 任务入口。 */
  onOpenWorkspace?: () => void;
  workspaceUnread?: number;
  sidebarHidden?: boolean;
  onToggleSidebar?: () => void;
  onOpenSearch?: () => void;
  /** 顶部快捷入口：直接打开连接手机二维码（局域网 / 公共中继切换）。 */
  onOpenPhoneConnect?: () => void;
  /** 顶部提示：例如断开手机连接后的结果反馈。 */
  onNotify?: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  return (
    <header className="topbar">
      {onToggleSidebar ? (
        <button
          className="btn ghost icon topbar-sidebar-toggle"
          onClick={onToggleSidebar}
          title={sidebarHidden ? "展开侧边栏" : "收起侧边栏，给对话留出更多空间"}
          aria-label={sidebarHidden ? "展开侧边栏" : "收起侧边栏"}
        >
          {sidebarHidden ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      ) : null}
      <div className="topbar-titles">
        <h1>{title}</h1>
        <div className="topbar-subtitle">{subtitle}</div>
      </div>
      <div className="topbar-actions">
        <PhonePresence onOpenPhoneConnect={onOpenPhoneConnect} onNotify={onNotify} />
        {onOpenPhoneConnect ? (
          <button
            className="btn ghost icon"
            onClick={onOpenPhoneConnect}
            title="连接手机：直接生成局域网 / 公共中继配对二维码"
            aria-label="连接手机"
          >
            <QrCode size={15} />
          </button>
        ) : null}
        {onOpenSearch ? (
          <button
            className="btn ghost icon"
            onClick={onOpenSearch}
            title="搜索项目、待办与所有 Agent 对话"
            aria-label="全局搜索"
          >
            <Search size={15} />
          </button>
        ) : null}
        {onOpenWorkspace ? (
          <button
            className="btn ghost icon ws-topbar-btn"
            onClick={onOpenWorkspace}
            aria-label={
              workspaceUnread > 0 ? `Agent 工作台，${workspaceUnread} 个未读会话` : "Agent 工作台"
            }
            title="Agent 工作台（Claude Code / Codex / OpenCode / Copilot / Gemini / Qwen / Cursor / Kimi / iFlow）"
          >
            <span className="ws-logo" aria-hidden>
              <i />
              <i />
              <i />
              <i />
            </span>
            {workspaceUnread > 0 ? (
              <span className="workspace-badge ws-topbar-badge">
                {workspaceUnread > 99 ? "99+" : workspaceUnread}
              </span>
            ) : null}
          </button>
        ) : null}
        <button className="btn ghost icon" onClick={onRefresh} title="刷新快照">
          <RefreshCw size={15} className={refreshing ? "spin" : ""} />
        </button>
        <button className="btn primary" onClick={onQuickCapture} disabled={captureDisabled}>
          <NotebookPen size={14} /> 速记
        </button>
      </div>
    </header>
  );
}