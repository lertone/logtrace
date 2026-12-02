import { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Circle,
  ListTodo,
  Pencil,
  Rocket,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Snapshot, TodoView } from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { fmtDateTime, timeAgo } from "../lib/format";

const STATUS_LABEL: Record<string, string> = {
  open: "未开始",
  doing: "进行中",
  done: "已完成",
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
  const [filter, setFilter] = useState<"all" | "open" | "doing" | "done">("all");
  const [project, setProject] = useState("all");
  const dialog = useDialog();
  const [editing, setEditing] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");

  const counts = useMemo(
    () => ({
      open: snapshot.todos.filter((t) => t.status === "open").length,
      doing: snapshot.todos.filter((t) => t.status === "doing").length,
      done: snapshot.todos.filter((t) => t.status === "done").length,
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
    const next = todo.status === "open" ? "doing" : todo.status === "doing" ? "done" : "open";
    setStatus(todo, next);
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

  const projects = Array.from(new Set(snapshot.todos.map((t) => t.project)));

  return (
    <div>
      <div className="toolbar">
        <div className="toolbar-left">
          <div className="chips-row">
            {(
              [
                ["all", `全部 ${snapshot.todos.length}`],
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
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div className="toolbar-right">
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
                  todo.status === "done"
                    ? "点击重新打开"
                    : todo.status === "doing"
                      ? "点击标记完成"
                      : "点击开始"
                }
              >
                {todo.status === "done" ? (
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
                  <span className="chip muted">{todo.project}</span>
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
                  <Rocket size={12} /> 执行
                </button>
                {todo.status !== "done" && (
                  <button
                    className="btn ghost sm"
                    onClick={() => dispatch(todo)}
                    disabled={busy === todo.id}
                    title="AI 助理拆解任务、派发给项目原 Agent，并监督到 todo_update done"
                  >
                    <Sparkles size={12} /> AI 派发
                  </button>
                )}
                {todo.status === "doing" && (
                  <button
                    className="btn sm ok"
                    onClick={() => setStatus(todo, "done")}
                    disabled={busy === todo.id}
                  >
                    <Check size={12} /> 完成
                  </button>
                )}
                {todo.status === "done" && (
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

      <div className="section-head">
        <h2>Agent 如何回写状态</h2>
      </div>
      <div className="panel">
        <div className="panel-body small muted" style={{ lineHeight: 1.8 }}>
          每个项目会生成 <span className="mono">~/.agent-ledger/inbox/&lt;项目&gt;.todos.md</span>，
          列出未完成待办及其 <span className="mono">todo:&lt;id&gt;</span>。契约 v3 要求 Agent
          开始处理时追加 <span className="mono">todo_update · doing</span>，完成时追加{" "}
          <span className="mono">todo_update · done</span>。如果你手动改过状态，以你的状态为准。
          <br />
          点「执行」时：项目登记了 Agent 就只用项目原 Agent，不会因为目录里残留过 Claude Code
          会话而误选；没有登记时才按最近会话、项目标记、正在运行的 Agent 和 CLI Agent 推断。
          CLI Agent 以 `-p` / `exec` / `run` 等非交互参数执行，只有它按契约写入
          <span className="mono"> todo_update · done </span> 待办才会结束，不会仅凭退出码判定完成。
          点「AI 派发」时，助理会在后台拆解任务、派给同一个原 Agent 并持续监督，你可以继续在
          AI 助理里对话，左侧任务面板会同步阶段与实际执行 Agent。
        </div>
      </div>
    </div>
  );
}
