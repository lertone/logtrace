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
        const contentTop = 16;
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
  onStats,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onRefresh: () => Promise<void>;
  onStats?: (stats: { skills: number; assignments: number }) => void;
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

  useEffect(() => {
    onStats?.({
      skills: skills.length,
      assignments: skills.reduce((n, skill) => n + skill.agents.length, 0),
    });
  }, [skills, onStats]);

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
  const savedSkill = draft?.id ? skills.find((skill) => skill.id === draft.id) : undefined;
  const dirty =
    !!draft &&
    (!savedSkill ||
      draft.name !== savedSkill.name ||
      draft.description !== savedSkill.description ||
      draft.triggers !== savedSkill.triggers ||
      draft.content !== savedSkill.content ||
      draft.agents.join("|") !== savedSkill.agents.join("|"));

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="hint">技能是 SKILL.md 指令包；分配给 Agent 后会出现在项目契约索引里</span>
        </div>
        <div className="toolbar-right">
          <button className="btn primary" onClick={() => load()} title="刷新">
            <RefreshCw size={12} /> 刷新
          </button>
        </div>
      </div>

      <div className="persona-float-zone skill-pond">
        {skills.length === 0 ? (
          <div className="float-empty">
            还没有技能。点「技能库」标题右侧的 + 新建一条，它会变成池子里的一条鱼。
          </div>
        ) : (
          skills.map((skill, index) => (
            <FloatSkill
              key={skill.id}
              skill={skill}
              index={index}
              total={skills.length}
              selected={selectedId === skill.id}
              onSelect={() => {
                setSelectedId(skill.id);
                setDraft({ ...skill });
              }}
            />
          ))
        )}
      </div>

      <div className="skill-layout">
        <div className="panel skill-list">
          <div className="panel-head">
            <div className="panel-title">
              <Sparkles size={14} /> 技能库
            </div>
            <button className="skill-add" onClick={create} title="新建技能">
              <Plus size={15} />
            </button>
          </div>
          <div className="panel-body">
            <div className="persona-section-label">
              <span>技能</span>
              <span className="count">{skills.length}</span>
            </div>
            {skills.map((skill) => (
              <button
                key={skill.id}
                className={`persona-item${selectedId === skill.id ? " active" : ""}`}
                onClick={() => {
                  setSelectedId(skill.id);
                  setDraft({ ...skill });
                }}
              >
                <Fish size={14} />
                <div>
                  <strong>{skill.name}</strong>
                  <span>
                    {skill.agents.length} 个 Agent · {skill.description || "无描述"}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="panel skill-editor">
          <div className="panel-head">
            <div className="panel-title">
              {draft?.id ? `编辑技能 · ${draft.name}` : "新建技能"}
              {dirty && <span className="chip warn">未保存</span>}
            </div>
            <div className="row">
              {draft?.id && (
                <button className="btn ghost sm" onClick={remove}>
                  <Trash2 size={12} /> 删除
                </button>
              )}
              <button
                className="btn primary sm"
                onClick={save}
                disabled={busy || !draft || !dirty}
                title={!dirty ? "没有未保存的修改" : undefined}
              >
                <Save size={12} /> {busy ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
          <div className="panel-body skill-form">
            {draft ? (
              <>
                <div className="skill-fields">
                  <div className="field">
                    <label>名称</label>
                    <input
                      className="input"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>何时使用</label>
                    <input
                      className="input"
                      placeholder="例如：需要写发布说明、做代码审查时"
                      value={draft.triggers}
                      onChange={(e) => setDraft({ ...draft, triggers: e.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>一句话描述</label>
                  <input
                    className="input"
                    placeholder="给 Agent 看的技能索引说明"
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>分配给 Agent</label>
                  <div className="skill-agent-row">
                    {installed.map((agent) => {
                      const active = draft.agents.includes(agent.id);
                      return (
                        <button
                          key={agent.id}
                          className={`skill-agent-chip${active ? " active" : ""}`}
                          onClick={() => toggleAgent(agent.id)}
                          title={draft.id ? "切换分配" : "先保存技能"}
                        >
                          <AgentIcon id={agent.id} name={agent.name} size={16} />
                          {agent.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="field skill-content-field">
                  <label>SKILL.md 内容</label>
                  <textarea
                    className="textarea persona-textarea skill-textarea"
                    value={draft.content}
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                  />
                </div>
                <div className="persona-editor-foot">
                  <span>{draft.content.length} 字符</span>
                  <span>{dirty ? "修改尚未保存" : "已保存"}</span>
                </div>
                {draft.path && (
                  <div className="hint mono" style={{ marginTop: 8 }}>
                    {draft.path}
                  </div>
                )}
              </>
            ) : (
              <div className="muted small">选择一条鱼，或新建技能。</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
