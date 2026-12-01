import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  GripHorizontal,
  ListPlus,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api, errText } from "./lib/api";
import type { AgentSession, LedgerEntry, Snapshot, TodoView } from "./lib/types";
import { timeAgo } from "./lib/format";
import { AgentIcon } from "./components/AgentIcon";
import { useDialog } from "./components/Dialog";

type ComposerKind = "quick_note" | "todo" | "brief";

const KIND_LABEL: Record<ComposerKind, string> = {
  quick_note: "速记",
  todo: "待办",
  brief: "指令",
};

function dayKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function ProgressChart({ entries }: { entries: LedgerEntry[] }) {
  const [active, setActive] = useState<number | null>(null);
  const days = useMemo(() => {
    const arr: { label: string; key: string; count: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      arr.push({ label: `${d.getMonth() + 1}/${d.getDate()}`, key: dayKey(d), count: 0 });
    }
    const index = new Map(arr.map((d) => [d.key, d]));
    for (const e of entries) {
      if (e.kind === "injection") continue;
      const d = new Date(e.timestamp);
      const cell = index.get(dayKey(d));
      if (cell) cell.count += 1;
    }
    return arr;
  }, [entries]);

  const max = Math.max(1, ...days.map((d) => d.count));
  const width = 300;
  const height = 68;
  const step = width / Math.max(1, days.length - 1);
  const points = days
    .map((d, i) => `${i * step},${height - 8 - (d.count / max) * (height - 20)}`)
    .join(" ");
  const total = days.reduce((n, d) => n + d.count, 0);

  return (
    <div className="widget-chart">
      <div className="widget-chart-head">
        <strong>最近 14 天进度</strong>
        <span>{total} 条记录</span>
      </div>
      <div className="widget-chart-plot">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id="wchart" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(110,168,254,0.35)" />
              <stop offset="100%" stopColor="rgba(110,168,254,0)" />
            </linearGradient>
          </defs>
          <polygon points={`0,${height} ${points} ${width},${height}`} fill="url(#wchart)" />
          <polyline points={points} fill="none" stroke="#6ea8fe" strokeWidth="2" />
          {active !== null && (
            <line
              x1={active * step}
              y1={0}
              x2={active * step}
              y2={height}
              stroke="rgba(139,124,255,0.55)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
          )}
          {days.map((d, i) => (
            <circle
              key={d.key}
              cx={i * step}
              cy={height - 8 - (d.count / max) * (height - 20)}
              r={i === active || i === days.length - 1 ? 3 : 1.6}
              fill={i === days.length - 1 ? "#8b7cff" : "#6ea8fe"}
            />
          ))}
          {days.map((d, i) => (
            <rect
              key={`hit-${d.key}`}
              x={i * step - step / 2}
              y={0}
              width={step}
              height={height}
              fill="rgba(0,0,0,0)"
              pointerEvents="all"
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onClick={() => setActive((prev) => (prev === i ? null : i))}
            />
          ))}
        </svg>
        {active !== null && (
          <div
            className="widget-chart-tip"
            style={{
              left: `${(active / Math.max(1, days.length - 1)) * 100}%`,
              transform: `translate(${
                active === 0 ? "0" : active === days.length - 1 ? "-100%" : "-50%"
              }, -100%)`,
            }}
          >
            <strong>{days[active].label}</strong>
            <span>{days[active].count} 条记录</span>
          </div>
        )}
      </div>
      <div className="widget-chart-axis">
        <span>{days[0].label}</span>
        <span>{days[days.length - 1].label}</span>
      </div>
    </div>
  );
}

