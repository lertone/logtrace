import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  Circle,
  Fish,
  ListTodo,
  Pencil,
  Rocket,
  RotateCcw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { SkillView, Snapshot, TodoView } from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { Modal } from "../components/Modal";
import { PtyTerminal } from "../components/PtyTerminal";
import { fmtDateTime, projectLabel, timeAgo } from "../lib/format";

const STATUS_LABEL: Record<string, string> = {
  open: "未开始",
  doing: "进行中",
  done: "已完成",
  failed: "执行失败",
};

function DoingDots() {
  return (
    <span className="todo-dots" aria-label="进行中">
      <i />
      <i />
      <i />
    </span>
  );
}

export function Todos({
  snapshot,
  refresh,
  notify,
  onQuickCapture,
}: {
  snapshot: Snapshot;
  refresh: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onQuickCapture: () => void;
}) {
  const [filter, setFilter] = useState<"all" | "open" | "doing" | "done" | "failed">(
    "all",
  );
  const [project, setProject] = useState("all");
  const dialog = useDialog();
  const [editing, setEditing] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [taskTodo, setTaskTodo] = useState<TodoView | null>(null);
  const [taskContent, setTaskContent] = useState("");
  const [taskSkillIds, setTaskSkillIds] = useState<string[]>([]);
  const [skillLibrary, setSkillLibrary] = useState<SkillView[]>([]);
  const [taskSaving, setTaskSaving] = useState(false);
  const [taskLoading, setTaskLoading] = useState(false);
  const [terminalTodo, setTerminalTodo] = useState<TodoView | null>(null);

  const counts = useMemo(
    () => ({
      open: snapshot.todos.filter((t) => t.status === "open").length,
      doing: snapshot.todos.filter((t) => t.status === "doing").length,
      done: snapshot.todos.filter((t) => t.status === "done").length,
      failed: snapshot.todos.filter((t) => t.status === "failed").length,
    }),
    [snapshot.todos],
  );

  const list = snapshot.todos.filter((t) => {
    if (filter !== "all" && t.status !== filter) return false;
    if (project !== "all" && t.project !== project) return false;
    return true;
  });

  const setStatus = async (todo: TodoView, status: "open" | "doing" | "done") => {
    setBusy(todo.id);
    try {
      await api.updateTodo(todo.id, status);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const startEdit = (todo: TodoView) => {
    setEditing(todo.id);
    setDraft(todo.content);
  };

  const saveEdit = async (todo: TodoView) => {
    if (!draft.trim()) return;
    setBusy(todo.id);
    try {
      await api.updateTodo(todo.id, todo.status, draft.trim());
      setEditing("");
      notify("ok", "待办已更新");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const cycle = (todo: TodoView) => {
    const next =
      todo.status === "failed"
        ? "open"
        : todo.status === "open"
          ? "doing"
          : todo.status === "doing"
            ? "done"
            : "open";
    setStatus(todo, next);
  };

  const cleanup = async (status: "done" | "failed") => {
    const label = status === "done" ? "已完成" : "执行失败";
    const count = status === "done" ? counts.done : counts.failed;
    if (!count) return;
    const ok = await dialog.confirm({
      title: `批量清理${label}待办`,
      message: `删除 ${count} 条${label}待办？\n\n账本会先做一次备份，删除后不能在界面恢复。`,
      confirmText: "清理",
      danger: true,
    });
    if (!ok) return;
    setBusy("bulk");
    try {
      const removed = await api.cleanupTodos(status);
      notify("ok", `已清理 ${removed} 条${label}待办`);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const remove = async (todo: TodoView) => {
    const ok = await dialog.confirm({
      title: "删除待办",
      message: `删除待办「${todo.content.slice(0, 40)}」？\n会同时从账本移除这条记录（先备份）。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    setBusy(todo.id);
    try {
      await api.deleteTodo(todo.id);
      notify("ok", "待办已删除");
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const run = async (todo: TodoView) => {
    let agentPreview = "读取中…";
    try {
      agentPreview = await api.previewTodoAgent(todo.id);
    } catch {
      agentPreview = "无法预览";
    }
    const ok = await dialog.confirm({
      title: "立即执行待办",
      message: `将使用：${agentPreview}\n\n优先使用项目登记的原 Agent，避免误用其他项目残留的 Claude Code 会话。\n\n${todo.content}\n\nCLI Agent 会以非交互方式执行；只有它按契约写入 todo_update done，待办才会结束。IDE Agent 会打开项目并复制任务，不会仅凭退出就判定完成。继续？`,
      confirmText: "开始执行",
    });
    if (!ok) return;
    setBusy(todo.id);
    try {
      const message = await api.runTodo(todo.id);
      notify("ok", message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const dispatch = async (todo: TodoView) => {
    setBusy(todo.id);
    try {
      const message = await api.assistantDispatchTodo(todo.id);
      notify("ok", message);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const openTaskPersona = async (todo: TodoView) => {
    setTaskTodo(todo);
    setTaskContent("");
    setTaskSkillIds([]);
    setTaskLoading(true);
    try {
      const [persona, skills] = await Promise.all([
        api.getTaskPersona(todo.id),
        api.listSkills(),
      ]);
      if (taskTodo && taskTodo.id !== todo.id) return;
      setTaskContent(persona.content);
      setTaskSkillIds(persona.skillIds);
      setSkillLibrary(skills);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setTaskLoading(false);
    }
  };

  const saveTaskPersona = async () => {
    if (!taskTodo || taskLoading) return;
    setTaskSaving(true);
    try {
      await api.saveTaskPersona(taskTodo.id, {
        content: taskContent,
        skillIds: taskSkillIds,
      });
      notify("ok", "任务人设与技能已保存；下次执行这条待办时注入");
      setTaskTodo(null);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setTaskSaving(false);
    }
  };

  const projects = Array.from(new Set(snapshot.todos.map((t) => t.project)));

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <div className="chips-row">
            {(
              [
                ["all", `全部 ${snapshot.todos.length}`],
                ["failed", `执行失败 ${counts.failed}`],
                ["doing", `进行中 ${counts.doing}`],
                ["open", `未开始 ${counts.open}`],
                ["done", `已完成 ${counts.done}`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                className={`chip-btn${filter === k ? " active" : ""}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <select
            className="select"
            style={{ width: 170, padding: "6px 30px 6px 10px" }}
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="all">全部项目</option>
            {projects.map((p) => (
              <option key={p} value={p} title={p}>
                {projectLabel(snapshot.projects, p)}
              </option>
            ))}
          </select>
        </div>
        <div className="toolbar-right">
          {counts.failed > 0 && (
            <button
              className="btn ghost sm"
              onClick={() => cleanup("failed")}
              disabled={busy === "bulk"}
            >
              清理失败 {counts.failed}
            </button>
          )}
          {counts.done > 0 && (
            <button
              className="btn ghost sm"
              onClick={() => cleanup("done")}
              disabled={busy === "bulk"}
            >
              清理已完成 {counts.done}
            </button>
          )}
          <button className="btn primary" onClick={onQuickCapture}>
            <ListTodo size={14} /> 新建待办
          </button>
        </div>
      </div>

      {snapshot.todos.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <ListTodo size={22} />
          </div>
          <h3>还没有待办</h3>
          <p>
            从速记窗口创建待办。未完成的待办会同步到项目的 Inbox（`.todos.md`），
            Agent 下次会话可以读取，并通过 `todo_update` 回写进行中 / 完成状态。
          </p>
          <button className="btn primary" onClick={onQuickCapture}>
            新建待办
          </button>
        </div>
      ) : (
        <div className="todo-list">
          {list.map((todo) => (
            <div className={`todo-row ${todo.status}`} key={todo.id}>
              <button
                className={`todo-check ${todo.status}`}
                onClick={() => cycle(todo)}
                disabled={busy === todo.id}
                title={
                  todo.status === "failed"
                    ? "执行失败，点击重开"
                    : todo.status === "done"
                      ? "点击重新打开"
                      : todo.status === "doing"
                        ? "点击标记完成"
                        : "点击开始"
                }
              >
                {todo.status === "failed" ? (
                  <AlertTriangle size={18} />
                ) : todo.status === "done" ? (
                  <CheckCircle2 size={18} />
                ) : todo.status === "doing" ? (
                  <DoingDots />
                ) : (
                  <Circle size={18} />
                )}
              </button>

              <div className="todo-main">
                {editing === todo.id ? (
                  <div className="todo-edit">
                    <input
                      className="input"
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveEdit(todo);
                        if (e.key === "Escape") setEditing("");
                      }}
                    />
                    <button
                      className="icon-btn"
                      onClick={() => saveEdit(todo)}
                      disabled={busy === todo.id}
                      title="保存"
                    >
                      <Check size={14} />
                    </button>
                    <button className="icon-btn" onClick={() => setEditing("")} title="取消">
                      <X size={14} />
                    </button>
                  </div>
                ) : (
                  <div className={`todo-content${todo.status === "done" ? " done" : ""}`}>
                    {todo.content}
                  </div>
                )}
                <div className="todo-meta">
                  <span className="chip muted" title={todo.project}>
                    {projectLabel(snapshot.projects, todo.project)}
                  </span>
                  <span
                    className={`chip ${todo.executorAgent ? "accent" : "muted"}`}
                    title="这条待办由哪个 Agent 执行"
                  >
                    执行：
                    {todo.executorAgent
                      ? snapshot.agents.find((a) => a.id === todo.executorAgent)?.name ||
                        todo.executorAgent
                      : "自动"}
                  </span>
                  <span className={`todo-status ${todo.status}`}>{STATUS_LABEL[todo.status]}</span>
                  {todo.source === "agent" && <span className="chip violet">Agent 更新</span>}
                  {todo.supervised && <span className="chip violet">AI 监督中</span>}
                  <span title={fmtDateTime(todo.createdAt)}>创建于 {timeAgo(todo.createdAt)}</span>
                  {todo.updatedAt !== todo.createdAt && (
                    <span>· 更新 {timeAgo(todo.updatedAt)}</span>
                  )}
                </div>
              </div>

              <div className="todo-actions">
                <button
                  className="btn sm ok"
                  onClick={() => run(todo)}
                  disabled={busy === todo.id}
                  title="按项目原有的 Agent 执行"
                >
                  <Rocket size={12} /> {todo.status === "failed" ? "重试" : "执行"}
                </button>
                {todo.status === "doing" && (
                  <button
                    className="btn ghost sm"
                    onClick={() => setTerminalTodo(todo)}
                    title="查看 PTY 实时输出并输入指令"
                  >
                    <Terminal size={12} /> 终端
                  </button>
                )}
                {todo.status === "doing" && (
                  <button
                    className="btn ghost sm danger"
                    disabled={busy === todo.id}
                    onClick={async () => {
                      try {
                        const message = await api.stopTodo(todo.id);
                        notify("ok", message);
                        await refresh();
                      } catch (e) {
                        notify("error", errText(e));
                      }
                    }}
                    title="停止 Log Trace 启动的 CLI 进程；IDE/桌面 Agent 请在应用内停止"
                  >
                    <X size={12} /> 停止
                  </button>
                )}
                {todo.status !== "done" && (
                  <button
                    className="btn ghost sm"
                    onClick={() => dispatch(todo)}
                    disabled={busy === todo.id}
                    title="AI 助理拆解任务、派发给项目原 Agent，并监督到 todo_update done"
                  >
                    <Sparkles size={12} /> AI 拆解并派发
                  </button>
                )}
                <button
                  className="btn ghost sm"
                  onClick={() => openTaskPersona(todo)}
                  title="设置这条待办专属的人设与技能"
                >
                  <Brain size={12} /> 任务人设
                </button>
                {todo.status === "doing" && (
                  <button
                    className="btn sm ok"
                    onClick={() => setStatus(todo, "done")}
                    disabled={busy === todo.id}
                  >
                    <Check size={12} /> 完成
                  </button>
                )}
                {(todo.status === "done" || todo.status === "failed") && (
                  <button
                    className="btn sm ghost"
                    onClick={() => setStatus(todo, "open")}
                    disabled={busy === todo.id}
                  >
                    <RotateCcw size={12} /> 重开
                  </button>
                )}
                <button
                  className="btn ghost sm"
                  onClick={() => startEdit(todo)}
                  title="编辑内容"
                >
                  <Pencil size={12} />
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => remove(todo)}
                  disabled={busy === todo.id}
                  title="删除待办"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
          {list.length === 0 && (
            <div className="muted small" style={{ padding: "28px 0", textAlign: "center" }}>
              当前筛选下没有待办。
            </div>
          )}
        </div>
      )}

      <div className="hint" style={{ marginTop: 18, lineHeight: 1.7 }}>
        状态回写：Agent 按契约写 <span className="mono">todo_update doing/done</span>；
        「执行」与「AI 拆解并派发」都只认账本里的 done，不认进程退出码。AI 只多做一步拆解与监督，
        真正干活仍然是项目自己的 Agent。
      </div>

      {taskTodo && (
        <Modal
          title={`任务人设 · ${taskTodo.project}`}
          subtitle="只作用于这一条待办；执行时注入 prompt，不写入项目通用契约"
          onClose={() => setTaskTodo(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setTaskTodo(null)}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={saveTaskPersona}
                disabled={taskSaving || taskLoading}
              >
                <Save size={13} /> {taskSaving ? "保存中…" : taskLoading ? "读取中…" : "保存"}
              </button>
            </>
          }
        >
          <div className="field">
            <label>任务级人设 / 局部指令</label>
            <textarea
              className="textarea"
              style={{ minHeight: 150 }}
              placeholder="例如：这次只做审查，不改代码；输出按严重程度排序；不要动数据库迁移。"
              value={taskContent}
              onChange={(e) => setTaskContent(e.target.value)}
            />
          </div>
          <div className="field">
            <label>本任务技能</label>
            {skillLibrary.length === 0 ? (
              <div className="muted small">
                技能库还是空的。先到「人设与技能 → 技能库」新建 SKILL.md。
              </div>
            ) : (
              <div className="skill-pick-grid">
                {skillLibrary.map((skill) => {
                  const active = taskSkillIds.includes(skill.id);
                  return (
                    <button
                      key={skill.id}
                      className={`skill-pick${active ? " active" : ""}`}
                      onClick={() =>
                        setTaskSkillIds((ids) =>
                          active
                            ? ids.filter((id) => id !== skill.id)
                            : [...ids, skill.id],
                        )
                      }
                      title={skill.description}
                    >
                      <Fish size={12} />
                      <span>{skill.name}</span>
                      {active && <Check size={11} />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <p className="hint" style={{ marginTop: 4 }}>
            任务人设和技能会在「执行」和「AI 派发」时一起注入；CLI 与 IDE 都会收到。
          </p>
        </Modal>
      )}
      {terminalTodo && (
        <PtyTerminal
          todoId={terminalTodo.id}
          title={terminalTodo.content.slice(0, 40)}
          onClose={() => setTerminalTodo(null)}
          notify={notify}
        />
      )}
    </div>
  );
}
