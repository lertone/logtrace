import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight,
  ChevronDown,
  CircleHelp,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  LogIn,
  PackagePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import type {
  AgentSession,
  ChatPermissionRequest,
  ChatSearchHit,
  ChatSessionMeta,
  CliCatalogItem,
  CliInstallProgress,
  Snapshot,
} from "../lib/types";
import { api, errText } from "../lib/api";
import { copyText } from "../lib/format";
import { AgentIcon } from "../components/AgentIcon";
import { SessionChat, migrateDraftSessionControls } from "../components/SessionChat";
import {
  WORKSPACE_ALIAS_KEY as ALIAS_KEY,
  WORKSPACE_SEEN_KEY as SEEN_KEY,
  readWorkspaceHidden,
  readWorkspaceSeen,
  sessionKey,
  sessionMetaKey,
} from "../lib/workspace-prefs";
import { CHAT_AGENTS, CHAT_AGENT_IDS } from "../lib/chatAgents";

/** 工作台只负责 CLI 会话，检测页里的豆包、Trae 等图形 Agent 不进任务栏。 */
const CLI_AGENTS = CHAT_AGENT_IDS;
/** 已打开的终端标签页：刷新或重开工作台后仍保留。 */
const WORKSPACE_TABS_KEY = "workspace-tabs.v1";

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) || "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 本地偏好写不进去不影响对话。
  }
}

function readStoredTabs(): { tabs: AgentSession[]; active: string } {
  const raw = readJson<{ tabs?: unknown; active?: unknown }>(WORKSPACE_TABS_KEY, {});
  const tabs = Array.isArray(raw.tabs)
    ? (raw.tabs as AgentSession[]).filter(
        (tab) =>
          tab &&
          typeof tab.agentId === "string" &&
          typeof tab.id === "string" &&
          tab.id &&
          !tab.id.startsWith("draft-"),
      )
    : [];
  return {
    tabs,
    active: typeof raw.active === "string" ? raw.active : "",
  };
}

