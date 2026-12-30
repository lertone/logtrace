export function fmtDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return "—";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(1)} 小时`;
  return `${(hours / 24).toFixed(1)} 天`;
}

export function timeAgo(iso: string): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const diff = Date.now() - t;
  const m = Math.floor(diff / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(t).toLocaleDateString("zh-CN");
}

export function fmtDateTime(iso: string): string {
  if (!iso) return "—";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  return t.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtDate(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  return t.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

export function fmtTime(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  return t.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

export function projectLabel(
  projects: { name: string; alias?: string }[],
  name: string,
): string {
  if (!name) return "";
  return projects.find((p) => p.name === name)?.alias || name;
}

export function fmtTokens(value: number): string {
  if (!value || value <= 0) return "—";
  if (value < 1000) return `${value}`;
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(2)}M`;
}

export function shortPath(path: string, max = 56): string {
  const home = path.replace(/^[A-Za-z]:\\Users\\[^\\]+/i, "~");
  if (home.length <= max) return home;
  return `…${home.slice(home.length - max + 1)}`;
}

export function kindMeta(kind: string): { label: string; tone: string } {
  switch (kind) {
    case "remote_control":
      return { label: "手机远控", tone: "info" };
    case "executor_change":
      return { label: "执行人变更", tone: "violet" };
    case "agent_record":
      return { label: "Agent 记录", tone: "accent" };
    case "commit_proposal":
      return { label: "提交建议", tone: "warn" };
    case "commit_result":
      return { label: "受控提交", tone: "ok" };
    case "push_result":
      return { label: "受控推送", tone: "ok" };
    case "git_commit":
      return { label: "Git 提交", tone: "info" };
    case "workspace_change":
      return { label: "工作区变更", tone: "warn" };
    case "todo_update":
      return { label: "待办更新", tone: "violet" };
    case "quick_note":
      return { label: "速记", tone: "info" };
    case "todo":
      return { label: "待办", tone: "violet" };
    case "security_event":
      return { label: "安全事件", tone: "danger" };
    case "injection":
      return { label: "指令注入", tone: "muted" };
    default:
      return { label: kind || "记录", tone: "muted" };
  }
}

export function decisionMeta(decision: string): { label: string; tone: string; desc: string } {
  switch (decision) {
    case "auto":
      return { label: "自动放行", tone: "ok", desc: "规模在轻量阈值内" };
    case "confirm":
      return { label: "人工确认", tone: "warn", desc: "标准提交，需审批" };
    case "block":
      return { label: "强制拆分", tone: "danger", desc: "超出 diff budget" };
    default:
      return { label: decision, tone: "muted", desc: "" };
  }
}

export function statusMeta(status: string): { label: string; tone: string } {
  switch (status) {
    case "pending":
      return { label: "待审批", tone: "warn" };
    case "executed":
      return { label: "已执行", tone: "ok" };
    case "rejected":
      return { label: "已拒绝", tone: "muted" };
    case "split":
      return { label: "待拆分", tone: "info" };
    case "approved":
      return { label: "已批准", tone: "ok" };
    case "failed":
      return { label: "失败", tone: "danger" };
    default:
      return { label: status, tone: "muted" };
  }
}

export function categoryLabel(category: string): string {
  switch (category) {
    case "cli":
      return "CLI";
    case "ide":
      return "IDE";
    case "extension":
      return "扩展";
    case "desktop":
      return "桌面";
    case "cloud":
      return "云端";
    default:
      return category;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // WebView2 在窗口失焦或没有手势上下文时会拒绝 Clipboard API，走下面的兜底。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.left = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
