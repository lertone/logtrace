import { useEffect, useState } from "react";
import { Check, Copy, Pencil } from "lucide-react";
import { Modal } from "./Modal";
import { EntryAttachmentsEditor, useAttachmentIntake } from "./Attachments";
import { api, errText } from "../lib/api";
import { copyText } from "../lib/format";
import type { Attachment } from "../lib/types";

interface Detail {
  title: string;
  text: string;
  kind?: string;
  id?: string;
}

/**
 * Lines clamped by CSS hide the overflow. Any element marked with
 * `data-expandable` becomes clickable and opens the full text in a modal.
 * The element can provide `data-expandable-title`, `data-expandable-text`,
 * `data-entry-kind` and `data-entry-id`; the last two enable inline editing.
 */
export function TruncationDetailHost() {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // 粘贴附件后让编辑器重新挂载，拿到最新列表。
  const [attachVersion, setAttachVersion] = useState(0);

  // 编辑框里 Ctrl+V 粘贴截图/文件或路径，直接追加为这条记录的附件。
  const intake = useAttachmentIntake(
    (items) => {
      if (!detail?.id) return;
      void api
        .updateEntryAttachments(
          detail.id,
          attachments.map((item) => item.path),
          items.map((item) => item.path),
        )
        .then((next) => {
          setAttachments(next);
          setAttachVersion((value) => value + 1);
        })
        .catch((e) => setError(errText(e)));
    },
    (kind, message) => {
      if (kind === "error") setError(message);
    },
  );

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const node = target?.closest<HTMLElement>("[data-expandable]");
      if (!node) return;
      // Do not hijack clicks on interactive controls inside the row.
      if (target?.closest("button,a,input,textarea,select")) return;
      const text =
        node.getAttribute("data-expandable-text") || node.textContent || "";
      if (!text.trim()) return;
      setEditing(false);
      setError("");
      setDetail({
        title: node.getAttribute("data-expandable-title") || "详情",
        text: text.trim(),
        kind: node.getAttribute("data-entry-kind") || undefined,
        id: node.getAttribute("data-entry-id") || undefined,
      });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // 全局搜索命中待办 / 账本时，直接弹出对应详情，而不是只跳到列表页。
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<Detail>).detail;
      if (!detail?.text) return;
      setDetail(detail);
      setDraft(detail.text);
      setEditing(false);
      setError("");
      setAttachments([]);
    };
    window.addEventListener("logtrace:open-detail", onOpen as EventListener);
    return () => window.removeEventListener("logtrace:open-detail", onOpen as EventListener);
  }, []);

  if (!detail) return null;

  const copy = async () => {
    const ok = await copyText(detail.text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } else {
      setError("复制失败，请手动选中文本复制");
    }
  };

  const save = async () => {
    const text = draft.trim();
    if (!text || !detail.id || !detail.kind) return;
    setBusy(true);
    setError("");
    try {
      if (detail.kind === "todo") {
        await api.editTodoContent(detail.id, text);
      } else {
        await api.updateNote(detail.id, text);
      }
      window.dispatchEvent(new Event("logtrace:refresh"));
      setDetail({ ...detail, text });
      setEditing(false);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={detail.title}
      onClose={() => setDetail(null)}
      wide
      footer={
        <div className="dialog-actions">
          <button className="btn sm ghost" onClick={() => void copy()}>
            {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "已复制" : "复制"}
          </button>
          {detail.kind && detail.id ? (
            <button
              className="btn sm"
              onClick={() => {
                setDraft(detail.text);
                setError("");
                const next = !editing;
                setEditing(next);
                if (next && detail.id) {
                  void api
                    .entryAttachments(detail.id)
                    .then(setAttachments)
                    .catch(() => setAttachments([]));
                }
              }}
            >
              <Pencil size={13} /> {editing ? "取消编辑" : "编辑"}
            </button>
          ) : null}
          {editing ? (
            <button className="btn sm primary" disabled={busy || !draft.trim()} onClick={() => void save()}>
              {busy ? "保存中…" : "保存"}
            </button>
          ) : null}
        </div>
      }
    >
      {editing ? (
        <>
          <textarea
            className="textarea"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={intake.onPaste}
            placeholder="可粘贴截图、文件或本地路径，会自动加到附件里"
            rows={10}
            style={{ minHeight: 220, maxHeight: "46vh" }}
            autoFocus
          />
          {detail.id ? (
            <EntryAttachmentsEditor
              key={`${detail.id}-${attachVersion}`}
              entryId={detail.id}
              initial={attachments}
              notify={(kind, message) => {
                if (kind === "error") setError(message);
              }}
            />
          ) : null}
          {error ? <div className="muted small" style={{ color: "var(--danger)" }}>{error}</div> : null}
        </>
      ) : (
        <div className="truncation-detail">{detail.text}</div>
      )}
    </Modal>
  );
}
