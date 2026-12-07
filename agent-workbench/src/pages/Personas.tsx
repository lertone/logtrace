import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  FileText,
  FolderOpen,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { SkillsLibrary } from "./Skills";
import { api, errText } from "../lib/api";
import type { DetectedAgent, PersonaFile, PersonaPoolView, Snapshot } from "../lib/types";
import { fmtDateTime, shortPath } from "../lib/format";
import { AgentIcon } from "../components/AgentIcon";
import { useDialog } from "../components/Dialog";
import { appendAttachmentRefs, useAttachmentIntake } from "../components/Attachments";

const MEMORY_TEMPLATE = `# 长期记忆

> 按需读取；只有「## 置顶」下的条目会常驻提示词。其余内容 Agent 需要时再打开本文件。

## 置顶
- 

## 偏好
- 

## 踩过的坑
- 
`;

const TEMPLATE = `# 人设

> 只写身份、语气和边界，常驻注入；建议 800–1200 字。长期偏好请写进 MEMORY.md。

## 身份
你是一个……

## 说话方式
- 

## 边界 / 不要做
- 
`;

const TARGET_UNASSIGNED = "__unassigned__";

function FloatAgent({
  agent,
  activity,
  dragging,
  index,
  total,
  onBeginDrag,
}: {
  agent: DetectedAgent;
  activity: number;
  dragging: boolean;
  index: number;
  total: number;
  onBeginDrag: (agentId: string, e: React.PointerEvent) => void;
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
        const maxX = Math.max(40, parent.clientWidth - 86);
        const rows = Math.max(1, Math.min(5, Math.ceil(total / 4)));
        const perRow = Math.ceil(total / rows);
        const band = index % rows;
        const col = Math.floor(index / rows);
        const contentTop = 16;
        const contentBottom = parent.clientHeight - 8;
        const rowH = (contentBottom - contentTop) / rows;
        const laneTop = contentTop + band * rowH;
        const laneBottom = laneTop + rowH - 57;
        const laneHeight = Math.max(4, laneBottom - laneTop);
        const s = state.current;
        if (s.x === 0 && s.y === 0) {
          s.x = Math.min(maxX, (col + 0.4) * (maxX / Math.max(1, perRow)) + Math.random() * 24);
          s.y = laneTop + Math.random() * laneHeight;
          s.tx = Math.min(maxX, (col + 0.6) * (maxX / Math.max(1, perRow)));
          s.ty = laneTop + Math.random() * laneHeight;
          s.lastX = s.x;
          s.switchAt = now + 5000 + Math.random() * 5000;
        }
        if (!dragging) {
          const dt = Math.min(64, now - last) / 16.67;
          const dx = s.tx - s.x;
          const dy = s.ty - s.y;
          const dist = Math.hypot(dx, dy) || 1;
          if (dist < 14 || now > s.switchAt) {
            s.tx = 8 + Math.random() * maxX;
            s.ty = laneTop + Math.random() * laneHeight;
            s.switchAt = now + 5000 + Math.random() * 6000;
          }
          const speed = (0.28 + activity * 0.62) * dt;
          s.x += (dx / dist) * speed + Math.sin(now / 780 + s.phase) * 0.4 * activity * dt;
          s.y +=
            (dy / dist) * speed * 0.35 +
            Math.sin(now / 610 + s.phase * 1.7) * 0.45 * activity * dt;
          s.x = Math.max(4, Math.min(maxX, s.x));
          s.y = Math.max(laneTop - 4, Math.min(laneBottom, s.y));
          if (iconRef.current) {
            const dir = s.x < s.lastX ? -1 : 1;
            iconRef.current.style.transform = `scaleX(${dir})`;
            s.lastX = s.x;
          }
        }
        el.style.transform = `translate3d(${s.x}px, ${s.y}px, 0)`;
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [activity, dragging, index, total]);

  return (
    <button
      ref={ref}
      className={`agent-float${dragging ? " dragging" : ""}`}
      onPointerDown={(e) => onBeginDrag(agent.id, e)}
      title={`${agent.name} · 拖动分配到人设池`}
    >
      <span ref={iconRef} className="float-icon">
        <AgentIcon id={agent.id} name={agent.name} size={32} />
      </span>
      <span>{agent.name}</span>
    </button>
  );
}

