import { useMemo } from "react";
import { X } from "lucide-react";
import type { UsageDayRow, UsageModelRow } from "../lib/types";

function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

/** 把某个模型的稀疏按天数据对齐到账本的日期轴（没有消耗的日期补 0）。 */
export function modelSeries(model: UsageModelRow, days: UsageDayRow[]): number[] {
  const map = new Map((model.daily ?? []).map((day) => [day.date, day.tokens]));
  return days.map((day) => map.get(day.date) ?? 0);
}

/** 模型行里的小折线：只占一小格，清晰显示近段时间的走势。 */
export function Sparkline({
  values,
  width = 72,
  height = 22,
  color = "var(--accent)",
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
}) {
  const points = useMemo(() => {
    if (values.length === 0) return "";
    const max = Math.max(1, ...values);
    const step = values.length > 1 ? width / (values.length - 1) : width;
    return values
      .map((value, index) => {
        const x = index * step;
        const y = height - 2 - (value / max) * (height - 4);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [values, width, height]);
  if (!points) return null;
  const last = values.length - 1;
  const lastX = last > 0 ? last * (width / last) : width;
  const lastY = height - 2 - (values[last] / Math.max(1, ...values)) * (height - 4);
  return (
    <svg
      className="ul-spark"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
    >
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={lastX.toFixed(1)} cy={lastY.toFixed(1)} r="1.8" fill={color} />
    </svg>
  );
}

const CHART_COLORS = [
  "#5ea0ff",
  "#7ee787",
  "#e3b341",
  "#ff7b72",
  "#c297ff",
  "#56d4dd",
  "#f0883e",
  "#db61a2",
  "#8ddb8c",
  "#79c0ff",
];

const W = 1000;
const H = 360;
const PAD = { left: 56, right: 18, top: 16, bottom: 34 };

/** 全屏折线统计图：所有模型的按天 token 走势，可切换 7 / 30 / 60 天。 */
export function UsageChartModal({
  models,
  days,
  rangeDays,
  onRange,
  onClose,
}: {
  models: UsageModelRow[];
  days: UsageDayRow[];
  rangeDays: number;
  onRange: (days: number) => void;
  onClose: () => void;
}) {
  const top = models.slice(0, 8);
  const series = useMemo(
    () => top.map((model, index) => ({ model, color: CHART_COLORS[index % CHART_COLORS.length], values: modelSeries(model, days) })),
    [top, days],
  );
  const max = Math.max(1, ...series.flatMap((item) => item.values));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const stepX = days.length > 1 ? innerW / (days.length - 1) : 0;
  const yFor = (value: number) => PAD.top + innerH - (value / max) * innerH;
  const xFor = (index: number) => PAD.left + index * stepX;
  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const labelEvery = Math.max(1, Math.ceil(days.length / 8));

