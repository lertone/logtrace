import type { CSSProperties } from "react";
import { Trash2 } from "lucide-react";
import type { LedgerEntry } from "../lib/types";
import { fmtDateTime, kindMeta, timeAgo } from "../lib/format";

const toneColor: Record<string, string> = {
  accent: "var(--accent)",
  ok: "var(--ok)",
  warn: "var(--warn)",
  danger: "var(--danger)",
  violet: "var(--violet)",
  info: "var(--info)",
  muted: "var(--text-3)",
};

export function Timeline({
  entries,
  showProject = true,
  onDelete,
}: {
  entries: LedgerEntry[];
  showProject?: boolean;
  onDelete?: (entry: LedgerEntry) => void;
}) {
  if (entries.length === 0) {
    return <div className="muted small" style={{ padding: "14px 0" }}>暂无活动记录</div>;
  }
  return (
    <div className="timeline">
      {entries.map((e) => {
        const meta = kindMeta(e.kind);
        return (
          <div className="tl-item" key={e.id} title={e.summary}>
            <span className="tl-dot" style={{ "--tone": toneColor[meta.tone] } as CSSProperties} />
            <div className="tl-body">
              <div
                className="tl-title"
                data-expandable
                data-expandable-title={`${meta.label}详情`}
              >
                {e.summary || e.message || e.content || "（无摘要）"}
              </div>
              <div className="tl-sub">
                <span className="chip muted" style={{ padding: "0 6px", fontSize: 9.5 }}>
                  {meta.label}
                </span>
                {showProject && e.project && <span>{e.project}</span>}
                <span>{e.agent || "未知 Agent"}</span>
                {e.versionTag && e.versionTag !== "unversioned" && (
                  <span className="mono">{e.versionTag}</span>
                )}
                <span className="right" title={fmtDateTime(e.timestamp)}>
                  {timeAgo(e.timestamp)}
                </span>
                {onDelete && (
                  <button
                    className="tl-del"
                    title="删除这条记录"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onDelete(e);
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
