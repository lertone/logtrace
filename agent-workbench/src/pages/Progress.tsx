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
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChevronDown,
  Copy,
  FileText,
  History,
  LineChart as LineIcon,
  MoveHorizontal,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { GitCommit, LedgerEntry, Snapshot } from "../lib/types";
import { api, errText } from "../lib/api";
import {
  copyText,
  fmtDate,
  fmtDateTime,
  fmtTime,
  fmtTokens,
  kindMeta,
} from "../lib/format";
import { GithubPanel } from "../components/GithubPanel";

const DAY_MS = 86_400_000;

type TrendMode = "task" | "commits";
/// 任务折线的纵轴含义：有 diff 行数时画强度，没有时退回记录条数。
type TrendMetric = "impact" | "count";

type TrendPoint = {
  t: number;
  ts: string;
  label: string;
  impact: number | null;
  records: number;
  versions: number;
  files: number;
  lines: number;
  entry?: LedgerEntry;
  dayCommits?: GitCommit[];
};

function parseTs(iso: string): number {
  const direct = Date.parse(iso);
  if (!Number.isNaN(direct)) return direct;
  return new Date(iso).getTime();
}

function TrendTip({ active, payload, mode, metric }: any) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload as TrendPoint | undefined;
  if (!row) return null;

  if (mode === "commits") {
    const list = row.dayCommits ?? [];
    if (list.length === 0) return null;
    return (
      <div className="tooltip-card">
        <strong>
          {row.label} · {list.length} 次提交
        </strong>
        <div className="tooltip-commits">
          {list.slice(0, 3).map((c) => (
            <span key={c.hash}>
              <b>{c.short}</b>
              {c.subject}
            </span>
          ))}
          {list.length > 3 && <span>另有 {list.length - 3} 次提交…</span>}
        </div>
        <div className="tooltip-cum">
          <span>累计 {row.versions} 个版本</span>
        </div>
      </div>
    );
  }

  const entry = row.entry;
  if (!entry) {
    if (metric === "count") {
      return (
        <div className="tooltip-card">
          <strong>{row.label}</strong>
          <span>当天 {compact(row.impact ?? 0)} 条记录</span>
        </div>
      );
    }
    return null;
  }
  return (
    <div className="tooltip-card">
      <strong>{entry.summary || entry.message || "（无摘要）"}</strong>
      <span>
        {entry.agent} · {fmtDateTime(entry.timestamp)}
      </span>
      <div className="tooltip-meta">
        <span>{kindMeta(entry.kind).label}</span>
        {entry.versionTag && entry.versionTag !== "unversioned" && (
          <span>{entry.versionTag}</span>
        )}
        <span className="tooltip-delta">
          {metric === "count"
            ? `当天 ${compact(row.impact ?? 0)} 条记录`
            : `本次强度 ${compact(row.impact ?? 0)} · +${row.lines} 行${
                row.files > 0 ? ` · ${row.files} 文件` : ""
              }`}
        </span>
      </div>
      <div className="tooltip-cum">
        <span>累计 {row.records} 条记录</span>
        <span>版本 {row.versions} 个</span>
      </div>
    </div>
  );
}

