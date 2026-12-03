import { useState } from "react";
import { NotebookPen } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";
import type { Snapshot } from "../lib/types";

export function QuickCapture({
  snapshot,
  onClose,
  onDone,
  notify,
}: {
  snapshot: Snapshot;
  onClose: () => void;
  onDone: () => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [projectId, setProjectId] = useState(snapshot.projects[0]?.id ?? "");
  const [kind, setKind] = useState<"quick_note" | "todo" | "instruction">("quick_note");
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!content.trim() || !projectId) return;
    setBusy(true);
    try {
      if (kind === "instruction") {
        await api.appendBrief(projectId, content);
        notify("ok", "已写入项目 Inbox，Agent 下次会话开始时读取");
      } else {
        await api.appendNote(projectId, kind, content);
        notify("ok", kind === "todo" ? "待办已写入账本" : "速记已写入账本");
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
          <button
            className="btn primary"
            onClick={submit}
            disabled={busy || !content.trim() || !projectId}
          >
            <NotebookPen size={14} /> {busy ? "写入中…" : kindLabel}
          </button>
        </>
      }
    >
      {snapshot.projects.length === 0 ? (
        <p className="muted" style={{ fontSize: 12 }}>
          还没有登记项目。请先在「项目与注入」中添加一个项目目录。
        </p>
      ) : (
        <>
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
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
              }}
            />
          </div>
        </>
      )}
    </Modal>
  );
}