export function Widget() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [composerKind, setComposerKind] = useState<ComposerKind>("quick_note");
  const [projectId, setProjectId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState("");
  const [showTasks, setShowTasks] = useState(true);
  const [agentFilter, setAgentFilter] = useState("all");
  const [opacity, setOpacity] = useState(() => {
    const stored = Number(localStorage.getItem("logtrace.widget.opacity") ?? "100");
    return Number.isFinite(stored) && stored >= 25 && stored <= 100 ? stored : 100;
  });
  const [pinned, setPinned] = useState(false);
  const [mini, setMini] = useState(
    () => localStorage.getItem("logtrace.widget.mini") === "1",
  );
  const dialog = useDialog();

  const load = () =>
    Promise.all([api.snapshot(), api.scanSessions()])
      .then(([snap, list]) => {
        setSnapshot(snap);
        setSessions(list);
        setProjectId((prev) => prev || snap.projects[0]?.id || "");
      })
      .catch(() => {});

  useEffect(() => {
    load();
    api.setWidgetMini(localStorage.getItem("logtrace.widget.mini") === "1").catch(() => {});
    const un = listen("ledger-changed", () => load());
    const unPin = listen<boolean>("widget-pin-changed", (event) => setPinned(event.payload));
    const unMini = listen<boolean>("widget-mini-changed", (event) => setMini(event.payload));
    return () => {
      un.then((fn) => fn());
      unPin.then((fn) => fn());
      unMini.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const stored = Number(localStorage.getItem("logtrace.widget.opacity") ?? "100");
    if (Number.isFinite(stored) && stored >= 25 && stored <= 100) {
      setOpacity(stored);
    } else {
      setOpacity(100);
      localStorage.setItem("logtrace.widget.opacity", "100");
    }
  }, []);

  const project = snapshot?.projects.find((p) => p.id === projectId);
  const hasInjectedContract = project?.injected.some((item) => item.injected) ?? false;

  const showFlash = (message: string) => {
    setFlash(message);
    window.setTimeout(() => setFlash(""), 3200);
  };

  const submit = async () => {
    if (!project || !text.trim() || busy) return;
    setBusy(true);
    try {
      if (composerKind === "brief") {
        await api.appendBrief(project.id, text.trim());
      } else {
        await api.appendNote(project.id, composerKind, text.trim());
      }
      setText("");
      showFlash(`已登记${KIND_LABEL[composerKind]}`);
      await load();
    } catch (e) {
      showFlash(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const startTodo = async (id: string) => {
    try {
      const message = await api.runTodo(id);
      showFlash(message);
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const finishTodo = async (id: string) => {
    try {
      await api.updateTodo(id, "done");
      showFlash("待办已完成");
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const editTodo = async (todo: TodoView) => {
    const value = await dialog.prompt({
      title: "编辑待办",
      message: "修改这条待办的内容",
      defaultValue: todo.content,
      confirmText: "保存",
    });
    if (!value || !value.trim() || value.trim() === todo.content) return;
    try {
      await api.updateTodo(todo.id, todo.status, value.trim());
      showFlash("待办已更新");
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const removeTodo = async (todo: TodoView) => {
    const ok = await dialog.confirm({
      title: "删除待办",
      message: `删除这条待办？\n\n${todo.content}`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteTodo(todo.id);
      showFlash("待办已删除");
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const editNote = async (note: LedgerEntry) => {
    const value = await dialog.prompt({
      title: "编辑速记",
      message: "修改这条速记的内容",
      defaultValue: note.summary,
      confirmText: "保存",
    });
    if (!value || !value.trim() || value.trim() === note.summary) return;
    try {
      await api.updateNote(note.id, value.trim());
      showFlash("速记已更新");
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const removeNote = async (note: LedgerEntry) => {
    const ok = await dialog.confirm({
      title: "删除速记",
      message: `删除这条速记？\n\n${note.summary}`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteEntry(note.id);
      showFlash("速记已删除");
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const pickProjectFolder = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择具体的项目目录",
      });
      if (typeof picked !== "string" || !picked.trim()) return;
      const created = await api.addProject(picked);
      showFlash(`已登记项目「${created.name}」`);
      await load();
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const registerTask = async (session: AgentSession) => {
    if (!session.cwd) {
      showFlash("该会话没有记录工作目录，请选择具体的项目目录");
      await pickProjectFolder();
      return;
    }
    try {
      const created = await api.addProject(session.cwd);
      showFlash(`已登记项目「${created.name}」`);
      await load();
    } catch (e) {
      const message = errText(e);
      if (
        message.includes("系统目录") ||
        message.includes("用户根目录") ||
        message.includes("容器目录")
      ) {
        showFlash("这个目录不能作为单个项目，请选择具体的项目子目录");
        await pickProjectFolder();
      } else {
        showFlash(message);
      }
    }
  };

  const openTask = async (session: AgentSession) => {
    if (!session.cwd) {
      showFlash("该会话没有记录工作目录");
      return;
    }
    try {
      await api.openPath(session.cwd);
    } catch (e) {
      showFlash(errText(e));
    }
  };

  const today = new Date().toDateString();
  const todayCount =
    snapshot?.entries.filter(
      (e) => e.kind !== "injection" && new Date(e.timestamp).toDateString() === today,
    ).length ?? 0;
  const pending = snapshot?.stats.pendingProposals ?? 0;
  const openTodos = snapshot?.todos.filter((t) => t.status !== "done").slice(0, 7) ?? [];
  const doingTodos = snapshot?.todos.filter((t) => t.status === "doing") ?? [];
  const quickNotes =
    snapshot?.entries
      .filter((e) => e.kind === "quick_note")
      .slice(-5)
      .reverse() ?? [];
  const recentSession = sessions.find((s) => {
    const t = Date.parse(s.updatedAt);
    return Number.isFinite(t) && Date.now() - t < 15 * 60 * 1000;
  });

  const agents = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const s of sessions) {
      const cur = map.get(s.agentId) ?? { id: s.agentId, name: s.agent, count: 0 };
      cur.count += 1;
      map.set(s.agentId, cur);
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [sessions]);

  const taskList = useMemo(() => {
    const list = agentFilter === "all" ? sessions : sessions.filter((s) => s.agentId === agentFilter);
    return list.slice(0, 8);
  }, [sessions, agentFilter]);

  const togglePin = async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await api.setWidgetPinned(next);
      showFlash(next ? "已固定；再点一次固定键即可解除" : "已解除固定，可以拖动组件");
    } catch (e) {
      setPinned(!next);
      showFlash(errText(e));
    }
  };

  const toggleMini = async () => {
    const next = !mini;
    setMini(next);
    localStorage.setItem("logtrace.widget.mini", next ? "1" : "0");
    try {
      await api.setWidgetMini(next);
    } catch (e) {
      setMini(!next);
      showFlash(errText(e));
    }
  };

  const changeOpacity = (value: number) => {
    setOpacity(value);
    localStorage.setItem("logtrace.widget.opacity", String(value));
  };

  return (
    <div
      className={`widget-shell ${mini ? "widget-mini-mode" : "widget-tall"}`}
      style={{ opacity: opacity / 100 }}
    >
      <div className="widget-card">
        <header
          className={`widget-head${pinned ? " pinned" : ""}`}
          onMouseDown={(e) => {
            if (pinned) return;
            if ((e.target as HTMLElement).closest("button,input")) return;
            getCurrentWindow().startDragging().catch(() => {});
          }}
        >
          <div className="widget-brand" data-tauri-drag-region>
            <span className="widget-logo">
              <svg width="12" height="12" viewBox="0 0 20 20" fill="none">
                <path d="M4 15.5V11" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
                <path d="M10 15.5V7" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
                <path d="M16 15.5V4" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
              </svg>
            </span>
            <strong>Log Trace</strong>
            {!mini && (
              <span className="widget-live">
                <span className="dot ok" /> LIVE
              </span>
            )}
            {!pinned && <GripHorizontal size={12} className="widget-grip" />}
          </div>
          <div className="widget-head-actions">
            <button
              className="widget-close"
              title={mini ? "展开完整组件" : "切换迷你模式"}
              onClick={toggleMini}
            >
              {mini ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
            </button>
            <button
              className={`widget-close${pinned ? " active" : ""}`}
              title={pinned ? "取消固定" : "固定组件"}
              onClick={togglePin}
            >
              <Pin size={13} />
            </button>
            <button
              className="widget-close"
              title="隐藏组件"
              onClick={() => api.setWidgetVisible(false)}
            >
              <X size={13} />
            </button>
          </div>
        </header>

        {!mini && (
          <div className="widget-opacity-row">
            <span>透明度</span>
            <input
              type="range"
              min={25}
              max={100}
              step={5}
              value={opacity}
              onChange={(e) => changeOpacity(Number(e.target.value))}
            />
            <em>{opacity}%</em>
          </div>
        )}

        {!mini && (
          <div className="widget-stats">
            <div>
              <strong>{todayCount}</strong>
              <span>今日记录</span>
            </div>
            <div>
              <strong className={pending > 0 ? "warn" : ""}>{pending}</strong>
              <span>待审批</span>
            </div>
            <div>
              <strong>{doingTodos.length}</strong>
              <span>进行中</span>
            </div>
          </div>
        )}

        {!mini && (
          <div className="widget-composer">
          <div className="widget-composer-top">
            <div className="widget-kind-tabs">
              {(["quick_note", "todo", "brief"] as ComposerKind[]).map((kind) => (
                <button
                  key={kind}
                  className={composerKind === kind ? "active" : ""}
                  onClick={() => setComposerKind(kind)}
                >
                  {KIND_LABEL[kind]}
                </button>
              ))}
            </div>
            <select
              className="widget-project-select"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {snapshot?.projects.length === 0 && <option value="">没有项目</option>}
              {snapshot?.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="widget-composer-input">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
              placeholder={
                composerKind === "brief"
                  ? "给这个项目登记一条指令…"
                  : composerKind === "todo"
                    ? "添加一条待办…"
                    : "快速记一条…"
              }
            />
            <button onClick={submit} disabled={busy || !text.trim() || !project}>
              <Plus size={15} />
            </button>
          </div>
          {composerKind === "brief" && (
            <>
              <div className="widget-hint">
                写入 <span className="mono">inbox/{project?.name?.replace(/\s+/g, "_") ?? "项目"}.md</span>
                ；Agent 需已注入契约，并在新会话开始时读取才会生效。
              </div>
              {!hasInjectedContract && (
                <div className="widget-hint warn">
                  ⚠ 这个项目还没有注入契约，Agent 不会自动读取 inbox。请先到「项目与注入」注入。
                </div>
              )}
            </>
          )}
        </div>
        )}

        {flash && <div className="widget-flash">{flash}</div>}

        {mini && <ProgressChart entries={snapshot?.entries ?? []} />}

        <div className="widget-section">
          <div className="widget-section-head">
            <strong>速记</strong>
            <span>最近 {quickNotes.length} 条</span>
          </div>
          <div className="widget-notes">
            {quickNotes.length === 0 ? (
              <div className="widget-empty">还没有速记，用上方输入框记一条。</div>
            ) : (
              quickNotes.map((note) => (
                <div className="widget-note" key={note.id}>
                  <div className="widget-note-body">
                    <p title={note.summary}>{note.summary}</p>
                    <span>
                      {note.project} · {timeAgo(note.timestamp)}
                    </span>
                  </div>
                  <div className="widget-note-actions">
                    <button title="编辑速记" onClick={() => editNote(note)}>
                      <Pencil size={11} />
                    </button>
                    <button className="danger" title="删除速记" onClick={() => removeNote(note)}>
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="widget-section">
          <div className="widget-section-head">
            <strong>待办</strong>
            <span>{openTodos.length} 条未完成</span>
            <button className="widget-mini" onClick={() => load()} title="刷新">
              <RefreshCw size={11} />
            </button>
          </div>
          <div className="widget-todos">
            {openTodos.length === 0 ? (
              <div className="widget-empty">没有未完成待办，可以直接在上方登记。</div>
            ) : (
              openTodos.map((todo) => (
                <div className={`widget-todo${todo.status === "doing" ? " doing" : ""}`} key={todo.id}>
                  <div>
                    <p title={todo.content}>{todo.content}</p>
                    <span>
                      {todo.project}
                      {todo.status === "doing" ? " · 进行中" : ""}
                    </span>
                  </div>
                  <div className="widget-todo-actions">
                    <button title="编辑待办" onClick={() => editTodo(todo)}>
                      <Pencil size={11} />
                    </button>
                    <button className="danger" title="删除待办" onClick={() => removeTodo(todo)}>
                      <Trash2 size={11} />
                    </button>
                    {todo.status !== "doing" ? (
                      <button title="立即执行" onClick={() => startTodo(todo.id)}>
                        <Play size={12} />
                      </button>
                    ) : (
                      <button title="标记完成" onClick={() => finishTodo(todo.id)}>
                        <Check size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {(doingTodos.length > 0 || recentSession) && (
          <div className="widget-running">
            <span className="dot ok" />
            <div>
              {doingTodos.length > 0 ? (
                <>
                  <strong>正在执行：{doingTodos[0].content}</strong>
                  <span>{doingTodos[0].project}</span>
                </>
              ) : (
                <>
                  <strong>最近活动：{recentSession?.title}</strong>
                  <span>
                    {recentSession?.agent}
                    {recentSession?.project ? ` · ${recentSession.project}` : ""} ·{" "}
                    {recentSession ? timeAgo(recentSession.updatedAt) : ""}
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {!mini && (
          <div className="widget-section widget-fold">
            <button className="widget-section-head as-button" onClick={() => setShowTasks((v) => !v)}>
              <strong>Agent 任务</strong>
              <span>{sessions.length} 个会话</span>
              {showTasks ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {showTasks && (
              <>
                <div className="widget-agent-chips">
                  <button
                    className={agentFilter === "all" ? "active" : ""}
                    onClick={() => setAgentFilter("all")}
                  >
                    全部
                  </button>
                  {agents.map((a) => (
                    <button
                      key={a.id}
                      className={agentFilter === a.id ? "active" : ""}
                      onClick={() => setAgentFilter(a.id)}
                    >
                      <AgentIcon id={a.id} name={a.name} size={14} />
                      {a.name}
                      <em>{a.count}</em>
                    </button>
                  ))}
                </div>
                <div className="widget-task-list">
                  {taskList.map((s) => (
                    <div className="widget-task" key={`${s.agentId}-${s.id}`}>
                      <AgentIcon id={s.agentId} name={s.agent} size={20} />
                      <div className="widget-task-body">
                        <p title={s.title}>{s.title}</p>
                        <span>
                          {s.project || s.agent} · {timeAgo(s.updatedAt)}
                        </span>
                      </div>
                      <div className="widget-task-actions">
                        <button
                          className="labeled"
                          title="把这个工作目录登记为项目"
                          onClick={() => registerTask(s)}
                          disabled={!s.cwd}
                        >
                          <ListPlus size={11} /> 登记
                        </button>
                        <button
                          title="打开工作目录"
                          onClick={() => openTask(s)}
                          disabled={!s.cwd}
                        >
                          <FolderOpen size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {taskList.length === 0 && <div className="widget-empty">暂无会话</div>}
                </div>
              </>
            )}
          </div>
        )}

        {!mini && <ProgressChart entries={snapshot?.entries ?? []} />}

        {!mini && (
          <div className="widget-actions">
            <button className="widget-btn primary" onClick={() => api.showMain()}>
              打开工作台 <ArrowUpRight size={12} />
            </button>
            <button className="widget-btn" onClick={() => api.setWidgetVisible(false)}>
              隐藏
            </button>
            <span className="widget-shield" title="Git 双钩子守护">
              <ShieldCheck size={12} />
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
