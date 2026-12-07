import { useState } from "react";
import { NotebookPen, Rocket } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";
import type { Attachment, Snapshot } from "../lib/types";
import {
  AttachmentChips,
  AttachmentPickerButton,
  AttachmentPreview,
  useAttachmentIntake,
} from "./Attachments";

export function QuickCapture({
  snapshot,
  initialKind = "quick_note",
  initialProjectId,
  onClose,
  onDone,
  notify,
}: {
  snapshot: Snapshot;
  initialKind?: "quick_note" | "todo" | "instruction";
  initialProjectId?: string;
  onClose: () => void;
  onDone: () => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [projectId, setProjectId] = useState(
    initialProjectId || snapshot.projects[0]?.id || "",
  );
  const [kind, setKind] = useState<"quick_note" | "todo" | "instruction">(initialKind);
  const [content, setContent] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [busy, setBusy] = useState(false);
  const intake = useAttachmentIntake(
    (items) => {
      if (kind === "instruction") return;
      setAttachments((list) => [...list, ...items]);
    },
    notify,
    "quick-capture",
  );

  const submit = async (runNow = false) => {
    const needsProject = kind !== "quick_note";
    if (!content.trim() || (needsProject && !projectId)) return;
    setBusy(true);
    try {
      if (kind === "instruction") {
        const brief =
          attachments.length > 0
            ? `${content}\n\n附件：\n${attachments.map((item) => `- ${item.path}`).join("\n")}`
            : content;
        await api.appendBrief(projectId, brief);
        notify("ok", "已写入项目 Inbox，Agent 下次会话开始时读取");
      } else {
        // Notes are a global notebook now; only todos/instructions need a project.
        const entry = await api.appendNote(
          kind === "quick_note" ? "" : projectId,
          kind,
          content,
          attachments,
        );
        if (runNow && kind === "todo") {
          const message = await api.runTodo(entry.id);
          notify("ok", `待办已创建并开始执行：${message}`);
        } else {
          notify("ok", kind === "todo" ? "待办已写入账本" : "速记已写入账本");
        }
      }
      onDone();
      onClose();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const kindLabel =
    kind === "instruction" ? "写入 Inbox" : kind === "todo" ? "写入待办" : "写入账本";

  return (
    <Modal
      title="速记 / 待办 / 项目指令"
      subtitle="速记与待办写入本地账本；项目指令写入 Inbox，Agent 下次会话读取"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          {kind === "todo" ? (
            <>
              <button
                className="btn"
                onClick={() => submit(false)}
                disabled={busy || !content.trim() || !projectId}
              >
                <NotebookPen size={14} /> {busy ? "写入中…" : "仅写入待办"}
              </button>
              <button
                className="btn primary"
                onClick={() => submit(true)}
                disabled={busy || !content.trim() || !projectId}
                title="创建后立即交给项目默认 Agent 执行"
              >
                <Rocket size={14} /> {busy ? "执行中…" : "直接执行"}
              </button>
            </>
          ) : (
            <button
              className="btn primary"
              onClick={() => submit(false)}
              disabled={busy || !content.trim() || (kind !== "quick_note" && !projectId)}
            >
              <NotebookPen size={14} /> {busy ? "写入中…" : kindLabel}
            </button>
          )}
        </>
      }
    >
      {snapshot.projects.length === 0 && kind !== "quick_note" ? (
        <p className="muted" style={{ fontSize: 12 }}>
          还没有登记项目。请先在「项目与注入」中添加一个项目目录。
        </p>
      ) : null}
      <>
          {kind !== "quick_note" ? (
            <div className="field">
              <label>归属项目</label>
              <select className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {snapshot.projects.map((p) => (
                  <option key={p.id} value={p.id} title={p.name}>
                    {p.alias || p.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="field">
            <label>类型</label>
            <div className="seg">
              <button
                className={kind === "quick_note" ? "active" : ""}
                onClick={() => setKind("quick_note")}
              >
                速记
              </button>
              <button className={kind === "todo" ? "active" : ""} onClick={() => setKind("todo")}>
                待办
              </button>
              <button
                className={kind === "instruction" ? "active" : ""}
                onClick={() => setKind("instruction")}
              >
                指令
              </button>
            </div>
          </div>
          <div className="field">
            <label>
              内容{" "}
              <span className="muted">
                {kind === "instruction"
                  ? "写入 ~/.agent-ledger/inbox/，Agent 会话开始时读取"
                  : "写入 ledger.jsonl，不经过 AI"}
              </span>
            </label>
            <textarea
              className="textarea"
              {...intake.zoneProps}
              autoFocus
              placeholder={
                kind === "instruction"
                  ? "交代给 Agent：目标、约束、不要做什么、优先处理什么…"
                  : kind === "todo"
                    ? "下一步要做什么…"
                    : "临时想法、决策、提醒…"
              }
              value={content}
              onChange={(e) => setContent(e.target.value)}
              onPaste={kind === "instruction" ? undefined : intake.onPaste}
              onDragOver={kind === "instruction" ? undefined : intake.onDragOver}
              onDragLeave={kind === "instruction" ? undefined : intake.onDragLeave}
              onDrop={kind === "instruction" ? undefined : intake.onDrop}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
              }}
            />
          </div>
          <div className="field">
            <label>
              附件{" "}
              <span className="muted">图片 / 视频 / 文件，用类型图标展示，点击预览</span>
            </label>
            <div className="attachment-compose-row">
              <AttachmentPickerButton
                notify={notify}
                disabled={busy || kind === "instruction"}
                onPicked={(items) => setAttachments((list) => [...list, ...items])}
              />
              <span className="muted small">
                {kind === "instruction"
                  ? "项目指令只写路径，不导入附件"
                  : "可直接粘贴或拖入图片、视频、PDF、Word、md 等文件；会复制到账本附件目录，执行时把路径交给 Agent"}
              </span>
            </div>
            <AttachmentChips
              items={attachments}
              onPreview={setPreview}
              onRemove={(index) =>
                setAttachments((list) => list.filter((_, i) => i !== index))
              }
            />
          </div>
        </>
      <AttachmentPreview item={preview} onClose={() => setPreview(null)} />
    </Modal>
  );
}
