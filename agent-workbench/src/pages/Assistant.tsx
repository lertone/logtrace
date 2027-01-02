import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  Bot,
  Brain,
  CalendarClock,
  ChevronDown,
  Copy,
  FolderOpen,
  ListTodo,
  Loader2,
  Monitor,
  NotebookPen,
  PanelRight,
  PanelRightClose,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, errText } from "../lib/api";
import type {
  AssistantConversation,
  AssistantMode,
  AssistantTask,
  Attachment,
  Config,
  Snapshot,
} from "../lib/types";
import { useAssistant } from "../lib/assistant-store";
import { Markdown } from "../components/Markdown";
import {
  AttachmentChips,
  AttachmentPickerButton,
  AttachmentPreview,
  useAttachmentIntake,
} from "../components/Attachments";
import { copyText, timeAgo } from "../lib/format";
import { markProjectOpened } from "../lib/recent-projects";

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

const MODES: { id: AssistantMode; label: string; desc: string; icon: typeof Shield }[] = [
  { id: "read", label: "只读", desc: "只能查询项目和账本", icon: Shield },
  { id: "manage", label: "管理", desc: "可改待办、人设、任务人设、技能", icon: Bot },
  {
    id: "execute",
    label: "执行",
    desc: "可运行命令、读写文件、联网下载、安装技能并启动 Agent",
    icon: Sparkles,
  },
];

const SUGGESTIONS = [
  {
    icon: CalendarClock,
    label: "总结最近 7 天进展",
    prompt: "总结最近 7 天的账本记录和项目进展，并给我下一步建议",
  },
  {
    icon: ListTodo,
    label: "列出未完成待办",
    prompt: "列出未完成待办，并按紧急程度和项目分组",
  },
  {
    icon: ShieldCheck,
    label: "检查待审批提交",
    prompt: "检查当前待审批的提交建议，告诉我风险和需要先处理哪几条",
  },
  {
    icon: NotebookPen,
    label: "写一条速记",
    prompt: "帮我把今天最重要的一件事写成一条速记",
  },
];