export function Personas({
  snapshot,
  notify,
  onRefresh,
  initialView = "personas",
  onStats,
  onSkillStats,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onRefresh: () => Promise<void>;
  initialView?: "personas" | "skills";
  onStats?: (stats: { pools: number; personas: number }) => void;
  onSkillStats?: (stats: { skills: number; assignments: number }) => void;
}) {
  const [pools, setPools] = useState<PersonaPoolView[]>([]);
  const [poolId, setPoolId] = useState("");
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [baseText, setBaseText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activity, setActivity] = useState<Record<string, number>>({});
  const [draggingAgent, setDraggingAgent] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const dialog = useDialog();
  const intake = useAttachmentIntake(
    (items) => setContent((prev) => appendAttachmentRefs(prev, items)),
    notify,
    "persona-editor",
  );

  const installed = useMemo(
    () => snapshot.agents.filter((a) => a.installed),
    [snapshot.agents],
  );

  const assigned = useMemo(() => {
    const map = new Map<string, string>();
    for (const pool of pools) {
      for (const agentId of pool.agents) map.set(agentId, pool.id);
    }
    return map;
  }, [pools]);

  const unassigned = useMemo(
    () => installed.filter((a) => !assigned.has(a.id)),
    [installed, assigned],
  );

  const pool = pools.find((p) => p.id === poolId);
  const files = pool?.files ?? [];
  const personaFiles = files.filter((f) => f.kind === "persona");
  const attachments = files.filter((f) => f.kind === "attachment");
  const current = files.find((f) => f.name === selected);
  const dirty =
    current?.kind === "persona"
      ? content !== (baseText ?? "")
      : !current && (content.length > 0 || name !== "PERSONA.md");

  const pickFile = async (targetPool: PersonaPoolView, f?: PersonaFile) => {
    if (!f) {
      setSelected("");
      setName("PERSONA.md");
      setContent("");
      setBaseText(null);
      return;
    }
    setSelected(f.name);
    setName(f.name);
    if (f.kind === "persona") {
      setLoading(true);
      try {
        const text = await api.readPoolPersona(targetPool.id, f.name);
        setContent(text);
        setBaseText(text);
      } catch (e) {
        notify("error", errText(e));
      } finally {
        setLoading(false);
      }
    } else {
      setContent("");
      setBaseText(null);
    }
  };

  const loadPools = async (preferPool?: string, preferFile?: string) => {
    try {
      const list = await api.listPersonaPools();
      setPools(list);
      const pick = list.find((p) => p.id === (preferPool ?? poolId)) ?? list[0];
      if (pick) {
        setPoolId(pick.id);
        const file =
          pick.files.find((f) => f.name === preferFile) ??
          pick.files.find((f) => f.kind === "persona");
        await pickFile(pick, file);
      } else {
        setPoolId("");
        setSelected("");
        setName("PERSONA.md");
        setContent("");
        setBaseText(null);
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };

  useEffect(() => {
    if (initialView !== "personas") return;
    loadPools();
    api
      .scanSessions()
      .then((list) => {
        const now = Date.now();
        const map: Record<string, { count: number; last: number }> = {};
        for (const s of list) {
          const cur = map[s.agentId] ?? { count: 0, last: 0 };
          cur.count += 1;
          const t = Date.parse(s.updatedAt) || 0;
          if (t > cur.last) cur.last = t;
          map[s.agentId] = cur;
        }
        const out: Record<string, number> = {};
        for (const [id, v] of Object.entries(map)) {
          const hours = Math.max(0, (now - v.last) / 3_600_000);
          const freshness = Math.exp(-hours / 48);
          out[id] = 0.55 + Math.min(1.6, freshness * 1.15 + Math.min(v.count, 20) / 24);
        }
        setActivity(out);
      })
      .catch(() => {});
  }, [initialView]);

  const selectPool = async (p: PersonaPoolView) => {
    setPoolId(p.id);
    await pickFile(p, p.files.find((f) => f.kind === "persona"));
  };

  const assign = async (agentId: string, target: string | null) => {
    try {
      const list = await api.assignPersonaPool(agentId, target);
      setPools(list);
      if (target) {
        const next = list.find((p) => p.id === target);
        const file = next?.files.find((f) => f.name === `agent-${agentId}.md`);
        if (next) {
          setPoolId(next.id);
          if (file) await pickFile(next, file);
        }
        notify(
          "ok",
          file
            ? `已分配；共享人设优先，${file.name} 只作为该 Agent 的专属记忆，其他 Agent 不会读取；已刷新全局人设与项目人设文件`
            : "已分配，并自动创建专属记忆文件（不会覆盖共享人设）；已刷新全局人设与项目人设文件",
        );
      } else {
        notify(
          "ok",
          "已移出人设池，专属记忆已移到 backups；已刷新该 Agent 的全局人设与项目人设文件",
        );
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const beginDrag = (agentId: string, e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    let activated = false;
    const onMove = (ev: PointerEvent) => {
      if (!activated && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      activated = true;
      setDraggingAgent(agentId);
      setGhost({ id: agentId, x: ev.clientX, y: ev.clientY });
      const targetEl = document
        .elementFromPoint(ev.clientX, ev.clientY)
        ?.closest("[data-agent-drop]");
      setDropTarget(targetEl?.getAttribute("data-agent-drop") ?? null);
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (activated) {
        const targetEl = document
          .elementFromPoint(ev.clientX, ev.clientY)
          ?.closest("[data-agent-drop]");
        const target = targetEl?.getAttribute("data-agent-drop");
        if (target) {
          assign(agentId, target === TARGET_UNASSIGNED ? null : target);
        }
      }
      setDraggingAgent(null);
      setGhost(null);
      setDropTarget(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const syncProjects = async () => {
    setSyncing(true);
    try {
      const changed = await api.syncPersonaProjects();
      notify(
        "ok",
        changed > 0
          ? `已刷新 ${changed} 处已登记项目/Agent 的人设规则（不会新增项目或契约）`
          : "没有需要刷新的已登记项目规则",
      );
      await loadPools();
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSyncing(false);
    }
  };

  const newPool = async () => {
    const value = await dialog.prompt({
      title: "新建人设池",
      message: "给这个池起个名字，例如「前端 Agent」「写作助手」。",
      placeholder: "人设池名称",
    });
    if (!value?.trim()) return;
    try {
      const created = await api.createPersonaPool(value.trim());
      notify("ok", `已创建人设池「${created.name}」`);
      await loadPools(created.id);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const renamePool = async (p: PersonaPoolView) => {
    const value = await dialog.prompt({
      title: "重命名人设池",
      message: `当前名称：${p.name}`,
      defaultValue: p.name,
      confirmText: "保存",
    });
    if (!value?.trim() || value.trim() === p.name) return;
    try {
      await api.renamePersonaPool(p.id, value.trim());
      await loadPools(p.id);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const deletePool = async (p: PersonaPoolView) => {
    const ok = await dialog.confirm({
      title: "删除人设池",
      message: `删除人设池「${p.name}」？其中的 ${p.files.length} 个文件会被移动到 backups 备份目录，不会永久删除。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deletePersonaPool(p.id);
      notify("ok", "人设池已删除（可在 backups 找回）");
      await loadPools();
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const newPersona = () => {
    if (!pool) {
      notify("info", "请先创建或选择一个人设池");
      return;
    }
    setSelected("");
    setName("PERSONA.md");
    setContent(TEMPLATE);
    setBaseText(null);
  };

  const newMemory = () => {
    if (!pool) {
      notify("info", "请先创建或选择一个人设池");
      return;
    }
    setSelected("");
    setName("MEMORY.md");
    setContent(MEMORY_TEMPLATE);
    setBaseText(null);
  };

  const save = async () => {
    if (!pool) {
      notify("info", "请先创建或选择一个人设池");
      return;
    }
    if (!name.trim()) {
      notify("info", "文件名不能为空");
      return;
    }
    setSaving(true);
    try {
      const file = await api.savePoolPersona(
        pool.id,
        name.trim(),
        content,
        baseText ?? undefined,
      );
      notify("ok", `已保存 ${file.name}`);
      await loadPools(pool.id, file.name);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (f: PersonaFile) => {
    if (!pool) return;
    const ok = await dialog.confirm({
      title: "删除人设 / 记忆文件",
      message: `删除「${f.name}」？文件会先移动到 backups 备份目录。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deletePoolPersona(pool.id, f.name);
      notify("ok", "已删除（可在 backups 找回）");
      await loadPools(pool.id);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const attach = async () => {
    if (!pool) {
      notify("info", "请先创建或选择一个人设池");
      return;
    }
    try {
      const picked = await open({ multiple: false, title: "选择人设附件" });
      if (typeof picked !== "string") return;
      const file = await api.attachPoolPersona(pool.id, picked);
      notify("ok", `附件已加入：${file.name}`);
      await loadPools(pool.id);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const dropClass = (id: string) => (dropTarget === id ? " drop-target" : "");
  const totalPersonas = pools.reduce(
    (n, p) => n + p.files.filter((f) => f.kind === "persona").length,
    0,
  );
  const ghostAgent = ghost ? snapshot.agents.find((a) => a.id === ghost.id) : null;

  useEffect(() => {
    if (initialView !== "personas") return;
    onStats?.({ pools: pools.length, personas: totalPersonas });
  }, [pools, totalPersonas, initialView, onStats]);

  if (initialView === "skills") {
    return (
      <SkillsLibrary
        snapshot={snapshot}
        notify={notify}
        onRefresh={onRefresh}
        onStats={onSkillStats}
      />
    );
  }

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <span className="hint">按住 Agent 图标拖动，放进池子即可分配；池之间可直接拖动转移</span>
        </div>
        <div className="toolbar-right">
          <button className="btn primary" onClick={() => loadPools()}>
            <RefreshCw size={12} /> 刷新
          </button>
          <button className="btn primary" onClick={syncProjects} disabled={syncing}>
            <RefreshCw size={12} /> {syncing ? "刷新中…" : "刷新已登记项目规则"}
          </button>
        </div>
      </div>
      <p
        className="muted small"
        style={{
          margin: "0 0 10px",
          lineHeight: 1.7,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
        title="分配会立刻写入该 Agent 的全局人设与项目人设文件；已经开着的旧会话可能不会重读，新会话生效。"
      >
        分配会立刻写入该 Agent 的全局人设与项目人设文件；已经开着的旧会话可能不会重读，新会话生效。
      </p>

      <div
        className={`persona-float-zone${dropClass(TARGET_UNASSIGNED)}`}
        data-agent-drop={TARGET_UNASSIGNED}
      >
        {unassigned.length === 0 ? (
          <div className="float-empty">
            所有已安装 Agent 都已分配人设池。把池中的 Agent 拖回这里可恢复无人设状态。
          </div>
        ) : (
          unassigned.map((a, index) => (
            <FloatAgent
              key={a.id}
              agent={a}
              index={index}
              total={unassigned.length}
              activity={activity[a.id] ?? 0.7}
              dragging={draggingAgent === a.id}
              onBeginDrag={beginDrag}
            />
          ))
        )}
      </div>

      <div className="pools-grid">
        {pools.map((p) => (
          <div
            key={p.id}
            className={`pool-card${poolId === p.id ? " active" : ""}${dropClass(p.id)}`}
            data-agent-drop={p.id}
            onClick={() => selectPool(p)}
          >
            <div className="pool-head">
              <div>
                <strong>{p.name}</strong>
                <span>
                  {p.agents.length} 个 Agent · {p.files.filter((f) => f.kind === "persona").length}{" "}
                  份人设/记忆
                </span>
              </div>
              <div className="pool-tools">
                <button
                  className="icon-btn"
                  title="重命名"
                  onClick={(e) => {
                    e.stopPropagation();
                    renamePool(p);
                  }}
                >
                  <Pencil size={12} />
                </button>
                <button
                  className="icon-btn"
                  title="删除人设池"
                  onClick={(e) => {
                    e.stopPropagation();
                    deletePool(p);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            <div className="pool-agents">
              {p.agents.length === 0 ? (
                <span className="muted small">把 Agent 拖进这个池</span>
              ) : (
                p.agents.map((id) => {
                  const agent = snapshot.agents.find((a) => a.id === id);
                  return (
                    <span
                      key={id}
                      className="pool-agent"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        beginDrag(id, e);
                      }}
                      title={agent?.name ?? id}
                    >
                      <AgentIcon id={id} name={agent?.name ?? id} size={20} />
                      <span>{agent?.name ?? id}</span>
                      <button
                        className="pool-agent-x"
                        title="移出人设池"
                        onClick={(e) => {
                          e.stopPropagation();
                          assign(id, null);
                        }}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  );
                })
              )}
            </div>
          </div>
        ))}
        <button className="pool-add" onClick={newPool} title="新建人设池">
          <Plus size={22} />
        </button>
      </div>

      {pool && (
        <div className="persona-layout" style={{ marginTop: 14 }}>
          <div className="panel persona-list">
            <div className="panel-head">
              <div className="panel-title">
                <UserRound size={14} /> {pool.name}
              </div>
            </div>
            <div className="panel-body persona-file-list">
              <div className="persona-section-label">
                <span>人设 / 记忆文件</span>
                <span className="count">{personaFiles.length}</span>
              </div>
              {personaFiles.map((f) => (
                <button
                  key={f.name}
                  className={`persona-item${selected === f.name ? " active" : ""}`}
                  onClick={() => pickFile(pool, f)}
                >
                  <FileText size={14} />
                  <div>
                    <strong>
                      {f.name}
                      {(f.name.startsWith("agent-") ||
                        /^memory\.(md|txt)$/i.test(f.name)) && (
                        <span className="chip muted" style={{ marginLeft: 6 }}>
                          记忆
                        </span>
                      )}
                    </strong>
                    <span>
                      {Math.max(1, Math.round(f.size / 1024))} KB · {fmtDateTime(f.modified)}
                    </span>
                  </div>
                </button>
              ))}
              <button className="persona-add" onClick={newPersona}>
                <Plus size={14} /> 新建人设
              </button>
              <button className="persona-add" onClick={newMemory}>
                <Plus size={14} /> 新建记忆
              </button>

              <div className="persona-section-label">
                <span>附件</span>
                <span className="count">{attachments.length}</span>
              </div>
              {attachments.map((f) => (
                <div
                  key={f.name}
                  className={`persona-item${selected === f.name ? " active" : ""}`}
                >
                  <button className="persona-open" onClick={() => pickFile(pool, f)}>
                    <Paperclip size={13} />
                    <div>
                      <strong>{f.name}</strong>
                      <span>{Math.max(1, Math.round(f.size / 1024))} KB</span>
                    </div>
                  </button>
                  <button className="icon-btn" onClick={() => remove(f)} title="删除附件">
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              <button className="persona-add" onClick={attach}>
                <Paperclip size={14} /> 添加附件
              </button>
            </div>
          </div>

          <div className="panel persona-editor">
            <div className="panel-head">
              <div className="panel-title">
                {current?.kind === "attachment"
                  ? "附件信息"
                  : current?.kind === "persona" &&
                      (current.name.startsWith("agent-") ||
                        /^memory\.(md|txt)$/i.test(current.name))
                    ? "编辑记忆"
                    : "编辑人设"}
                {current?.kind === "persona" && (
                  <span className="persona-file-name" title={current.name}>
                    {current.name}
                  </span>
                )}
                {dirty && current?.kind !== "attachment" && (
                  <span className="chip warn">未保存</span>
                )}
              </div>
              <div className="row">
                {current?.kind === "attachment" ? (
                  <button className="btn sm" onClick={() => api.openPath(current.path)}>
                    <FolderOpen size={12} /> 打开附件
                  </button>
                ) : (
                  <>
                    <button
                      className="btn ghost sm"
                      onClick={() =>
                        api
                          .openPath(
                            current?.kind === "persona"
                              ? current.path.replace(/[\\/][^\\/]+$/, "")
                              : pool?.dir ?? "",
                          )
                          .catch((e) => notify("error", errText(e)))
                      }
                      disabled={!pool}
                      title="在文件管理器中打开人设文件所在目录"
                    >
                      <FolderOpen size={12} /> 打开位置
                    </button>
                    {current?.kind === "persona" && (
                      <button className="btn ghost sm" onClick={() => remove(current)}>
                        <Trash2 size={12} /> 删除
                      </button>
                    )}
                    <button
                      className="btn primary sm"
                      onClick={save}
                      disabled={saving || loading || !dirty}
                      title={!dirty ? "没有未保存的修改" : undefined}
                    >
                      <Save size={12} /> {saving ? "保存中…" : "保存"}
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="panel-body persona-editor-body">
              {current?.kind === "attachment" ? (
                <div>
                  <p className="muted small" style={{ lineHeight: 1.8 }}>
                    附件位于该池的 assets 子目录；Agent 只在任务需要时按路径读取，不会整段常驻。
                  </p>
                  <div className="kv-row">
                    <span className="k">文件名</span>
                    <span className="v">{current.name}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">路径</span>
                    <span className="v" title={current.path}>
                      {shortPath(current.path, 64)}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="persona-edit-form">
                  <div className="field persona-name-field">
                    <label>文件名</label>
                    <input
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="PERSONA.md / SOUL.md"
                    />
                  </div>
                  <label className="persona-content-label">
                    {current?.kind === "persona" &&
                    (current.name.startsWith("agent-") ||
                      /^memory\.(md|txt)$/i.test(current.name))
                      ? "记忆内容"
                      : "内容"}
                    <span className="muted">
                      {current?.kind === "persona" &&
                      (current.name.startsWith("agent-") ||
                        /^memory\.(md|txt)$/i.test(current.name))
                        ? "按需读取；只有「## 置顶」或 [pin] 标记的少数几条会常驻"
                        : "身份 / 语气 / 边界，常驻注入；完整人设建议 800–1200 字"}
                    </span>
                  </label>
                  <textarea
                    className="textarea persona-textarea"
                    {...intake.zoneProps}
                    value={loading ? "读取中…" : content}
                    onChange={(e) => setContent(e.target.value)}
                    onPaste={intake.onPaste}
                    onDragOver={intake.onDragOver}
                    onDragLeave={intake.onDragLeave}
                    onDrop={intake.onDrop}
                    disabled={loading}
                    placeholder={
                      current?.kind === "persona" &&
                      (current.name.startsWith("agent-") ||
                        /^memory\.(md|txt)$/i.test(current.name))
                        ? "长期记忆：偏好、踩过的坑、习惯…可写「## 置顶」段落放几条必须常驻的内容；可粘贴或拖入附件"
                        : "写下 AI 的身份、语气、边界…建议 800–1200 字；可粘贴或拖入图片、md 等附件"
                    }
                  />
                  <div className="persona-editor-foot">
                    <span>{content.length} 字符</span>
                    <span>{dirty ? "修改尚未保存" : "已保存"}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {ghost && ghostAgent && (
        <div
          className="agent-drag-ghost"
          style={{ left: ghost.x, top: ghost.y }}
        >
          <AgentIcon id={ghostAgent.id} name={ghostAgent.name} size={34} />
          <span>{ghostAgent.name}</span>
        </div>
      )}
    </div>
  );
}
