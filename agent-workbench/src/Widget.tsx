import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowUpRight, Check, Plus, X } from "lucide-react";
import { api } from "./lib/api";
import type { LedgerEntry, Snapshot } from "./lib/types";
import { timeAgo } from "./lib/format";
import { Modal } from "./components/Modal";

function noteTitle(note: LedgerEntry) {
  return note.summary || note.message || note.content || "速记";
}

/**
 * 贴附屏幕顶部的细条：收起时只显示一根 200×10 的银白条，不带文字和 Logo；
 * 有未完成速记时整条变成强调色。点击/下拉/滚轮展开为 340×360 记事板。
 * 速记不归属项目；底部拖拽条上滑收起。
 */
export function Widget() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<{ title: string; text: string } | null>(null);

  const dragStart = useRef<number | null>(null);
  const dragged = useRef(false);

  const load = () =>
    api
      .snapshot()
      .then(setSnapshot)
      .catch(() => {});

  useEffect(() => {
    api.setWidgetExpanded(false).catch(() => {});
    load();
    const un = listen("ledger-changed", () => load());
    return () => {
      un.then((fn) => fn());
    };
  }, []);

  const expand = () => {
    if (expanded) return;
    setExpanded(true);
    api.setWidgetExpanded(true).catch(() => {});
  };

  const collapse = () => {
    if (!expanded) return;
    setExpanded(false);
    api.setWidgetExpanded(false).catch(() => {});
  };

  const startDrag = (event: React.PointerEvent) => {
    dragStart.current = event.clientY;
    dragged.current = false;
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best effort.
    }
  };

  const moveDrag = (event: React.PointerEvent) => {
    if (dragStart.current === null) return;
    const delta = event.clientY - dragStart.current;
    if (!expanded && delta > 10) {
      dragged.current = true;
      dragStart.current = null;
      expand();
    } else if (expanded && delta < -34) {
      dragged.current = true;
      dragStart.current = null;
      collapse();
    }
  };

  const endDrag = () => {
    dragStart.current = null;
  };

  const onPillClick = () => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    if (expanded) collapse();
    else expand();
  };

  // Only the collapsed pill reacts to the wheel. Once expanded, the panel owns
  // scroll gestures; collapsing is explicit (handle / X) so scrolling the note
  // list never closes the island by accident.
  const onPillWheel = (event: React.WheelEvent) => {
    if (!expanded && event.deltaY > 2) expand();
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await api.appendNote("", "quick_note", text.trim());
      setText("");
      await load();
    } catch {
      // Keep the text so the user can retry.
    } finally {
      setBusy(false);
    }
  };

  const toggleNote = async (note: LedgerEntry, done: boolean) => {
    try {
      await api.setNoteStatus(note.id, done);
      if (done) {
        // 打勾即完成：删除对应速记，组件里不再保留已完成项。
        await api.deleteEntry(note.id);
      }
      await load();
    } catch {
      // 删除失败时也重新拉取，避免界面停在旧状态。
      await load();
    }
  };

  const entries = snapshot?.entries ?? [];
  const doneState = new Map<string, boolean>();
  for (const entry of entries) {
    if (entry.kind === "note_update" && entry.todoId) {
      doneState.set(entry.todoId as string, entry.status === "done");
    }
  }
  const notes = entries
    .filter((entry) => entry.kind === "quick_note" && !doneState.get(entry.id))
    .sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""))
    .slice(0, 30);
  const openCount = notes.length;

  const openDetail = (title: string, text: string) => setDetail({ title, text });

  return (
    <div className={`island-shell${expanded ? " expanded" : ""}`}>
      {!expanded && (
        <div
          className={`island-strip${openCount > 0 ? " has-notes" : ""}`}
          onClick={onPillClick}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={onPillWheel}
          title={openCount > 0 ? `展开速记（${openCount} 条未完成）` : "展开速记"}
        />
      )}

      {expanded && (
        <div className="island-panel">
          <div className="island-panel-head">
            <div className="island-brand-row">
              <span className="island-brand" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              <span className="island-panel-title">速记</span>
            </div>
            <div className="island-head-actions">
              <button
                className="island-icon-btn"
                title="打开工作台"
                onClick={() => api.showMain()}
              >
                <ArrowUpRight size={14} />
              </button>
              <button className="island-icon-btn" title="收起" onClick={collapse}>
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="island-input-row">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submit();
              }}
              placeholder="记一条，不关联项目…"
            />
            <button onClick={() => void submit()} disabled={busy || !text.trim()} title="保存">
              <Plus size={16} />
            </button>
          </div>

          <div className="island-list island-list-fill">
            {notes.length === 0 ? (
              <div className="island-empty">还没有速记</div>
            ) : (
              notes.map((note) => {
                const done = Boolean(doneState.get(note.id));
                return (
                  <div
                    key={note.id}
                    className={`island-note${done ? " done" : ""}`}
                  >
                    <button
                      className={`island-check${done ? " done" : ""}`}
                      onClick={() => void toggleNote(note, !done)}
                      title={done ? "标记为未完成" : "标记完成"}
                    >
                      {done ? <Check size={11} /> : null}
                    </button>
                    <button
                      className="island-note-body"
                      title={noteTitle(note)}
                      onClick={() =>
                        openDetail(
                          "速记详情",
                          `${noteTitle(note)}\n\n${timeAgo(note.timestamp)}`,
                        )
                      }
                    >
                      <span>{noteTitle(note)}</span>
                      <em>{timeAgo(note.timestamp)}</em>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div
            className="island-grab"
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title="上滑收起"
          >
            <i />
          </div>
        </div>
      )}

      {detail && (
        <Modal title={detail.title} onClose={() => setDetail(null)} wide>
          <div className="island-detail">{detail.text}</div>
        </Modal>
      )}
    </div>
  );
}
