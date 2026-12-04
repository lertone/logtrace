import type { CSSProperties } from "react";
import { useState } from "react";
import {
  Activity,
  CalendarClock,
  Check,
  FolderPlus,
  FolderTree,
  NotebookPen,
  Pencil,
  ShieldAlert,
  ShieldCheck,
  Waypoints,
  X,
} from "lucide-react";
import type { ProjectView, Snapshot } from "../lib/types";
import type { Page } from "../components/Sidebar";
import { StatCard } from "../components/StatCard";
import { ProjectCard } from "../components/ProjectCard";
import { Timeline } from "../components/Timeline";
import { decisionMeta, timeAgo } from "../lib/format";

export function Overview({
  snapshot,
  onNavigate,
  onAddProject,
  onDiscover,
  onQuickCapture,
  onOpenPath,
  onSelectProject,
  onDeleteEntry,
  onRemoveProject,
  onConversations,
  onRenameTodo,
}: {
  snapshot: Snapshot;
  onNavigate: (p: Page) => void;
  onAddProject: () => void;
  onDiscover: () => void;
  onQuickCapture: () => void;
  onOpenPath: (path: string) => void;
  onSelectProject: (id: string) => void;
  onDeleteEntry: (id: string) => void;
  onRemoveProject: (project: ProjectView) => void;
  onConversations: (project: ProjectView) => void;
  onRenameTodo: (id: string, content: string) => Promise<void>;
}) {
  const [editTodo, setEditTodo] = useState("");
  const [todoDraft, setTodoDraft] = useState("");
  const openTodos = snapshot.todos.filter((t) => t.status !== "done").slice(0, 5);
  const entriesDesc = [...snapshot.entries].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const recent = entriesDesc.slice(0, 8);
  const pending = snapshot.proposals.filter((p) => p.status === "pending").slice(0, 4);
  const updatedFoot = entriesDesc[0]
    ? `最近更新 ${timeAgo(entriesDesc[0].timestamp)}`
    : "等待第一条记录";

  return (
    <div>
      <div className="stat-grid">
        <StatCard
          label="项目账本"
          value={snapshot.stats.totalProjects}
          suffix="个"
          icon={<FolderTree size={14} />}
          foot={
            <>
              <span className="dot ok" /> {snapshot.stats.totalProjects > 0 ? "本地目录已登记" : "尚未登记项目"}
            </>
          }
        />
        <StatCard
          label="累计记录"
          value={snapshot.stats.totalEntries}
          icon={<Activity size={14} />}
          tone="violet"
          foot={<>{updatedFoot}</>}
        />
        <StatCard
          label="近 7 天新增"
          value={snapshot.stats.entriesLast7d}
          icon={<CalendarClock size={14} />}
          tone="info"
          foot={<>Agent 自动记账 + 手动速记</>}
        />
        <StatCard
          label="待审批"
          value={snapshot.stats.pendingProposals}
          icon={<ShieldCheck size={14} />}
          tone={snapshot.stats.pendingProposals > 0 ? "warn" : "ok"}
          foot={
            <>
              <ShieldAlert size={11} /> {snapshot.stats.securityEvents} 起安全事件
            </>
          }
        />
      </div>

      <div className="overview-grid" style={{ marginTop: 24 }}>
        <div>
          <div className="section-head">
            <h2>
              项目账本 <span className="count">{snapshot.projects.length}</span>
            </h2>
            <button className="btn sm" onClick={onAddProject}>
              <FolderPlus size={13} /> 添加项目
            </button>
          </div>

          {snapshot.projects.length === 0 ? (
            <div className="empty">
              <div className="empty-icon">
                <Waypoints size={22} />
              </div>
              <h3>从第一条账本记录开始</h3>
              <p>
                Log Trace 不替代任何 Agent，而是把「做了什么、版本走到哪」沉淀为一条可回溯的时间线。
                登记一个项目，注入记账契约，然后照常让 Agent 干活。
              </p>
              <div className="onboard-steps">
                <div className="onboard-step">
                  <span className="idx">STEP 01</span>
                  <strong>登记项目目录</strong>
                  <p>工作台只记录你明确授权的项目，不扫描全盘。</p>
                </div>
                <div className="onboard-step">
                  <span className="idx">STEP 02</span>
                  <strong>注入记账契约</strong>
                  <p>向 CLAUDE.md / AGENTS.md 等注入记录指令，只追加不覆盖。</p>
                </div>
                <div className="onboard-step">
                  <span className="idx">STEP 03</span>
                  <strong>Agent 自动记账</strong>
                  <p>会话结束时写入 ledger.jsonl，折线与版本节点实时更新。</p>
                </div>
              </div>
              <div className="btn-row" style={{ marginTop: 18 }}>
                <button className="btn primary" onClick={onDiscover}>
                  <FolderPlus size={14} /> 自动发现项目
                </button>
                <button className="btn" onClick={onAddProject}>
                  <FolderPlus size={14} /> 手动选择目录
                </button>
                <button className="btn ghost" onClick={() => onNavigate("agents")}>
                  看看检测到哪些 Agent
                </button>
              </div>
            </div>
          ) : (
            <div className="project-grid">
              {snapshot.projects.map((p) => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  entries={snapshot.entries.filter((e) => e.project === p.name)}
                  onOpenFolder={() => onOpenPath(p.path)}
                  onInject={() => onNavigate("projects")}
                  onProgress={() => {
                    onSelectProject(p.id);
                    onNavigate("progress");
                  }}
                  onRemove={() => onRemoveProject(p)}
                  onConversations={() => onConversations(p)}
                />
              ))}
            </div>
          )}

          <div className="section-head">
            <h2>
              最近活动 <span className="count">{recent.length}</span>
            </h2>
            <button className="btn ghost sm" onClick={() => onNavigate("progress")}>
              查看完整时间线
            </button>
          </div>
          <div className="panel">
            <div className="panel-body" style={{ paddingTop: 8, paddingBottom: 8 }}>
              <Timeline
                entries={recent}
                onDelete={(e) => onDeleteEntry(e.id)}
              />
            </div>
          </div>
        </div>

        <aside className="overview-side">
          <div className="quick-capture-card" onClick={onQuickCapture}>
            <NotebookPen size={16} />
            <span>记一条速记 / 待办，直接写入账本…</span>
            <span className="mono right" style={{ fontSize: 10 }}>
              Ctrl K
            </span>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="panel-title">
                <Pencil size={14} /> 待办速览
              </div>
              <button className="btn ghost sm" onClick={() => onNavigate("todos")}>
                全部
              </button>
            </div>
            <div className="panel-body" style={{ paddingTop: 4, paddingBottom: 8 }}>
              {openTodos.length === 0 ? (
                <div className="muted small" style={{ padding: "10px 0" }}>
                  没有未完成待办。
                </div>
              ) : (
                openTodos.map((todo) => (
                  <div className="ov-todo" key={todo.id}>
                    {editTodo === todo.id ? (
                      <>
                        <input
                          className="input"
                          autoFocus
                          value={todoDraft}
                          onChange={(e) => setTodoDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && todoDraft.trim()) {
                              onRenameTodo(todo.id, todoDraft.trim()).then(() =>
                                setEditTodo(""),
                              );
                            }
                            if (e.key === "Escape") setEditTodo("");
                          }}
                        />
                        <button
                          className="icon-btn"
                          title="保存"
                          onClick={() =>
                            todoDraft.trim() &&
                            onRenameTodo(todo.id, todoDraft.trim()).then(() => setEditTodo(""))
                          }
                        >
                          <Check size={13} />
                        </button>
                        <button className="icon-btn" title="取消" onClick={() => setEditTodo("")}>
                          <X size={13} />
                        </button>
                      </>
                    ) : (
                      <>
                        <span className={`dot ${todo.status === "doing" ? "warn" : "ok"}`} />
                        <div className="ov-todo-main">
                          <span>{todo.content}</span>
                          <em>{todo.project}</em>
                        </div>
                        <button
                          className="icon-btn"
                          title="重命名（只改待办文本，不改项目文件）"
                          onClick={() => {
                            setEditTodo(todo.id);
                            setTodoDraft(todo.content);
                          }}
                        >
                          <Pencil size={12} />
                        </button>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="panel-title">
                <ShieldCheck size={14} /> 待审批提交
              </div>
              <span className="chip warn">{pending.length}</span>
            </div>
            <div className="panel-body" style={{ paddingTop: 6, paddingBottom: 8 }}>
              {pending.length === 0 ? (
                <div className="muted small" style={{ padding: "10px 0" }}>
                  没有待审批的提交建议。Agent 提交建议后，会经过阈值引擎再到这里。
                </div>
              ) : (
                <div className="timeline">
                  {pending.map((p) => {
                    const dm = decisionMeta(p.decision);
                    return (
                      <div
                        className="tl-item"
                        key={p.id}
                        style={{ cursor: "pointer" }}
                        onClick={() => onNavigate("approvals")}
                      >
                        <span
                          className="tl-dot"
                          style={
                            {
                              "--tone":
                                p.decision === "block"
                                  ? "var(--danger)"
                                  : p.decision === "confirm"
                                    ? "var(--warn)"
                                    : "var(--ok)",
                            } as CSSProperties
                          }
                        />
                        <div className="tl-body">
                          <div className="tl-title">{p.message || p.summary || "提交建议"}</div>
                          <div className="tl-sub">
                            <span className={`chip ${dm.tone}`} style={{ padding: "0 6px", fontSize: 9.5 }}>
                              {dm.label}
                            </span>
                            <span>{p.project}</span>
                            <span className="mono">
                              {p.lines} 行 / {p.files} 文件
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <div className="panel-title">
                <Activity size={14} /> 工作台状态
              </div>
            </div>
            <div className="panel-body" style={{ paddingTop: 6, paddingBottom: 10 }}>
              <div className="kv-row">
                <span className="k">已检测 Agent</span>
                <span className="v">{snapshot.stats.installedAgents} 个</span>
              </div>
              <div className="kv-row">
                <span className="k">自动放行阈值</span>
                <span className="v">
                  ≤{snapshot.config.autoAllowMaxLines} 行 / ≤{snapshot.config.autoAllowMaxFiles} 文件
                </span>
              </div>
              <div className="kv-row">
                <span className="k">强制拆分阈值</span>
                <span className="v">
                  &gt;{snapshot.config.splitAboveLines} 行 / &gt;{snapshot.config.splitAboveFiles} 文件
                </span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
