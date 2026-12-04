import { Area, AreaChart, ResponsiveContainer } from "recharts";
import type { LedgerEntry } from "../lib/types";

export function Sparkline({ entries }: { entries: LedgerEntry[] }) {
  const sorted = [...entries]
    .filter((e) => e.kind !== "injection")
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const data = sorted.map((_, i) => ({ i, v: i + 1 }));
  if (data.length < 2) {
    return (
      <div className="spark-wrap" aria-hidden>
        <svg width="100%" height="46" preserveAspectRatio="none">
          <line x1="0" y1="40" x2="100%" y2="40" stroke="#232a36" strokeDasharray="3 4" />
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
              <stop offset="0%" stopColor="#6ea8fe" stopOpacity={0.32} />
              <stop offset="100%" stopColor="#6ea8fe" stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="v"
            stroke="#6ea8fe"
            strokeWidth={1.6}
            fill={`url(#${id})`}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