function compact(n: number): string {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/// Round the y-axis up to a readable step so small values keep their shape
/// instead of being flattened by one oversized tick.
function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const target = value * 1.08;
  const rawStep = target / 5;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const f = rawStep / magnitude;
  const step =
    (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * magnitude;
  return Math.ceil(target / step) * step;
}

function axisTick(t: number, span: number): string {
  const d = new Date(t);
  if (span <= 2 * DAY_MS) {
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}




export function Progress({
  snapshot,
  selectedProjectId,
  onSelectProject,
  onOpenPath,
  notify,
  embedded = false,
}: {
  snapshot: Snapshot;
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  onOpenPath: (path: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  embedded?: boolean;
}) {
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [viewMode, setViewMode] = useState<TrendMode | null>(null);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [expandedCommits, setExpandedCommits] = useState<Set<string>>(new Set());
  const commitSeq = useRef(0);
  const isLight = document.documentElement.dataset.theme === "light";
  const chartColors = isLight
    ? {
        line: "#20242b",
        dotFill: "#f3f5f8",
        dotStroke: "#20242b",
        grid: "#e3e6ec",
        refLine: "#c6ccd6",
        axis: "#7b8290",
        cursor: "#aeb5c0",
        gradient: "#20242b",
        gradientTop: 0.16,
        gradientMid: 0.05,
        brush: "#9aa1ad",
        brushGradient: "#6b7280",
      }
    : {
        line: "#ededed",
        dotFill: "#0d0d0d",
        dotStroke: "#dedede",
        grid: "#262626",
        refLine: "#3a3a3a",
        axis: "#777777",
        cursor: "#4a4a4a",
        gradient: "#ececec",
        gradientTop: 0.34,
        gradientMid: 0.09,
        brush: "#6f6f6f",
        brushGradient: "#9a9a9a",
      };

  const toggleCommit = (hash: string) => {
    setExpandedCommits((current) => {
      const next = new Set(current);
      if (next.has(hash)) next.delete(hash);
      else next.add(hash);
      return next;
    });
  };

  const project =
    snapshot.projects.find((p) => p.id === selectedProjectId) ?? snapshot.projects[0];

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
  const changeEntries = useMemo(
    () => [...projectEntries].reverse().slice(0, 40),
    [projectEntries],
  );

  // `change_scale` is the cumulative `git diff --shortstat` at the end of a
  // task, so plotting it directly gives a monotone ramp. Diff it against the
  // previous record to recover how much *this* task changed.
  const taskSeries = useMemo<TrendPoint[]>(() => {
    const drafts: {
      ts: string;
      impact: number | null;
      files: number;
      lines: number;
      entry: LedgerEntry;
    }[] = [];
    let prevLines: number | null = null;
    for (const entry of projectEntries) {
      const scale = entry.changeScale;
      const files = entry.filesTouched?.length ?? 0;
      let linesDelta = 0;
      let hasScale = false;
      if (scale) {
        hasScale = true;
        const lines = Math.max(0, scale.lines || 0);
        if (prevLines == null) {
          linesDelta = lines;
        } else if (lines >= prevLines) {
          linesDelta = lines - prevLines;
        } else if (lines >= prevLines * 0.5) {
          // A small drop is workspace noise, not a new batch of work.
          linesDelta = 0;
        } else {
          // A commit reset the diff: this record starts a new cycle.
          linesDelta = lines;
        }
        prevLines = lines;
      }
      const impact =
        hasScale || files > 0 ? Math.max(0, Math.round(linesDelta + files * 3)) : 1;
      drafts.push({ ts: entry.timestamp, impact, files, lines: linesDelta, entry });
    }
    const sorted = drafts
      .map((draft) => ({ ...draft, t: parseTs(draft.ts) }))
      .filter((draft) => Number.isFinite(draft.t))
      .sort((a, b) => a.t - b.t);
    const commitTimes = commits
      .map((commit) => parseTs(commit.date))
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    let records = 0;
    let versionCursor = 0;
    return sorted.map((draft) => {
      records += 1;
      while (
        versionCursor < commitTimes.length &&
        commitTimes[versionCursor] <= draft.t
      ) {
        versionCursor += 1;
      }
      return {
        ...draft,
        label: `${fmtDate(draft.ts)} ${fmtTime(draft.ts)}`,
        records,
        versions: versionCursor,
      };
    });
  }, [projectEntries, commits]);

  // Projects that only have Git history have no quantitative ledger records.
  // Their most honest signal is commit rhythm, bucketed by day so active and
  // quiet days form an actual line instead of a flat row of ones.
  const commitDaySeries = useMemo<TrendPoint[]>(() => {
    const byDay = new Map<number, GitCommit[]>();
    for (const commit of commits) {
      const date = new Date(commit.date);
      if (Number.isNaN(date.getTime())) continue;
      const key = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
      const list = byDay.get(key);
      if (list) list.push(commit);
      else byDay.set(key, [commit]);
    }
    if (byDay.size === 0) return [];
    const keys = [...byDay.keys()].sort((a, b) => a - b);
    const first = keys[0];
    const last = keys[keys.length - 1];
    const days: number[] = [];
    if (last - first <= 180 * DAY_MS) {
      const cursor = new Date(first);
      while (cursor.getTime() <= last) {
        days.push(
          new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate()).getTime(),
        );
        cursor.setDate(cursor.getDate() + 1);
      }
    } else {
      days.push(...keys);
    }
    let versions = 0;
    return days.map((t) => {
      const list = byDay.get(t) ?? [];
      versions += list.length;
      return {
        t,
        ts: new Date(t).toISOString(),
        label: new Date(t).toLocaleDateString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
        }),
        impact: list.length,
        records: 0,
        versions,
        files: 0,
        lines: 0,
        dayCommits: list,
      };
    });
  }, [commits]);

  // 没有 diff 行数的项目，改动强度只能是 1，折线永远是一条水平线。
  // 这时按天统计账本记录条数，保留真实的起伏，并如实标注纵轴含义。
  const recordDaySeries = useMemo<TrendPoint[]>(() => {
    const byDay = new Map<number, LedgerEntry[]>();
    for (const entry of projectEntries) {
      const date = new Date(entry.timestamp);
      if (Number.isNaN(date.getTime())) continue;
      const key = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
      const list = byDay.get(key);
      if (list) list.push(entry);
      else byDay.set(key, [entry]);
    }
    if (byDay.size === 0) return [];
    const keys = [...byDay.keys()].sort((a, b) => a - b);
    const first = keys[0];
    const last = keys[keys.length - 1];
    const days: number[] = [];
    if (last - first <= 180 * DAY_MS) {
      const cursor = new Date(first);
      while (cursor.getTime() <= last) {
        days.push(
          new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate()).getTime(),
        );
        cursor.setDate(cursor.getDate() + 1);
      }
    } else {
      days.push(...keys);
    }
    let records = 0;
    return days.map((t) => {
      const list = byDay.get(t) ?? [];
      records += list.length;
      return {
        t,
        ts: new Date(t).toISOString(),
        label: new Date(t).toLocaleDateString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
        }),
        impact: list.length,
        records,
        versions: 0,
        files: 0,
        lines: 0,
        entry: list[list.length - 1],
      };
    });
  }, [projectEntries]);

  const taskQuantityCount = projectEntries.filter(
    (entry) => entry.changeScale != null || (entry.filesTouched?.length ?? 0) > 0,
  ).length;
  const autoMode: TrendMode | "empty" =
    taskQuantityCount >= 2 || (projectEntries.length > 0 && commits.length === 0)
      ? "task"
      : commits.length > 0
        ? "commits"
        : "empty";
  const mode = viewMode ?? autoMode;
  // 一条带行数的记录都没有时，强度恒为 1，改成按天记录条数。
  const taskMetric: TrendMetric =
    projectEntries.length > 0 && taskQuantityCount === 0 ? "count" : "impact";
  const series =
    mode === "task"
      ? taskMetric === "count"
        ? recordDaySeries
        : taskSeries
      : mode === "commits"
        ? commitDaySeries
        : [];
  const total = series.length;

  const values = series
    .map((point) => point.impact)
    .filter((value): value is number => value != null);
  const peak = values.length > 0 ? Math.max(...values) : 0;
  const avg = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const activeDays = commitDaySeries.filter((point) => (point.impact ?? 0) > 0).length;

  const [range, setRange] = useState({ start: 0, size: 60 });
  const chartRef = useRef<HTMLDivElement>(null);
  const brushRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef(range);
  const totalRef = useRef(total);
  const dragRef = useRef<{ x: number; start: number; size: number; width: number } | null>(
    null,
  );
  rangeRef.current = range;
  totalRef.current = total;

  useEffect(() => {
    setRange({
      start: Math.max(0, total - 60),
      size: Math.min(60, Math.max(1, total)),
    });
  }, [total, project?.id, mode]);

  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), Math.max(min, max));
  const visibleData = series.slice(range.start, range.start + range.size);
  const canPan = total > range.size;

  const zoomAt = (factor: number, anchor = 0.5) => {
    const count = totalRef.current;
    if (count === 0) return;
    const current = rangeRef.current;
    const minSize = Math.min(5, count);
    const nextSize = clamp(Math.round(current.size * factor), minSize, count);
    const focus = current.start + current.size * anchor;
    const nextStart = clamp(
      Math.round(focus - nextSize * anchor),
      0,
      Math.max(0, count - nextSize),
    );
    setRange({ start: nextStart, size: nextSize });
  };
  const zoomBy = (factor: number) => zoomAt(factor, 0.5);
  const panBy = (direction: number) => {
    const count = totalRef.current;
    setRange((current) => {
      const step = Math.max(1, Math.floor(current.size / 3));
      return {
        ...current,
        start: clamp(
          current.start + direction * step,
          0,
          Math.max(0, count - current.size),
        ),
      };
    });
  };
  const resetWindow = () =>
    setRange({
      start: Math.max(0, totalRef.current - 60),
      size: Math.min(60, Math.max(1, totalRef.current)),
    });

  // Mouse / keyboard shortcuts. The toolbar buttons stay as the explicit
  // fallback; these handlers only make the chart feel like a normal chart.
  useEffect(() => {
    const node = chartRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (totalRef.current === 0) return;
      event.preventDefault();
      if (event.shiftKey) {
        panBy(event.deltaY > 0 ? 1 : -1);
      } else {
        const rect = node.getBoundingClientRect();
        const anchor = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        zoomAt(event.deltaY > 0 ? 1.18 : 0.85, anchor);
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
        start: Math.max(0, totalRef.current - current.size),
      }));
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const count = totalRef.current;
    if (event.button !== 0 || count === 0 || count <= rangeRef.current.size) return;
    dragRef.current = {
      x: event.clientX,
      start: rangeRef.current.start,
      size: rangeRef.current.size,
      width: event.currentTarget.getBoundingClientRect().width,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const count = totalRef.current;
    const perPx = drag.size / Math.max(1, drag.width);
    const shift = Math.round((drag.x - event.clientX) * perPx);
    setRange({
      start: clamp(drag.start + shift, 0, Math.max(0, count - drag.size)),
      size: drag.size,
    });
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // Overview brush: the whole project as a faint sparkline, with the visible
  // window as a draggable rectangle. It gives the chart a visible scrollbar
  // affordance and makes panning possible without hunting for the plot area.
  const brushDragRef = useRef<{
    mode: "pan" | "left" | "right";
    x: number;
    start: number;
    size: number;
    width: number;
  } | null>(null);

  const onBrushDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const count = totalRef.current;
    const node = brushRef.current;
    if (!node || count <= 1) return;
    const rect = node.getBoundingClientRect();
    const ratio = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const current = rangeRef.current;
    const leftRatio = current.start / count;
    const rightRatio = (current.start + current.size) / count;
    const edge = 9 / Math.max(1, rect.width);
    let dragMode: "pan" | "left" | "right" = "pan";
    if (Math.abs(ratio - leftRatio) <= edge) dragMode = "left";
    else if (Math.abs(ratio - rightRatio) <= edge) dragMode = "right";
    if (ratio < leftRatio - edge || ratio > rightRatio + edge) {
      // A click outside the window recentres it, then the same drag pans.
      const size = current.size;
      const start = clamp(Math.round(ratio * count - size / 2), 0, count - size);
      setRange({ start, size });
      brushDragRef.current = {
        mode: "pan",
        x: event.clientX,
        start,
        size,
        width: rect.width,
      };
    } else {
      brushDragRef.current = {
        mode: dragMode,
        x: event.clientX,
        start: current.start,
        size: current.size,
        width: rect.width,
      };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onBrushMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = brushDragRef.current;
    if (!drag) return;
    const count = totalRef.current;
    if (drag.mode === "pan") {
      const delta = Math.round(((event.clientX - drag.x) / Math.max(1, drag.width)) * count);
      setRange({
        start: clamp(drag.start + delta, 0, Math.max(0, count - drag.size)),
        size: drag.size,
      });
      return;
    }
    const rect = brushRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const index = Math.round(ratio * count);
    const minSize = Math.min(5, count);
    if (drag.mode === "left") {
      const end = drag.start + drag.size;
      const start = clamp(index, 0, end - minSize);
      setRange({ start, size: end - start });
    } else {
      const start = drag.start;
      const end = clamp(index, start + minSize, count);
      setRange({ start, size: end - start });
    }
  };

  const onBrushUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!brushDragRef.current) return;
    brushDragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const span =
    visibleData.length > 1 ? visibleData[visibleData.length - 1].t - visibleData[0].t : 0;
  const xDomain = useMemo<[number, number]>(() => {
    if (visibleData.length === 0) return [0, 1];
    const first = visibleData[0].t;
    const last = visibleData[visibleData.length - 1].t;
    if (last - first < 1) return [first - 30 * 60 * 1000, last + 30 * 60 * 1000];
    const pad = (last - first) * 0.04;
    return [first - pad, last + pad];
  }, [visibleData]);

  const peakT = useMemo(() => {
    let best = -Infinity;
    let at: number | null = null;
    for (const point of visibleData) {
      if (point.impact != null && point.impact > best) {
        best = point.impact;
        at = point.t;
      }
    }
    return at;
  }, [visibleData]);

  // Scale the y-axis to the peak of the *visible* window instead of the
  // project-wide peak. Zooming/panning then reshapes the line, so quiet
  // stretches no longer look flat against one distant spike.
  const visibleStats = useMemo(() => {
    let peak = 0;
    let sum = 0;
    let count = 0;
    for (const point of visibleData) {
      if (point.impact == null) continue;
      peak = Math.max(peak, point.impact);
      sum += point.impact;
      count += 1;
    }
    return { peak, avg: count > 0 ? sum / count : 0 };
  }, [visibleData]);

  // 记录条数至少留 2 的刻度，避免一条水平线贴在顶部看不清变化。
  const yMax = useMemo(() => {
    if (mode === "task" && taskMetric === "count") {
      return Math.max(2, Math.ceil(visibleStats.peak * 1.2));
    }
    return Math.max(1.25, niceMax(visibleStats.peak));
  }, [mode, taskMetric, visibleStats.peak]);

  const renderDot = (props: any) => {    const { cx, cy, payload } = props;
    if (payload?.impact == null || cx == null || cy == null) return <g />;
    const isPeak = payload.t === peakT && payload.impact > 0;
    if (visibleData.length > 120 && !isPeak) return <g />;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={isPeak ? 3.6 : 2}
        fill={isPeak ? chartColors.line : chartColors.dotFill}
        stroke={chartColors.dotStroke}
        strokeWidth={isPeak ? 1.4 : 1}
      />
    );
  };

  const brushLeft = total > 0 ? range.start / total : 0;
  const brushRight =
    total > 0 ? Math.min(1, (range.start + range.size) / total) : 1;
  const brushPoints = useMemo(() => {
    if (series.length === 0) return "";
    let last = 0;
    const sampled = series.map((point) => {
      if (point.impact != null) last = point.impact;
      return last;
    });
    const max = Math.max(1, ...sampled);
    return sampled
      .map((value, index) => {
        const x = series.length <= 1 ? 500 : (index / (series.length - 1)) * 1000;
        const y = 31 - (value / max) * 27;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [series]);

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
    <div className={embedded ? undefined : "progress-page"}>
      {!embedded && (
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
            <GithubPanel project={project} notify={notify} />
            <span className="chip mono">{project.currentVersion || "unversioned"}</span>
            <span className="chip violet" title={`${project.tokenSessions} 个本地会话`}>
              {fmtTokens(project.tokens)} tok
            </span>
            <button className="btn ghost sm" onClick={() => onOpenPath(project.path)}>
              打开目录
            </button>
          </div>
        </div>
      )}

      <div className="chart-card trend-card">
        <div className="trend-head">
          <div className="trend-title">
            <h3
              title={
                mode === "commits"
                  ? "按天统计 Git 提交次数"
                  : taskMetric === "count"
                    ? "按天统计账本记录条数（还没有 diff 行数时使用）"
                    : "单次任务改动强度 = 本次新增行数 + 3 × 文件数"
              }
            >
              {mode === "commits"
                ? "提交节奏"
                : taskMetric === "count"
                  ? "记录密度"
                  : "改动强度"}
            </h3>
            <span>
              {mode === "commits"
                ? `${commits.length} 次提交 · 峰值 ${peak}/天 · ${activeDays} 天有提交`
                : taskMetric === "count"
                  ? `${projectEntries.length} 条记录 · 峰值 ${compact(peak)} 条/天${
                      avg > 0 ? ` · 均值 ${avg.toFixed(1)} 条/天` : ""
                    }`
                  : `${projectEntries.length} 次任务 · 峰值 +${compact(peak)}${
                      avg > 0 ? ` · 均值 +${compact(Math.round(avg))}` : ""
                    }`}
            </span>
          </div>
          <div className="progress-mode-switch">
            <button
              className={mode === "task" ? "active" : ""}
              onClick={() => setViewMode("task")}
            >
              变更记录
            </button>
            <button
              className={mode === "commits" ? "active" : ""}
              onClick={() => setViewMode("commits")}
            >
              Git 提交
            </button>
          </div>
          <div className="chart-zoom">
            <button
              className="chart-icon-btn"
              title="缩小：显示更多点"
              onClick={() => zoomBy(1.5)}
              disabled={total === 0 || range.size >= total}
            >
              <ZoomOut size={13} />
            </button>
            <button
              className="chart-icon-btn"
              title="放大：显示更少点"
              onClick={() => zoomBy(0.67)}
              disabled={total === 0 || range.size <= Math.min(5, total)}
            >
              <ZoomIn size={13} />
            </button>
            <button
              className="chart-icon-btn"
              title="恢复默认：最近 60 个事件"
              onClick={resetWindow}
            >
              <RotateCcw size={13} />
            </button>
          </div>
        </div>

        {mode === "empty" || visibleData.length === 0 ? (
          <div className="chart-empty">
            还没有账本记录或 Git 提交。注入契约并完成一次任务后，这里会自动出现趋势。
          </div>
        ) : (
          <>
          <div
            className={`chart-interactive trend-main${canPan ? " is-pannable" : ""}`}
            ref={chartRef}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={resetWindow}
            title={
              canPan
                ? "按住拖拽平移 · 滚轮缩放 · 双击复位"
                : "滚轮缩放 · 双击复位"
            }
          >
            <ResponsiveContainer width="100%" height={250}>
              <AreaChart
                data={visibleData}
                margin={{ top: 10, right: 18, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="impact-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={chartColors.gradient}
                      stopOpacity={chartColors.gradientTop}
                    />
                    <stop
                      offset="55%"
                      stopColor={chartColors.gradient}
                      stopOpacity={chartColors.gradientMid}
                    />
                    <stop offset="100%" stopColor={chartColors.gradient} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  stroke={chartColors.grid}
                  strokeDasharray="2 6"
                  vertical={false}
                />
                {visibleStats.avg > 0 && (
                  <ReferenceLine
                    y={visibleStats.avg}
                    stroke={chartColors.refLine}
                    strokeDasharray="4 6"
                    strokeWidth={1}
                  />
                )}
                <XAxis
                  dataKey="t"
                  type="number"
                  scale="time"
                  domain={xDomain}
                  tickFormatter={(value: number) => axisTick(value, span)}
                  tick={{ fill: chartColors.axis, fontSize: 10 }}
                  axisLine={{ stroke: chartColors.grid }}
                  tickLine={false}
                  tickCount={6}
                  minTickGap={56}
                  tickMargin={8}
                />
                <YAxis
                  allowDecimals={false}
                  domain={[0, yMax]}
                  tick={{ fill: chartColors.axis, fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  width={36}
                  tickFormatter={compact}
                />
                <Tooltip
                  content={<TrendTip mode={mode} metric={taskMetric} />}
                  cursor={{
                    stroke: chartColors.cursor,
                    strokeWidth: 1,
                    strokeDasharray: "3 4",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="impact"
                  connectNulls
                  stroke={chartColors.line}
                  strokeWidth={2}
                  fill="url(#impact-fill)"
                  dot={renderDot}
                  activeDot={{
                    r: 4.2,
                    fill: chartColors.line,
                    stroke: chartColors.dotFill,
                    strokeWidth: 2,
                  }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
            {canPan && (
              <span className="trend-hint">
                <MoveHorizontal size={11} /> 按住拖拽
              </span>
            )}
          </div>

          <p className="chart-caption">
            {mode === "commits"
              ? "纵轴是每天提交次数，虚线是本窗口均值；空档日按 0 计。"
              : taskMetric === "count"
                ? "纵轴是当天账本记录条数。任务还没有 diff 行数时按记录频次绘制，写入改动行数后会自动切换为改动强度。"
                : "纵轴是单条任务的改动强度：新增行数 + 3 × 文件数；虚线是本窗口均值。"}
          </p>

          {canPan && (
            <div
              className="trend-brush is-pannable"
              ref={brushRef}
              onPointerDown={onBrushDown}
              onPointerMove={onBrushMove}
              onPointerUp={onBrushUp}
              onPointerCancel={onBrushUp}
              title="拖拽窗口平移 · 拖两端调整范围 · 点击空白处跳转"
            >
            <svg viewBox="0 0 1000 34" preserveAspectRatio="none" aria-hidden>
                <defs>
                  <linearGradient id="brush-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={chartColors.brushGradient}
                      stopOpacity={0.2}
                    />
                    <stop
                      offset="100%"
                      stopColor={chartColors.brushGradient}
                      stopOpacity={0}
                    />
                  </linearGradient>
                </defs>
                <polygon
                  points={`0,34 ${brushPoints} 1000,34`}
                  fill="url(#brush-fill)"
                />
                <polyline
                  points={brushPoints}
                  fill="none"
                  stroke={chartColors.brush}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <div
                className="trend-window"
                style={{
                  left: `${brushLeft * 100}%`,
                  width: `${Math.max(1.5, (brushRight - brushLeft) * 100)}%`,
                }}
              >
                <span className="trend-grip left" />
                <span className="trend-grip right" />
              </div>
            </div>
          )}

          <div className="chart-foot">
            <span>
              {canPan
                ? "拖拽平移 · 滚轮缩放 · 双击复位"
                : "全部数据已显示 · 滚轮缩放后可拖拽"}
            </span>
            <span className="chart-range">
              {total
                ? `${range.start + 1}-${Math.min(range.start + range.size, total)} / ${total}${
                    mode === "commits" ? " 天" : ""
                  }`
                : "0"}
            </span>
          </div>
          </>
        )}
      </div>

      <div className="section-head">
        <h2>
          <FileText size={15} /> 变更记录
          <span className="count">{projectEntries.length}</span>
        </h2>
        <span className="hint">来自账本，不依赖 Git 提交</span>
      </div>
      <div className="panel">
        {changeEntries.length === 0 ? (
          <div className="panel-body muted small">
            还没有账本变更记录。注入契约并完成一次任务后，这里会出现 Agent 的摘要。
          </div>
        ) : (
          <div className="change-list">
            {changeEntries.map((entry, index) => (
              <div className="change-row" key={entry.id || `${entry.timestamp}-${index}`}>
                <span className="change-time mono">{fmtDateTime(entry.timestamp)}</span>
                <div className="change-main">
                  <strong>{entry.summary || entry.message || "（无摘要）"}</strong>
                  <span>
                    {entry.agent || "未知 Agent"} · {kindMeta(entry.kind).label}
                    {entry.changeScale
                      ? ` · +${entry.changeScale.lines} 行 / ${entry.changeScale.files} 文件`
                      : ""}
                  </span>
                </div>
              </div>
            ))}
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
              const open = expandedCommits.has(c.hash);
              return (
                <div className="version-item" key={c.hash}>
                  <div
                    className={`version-row${open ? " open" : ""}`}
                    onClick={() => toggleCommit(c.hash)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleCommit(c.hash);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    title={open ? "收起详情" : "展开详情"}
                  >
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
                    <div className="version-actions">
                      <ChevronDown
                        size={14}
                        className={`version-chevron${open ? " open" : ""}`}
                      />
                      <button
                        className="btn ghost sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          copyRestore(c.short);
                        }}
                      >
                        <Copy size={12} /> 恢复命令
                      </button>
                    </div>
                  </div>
                  {open && (
                    <div className="version-detail">
                      <div className="version-detail-row">
                        <span>完整哈希</span>
                        <code>{c.hash}</code>
                      </div>
                      <div className="version-detail-row">
                        <span>提交说明</span>
                        <p>{c.subject}</p>
                      </div>
                      <div className="version-detail-row">
                        <span>提交时间</span>
                        <p>
                          {c.author} · {c.date}
                        </p>
                      </div>
                      {mapped ? (
                        <>
                          <div className="version-detail-row">
                            <span>账本摘要</span>
                            <p>{mapped.summary}</p>
                          </div>
                          <div className="version-detail-row">
                            <span>Agent</span>
                            <p>{mapped.agent}</p>
                          </div>
                          <div className="version-detail-row">
                            <span>变更规模</span>
                            <p>
                              {mapped.changeScale
                                ? `+${mapped.changeScale.lines} 行 / ${mapped.changeScale.files} 文件`
                                : "—"}
                            </p>
                          </div>
                          {(mapped.filesTouched?.length ?? 0) > 0 && (
                            <div className="version-detail-row">
                              <span>涉及文件</span>
                              <div className="version-detail-files">
                                {mapped.filesTouched.map((file, index) => (
                                  <code key={`${file}-${index}`}>{file}</code>
                                ))}
                              </div>
                            </div>
                          )}
                          {mapped.nextStep && (
                            <div className="version-detail-row">
                              <span>下一步</span>
                              <p>{mapped.nextStep}</p>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="version-detail-row">
                          <span>账本</span>
                          <p className="muted">没有匹配的账本记录</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
