import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, FolderCog, ListTodo, Loader2, MessageSquare, Search, X } from "lucide-react";
import type { SearchHit, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";

const GROUPS: { kind: string; label: string }[] = [
  { kind: "project", label: "项目" },
  { kind: "session", label: "Agent 对话" },
  { kind: "todo", label: "待办" },
  { kind: "entry", label: "账本" },
];

function iconFor(kind: string) {
  if (kind === "project") return FolderCog;
  if (kind === "todo") return ListTodo;
  if (kind === "session") return MessageSquare;
  return FileText;
}

/** 全局搜索：项目、待办、账本与所有 Agent 会话正文。 */
export function GlobalSearch({
  snapshot,
  onClose,
  onOpenProject,
  onOpenTodo,
  onOpenEntry,
  onOpenSession,
}: {
  snapshot: Snapshot;
  onClose: () => void;
  onOpenProject: (projectId: string) => void;
  onOpenTodo: (hit: SearchHit) => void;
  onOpenEntry: (hit: SearchHit) => void;
  onOpenSession: (hit: SearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const keyword = query.trim();
    if (keyword.length < 2) {
      setHits([]);
      setError("");
      return;
    }
    let alive = true;
    setBusy(true);
    const timer = window.setTimeout(async () => {
      try {
        const list = await api.globalSearch(keyword, 40);
        if (alive) {
          setHits(list);
          setError("");
        }
      } catch (e) {
        if (alive) setError(errText(e));
      } finally {
        if (alive) setBusy(false);
      }
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const grouped = useMemo(() => {
    return GROUPS.map((group) => ({
      ...group,
      items: hits.filter((hit) => hit.kind === group.kind),
    })).filter((group) => group.items.length > 0);
  }, [hits]);

  const open = (hit: SearchHit) => {
    if (hit.kind === "project") {
      const id =
        hit.projectId ||
        snapshot.projects.find((project) => project.name === hit.project)?.id ||
        "";
      onOpenProject(id);
      return;
    }
    if (hit.kind === "todo") {
      onOpenTodo(hit);
      return;
    }
    if (hit.kind === "session") {
      onOpenSession(hit);
      return;
    }
    onOpenEntry(hit);
  };

  return (
    <div className="global-search-scrim" onClick={onClose}>
      <div className="global-search" onClick={(event) => event.stopPropagation()}>
        <header className="global-search-head">
          <Search size={15} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索项目、待办、账本和所有 Agent 对话…"
          />
          {busy ? <Loader2 size={14} className="spin" /> : null}
          <button className="icon-btn" onClick={onClose} aria-label="关闭搜索">
            <X size={14} />
          </button>
        </header>

        <div className="global-search-body">
          {query.trim().length < 2 ? (
            <p className="global-search-hint">
              输入至少两个字。会同时检索项目名称/备注、待办、账本以及最近的 Agent 对话正文。
            </p>
          ) : error ? (
            <p className="global-search-error">{error}</p>
          ) : grouped.length === 0 && !busy ? (
            <p className="global-search-hint">没有找到「{query.trim()}」相关内容。</p>
          ) : (
            grouped.map((group) => (
              <section className="global-search-group" key={group.kind}>
                <h4>{group.label}</h4>
                {group.items.map((hit, index) => {
                  const Icon = iconFor(hit.kind);
                  return (
                    <button
                      className="global-search-row"
                      key={`${hit.kind}-${hit.sessionId}-${index}`}
                      onClick={() => open(hit)}
                    >
                      <Icon size={13} />
                      <span className="global-search-row-main">
                        <strong>{hit.title || "（无标题）"}</strong>
                        <span>{hit.subtitle}</span>
                      </span>
                    </button>
                  );
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