function dayStart(value: number | Date): number {
  const d = new Date(value);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function groupConversations(list: AssistantConversation[]) {
  const today = dayStart(new Date());
  const yesterdayDate = new Date(today);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = dayStart(yesterdayDate);
  const buckets: AssistantConversation[][] = [[], [], []];
  for (const conversation of list) {
    const day = dayStart(conversation.updatedAt);
    const index = day === today ? 0 : day === yesterday ? 1 : 2;
    buckets[index].push(conversation);
  }
  return ["今天", "昨天", "更早"]
    .map((label, index) => ({ label, items: buckets[index] }))
    .filter((group) => group.items.length > 0);
}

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
  const [contextOpen, setContextOpen] = useState(true);
  const [contextTab, setContextTab] = useState<"context" | "setup">("context");
  const [convSearchOpen, setConvSearchOpen] = useState(false);
  const [convSearch, setConvSearch] = useState("");
  const convSearchRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevSending = useRef(false);
  const [composerAttachments, setComposerAttachments] = useState<Attachment[]>([]);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const intake = useAttachmentIntake(
    (items) => setComposerAttachments((list) => [...list, ...items]),
    notify,
    "assistant-composer",
  );

  const submitMessage = () => {
    if (!ready || sending || (!input.trim() && composerAttachments.length === 0)) return;
    const files = composerAttachments;
    setComposerAttachments([]);
    void send(undefined, files);
  };

  // Bottom-right status toasts for AI replies, matching todo completion.
  const [sendingTick, setSendingTick] = useState(0);
  useEffect(() => {
    if (!sending) {
      setSendingTick(0);
      return;
    }
    const timer = window.setInterval(() => setSendingTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [sending]);

  useEffect(() => {
    if (sending && !prevSending.current) {
      notify("info", "AI 助理正在回复…");
    }
    if (!sending && prevSending.current) {
      const last = messages[messages.length - 1];
      if (last?.role === "assistant") {
        notify(
          last.error ? "error" : "ok",
          last.error ? "AI 助理回复失败" : "AI 助理已回复",
        );
      }
    }
    prevSending.current = sending;
  }, [sending, messages, notify]);

  useEffect(() => {
    setDraft(snapshot.config);
  }, [snapshot.config]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (convSearchOpen) convSearchRef.current?.focus();
  }, [convSearchOpen]);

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
        if (e.kind === "injection" || e.kind === "note_update") return false;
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

  const conversationGroups = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    const filtered = q
      ? conversations.filter(
          (conversation) =>
            conversation.title.toLowerCase().includes(q) ||
            conversation.messages.some((m) => m.content.toLowerCase().includes(q)),
        )
      : conversations;
    const sorted = [...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
    return groupConversations(sorted);
  }, [conversations, convSearch]);

  const dispatchTodo = async (todoId: string) => {
    if (mode !== "execute") {
      notify("info", "先切到「执行」权限，AI 才能启动项目 Agent");
      return;
    }
    setDispatching(true);
    const todo = snapshot.todos.find((item) => item.id === todoId);
    const project = todo
      ? snapshot.projects.find(
          (item) => item.name === todo.project || item.alias === todo.project,
        )
      : undefined;
    if (project) markProjectOpened(project.id);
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

  const openDataDir = async () => {
    const dir = snapshot.ledgerPath.replace(/[\\/][^\\/]+$/, "");
    if (!dir) {
      notify("info", "还没有账本目录");
      return;
    }
    try {
      await api.openPath(dir);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const openAssistantDir = async (dir: string | undefined, label: string) => {
    if (!dir) {
      notify("info", `${label}还没生成，请先刷新状态`);
      return;
    }
    try {
      await api.openPath(dir);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const useSuggestion = (prompt: string) => {
    setInput(prompt);
    window.setTimeout(() => inputRef.current?.focus(), 30);
  };

  const lastAssistantIndex = messages
    .map((m) => m.role)
    .lastIndexOf("assistant");
  const modeInfo = MODES.find((m) => m.id === mode) ?? MODES[1];

  return (
    <div className={`assistant-shell${contextOpen ? "" : " context-collapsed"}`}>
      <aside className="assistant-rail">
        <div className="assistant-rail-head">
          <div className="assistant-rail-brand">
            <Bot size={15} />
            <strong>对话</strong>
          </div>
          <button
            className={`icon-btn${convSearchOpen ? " active" : ""}`}
            onClick={() => {
              setConvSearchOpen((open) => !open);
              if (convSearchOpen) setConvSearch("");
            }}
            title="搜索对话"
          >
            <Search size={13} />
          </button>
        </div>

        {convSearchOpen && (
          <div className="assistant-conv-search">
            <Search size={11} />
            <input
              ref={convSearchRef}
              value={convSearch}
              onChange={(e) => setConvSearch(e.target.value)}
              placeholder="搜索对话"
            />
            {convSearch && (
              <button onClick={() => setConvSearch("")} title="清空搜索">
                <X size={11} />
              </button>
            )}
          </div>
        )}

        <button className="assistant-new-chat" onClick={newConversation}>
          <Plus size={13} /> 新聊天
        </button>

        <div className="assistant-conv-list">
          {conversationGroups.map((group) => (
            <div className="assistant-conv-group" key={group.label}>
              <div className="assistant-conv-group-label">{group.label}</div>
              {group.items.map((conversation) => (
                <div
                  key={conversation.id}
                  className={`assistant-conv-item${
                    conversation.id === active?.id ? " active" : ""
                  }`}
                  onClick={() => setActive(conversation.id)}
                >
                  <div className="assistant-conv-copy">
                    <strong>{conversation.title || "新对话"}</strong>
                    <span>
                      {conversation.messages.length} 条 ·{" "}
                      {timeAgo(new Date(conversation.updatedAt).toISOString())}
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
          ))}
          {conversationGroups.length === 0 && (
            <div className="assistant-rail-empty">
              {convSearch.trim() ? "没有匹配的对话。" : "还没有对话。"}
            </div>
          )}
        </div>

        <div className="assistant-rail-foot">
          <span className={`dot ${ready ? "ok" : ""}`} />
          <div className="assistant-account">
            <strong>{status?.model || "未配置模型"}</strong>
            <span>{ready ? "已连接 · Key 仅在内存" : "待配置模型"}</span>
          </div>
          <button className="icon-btn" onClick={clear} title="清空当前对话">
            <RotateCcw size={11} />
          </button>
        </div>
      </aside>

      <section
        className={`assistant-chat${dragOver ? " todo-drop-active" : ""}`}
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
        <div className="assistant-chat-bar">
          <div className="assistant-chat-topic">
            <strong>{active?.title || "新对话"}</strong>
            <span>
              {messages.length > 0
                ? `${messages.length} 条消息 · ${modeInfo.label}权限`
                : "开始一段新对话"}
            </span>
          </div>
          <div className="assistant-chat-tools">
            <span className={`chip ${ready ? "ok" : "muted"}`}>
              <span className={`dot ${ready ? "ok" : ""}`} />
              {ready ? "已连接" : "待配置"}
            </span>
            <button className="icon-btn" onClick={refreshStatus} title="刷新模型状态">
              <RefreshCw size={12} />
            </button>
            <button
              className="icon-btn"
              onClick={() => openAssistantDir(status?.notesDir, "助手文档目录")}
              title={status?.notesDir ? `打开助手文档目录：${status.notesDir}` : "打开助手文档目录"}
            >
              <FolderOpen size={12} />
            </button>
            <button
              className="icon-btn"
              onClick={() => openAssistantDir(status?.workDir, "助手工作目录")}
              title={status?.workDir ? `打开助手工作目录：${status.workDir}` : "打开助手工作目录"}
            >
              <Monitor size={12} />
            </button>
            <button className="icon-btn" onClick={onOpenSettings} title="设置">
              <Settings2 size={12} />
            </button>
            <button
              className={`icon-btn assistant-context-toggle${contextOpen ? " active" : ""}`}
              onClick={() => setContextOpen((open) => !open)}
              title={contextOpen ? "收起上下文" : "展开上下文"}
            >
              {contextOpen ? <PanelRightClose size={13} /> : <PanelRight size={13} />}
            </button>
          </div>
        </div>

        <div className="assistant-feed" ref={scrollRef}>
          {messages.length === 0 ? (
            <div className="assistant-hero">
              <div className="assistant-hero-mark">
                <Bot size={28} />
              </div>
              <h3>我们应该在 Log Trace 中做些什么？</h3>
              <p>
                {mode === "execute"
                  ? "执行模式下 AI 可以运行命令、读写文件、联网并启动项目 Agent。"
                  : `当前是${modeInfo.label}模式：${modeInfo.desc}，不会动你的电脑。`}
                拖一条待办进来，AI 会拆解后交给项目自己的 Agent。
              </p>
              <div className="assistant-suggestions">
                {SUGGESTIONS.map((suggestion) => {
                  const Icon = suggestion.icon;
                  return (
                    <button
                      key={suggestion.label}
                      className="assistant-suggestion"
                      onClick={() => useSuggestion(suggestion.prompt)}
                    >
                      <Icon size={14} />
                      <span>{suggestion.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="assistant-thread">
              {messages.map((message, index) => (
                <div
                  key={`${message.role}-${index}`}
                  className={`assistant-msg ${message.role}${
                    message.error ? " error" : ""
                  }`}
                >
                  {message.role === "assistant" ? (
                    <div className="assistant-msg-role">
                      <Bot size={11} /> AI 助理
                      {message.elapsedMs ? (
                        <span className="assistant-elapsed">
                          {(message.elapsedMs / 1000).toFixed(1)}s
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="assistant-msg-content">
                    {message.role === "assistant" ? (
                      <Markdown text={message.content} />
                    ) : (
                      message.content
                    )}
                  </div>
                  <AttachmentChips
                    items={message.attachments ?? []}
                    onPreview={setPreview}
                  />
                  {((message.thinking?.length ?? 0) > 0 ||
                    (message.actions?.length ?? 0) > 0) && (
                    <details className="assistant-think">
                      <summary>
                        <Brain size={11} /> 思考过程 ·{" "}
                        {(message.thinking?.length ?? 0) +
                          (message.actions?.length ?? 0)}{" "}
                        步 · 点击展开
                        <ChevronDown size={11} />
                      </summary>
                      <div className="assistant-think-steps">
                        {message.thinking?.map((step, stepIndex) => (
                          <div
                            className="assistant-think-line"
                            key={`think-${stepIndex}`}
                          >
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
                    {message.role === "assistant" &&
                      index === lastAssistantIndex && (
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
                <div className="assistant-msg assistant">
                  <div className="assistant-msg-role">
                    <Bot size={11} /> AI 助理
                  </div>
                  <div className="assistant-typing">
                    <i />
                    <i />
                    <i />
                    <span className="muted small" style={{ marginLeft: 8 }}>
                      正在思考并调用工具…{sendingTick >= 8 ? `（已 ${sendingTick}s，首次请求要加载本机上下文）` : ""}
                    </span>
                  </div>
                </div>
              )}
              {!sending &&
                messages.length > 0 &&
                messages[messages.length - 1]?.role === "user" && (
                  // 请求被重启/断网打断时，最后一条只会停在用户消息，明确提示可继续。
                  <div className="assistant-msg assistant error">
                    <div className="assistant-msg-role">
                      <Bot size={11} /> AI 助理
                    </div>
                    <div className="assistant-msg-content">
                      上一次请求没有完成：可能是应用重启、网络中断或模型超时。
                      <button
                        className="btn ghost sm"
                        style={{ marginLeft: 8 }}
                        onClick={() => void regenerate()}
                        disabled={!ready}
                      >
                        <RotateCcw size={11} /> 继续生成
                      </button>
                    </div>
                  </div>
                )}
            </div>
          )}
        </div>

        <div className="assistant-composer-area">
          <div className="assistant-composer-card">
            <div className="assistant-composer-chips">
              <span className="assistant-context-chip">
                <Monitor size={12} /> 本机工作台
              </span>
              <span className="assistant-context-chip">
                <FolderOpen size={12} /> {summary.projects} 个项目
              </span>
              <span className="assistant-context-chip">
                <ListTodo size={12} /> {summary.openTodos} 条待办
              </span>
              {activeTasks.length > 0 && (
                <span className="assistant-context-chip live">
                  <span className="dot ok" /> {activeTasks.length} 个任务运行中
                </span>
              )}
            </div>
            <textarea
              ref={inputRef}
              className="assistant-input"
              {...intake.zoneProps}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={intake.onPaste}
              onDragOver={intake.onDragOver}
              onDragLeave={intake.onDragLeave}
              onDrop={intake.onDrop}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submitMessage();
                }
              }}
              placeholder="随心输入，Enter 发送；可直接粘贴或拖入图片、视频、md 等文件"
              rows={2}
              disabled={sending}
            />
            <div className="attachment-compose-row">
              <AttachmentPickerButton
                notify={notify}
                disabled={sending}
                onPicked={(items) =>
                  setComposerAttachments((list) => [...list, ...items])
                }
              />
              <span className="muted small">
                支持粘贴/拖拽；图片作为多模态输入，视频与 md 等文件发送本地路径和文本摘要
              </span>
            </div>
            <AttachmentChips
              items={composerAttachments}
              onPreview={setPreview}
              onRemove={(index) =>
                setComposerAttachments((list) => list.filter((_, i) => i !== index))
              }
            />
            <div className="assistant-composer-foot">
              <div className="assistant-mode-seg" title={modeInfo.desc}>
                {MODES.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      className={mode === item.id ? "active" : ""}
                      onClick={() => setMode(item.id)}
                      title={item.desc}
                    >
                      <Icon size={11} />
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="assistant-send-side">
                <button
                  className="assistant-model"
                  onClick={() => {
                    setContextOpen(true);
                    setContextTab("setup");
                  }}
                  title={ready ? "模型已连接，点击查看设置" : "配置模型与 API Key"}
                >
                  {status?.model || "未配置模型"}
                </button>
                <button
                  className="assistant-send"
                  onClick={submitMessage}
                  disabled={
                    !ready ||
                    sending ||
                    (!input.trim() && composerAttachments.length === 0)
                  }
                  title={
                    !ready
                      ? "先配置模型与 API Key"
                      : sending
                        ? "正在处理"
                        : "发送（Enter）"
                  }
                >
                  {sending ? <Loader2 size={15} className="spin" /> : <ArrowUp size={16} />}
                </button>
              </div>
            </div>
          </div>
          <div className="assistant-composer-note">
            Enter 发送 · Shift+Enter 换行 · 拖入待办可交给项目 Agent
          </div>
          <AttachmentPreview item={preview} onClose={() => setPreview(null)} />
        </div>
      </section>

      <aside className="assistant-context-panel" aria-hidden={!contextOpen} inert={!contextOpen}>
        <div className="assistant-context-inner">
          <div className="assistant-context-head">
            <div className="assistant-context-tabs">
              <button
                className={contextTab === "context" ? "active" : ""}
                onClick={() => setContextTab("context")}
              >
                上下文
              </button>
              <button
                className={contextTab === "setup" ? "active" : ""}
                onClick={() => setContextTab("setup")}
              >
                模型
              </button>
            </div>
          </div>

          <div className="assistant-context-body">
            {contextTab === "context" ? (
              <>
                <div className="assistant-open-grid">
                  <button
                    className="assistant-open-card"
                    onClick={openDataDir}
                    title="打开账本数据目录"
                  >
                    <FolderOpen size={16} />
                    <span>文件</span>
                    <em>账本数据目录</em>
                  </button>
                </div>

                <section className="assistant-section">
                  <div className="assistant-section-head">
                    <ListTodo size={12} />
                    <span>待办</span>
                    <span className="count">{summary.openTodos} 条未完成</span>
                  </div>
                  {openTodos.length === 0 ? (
                    <div className="assistant-section-empty">没有未完成待办。</div>
                  ) : (
                    openTodos.map((todo) => (
                      <div
                        className={`assistant-task-item todo-drag${
                          todo.status === "doing" ? " doing" : ""
                        }`}
                        key={todo.id}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("application/x-logtrace-todo", todo.id);
                          e.dataTransfer.setData("text/plain", todo.id);
                          e.dataTransfer.effectAllowed = "copy";
                        }}
                        title="拖进对话区，或点「执行」让 AI 拆解并派发"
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
                          <span style={{ marginLeft: "auto" }}>
                            {timeAgo(todo.updatedAt)}
                          </span>
                        </div>
                        <div className="assistant-task-content">{todo.content}</div>
                        <div className="assistant-task-meta">
                          <span>
                            {todo.executorAgent
                              ? `执行：${todo.executorAgent}`
                              : "执行：项目自动选择"}
                          </span>
                          <button
                            className="mini-btn"
                            style={{ marginLeft: 8 }}
                            disabled={dispatching || mode !== "execute"}
                            onClick={() => dispatchTodo(todo.id)}
                            title={
                              mode === "execute"
                                ? "AI 拆解后交给项目 Agent"
                                : "切换到执行权限后才能派发"
                            }
                          >
                            <Sparkles size={10} /> 执行
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                  <button
                    className="btn sm"
                    style={{ width: "100%", marginTop: 8 }}
                    onClick={dispatchNext}
                    disabled={dispatching || mode !== "execute" || openTodos.length === 0}
                    title={
                      mode === "execute"
                        ? "AI 拆解后交给项目原 Agent 执行"
                        : "切换到执行权限后才能派发"
                    }
                  >
                    <Sparkles size={12} />{" "}
                    {dispatching ? "派发中…" : "AI 拆解并派发下一条"}
                  </button>
                </section>

                {activeTasks.length > 0 && (
                  <section className="assistant-section">
                    <div className="assistant-section-head">
                      <Sparkles size={12} />
                      <span>运行中</span>
                      <span className="count">{activeTasks.length}</span>
                    </div>
                    {activeTasks.map((task) => (
                      <div className="assistant-running-row" key={task.id}>
                        <span className={`assistant-task-stage ${task.stage}`}>
                          {TASK_STAGE_LABEL[task.stage] ?? task.stage}
                        </span>
                        <span className="assistant-running-name">
                          {task.project} · {task.agent || "选择中"}
                        </span>
                      </div>
                    ))}
                  </section>
                )}

                <section className="assistant-section">
                  <div className="assistant-section-head">
                    <Brain size={12} />
                    <span>最近动作</span>
                    <span className="count">{recentActions.length}</span>
                  </div>
                  <div className="assistant-action-split">
                    <div className="assistant-action-list">
                      {recentActions.length === 0 ? (
                        <div className="assistant-section-empty">工具调用会显示在这里。</div>
                      ) : (
                        (showAllActions ? recentActions : recentActions.slice(0, 3)).map(
                          (action, index) => (
                            <div
                              className="assistant-action-row"
                              key={`${action.tool}-${index}`}
                            >
                              <span className={`dot${action.ok ? "" : " fail"}`} />
                              <span>
                                <strong>{action.tool}</strong>
                                <br />
                                {action.summary}
                              </span>
                            </div>
                          ),
                        )
                      )}
                      {recentActions.length > 3 && (
                        <button
                          className="btn ghost sm"
                          style={{ width: "100%", marginTop: 4 }}
                          onClick={() => setShowAllActions((value) => !value)}
                        >
                          {showAllActions ? "收起" : `查看全部 ${recentActions.length}`}
                        </button>
                      )}
                    </div>
                    <span className="assistant-perm-mini" title={modeInfo.desc}>
                      <Shield size={11} />
                      权限 · {modeInfo.label}
                    </span>
                  </div>
                </section>
              </>
            ) : (
              <div className="assistant-setup">
                <div className={`assistant-conn${ready ? " ok" : ""}`}>
                  <span className={`dot ${ready ? "ok" : ""}`} />
                  <div>
                    <strong>{ready ? status?.model || "已连接" : "未配置模型"}</strong>
                    <span>
                      {ready
                        ? "已连接 · API Key 仅保存在内存"
                        : "填写 Base URL、模型名与 API Key 后即可对话"}
                    </span>
                  </div>
                </div>

                <label className="assistant-field">
                  <span>供应商预设</span>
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
                </label>

                <label className="assistant-field">
                  <span>Base URL</span>
                  <input
                    className="input"
                    placeholder="https://api.example.com/v1"
                    value={draft.assistantBaseUrl}
                    onChange={(e) =>
                      setDraft({ ...draft, assistantBaseUrl: e.target.value })
                    }
                  />
                </label>

                <label className="assistant-field">
                  <span>模型名</span>
                  <input
                    className="input"
                    placeholder="deepseek-chat"
                    value={draft.assistantModel}
                    onChange={(e) =>
                      setDraft({ ...draft, assistantModel: e.target.value })
                    }
                  />
                </label>

                <label className="assistant-field">
                  <span>API Key</span>
                  <input
                    className="input"
                    type="password"
                    placeholder="仅保存在内存"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveSetup();
                    }}
                  />
                </label>

                <button
                  className="btn primary sm"
                  style={{ width: "100%" }}
                  onClick={saveSetup}
                  disabled={setupBusy}
                >
                  {setupBusy ? "测试中…" : "保存并测试"}
                </button>
                {testNote && <div className="assistant-test-note">{testNote}</div>}
                <p className="assistant-setup-hint">
                  Key 只保存在内存，不写入磁盘；也可以在设置页统一管理。
                </p>
                <button className="btn ghost sm" style={{ width: "100%" }} onClick={onOpenSettings}>
                  <Settings2 size={12} /> 打开设置
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}