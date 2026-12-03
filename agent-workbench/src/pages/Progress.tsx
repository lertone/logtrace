import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Github,
  History,
  LineChart as LineIcon,
  RefreshCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { GitCommit, GithubRepoData, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import {
  copyText,
  fmtDate,
  fmtDateTime,
  fmtTime,
  fmtTokens,
  kindMeta,
  projectLabel,
  timeAgo,
} from "../lib/format";

function ChartTip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  const e = point.entry;
  const meta = kindMeta(e.kind);
  return (
    <div className="tooltip-card">
      <strong>{e.summary || e.message || "（无摘要）"}</strong>
      <span>
        {e.agent} · {fmtDateTime(e.timestamp)}
      </span>
      <br />
      <span>
        {meta.label}
        {e.versionTag && e.versionTag !== "unversioned" ? ` · ${e.versionTag}` : ""}
      </span>
      {e.changeScale && (
        <>
          <br />
          <span>
            改动 +{e.changeScale.lines} 行 / {e.changeScale.files} 文件
          </span>
        </>
      )}
    </div>
  );
}

/// One number per task so spikes are visible: changed lines dominate, files
/// add weight because touching many files is usually a bigger change.
function impactOf(entry: {
  changeScale?: { lines: number; files: number } | null;
  filesTouched?: string[];
}) {
  const scale = entry.changeScale;
  if (scale && (scale.lines > 0 || scale.files > 0)) {
    return Math.max(1, scale.lines + scale.files * 6);
  }
  if (entry.filesTouched && entry.filesTouched.length > 0) {
    return Math.max(1, entry.filesTouched.length * 6);
  }
  return 1;
}

function CommitTip({ active, payload }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const commit = payload[0].payload.commit as GitCommit;
  if (!commit) return null;
  return (
    <div className="tooltip-card">
      <strong>{commit.subject}</strong>
      <span>
        {commit.short} · {commit.author}
      </span>
      <br />
      <span>{commit.date}</span>
    </div>
  );
}

