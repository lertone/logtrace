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
  { id: "execute", label: "执行", desc: "可以启动 IDE / CLI Agent" },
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
  const [tasks, setTasks] = useState<AssistantTask[]>([]);
  const [dispatching, setDispatching] = useState(false);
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
  const recentTasks = useMemo(
    () =>
      tasks
        .filter(
          (t) =>
            !["planning", "launching", "running", "waiting"].includes(t.stage),
        )
        .slice(0, 3),
    [tasks],
  );
  const recentActions = useMemo(
    () => messages.flatMap((m) => m.actions ?? []).slice(-7).reverse(),
    [messages],
  );

  const dispatchNext = async () => {
    const todo = snapshot.todos.find((t) => t.status !== "done");
    if (!todo) {
      notify("info", "当前没有未完成待办");
      return;
    }
    setDispatching(true);
    try {
      const message = await api.assistantDispatchTodo(todo.id);
      notify("ok", message);
      await onRefresh();
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setDispatching(false);
    }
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
    <div className="assistant-page">
      <div className="assistant-head panel">
        <div className="assistant-head-main">
          <div className="assistant-avatar">
            <Sparkles size={17} />
          </div>
          <div>
            <strong>Log Trace AI 助理</strong>
            <span>
              {status?.detail ?? "读取中…"} · 模型 {status?.model || "未配置"}
            </span>
          </div>
        </div>
        <div className="assistant-head-stats">
          <span>{summary.projects} 个项目</span>
          <span>{summary.openTodos} 条待办</span>
          <span>今日 {summary.today} 条记录</span>
          <button className="btn ghost sm" onClick={refreshStatus}>
            <RefreshCw size={11} /> 状态
          </button>
          <button className="btn ghost sm" onClick={onOpenSettings}>
            <Settings2 size={11} /> 设置
          </button>
        </div>
      </div>

      <div className="assistant-actions panel">
        <button
          className={`btn sm ${managerMode ? "ok" : "ghost"}`}
          onClick={() => setManagerMode(!managerMode)}
          title="开启后，助理可以查询并管理项目、待办、Agent 和人设池，并派发/监督任务"
        >
          <Bot size={12} /> 管理者模式：{managerMode ? "开" : "关"}
        </button>
        <button className="btn ghost sm" onClick={dispatchNext} disabled={acting}>
          <Sparkles size={12} /> 派发下一条待办
        </button>
        <button className="btn ghost sm" onClick={onQuickCapture}>
          <ListTodo size={12} /> 新建待办
        </button>
        <button className="btn ghost sm" onClick={cleanBackups} disabled={acting}>
          <Trash2 size={12} /> 清理旧备份
        </button>
        <button className="btn ghost sm" onClick={clear}>
          <RefreshCw size={12} /> 清空对话
        </button>
        <span className="hint">
          助理在后台拆解并派发给项目原 Agent，监督到 todo_update done；执行期间你仍可继续对话，
          左侧会同步任务阶段与实际 Agent。
        </span>
      </div>

      {!ready && (
        <div className="panel assistant-setup assistant-setup-form">
          <div className="assistant-setup-icon">
            <Bot size={20} />
          </div>
          <div style={{ flex: 1, minWidth: 260 }}>
            <strong>AI 助理还没有就绪</strong>
            <p>
              在这里填一次即可：选一个预设或手填任意 OpenAI 兼容接口，填模型名和 API Key，然后点
              「保存并测试」。密钥只保存在内存，不落盘；重启后需要重新输入。
            </p>
            <div className="row" style={{ flexWrap: "wrap", marginBottom: 8 }}>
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
              <span className="hint">更多供应商在「设置 → API 助理模型」</span>
            </div>
            <div className="config-grid">
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Base URL</label>
                <input
                  className="input"
                  value={draft.assistantBaseUrl}
                  onChange={(e) => setDraft({ ...draft, assistantBaseUrl: e.target.value })}
                />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>模型名</label>
                <input
                  className="input"
                  placeholder="gpt-4o-mini / deepseek-chat / …"
                  value={draft.assistantModel}
                  onChange={(e) => setDraft({ ...draft, assistantModel: e.target.value })}
                />
              </div>
            </div>
            <div className="field" style={{ marginTop: 8, marginBottom: 0 }}>
              <label>API Key（仅内存）</label>
              <input
                className="input"
                type="password"
                placeholder="sk-..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveSetup();
                }}
              />
            </div>
            <div className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
              <button className="btn primary sm" onClick={saveSetup} disabled={setupBusy}>
                {setupBusy ? "测试中…" : "保存并测试"}
              </button>
              <button className="btn ghost sm" onClick={onOpenSettings}>
                打开完整设置
              </button>
              {testNote && <span className="hint">{testNote}</span>}
            </div>
          </div>
        </div>
      )}

      <div className="assistant-body">
        <aside className="assistant-side">
          <div className="panel assistant-side-card">
            <h4>
              <Bot size={12} /> AI 任务
              <span className="count">{activeTasks.length} 运行中</span>
            </h4>
            {activeTasks.length === 0 && recentTasks.length === 0 && (
              <div className="assistant-side-empty">
                还没有派发任务。点「派发下一条待办」，或直接让助理执行某条待办。
              </div>
            )}
            {[...activeTasks, ...recentTasks].map((task) => (
              <div className="assistant-task-item" key={task.id}>
                <div className="assistant-task-top">
                  <span className={`assistant-task-stage ${task.stage}`}>
                    {TASK_STAGE_LABEL[task.stage] ?? task.stage}
                  </span>
                  <span>{task.project}</span>
                  <span style={{ marginLeft: "auto" }}>{timeAgo(task.updatedAt)}</span>
                </div>
                <div className="assistant-task-content">{task.content}</div>
                <div className="assistant-task-meta">
                  {task.agent ? `执行 Agent：${task.agent}` : "执行 Agent：待选择"}
                  <br />
                  {task.message}
                </div>
              </div>
            ))}
          </div>

          <div className="panel assistant-side-card">
            <h4>
              <Sparkles size={12} /> 最近动作
              <span className="count">{recentActions.length}</span>
            </h4>
            {recentActions.length === 0 ? (
              <div className="assistant-side-empty">
                助理执行的管理动作会同步显示在这里，包括成功与失败原因。
              </div>
            ) : (
              recentActions.map((action, index) => (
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
          </div>

          <div className="panel assistant-side-card">
            <h4>
              <ChevronRight size={12} /> 最近记录
              <span className="count">{summary.today} 今日</span>
            </h4>
            {recentEntries.length === 0 ? (
              <div className="assistant-side-empty">账本里还没有记录。</div>
            ) : (
              recentEntries.map((entry) => (
                <div className="assistant-action-row" key={entry.id}>
                  <span className="dot" />
                  <span>
                    <strong>{entry.project}</strong> · {timeAgo(entry.timestamp)}
                    <br />
                    {entry.summary || entry.message || entry.kind}
                  </span>
                </div>
              ))
            )}
          </div>
        </aside>

        <div className="panel assistant-chat">
          <div className="assistant-messages" ref={scrollRef}>
          {messages.length === 0 && (
            <div className="assistant-welcome">
              <Sparkles size={26} />
              <h3>你可以直接问工作台里的事</h3>
              <p>
                例如：「我这周哪个项目推进最快？」「帮我把待办拆成今天能做完的三步」
                「总结一下最近 20 条账本，给出下一步建议」。
              </p>
              <div className="assistant-hints">
                <button
                  onClick={() => setInput("总结最近的账本记录，并给我下一步建议")}
                >
                  总结账本并给建议
                </button>
                <button onClick={() => setInput("列出当前进行中的任务和未完成待办")}>
                  当前任务盘点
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
                    {(message.thinking?.length ?? 0) + (message.actions?.length ?? 0)} 步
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
            placeholder="问点什么，或让助理整理账本 / 待办 / 项目状态…（Enter 发送，Shift+Enter 换行）"
            disabled={sending}
          />
          <button
            className="btn primary"
            onClick={send}
            disabled={!ready || sending || !input.trim()}
          >
            <CornerDownLeft size={13} /> {sending ? "思考中…" : "发送"}
          </button>
        </div>
        </div>
      </div>
    </div>
  );
}
