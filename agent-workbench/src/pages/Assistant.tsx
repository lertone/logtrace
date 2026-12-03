import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Bot,
  Brain,
  ChevronDown,
  Copy,
  CornerDownLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, errText } from "../lib/api";
import type {
  AssistantMode,
  AssistantTask,
  Config,
  Snapshot,
} from "../lib/types";
import { useAssistant } from "../lib/assistant-store";
import { copyText, timeAgo } from "../lib/format";
import { PtyTerminal } from "../components/PtyTerminal";

const QUICK_PRESETS = [
  { name: "OpenAI", base: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { name: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "Kimi", base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  {
    name: "通义千问",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  { name: "智谱 GLM", base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  { name: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  { name: "xAI Grok", base: "https://api.x.ai/v1", model: "grok-2-latest" },
  { name: "Ollama", base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
];

const TASK_STAGE_LABEL: Record<string, string> = {
  planning: "拆解中",
  launching: "启动中",
  running: "执行中",
  waiting: "等待粘贴",
  done: "已完成",
  failed: "失败",
  timeout: "超时",
};

const MODES: { id: AssistantMode; label: string; desc: string }[] = [
  { id: "read", label: "只读", desc: "只能查询项目和账本" },
  { id: "manage", label: "管理", desc: "可改待办、人设、任务人设、技能" },
  {
    id: "execute",
    label: "执行",
    desc: "可运行命令、读写文件、联网下载、安装技能并启动 Agent",
  },
];

export function Assistant({
  snapshot,
  notify,
  onOpenSettings,
  onRefresh,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onOpenSettings: () => void;
  onRefresh: () => Promise<void>;
}) {
  const {
    status,
    ready,
    conversations,
    activeId,
    messages,
    input,
    sending,
    mode,
    setMode,
    setActive,
    newConversation,
    deleteConversation,
    setInput,
    send,
    regenerate,
    refreshStatus,
    clear,
  } = useAssistant();
  const [draft, setDraft] = useState<Config>(snapshot.config);
  const [apiKey, setApiKey] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [testNote, setTestNote] = useState("");
  const [showAllActions, setShowAllActions] = useState(false);
  const [tasks, setTasks] = useState<AssistantTask[]>([]);
  const [dispatching, setDispatching] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [terminal, setTerminal] = useState<{ id: string; title: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(snapshot.config);
  }, [snapshot.config]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, sending, activeId]);

  useEffect(() => {
    let alive = true;
    const loadTasks = async () => {
      try {
        const list = await api.listAssistantTasks();
        if (alive) setTasks(list);
      } catch {
        // Right panel is best-effort.
      }
    };
    loadTasks();
    const timer = window.setInterval(loadTasks, 3000);
    const unlisten = listen("assistant-task-changed", loadTasks);
    return () => {
      alive = false;
      window.clearInterval(timer);
      unlisten.then((fn) => fn());
    };
  }, []);

  const active = conversations.find((c) => c.id === activeId) ?? conversations[0];
  const summary = useMemo(
    () => ({
      projects: snapshot.projects.length,
      openTodos: snapshot.todos.filter((t) => t.status !== "done").length,
      today: snapshot.entries.filter((e) => {
        if (e.kind === "injection") return false;
        return new Date(e.timestamp).toDateString() === new Date().toDateString();
      }).length,
    }),
    [snapshot],
  );
  const activeTasks = useMemo(
    () =>
      tasks.filter((t) =>
        ["planning", "launching", "running", "waiting"].includes(t.stage),
      ),
    [tasks],
  );
  const openTodos = useMemo(
    () =>
      snapshot.todos
        .filter((t) => t.status !== "done")
        .sort((a, b) => {
          const rank = (s: string) => (s === "doing" ? 0 : s === "failed" ? 1 : 2);
          return rank(a.status) - rank(b.status);
        })
        .slice(0, 8),
    [snapshot.todos],
  );
  const recentActions = useMemo(
    () => messages.flatMap((m) => m.actions ?? []).slice(-7).reverse(),
    [messages],
  );

  const dispatchTodo = async (todoId: string) => {
    if (mode !== "execute") {
      notify("info", "先切到「执行」权限，AI 才能启动项目 Agent");
      return;
    }
    setDispatching(true);
    try {
      const message = await api.assistantDispatchTodo(todoId);
      notify("ok", message);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setDispatching(false);
    }
  };

  const dispatchNext = async () => {
    const todo = openTodos[0];
    if (!todo) {
      notify("info", "当前没有未完成待办");
      return;
    }
    await dispatchTodo(todo.id);
  };

  const saveSetup = async () => {
    setSetupBusy(true);
    setTestNote("");
    try {
      const saved = await api.updateConfig({ ...draft, assistantEnabled: true });
      setDraft(saved);
      let nextStatus = await api.assistantStatus();
      if (apiKey.trim()) {
        nextStatus = await api.assistantSetKey(apiKey.trim());
        setApiKey("");
      }
      await refreshStatus();
      if (!nextStatus.keyPresent) {
        setTestNote("模型已保存，但还没有 API Key（本地模型可忽略）");
        notify("info", "模型已保存；请填写 API Key 后再测试");
        return;
      }
      const reply = await api.assistantChat([
        { role: "user", content: "只回复一句：连接正常" },
      ]);
      setTestNote(`连接成功：${reply.slice(0, 80)}`);
      notify("ok", "AI 助理连接成功");
    } catch (e) {
      const message = errText(e);
      setTestNote(message);
      notify("error", message);
    } finally {
      setSetupBusy(false);
    }
  };

  const copyMessage = async (text: string) => {
    const ok = await copyText(text);
    notify(ok ? "ok" : "error", ok ? "已复制" : "复制失败");
  };

  const lastAssistantIndex = messages
    .map((m) => m.role)
    .lastIndexOf("assistant");
  const modeInfo = MODES.find((m) => m.id === mode) ?? MODES[1];

  return (
    <div className="assistant-shell">
      <aside className="panel assistant-conv-panel">
        <div className="assistant-conv-head">
          <strong>对话</strong>
          <button className="icon-btn" onClick={newConversation} title="新对话">
            <Plus size={14} />
          </button>
        </div>
        <div className="assistant-conv-list">
          {conversations.map((conversation) => (
            <div
              key={conversation.id}
              className={`assistant-conv${conversation.id === active?.id ? " active" : ""}`}
              onClick={() => setActive(conversation.id)}
            >
              <div>
                <strong>{conversation.title || "新对话"}</strong>
                <span>
                  {conversation.messages.length} 条 · {timeAgo(new Date(conversation.updatedAt).toISOString())}
                </span>
              </div>
              <button
                className="icon-btn"
                title="删除对话"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteConversation(conversation.id);
                }}
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
        <div className="assistant-conv-foot">
          <span className={`dot ${ready ? "ok" : ""}`} />
          <span>{ready ? status?.model || "已就绪" : "待配置模型"}</span>
          <button className="icon-btn" onClick={clear} title="清空当前对话">
            <RotateCcw size={11} />
          </button>
        </div>
      </aside>

      <section
        className={`panel assistant-chat${dragOver ? " todo-drop-active" : ""}`}
        onDragOver={(e) => {
          const types = e.dataTransfer.types;
          if (
            types.includes("application/x-logtrace-todo") ||
            types.includes("text/plain")
          ) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragOver(false);
          }
        }}
        onDrop={(e) => {
          const id =
            e.dataTransfer.getData("application/x-logtrace-todo") ||
            e.dataTransfer.getData("text/plain");
          setDragOver(false);
          if (id && snapshot.todos.some((t) => t.id === id)) {
            e.preventDefault();
            dispatchTodo(id);
          }
        }}
      >
        <div className="assistant-chat-head">
          <div>
            <h3>{active?.title || "新对话"}</h3>
            <span>
              {modeInfo.label} · {status?.model || "未配置模型"} · {summary.projects} 个项目
            </span>
          </div>
          <div className="row">
            <div className="seg mode-seg" title={modeInfo.desc}>
              {MODES.map((item) => (
                <button
                  key={item.id}
                  className={mode === item.id ? "active" : ""}
                  onClick={() => setMode(item.id)}
                  title={item.desc}
                >
                  {item.id === "read" ? (
                    <Shield size={11} />
                  ) : item.id === "manage" ? (
                    <Bot size={11} />
                  ) : (
                    <Sparkles size={11} />
                  )}
                  {item.label}
                </button>
              ))}
            </div>
            <button className="icon-btn" onClick={refreshStatus} title="刷新状态">
              <RefreshCw size={12} />
            </button>
            <button className="icon-btn" onClick={onOpenSettings} title="设置">
              <Settings2 size={12} />
            </button>
          </div>
        </div>

        <div className="assistant-messages" ref={scrollRef}>
          {messages.length === 0 && (
            <div className="assistant-welcome">
              <Sparkles size={26} />
              <h3>直接说你要做什么</h3>
              <p>
                执行模式下 AI 可以运行命令、读写文件、联网、安装技能并启动项目 Agent；
                只读/管理模式不会动你的电脑。
              </p>
              <div className="assistant-hints">
                <button onClick={() => setInput("列出当前进行中的任务和未完成待办")}>
                  当前任务盘点
                </button>
                <button onClick={() => setInput("总结最近的账本记录，并给我下一步建议")}>
                  总结账本并给建议
                </button>
                <button onClick={() => setInput("帮我把最紧急的待办拆成具体执行步骤")}>
                  拆解最紧急待办
                </button>
              </div>
            </div>
          )}
          {messages.map((message, index) => (
            <div
              key={`${message.role}-${index}`}
              className={`assistant-bubble ${message.role}${message.error ? " error" : ""}`}
            >
              <div className="assistant-bubble-head">
                <span className="assistant-bubble-role">
                  {message.role === "user" ? "你" : "AI 助理"}
                </span>
                {message.elapsedMs ? (
                  <span className="assistant-elapsed">
                    {(message.elapsedMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
              </div>
              <div className="assistant-bubble-content">{message.content}</div>
              {((message.thinking?.length ?? 0) > 0 ||
                (message.actions?.length ?? 0) > 0) && (
                <details className="assistant-think">
                  <summary>
                    <Brain size={11} /> 思考过程 ·{" "}
                    {(message.thinking?.length ?? 0) + (message.actions?.length ?? 0)} 步 · 点击展开
                    <ChevronDown size={11} />
                  </summary>
                  <div className="assistant-think-steps">
                    {message.thinking?.map((step, stepIndex) => (
                      <div className="assistant-think-line" key={`think-${stepIndex}`}>
                        {step}
                      </div>
                    ))}
                    {message.actions?.map((action, actionIndex) => (
                      <div
                        className="assistant-think-step"
                        key={`${action.tool}-${actionIndex}`}
                      >
                        <span className={`dot${action.ok ? "" : " fail"}`} />
                        <strong>{action.tool}</strong>
                        <span>{action.summary}</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
              <div className="assistant-msg-actions">
                <button
                  className="mini-btn"
                  onClick={() => copyMessage(message.content)}
                >
                  <Copy size={11} /> 复制
                </button>
                {message.role === "assistant" && index === lastAssistantIndex && (
                  <button
                    className="mini-btn"
                    onClick={regenerate}
                    disabled={sending || !ready}
                  >
                    <RotateCcw size={11} /> 重新生成
                  </button>
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="assistant-bubble assistant">
              <span className="assistant-bubble-role">AI 助理</span>
              <div className="assistant-typing">
                <i />
                <i />
                <i />
                <span className="muted small" style={{ marginLeft: 8 }}>
                  正在思考并调用工具…
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="assistant-composer">
          <textarea
            className="textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="说你要做什么…（Enter 发送，Shift+Enter 换行）"
            disabled={sending}
          />
          <button
            className="btn primary"
            onClick={() => send()}
            disabled={!ready || sending || !input.trim()}
          >
            <CornerDownLeft size={13} /> {sending ? "处理中…" : "发送"}
          </button>
        </div>
      </section>

      <aside className="assistant-context">
        <div className="panel assistant-side-card">
          <h4>
            <Bot size={12} /> 待办
            <span className="count">{openTodos.length} 条未完成</span>
          </h4>
          {openTodos.length === 0 ? (
            <div className="assistant-side-empty">没有未完成待办。</div>
          ) : (
            openTodos.map((todo) => (
              <div
                className={`assistant-task-item todo-drag${todo.status === "doing" ? " doing" : ""}`}
                key={todo.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/x-logtrace-todo", todo.id);
                  e.dataTransfer.setData("text/plain", todo.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                title="拖进左侧对话，或点「执行」让 AI 拆解并派发"
              >
                <div className="assistant-task-top">
                  <span className={`assistant-task-stage ${todo.status}`}>
                    {todo.status === "doing"
                      ? "执行中"
                      : todo.status === "failed"
                        ? "失败"
                        : "未开始"}
                  </span>
                  <span>{todo.project}</span>
                  <span style={{ marginLeft: "auto" }}>{timeAgo(todo.updatedAt)}</span>
                </div>
                <div className="assistant-task-content">{todo.content}</div>
                <div className="assistant-task-meta">
                  {todo.executorAgent ? `执行：${todo.executorAgent}` : "执行：项目自动选择"}
                  <button
                    className="mini-btn"
                    style={{ marginLeft: 8 }}
                    disabled={dispatching || mode !== "execute"}
                    onClick={() => dispatchTodo(todo.id)}
                  >
                    <Sparkles size={10} /> 执行
                  </button>
                </div>
              </div>
            ))
          )}
          {activeTasks.length > 0 && (
            <div className="assistant-running">
              {activeTasks.map((task) => (
                <div className="assistant-task-meta" key={task.id}>
                  {TASK_STAGE_LABEL[task.stage] ?? task.stage} · {task.project} · {task.agent || "选择中"}
                  <button
                    className="mini-btn"
                    style={{ marginLeft: 8 }}
                    onClick={() => setTerminal({ id: task.todoId, title: task.content.slice(0, 40) })}
                  >
                    <Sparkles size={10} /> 终端
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="muted small" style={{ lineHeight: 1.7, margin: "8px 0 0" }}>
            拖一条待办到对话区，AI 会拆解后交给项目自己的 Agent；切到「执行」权限才能派发。
          </p>
          <button
            className="btn sm"
            style={{ marginTop: 10, width: "100%" }}
            onClick={dispatchNext}
            disabled={dispatching || mode !== "execute" || openTodos.length === 0}
            title={
              mode === "execute"
                ? "AI 拆解后交给项目原 Agent 执行"
                : "切换到执行权限后才能派发"
            }
          >
            <Sparkles size={12} /> {dispatching ? "派发中…" : "AI 拆解并派发下一条"}
          </button>
        </div>

        <div className="panel assistant-side-card">
          <h4>
            <Brain size={12} /> 最近动作
            <span className="count">{recentActions.length}</span>
          </h4>
          {recentActions.length === 0 ? (
            <div className="assistant-side-empty">工具调用会显示在这里。</div>
          ) : (
            (showAllActions ? recentActions : recentActions.slice(0, 3)).map((action, index) => (
              <div className="assistant-action-row" key={`${action.tool}-${index}`}>
                <span className={`dot${action.ok ? "" : " fail"}`} />
                <span>
                  <strong>{action.tool}</strong>
                  <br />
                  {action.summary}
                </span>
              </div>
            ))
          )}
          {recentActions.length > 3 && (
            <button
              className="btn ghost sm"
              style={{ marginTop: 8, width: "100%" }}
              onClick={() => setShowAllActions((value) => !value)}
            >
              {showAllActions ? "收起" : `查看全部 ${recentActions.length}`}
            </button>
          )}
        </div>

        <div className="panel assistant-side-card">
          <h4>
            <Shield size={12} /> 权限
            <span className="count">{modeInfo.label}</span>
          </h4>
          <div className="assistant-side-empty">
            当前：{modeInfo.desc}。
            <br />
            不能删项目、读密钥、push 或执行任意 shell；这些仍由你在工作台操作。
          </div>
          <div className="assistant-setup-inline">
            <div className="assistant-side-empty">
              {ready
                ? `已连接：${draft.assistantModel || "当前模型"}（Key 仅保存在内存）`
                : "尚未配置模型或 API Key"}
            </div>
            <select
                className="select"
                defaultValue=""
                onChange={(e) => {
                  const preset = QUICK_PRESETS[Number(e.target.value)];
                  if (preset) {
                    setDraft({
                      ...draft,
                      assistantBaseUrl: preset.base,
                      assistantModel: preset.model,
                    });
                  }
                }}
              >
                <option value="">选择供应商预设…</option>
                {QUICK_PRESETS.map((preset, index) => (
                  <option key={preset.name} value={index}>
                    {preset.name} · {preset.model}
                  </option>
                ))}
              </select>
              <input
                className="input"
                placeholder="Base URL"
                value={draft.assistantBaseUrl}
                onChange={(e) =>
                  setDraft({ ...draft, assistantBaseUrl: e.target.value })
                }
              />
              <input
                className="input"
                placeholder="模型名"
                value={draft.assistantModel}
                onChange={(e) => setDraft({ ...draft, assistantModel: e.target.value })}
              />
              <input
                className="input"
                type="password"
                placeholder="API Key（仅内存）"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveSetup();
                }}
              />
              <button
                className="btn primary sm"
                onClick={saveSetup}
                disabled={setupBusy}
              >
                {setupBusy ? "测试中…" : "保存并测试"}
              </button>
              {testNote && <span className="hint">{testNote}</span>}
          </div>
        </div>
      </aside>
      {terminal && (
        <PtyTerminal
          todoId={terminal.id}
          title={terminal.title}
          onClose={() => setTerminal(null)}
          notify={notify}
        />
      )}
    </div>
  );
}
