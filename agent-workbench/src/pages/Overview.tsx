import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock3,
  FileText,
  FolderPlus,
  ListTodo,
  Send,
  ShieldCheck,
  StickyNote,
  Trash2,
  Coins,
  Waypoints,
} from "lucide-react";
import type { LedgerEntry, ProjectView, Snapshot, TodoView } from "../lib/types";
import type { Page } from "../components/Sidebar";
import { ProjectCard } from "../components/ProjectCard";
import { ProjectSearchBar, type ProjectSortMode } from "../components/ProjectSearchBar";
import { Timeline } from "../components/Timeline";
import { api } from "../lib/api";
import { fmtDuration, fmtTokens, timeAgo } from "../lib/format";
import { indexByProject, todoIndex, usesAgent } from "../lib/project-index";
import { ActivityHistory } from "../components/ActivityHistory";
import { readRecentProjects, recentRank, setRecentOrder } from "../lib/recent-projects";
import "../styles-overview.css";

const ORDER_KEY = "logtrace.overview.order";
const LONG_PRESS_MS = 220;
const MOVE_CANCEL_PX = 8;
const CLICK_SUPPRESS_MS = 300;

type LayoutRect = { left: number; top: number; width: number; height: number };

type PendingPress = {
  pointerId: number;
  id: string;
  card: HTMLElement;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  timer: number;
};

type ActiveDrag = {
  pointerId: number;
  id: string;
  card: HTMLElement;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  ghost: HTMLElement;
  lastX: number;
  lastY: number;
};

function readSavedOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(ORDER_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

function orderProjectIds(projects: ProjectView[], saved: string[]): string[] {
  const present = new Set(projects.map((p) => p.id));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of saved) {
    if (present.has(id) && !seen.has(id)) {
      out.push(id);
      seen.add(id);
    }
  }
  for (const project of projects) {
    if (!seen.has(project.id)) {
      out.push(project.id);
      seen.add(project.id);
    }
  }
  return out;
}

function QuickPanel({
  title,
  icon,
  count,
  open,
  onToggle,
  children,
}: {
  title: string;
  icon: ReactNode;
  count?: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className={`quick-panel${open ? " open" : ""}`}>
      <button className="quick-panel-head" onClick={onToggle}>
        <span>
          {icon}
          {title}
          {count !== undefined && count > 0 ? <em>{count}</em> : null}
        </span>
        <ChevronDown size={13} />
      </button>
      {open ? <div className="quick-panel-body">{children}</div> : null}
    </section>
  );
}

