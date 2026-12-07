import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";
import { attachZoneProps, registerDropZone } from "../lib/drag-drop";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { File, FileImage, FileVideo, Paperclip, X } from "lucide-react";
import type { Attachment } from "../lib/types";
import { api, errText } from "../lib/api";
import { Modal } from "./Modal";

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Paste and drag-and-drop intake shared by every text input that accepts
 * attachments. Clipboard images and dropped files arrive as blobs instead of
 * paths, so the bytes are base64-encoded and written by the backend.
 */
export function useAttachmentIntake(
  onPicked: (items: Attachment[]) => void,
  notify: (kind: "ok" | "error" | "info", message: string) => void,
  zoneId?: string,
) {
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const pickedRef = useRef(onPicked);
  pickedRef.current = onPicked;

  useEffect(() => {
    if (!zoneId) return;
    return registerDropZone(zoneId, (items) => pickedRef.current(items));
  }, [zoneId]);

  const importFiles = async (files: File[]) => {
    const valid = files.filter((file) => file.size > 0);
    if (valid.length === 0) return;
    setImporting(true);
    try {
      const imported: Attachment[] = [];
      for (const file of valid) {
        const data = await fileToDataUrl(file);
        imported.push(
          await api.importAttachmentData(
            file.name || "粘贴附件",
            file.type || "",
            data,
          ),
        );
      }
      if (imported.length > 0) {
        onPicked(imported);
        notify("ok", `已添加 ${imported.length} 个附件`);
      }
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setImporting(false);
    }
  };

  const filesFromClipboard = (event: ClipboardEvent<HTMLElement>) => {
    const data = event.clipboardData;
    const files = data ? Array.from(data.files ?? []) : [];
    if (files.length === 0 && data) {
      for (const item of Array.from(data.items ?? [])) {
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    return files;
  };

  return {
    dragging,
    importing,
    importFiles,
    zoneProps: attachZoneProps(zoneId),
    onPaste: (event: ClipboardEvent<HTMLElement>) => {
      const files = filesFromClipboard(event);
      if (files.length === 0) return;
      event.preventDefault();
      void importFiles(files);
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (event: DragEvent<HTMLElement>) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      setDragging(false);
      if (files.length === 0) return;
      event.preventDefault();
      void importFiles(files);
    },
  };
}

/** Markdown reference appended to persona/skill/instruction text. */
export function appendAttachmentRefs(
  content: string,
  items: Attachment[],
): string {
  if (items.length === 0) return content;
  const lines = items.map((item) =>
    item.kind === "image"
      ? `![${item.name}](${item.path})`
      : `[${item.name}](${item.path})`,
  );
  const block = `附件：\n${lines.join("\n")}`;
  return content.trim()
    ? `${content.replace(/\s+$/, "")}\n\n${block}`
    : block;
}

export function AttachmentIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  if (kind === "image") return <FileImage size={size} />;
  if (kind === "video") return <FileVideo size={size} />;
  return <File size={size} />;
}

export function AttachmentChips({
  items,
  onRemove,
  onPreview,
}: {
  items: Attachment[];
  onRemove?: (index: number) => void;
  onPreview: (item: Attachment) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="attachment-chips">
      {items.map((item, index) => (
        <span
          key={`${item.path}-${index}`}
          className={`attachment-chip ${item.kind}`}
          title={`${item.name} · 点击预览`}
          role="button"
          tabIndex={0}
          onClick={() => onPreview(item)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onPreview(item);
            }
          }}
        >
          <AttachmentIcon kind={item.kind} />
          <span className="attachment-name">{item.name}</span>
          {onRemove && (
            <button
              type="button"
              className="attachment-remove"
              title="移除附件"
              onClick={(event) => {
                event.stopPropagation();
                onRemove(index);
              }}
            >
              <X size={11} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

export function AttachmentPickerButton({
  onPicked,
  notify,
  disabled,
  label = "附件",
}: {
  onPicked: (items: Attachment[]) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    try {
      const selected = await open({
        multiple: true,
        title: "选择图片、视频或任意文件（PDF、Word、Markdown 等）",
        filters: [
          {
            name: "图片与视频",
            extensions: [
              "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "heic",
              "mp4", "webm", "mov", "mkv", "avi", "m4v",
            ],
          },
          {
            name: "文档与文本",
            extensions: [
              "pdf", "md", "txt", "json", "csv", "toml", "yaml", "yml",
              "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rtf", "log",
            ],
          },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length === 0) return;
      setBusy(true);
      const items = await api.importAttachments(paths);
      onPicked(items);
      notify("ok", `已添加 ${items.length} 个附件`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className="btn ghost sm attachment-pick"
      onClick={pick}
      disabled={disabled || busy}
      title="添加图片、视频或任意文件（PDF、Word、Markdown 等）"
    >
      <Paperclip size={12} /> {busy ? "导入中…" : label}
    </button>
  );
}

export function AttachmentPreview({
  item,
  onClose,
}: {
  item: Attachment | null;
  onClose: () => void;
}) {
  if (!item) return null;
  const src = convertFileSrc(item.path);
  return (
    <Modal
      title={item.name}
      subtitle={`${item.kind === "image" ? "图片" : item.kind === "video" ? "视频" : "文件"} · ${(item.size / 1024).toFixed(0)} KB`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            关闭
          </button>
          <button className="btn" onClick={() => api.openPath(item.path)}>
            用系统打开
          </button>
        </>
      }
    >
      {item.kind === "image" ? (
        <img className="attachment-preview-image" src={src} alt={item.name} />
      ) : item.kind === "video" ? (
        <video className="attachment-preview-video" src={src} controls autoPlay />
      ) : (
        <div className="attachment-preview-file">
          <File size={42} />
          <strong>{item.name}</strong>
          <p className="muted small">
            这个类型不能内嵌预览，可以交给系统默认程序打开。
          </p>
          <p className="mono small muted" style={{ wordBreak: "break-all" }}>
            {item.path}
          </p>
        </div>
      )}
    </Modal>
  );
}
