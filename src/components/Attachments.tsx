import { useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { File, FileImage, FileVideo, Paperclip, X } from "lucide-react";
import type { Attachment } from "../lib/types";
import { api, errText } from "../lib/api";
import { Modal } from "./Modal";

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
        title: "选择图片、视频或文件",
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
            extensions: ["pdf", "md", "txt", "json", "csv", "toml", "yaml", "yml"],
          },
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
      title="添加图片、视频或文件"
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
