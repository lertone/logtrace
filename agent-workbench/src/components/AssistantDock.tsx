import { ArrowUpRight, Sparkles } from "lucide-react";
import { useAssistant } from "../lib/assistant-store";

export function AssistantDock({ onOpen }: { onOpen: () => void }) {
  const { status, ready, messages, sending } = useAssistant();
  const last =
    [...messages].reverse().find((m) => m.role === "assistant") ??
    [...messages].reverse().find((m) => m.role === "user");
  const state = sending
    ? "思考中…"
    : !status?.enabled
      ? "未启用"
      : ready
        ? "运行中"
        : "待填 Key";

  return (
    <button className="assistant-dock" onClick={onOpen} title="打开 AI 助理（对话会持续保留）">
      <div className="assistant-dock-head">
        <span className={`dot ${ready ? "ok" : "warn"}`} />
        <Sparkles size={12} />
        <strong>AI 助理</strong>
        <span className="assistant-dock-state">{state}</span>
        <ArrowUpRight size={12} className="right" />
      </div>
      <p>
        {last
          ? last.content.replace(/\s+/g, " ").slice(0, 96)
          : "切换页面也不会中断对话；在这里继续。"}
      </p>
    </button>
  );
}