/** CLI 自动生成的会话名是一串 ISO 时间，显示成简短的中文时间。 */
function prettyTitle(title: string) {
  const match = /^New session - (\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(title);
  if (!match) return title;
  return `新会话 · ${match[1].slice(5)} ${match[2]}:${match[3]}`;
}

function ago(iso: string) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const diff = Math.max(0, Date.now() - at);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

function authText(item?: CliCatalogItem | null): string {
  if (!item) return "";
  if (!item.installed) return "未安装";
  if (item.authState === "logged_in") return item.authDetail || "已登录";
  if (item.authState === "logged_out") return item.authDetail || "未登录";
  return item.authDetail || "登录状态未知";
}

function authBadgeLabel(item: CliCatalogItem): string {
  if (item.authState === "logged_in") return "已登录";
  if (item.authState === "logged_out") return "未登录";
  return "状态未知";
}

function samePath(a: string, b: string) {
  const norm = (value: string) => value.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  return Boolean(a.trim() && b.trim() && norm(a) === norm(b));
}

/**
 * 终端风格的 Agent 工作台：
 * 顶部像 Windows Terminal 一样用标签页管理多个 CLI 会话，
 * 左侧保留会话列表，右侧直接续聊；新建标签不强制绑定项目文件夹。
 */
export function Workspace({
  open,
  snapshot,
  notify,
  onClose,
  focusSession,
  autoNewTab = false,
}: {
  open: boolean;
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onClose: () => void;
  /** 从搜索或左下角列表跳进来时直接打开的目标会话。 */
  focusSession?: { id: string; agentId: string } | null;
  /** 左下角「+ 新建对话」进入时直接弹出选择 CLI 的面板。 */
  autoNewTab?: boolean;
}) {
  const stored = useMemo(() => readStoredTabs(), []);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [tabs, setTabs] = useState<AgentSession[]>(stored.tabs);
  const [activeKey, setActiveKey] = useState(stored.active);
  const [query, setQuery] = useState("");
  const [seen, setSeen] = useState<Record<string, string>>(() => readWorkspaceSeen());
  // 改名/删除以服务端共享元数据为准；旧本地别名与隐藏列表只做一次性兼容兜底。
  const [meta, setMeta] = useState<Record<string, ChatSessionMeta>>(
    () => snapshot.chatSessionMeta ?? {},
  );
  const legacyAlias = useMemo(() => readJson<Record<string, string>>(ALIAS_KEY, {}), []);
  const legacyHidden = useMemo(() => readWorkspaceHidden(), []);
  const [railCollapsed, setRailCollapsed] = useState(
    () => localStorage.getItem("workspace-rail-collapsed.v1") === "1",
  );
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  /** 顶部标签栏右侧弹出的面板：新建标签（选 CLI）或已打开标签列表。 */
  const [tabMenu, setTabMenu] = useState<"new" | "list" | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalog, setCatalog] = useState<CliCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState<"all" | "installed" | "available">("all");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [installing, setInstalling] = useState<Record<string, boolean>>({});
  const [installLog, setInstallLog] = useState<Record<string, string>>({});
  const [homeDir, setHomeDir] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  const refreshCatalog = useCallback(async (force = false) => {
    setCatalogLoading(true);
    try {
      const list = await api.cliCatalog(force);
      const items = Array.isArray(list) ? list : [];
      setCatalog(items);
      return items;
    } catch {
      // 浏览器 E2E / 旧后端没有该命令时退回空列表。
      return [] as CliCatalogItem[];
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    api
      .homeDir()
      .then((dir) => setHomeDir(dir || ""))
      .catch(() => {});
  }, []);

  // 已打开的标签页写回本地：下次打开工作台还在，像终端一样接着用。
  useEffect(() => {
    writeJson(WORKSPACE_TABS_KEY, {
      tabs: tabs.filter((tab) => !tab.id.startsWith("draft-")),
      active: activeKey,
    });
  }, [tabs, activeKey]);

  const installedCatalog = useMemo(
    () => catalog.filter((item) => item.installed),
    [catalog],
  );
  const loggedOutCount = useMemo(
    () => installedCatalog.filter((item) => item.authState === "logged_out").length,
    [installedCatalog],
  );
  // 登录状态默认收起：只在顶部留一行摘要，避免每次打开都被一整排「登录」吓到。
  const [authStripOpen, setAuthStripOpen] = useState(false);

  const agentOptions = useMemo(
    () =>
      CHAT_AGENTS.map((agent) => {
        const item = catalog.find((entry) => entry.id === agent.id);
        return {
          id: agent.id,
          label: item?.name ?? agent.label,
          installed: item ? item.installed : true,
        };
      }).sort((a, b) => Number(b.installed) - Number(a.installed)),
    [catalog],
  );
  const installedAgents = useMemo(
    () => agentOptions.filter((agent) => agent.installed),
    [agentOptions],
  );

  const visibleCatalog = useMemo(() => {
    const keyword = catalogQuery.trim().toLowerCase();
    return catalog
      .filter((item) => {
        if (catalogFilter === "installed" && !item.installed) return false;
        if (catalogFilter === "available" && item.installed) return false;
        if (
          keyword &&
          !`${item.name} ${item.vendor} ${item.description} ${item.id}`
            .toLowerCase()
            .includes(keyword)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.installed) - Number(a.installed));
  }, [catalog, catalogFilter, catalogQuery]);

  const installAgent = async (item: CliCatalogItem) => {
    setInstalling((prev) => ({ ...prev, [item.id]: true }));
    setInstallLog((prev) => ({
      ...prev,
      [item.id]: `准备安装 ${item.installPackage ?? item.name}…`,
    }));
    try {
      const updated = await api.installCliAgent(item.id);
      setCatalog((prev) => prev.map((entry) => (entry.id === item.id ? updated : entry)));
      if (updated.installed) {
        notify("ok", `${item.name} 已安装，可以直接新建对话`);
      } else {
        notify("info", `${item.name} 安装完成，但还没检测到命令，可点刷新重试`);
      }
      void load(true);
    } catch (e) {
      notify("error", errText(e));
      setInstallLog((prev) => ({ ...prev, [item.id]: errText(e) }));
    } finally {
      setInstalling((prev) => ({ ...prev, [item.id]: false }));
    }
  };

  const startChatWith = (item: CliCatalogItem) => {
    if (!item.installed) {
      notify("info", `${item.name} 尚未安装，请先一键安装`);
      return;
    }
    setCatalogOpen(false);
    createTab(item.id, item.name);
  };

  /** 打开系统终端完成登录；不在应用内嵌终端，登录态交给 CLI 自己保存。 */
  const loginAgent = async (item: CliCatalogItem) => {
    try {
      const command = await api.loginCliAgent(item.id);
      notify("info", `已在终端执行 ${command}，按提示完成登录后点「重新检测」`);
      setInstallLog((prev) => ({ ...prev, [item.id]: `已打开终端：${command}` }));
    } catch (e) {
      notify("error", errText(e));
    }
  };

  /** 复制登录命令，方便用户自己粘贴到已有终端里。 */
  const copyLoginCommand = async (item: CliCatalogItem) => {
    const command = item.loginCommand || item.path || item.id;
    const ok = await copyText(command);
    notify(ok ? "ok" : "error", ok ? `已复制：${command}` : "复制失败");
  };

  const reconcileTabs = useCallback((list: AgentSession[]) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.id.startsWith("draft-")) return tab;
        const fresh = list.find((s) => s.id === tab.id && s.agentId === tab.agentId);
        return fresh ? { ...tab, ...fresh } : tab;
      }),
    );
  }, []);

  const load = useCallback(
    async (fresh = false) => {
      setLoading(true);
      try {
        const list = await api.scanSessions(fresh);
        const cli = list.filter((session) => CLI_AGENTS.has(session.agentId));
        // 其它会话整体以最新扫描为准；草稿只存在标签页里，不混进扫描结果。
        setSessions(cli);
        reconcileTabs(cli);
        return cli;
      } catch (e) {
        notify("error", errText(e));
        return [];
      } finally {
        setLoading(false);
      }
    },
    [notify, reconcileTabs],
  );

  /** 只有用户点「重新检测」才探测 CLI 与外部 ACP 会话；打开工作台走缓存。 */
  const recheckCli = async () => {
    await refreshCatalog(true);
    try {
      await api.refreshAcpSessions();
    } catch {
      // 旧后端没有该命令时忽略，刷新会话列表即可。
    }
    await load(true);
  };

  const openTab = useCallback((session: AgentSession) => {
    const key = sessionKey(session);
    setTabs((prev) =>
      prev.some((tab) => sessionKey(tab) === key) ? prev : [...prev, session],
    );
    setActiveKey(key);
    if (session.id && !session.id.startsWith("draft-")) {
      setSeen((prev) => {
        const next = { ...prev, [key]: session.updatedAt || "" };
        writeJson(SEEN_KEY, next);
        return next;
      });
    }
  }, []);

  const activateTab = useCallback((session: AgentSession) => {
    setActiveKey(sessionKey(session));
    setTabMenu(null);
    if (session.id && !session.id.startsWith("draft-")) {
      setSeen((prev) => {
        const next = { ...prev, [sessionKey(session)]: session.updatedAt || "" };
        writeJson(SEEN_KEY, next);
        return next;
      });
    }
  }, []);

  const closeTab = useCallback((session: AgentSession) => {
    const key = sessionKey(session);
    const list = tabsRef.current;
    const index = list.findIndex((tab) => sessionKey(tab) === key);
    if (index < 0) return;
    const next = list.filter((tab) => sessionKey(tab) !== key);
    setTabs(next);
    if (activeKeyRef.current === key) {
      const fallback = next[Math.min(index, next.length - 1)] ?? null;
      setActiveKey(fallback ? sessionKey(fallback) : "");
    }
  }, []);

  /** 新建标签页：不选项目，直接在用户主目录起一个普通 CLI 对话。 */
  const createTab = useCallback(
    (agentId: string, labelOverride?: string) => {
      const option = agentOptions.find((item) => item.id === agentId) ?? agentOptions[0];
      const label = labelOverride ?? option?.label ?? agentId;
      if (option && !option.installed) {
        notify("info", `${option.label} 还没有安装，已在「发现 CLI」里打开安装入口`);
        setTabMenu(null);
        setCatalogOpen(true);
        return;
      }
      const draft: AgentSession = {
        id: `draft-${Date.now()}`,
        agentId,
        agent: label,
        title: "新对话",
        project: "",
        cwd: homeDir,
        updatedAt: new Date().toISOString(),
        messageCount: 0,
        source: "",
        tokens: 0,
      };
      setTabs((prev) => [...prev, draft]);
      setActiveKey(sessionKey(draft));
      setTabMenu(null);
    },
    [agentOptions, homeDir, notify],
  );

  useEffect(() => {
    if (!open) return;
    // 终端式快捷键：Ctrl+K 搜索，Ctrl+T / Ctrl+N 新建标签，Ctrl+W 关标签，Ctrl+Tab 切换。
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (mod && (key === "n" || key === "t")) {
        event.preventDefault();
        setTabMenu("new");
        return;
      }
      if (mod && key === "w") {
        const current = tabsRef.current.find((tab) => sessionKey(tab) === activeKeyRef.current);
        if (current) {
          event.preventDefault();
          closeTab(current);
        }
        return;
      }
      if (event.ctrlKey && event.key === "Tab") {
        const list = tabsRef.current;
        if (list.length > 1) {
          event.preventDefault();
          const index = list.findIndex((tab) => sessionKey(tab) === activeKeyRef.current);
          const step = event.shiftKey ? -1 : 1;
          const next = list[(index + step + list.length) % list.length];
          if (next) activateTab(next);
        }
        return;
      }
      if (mod && /^[1-9]$/.test(event.key)) {
        const target = tabsRef.current[Number(event.key) - 1];
        if (target) {
          event.preventDefault();
          activateTab(target);
        }
        return;
      }
      if (event.key === "Escape") {
        if (catalogOpen) setCatalogOpen(false);
        else if (tabMenu) setTabMenu(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, catalogOpen, tabMenu, onClose, closeTab, activateTab]);

  useEffect(() => {
    // 打开时强制重扫一次：刚跑完的会话不用等 30 秒缓存。
    if (open) {
      void load(true);
      void refreshCatalog();
    }
  }, [open, load, refreshCatalog]);

  // 从搜索或左下角列表带会话进来：已经开着就切过去，没开就加一个标签。
  const focusHandled = useRef("");
  const focusRetried = useRef("");
  useEffect(() => {
    if (!open || !focusSession) {
      focusHandled.current = "";
      focusRetried.current = "";
      return;
    }
    const key = `${focusSession.agentId}:${focusSession.id}`;
    if (focusHandled.current === key) return;
    const match =
      sessions.find(
        (session) =>
          session.id === focusSession.id && session.agentId === focusSession.agentId,
      ) ?? tabs.find((tab) => tab.id === focusSession.id && tab.agentId === focusSession.agentId);
    if (match) {
      focusHandled.current = key;
      openTab(match);
      return;
    }
    // 通知/搜索带进来的会话可能刚生成、还不在本地缓存里：强制重扫一次再匹配。
    if (focusRetried.current !== key) {
      focusRetried.current = key;
      void load(true);
    }
  }, [open, focusSession, sessions, tabs, openTab, load]);

  // 从「+ 新建对话」进来时直接弹出选择 CLI 的面板。
  const autoNewRef = useRef(false);
  useEffect(() => {
    if (!open) {
      autoNewRef.current = false;
      return;
    }
    if (autoNewTab && !autoNewRef.current) {
      autoNewRef.current = true;
      setTabMenu("new");
    }
  }, [open, autoNewTab]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<CliInstallProgress>("cli-install-progress", (event) => {
      if (!alive) return;
      const { id, message } = event.payload;
      setInstallLog((prev) => ({ ...prev, [id]: message }));
    }).then((un) => {
      if (alive) unlisten = un;
      else un();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // 任一端开始/结束回复时刷新任务栏：手机新建的会话会出现在这里，
  // 消息数、排序和标题也跟着更新，不再需要手动点刷新。
  const runKey = (snapshot.chatRuns ?? [])
    .map((run) => run.runId)
    .sort()
    .join(",");
  const lastRunKeyRef = useRef("");
  useEffect(() => {
    if (!open) return;
    const previous = lastRunKeyRef.current;
    lastRunKeyRef.current = runKey;
    if (previous === runKey) return;
    const ending = Boolean(previous) && !runKey;
    const timer = window.setTimeout(
      () => {
        void load(ending);
      },
      ending ? 450 : 160,
    );
    return () => window.clearTimeout(timer);
  }, [open, runKey, load]);

  const runningKeys = useMemo(
    () => new Set((snapshot.chatRuns ?? []).map((run) => `${run.agentId}:${run.sessionId}`)),
    [snapshot.chatRuns],
  );
  // 等用户确认的会话：列表和标签页上都要能一眼看出来。
  const [waitingKeys, setWaitingKeys] = useState<Record<string, true>>({});
  useEffect(() => {
    const unlistens: (() => void)[] = [];
    let cancelled = false;
    void listen<ChatPermissionRequest>("chat-permission", (event) => {
      const { agentId, sessionId } = event.payload;
      setWaitingKeys((prev) => ({ ...prev, [`${agentId}:${sessionId}`]: true }));
    }).then((fn) => {
      if (cancelled) fn();
      else unlistens.push(fn);
    });
    void listen<{ permissionId: string }>("chat-permission-done", () => {
      // 审批结束后由下一次快照刷新归位；这里只清掉最明显的那个标记。
      setWaitingKeys({});
    }).then((fn) => {
      if (cancelled) fn();
      else unlistens.push(fn);
    });
    return () => {
      cancelled = true;
      unlistens.forEach((fn) => fn());
    };
  }, []);
  useEffect(() => {
    setMeta(snapshot.chatSessionMeta ?? {});
  }, [snapshot.chatSessionMeta]);

  const active = useMemo(
    () => tabs.find((tab) => sessionKey(tab) === activeKey) ?? null,
    [tabs, activeKey],
  );

  // 当前标签被另一端删除时，把它从标签栏移除并切到相邻标签。
  useEffect(() => {
    const dead = tabs.filter((tab) => {
      if (!tab.id || tab.id.startsWith("draft-")) return false;
      return Boolean(
        meta[sessionMetaKey(tab)]?.hidden || legacyHidden.includes(sessionKey(tab)),
      );
    });
    if (dead.length === 0) return;
    const deadKeys = dead.map(sessionKey);
    const list = tabsRef.current;
    const next = list.filter((tab) => !deadKeys.includes(sessionKey(tab)));
    setTabs(next);
    if (deadKeys.includes(activeKeyRef.current)) {
      const index = list.findIndex((tab) => sessionKey(tab) === activeKeyRef.current);
      const fallback = next[Math.min(index, next.length - 1)] ?? null;
      setActiveKey(fallback ? sessionKey(fallback) : "");
    }
  }, [meta, legacyHidden]);

  // 标签栏永远指向一个存在的标签；全部关掉时回到欢迎页。
  useEffect(() => {
    if (!open) return;
    if (activeKey && tabs.some((tab) => sessionKey(tab) === activeKey)) return;
    setActiveKey(tabs[0] ? sessionKey(tabs[0]) : "");
  }, [open, tabs, activeKey]);

  // 开了很多标签后，切换时把当前标签滚进可视区。
  useEffect(() => {
    if (!open || !activeKey) return;
    const el = document.querySelector(
      `.ws-tab[data-tab-key="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(activeKey) : activeKey}"]`,
    );
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, activeKey, tabs.length]);

  const sameSession = (a: AgentSession | null, b: AgentSession) =>
    Boolean(a && a.agentId === b.agentId && a.id === b.id);
  const metaOf = (session: AgentSession) => meta[sessionMetaKey(session)];
  const titleOf = (session: AgentSession) =>
    metaOf(session)?.alias?.trim() ||
    legacyAlias[sessionKey(session)] ||
    prettyTitle(session.title);
  const isUnread = (session: AgentSession) =>
    Boolean(
      session.id &&
        session.updatedAt &&
        (seen[sessionKey(session)] ?? "") < session.updatedAt,
    );
  const isHidden = (session: AgentSession) =>
    Boolean(metaOf(session)?.hidden || legacyHidden.includes(sessionKey(session)));
  const groupOf = (session: AgentSession) => {
    if (homeDir && samePath(session.cwd, homeDir)) return "通用对话";
    return session.project?.trim() || "通用对话";
  };

  const list = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const drafts = tabs.filter((tab) => tab.id.startsWith("draft-"));
    const merged = [
      ...drafts,
      ...sessions.filter(
        (session) =>
          !drafts.some((draft) => draft.id === session.id && draft.agentId === session.agentId),
      ),
    ];
    return merged
      .filter((session) => CLI_AGENTS.has(session.agentId))
      .filter((session) => !isHidden(session))
      .filter(
        (session) =>
          session.id.startsWith("draft-") || session.messageCount > 0 || session.source,
      )
      .filter(
        (session) =>
          !keyword ||
          `${titleOf(session)} ${session.project} ${session.agent} ${session.cwd}`
            .toLowerCase()
            .includes(keyword),
      )
      .sort((a, b) => {
        if (a.id.startsWith("draft-") && !b.id.startsWith("draft-")) return -1;
        if (!a.id.startsWith("draft-") && b.id.startsWith("draft-")) return 1;
        return (b.updatedAt || "").localeCompare(a.updatedAt || "");
      });
  }, [sessions, tabs, meta, legacyHidden, legacyAlias, query, homeDir]);

  // 左侧会话列表按所属项目分组；主目录下的普通对话统一归到「通用对话」。
  const grouped = useMemo(() => {
    const groups = new Map<string, AgentSession[]>();
    for (const session of list) {
      const project = groupOf(session);
      const bucket = groups.get(project);
      if (bucket) bucket.push(session);
      else groups.set(project, [session]);
    }
    return Array.from(groups.entries()).map(([project, items]) => ({ project, items }));
  }, [list, homeDir]);

  // 标题/项目搜不到时，再搜会话正文（后端本机索引，不外发）。
  const [hits, setHits] = useState<ChatSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const keyword = query.trim();
    if (keyword.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .searchChatText(keyword, 20)
        .then((result) => {
          if (alive) setHits(result);
        })
        .catch(() => {
          if (alive) setHits([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 280);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const openHit = (hit: ChatSearchHit) => {
    const session = sessions.find(
      (item) => item.agentId === hit.agentId && item.id === hit.sessionId,
    );
    if (session) {
      openTab(session);
      return;
    }
    // 索引里有、当前列表里没有（被隐藏或超出 150 个）：补一个占位会话直接打开。
    openTab({
      id: hit.sessionId,
      agentId: hit.agentId,
      agent: hit.agent,
      title: hit.title,
      project: hit.project,
      cwd: "",
      updatedAt: hit.updatedAt,
      messageCount: 0,
      source: "",
      tokens: 0,
    });
  };

  const startRename = (session: AgentSession) => {
    setRenaming(sessionKey(session));
    setRenameValue(titleOf(session));
  };

  const commitRename = async () => {
    if (!renaming) return;
    const target = sessions.find((session) => sessionKey(session) === renaming);
    const value = renameValue.trim();
    setRenaming(null);
    if (!target) return;
    try {
      const next = await api.setChatSessionMeta({
        agentId: target.agentId,
        sessionId: target.id,
        alias: value,
      });
      setMeta(next);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const hideSession = async (session: AgentSession) => {
    try {
      const next = await api.setChatSessionMeta({
        agentId: session.agentId,
        sessionId: session.id,
        hidden: true,
      });
      setMeta(next);
      closeTab(session);
      notify("ok", "已删除对话，电脑和手机会同步移除");
    } catch (e) {
      notify("error", errText(e));
    }
  };

  /** 回复结束：强制重扫，并用真实会话替换草稿标签。 */
  const handleDone = async (sessionId: string, agentId?: string) => {
    const findReal = (list: AgentSession[]) =>
      (agentId
        ? list.find((session) => session.id === sessionId && session.agentId === agentId)
        : undefined) ?? list.find((session) => session.id === sessionId);
    if (!sessionId) {
      await load(true);
      return;
    }
    let real = findReal(await load(true));
    if (!real) {
      // CLI 落盘偶尔慢半拍：稍等再扫一次，别让草稿标签一直挂在标签栏上。
      await new Promise((resolve) => window.setTimeout(resolve, 900));
      real = findReal(await load(true));
    }
    if (!real) return;
    // 草稿阶段选过的模型标签迁到真实会话 id 下，替换草稿后按钮不闪回“模型”。
    try {
      const raw = JSON.parse(localStorage.getItem("chat-model-labels.v1") || "{}");
      const cached = raw?.[`${real.agentId}:`];
      if (cached) {
        raw[`${real.agentId}:${real.id}`] = cached;
        localStorage.setItem("chat-model-labels.v1", JSON.stringify(raw));
      }
    } catch {
      // 忽略本地缓存失败，仅影响标签初始显示。
    }
    migrateDraftSessionControls(real.agentId, real.id);
    const current = tabsRef.current;
    const draftKeys = current
      .filter(
        (tab) =>
          tab.id.startsWith("draft-") &&
          (tab.agentId === real.agentId || tab.id === real.id),
      )
      .map(sessionKey);
    const realKey = sessionKey(real);
    setTabs((prev) =>
      prev.map((tab) => {
        const key = sessionKey(tab);
        if (draftKeys.includes(key)) return real;
        if (key === realKey) return real;
        return tab;
      }),
    );
    setActiveKey((prev) => (draftKeys.includes(prev) ? realKey : prev));
    setSeen((prev) => {
      const next = { ...prev, [realKey]: real.updatedAt || "" };
      writeJson(SEEN_KEY, next);
      return next;
    });
  };

  /** 把当前会话的最后几轮整理成上下文，交给另一个 Agent 继续。 */
  const handover = async (session: AgentSession) => {
    const target = CHAT_AGENTS.find((item) => item.id !== session.agentId) ?? CHAT_AGENTS[0];
    try {
      const history = session.source
        ? await api.getSessionMessages(session.agentId, session.id, session.source, 12)
        : [];
      const digest = history
        .slice(-8)
        .map((message) => `${message.role === "user" ? "用户" : "助手"}：${message.text.slice(0, 400)}`)
        .join("\n\n");
      const text = `继续这个任务（上下文来自 ${session.agent}）：\n\n${digest}\n\n请先概括当前进度，再继续。`;
      const copied = await copyText(text);
      createTab(target.id, target.label);
      notify(
        copied ? "info" : "error",
        copied
          ? `已复制 ${target.label} 的交接上下文，在新标签里粘贴发送即可`
          : "已准备交接内容，但复制失败，请手动复制",
      );
    } catch (e) {
      notify("error", errText(e));
    }
  };

  if (!open) return null;

  return (
    <div className="workspace-root ws-term" role="dialog" aria-modal="true">
      <aside className={`workspace-list${railCollapsed ? " collapsed" : ""}`}>
        <header className="workspace-head">
          <strong>Agent 工作台</strong>
          <div className="workspace-head-actions">
            <button
              className="icon-btn rail-toggle"
              title={railCollapsed ? "展开任务栏" : "收起任务栏，让对话更宽"}
              aria-label={railCollapsed ? "展开任务栏" : "收起任务栏"}
              onClick={() => {
                setRailCollapsed((current) => {
                  localStorage.setItem("workspace-rail-collapsed.v1", current ? "0" : "1");
                  return !current;
                });
              }}
            >
              {railCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            </button>
            <button className="icon-btn" title="刷新会话" onClick={() => void load(true)}>
              {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
            </button>
            <button
              className="icon-btn"
              title="发现 / 安装 CLI Agent"
              aria-label="发现 / 安装 CLI Agent"
              onClick={() => setCatalogOpen(true)}
            >
              <PackagePlus size={14} />
            </button>
            <button
              className="icon-btn"
              title="新建标签页 (Ctrl+T)"
              aria-label="新建标签页"
              onClick={() => setTabMenu("new")}
            >
              <Plus size={15} />
            </button>
          </div>
        </header>

        {installedCatalog.length > 0 ? (
          <div className="workspace-auth-strip">
            <button
              type="button"
              className="workspace-auth-toggle"
              aria-expanded={authStripOpen}
              onClick={() => setAuthStripOpen((v) => !v)}
            >
              <span className="workspace-auth-title">
                已装 {installedCatalog.length} · 未登录 {loggedOutCount}
              </span>
              <ChevronDown size={12} className={authStripOpen ? "open" : ""} />
            </button>
            {loggedOutCount > 0 ? (
              <span className="workspace-auth-hint">点右侧「登录」可在系统终端完成授权</span>
            ) : null}
            {authStripOpen ? (
              <div className="workspace-auth-chips">
                {installedCatalog.map((item) => (
                  <button
                    key={item.id}
                    className={`workspace-auth-chip is-${item.authState}`}
                    title={`${item.name} · ${authText(item)}${
                      item.authState === "logged_out" ? "（点击登录）" : ""
                    }`}
                    aria-label={`${item.name}：${authText(item)}`}
                    onClick={() =>
                      item.authState === "logged_out"
                        ? void loginAgent(item)
                        : setCatalogOpen(true)
                    }
                  >
                    <AgentIcon id={item.id} name={item.name} size={18} />
                    <i className="workspace-auth-dot" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <label className="workspace-search">
          <Search size={13} />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索会话、项目或 Agent（Ctrl+K）"
          />
        </label>

        <div className="workspace-items">
          {list.length === 0 && hits.length === 0 ? (
            <p className="workspace-empty">还没有会话。点右上角 + 开一个标签页，或先在项目里跑一次 Agent。</p>
          ) : (
            grouped.map((group) => (
              <div key={group.project} className="workspace-group">
                <div className="workspace-group-title" title={group.project}>
                  <span>{group.project}</span>
                  <i>{group.items.length}</i>
                </div>
                {group.items.map((session) => (
                  <div
                    key={sessionKey(session)}
                    className={`workspace-item${sameSession(active, session) ? " active" : ""}`}
                    onClick={() => openTab(session)}
                  >
                    <AgentIcon id={session.agentId} name={session.agent} size={26} />
                    <div className="workspace-item-main">
                      <span className="workspace-item-title">
                        {isUnread(session) ? <i className="workspace-dot" /> : null}
                        {titleOf(session)}
                      </span>
                      <span className="workspace-item-sub">
                        {session.agent}
                        {waitingKeys[`${session.agentId}:${session.id}`] ? (
                          <span className="workspace-waiting"> · 等你确认</span>
                        ) : runningKeys.has(`${session.agentId}:${session.id}`) ? (
                          <span className="workspace-running"> · 回复中</span>
                        ) : null}
                        {session.messageCount > 0 ? ` · ${session.messageCount} 条消息` : ""} ·{" "}
                        {ago(session.updatedAt)}
                      </span>
                    </div>
                    <div className="workspace-item-actions">
                      <button
                        className="icon-btn"
                        title="重命名"
                        onClick={(event) => {
                          event.stopPropagation();
                          startRename(session);
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="icon-btn"
                        title="打开该会话的工作目录"
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!session.cwd) {
                            notify("error", "这个会话没有记录工作目录");
                            return;
                          }
                          void api
                            .openPath(session.cwd)
                            .catch((e) => notify("error", errText(e)));
                        }}
                      >
                        <FolderOpen size={12} />
                      </button>
                      <button
                        className="icon-btn"
                        title="转交给另一个 Agent"
                        onClick={(event) => {
                          event.stopPropagation();
                          void handover(session);
                        }}
                      >
                        <ArrowLeftRight size={12} />
                      </button>
                      {!session.id.startsWith("draft-") ? (
                        <button
                          className="icon-btn"
                          title="删除对话（电脑和手机列表同步移除，不删 CLI 原始会话）"
                          onClick={(event) => {
                            event.stopPropagation();
                            void hideSession(session);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      ) : null}
                    </div>
                    {renaming === sessionKey(session) ? (
                      <div className="workspace-rename" onClick={(event) => event.stopPropagation()}>
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(event) => setRenameValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") commitRename();
                            if (event.key === "Escape") setRenaming(null);
                          }}
                          onBlur={commitRename}
                        />
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ))
          )}

          {query.trim().length >= 2 ? (
            <div className="workspace-group">
              <div className="workspace-group-title">
                <span>对话正文命中</span>
                <i>{searching ? "…" : hits.length}</i>
              </div>
              {hits.map((hit) => (
                <div
                  key={`${hit.agentId}:${hit.sessionId}`}
                  className="workspace-item workspace-hit"
                  onClick={() => openHit(hit)}
                  title={hit.snippet}
                >
                  <AgentIcon id={hit.agentId} name={hit.agent} size={26} />
                  <div className="workspace-item-main">
                    <span className="workspace-item-title">{prettyTitle(hit.title)}</span>
                    <span className="workspace-item-sub">
                      {hit.agent} · {hit.project || "未归类"} · 命中 {hit.matches} 次
                    </span>
                    <span className="workspace-hit-snippet">{hit.snippet}</span>
                  </div>
                </div>
              ))}
              {!searching && hits.length === 0 ? (
                <p className="workspace-empty">正文里没有匹配的内容</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>

      <section className="workspace-main ws-main">
        <div className="ws-tabs">
          <div
            className="ws-tabs-scroll"
            role="tablist"
            aria-label="已打开的对话标签页"
            onWheel={(event) => {
              // 鼠标滚轮竖向滚动时横向翻标签，和浏览器/终端一样。
              const el = event.currentTarget;
              if (el.scrollWidth > el.clientWidth) el.scrollLeft += event.deltaY;
            }}
          >
            {tabs.map((tab) => {
              const key = sessionKey(tab);
              const isActive = key === activeKey;
              const running = runningKeys.has(key);
              const waiting = Boolean(waitingKeys[key]);
              const unread = !isActive && isUnread(tab);
              return (
                <div
                  key={key}
                  role="tab"
                  data-tab-key={key}
                  aria-selected={isActive}
                  tabIndex={0}
                  className={`ws-tab${isActive ? " is-active" : ""}${running ? " is-running" : ""}${
                    waiting ? " is-waiting" : ""
                  }`}
                  onClick={() => activateTab(tab)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      activateTab(tab);
                    }
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      closeTab(tab);
                    }
                  }}
                  title={`${titleOf(tab)} · ${tab.agent}`}
                >
                  <span className="ws-tab-icon">
                    <AgentIcon id={tab.agentId} name={tab.agent} size={15} />
                  </span>
                  <span className="ws-tab-title">{titleOf(tab)}</span>
                  {waiting ? (
                    <span className="ws-tab-wait" aria-label="等你确认" title="等你确认">
                      <CircleHelp size={14} />
                    </span>
                  ) : running ? (
                    <span className="ws-tab-run" aria-label="回复中" />
                  ) : unread ? (
                    <span className="ws-tab-unread" aria-label="有新消息" />
                  ) : null}
                  <button
                    type="button"
                    className="ws-tab-close"
                    aria-label="关闭标签页"
                    title="关闭标签页 (Ctrl+W)"
                    onClick={(event) => {
                      event.stopPropagation();
                      closeTab(tab);
                    }}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="ws-tab-tools">
            <button
              type="button"
              className={`ws-tab-tool${tabMenu === "new" ? " is-active" : ""}`}
              title="新建标签页 (Ctrl+T)"
              aria-label="新建标签页"
              onClick={() => setTabMenu((value) => (value === "new" ? null : "new"))}
            >
              <Plus size={16} />
            </button>
            <button
              type="button"
              className={`ws-tab-tool ws-tab-tool-caret${tabMenu === "list" ? " is-active" : ""}`}
              title="已打开的标签页"
              aria-label="已打开的标签页"
              onClick={() => setTabMenu((value) => (value === "list" ? null : "list"))}
            >
              <ChevronDown size={13} />
            </button>
            <button
              type="button"
              className="ws-tab-tool ws-tab-exit"
              title="退出工作台 (Esc)"
              aria-label="退出工作台"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {tabMenu ? (
          <>
            <div className="ws-pop-scrim" onClick={() => setTabMenu(null)} />
            {tabMenu === "new" ? (
              <div className="ws-newtab" role="dialog" aria-label="新建标签页">
                <div className="ws-newtab-head">
                  <strong>新建标签页</strong>
                  <span>选一个 CLI 直接开始，不用指定项目文件夹</span>
                </div>
                {installedAgents.length > 0 ? (
                  <div className="ws-newtab-grid">
                    {installedAgents.map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        className="ws-newtab-agent"
                        onClick={() => createTab(agent.id)}
                        title={`用 ${agent.label} 新建标签页`}
                      >
                        <AgentIcon id={agent.id} name={agent.label} size={22} />
                        <span>{agent.label}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="ws-newtab-empty">还没有检测到已安装的 CLI，先去「发现 CLI」安装一个。</p>
                )}
                <div className="ws-newtab-foot">
                  <span>
                    默认在 {homeDir || "用户主目录"} 开始，无需绑定项目
                  </span>
                  <button
                    type="button"
                    className="ws-link-btn"
                    onClick={() => {
                      setTabMenu(null);
                      setCatalogOpen(true);
                    }}
                  >
                    发现 / 安装 CLI
                  </button>
                </div>
              </div>
            ) : (
              <div className="ws-tabmenu" role="menu" aria-label="已打开的标签页">
                {tabs.length === 0 ? (
                  <p className="ws-newtab-empty">还没有打开的标签页。</p>
                ) : (
                  tabs.map((tab, index) => {
                    const key = sessionKey(tab);
                    const running = runningKeys.has(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        role="menuitem"
                        className={`ws-tabmenu-item${key === activeKey ? " is-active" : ""}`}
                        onClick={() => activateTab(tab)}
                      >
                        <AgentIcon id={tab.agentId} name={tab.agent} size={16} />
                        <span className="ws-tabmenu-title">{titleOf(tab)}</span>
                        {running ? <span className="ws-tab-run" aria-label="回复中" /> : null}
                        {index < 9 ? <kbd>Ctrl+{index + 1}</kbd> : null}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </>
        ) : null}

        <div className="ws-stage">
          {active ? (
            <SessionChat
              key={sessionKey(active)}
              session={active}
              displayTitle={titleOf(active)}
              inline
              terminal
              onClose={() => closeTab(active)}
              onDone={(sessionId, agentId) => void handleDone(sessionId, agentId ?? active.agentId)}
              notify={notify}
              runs={snapshot.chatRuns ?? []}
              chatRevision={snapshot.chatRevision}
            />
          ) : (
            <div className="ws-landing">
              <div className="ws-landing-inner">
                <div className="ws-landing-brand">
                  <span className="ws-logo ws-logo-xl" aria-hidden>
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <div>
                    <strong>Agent 终端</strong>
                    <span>
                      {homeDir || "用户主目录"} · 多标签 CLI 对话
                    </span>
                  </div>
                </div>
                <p className="ws-landing-hint">
                  <span className="ws-prompt-mark">❯</span> 选择一个 Agent 开新标签，或从左侧打开历史会话
                </p>
                {installedAgents.length > 0 ? (
                  <div className="ws-landing-agents">
                    {installedAgents.map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        className="ws-landing-agent"
                        onClick={() => createTab(agent.id)}
                      >
                        <AgentIcon id={agent.id} name={agent.label} size={30} />
                        <span>{agent.label}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="ws-newtab-empty">还没有检测到已安装的 CLI，点右上角「发现 CLI」安装。</p>
                )}
                <div className="ws-landing-keys">
                  <span><kbd>Ctrl+T</kbd> 新建标签</span>
                  <span><kbd>Ctrl+W</kbd> 关闭标签</span>
                  <span><kbd>Ctrl+Tab</kbd> 切换标签</span>
                  <span><kbd>Ctrl+K</kbd> 搜索会话</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {catalogOpen
        ? createPortal(
            <div className="cli-modal-backdrop" onClick={() => setCatalogOpen(false)}>
              <div
                className="cli-modal"
                role="dialog"
                aria-modal="true"
                aria-label="发现 CLI Agent"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="cli-modal-head">
                  <div className="cli-modal-title">
                    <strong>发现 CLI Agent</strong>
                    <span>
                      一键安装本机还没有的 Agent CLI；装好后就能在工作台里新建标签、续聊和同步手机端。点「重新检测」会短暂启动已安装 CLI 查询版本、登录状态与外部会话。
                    </span>
                  </div>
                  <div className="cli-modal-head-actions">
                    <button
                      className="icon-btn"
                      title="重新检测（会短暂启动已安装的 CLI 查询版本与登录状态）"
                      onClick={() => void recheckCli()}
                      disabled={catalogLoading}
                    >
                      {catalogLoading ? (
                        <Loader2 size={14} className="spin" />
                      ) : (
                        <RefreshCw size={14} />
                      )}
                    </button>
                    <button className="icon-btn" title="关闭" onClick={() => setCatalogOpen(false)}>
                      <X size={14} />
                    </button>
                  </div>
                </header>

                <div className="cli-modal-tools">
                  <label className="workspace-search">
                    <Search size={13} />
                    <input
                      value={catalogQuery}
                      onChange={(event) => setCatalogQuery(event.target.value)}
                      placeholder="搜索 Agent / 厂商 / 包名"
                    />
                  </label>
                  <div className="cli-filter">
                    {(
                      [
                        ["all", "全部"],
                        ["installed", "已安装"],
                        ["available", "可安装"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        className={`cli-filter-btn${catalogFilter === key ? " active" : ""}`}
                        onClick={() => setCatalogFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="cli-modal-list">
                  {visibleCatalog.map((item) => (
                    <div key={item.id} className={`cli-item${item.installed ? " is-installed" : ""}`}>
                      <AgentIcon id={item.id} name={item.name} size={30} />
                      <div className="cli-item-main">
                        <div className="cli-item-title">
                          <strong>{item.name}</strong>
                          <span className={`cli-badge${item.installed ? " ok" : ""}`}>
                            {item.installed
                              ? item.version
                                ? `已安装 · ${item.version}`
                                : "已安装"
                              : item.installKind === "manual"
                                ? "需手动安装"
                                : "未安装"}
                          </span>
                          {item.installed ? (
                            <span
                              className={`cli-badge auth-${item.authState}`}
                              title={authText(item)}
                            >
                              {authBadgeLabel(item)}
                            </span>
                          ) : null}
                          <span className="cli-vendor">{item.vendor}</span>
                        </div>
                        <p className="cli-item-desc">{item.description}</p>
                        {item.installed ? (
                          <p className="cli-item-hint">
                            {authText(item)}
                            {item.loginHint ? ` · ${item.loginHint}` : ""}
                            {item.loginCommand ? `（${item.loginCommand}）` : ""}
                          </p>
                        ) : null}
                        {installLog[item.id] ? (
                          <pre className="cli-log">{installLog[item.id]}</pre>
                        ) : null}
                      </div>
                      <div className="cli-item-actions">
                        {!item.installed && item.installKind === "npm" ? (
                          <button
                            className="btn sm"
                            disabled={Boolean(installing[item.id])}
                            onClick={() => void installAgent(item)}
                          >
                            {installing[item.id] ? (
                              <>
                                <Loader2 size={12} className="spin" /> 安装中
                              </>
                            ) : (
                              <>
                                <Download size={12} /> 一键安装
                              </>
                            )}
                          </button>
                        ) : null}
                        {!item.installed && item.installKind === "manual" ? (
                          <button
                            className="btn ghost sm"
                            onClick={() => {
                              if (item.docs) void api.openUrl(item.docs);
                              else notify("info", item.loginHint);
                            }}
                          >
                            <ExternalLink size={12} /> 安装文档
                          </button>
                        ) : null}
                        {item.installed ? (
                          <button className="btn sm" onClick={() => startChatWith(item)}>
                            <Plus size={12} /> 新建标签
                          </button>
                        ) : null}
                        {item.installed ? (
                          <button
                            className={`btn sm${item.authState === "logged_in" ? " ghost" : ""}`}
                            title={item.loginHint || "在系统终端里完成登录"}
                            onClick={() => void loginAgent(item)}
                          >
                            <LogIn size={12} />
                            {item.authState === "logged_in" ? "重新登录" : "登录"}
                          </button>
                        ) : null}
                        {item.installed && item.loginCommand ? (
                          <button
                            className="icon-btn"
                            title={`复制登录命令：${item.loginCommand}`}
                            onClick={() => void copyLoginCommand(item)}
                          >
                            <Copy size={13} />
                          </button>
                        ) : null}
                        {item.docs ? (
                          <button
                            className="icon-btn"
                            title="打开官方文档"
                            onClick={() => void api.openUrl(item.docs!)}
                          >
                            <ExternalLink size={13} />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                  {visibleCatalog.length === 0 ? (
                    <p className="cli-empty">
                      {catalogLoading ? "正在检测本机 CLI…" : "没有匹配的 CLI"}
                    </p>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
