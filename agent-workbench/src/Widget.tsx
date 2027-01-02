import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowUpRight, Check, Paperclip, Plus, Power, X } from "lucide-react";
import { api, errText } from "./lib/api";
import type { Attachment, LedgerEntry, Snapshot } from "./lib/types";
import { copyText, timeAgo } from "./lib/format";
import { Modal } from "./components/Modal";
import {
  AttachmentChips,
  AttachmentPreview,
  useAttachmentIntake,
} from "./components/Attachments";

function noteTitle(note: LedgerEntry) {
  return note.summary || note.message || note.content || "速记";
}

type Flash = { kind: "ok" | "error" | "info"; message: string };

interface DetailView {
  title: string;
  /** 只存速记正文：复制时不再把「30 分钟前」这样的时间标签一起带出去。 */
  text: string;
  time?: string;
  noteId?: string;
  attachments?: Attachment[];
}

/**
 * 贴附屏幕顶部的细条：收起时只显示一根 200×10 的银白条，不带文字和 Logo；
 * 有未完成速记时整条变成强调色。点击/下拉/滚轮展开为 340×360 记事板。
 * 速记不归属项目；支持直接 Ctrl+V 粘贴图片/文件路径，也能点击附件预览；
 * 底部拖拽条上滑收起。
 */
