import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { dropZoneAt } from "./lib/drag-drop";
import { Sidebar, type Page } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { WorkspaceDock } from "./components/WorkspaceDock";
import { Toasts, type ToastItem } from "./components/Toasts";
import { ScrollJump } from "./components/ScrollJump";
import { TruncationDetailHost } from "./components/TruncationDetail";
import { QuickCapture } from "./components/QuickCapture";
import { DiscoveryModal } from "./components/DiscoveryModal";
import { RegisterProjectModal } from "./components/RegisterProjectModal";
import { Overview } from "./pages/Overview";
import { Progress } from "./pages/Progress";
import { Approvals } from "./pages/Approvals";
import { Agents } from "./pages/Agents";
import { Projects } from "./pages/Projects";
import { Todos } from "./pages/Todos";
import { Usage } from "./pages/Usage";
import { Personas } from "./pages/Personas";
import { Settings } from "./pages/Settings";
import { Workspace } from "./pages/Workspace";
import { Assistant } from "./pages/Assistant";
import { GlobalSearch } from "./components/GlobalSearch";
import { PhoneConnectModal } from "./components/PhoneConnectModal";
import { useDialog } from "./components/Dialog";
import { api, errText } from "./lib/api";
import { readTheme } from "./lib/theme";
import { markProjectOpened } from "./lib/recent-projects";
import { useWorkspaceUnread } from "./lib/workspace-prefs";
import { stabilizeSnapshot } from "./lib/snapshot-stability";
import { playChime } from "./lib/sound";
import { configureSpeech } from "./lib/speech";
import type { AppNotification, ProjectView, Snapshot } from "./lib/types";

