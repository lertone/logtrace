import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowUpRight, ChevronDown, ChevronUp, ListTodo, NotebookPen, Plus } from "lucide-react";
import { api } from "./lib/api";
import type { LedgerEntry, Snapshot, TodoView } from "./lib/types";
import { timeAgo } from "./lib/format";
import { Modal } from "./components/Modal";

type ComposerKind = "quick_note" | "todo";

const SPLIT_KEY = "logtrace.island.split";
const COLLAPSE_DELAY = 3000;

function readSplit(): number {
  const stored = Number(localStorage.getItem(SPLIT_KEY));
  return Number.isFinite(stored) && stored >= 28 && stored <= 72 ? stored : 52;
}

/**
 * Top-centre dynamic island. Collapsed it is a 320×30 pill; hover or pulling
 * the grip expands it to a 320×288 glass panel with a quick composer and two
 * independently scrolling halves (todos / notes) split by a draggable divider.
 */
export function Widget() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [kind, setKind] = useState<ComposerKind>("quick_note");
  const [projectId, setProjectId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<{ title: string; text: string } | null>(null);
  const [split, setSplit] = useState(readSplit);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const collapseTimer = useRef<number | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  const load = () =>
    api
      .snapshot()
      .then((snap) => {
        setSnapshot(snap);
        setProjectId((prev) => prev || snap.projects[0]?.id || "");
      })
      .catch(() => {});

  useEffect(() => {
    api.setWidgetExpanded(false).catch(() => {});
    load();
    const un = listen("ledger-changed", () => load());
    return () => {
      un.then((fn) => fn());
      if (collapseTimer.current) window.clearTimeout(collapseTimer.current);
    };
  }, []);

  const expand = () => {
    if (collapseTimer.current) window.clearTimeout(collapseTimer.current);
    if (!expanded) {
      setExpanded(true);
      api.setWidgetExpanded(true).catch(() => {});
    }
  };

  const collapse = () => {
    if (detail) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".island-shell") && active.tagName === "INPUT") {
      return;
    }
    setExpanded(false);
    api.setWidgetExpanded(false).catch(() => {});
  };

  const scheduleCollapse = () => {
    if (collapseTimer.current) window.clearTimeout(collapseTimer.current);
    collapseTimer.current = window.setTimeout(collapse, COLLAPSE_DELAY);
  };

  const submit = async () => {
    if (!projectId || !text.trim() || busy) return;
    setBusy(true);
    try {
      await api.appendNote(projectId, kind, text.trim());
      setText("");
      await load();
    } catch {
      // Keep the text so the user can retry.
    } finally {
      setBusy(false);
    }
  };

  const projects = snapshot?.projects ?? [];
  const todos: TodoView[] =
    snapshot?.todos.filter((t) => t.status !== "done").slice(0, 30) ?? [];
  const notes: LedgerEntry[] =
    snapshot?.entries.filter((e) => e.kind === "quick_note").slice(-30).reverse() ?? [];
  const doing = snapshot?.todos.find((t) => t.status === "doing");
  const currentProject = snapshot?.projects[0];
  const today = new Date().toDateString();
  const todayCount =
    snapshot?.entries.filter(
      (e) => e.kind !== "injection" && new Date(e.timestamp).toDateString() === today,
    ).length ?? 0;

  const onSplitMove = (event: PointerEvent) => {
    const box = splitRef.current?.getBoundingClientRect();
    if (!box) return;
    const pct = ((event.clientX - box.left) / box.width) * 100;
    setSplit(Math.min(72, Math.max(28, pct)));
  };

  const stopSplit = () => {
    setDraggingSplit(false);
    window.removeEventListener("pointermove", onSplitMove);
    window.removeEventListener("pointerup", stopSplit);
  };

  const startSplit = (event: ReactPointerEvent) => {
    event.preventDefault();
    setDraggingSplit(true);
    window.addEventListener("pointermove", onSplitMove);
    window.addEventListener("pointerup", stopSplit);
  };

  useEffect(() => {
    if (!draggingSplit) localStorage.setItem(SPLIT_KEY, String(Math.round(split)));
  }, [draggingSplit, split]);

  const openDetail = (title: string, text: string) => setDetail({ title, text });

  return (
    <div
      className={`island-shell${expanded ? " expanded" : ""}`}
      onMouseEnter={expand}
      onMouseLeave={scheduleCollapse}
    >
      <div className="island-pill" onClick={expand}>
        <span className="island-logo">
          <svg width="11" height="11" viewBox="0 0 20 20" fill="none">
            <path d="M4 15.5V11" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M10 15.5V7" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
            <path d="M16 15.5V4" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
        </span>
        <span className="island-pill-text">
          <strong>{currentProject?.alias || currentProject?.name || "Log Trace"}</strong>
          <span className="island-pill-dot">·</span>
          <span>{doing ? `进行中 ${doing.content}` : "无进行中任务"}</span>
          <span className="island-pill-dot">·</span>
          <span>今日 {todayCount}</span>
        </span>
        <ChevronDown size={12} className="island-pill-chevron" />
      </div>

      {expanded && (
        <div className="island-panel" ref={detailRef}>
          <div className="island-panel-head">
            <div className="island-brand">
              <span className="island-logo small">
                <svg width="10" height="10" viewBox="0 0 20 20" fill="none">
                  <path d="M4 15.5V11" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
                  <path d="M10 15.5V7" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
                  <path d="M16 15.5V4" stroke="white" strokeWidth="2.6" strokeLinecap="round" />
                </svg>
              </span>
              <strong>Log Trace</strong>
              <span className="island-live"><span className="dot ok" /> LIVE</span>
            </div>
            <div className="island-head-actions">
              <button className="island-icon-btn" title="打开工作台" onClick={() => api.showMain()}>
                <ArrowUpRight size={12} />
              </button>
              <button className="island-icon-btn" title="收起" onClick={collapse}>
                <ChevronUp size={12} />
              </button>
            </div>
          </div>

          <div className="island-composer">
            <div className="island-kinds">
              <button className={kind === "quick_note" ? "active" : ""} onClick={() => setKind("quick_note")}>
                速记
              </button>
              <button className={kind === "todo" ? "active" : ""} onClick={() => setKind("todo")}>
                待办
              </button>
            </div>
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {projects.length === 0 && <option value="">没有项目</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.alias || p.name}</option>
              ))}
            </select>
          </div>
          <div className="island-input-row">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
              placeholder={kind === "todo" ? "添加一条待办…" : "快速记一条…"}
            />
            <button onClick={() => void submit()} disabled={busy || !text.trim() || !projectId}>
              <Plus size={14} />
            </button>
          </div>

          {doing && (
            <div className="island-running">
              <span className="dot ok" />
              <span className="island-running-text">正在执行：{doing.content}</span>
              <span className="island-running-meta">{doing.project}</span>
            </div>
          )}

          <div className="island-split" ref={splitRef}>
            <section className="island-col" style={{ flexBasis: `${split}%` }}>
              <div className="island-col-head">
                <ListTodo size={11} /> 待办
                <span>{todos.length}</span>
              </div>
              <div className="island-list">
                {todos.length === 0 ? (
                  <div className="island-empty">没有未完成待办</div>
                ) : (
                  todos.map((todo) => (
                    <button
                      key={todo.id}
                      className="island-row"
                      title={todo.content}
                      onClick={() => openDetail("待办详情", todo.content)}
                    >
                      {todo.content}
                    </button>
                  ))
                )}
              </div>
            </section>

            <div
              className={`island-divider${draggingSplit ? " dragging" : ""}`}
              onPointerDown={startSplit}
              title="拖动调整左右宽度"
            >
              <i />
            </div>

            <section className="island-col">
              <div className="island-col-head">
                <NotebookPen size={11} /> 速记
                <span>{notes.length}</span>
              </div>
              <div className="island-list">
                {notes.length === 0 ? (
                  <div className="island-empty">还没有速记</div>
                ) : (
                  notes.map((note) => (
                    <button
                      key={note.id}
                      className="island-row"
                      title={note.summary}
                      onClick={() => openDetail("速记详情", `${note.summary}\n\n${note.project} · ${timeAgo(note.timestamp)}`)}
                    >
                      {note.summary}
                    </button>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      <div
        className="island-grip"
        title="下拉展开"
        onPointerDown={(event) => {
          const startY = event.clientY;
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Pointer capture is best-effort; hover still expands the island.
          }
          const onMove = (move: PointerEvent) => {
            if (move.clientY - startY > 6) {
              expand();
              window.removeEventListener("pointermove", onMove);
            }
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", () => window.removeEventListener("pointermove", onMove), {
            once: true,
          });
        }}
      />

      {detail && (
        <Modal title={detail.title} onClose={() => setDetail(null)} wide>
          <div className="island-detail">{detail.text}</div>
        </Modal>
      )}
    </div>
  );
}