export function Widget() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [detailEditing, setDetailEditing] = useState(false);
  const [detailDraft, setDetailDraft] = useState("");
  const [detailCopied, setDetailCopied] = useState(false);

  const dragStart = useRef<number | null>(null);
  const dragged = useRef(false);
  const resizeRef = useRef<{ y: number; height: number; sent: number } | null>(null);

  const notify = (kind: Flash["kind"], message: string) => {
    setFlash({ kind, message });
  };

  const intake = useAttachmentIntake(
    (items) => setAttachments((list) => [...list, ...items]),
    notify,
  );

  const load = () =>
    api
      .snapshot()
      .then(setSnapshot)
      .catch(() => {});

  useEffect(() => {
    api.setWidgetExpanded(false).catch(() => {});
    load();
    const unLedger = listen("ledger-changed", () => load());
    // 隐藏后再显示：后端把窗口尺寸放回收起态（200×10）并发出 widget-shown。
    // 这里必须把前端的展开状态一起复位，否则 React 仍按展开面板渲染，
    // 内容被 10px 高的窗口裁掉，再点细条也会被 `if (expanded) return` 拦住。
    const unShown = listen("widget-shown", () => {
      setExpanded(false);
      api.setWidgetExpanded(false).catch(() => {});
    });
    return () => {
      unLedger.then((fn) => fn());
      unShown.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 2600);
    return () => window.clearTimeout(timer);
  }, [flash]);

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

  // 底部横杠：上下拖动调整展开面板高度（仅本次运行生效）。窗口锚定顶部，
  // 因此用起始高度加上鼠标位移即可；40ms 节流避免每一步都触发 IPC。
  const startResize = (event: React.PointerEvent) => {
    resizeRef.current = {
      y: event.clientY,
      height: window.innerHeight,
      sent: 0,
    };
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best effort.
    }
  };

  const moveResize = (event: React.PointerEvent) => {
    const state = resizeRef.current;
    if (!state) return;
    const now = Date.now();
    if (now - state.sent < 40) return;
    state.sent = now;
    const next = Math.round(state.height + (event.clientY - state.y));
    api.setWidgetHeight(next).catch(() => {});
  };

  const endResize = () => {
    resizeRef.current = null;
  };

  const pickFiles = async () => {
    try {
      const selected = await open({
        multiple: true,
        title: "选择图片、视频或任意文件",
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length === 0) return;
      const items = await api.importAttachments(paths);
      if (items.length > 0) {
        setAttachments((list) => [...list, ...items]);
        notify("ok", `已添加 ${items.length} 个附件`);
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const submit = async () => {
    if (busy || intake.importing) return;
    const content =
      text.trim() ||
      (attachments.length > 0
        ? attachments.length === 1
          ? attachments[0].name
          : `附件：${attachments.map((item) => item.name).join("、")}`
        : "");
    if (!content) return;
    setBusy(true);
    try {
      await api.appendNote("", "quick_note", content, attachments);
      setText("");
      setAttachments([]);
      await load();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleNote = async (note: LedgerEntry, done: boolean) => {
    try {
      if (done) {
        // 打勾即完成：直接删除对应速记，组件里不再保留已完成项。
        // 不再先写一条 note_update —— 速记一删它就成孤儿，账本只增不减。
        await api.deleteEntry(note.id);
      } else {
        await api.setNoteStatus(note.id, false);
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

  const openDetail = (next: DetailView) => {
    setDetailEditing(false);
    setDetailDraft(next.text);
    setDetailCopied(false);
    setDetail(next);
  };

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
              <button
                className="island-icon-btn"
                title="退出 Log Trace（含桌面组件）"
                onClick={() => {
                  if (window.confirm("退出 Log Trace？正在运行的 Agent 会在后台跑完后再退出。")) {
                    void api.quitGracefully();
                  }
                }}
              >
                <Power size={14} />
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
              onPaste={intake.onPaste}
              onDragOver={intake.onDragOver}
              onDragLeave={intake.onDragLeave}
              onDrop={intake.onDrop}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={
                attachments.length > 0
                  ? "补充说明（可选）…"
                  : "记一条，可 Ctrl+V 粘贴图片/文件…"
              }
            />
            <button
              type="button"
              className="island-attach"
              onClick={() => void pickFiles()}
              disabled={busy || intake.importing}
              title="添加附件（也可以直接 Ctrl+V 粘贴图片、文件路径或拖入）"
            >
              <Paperclip size={14} />
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={
                busy || intake.importing || (!text.trim() && attachments.length === 0)
              }
              title="保存"
            >
              <Plus size={16} />
            </button>
          </div>

          {attachments.length > 0 ? (
            <div className="island-attachments">
              <AttachmentChips
                items={attachments}
                onPreview={setPreview}
                onRemove={(index) =>
                  setAttachments((list) => list.filter((_, i) => i !== index))
                }
              />
            </div>
          ) : null}

          {intake.importing ? (
            <div className="island-flash">正在导入附件…</div>
          ) : flash ? (
            <div className={`island-flash ${flash.kind}`}>{flash.message}</div>
          ) : null}

          <div className="island-list island-list-fill">
            {notes.length === 0 ? (
              <div className="island-empty">还没有速记</div>
            ) : (
              notes.map((note) => {
                const done = Boolean(doneState.get(note.id));
                const count = note.attachments?.length ?? 0;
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
                        openDetail({
                          title: "速记详情",
                          text: noteTitle(note),
                          time: timeAgo(note.timestamp),
                          noteId: note.id,
                          attachments: note.attachments ?? [],
                        })
                      }
                    >
                      <span>{noteTitle(note)}</span>
                      <em>
                        {timeAgo(note.timestamp)}
                        {count > 0 ? ` · ${count} 个附件` : ""}
                      </em>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div
            className="island-grab"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={collapse}
            title="拖动调整高度 · 双击收起"
          >
            <i />
          </div>
        </div>
      )}

      {detail && (
        <Modal
          title={detail.title}
          onClose={() => setDetail(null)}
          wide
          footer={
            <div className="dialog-actions">
              <button
                className="btn sm ghost"
                onClick={() => {
                  void copyText(detail.text).then((ok) => {
                    if (ok) {
                      setDetailCopied(true);
                      setTimeout(() => setDetailCopied(false), 1600);
                    }
                  });
                }}
              >
                {detailCopied ? "已复制" : "复制"}
              </button>
              {detail.noteId ? (
                <>
                  <button
                    className="btn sm"
                    onClick={() => setDetailEditing((prev) => !prev)}
                  >
                    {detailEditing ? "取消编辑" : "编辑"}
                  </button>
                  {detailEditing ? (
                    <button
                      className="btn sm primary"
                      disabled={!detailDraft.trim()}
                      onClick={async () => {
                        if (!detail.noteId || !detailDraft.trim()) return;
                        try {
                          await api.updateNote(detail.noteId, detailDraft.trim());
                          setDetail({ ...detail, text: detailDraft.trim() });
                          setDetailEditing(false);
                          await load();
                        } catch {
                          // Keep the draft so the user can retry.
                        }
                      }}
                    >
                      保存
                    </button>
                  ) : null}
                </>
              ) : null}
            </div>
          }
        >
          {detail.time && !detailEditing ? (
            <div className="island-detail-time">{detail.time}</div>
          ) : null}
          {detailEditing ? (
            <textarea
              className="textarea"
              value={detailDraft}
              onChange={(event) => setDetailDraft(event.target.value)}
              rows={6}
              autoFocus
            />
          ) : (
            <div className="island-detail">{detail.text}</div>
          )}
          {!detailEditing && detail.attachments && detail.attachments.length > 0 ? (
            <div className="island-detail-attachments">
              <AttachmentChips items={detail.attachments} onPreview={setPreview} />
            </div>
          ) : null}
        </Modal>
      )}

      <AttachmentPreview item={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