export function Progress({
  snapshot,
  selectedProjectId,
  onSelectProject,
  onOpenPath,
  notify,
}: {
  snapshot: Snapshot;
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  onOpenPath: (path: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [metric, setMetric] = useState<"impact" | "records" | "versions">("impact");
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [ghData, setGhData] = useState<GithubRepoData | null>(null);
  const [ghLoading, setGhLoading] = useState(false);
  const commitSeq = useRef(0);

  const project =
    snapshot.projects.find((p) => p.id === selectedProjectId) ?? snapshot.projects[0];

  const loadGithub = async () => {
    if (!project) return;
    setGhLoading(true);
    try {
      const data = await api.githubRepo(project.id);
      setGhData(data);
      notify("ok", `GitHub 同步完成：${data.owner}/${data.repo}`);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setGhLoading(false);
    }
  };

  const projectEntries = useMemo(() => {
    if (!project) return [];
    return snapshot.entries
      .filter((e) => e.project === project.name && e.kind !== "injection")
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [snapshot.entries, project]);

  const versionEntries = useMemo(
    () =>
      projectEntries.filter(
        (e) => e.versionTag && e.versionTag !== "unversioned" && e.versionTag !== "",
      ),
    [projectEntries],
  );

  const data = useMemo(() => {
    if (metric === "versions") {
      return [...commits]
        .reverse()
        .map((commit, i) => ({
          ts: commit.date,
          label: commit.short,
          count: i + 1,
          commit,
        }));
    }
    return projectEntries.map((e, i) => ({
      ts: e.timestamp,
      label: `${fmtDate(e.timestamp)} ${fmtTime(e.timestamp)}`,
      count: metric === "impact" ? impactOf(e) : i + 1,
      entry: e,
    }));
  }, [metric, projectEntries, commits]);

  const [range, setRange] = useState({ start: 0, size: 30 });
  const chartRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef(range);
  const dataLenRef = useRef(data.length);
  const dragRef = useRef<{ x: number; start: number } | null>(null);
  rangeRef.current = range;
  dataLenRef.current = data.length;

  useEffect(() => {
    setRange({
      start: Math.max(0, data.length - 30),
      size: Math.min(30, Math.max(1, data.length)),
    });
  }, [data.length, metric, project?.id]);

  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), Math.max(min, max));
  const visibleData = data.slice(range.start, range.start + range.size);
  const zoomBy = (factor: number) => {
    const total = dataLenRef.current;
    if (total === 0) return;
    const current = rangeRef.current;
    const nextSize = clamp(Math.round(current.size * factor), 5, total);
    const center = current.start + current.size / 2;
    const nextStart = clamp(
      Math.round(center - nextSize / 2),
      0,
      Math.max(0, total - nextSize),
    );
    setRange({ start: nextStart, size: nextSize });
  };
  const panBy = (direction: number) => {
    const total = dataLenRef.current;
    setRange((current) => {
      const step = Math.max(1, Math.floor(current.size / 3));
      return {
        ...current,
        start: clamp(
          current.start + direction * step,
          0,
          Math.max(0, total - current.size),
        ),
      };
    });
  };
  const resetWindow = () =>
    setRange({
      start: Math.max(0, dataLenRef.current - 30),
      size: Math.min(30, Math.max(1, dataLenRef.current)),
    });

  // Mouse / keyboard shortcuts. The toolbar buttons stay as the explicit
  // fallback; these handlers only make the chart feel like a normal chart.
  useEffect(() => {
    const node = chartRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (dataLenRef.current === 0) return;
      event.preventDefault();
      if (event.shiftKey) {
        panBy(event.deltaY > 0 ? 1 : -1);
      } else {
        zoomBy(event.deltaY > 0 ? 1.18 : 0.85);
      }
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "+" || event.key === "=" || event.key === "PageUp") {
      event.preventDefault();
      zoomBy(0.8);
    } else if (event.key === "-" || event.key === "PageDown") {
      event.preventDefault();
      zoomBy(1.25);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      panBy(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      panBy(1);
    } else if (event.key === "0" || event.key === "Home") {
      event.preventDefault();
      resetWindow();
    } else if (event.key === "End") {
      event.preventDefault();
      setRange((current) => ({
        ...current,
        start: Math.max(0, dataLenRef.current - current.size),
      }));
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dataLenRef.current === 0) return;
    dragRef.current = { x: event.clientX, start: rangeRef.current.start };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const total = dataLenRef.current;
    const size = rangeRef.current.size;
    const step = Math.max(12, Math.round(320 / Math.max(5, size)));
    const shift = Math.round((drag.x - event.clientX) / step);
    setRange((current) => ({
      ...current,
      start: clamp(drag.start + shift, 0, Math.max(0, total - current.size)),
    }));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const loadCommits = async () => {
    if (!project) return;
    const seq = ++commitSeq.current;
    setLoadingCommits(true);
    try {
      const list = await api.commits(project.id, 200);
      if (seq !== commitSeq.current) return;
      setCommits(list);
      if (list.length === 0) notify("info", "该仓库还没有 Git 提交记录");
    } catch (e) {
      if (seq === commitSeq.current) notify("error", errText(e));
    } finally {
      if (seq === commitSeq.current) setLoadingCommits(false);
    }
  };

  useEffect(() => {
    const seq = ++commitSeq.current;
    setCommits([]);
    setGhData(null);
    if (project?.isGit) {
      api
        .commits(project.id, 200)
        .then((list) => {
          if (seq === commitSeq.current) setCommits(list);
        })
        .catch(() => {});
    }
  }, [project?.id]);

  const copyRestore = async (hash: string) => {
    if (!project) return;
    const safePath = project.path.replace(/'/g, "''");
    const cmd = `git -C '${safePath}' checkout ${hash}`;
    const ok = await copyText(cmd);
    notify(ok ? "ok" : "error", ok ? "恢复命令已复制到剪贴板" : "复制失败，请手动复制");
  };

  if (!project) {
    return (
      <div className="empty" style={{ marginTop: 40 }}>
        <div className="empty-icon">
          <LineIcon size={22} />
        </div>
        <h3>还没有可绘制的项目</h3>
        <p>先登记一个项目，再注入记账契约。Agent 产生的第一条记录会成为折线的原点。</p>
      </div>
    );
  }

  return (
    <div>
      <div className="toolbar">
        <div className="chips-row">
          {snapshot.projects.map((p) => (
            <button
              key={p.id}
              className={`chip-btn${p.id === project.id ? " active" : ""}`}
              onClick={() => onSelectProject(p.id)}
            >
              {p.alias || p.name}
            </button>
          ))}
        </div>
        <div className="toolbar-right">
          <span className="chip mono">{project.currentVersion || "unversioned"}</span>
          <span className="chip violet" title={`${project.tokenSessions} 个本地会话`}>
            {fmtTokens(project.tokens)} tok
          </span>
          <button className="btn ghost sm" onClick={() => onOpenPath(project.path)}>
            打开目录
          </button>
        </div>
      </div>

      <div className="chart-card">
        <div className="chart-head">
          <div>
            <h3>
              {projectLabel(snapshot.projects, project.name)} ·{" "}
              {metric === "impact" ? "改动强度" : "累积进度"}
            </h3>
            <p>
              {metric === "impact"
                ? "每条任务按「改动行数 + 文件数×6」计分，峰谷就是真实改动的大小"
                : metric === "records"
                  ? "按任务汇总的累计记录（不含逐文件变更与注入事件）"
                  : "版本节点完全来自 Git 提交，一个 commit 一个节点"}
            </p>
            <span className="chart-shortcut-hint">
              滚轮缩放 · Shift+滚轮或拖拽平移 · ←/→ 平移 · +/- 缩放 · 0 恢复默认
            </span>
          </div>
          <div className="chart-tools">
            <div className="chart-zoom">
              <button
                className="chart-icon-btn"
                title="缩小：显示更多点"
                onClick={() => zoomBy(1.5)}
                disabled={data.length === 0 || range.size >= data.length}
              >
                <ZoomOut size={13} />
              </button>
              <button
                className="chart-icon-btn"
                title="放大：显示更少点"
                onClick={() => zoomBy(0.67)}
                disabled={range.size <= 5}
              >
                <ZoomIn size={13} />
              </button>
              <button
                className="chart-icon-btn"
                title="向左看更早的进度"
                onClick={() => panBy(-1)}
                disabled={range.start <= 0}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                className="chart-icon-btn"
                title="向右看更新的进度"
                onClick={() => panBy(1)}
                disabled={range.start + range.size >= data.length}
              >
                <ChevronRight size={13} />
              </button>
              <button
                className="chart-icon-btn"
                title="恢复默认：最近 30 个点"
                onClick={resetWindow}
              >
                <RotateCcw size={13} />
              </button>
              <span className="chart-range">
                {data.length
                  ? `${range.start + 1}-${Math.min(range.start + range.size, data.length)} / ${data.length}`
                  : "0"}
              </span>
            </div>
            <div className="seg">
              <button
                className={metric === "impact" ? "active" : ""}
                onClick={() => setMetric("impact")}
              >
                改动强度
              </button>
              <button
                className={metric === "records" ? "active" : ""}
                onClick={() => setMetric("records")}
              >
                累计记录
              </button>
              <button
                className={metric === "versions" ? "active" : ""}
                onClick={() => setMetric("versions")}
              >
                版本节点
              </button>
            </div>
          </div>
        </div>

        {visibleData.length === 0 ? (
          <div className="chart-empty">
            {metric === "versions"
              ? "没有 Git 提交节点。版本节点只来自 Git，请先让 Agent 完成一次 commit。"
              : "还没有账本记录。注入契约后，让 Agent 完成一次真实任务并写一条汇总。"}
          </div>
        ) : (
          <div
            className="chart-interactive"
            ref={chartRef}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title="滚轮缩放 · Shift+滚轮或拖拽平移 · ←/→ 平移 · +/- 缩放 · 0 恢复默认"
          >
          <ResponsiveContainer width="100%" height={318}>
            <AreaChart data={visibleData} margin={{ top: 18, right: 16, left: -18, bottom: 4 }}>
              <defs>
                <linearGradient id="progress-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={metric === "impact" ? "#f0b25a" : "#6ea8fe"}
                    stopOpacity={0.3}
                  />
                  <stop
                    offset="100%"
                    stopColor={metric === "impact" ? "#f0b25a" : "#6ea8fe"}
                    stopOpacity={0.01}
                  />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#1e2530" strokeDasharray="3 5" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: "#6f7a8d", fontSize: 10 }}
                axisLine={{ stroke: "#232a36" }}
                tickLine={false}
                minTickGap={34}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "#6f7a8d", fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={44}
              />
              <Tooltip
                content={metric === "versions" ? <CommitTip /> : <ChartTip />}
                cursor={{ stroke: "#3a455a", strokeWidth: 1 }}
              />
              <Area
                type={metric === "impact" ? "linear" : "monotone"}
                dataKey="count"
                stroke={metric === "impact" ? "#f0b25a" : "#6ea8fe"}
                strokeWidth={2}
                fill="url(#progress-fill)"
                dot={{
                  r: metric === "impact" ? 3 : 2.6,
                  fill: "#0a0c10",
                  stroke: metric === "impact" ? "#f0b25a" : "#6ea8fe",
                  strokeWidth: 1.6,
                }}
                activeDot={{ r: 4, fill: metric === "impact" ? "#f0b25a" : "#6ea8fe" }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="section-head">
        <h2>
          <History size={15} /> 版本节点 <span className="count">{commits.length}</span>
        </h2>
        <div className="row">
          <span className="hint">版本节点只来自 Git 提交；账本 summary 匹配 hash 时显示在下方</span>
          <button className="btn sm" onClick={loadCommits} disabled={loadingCommits}>
            {loadingCommits ? "读取中…" : "刷新 Git 提交"}
          </button>
        </div>
      </div>

      <div className="panel">
        {!project.isGit ? (
          <div className="panel-body muted small">
            该项目不是 Git 仓库，没有版本节点。初始化 Git 并提交后会自动出现。
          </div>
        ) : commits.length === 0 ? (
          <div className="panel-body muted small">
            还没有 Git 提交。完成一次 commit 后，这里会自动出现版本节点。
          </div>
        ) : (
          <div className="version-list">
            {commits.map((c) => {
              const mapped = versionEntries.find(
                (e) => e.versionTag === c.short || e.versionTag === c.hash,
              );
              return (
                <div className="version-row" key={c.hash}>
                  <span className="version-tag" title={c.hash}>
                    {c.short}
                  </span>
                  <div className="version-main">
                    <strong>{mapped?.summary || c.subject}</strong>
                    <span>
                      {c.author} · {c.date}
                      {mapped?.changeScale
                        ? ` · +${mapped.changeScale.lines} 行 / ${mapped.changeScale.files} 文件`
                        : ""}
                    </span>
                  </div>
                  <button className="btn ghost sm" onClick={() => copyRestore(c.short)}>
                    <Copy size={12} /> 恢复命令
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {project.remote.includes("github.com") && (
        <>
          <div className="section-head">
            <h2>
              <Github size={15} /> GitHub 聚合
            </h2>
            <div className="row">
              <span className="hint">只读：远程 commits / PR / Issue，与本地账本交叉验证</span>
              <button className="btn sm" onClick={loadGithub} disabled={ghLoading}>
                <RefreshCw size={12} className={ghLoading ? "spin" : ""} />{" "}
                {ghLoading ? "同步中…" : "同步 GitHub"}
              </button>
            </div>
          </div>

          {ghData ? (
            <>
              <div className="github-stats">
                <div>
                  <strong>{ghData.stars}</strong>
                  <span>Stars</span>
                </div>
                <div>
                  <strong>{ghData.openIssues}</strong>
                  <span>Open Issues</span>
                </div>
                <div>
                  <strong>{ghData.commits.length}</strong>
                  <span>Commits</span>
                </div>
                <div>
                  <strong>{ghData.pulls.length}</strong>
                  <span>Pull Requests</span>
                </div>
                <div className="github-repo">
                  <strong>
                    {ghData.owner}/{ghData.repo}
                  </strong>
                  <span>
                    {ghData.defaultBranch} · 更新于 {timeAgo(ghData.fetchedAt)}
                  </span>
                </div>
              </div>
              <div className="settings-grid" style={{ marginTop: 12 }}>
                <div className="panel">
                  <div className="panel-head">
                    <div className="panel-title">远程提交</div>
                    <span className="chip muted">{ghData.commits.length}</span>
                  </div>
                  <div className="github-list">
                    {ghData.commits.slice(0, 8).map((c) => (
                      <div className="github-row" key={c.sha}>
                        <span className="version-tag">{c.short}</span>
                        <div>
                          <strong>{c.message}</strong>
                          <span>
                            {c.author} · {fmtDateTime(c.date)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {ghData.commits.length === 0 && (
                      <div className="muted small" style={{ padding: 12 }}>
                        暂无远程提交
                      </div>
                    )}
                  </div>
                </div>
                <div className="panel">
                  <div className="panel-head">
                    <div className="panel-title">Issues / Pull Requests</div>
                    <span className="chip muted">
                      {ghData.issues.length + ghData.pulls.length}
                    </span>
                  </div>
                  <div className="github-list">
                    {[...ghData.pulls, ...ghData.issues].slice(0, 10).map((i) => (
                      <div className="github-row" key={`${i.isPr}-${i.number}`}>
                        <span className={`chip ${i.isPr ? "violet" : "info"}`}>
                          {i.isPr ? "PR" : "Issue"} #{i.number}
                        </span>
                        <div>
                          <strong>{i.title}</strong>
                          <span>
                            @{i.user} · {i.state} · {timeAgo(i.updatedAt)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {ghData.issues.length + ghData.pulls.length === 0 && (
                      <div className="muted small" style={{ padding: 12 }}>
                        暂无 Issue / PR
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="panel">
              <div className="panel-body muted small" style={{ lineHeight: 1.7 }}>
                在「设置 → GitHub」配置 Token 后，可读取该 remote 对应的远程 commits、PR 与
                Issue。GitHub 只作为只读感知层，写操作与 push 仍由工作台执行。
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
