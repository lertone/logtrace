import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, CornerDownLeft, RefreshCw, Settings2, Sparkles } from "lucide-react";
import { api, errText } from "../lib/api";
import type {
  AssistantChatMessage,
  AssistantStatus,
  Config,
  Snapshot,
} from "../lib/types";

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
  {
    name: "硅基流动",
    base: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  { name: "Ollama", base: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" },
];

export function Assistant({
  snapshot,
  notify,
  onOpenSettings,
}: {
  snapshot: Snapshot;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  onOpenSettings: () => void;
}) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState<Config>(snapshot.config);
  const [apiKey, setApiKey] = useState("");
  const [setupBusy, setSetupBusy] = useState(false);
  const [testNote, setTestNote] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadStatus = () => api.assistantStatus().then(setStatus).catch(() => {});

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    setDraft(snapshot.config);
  }, [snapshot.config]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, sending]);

  const ready = status?.enabled && status.keyPresent && !!status.model;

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

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;
    if (!ready) {
      notify("info", "先在下方填好 Base URL / 模型 / API Key，并点「保存并测试」");
      return;
    }
    const next: AssistantChatMessage[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setSending(true);
    try {
      const reply = await api.assistantChat(next);
      setMessages([...next, { role: "assistant", content: reply }]);
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setSending(false);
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
      setStatus(nextStatus);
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
          <button className="btn ghost sm" onClick={loadStatus}>
            <RefreshCw size={11} /> 状态
          </button>
          <button className="btn ghost sm" onClick={onOpenSettings}>
            <Settings2 size={11} /> 设置
          </button>
        </div>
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
              className={`assistant-bubble ${message.role}`}
            >
              <span className="assistant-bubble-role">
                {message.role === "user" ? "你" : "AI 助理"}
              </span>
              <div>{message.content}</div>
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
  );
}
