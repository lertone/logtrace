import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownWideNarrow, FolderOpen, Search, X } from "lucide-react";
import type { DetectedAgent, ProjectFileHit } from "../lib/types";
import { api } from "../lib/api";

export type ProjectSortMode = "default" | "tokens" | "time" | "count";

const SORT_LABELS: Record<ProjectSortMode, string> = {
  default: "默认",
  tokens: "Token 消耗",
  time: "耗时",
  count: "累计次数",
};

export function ProjectSearchBar({
  query,
  onQuery,
  sortMode,
  onSortMode,
  agents,
  agentFilter,
  onAgentFilter,
  showAgentFilter = true,
  onOpenPath,
}: {
  query: string;
  onQuery: (value: string) => void;
  sortMode: ProjectSortMode;
  onSortMode: (value: ProjectSortMode) => void;
  agents?: DetectedAgent[];
  agentFilter?: string;
  onAgentFilter?: (value: string) => void;
  showAgentFilter?: boolean;
  onOpenPath: (path: string) => void;
}) {
  const [hits, setHits] = useState<ProjectFileHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const seq = useRef(0);
  const trimmed = query.trim();

  useEffect(() => {
    const current = ++seq.current;
    if (trimmed.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .searchProjectFiles(trimmed, 60)
        .then((list) => {
          if (seq.current === current) setHits(list);
        })
        .catch(() => {
          if (seq.current === current) setHits([]);
        })
        .finally(() => {
          if (seq.current === current) setSearching(false);
        });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  useEffect(() => {
    if (!sortOpen) return;
    const close = () => setSortOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [sortOpen]);

  const installed = useMemo(
    () => (agents ?? []).filter((agent) => agent.installed),
    [agents],
  );

  return (
    <div className="project-search-bar" data-no-detail>
      <div className="project-search-input">
        <Search size={13} />
        <input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="搜索项目名、显示名或项目内文件…"
        />
        {query ? (
          <button
            className="icon-btn"
            title="清空"
            onClick={() => onQuery("")}
          >
            <X size={12} />
          </button>
        ) : null}
      </div>

      <div className="project-sort" onPointerDown={(event) => event.stopPropagation()}>
        <button
          className="btn ghost sm"
          onClick={() => setSortOpen((open) => !open)}
          title="排序方式"
        >
          <ArrowDownWideNarrow size={12} /> {SORT_LABELS[sortMode]}
        </button>
        {sortOpen && (
          <div className="project-sort-menu">
            {(Object.keys(SORT_LABELS) as ProjectSortMode[]).map((mode) => (
              <button
                key={mode}
                className={mode === sortMode ? "active" : ""}
                onClick={() => {
                  onSortMode(mode);
                  setSortOpen(false);
                }}
              >
                {SORT_LABELS[mode]}
              </button>
            ))}
          </div>
        )}
      </div>

      {showAgentFilter && onAgentFilter ? (
        <select
          className="input project-agent-filter"
          value={agentFilter ?? ""}
          onChange={(event) => onAgentFilter(event.target.value)}
          title="按 Agent 筛选"
        >
          <option value="">全部 Agent</option>
          {installed.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      ) : null}

      {trimmed.length >= 2 && (searching || hits.length > 0) && (
        <div className="project-file-hits">
          <div className="project-file-hits-head">
            <span>{searching ? "正在搜索项目文件…" : `文件匹配 ${hits.length}`}</span>
            <span className="muted">点击打开文件</span>
          </div>
          {hits.map((hit) => (
            <button
              key={hit.path}
              className="project-file-hit"
              title={hit.path}
              onClick={() => onOpenPath(hit.path)}
            >
              <FolderOpen size={12} />
              <span className="hit-project">{hit.projectName}</span>
              <span className="hit-path mono">{hit.relative}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
