import { Area, AreaChart, ResponsiveContainer } from "recharts";
import type { LedgerEntry } from "../lib/types";

export function Sparkline({ entries }: { entries: LedgerEntry[] }) {
  const light = document.documentElement.dataset.theme === "light";
  const lineColor = light ? "#7b8290" : "#9a9a9a";
  const baselineColor = light ? "#c6ccd6" : "#2e2e34";
  const sorted = [...entries]
    .filter((e) => e.kind !== "injection")
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const data = sorted.map((_, i) => ({ i, v: i + 1 }));
  if (data.length < 2) {
    return (
      <div className="spark-wrap" aria-hidden>
        <svg width="100%" height="20" preserveAspectRatio="none">
          <line
            x1="0"
            y1="18"
            x2="100%"
            y2="18"
            stroke={baselineColor}
            strokeDasharray="3 4"
          />
        </svg>
      </div>
    );
  }
  const id = `spark-${Math.random().toString(36).slice(2, 8)}`;
  return (
    <div className="spark-wrap" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lineColor} stopOpacity={0.28} />
              <stop offset="100%" stopColor={lineColor} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="v"
            stroke={lineColor}
            strokeWidth={1.6}
            fill={`url(#${id})`}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
