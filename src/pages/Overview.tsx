import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  FolderCog,
  FolderPlus,
  ListTodo,
  ShieldCheck,
  TrendingUp,
  Users,
  Waypoints,
} from "lucide-react";
import type { ProjectView, Snapshot } from "../lib/types";
import type { Page } from "../components/Sidebar";
import { ProjectCard } from "../components/ProjectCard";
import { Timeline } from "../components/Timeline";
import { timeAgo } from "../lib/format";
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
}) {
  const [savedOrder, setSavedOrder] = useState<string[]>(readSavedOrder);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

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
  const orderedProjects = (previewIds ?? projectIds)
    .map((id) => projectsById.get(id))
    .filter((p): p is ProjectView => Boolean(p));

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

      const order = orderProjectIds(projectsRef.current, savedOrderRef.current);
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

  const entriesDesc = [...snapshot.entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const recent = entriesDesc.slice(0, 8);
  const openTodoCount = snapshot.todos.filter((t) => t.status !== "done").length;
  const pending = snapshot.stats.pendingProposals;
  const guarded = snapshot.projects.filter((p) => p.guardInstalled).length;
  const updatedFoot = entriesDesc[0]
    ? `最近更新 ${timeAgo(entriesDesc[0].timestamp)}`
    : "等待第一条记录";

  return (
    <div className="overview-page">
      <div className="overview-board">
        <section className="overview-main">
          <div className="stat-strip">
            <div className="stat-seg">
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
            </div>
            <div className="stat-seg">
              <span className="stat-seg-icon">
                <BookOpen size={14} />
              </span>
              <span className="stat-label">累计记录</span>
              <span className="stat-num">{snapshot.stats.totalEntries}</span>
              <span className="stat-seg-foot">{updatedFoot}</span>
            </div>
            <div className="stat-seg">
              <span className="stat-seg-icon">
                <TrendingUp size={14} />
              </span>
              <span className="stat-label">近 7 天新增</span>
              <span className="stat-num">{snapshot.stats.entriesLast7d}</span>
              <span className="stat-seg-foot">Agent 自动记账 + 手动速记</span>
            </div>
            <button className="stat-seg stat-seg-btn" onClick={() => onNavigate("approvals")}>
              <span className="stat-seg-icon">
                <ShieldCheck size={14} />
              </span>
              <span className="stat-label">待审批</span>
              <span className="stat-num">{pending}</span>
              <span className="stat-seg-foot">{snapshot.stats.securityEvents} 起安全事件</span>
            </button>
          </div>

          <div className="section-head">
            <h2>
              项目账本 <span className="count">{snapshot.projects.length}</span>
            </h2>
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
                  usage={(snapshot.usage ?? []).find(
                    (item) => item.projectId === p.id || item.project === p.name,
                  )}
                  timing={(snapshot.timing ?? []).find(
                    (item) => item.projectId === p.id || item.project === p.name,
                  )}
                  dragging={dragId === p.id}
                  todoCount={
                    snapshot.todos.filter(
                      (t) => t.status !== "done" && (t.project === p.name || t.project === p.alias),
                    ).length
                  }
                  onOpen={() => {
                    onSelectProject(p.id);
                    onNavigate("projects");
                  }}
                  onOpenFolder={() => onOpenPath(p.path)}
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
          <div className="quick-grid">
            <button className="quick-card" onClick={() => onNavigate("todos")}>
              <ListTodo size={15} /> 待办
              {openTodoCount > 0 && <span className="quick-count">{openTodoCount}</span>}
            </button>
            <button className="quick-card" onClick={() => onNavigate("approvals")}>
              <ShieldCheck size={15} /> 审批
              {pending > 0 && <span className="quick-count hot">{pending}</span>}
            </button>
            <button className="quick-card" onClick={() => onNavigate("personas")}>
              <Users size={15} /> 记忆与技能
            </button>
            <button className="quick-card" onClick={() => onNavigate("projects")}>
              <FolderCog size={15} /> 项目
            </button>
          </div>

          <div className="section-head">
            <h2>
              最近活动 <span className="count">{recent.length}</span>
            </h2>
          </div>
          <div className="panel">
            <div className="panel-body" style={{ paddingTop: 8, paddingBottom: 8 }}>
              <Timeline entries={recent} onDelete={(e) => onDeleteEntry(e.id)} />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}