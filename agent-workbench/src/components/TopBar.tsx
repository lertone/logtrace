import { useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  Ellipsis,
  FolderOpen,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { PhonePresence } from "./PhonePresence";
import { api, errText } from "../lib/api";
import type { AppNotification } from "../lib/types";

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function TopBar({
  title,
  subtitle,
  refreshing,
  onRefresh,
  onQuickCapture,
  captureDisabled,
  sidebarHidden,
  onToggleSidebar,
  onOpenSearch,
  onOpenAssistant,
  onOpenPhoneConnect,
  onNotify,
  dataDir,
  notifications,
  onOpenNotification,
}: {
  title: string;
  subtitle: ReactNode;
  refreshing: boolean;
  onRefresh: () => void;
  onQuickCapture: () => void;
  captureDisabled: boolean;
  sidebarHidden?: boolean;
  onToggleSidebar?: () => void;
  onOpenSearch?: () => void;
  /** 原侧栏底部的 AI 助手入口，收进顶栏右侧。 */
  onOpenAssistant?: () => void;
  /** 顶部快捷入口：直接打开连接手机二维码（局域网 / 公共中继切换）。 */
  onOpenPhoneConnect?: () => void;
  /** 顶部提示：例如断开手机连接后的结果反馈。 */
  onNotify?: (kind: "ok" | "error" | "info", message: string) => void;
  /** Log Trace 数据目录，用于「更多」菜单里的打开目录。 */
  dataDir?: string;
  /** 最近的任务完成 / 对话结束通知，点一条直接进入对应会话或页面。 */
  notifications?: AppNotification[];
  onOpenNotification?: (item: AppNotification) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [widgetBusy, setWidgetBusy] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [seenAt, setSeenAt] = useState(() => {
    try {
      return localStorage.getItem("notif-seen-at.v1") || "";
    } catch {
      return "";
    }
  });
  const notifList = [...(notifications ?? [])].reverse();
  const unread = notifList.filter((item) => (item.createdAt || "") > seenAt).length;
  const markSeen = () => {
    const latest = notifList[0]?.createdAt || "";
    if (latest && latest > seenAt) {
      setSeenAt(latest);
      try {
        localStorage.setItem("notif-seen-at.v1", latest);
      } catch {
        // 本地偏好写不进去只影响红点，不影响跳转。
      }
    }
  };
  const toggleNotifs = () => {
    setNotifOpen((value) => {
      const next = !value;
      if (next) {
        markSeen();
        setMenuOpen(false);
      }
      return next;
    });
  };
  const notifTime = (iso?: string) => {
    const date = new Date(iso ?? "");
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return sameDay
      ? `${hh}:${mm}`
      : `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${hh}:${mm}`;
  };

  const setWidgetVisible = async (visible: boolean) => {
    setWidgetBusy(true);
    try {
      await api.setWidgetVisible(visible);
      onNotify?.("ok", visible ? "桌面组件已显示" : "桌面组件已隐藏");
    } catch (e) {
      onNotify?.("error", errText(e));
    } finally {
      setWidgetBusy(false);
    }
  };

  const runCleanup = async () => {
    if (cleaning) return;
    setCleaning(true);
    try {
      const result = await api.cleanupDevArtifacts();
      onNotify?.(
        "ok",
        result.freed > 0 ? `已清理，释放 ${fmtSize(result.freed)}` : "已清理，无缓存",
      );
    } catch (e) {
      onNotify?.("error", errText(e));
    } finally {
      setCleaning(false);
      setMenuOpen(false);
    }
  };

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
        {onOpenAssistant ? (
          <button
            className="btn ghost icon"
            onClick={onOpenAssistant}
            title="AI 助手"
            aria-label="AI 助手"
          >
            <Sparkles size={15} />
          </button>
        ) : null}
        <div className="topbar-more">
          <button
            className={`btn ghost icon topbar-bell${notifOpen ? " is-active" : ""}`}
            onClick={toggleNotifs}
            title="通知：对话完成、待办与提交动态，点一条直接进入对应页面"
            aria-label="通知"
            aria-expanded={notifOpen}
          >
            <Bell size={15} />
            {unread > 0 ? <i className="topbar-bell-dot" aria-hidden /> : null}
          </button>
          {notifOpen ? (
            <>
              <div className="topbar-menu-scrim" onClick={() => setNotifOpen(false)} />
              <div className="topbar-menu topbar-notifs" role="menu">
                <div className="topbar-menu-label">最近通知</div>
                {notifList.length === 0 ? (
                  <div className="topbar-notif-empty">
                    还没有通知。Agent 对话结束或待办完成时会出现在这里，点一条即可进入对应会话。
                  </div>
                ) : (
                  notifList.slice(0, 14).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="topbar-notif-item"
                      onClick={() => {
                        setNotifOpen(false);
                        onOpenNotification?.(item);
                      }}
                    >
                      <span className={`topbar-notif-dot${item.kind === "chat_failed" ? " is-error" : ""}`} />
                      <span className="topbar-notif-main">
                        <strong>{item.title}</strong>
                        <span>{item.body}</span>
                      </span>
                      <time>{notifTime(item.createdAt)}</time>
                    </button>
                  ))
                )}
              </div>
            </>
          ) : null}
        </div>
        <div className="topbar-more">
          <button
            className={`btn ghost icon${menuOpen ? " is-active" : ""}`}
            onClick={() => {
              setMenuOpen((value) => !value);
              setNotifOpen(false);
            }}
            title="更多：桌面组件、数据目录、清理缓存"
            aria-label="更多工具"
            aria-expanded={menuOpen}
          >
            <Ellipsis size={16} />
          </button>
          {menuOpen ? (
            <>
              <div className="topbar-menu-scrim" onClick={() => setMenuOpen(false)} />
              <div className="topbar-menu" role="menu">
                <div className="topbar-menu-label">桌面组件</div>
                <div className="topbar-menu-row">
                  <button disabled={widgetBusy} onClick={() => void setWidgetVisible(true)}>
                    显示
                  </button>
                  <button disabled={widgetBusy} onClick={() => void setWidgetVisible(false)}>
                    隐藏
                  </button>
                </div>
                <div className="topbar-menu-sep" />
                <button
                  className="topbar-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    if (!dataDir) return;
                    void api.openPath(dataDir).catch((e) => onNotify?.("error", errText(e)));
                  }}
                >
                  <FolderOpen size={13} /> 打开数据目录
                </button>
                <button
                  className="topbar-menu-item"
                  disabled={cleaning}
                  onClick={() => void runCleanup()}
                >
                  <Trash2 size={13} /> {cleaning ? "正在清理…" : "清理缓存与旧备份"}
                </button>
              </div>
            </>
          ) : null}
        </div>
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
