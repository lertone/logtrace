import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  Circle,
  Fish,
  ListTodo,
  Link2,
  Pencil,
  Rocket,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Attachment, SkillView, Snapshot, TodoView } from "../lib/types";
import { api, errText } from "../lib/api";
import { useDialog } from "../components/Dialog";
import { Modal } from "../components/Modal";
import {
  AttachmentChips,
  AttachmentPreview,
  EntryAttachmentsEditor,
  appendAttachmentRefs,
  useAttachmentIntake,
} from "../components/Attachments";
import { fmtDateTime, projectLabel, timeAgo } from "../lib/format";
import { markProjectOpened } from "../lib/recent-projects";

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
  notify: (
    kind: "ok" | "error" | "info",
    message: string,
    action?: { label: string; onClick: () => void },
  ) => void;
  onQuickCapture: () => void;
}) {
  const [filter, setFilter] = useState<"all" | "open" | "doing" | "done" | "failed">(
    "all",
  );
  const dialog = useDialog();
  const [editing, setEditing] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [taskTodo, setTaskTodo] = useState<TodoView | null>(null);
  const [taskContent, setTaskContent] = useState("");
  const taskIntake = useAttachmentIntake(
    (items) => setTaskContent((prev) => appendAttachmentRefs(prev, items)),
    notify,
    "todo-task-persona",
  );
  const [taskSkillIds, setTaskSkillIds] = useState<string[]>([]);
  const [skillLibrary, setSkillLibrary] = useState<SkillView[]>([]);
  const [taskSaving, setTaskSaving] = useState(false);
  const [taskLoading, setTaskLoading] = useState(false);
  const [preview, setPreview] = useState<Attachment | null>(null);
  // 行内编辑时粘贴附件（截图/文件/路径）立即写回这条待办。
  const [attachVersion, setAttachVersion] = useState(0);
  const editIntake = useAttachmentIntake(
    (items) => {
      const target = snapshot.todos.find((todo) => todo.id === editing);
      if (!target) return;
      void api
        .updateEntryAttachments(
          target.id,
          (target.attachments ?? []).map((item) => item.path),
          items.map((item) => item.path),
        )
        .then(() => {
          setAttachVersion((value) => value + 1);
          return refresh();
        })
        .catch((e) => notify("error", errText(e)));
    },
    notify,
  );
  const [depTarget, setDepTarget] = useState<TodoView | null>(null);
  const [depSelected, setDepSelected] = useState<string[]>([]);
  const [depSaving, setDepSaving] = useState(false);
  const [visibleCount, setVisibleCount] = useState(80);

  const counts = useMemo(
    () => ({
      open: snapshot.todos.filter((t) => t.status === "open").length,
      doing: snapshot.todos.filter((t) => t.status === "doing").length,
      done: snapshot.todos.filter((t) => t.status === "done").length,
      failed: snapshot.todos.filter((t) => t.status === "failed").length,
    }),
    [snapshot.todos],
  );

  const list = snapshot.todos.filter(
    (t) => filter === "all" || t.status === filter,
  );
  const visibleTodos = list.slice(0, visibleCount);
  const agentNames = useMemo(
    () => new Map(snapshot.agents.map((a) => [a.id, a.name])),
    [snapshot.agents],
  );

  useEffect(() => {
    setVisibleCount(80);
  }, [filter]);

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
      message: `删除待办「${todo.content.slice(0, 40)}」？\n会同时从账本移除这条记录（先备份），4 秒内可撤销。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    setBusy(todo.id);
    try {
      const removed = await api.deleteTodo(todo.id);
      notify(
        "ok",
        "待办已删除",
        removed
          ? {
              label: "撤销",
              onClick: async () => {
                try {
                  await api.restoreEntry(removed);
                  notify("ok", "待办已恢复");
                  await refresh();
                } catch (e) {
                  notify("error", errText(e));
                }
              },
            }
          : undefined,
      );
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy("");
    }
  };

  const run = async (todo: TodoView) => {
    setBusy(todo.id);
    const project = snapshot.projects.find(
      (item) => item.name === todo.project || item.alias === todo.project,
    );
    if (project) markProjectOpened(project.id);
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

  const openDependencies = (todo: TodoView) => {
    setDepTarget(todo);
    setDepSelected(todo.dependsOn ?? []);
  };

  const saveDependencies = async () => {
    if (!depTarget) return;
    setDepSaving(true);
    try {
      await api.setTodoDependencies(depTarget.id, depSelected);
      notify("ok", depSelected.length ? "依赖已保存" : "已清空依赖");
      setDepTarget(null);
      await refresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setDepSaving(false);
    }
  };

  const retryRun = async (todo: TodoView) => {
    if (todo.status === "failed") {
      try {
        await api.retryTodo(todo.id);
      } catch (e) {
        notify("error", errText(e));
        return;
      }
    }
    await run(todo);
  };

  const dispatch = async (todo: TodoView) => {
    setBusy(todo.id);
    const project = snapshot.projects.find(
      (item) => item.name === todo.project || item.alias === todo.project,
    );
    if (project) markProjectOpened(project.id);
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

  return (
    <div>
      <div className="todo-head">
        <div className="todo-tabs" role="tablist">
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
              role="tab"
              aria-selected={filter === k}
              className={`todo-tab${filter === k ? " active" : ""}`}
              onClick={() => setFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="todo-head-actions">
          <button className="btn primary sm" onClick={onQuickCapture}>
            <ListTodo size={12} /> 新建待办
          </button>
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
        </div>
      </div>

      {snapshot.todos.length === 0 ? (
        <div className="empty" style={{ marginTop: 16 }}>
          <div className="empty-icon">
            <ListTodo size={22} />
          </div>
          <h3>还没有待办</h3>
          <p style={{ maxWidth: 560 }}>从速记窗口创建待办，Agent 会自动回写状态。</p>
          <button className="btn primary" onClick={onQuickCapture}>
            新建待办
          </button>
        </div>
      ) : (
        <div className="todo-panel">
          <div className="todo-list">
            {visibleTodos.map((todo) => (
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
                    <textarea
                      className="textarea todo-edit-input"
                      autoFocus
                      rows={3}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onPaste={editIntake.onPaste}
                      placeholder="待办内容，Ctrl+Enter 保存；可直接粘贴截图/文件或路径"
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") saveEdit(todo);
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
                  <div
                    className={`todo-content${todo.status === "done" ? " done" : ""}`}
                    data-expandable
                    data-expandable-title="待办详情"
                    data-entry-kind="todo"
                    data-entry-id={todo.id}
                  >
                    {todo.content}
                  </div>
                )}
                {editing === todo.id ? (
                  <EntryAttachmentsEditor
                    key={`${todo.id}-${attachVersion}`}
                    entryId={todo.id}
                    initial={todo.attachments ?? []}
                    notify={notify}
                  />
                ) : (
                  <AttachmentChips
                    items={todo.attachments ?? []}
                    onPreview={setPreview}
                  />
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
                      ? agentNames.get(todo.executorAgent) || todo.executorAgent
                      : "项目默认"}
                  </span>
                  <span className={`todo-status ${todo.status}`}>{STATUS_LABEL[todo.status]}</span>
                  {todo.source === "agent" && <span className="chip violet">Agent 更新</span>}
                  {todo.supervised && <span className="chip violet">AI 监督中</span>}
                  {todo.dispatchStage ? (
                    <span
                      className={`chip ${
                        todo.dispatchStage.startsWith("已确认接收") ||
                        todo.dispatchStage === "已启动（终端）"
                          ? "ok"
                          : todo.dispatchStage.startsWith("已发送，未确认") ||
                              todo.dispatchStage.startsWith("已按回车，未确认") ||
                              todo.dispatchStage.startsWith("已写入，未发送")
                            ? "warn"
                            : "muted"
                      }`}
                      title={`最近一次派单：${todo.dispatchStage}${
                        todo.dispatchAgent ? ` · ${todo.dispatchAgent}` : ""
                      }${todo.dispatchDetail ? ` · ${todo.dispatchDetail}` : ""}${
                        todo.dispatchAt ? ` · ${fmtDateTime(todo.dispatchAt)}` : ""
                      }`}
                    >
                      派单：{todo.dispatchStage}
                    </span>
                  ) : null}
                  {todo.blockedBy?.length ? (
                    <span
                      className="chip warn"
                      title={`未完成依赖：${todo.blockedBy.join("、")}`}
                    >
                      阻塞 {todo.blockedBy.length}
                    </span>
                  ) : null}
                  {todo.attempts ? (
                    <span className="chip muted">尝试 {todo.attempts} 次</span>
                  ) : null}
                  {todo.lastError ? (
                    <span className="chip danger" title={todo.lastError}>
                      上次失败
                    </span>
                  ) : null}
                  <span title={fmtDateTime(todo.createdAt)}>创建于 {timeAgo(todo.createdAt)}</span>
                  {todo.updatedAt !== todo.createdAt && (
                    <span>· 更新 {timeAgo(todo.updatedAt)}</span>
                  )}
                </div>
                {todo.dispatchDetail ? (
                  <p
                    style={{
                      margin: "6px 0 0",
                      fontSize: 11.5,
                      color: "var(--muted)",
                      lineHeight: 1.6,
                    }}
                  >
                    派单详情：{todo.dispatchDetail}
                  </p>
                ) : null}
              </div>

              <div className="todo-actions">
                <button
                  className="btn sm ok"
                  onClick={() => retryRun(todo)}
                  disabled={
                    busy === todo.id ||
                    (todo.status === "open" && todo.ready === false)
                  }
                  title={
                    todo.blockedBy?.length
                      ? `等待依赖完成：${todo.blockedBy.join("、")}`
                      : "直接按项目默认 Agent 执行"
                  }
                >
                  <Rocket size={12} /> {todo.status === "failed" ? "重试" : "执行"}
                </button>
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
                <button
                  className="btn ghost sm"
                  onClick={() => openDependencies(todo)}
                  title="设置前置依赖；依赖未完成时不会启动"
                >
                  <Link2 size={12} /> 依赖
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
          {list.length > visibleTodos.length && (
              <div style={{ display: "flex", justifyContent: "center", padding: 12 }}>
                <button
                  className="btn ghost sm"
                  onClick={() => setVisibleCount((count) => count + 80)}
                >
                  加载更多（已显示 {visibleTodos.length} / {list.length} 条）
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="muted small" style={{ marginTop: 18, lineHeight: 1.7 }}>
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
              {...taskIntake.zoneProps}
              style={{ minHeight: 150 }}
              placeholder="例如：这次只做审查，不改代码；输出按严重程度排序；不要动数据库迁移。"
              value={taskContent}
              onChange={(e) => setTaskContent(e.target.value)}
              onPaste={taskIntake.onPaste}
              onDragOver={taskIntake.onDragOver}
              onDragLeave={taskIntake.onDragLeave}
              onDrop={taskIntake.onDrop}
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
      {depTarget && (
        <Modal
          title="前置依赖"
          subtitle="依赖全部完成后这条待办才会被允许执行；可跨项目"
          onClose={() => setDepTarget(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDepTarget(null)}>
                取消
              </button>
              <button className="btn primary" onClick={saveDependencies} disabled={depSaving}>
                {depSaving ? "保存中…" : "保存依赖"}
              </button>
            </>
          }
        >
          <p className="hint" style={{ marginTop: 0 }}>
            {depTarget.content}
          </p>
          <div className="dep-list">
            {snapshot.todos.filter((item) => item.id !== depTarget.id).length === 0 ? (
              <p className="muted small">没有其他待办可以作为依赖。</p>
            ) : (
              snapshot.todos
                .filter((item) => item.id !== depTarget.id)
                .map((item) => {
                  const active = depSelected.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      className={`dep-row${active ? " active" : ""}`}
                      onClick={() =>
                        setDepSelected((prev) =>
                          prev.includes(item.id)
                            ? prev.filter((id) => id !== item.id)
                            : [...prev, item.id],
                        )
                      }
                    >
                      <span className={`todo-check ${active ? "done" : ""}`}>
                        {active ? <Check size={10} /> : null}
                      </span>
                      <span className="dep-main">
                        <strong>{item.content}</strong>
                        <em>
                          {projectLabel(snapshot.projects, item.project)} ·{" "}
                          {STATUS_LABEL[item.status]}
                          {item.attempts ? ` · 尝试 ${item.attempts}` : ""}
                        </em>
                      </span>
                    </button>
                  );
                })
            )}
          </div>
        </Modal>
      )}
      <AttachmentPreview item={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
