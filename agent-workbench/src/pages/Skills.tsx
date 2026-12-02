import { useEffect, useRef, useState } from "react";
import { Fish, Plus, RefreshCw, Save, Sparkles, Trash2 } from "lucide-react";
import { api, errText } from "../lib/api";
import type { SkillView, Snapshot } from "../lib/types";
import { AgentIcon } from "../components/AgentIcon";
import { useDialog } from "../components/Dialog";

const SKILL_TEMPLATE = `# 技能名

## 何时使用
- 

## 步骤
1. 

## 完成标准
- 
`;

function FloatSkill({
  skill,
  index,
  total,
  selected,
  onSelect,
}: {
  skill: SkillView;
  index: number;
  total: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const iconRef = useRef<HTMLSpanElement>(null);
  const state = useRef({
    x: 0,
    y: 0,
    tx: 0,
    ty: 0,
    lastX: 0,
    phase: Math.random() * Math.PI * 2,
    switchAt: 0,
  });

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const el = ref.current;
      const parent = el?.parentElement;
      if (el && parent) {
        const maxX = Math.max(60, parent.clientWidth - 120);
        const rows = Math.max(1, Math.min(4, Math.ceil(total / 4)));
        const perRow = Math.ceil(total / rows);
        const band = index % rows;
        const col = Math.floor(index / rows);
        const contentTop = 46;
        const contentBottom = parent.clientHeight - 10;
        const rowH = (contentBottom - contentTop) / rows;
        const laneTop = contentTop + band * rowH;
        const laneBottom = Math.max(laneTop + 8, laneTop + rowH - 48);
        const laneHeight = Math.max(8, laneBottom - laneTop);
        const s = state.current;
        if (s.x === 0 && s.y === 0) {
          s.x = Math.min(maxX, (col + 0.4) * (maxX / Math.max(1, perRow)) + Math.random() * 30);
          s.y = laneTop + Math.random() * laneHeight;
          s.tx = Math.min(maxX, (col + 0.7) * (maxX / Math.max(1, perRow)));
          s.ty = laneTop + Math.random() * laneHeight;
          s.lastX = s.x;
          s.switchAt = now + 6000 + Math.random() * 5000;
        }
        const dt = Math.min(64, now - last) / 16.67;
        const dx = s.tx - s.x;
        const dy = s.ty - s.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < 16 || now > s.switchAt) {
          s.tx = 8 + Math.random() * maxX;
          s.ty = laneTop + Math.random() * laneHeight;
          s.switchAt = now + 6000 + Math.random() * 6000;
        }
        const speed = 0.35 * dt;
        s.x += (dx / dist) * speed;
        s.y += (dy / dist) * speed * 0.45 + Math.sin(now / 700 + s.phase) * 0.35 * dt;
        s.x = Math.max(4, Math.min(maxX, s.x));
        s.y = Math.max(laneTop - 4, Math.min(laneBottom, s.y));
        if (iconRef.current) {
          const dir = s.x < s.lastX ? -1 : 1;
          iconRef.current.style.transform = `scaleX(${dir})`;
          s.lastX = s.x;
        }
        el.style.transform = `translate3d(${s.x}px, ${s.y}px, 0)`;
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [index, total]);

  return (
    <button
      ref={ref}
      className={`agent-float skill-float${selected ? " selected" : ""}`}
      onClick={onSelect}
      title={`${skill.name} · 点击编辑并分配给 Agent`}
    >
      <span ref={iconRef} className="float-icon skill-fish">
        <Fish size={26} />
      </span>
      <span>{skill.name}</span>
    </button>
  );
}

export function SkillsLibrary({
  snapshot,
  notify,
  onRefresh,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [skills, setSkills] = useState<SkillView[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SkillView | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = useDialog();

  const load = async (prefer?: string) => {
    try {
      const list = await api.listSkills();
      setSkills(list);
      const next =
        list.find((s) => s.id === (prefer ?? selectedId)) ?? list[0] ?? null;
      setSelectedId(next?.id ?? "");
      setDraft(next ? { ...next } : null);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const create = () => {
    setSelectedId("");
    setDraft({
      id: "",
      name: "新技能",
      description: "",
      triggers: "",
      agents: [],
      content: SKILL_TEMPLATE,
      path: "",
      updatedAt: "",
    });
  };

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      notify("info", "技能名称不能为空");
      return;
    }
    setBusy(true);
    try {
      const saved = await api.saveSkill(draft);
      notify("ok", `已保存技能「${saved.name}」`);
      await load(saved.id);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!draft?.id) return;
    const ok = await dialog.confirm({
      title: "删除技能",
      message: `删除「${draft.name}」？目录会移动到 backups，不会永久删除。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSkill(draft.id);
      notify("ok", "技能已删除");
      await load();
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const toggleAgent = async (agentId: string) => {
    if (!draft?.id) {
      notify("info", "先保存技能，再分配给 Agent");
      return;
    }
    const attached = !draft.agents.includes(agentId);
    try {
      const saved = await api.assignSkillAgent(draft.id, agentId, attached);
      setDraft({ ...saved });
      setSkills((list) => list.map((s) => (s.id === saved.id ? saved : s)));
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const installed = snapshot.agents.filter((a) => a.installed && a.id !== "__universal__");

  return (
    <div>
      <div className="toolbar">