import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { Sidebar, type Page } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Toasts, type ToastItem } from "./components/Toasts";
import { QuickCapture } from "./components/QuickCapture";
import { DiscoveryModal } from "./components/DiscoveryModal";
import { Overview } from "./pages/Overview";
import { Progress } from "./pages/Progress";
import { Approvals } from "./pages/Approvals";
import { Agents } from "./pages/Agents";
import { Projects } from "./pages/Projects";
import { Todos } from "./pages/Todos";
import { Personas } from "./pages/Personas";
import { Settings } from "./pages/Settings";
import { Sessions } from "./pages/Sessions";
import { Assistant } from "./pages/Assistant";
import { CleanupModal } from "./components/CleanupModal";
import { useDialog } from "./components/Dialog";
import { api, errText } from "./lib/api";
import type { ProjectView, Snapshot } from "./lib/types";

const PAGE_META: Record<Page, { title: string; subtitle: string }> = {
  overview: { title: "项目总览", subtitle: "所有 Agent 项目的账本、进度与下一步" },
  sessions: { title: "Agent 会话", subtitle: "自动扫描不同 Agent 的本地任务会话" },
  progress: { title: "进度折线", subtitle: "按时间累积的记录、Git 历史与 GitHub 交叉验证" },
  todos: { title: "待办事项", subtitle: "未开始 / 进行中 / 已完成，支持 Agent 回写状态" },
  approvals: { title: "审批闸门", subtitle: "阈值引擎判定后的提交建议与受控执行" },
  agents: { title: "Agent 检测", subtitle: "本机 Agent 平台发现、指令目标与权限层" },
  personas: { title: "人设记忆", subtitle: "公共人设池：拖动 Agent 分配长期记忆与附件" },
  assistant: { title: "AI 助理", subtitle: "基于本地账本、待办与项目状态的工作台助理" },
  projects: { title: "项目与注入", subtitle: "项目白名单、记账契约、人设与安全守卫" },
  settings: { title: "设置", subtitle: "阈值、守卫、备份、GitHub 与版本信息" },
};

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [page, setPage] = useState<Page>("overview");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [selectedProject, setSelectedProject] = useState("");
  const toastId = useRef(0);
  const dialog = useDialog();

  const notify = useCallback((kind: ToastItem["kind"], message: string) => {
    const id = ++toastId.current;
    setToasts((list) => [...list, { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((list) => list.filter((t) => t.id !== id));
    }, 4800);
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const s = await api.snapshot();
      setSnapshot(s);
      setError("");
      setSelectedProject((prev) => prev || s.projects[0]?.id || "");
    } catch (e) {
      setError(errText(e));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    let timer: number | undefined;
    const unlisten = listen("ledger-changed", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        refresh();
      }, 260);
    });
    return () => {
      window.clearTimeout(timer);
      unlisten.then((fn) => fn());
    };
  }, [refresh]);

  useEffect(() => {
    const unlisten = listen<{ id: string; project: string; content: string }>(
      "todo-supervised-done",
      (event) => {
        notify("ok", `AI 监督完成：${event.payload.project} · ${event.payload.content}`);
        refresh();
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [notify, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (snapshot?.projects.length) setQuickOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [snapshot]);

  const addProjectFlow = useCallback(async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择要登记到 Log Trace 的项目目录",
      });
      if (typeof picked !== "string") return;
      const project = await api.addProject(picked);
      notify("ok", `已登记项目 ${project.name}`);
      setSelectedProject(project.id);
      await refresh();
      setPage("projects");
    } catch (e) {
      notify("error", errText(e));
    }
  }, [notify, refresh]);

  const openPath = useCallback(
    async (path: string) => {
      try {
        await api.openPath(path);
      } catch (e) {
        notify("error", errText(e));
      }
    },
    [notify],
  );

  const deleteEntry = useCallback(
    async (id: string) => {
      const ok = await dialog.confirm({
        title: "删除账本记录",
        message: "删除这条账本记录？会先备份 ledger.jsonl，删除后不可从界面恢复。",
        confirmText: "删除",
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteEntry(id);
        notify("ok", "记录已删除");
        await refresh();
      } catch (e) {
        notify("error", errText(e));
      }
    },
    [dialog, notify, refresh],
  );

  const removeProjectFlow = useCallback(
    async (project: ProjectView) => {
      const ok = await dialog.confirm({
        title: "从账本移除项目",
        message: `移除「${project.name}」？\n\n只解除 Log Trace 的登记与契约，不会删除磁盘上的任何文件；账本历史会保留。`,
        confirmText: "移除",
        danger: true,
      });
      if (!ok) return;
      try {
        await api.removeProject(project.id);
        setSelectedProject((prev) => (prev === project.id ? "" : prev));
        notify("ok", `已移除项目「${project.name}」`);
        await refresh();
      } catch (e) {
        notify("error", errText(e));
      }
    },
    [dialog, notify, refresh],
  );

  const meta = PAGE_META[page];

  if (!snapshot) {
    return (
      <div className="loading-screen">
        <div className="loading-logo">
          <svg width="22" height="22" viewBox="0 0 20 20" fill="none">
            <path d="M4 15.5V11" stroke="white" strokeWidth="2" strokeLinecap="round" />
            <path d="M10 15.5V7" stroke="white" strokeWidth="2" strokeLinecap="round" />
            <path d="M16 15.5V4" stroke="white" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </div>
        {error ? (
          <div style={{ textAlign: "center", maxWidth: 480 }}>
            <div style={{ color: "var(--danger)", marginBottom: 8 }}>读取本地账本失败</div>
            <div style={{ fontSize: 11, lineHeight: 1.7, marginBottom: 14 }}>{error}</div>
            <button className="btn primary" onClick={refresh}>
              重试
            </button>
          </div>
        ) : (
          <span>正在读取本地账本…</span>
        )}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        page={page}
        snapshot={snapshot}
        onNavigate={setPage}
        onRefresh={refresh}
        onCleanup={() => setCleanupOpen(true)}
      />
      <div className="main">
        <TopBar
          title={meta.title}
          subtitle={meta.subtitle}
          refreshing={refreshing}
          onRefresh={refresh}
          onQuickCapture={() => setQuickOpen(true)}
          captureDisabled={snapshot.projects.length === 0}
        />
        <div className={`content${page === "assistant" ? " content-fixed" : ""}`}>
          {error && (
            <div className="error-banner">
              <span>刷新失败：{error}</span>
              <button className="btn ghost sm right" onClick={refresh}>
                重试
              </button>
            </div>
          )}

          {page === "overview" && (
            <Overview
              snapshot={snapshot}
              onNavigate={setPage}
              onAddProject={addProjectFlow}
              onDiscover={() => setDiscoveryOpen(true)}
              onQuickCapture={() => setQuickOpen(true)}
              onOpenPath={openPath}
              onSelectProject={setSelectedProject}
              onDeleteEntry={deleteEntry}
              onRemoveProject={removeProjectFlow}
            />
          )}
          {page === "sessions" && (
            <Sessions snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
          {page === "progress" && (
            <Progress
              snapshot={snapshot}
              selectedProjectId={selectedProject}
              onSelectProject={setSelectedProject}
              onOpenPath={openPath}
              notify={notify}
            />
          )}
          {page === "todos" && (
            <Todos
              snapshot={snapshot}
              refresh={refresh}
              notify={notify}
              onQuickCapture={() => setQuickOpen(true)}
            />
          )}
          {page === "approvals" && (
            <Approvals snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
          {page === "agents" && (
            <Agents snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
          {page === "personas" && (
            <Personas snapshot={snapshot} notify={notify} onRefresh={refresh} />
          )}
          {page === "assistant" && (
            <Assistant
              snapshot={snapshot}
              notify={notify}
              onOpenSettings={() => setPage("settings")}
              onQuickCapture={() => setQuickOpen(true)}
              onRefresh={refresh}
            />
          )}
          {page === "projects" && (
            <Projects
              snapshot={snapshot}
              refresh={refresh}
              notify={notify}
              onAddProject={addProjectFlow}
              onDiscover={() => setDiscoveryOpen(true)}
              onOpenPath={openPath}
            />
          )}
          {page === "settings" && (
            <Settings snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
        </div>
      </div>

      {quickOpen && (
        <QuickCapture
          snapshot={snapshot}
          onClose={() => setQuickOpen(false)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {discoveryOpen && (
        <DiscoveryModal
          snapshot={snapshot}
          onClose={() => setDiscoveryOpen(false)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {cleanupOpen && <CleanupModal onClose={() => setCleanupOpen(false)} notify={notify} />}
      <Toasts items={toasts} onClose={(id) => setToasts((list) => list.filter((t) => t.id !== id))} />
    </div>
  );
}
