import { useMemo, useState } from "react";
import type { LedgerEntry } from "../lib/types";
import { kindMeta } from "../lib/format";
import { Modal } from "./Modal";
import { Timeline } from "./Timeline";

export function ActivityHistory({ entries, onClose }: { entries: LedgerEntry[]; onClose: () => void }) {
  const [project, setProject] = useState("");
  const [kind, setKind] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const projects = useMemo(() => [...new Set(entries.map(entry => entry.project).filter(Boolean))].sort(), [entries]);
  const kinds = useMemo(() => [...new Set(entries.map(entry => entry.kind).filter(Boolean))].sort(), [entries]);
  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter(entry => (!project || project === entry.project) && (!kind || kind === entry.kind) &&
      (!needle || [entry.agent, entry.summary, entry.message, entry.content, entry.versionTag, entry.todoId]
        .some(value => typeof value === "string" && value.toLowerCase().includes(needle))));
  }, [entries, query, project, kind]);
  return <Modal title="项目历程" wide onClose={onClose} subtitle={`在最近 ${entries.length} 条记录中匹配到 ${results.length} 条`}>
    <div className="history-filters" onChange={() => setLimit(40)}>
      <input className="input" type="search" placeholder="搜索 Agent、摘要、版本或待办编号" value={query}
        onChange={event => setQuery(event.target.value)} />
      <select className="input" aria-label="历程项目" value={project} onChange={event => setProject(event.target.value)}>
        <option value="">全部项目</option>
        {projects.map(name => <option key={name}>{name}</option>)}
      </select>
      <select className="input" aria-label="历程类型" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部类型</option>
        {kinds.map(value => <option key={value} value={value}>{kindMeta(value).label}</option>)}
      </select>
    </div>
    <Timeline entries={results.slice(0, limit)} />
    {results.length > limit && <button className="btn sm" onClick={() => setLimit(limit + 40)}>加载更多 · 还有 {results.length - limit} 条</button>}
  </Modal>;
}
