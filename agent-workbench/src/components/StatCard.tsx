import type { CSSProperties, ReactNode } from "react";

export function StatCard({
  label,
  value,
  suffix,
  foot,
  icon,
  tone = "accent",
}: {
  label: string;
  value: number | string;
  suffix?: string;
  foot?: ReactNode;
  icon: ReactNode;
  tone?: "accent" | "ok" | "warn" | "info" | "violet";
}) {
  const colors: Record<string, { c: string; bg: string; glow: string }> = {
    accent: { c: "var(--accent)", bg: "var(--accent-soft)", glow: "rgba(110,168,254,0.14)" },
    ok: { c: "var(--ok)", bg: "var(--ok-soft)", glow: "rgba(61,220,151,0.13)" },
    warn: { c: "var(--warn)", bg: "var(--warn-soft)", glow: "rgba(242,180,92,0.13)" },
    info: { c: "var(--info)", bg: "var(--info-soft)", glow: "rgba(89,194,214,0.13)" },
    violet: { c: "var(--violet)", bg: "var(--violet-soft)", glow: "rgba(177,140,255,0.13)" },
  };
  const c = colors[tone];
  return (
    <div
      className="stat-card"
      style={
        {
          "--tone": c.c,
          "--tone-bg": c.bg,
          "--glow": c.glow,
        } as CSSProperties
      }
    >
      <div className="stat-top">
        <span>{label}</span>
        <span className="stat-icon">{icon}</span>
      </div>
      <div className="stat-value">
        {value}
        {suffix && <small>{suffix}</small>}
      </div>
      {foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}