export function Overview({
  snapshot,
  onNavigate,
  onAddProject,
  onDiscover,
  onSelectProject,
  onDeleteEntry,
  onOpenPath,
  onRemoveProject,
  onAddTodo,
  onRefresh,
  onNotify,
  onOpenProject,
  onRenameProject,
}: {
  snapshot: Snapshot;
  onNavigate: (p: Page) => void;
  onAddProject: () => void;
  onDiscover: () => void;
  onSelectProject: (id: string) => void;
  onDeleteEntry: (id: string) => void;
  onOpenPath: (path: string) => void;
  onRemoveProject: (project: ProjectView) => void;
  onAddTodo: (projectId: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (
    kind: "ok" | "error" | "info",
    message: string,
    action?: { label: string; onClick: () => void },
  ) => void;
  onOpenProject: (projectId: string) => void;
  onRenameProject: (project: ProjectView) => void;
}) {
  const [savedOrder, setSavedOrder] = useState<string[]>(readSavedOrder);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [noteBusy, setNoteBusy] = useState("");
  const [query, setQuery] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  const [status, setStatus] = useState<"all" | "running" | "failed" | "unassigned">("all");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [assigning, setAssigning] = useState("");
  const [sortMode, setSortMode] = useState<ProjectSortMode>("default");
  const [openPanel, setOpenPanel] = useState<"notes" | "todos" | "brief" | "">("notes");
  const [quickNote, setQuickNote] = useState("");
  const [quickNoteSaving, setQuickNoteSaving] = useState(false);
  const [todoBusy, setTodoBusy] = useState("");
  const [briefProjectId, setBriefProjectId] = useState("");
  const [briefText, setBriefText] = useState("");
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefSaving, setBriefSaving] = useState(false);

  const gridRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingPress | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const ghostRef = useRef<HTMLElement | null>(null);
  const previewRef = useRef<string[] | null>(null);
  const layoutRectsRef = useRef<Map<string, LayoutRect>>(new Map());
  const beforeRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const suppressClicksUntilRef = useRef(0);
  const landingRef = useRef(false);

  const projectsRef = useRef(snapshot.projects);
  projectsRef.current = snapshot.projects;
  const savedOrderRef = useRef(savedOrder);
  savedOrderRef.current = savedOrder;

  const projectIds = useMemo(
    () => orderProjectIds(snapshot.projects, savedOrder),
    [snapshot.projects, savedOrder],
  );
  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((p) => [p.id, p])),
    [snapshot.projects],
  );
  const agents = useMemo(() => snapshot.agents.filter(agent => agent.installed), [snapshot.agents]);
  const usage = useMemo(() => indexByProject(snapshot.projects, snapshot.usage ?? []), [snapshot.projects, snapshot.usage]);
  const timings = useMemo(() => indexByProject(snapshot.projects, snapshot.timing ?? []), [snapshot.projects, snapshot.timing]);
  const tasks = useMemo(() => todoIndex(snapshot.todos), [snapshot.todos]);
  const counts = useMemo(() => {
    const result = new Map<string, ReturnType<typeof tasks.get>>();
    // 同名项目只在名字唯一时才允许按名字回查，否则会把同名项目的
    // 待处理数合并到两张卡片上。
    const nameCounts = new Map<string, number>();
    for (const project of snapshot.projects) {
      nameCounts.set(project.name, (nameCounts.get(project.name) ?? 0) + 1);
    }
    for (const project of snapshot.projects) {
      const uniqueName = nameCounts.get(project.name) === 1 ? tasks.get(project.name) : undefined;
      const aliasMatch = project.alias && nameCounts.get(project.alias) === 1 ? tasks.get(project.alias) : undefined;
      result.set(project.id, tasks.get(project.id) ?? uniqueName ?? aliasMatch);
    }
    return result;
  }, [tasks, snapshot.projects]);
  const canDragRef = useRef(true);
  canDragRef.current = !query.trim() && !agentFilter && status === "all" && sortMode === "default";
  const assignAgent = async (project: ProjectView, executor: string) => {
    setAssigning(project.id);
    try {
      await api.setProjectExecutor(project.id, executor || null);
      await onRefresh();
      onNotify("ok", `${project.alias || project.name} · 已更新执行 Agent`);
    } catch (error) {
      onNotify("error", String(error));
    } finally {
      setAssigning("");
    }
  };
  const orderedProjects = useMemo(() => {
    const base = (previewIds ?? projectIds)
      .map((id) => projectsById.get(id))
      .filter((p): p is ProjectView => Boolean(p));
    if (previewIds) return base;
    const needle = query.trim().toLowerCase();
    const list = base.filter(project => {
      if (!usesAgent(project, agentFilter)) return false;
      if (status === "unassigned" && project.executorAgent) return false;
      if ((status === "running" || status === "failed") && !counts.get(project.id)?.[status]) return false;
      return !needle || [project.name, project.alias, project.path, project.note]
        .some(value => value?.toLowerCase().includes(needle));
    });
    const recent = readRecentProjects();
    if (sortMode === "default") {
      list.sort((a, b) => recentRank(a.id, recent) - recentRank(b.id, recent));
    } else if (sortMode === "tokens") {
      list.sort(
        (a, b) =>
          (usage.get(b.id)?.totalTokens ?? b.tokens) - (usage.get(a.id)?.totalTokens ?? a.tokens),
      );
    } else if (sortMode === "time") {
      list.sort((a, b) => {
        const time = (project: ProjectView) => {
          const timing = timings.get(project.id);
          return (
            timing?.todayMinutes ||
            timing?.sessionMinutes ||
            timing?.ledgerMinutes ||
            timing?.avgMinutes ||
            0
          );
        };
        return time(b) - time(a);
      });
    } else {
      list.sort((a, b) => b.entryCount - a.entryCount);
    }
    return list;
  }, [previewIds, projectIds, projectsById, query, sortMode, usage, timings, status, agentFilter, counts]);

  // FLIP：重排后先量新位置，再用上一次的可见位置倒推位移，平滑滑过去。
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const before = beforeRectsRef.current;
    beforeRectsRef.current = null;
    if (!grid) return;

    const cards = Array.from(grid.querySelectorAll<HTMLElement>("[data-project-id]"));
    if (before) {
      cards.forEach((el) => el.getAnimations().forEach((animation) => animation.cancel()));
    }

    const after = new Map<string, DOMRect>();
    const layout = new Map<string, LayoutRect>();
    cards.forEach((el) => {
      const id = el.getAttribute("data-project-id");
      if (!id) return;
      const rect = el.getBoundingClientRect();
      after.set(id, rect);
      layout.set(id, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
    });
    layoutRectsRef.current = layout;

    if (!before) return;

    cards.forEach((el) => {
      const id = el.getAttribute("data-project-id");
      if (!id) return;
      const prev = before.get(id);
      const next = after.get(id);
      if (!prev || !next) return;
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }],
        { duration: 190, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
    });
  }, [previewIds, projectIds]);

  useEffect(() => {
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        fn();
      }, ms);
      timers.add(timer);
    };

    const measure = () => {
      const grid = gridRef.current;
      if (!grid) return;
      const map = new Map<string, LayoutRect>();
      grid.querySelectorAll<HTMLElement>("[data-project-id]").forEach((el) => {
        const id = el.getAttribute("data-project-id");
        if (!id) return;
        const rect = el.getBoundingClientRect();
        map.set(id, {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        });
      });
      layoutRectsRef.current = map;
    };

    const captureVisualRects = () => {
      const map = new Map<string, DOMRect>();
      const grid = gridRef.current;
      if (!grid) return map;
      grid.querySelectorAll<HTMLElement>("[data-project-id]").forEach((el) => {
        const id = el.getAttribute("data-project-id");
        if (id) map.set(id, el.getBoundingClientRect());
      });
      return map;
    };

    const removeGhost = () => {
      const ghost = ghostRef.current;
      ghostRef.current = null;
      if (ghost) ghost.remove();
      document.body.classList.remove("lt-overview-dragging");
    };

    const clearPending = () => {
      const pending = pendingRef.current;
      if (!pending) return;
      window.clearTimeout(pending.timer);
      pendingRef.current = null;
    };

    const buildGhost = (card: HTMLElement, rect: DOMRect) => {
      const ghost = card.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-project-id");
      ghost.removeAttribute("tabindex");
      ghost.removeAttribute("role");
      ghost.removeAttribute("aria-label");
      ghost.removeAttribute("title");
      ghost.setAttribute("aria-hidden", "true");
      ghost.classList.remove("is-dragging");
      ghost.classList.add("project-drag-ghost");
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1.03)`;
      ghost.querySelectorAll<HTMLElement>("button, a, input, textarea, select").forEach((el) => {
        el.tabIndex = -1;
        el.setAttribute("aria-hidden", "true");
      });
      document.body.appendChild(ghost);
      ghostRef.current = ghost;
      return ghost;
    };

    const beginDrag = (pending: PendingPress) => {
      if (pendingRef.current !== pending) return;
      pendingRef.current = null;
      if (!pending.card.isConnected) return;

      const gridOrder = Array.from(
        pending.card
          .closest(".project-grid")
          ?.querySelectorAll<HTMLElement>("[data-project-id]") ?? [],
      )
        .map((el) => el.getAttribute("data-project-id") ?? "")
        .filter(Boolean);
      const order = gridOrder.length
        ? gridOrder
        : orderProjectIds(projectsRef.current, savedOrderRef.current);
      if (!order.includes(pending.id)) return;

      const rect = pending.card.getBoundingClientRect();
      const ghost = buildGhost(pending.card, rect);
      dragRef.current = {
        pointerId: pending.pointerId,
        id: pending.id,
        card: pending.card,
        offsetX: pending.lastX - rect.left,
        offsetY: pending.lastY - rect.top,
        width: rect.width,
        height: rect.height,
        ghost,
        lastX: pending.lastX,
        lastY: pending.lastY,
      };
      previewRef.current = order;
      setPreviewIds(order);
      setDragId(pending.id);
      document.body.classList.add("lt-overview-dragging");
      window.getSelection()?.removeAllRanges();
      try {
        pending.card.setPointerCapture(pending.pointerId);
      } catch {
        // 某些环境不支持指针捕获，窗口监听仍可用。
      }
      measure();
    };

    const finishDrag = (cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      landingRef.current = true;
      suppressClicksUntilRef.current = performance.now() + CLICK_SUPPRESS_MS;

      const finalOrder =
        previewRef.current ?? orderProjectIds(projectsRef.current, savedOrderRef.current);
      previewRef.current = null;

      if (cancelled) {
        beforeRectsRef.current = captureVisualRects();
        setPreviewIds(null);
        setDragId(null);
        drag.ghost.style.transition = "opacity 120ms ease, transform 120ms ease";
        drag.ghost.style.opacity = "0";
        later(() => {
          removeGhost();
          landingRef.current = false;
        }, 130);
        return;
      }

      try {
        window.localStorage.setItem(ORDER_KEY, JSON.stringify(finalOrder));
      } catch {
        // 存储不可用时本次会话内仍保持顺序。
      }
      setRecentOrder(finalOrder);
      setSavedOrder(finalOrder);
      savedOrderRef.current = finalOrder;

      const target = layoutRectsRef.current.get(drag.id);
      if (target) {
        drag.ghost.style.transition = "transform 170ms cubic-bezier(0.2, 0, 0, 1)";
        drag.ghost.style.transform = `translate3d(${target.left}px, ${target.top}px, 0) scale(1)`;
      } else {
        drag.ghost.style.transition = "opacity 140ms ease";
        drag.ghost.style.opacity = "0";
      }
      later(() => {
        removeGhost();
        landingRef.current = false;
        setPreviewIds(null);
        setDragId(null);
      }, 180);
    };

    const insertionIndex = (x: number, y: number, order: string[]) => {
      if (layoutRectsRef.current.size < order.length) measure();
      const rects = layoutRectsRef.current;

      // 判断当前网格有几列：同一行（top 相同）的卡片数量。
      let columns = 1;
      const first = order[0] ? rects.get(order[0]) : undefined;
      if (first) {
        columns = 0;
        for (const id of order) {
          const rect = rects.get(id);
          if (!rect || Math.abs(rect.top - first.top) > 1) break;
          columns += 1;
        }
        columns = Math.max(1, columns);
      }

      for (let i = 0; i < order.length; i += 1) {
        const rect = rects.get(order[i]);
        if (!rect) continue;
        if (y < rect.top) return i;
        if (y <= rect.top + rect.height) {
          // 单列时按纵向半区判断，多列时按横向半区判断。
          if (columns < 2) {
            if (y < rect.top + rect.height / 2) return i;
          } else if (x < rect.left + rect.width / 2) {
            return i;
          }
        }
      }
      return order.length;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (dragRef.current || pendingRef.current || landingRef.current) return;
      if (!canDragRef.current) return;
      if (!event.isPrimary) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;

      const target = event.target as Element | null;
      const grid = gridRef.current;
      if (!target || !grid || !grid.contains(target)) return;
      if (
        target.closest(
          "button, a, input, textarea, select, [contenteditable='true'], [data-no-drag]",
        )
      ) {
        return;
      }
      const card = target.closest<HTMLElement>(".project-card");
      if (!card || !grid.contains(card)) return;
      const id = card.getAttribute("data-project-id");
      if (!id) return;

      const pending: PendingPress = {
        pointerId: event.pointerId,
        id,
        card,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        timer: 0,
      };
      pending.timer = window.setTimeout(() => {
        if (pendingRef.current === pending) beginDrag(pending);
      }, LONG_PRESS_MS);
      pendingRef.current = pending;
    };

    const onPointerMove = (event: PointerEvent) => {
      const pending = pendingRef.current;
      if (pending) {
        if (event.pointerId !== pending.pointerId) return;
        pending.lastX = event.clientX;
        pending.lastY = event.clientY;
        const dx = event.clientX - pending.startX;
        const dy = event.clientY - pending.startY;
        if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
          window.clearTimeout(pending.timer);
          pendingRef.current = null;
        }
        return;
      }

      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (event.cancelable) event.preventDefault();

      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      const left = event.clientX - drag.offsetX;
      const top = event.clientY - drag.offsetY;
      drag.ghost.style.transform = `translate3d(${left}px, ${top}px, 0) scale(1.03)`;

      const order = previewRef.current;
      if (!order) return;
      const targetIndex = insertionIndex(event.clientX, event.clientY, order);
      const from = order.indexOf(drag.id);
      if (from === -1) return;

      let insertAt = targetIndex;
      if (from < targetIndex) insertAt -= 1;
      if (insertAt < 0) insertAt = 0;
      const without = order.filter((id) => id !== drag.id);
      if (insertAt > without.length) insertAt = without.length;

      const next = [...without.slice(0, insertAt), drag.id, ...without.slice(insertAt)];
      let changed = next.length !== order.length;
      if (!changed) {
        for (let i = 0; i < next.length; i += 1) {
          if (next[i] !== order[i]) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return;

      beforeRectsRef.current = captureVisualRects();
      previewRef.current = next;
      setPreviewIds(next);
    };

    const onPointerUp = (event: PointerEvent) => {
      const pending = pendingRef.current;
      if (pending && event.pointerId === pending.pointerId) {
        window.clearTimeout(pending.timer);
        pendingRef.current = null;
        return;
      }
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (event.cancelable) event.preventDefault();
      finishDrag(false);
    };

    const onPointerCancel = (event: PointerEvent) => {
      const pending = pendingRef.current;
      if (pending && event.pointerId === pending.pointerId) {
        window.clearTimeout(pending.timer);
        pendingRef.current = null;
        return;
      }
      const drag = dragRef.current;
      if (drag && event.pointerId === drag.pointerId) finishDrag(true);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingRef.current) {
        event.preventDefault();
        clearPending();
        return;
      }
      if (dragRef.current) {
        event.preventDefault();
        finishDrag(true);
      }
    };

    const onBlur = () => {
      clearPending();
      if (dragRef.current) finishDrag(true);
    };

    const onScroll = () => {
      if (dragRef.current) measure();
    };

    const onResize = () => {
      if (dragRef.current) measure();
    };

    const onContextMenu = (event: Event) => {
      if (dragRef.current || pendingRef.current) event.preventDefault();
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("contextmenu", onContextMenu, true);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("contextmenu", onContextMenu, true);
      clearPending();
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
      removeGhost();
      landingRef.current = false;
    };
  }, []);

  const entriesDesc = useMemo(() => [...snapshot.entries].sort((left, right) =>
    Date.parse(right.timestamp) - Date.parse(left.timestamp)), [snapshot.entries]);
  const recent = entriesDesc.slice(0, 4);
  const quickNotes = entriesDesc.filter((entry) => entry.kind === "quick_note").slice(0, 6);

  const removeNote = async (note: LedgerEntry) => {
    setNoteBusy(note.id);
    try {
      await api.deleteEntry(note.id);
      onNotify("ok", "速记已删除", {
        label: "撤销",
        onClick: async () => {
          try {
            await api.restoreEntry(note);
            onNotify("ok", "速记已恢复");
            await onRefresh();
          } catch (e) {
            onNotify("error", e instanceof Error ? e.message : String(e));
          }
        },
      });
      await onRefresh();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : String(e));
    } finally {
      setNoteBusy("");
    }
  };

  const activeTodos: TodoView[] = snapshot.todos.filter(
    (todo) => todo.status !== "done",
  );
  const briefProject =
    snapshot.projects.find((project) => project.id === briefProjectId) ??
    snapshot.projects[0];

  useEffect(() => {
    if (!briefProjectId && snapshot.projects[0]) {
      setBriefProjectId(snapshot.projects[0].id);
    }
  }, [briefProjectId, snapshot.projects.length]);

  useEffect(() => {
    if (!briefProjectId) return;
    setBriefLoading(true);
    api
      .getBrief(briefProjectId)
      .then((text) => setBriefText(text))
      .catch(() => setBriefText(""))
      .finally(() => setBriefLoading(false));
  }, [briefProjectId]);

  const submitQuickNote = async () => {
    if (!quickNote.trim() || quickNoteSaving) return;
    setQuickNoteSaving(true);
    try {
      // 速记与手机端一致：全局记事本，不归属任何项目。
      await api.appendNote("", "quick_note", quickNote.trim());
      setQuickNote("");
      onNotify("ok", "速记已写入账本");
      await onRefresh();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : String(e));
    } finally {
      setQuickNoteSaving(false);
    }
  };

  const finishTodo = async (todo: TodoView) => {
    setTodoBusy(todo.id);
    try {
      await api.updateTodo(todo.id, "done");
      onNotify("ok", "待办已完成");
      await onRefresh();
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : String(e));
    } finally {
      setTodoBusy("");
    }
  };

  const saveBrief = async () => {
    if (!briefProject || briefSaving) return;
    setBriefSaving(true);
    try {
      await api.saveBrief(briefProject.id, briefText);
      onNotify("ok", "项目指令已保存");
    } catch (e) {
      onNotify("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBriefSaving(false);
    }
  };

  const openTodoCount = activeTodos.length;
  const guarded = snapshot.projects.filter((p) => p.guardInstalled).length;
  const updatedFoot = entriesDesc[0]
    ? `最近更新 ${timeAgo(entriesDesc[0].timestamp)}`
    : "等待第一条记录";

  return (
    <div className="overview-page">
      <div className="overview-board">
        <section className="overview-main">
          <div className="stat-strip">
            <button className="stat-seg stat-seg-btn" onClick={() => onNavigate("projects")}>
              <span className="stat-seg-icon">
                <Waypoints size={14} />
              </span>
              <span className="stat-label">项目账本</span>
              <span className="stat-num">
                {snapshot.stats.totalProjects}
                <small>个</small>
              </span>
              <span className="stat-seg-foot">
                <span className="dot ok" /> {guarded} 个守卫已安装
              </span>
            </button>
            <button className="stat-seg stat-seg-btn" onClick={() => setHistoryOpen(true)}>
              <span className="stat-seg-icon">
                <BookOpen size={14} />
              </span>
              <span className="stat-label">累计记录</span>
              <span className="stat-num">{snapshot.stats.totalEntries}</span>
              <span className="stat-seg-foot" title={updatedFoot}>近 7 天新增 {snapshot.stats.entriesLast7d} 条</span>
            </button>
            <button className="stat-seg stat-seg-btn" onClick={() => onNavigate("usage")}>
              <span className="stat-seg-icon">
                <Coins size={14} />
              </span>
              <span className="stat-label">Token 用量</span>
              <span className="stat-num">{fmtTokens((snapshot.usage ?? []).reduce((sum, item) => sum + item.totalTokens, 0))}</span>
              <span className="stat-seg-foot">查看成本与用量 →</span>
            </button>
            <div className="stat-seg">
              <span className="stat-seg-icon">
                <Clock3 size={14} />
              </span>
              <span className="stat-label">今日时长</span>
              <span className="stat-num">
                {fmtDuration(snapshot.stats.todayMinutes ?? 0)}
              </span>
              <span className="stat-seg-foot">
                {(snapshot.stats.todayMinutes ?? 0) > 0
                  ? "按账本活动节奏估算"
                  : openTodoCount > 0
                    ? `${openTodoCount} 条待办未完成`
                    : "今天还没有新的账本活动"}
              </span>
            </div>
          </div>

          <ProjectSearchBar
            query={query}
            onQuery={setQuery}
            sortMode={sortMode}
            onSortMode={setSortMode}
            agents={agents}
            agentFilter={agentFilter}
            onAgentFilter={setAgentFilter}
            onOpenPath={onOpenPath}
          />

          <div className="section-head">
            <h2>
              项目 <span className="count">{orderedProjects.length}</span>
            </h2>
            <div className="project-status-tabs">
              {([["all", "全部"], ["running", "执行中"], ["failed", "有失败"], ["unassigned", "自动分配"]] as const)
                .map(([key, label]) => <button key={key} aria-pressed={status === key} onClick={() => setStatus(key)}>{label}</button>)}
            </div>
            <button className="btn sm" onClick={onAddProject}>
              <FolderPlus size={12} /> 添加项目
            </button>
          </div>

          {snapshot.projects.length === 0 ? (
            <div className="empty">
              <div className="empty-icon">
                <Waypoints size={22} />
              </div>
              <h3>从第一条账本记录开始</h3>
              <p>
                Log Trace 不替代任何 Agent，而是把「做了什么、版本走到哪」沉淀为一条可回溯的时间线。
                登记一个项目，注入记账契约，然后照常让 Agent 干活。
              </p>
              <div className="onboard-steps">
                <div className="onboard-step">
                  <span className="idx">STEP 01</span>
                  <strong>登记项目目录</strong>
                  <p>工作台只记录你明确授权的项目，不扫描全盘。</p>
                </div>
                <div className="onboard-step">
                  <span className="idx">STEP 02</span>
                  <strong>注入记账契约</strong>
                  <p>向 CLAUDE.md / AGENTS.md 等注入记录指令，只追加不覆盖。</p>
                </div>
                <div className="onboard-step">
                  <span className="idx">STEP 03</span>
                  <strong>Agent 自动记账</strong>
                  <p>会话结束时写入 ledger.jsonl，折线与版本节点实时更新。</p>
                </div>
              </div>
              <div className="btn-row" style={{ marginTop: 18 }}>
                <button className="btn primary" onClick={onDiscover}>
                  <FolderPlus size={14} /> 自动发现项目
                </button>
                <button className="btn" onClick={onAddProject}>
                  <FolderPlus size={14} /> 手动选择目录
                </button>
                <button className="btn ghost" onClick={() => onNavigate("agents")}>
                  看看检测到哪些 Agent
                </button>
              </div>
            </div>
          ) : orderedProjects.length === 0 ? (
            <div className="empty"><h3>没有匹配的项目</h3>
              <button className="btn" onClick={() => { setQuery(""); setAgentFilter(""); setStatus("all"); }}>清除筛选</button>
            </div>
          ) : (
            <div
              className="project-grid"
              ref={gridRef}
              onClickCapture={(event) => {
                if (performance.now() < suppressClicksUntilRef.current) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
            >
              {orderedProjects.map((p) => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  usage={usage.get(p.id)}
                  timing={timings.get(p.id)}
                  dragging={dragId === p.id}
                  todoCount={counts.get(p.id)?.pending ?? 0}
                  running={counts.get(p.id)?.running ?? 0}
                  failed={counts.get(p.id)?.failed ?? 0}
                  agents={agents}
                  assigning={Boolean(assigning)}
                  onAssign={agent => void assignAgent(p, agent)}
                  onOpen={() => onOpenProject(p.id)}
                  onOpenFolder={() => onOpenPath(p.path)}
                  onRename={() => onRenameProject(p)}
                  onInject={() => {
                    onSelectProject(p.id);
                    onNavigate("projects");
                  }}
                  onProgress={() => {
                    onSelectProject(p.id);
                    onNavigate("progress");
                  }}
                  onRemove={() => onRemoveProject(p)}
                  onAddTodo={() => onAddTodo(p.id)}
                />
              ))}
            </div>
          )}
        </section>

        <aside className="overview-side">
          <div className="quick-stack">
            <QuickPanel
              title="速记"
              icon={<StickyNote size={13} />}
              count={quickNotes.length}
              open={openPanel === "notes"}
              onToggle={() => setOpenPanel(openPanel === "notes" ? "" : "notes")}
            >
              <div className="quick-inline">
                <input
                  className="input"
                  value={quickNote}
                  placeholder="记一条速记…"
                  onChange={(event) => setQuickNote(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") submitQuickNote();
                  }}
                />
                <button
                  className="mini-btn primary"
                  onClick={submitQuickNote}
                  disabled={!quickNote.trim() || quickNoteSaving}
                  title="写入账本"
                >
                  <Send size={12} />
                </button>
              </div>
              <div className="quick-list">
                {quickNotes.length === 0 ? (
                  <div className="muted small quick-empty">还没有速记。</div>
                ) : (
                  quickNotes.map((note) => (
                    <div className="quick-row" key={note.id}>
                      <div className="quick-row-main">
                        <div
                          className="quick-row-text"
                          data-expandable
                          data-expandable-title="速记详情"
                          data-entry-kind="note"
                          data-entry-id={note.id}
                        >
                          {note.summary}
                        </div>
                        <div className="quick-row-meta">{timeAgo(note.timestamp)}</div>
                      </div>
                      <button
                        className="icon-btn"
                        title="删除速记（可撤销）"
                        disabled={noteBusy === note.id}
                        onClick={() => removeNote(note)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="quick-panel-actions">
                <button className="mini-btn" onClick={() => onNavigate("approvals")}>
                  <ShieldCheck size={11} /> 审批 {snapshot.stats.pendingProposals}
                </button>
                <button
                  className="mini-btn"
                  onClick={() => onAddTodo(snapshot.projects[0]?.id ?? "")}
                  disabled={snapshot.projects.length === 0}
                >
                  <ListTodo size={11} /> 新增待办
                </button>
              </div>
            </QuickPanel>

            <QuickPanel
              title="待办"
              icon={<ListTodo size={13} />}
              count={activeTodos.length}
              open={openPanel === "todos"}
              onToggle={() => setOpenPanel(openPanel === "todos" ? "" : "todos")}
            >
              <div className="quick-list">
                {activeTodos.length === 0 ? (
                  <div className="muted small quick-empty">没有待处理待办。</div>
                ) : (
                  activeTodos.slice(0, 5).map((todo) => (
                    <div className="quick-row" key={todo.id}>
                      <div className="quick-row-main">
                        <div className="quick-row-text">{todo.content}</div>
                        <div className="quick-row-meta">
                          {todo.project} · {todo.status === "doing" ? "进行中" : todo.status === "failed" ? "失败" : "待开始"}
                        </div>
                      </div>
                      <button
                        className="icon-btn"
                        title="标记完成"
                        disabled={todoBusy === todo.id}
                        onClick={() => finishTodo(todo)}
                      >
                        <CheckCircle2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="quick-panel-actions">
                <button className="mini-btn" onClick={() => onNavigate("todos")}>
                  全部待办
                </button>
              </div>
            </QuickPanel>

            <QuickPanel
              title="指令"
              icon={<FileText size={13} />}
              count={briefProject?.briefExists ? 1 : 0}
              open={openPanel === "brief"}
              onToggle={() => setOpenPanel(openPanel === "brief" ? "" : "brief")}
            >
              <select
                className="input"
                value={briefProject?.id ?? ""}
                onChange={(event) => setBriefProjectId(event.target.value)}
                disabled={snapshot.projects.length === 0}
              >
                {snapshot.projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.alias || project.name}
                  </option>
                ))}
              </select>
              <textarea
                className="textarea quick-brief"
                value={briefLoading ? "读取中…" : briefText}
                onChange={(event) => setBriefText(event.target.value)}
                placeholder="给 Agent 的项目交代：目标、约束、不要做什么…"
                disabled={briefLoading || !briefProject}
              />
              <div className="quick-panel-actions">
                <span className="muted small">保存到项目 Inbox，Agent 下次会话读取</span>
                <button
                  className="mini-btn primary"
                  onClick={saveBrief}
                  disabled={briefSaving || briefLoading || !briefProject}
                >
                  {briefSaving ? "保存中…" : "保存指令"}
                </button>
              </div>
            </QuickPanel>
          </div>

          <div className="section-head">
            <h2>
              最近活动 <span className="count">{recent.length}</span>
            </h2>
            <button className="btn ghost sm" onClick={() => setHistoryOpen(true)}>查看历程 →</button>
          </div>
          <div className="panel overview-recent">
            <div className="panel-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
              <Timeline entries={recent} onDelete={(e) => onDeleteEntry(e.id)} />
            </div>
          </div>
        </aside>
      </div>
      {historyOpen && <ActivityHistory entries={entriesDesc} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}