const PAGE_META: Record<Page, { title: string; subtitle: string }> = {
  overview: { title: "总览", subtitle: "项目、待办与今天的进展" },
  progress: { title: "进度", subtitle: "项目变更记录与 Git 提交节点" },
  todos: { title: "待办", subtitle: "执行、派发与任务级人设" },
  usage: { title: "用量与耗时", subtitle: "实测 / 网关 / 估算 / 未计量，按 Agent、模型、项目与会话汇总" },
  approvals: { title: "审批", subtitle: "提交建议与受控执行" },
  agents: { title: "Agent 检测", subtitle: "本机 Agent、指令目标与最近会话" },
  personas: { title: "人设池", subtitle: "人设池、文件与 Agent 分配" },
  skills: { title: "技能库", subtitle: "技能文件与调用方式" },
  assistant: { title: "AI 助手", subtitle: "对话、管理项目与执行任务" },
  projects: { title: "项目", subtitle: "契约、注入与安全守卫" },
  settings: { title: "设置", subtitle: "左侧选择设置项，右侧直接编辑" },
};

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [page, setPage] = useState<Page>("overview");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [quickOpen, setQuickOpen] = useState<
    { kind: "quick_note" | "todo"; projectId?: string } | null
  >(null);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [registerPath, setRegisterPath] = useState<string | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const workspaceUnread = useWorkspaceUnread(workspaceOpen, snapshot?.chatSessionMeta);
  const [workspaceFocus, setWorkspaceFocus] = useState<{
    id: string;
    agentId: string;
  } | null>(null);
  const [workspaceNewTab, setWorkspaceNewTab] = useState(false);
  const openWorkspaceFromDock = useCallback(
    (
      session?: { id: string; agentId: string } | null,
      options?: { newTab?: boolean },
    ) => {
      setWorkspaceFocus(session ?? null);
      setWorkspaceNewTab(Boolean(options?.newTab));
      setWorkspaceOpen(true);
    },
    [],
  );
  const [sidebarHidden, setSidebarHidden] = useState(
    () => localStorage.getItem("sidebar-hidden.v1") === "1",
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [phoneConnectOpen, setPhoneConnectOpen] = useState(false);
  const [selectedProject, setSelectedProject] = useState("");
  const [focusProjectId, setFocusProjectId] = useState("");
  const [personaStats, setPersonaStats] = useState<{
    pools: number;
    personas: number;
  } | null>(null);
  const [skillStats, setSkillStats] = useState<{
    skills: number;
    assignments: number;
  } | null>(null);
  const toastId = useRef(0);
  const refreshingRef = useRef(false);
  const pendingRefreshRef = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const dialog = useDialog();

  const notify = useCallback(
    (
      kind: ToastItem["kind"],
      message: string,
      action?: ToastItem["action"],
    ) => {
      const id = ++toastId.current;
      const duration = 4000;
      setToasts((list) => [...list, { id, kind, message, action, duration }]);
      window.setTimeout(() => {
        setToasts((list) => list.filter((t) => t.id !== id));
      }, duration + 150);
    },
    [],
  );

  // Native drag-and-drop carries absolute paths. Dropping on an input attaches
  // the file; dropping anywhere else registers a project (folder) or imports
  // the file into the ledger attachment store.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWindow()
      .onDragDropEvent(async (event) => {
        if (event.payload.type !== "drop") return;
        const { paths, position } = event.payload;
        if (!paths.length) return;
        const dpr = window.devicePixelRatio || 1;
        const sink = dropZoneAt(position.x / dpr, position.y / dpr);
        if (sink) {
          // 只消费路径的拖放区（对话附件）不再把文件复制进附件库，避免
          // 拖进对话的文件被当成账本附件或项目记录。
          if (sink.rawPaths) {
            sink.sink([], paths);
            notify("ok", `已加入 ${paths.length} 个附件`);
            return;
          }
          try {
            const items = await api.importAttachments(paths);
            if (items.length > 0) {
              sink.sink(items, paths);
              notify("ok", `已添加 ${items.length} 个附件`);
            }
          } catch {
            // A folder dropped on an input is not an attachment.
            try {
              const notes = await api.dropPaths(paths);
              notes.forEach((note) => notify("ok", note));
              await refreshRef.current();
            } catch (e) {
              notify("error", errText(e));
            }
          }
          return;
        }
        try {
          const notes = await api.dropPaths(paths);
          notes.forEach((note) => notify("ok", note));
          await refreshRef.current();
        } catch (e) {
          notify("error", errText(e));
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [notify]);

  const refresh = useCallback(async () => {
    // A mutation usually triggers both a direct refresh and the ledger event.
    // Collapse them into one in-flight snapshot plus one trailing refresh.
    if (refreshingRef.current) {
      pendingRefreshRef.current = true;
      return;
    }
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const s = await api.snapshot();
      setSnapshot((prev) => stabilizeSnapshot(prev, s));
      setError("");
      setSelectedProject((prev) => prev || s.projects[0]?.id || "");
    } catch (e) {
      setError(errText(e));
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      if (pendingRefreshRef.current) {
        pendingRefreshRef.current = false;
        window.setTimeout(() => {
          void refreshRef.current();
        }, 80);
      }
    }
  }, []);
  refreshRef.current = refresh;

  /// 乐观更新：先改界面再等后端；后端失败时由调用方用原快照回滚。
  const patchSnapshot = useCallback(
    (update: (current: Snapshot) => Snapshot) => {
      setSnapshot((current) => (current ? update(current) : current));
    },
    [],
  );

  useEffect(() => {
    // 让 Windows 原生标题栏与页面主题保持一致。
    api.setWindowTheme(readTheme()).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    let timer: number | undefined;
    let dirty = false;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // 窗口在后台时先记账，回到前台再刷新，避免无谓的 git/会话扫描抢 CPU。
        if (document.visibilityState === "hidden") {
          dirty = true;
          return;
        }
        dirty = false;
        void refresh();
      }, delay);
    };
    const unlisten = listen("ledger-changed", () => schedule(250));
    // 手机端发起的对话不写账本，靠这条轻量事件把「思考中」和正文同步到
    // 电脑端；正文流式期间不必每 350ms 拉全量快照，改成聊天间隙同步一次。
    const unlistenChat = listen("chat-activity", () => schedule(1200));
    // 详情弹窗内编辑速记/待办后，不依赖文件监听，直接刷新一次。
    const onLocalRefresh = () => schedule(80);
    const onVisible = () => {
      if (dirty && document.visibilityState === "visible") {
        dirty = false;
        void refresh();
      }
    };
    window.addEventListener("logtrace:refresh", onLocalRefresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("logtrace:refresh", onLocalRefresh);
      document.removeEventListener("visibilitychange", onVisible);
      unlisten.then((fn) => fn());
      unlistenChat.then((fn) => fn());
    };
  }, [refresh]);

  // 第二次启动被单实例插件拦截时，已有窗口会被聚焦，并给用户一个明确提示。
  useEffect(() => {
    const unlisten = listen<[string[], string]>("second-instance", () => {
      notify("ok", "Log Trace 已在运行，已切换到当前窗口");
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [notify]);

  // 收到提醒时是否播放提示音，跟随设置里的开关（默认开启）。
  const soundEnabled = snapshot?.config.notificationSound !== false;

  // TTS 朗读开关与语速跟随设置；关闭时立即停止正在进行的朗读。
  const ttsEnabled = snapshot?.config.ttsEnabled === true;
  const ttsRate = snapshot?.config.ttsRate ?? 1;
  useEffect(() => {
    configureSpeech(ttsEnabled, ttsRate);
  }, [ttsEnabled, ttsRate]);

  useEffect(() => {
    const unlisten = listen<{ id: string; project: string; content: string }>(
      "todo-supervised-done",
      (event) => {
        if (soundEnabled) playChime();
        notify("ok", `AI 监督完成：${event.payload.project} · ${event.payload.content}`);
        refresh();
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [notify, refresh, soundEnabled]);

  useEffect(() => {
    const unlisten = listen<{ id: string; project: string; content: string }>(
      "todo-done",
      (event) => {
        if (soundEnabled) playChime();
        notify("ok", `待办完成：${event.payload.project} · ${event.payload.content}`);
        refresh();
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [notify, refresh, soundEnabled]);

  const openNotification = useCallback(
    (item: AppNotification) => {
      const url = item.url || "";
      if (url.startsWith("/chat")) {
        const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
        const params = new URLSearchParams(query);
        const sessionId = params.get("sessionId") || item.sessionId || "";
        const agentId = params.get("agentId") || item.agentId || "";
        if (sessionId) {
          openWorkspaceFromDock({ id: sessionId, agentId });
          return;
        }
      }
      if (url.startsWith("/todos")) setPage("todos");
      else if (url.startsWith("/usage")) setPage("usage");
      else if (url.startsWith("/inbox")) setPage("overview");
      else if (url.startsWith("/skills")) setPage("skills");
      else if (url.startsWith("/projects")) setPage("projects");
      else if (item.sessionId) openWorkspaceFromDock({ id: item.sessionId, agentId: item.agentId || "" });
    },
    [openWorkspaceFromDock],
  );

  useEffect(() => {
    const unlisten = listen<AppNotification>("app-notification", (event) => {
      // 待办类通知已有独立的 todo-done / todo-supervised-done 应用内提示；
      // 这里只补 Agent 对话结束/失败的即时消息，所有通知都刷新一次快照。
      if (event.payload.kind.startsWith("chat_")) {
        const payload = event.payload;
        if (soundEnabled) playChime(payload.kind === "chat_failed");
        notify(
          payload.kind === "chat_failed" ? "error" : "ok",
          `${payload.title}：${payload.body}`,
          payload.sessionId
            ? {
                label: "查看",
                onClick: () => openNotification(payload),
              }
            : undefined,
        );
      }
      refresh();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [notify, refresh, openNotification, soundEnabled]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (snapshot?.projects.length) setQuickOpen({ kind: "quick_note" });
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
      setRegisterPath(picked);
    } catch (e) {
      notify("error", errText(e));
    }
  }, [notify]);

  const confirmRegister = useCallback(
    async (options: { installGuard: boolean; injectContract: boolean }) => {
      if (!registerPath) return;
      try {
        const project = await api.addProject(registerPath, options);
        markProjectOpened(project.id);
        notify("ok", `已登记项目 ${project.name}`);
        setSelectedProject(project.id);
        setRegisterPath(null);
        await refresh();
        setPage("projects");
      } catch (e) {
        notify("error", errText(e));
      }
    },
    [notify, refresh, registerPath],
  );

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

  const toggleSidebar = useCallback(() => {
    setSidebarHidden((current) => {
      localStorage.setItem("sidebar-hidden.v1", current ? "0" : "1");
      return !current;
    });
  }, []);

  const openProjectInProjects = useCallback((projectId: string) => {
    markProjectOpened(projectId);
    setSelectedProject(projectId);
    setFocusProjectId("");
    setPage("projects");
    window.setTimeout(() => setFocusProjectId(projectId), 0);
  }, []);

  const openProjectProgress = useCallback((projectId: string) => {
    markProjectOpened(projectId);
    setSelectedProject(projectId);
    setPage("progress");
  }, []);

  const renameProject = useCallback(
    async (project: ProjectView) => {
      const alias = await dialog.prompt({
        title: "项目显示名称",
        message: "只改界面显示，不改磁盘目录，也不会断开账本/待办关联。留空恢复文件夹名。",
        defaultValue: project.alias ?? "",
        placeholder: project.name,
        confirmText: "下一步",
        allowEmpty: true,
      });
      if (alias === null) return;
      const note = await dialog.prompt({
        title: "项目备注",
        message: "例如：客户、版本、用途。留空可清除。",
        defaultValue: project.note ?? "",
        placeholder: "这个项目是做什么的",
        confirmText: "保存",
        allowEmpty: true,
      });
      if (note === null) {
        // 备注弹窗被取消时仍保存已输入的显示名称，避免改名丢失
        try {
          await api.updateProjectLabel(project.id, alias.trim(), project.note ?? "");
          notify("ok", "项目显示名称已更新");
          await refresh();
        } catch (e) {
          notify("error", errText(e));
        }
        return;
      }
      try {
        await api.updateProjectLabel(project.id, alias.trim(), note.trim());
        notify("ok", "项目名称/备注已更新");
        await refresh();
      } catch (e) {
        notify("error", errText(e));
      }
    },
    [dialog, notify, refresh],
  );

  const deleteEntry = useCallback(
    async (id: string) => {
      const ok = await dialog.confirm({
        title: "删除账本记录",
        message: "删除这条账本记录？会先备份 ledger.jsonl，4 秒内可撤销。",
        confirmText: "删除",
        danger: true,
      });
      if (!ok) return;
      const previous = snapshot?.entries.find((entry) => entry.id === id);
      const index = snapshot?.entries.findIndex((entry) => entry.id === id) ?? -1;
      // 先从界面移除，再落盘同步；失败时放回原位。
      patchSnapshot((current) => ({
        ...current,
        entries: current.entries.filter((entry) => entry.id !== id),
      }));
      try {
        const removed = await api.deleteEntry(id);
        notify(
          "ok",
          "记录已删除",
          removed
            ? {
                label: "撤销",
                onClick: async () => {
                  patchSnapshot((current) => ({
                    ...current,
                    entries: current.entries.some((entry) => entry.id === removed.id)
                      ? current.entries
                      : [...current.entries, removed],
                  }));
                  try {
                    await api.restoreEntry(removed);
                    notify("ok", "已恢复");
                    void refresh();
                  } catch (e) {
                    void refresh();
                    notify("error", errText(e));
                  }
                },
              }
            : undefined,
        );
        void refresh();
      } catch (e) {
        if (previous) {
          patchSnapshot((current) => {
            if (current.entries.some((entry) => entry.id === previous.id)) return current;
            const next = [...current.entries];
            next.splice(Math.max(0, Math.min(index, next.length)), 0, previous);
            return { ...current, entries: next };
          });
        }
        notify("error", errText(e));
      }
    },
    [dialog, notify, refresh, snapshot?.entries, patchSnapshot],
  );

  const removeProjectFlow = useCallback(
    async (project: ProjectView) => {
      const ok = await dialog.confirm({
        title: "移除项目面板",
        message:
          `从 Log Trace 移除「${project.alias || project.name}」？\n\n` +
          "只移除登记和面板，不删除磁盘文件；会同步移除注入的契约段落和人设规则文件；账本历史会先备份再清理。",
        confirmText: "移除面板",
      });
      if (!ok) return;
      // 先在界面上移除，再后台清理契约与账本；失败时放回卡片。
      patchSnapshot((current) => ({
        ...current,
        projects: current.projects.filter((item) => item.id !== project.id),
      }));
      notify("ok", "已移除项目面板，磁盘文件未改动");
      try {
        await api.removeProject(project.id);
        void refresh();
      } catch (e) {
        patchSnapshot((current) => ({
          ...current,
          projects: current.projects.some((item) => item.id === project.id)
            ? current.projects
            : [project, ...current.projects],
        }));
        notify("error", errText(e));
      }
    },
    [dialog, notify, refresh, patchSnapshot],
  );

  if (!snapshot) {
    return (
      <div className="loading-screen">
        <div className="loading-brand">
          <div className="loading-mark" aria-hidden>
            <i />
            <i />
            <i />
          </div>
          <div className="loading-word">Log Trace</div>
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
          <>
            <div className="loading-track" aria-hidden>
              <i />
            </div>
            <span className="loading-hint">正在读取本地账本…</span>
          </>
        )}
      </div>
    );
  }

  const gitCount = snapshot.projects.filter((p) => p.isGit).length;
  const guardCount = snapshot.projects.filter((p) => p.guardInstalled).length;
  const meta =
    page === "projects"
      ? {
          title: PAGE_META.projects.title,
          subtitle: `${snapshot.stats.totalProjects} 个项目 · ${guardCount} 个守卫 · ${gitCount} 个 Git 仓库`,
        }
      : page === "personas" && personaStats
        ? {
            title: PAGE_META.personas.title,
            subtitle: (
              <>
                <span className="chip accent">{personaStats.pools} 个人设池</span>
                <span className="chip info">{personaStats.personas} 份人设</span>
              </>
            ),
          }
        : page === "skills" && skillStats
          ? {
              title: PAGE_META.skills.title,
              subtitle: (
                <>
                  <span className="chip accent">{skillStats.skills} 个技能</span>
                  <span className="chip info">{skillStats.assignments} 次分配</span>
                </>
              ),
            }
          : PAGE_META[page];

  return (
    <div className={`app-shell${sidebarHidden ? " sidebar-hidden" : ""}`}>
      <Sidebar page={page} snapshot={snapshot} onNavigate={setPage} />
      <div className="main">
        <TopBar
          title={meta.title}
          subtitle={meta.subtitle}
          refreshing={refreshing}
          onRefresh={refresh}
          onQuickCapture={() => setQuickOpen({ kind: "quick_note" })}
          captureDisabled={snapshot.projects.length === 0}
          sidebarHidden={sidebarHidden}
          onToggleSidebar={toggleSidebar}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenAssistant={() => setPage("assistant")}
          onOpenPhoneConnect={() => setPhoneConnectOpen(true)}
          onNotify={notify}
          dataDir={snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, "")}
          notifications={snapshot.notifications ?? []}
          onOpenNotification={openNotification}
        />
        <div
          className={`content${page === "assistant" ? " content-fixed" : ""}${
            page === "progress" ? " content-progress" : ""
          }${
            page === "skills" ||
            page === "agents" ||
            page === "settings" ||
            page === "usage" ||
            page === "overview"
              ? " content-page"
              : ""
          }${page === "usage" ? " content-usage" : ""}${
            page === "overview" ? " content-overview" : ""
          }`}
        >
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
              onSelectProject={setSelectedProject}
              onDeleteEntry={deleteEntry}
              onOpenPath={openPath}
              onRemoveProject={removeProjectFlow}
              onAddTodo={(projectId) => setQuickOpen({ kind: "todo", projectId })}
              onRefresh={refresh}
              onNotify={notify}
              onOpenProject={openProjectInProjects}
              onRenameProject={renameProject}
            />
          )}
          {page === "progress" && (
            <Progress
              snapshot={snapshot}
              selectedProjectId={selectedProject}
              onSelectProject={(id) => {
                markProjectOpened(id);
                setSelectedProject(id);
              }}
              onOpenPath={openPath}
              notify={notify}
            />
          )}
          {page === "todos" && (
            <Todos
              snapshot={snapshot}
              refresh={refresh}
              notify={notify}
              onQuickCapture={() => setQuickOpen({ kind: "todo" })}
            />
          )}
          {page === "approvals" && (
            <Approvals snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
          {page === "agents" && (
            <Agents
              snapshot={snapshot}
              refresh={refresh}
              notify={notify}
              onOpenWorkspace={openWorkspaceFromDock}
            />
          )}
          {page === "personas" && (
            <Personas
              snapshot={snapshot}
              notify={notify}
              onRefresh={refresh}
              initialView="personas"
              onStats={setPersonaStats}
            />
          )}
          {page === "skills" && (
            <Personas
              snapshot={snapshot}
              notify={notify}
              onRefresh={refresh}
              initialView="skills"
              onSkillStats={setSkillStats}
            />
          )}
          {page === "assistant" && (
            <Assistant
              snapshot={snapshot}
              notify={notify}
              onOpenSettings={() => setPage("settings")}
              onRefresh={refresh}
            />
          )}
          {page === "usage" && (
            <Usage
              snapshot={snapshot}
              onOpenPath={openPath}
              notify={notify}
              refresh={refresh}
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
              onAddTodo={(projectId) => setQuickOpen({ kind: "todo", projectId })}
              onOpenProgress={openProjectProgress}
              onRenameProject={renameProject}
              focusProjectId={focusProjectId}
              patchSnapshot={patchSnapshot}
            />
          )}
          {page === "settings" && (
            <Settings snapshot={snapshot} refresh={refresh} notify={notify} />
          )}
        </div>
      </div>

      <WorkspaceDock
        page={page}
        snapshot={snapshot}
        onNavigate={setPage}
        onOpenWorkspace={openWorkspaceFromDock}
        workspaceUnread={workspaceUnread}
      />

      {snapshot ? (
        <Workspace
          open={workspaceOpen}
          snapshot={snapshot}
          notify={notify}
          focusSession={workspaceFocus}
          autoNewTab={workspaceNewTab}
          onClose={() => {
            setWorkspaceOpen(false);
            setWorkspaceFocus(null);
            setWorkspaceNewTab(false);
          }}
        />
      ) : null}

      {searchOpen && snapshot ? (
        <GlobalSearch
          snapshot={snapshot}
          onClose={() => setSearchOpen(false)}
          onOpenProject={(projectId) => {
            setSearchOpen(false);
            if (projectId) {
              openProjectInProjects(projectId);
            } else {
              setPage("projects");
            }
          }}
          onOpenTodo={(hit) => {
            setSearchOpen(false);
            const todo = snapshot.todos.find((item) => item.id === hit.todoId);
            if (todo) {
              window.dispatchEvent(
                new CustomEvent("logtrace:open-detail", {
                  detail: {
                    title: "待办详情",
                    text: todo.content,
                    kind: "todo",
                    id: todo.id,
                  },
                }),
              );
              return;
            }
            setPage("todos");
          }}
          onOpenEntry={(hit) => {
            setSearchOpen(false);
            const entry = snapshot.entries.find((item) => item.id === hit.entryId);
            if (entry) {
              window.dispatchEvent(
                new CustomEvent("logtrace:open-detail", {
                  detail: {
                    title: "账本详情",
                    text: entry.summary || entry.message || entry.content || "无摘要",
                  },
                }),
              );
              return;
            }
            setPage("overview");
          }}
          onOpenSession={(hit) => {
            setSearchOpen(false);
            setWorkspaceFocus({ id: hit.sessionId, agentId: hit.agentId });
            setWorkspaceOpen(true);
          }}
        />
      ) : null}

      {quickOpen && (
        <QuickCapture
          snapshot={snapshot}
          initialKind={quickOpen.kind}
          initialProjectId={quickOpen.projectId}
          onClose={() => setQuickOpen(null)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {phoneConnectOpen && snapshot ? (
        <PhoneConnectModal
          snapshot={snapshot}
          onClose={() => setPhoneConnectOpen(false)}
          onChanged={refresh}
          notify={notify}
        />
      ) : null}
      {discoveryOpen && (
        <DiscoveryModal
          snapshot={snapshot}
          onClose={() => setDiscoveryOpen(false)}
          onDone={refresh}
          notify={notify}
        />
      )}
      {registerPath && (
        <RegisterProjectModal
          path={registerPath}
          onClose={() => setRegisterPath(null)}
          onConfirm={confirmRegister}
        />
      )}
      <ScrollJump />
      <TruncationDetailHost />
      <Toasts items={toasts} onClose={(id) => setToasts((list) => list.filter((t) => t.id !== id))} />
    </div>
  );
}
