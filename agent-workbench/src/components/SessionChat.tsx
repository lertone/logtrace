import { memo, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowUp, Copy, FolderOpen, Loader2, Lock, Paperclip, Square, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import type { AgentSession, ChatMessage, SessionChatEvent } from "../lib/types";
import { api, errText } from "../lib/api";
import { extractArtifacts, fileBaseName, fileParent } from "../lib/artifacts";
import { AgentIcon } from "./AgentIcon";
import { useAttachmentIntake } from "./Attachments";
import { Markdown } from "./Markdown";

/** 只有支持“续聊”的 CLI 才能直接在窗口里发消息。 */
const CHATTABLE = new Set(["claude-code", "codex", "opencode", "copilot-cli"]);

/** token 数只做展示，不做任何价格换算。 */
function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(2)}M`;
}

function prettyTitle(title: string): string {
  const match = /^New session - (\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(title);
  if (!match) return title;
  return `新会话 · ${match[1].slice(5)} ${match[2]}:${match[3]}`;
}

/**
 * 一条历史消息。单独 memo：流式输出每几百毫秒刷新一次，
 * 避免每次都重新提取产物、重建整段 Markdown 把界面拖慢。
 */
const ChatHistoryRow = memo(function ChatHistoryRow({
  message,
  agent,
  cwd,
  notify,
}: {
  message: ChatMessage;
  agent: string;
  cwd: string;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const artifacts =
    message.role === "assistant" ? extractArtifacts(message.text, cwd) : [];
  return (
    <div className={`chat-msg ${message.role === "user" ? "is-user" : "is-agent"}`}>
      <div className="chat-msg-role">
        <span>{message.role === "user" ? "我" : agent}</span>
        <button
          className="chat-copy"
          title="复制这条消息"
          onClick={() => {
            void navigator.clipboard
              .writeText(message.text)
              .then(() => notify("ok", "已复制"))
              .catch(() => notify("error", "复制失败"));
          }}
        >
          <Copy size={11} />
        </button>
      </div>
      <div className="chat-msg-text">
        <Markdown text={message.text} />
      </div>
      {artifacts.length > 0 ? (
        <div className="chat-artifacts">
          {artifacts.map((path) => (
            <button
              key={path}
              className="chat-artifact"
              title="单击打开所在文件夹"
              onClick={() =>
                void api.openPath(fileParent(path)).catch((e) => notify("error", errText(e)))
              }
            >
              <FolderOpen size={11} />
              {fileBaseName(path)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
});

export function SessionChat({
  session,
  onClose,
  onDone,
  notify,
  inline = false,
}: {
  session: AgentSession;
  onClose: () => void;
  /** 一轮回复结束，把真实会话 id 交回给工作台刷新任务栏。 */
  onDone?: (sessionId: string) => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
  /** 嵌在工作台里时不再使用抽屉遮罩，直接铺满右侧。 */
  inline?: boolean;
}) {
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [streamText, setStreamText] = useState("");
  const [tools, setTools] = useState<{ label: string; result?: string }[]>([]);
  const [error, setError] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [usage, setUsage] = useState({ input: 0, output: 0, cost: 0 });
  // 会话已有的累计 token（来自扫描），加上本窗口里新跑的增量。
  const [baseTokens, setBaseTokens] = useState(session.tokens ?? 0);
  const [rate, setRate] = useState(0);
  // 新建会话的草稿 id 只是界面占位，发给 CLI 时必须为空，由 CLI 生成真 id。
  const [sessionId, setSessionId] = useState(
    session.id.startsWith("draft-") ? "" : session.id,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const runRef = useRef<string | null>(null);
  const awaitingRef = useRef(false);
  const streamRef = useRef("");
  const startedRef = useRef(0);
  // Ctrl+滚轮缩放会话正文；每个窗口独立记忆。
  const [fontScale, setFontScale] = useState(() => {
    const saved = Number(localStorage.getItem("chat-font-scale.v1"));
    return saved >= 0.8 && saved <= 1.8 ? saved : 1;
  });
  // 事件监听只注册一次，用 ref 拿到最新的结束回调。
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setFontScale((prev) => {
        const next = Math.min(
          1.8,
          Math.max(0.8, Number((prev + (event.deltaY < 0 ? 0.08 : -0.08)).toFixed(2))),
        );
        localStorage.setItem("chat-font-scale.v1", String(next));
        return next;
      });
    };
    // React 的 onWheel 是被动监听，必须用原生监听才能阻止页面缩放。
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => body.removeEventListener("wheel", onWheel);
  }, []);

  const supported = CHATTABLE.has(session.agentId);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setHistory([]);
    setError("");
    setUsage({ input: 0, output: 0, cost: 0 });
    setBaseTokens(session.tokens ?? 0);
    setRate(0);
    setSessionId(session.id.startsWith("draft-") ? "" : session.id);
    if (!session.source) {
      // 新建会话还没有落盘文件，历史为空。
      setLoading(false);
      return () => {
        alive = false;
      };
    }
    api
      .getSessionMessages(session.agentId, session.id, session.source, 400)
      .then((list) => {
        if (alive) setHistory(list);
      })
      .catch((e) => {
        if (alive) setError(errText(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [session.agentId, session.id, session.source]);

  // 打开会话时默认停在最底部，和手机端一致，不用手动往下滚。
  const scrolledRef = useRef("");
  useEffect(() => {
    if (loading) return;
    const key = `${session.agentId}:${session.id}`;
    if (scrolledRef.current === key) return;
    const body = bodyRef.current;
    if (!body) return;
    scrolledRef.current = key;
    requestAnimationFrame(() => {
      body.scrollTop = body.scrollHeight;
    });
  }, [loading, session.agentId, session.id]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<SessionChatEvent>("session-chat", (event) => {
      const payload = event.payload;
      if (!runRef.current) {
        if (!awaitingRef.current) return;
        runRef.current = payload.runId;
        setRunId(payload.runId);
      } else if (payload.runId !== runRef.current) {
        return;
      }
      switch (payload.kind) {
        case "delta":
          streamRef.current += payload.text;
          setStreamText(streamRef.current);
          break;
        case "tool":
          setTools((prev) => [...prev, { label: payload.text }]);
          break;
        case "tool-result":
          setTools((prev) => {
            if (!prev.length) return [{ label: "工具输出", result: payload.text }];
            const next = [...prev];
            const last = { ...next[next.length - 1] };
            last.result = last.result ? `${last.result}\n${payload.text}` : payload.text;
            next[next.length - 1] = last;
            return next;
          });
          break;
        case "final":
          streamRef.current = payload.text;
          setStreamText(payload.text);
          break;
        case "error":
          setError(payload.text);
          break;
        case "done": {
          const text = streamRef.current;
          if (text.trim()) {
            setHistory((prev) => [...prev, { role: "assistant", text: text.trim() }]);
          }
          streamRef.current = "";
          setStreamText("");
          setTools([]);
          runRef.current = null;
          setRunId(null);
          awaitingRef.current = false;
          if (payload.sessionId) setSessionId(payload.sessionId);
          onDoneRef.current?.(payload.sessionId);
          if (payload.inputTokens > 0 || payload.outputTokens > 0) {
            setUsage((prev) => ({
              input: prev.input + payload.inputTokens,
              output: prev.output + payload.outputTokens,
              cost: prev.cost + payload.costUsd,
            }));
            // 速率按本轮计算：输出 token / 从发送到结束的秒数。
            const seconds = (Date.now() - startedRef.current) / 1000;
            if (seconds > 0.5) {
              setRate(Math.round(payload.outputTokens / seconds));
            }
          }
          break;
        }
        default:
          break;
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
      // 关闭面板时中断仍在跑的 CLI，避免它在后台继续消耗额度。
      const current = runRef.current;
      if (current) {
        runRef.current = null;
        void api.stopSessionChat(current).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = body.scrollHeight;
  }, [history.length, streamText, tools.length]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [session.id]);

  const busy = runId !== null;

  // 输入框里 Ctrl+V 粘贴截图/文件，或粘贴本地路径，都直接变成待发送附件。
  const intake = useAttachmentIntake(
    (items) => {
      setAttachments((prev) =>
        [...new Set([...prev, ...items.map((item) => item.path)])].slice(0, 10),
      );
    },
    notify,
  );

  const pickAttachments = async () => {
    try {
      const picked = await open({ multiple: true, directory: false });
      const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
      const files = list.filter((item): item is string => typeof item === "string");
      if (files.length) {
        setAttachments((prev) => [...new Set([...prev, ...files])].slice(0, 10));
      }
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const send = async () => {
    const text = input.trim();
    if ((!text && attachments.length === 0) || !supported || busy) return;
    const files = attachments;
    setError("");
    setTools([]);
    streamRef.current = "";
    setStreamText("");
    const echo = files.length
      ? `${text || "（附件）"}\n\n附件：${files.map(fileBaseName).join("、")}`
      : text;
    setHistory((prev) => [...prev, { role: "user", text: echo }]);
    setInput("");
    setAttachments([]);
    awaitingRef.current = true;
    startedRef.current = Date.now();
    try {
      const id = await api.sendSessionMessage({
        agentId: session.agentId,
        sessionId,
        cwd: session.cwd,
        text: text || "请查看附件",
        readOnly,
        attachments: files.length ? files : undefined,
      });
      if (!runRef.current && awaitingRef.current) {
        runRef.current = id;
        setRunId(id);
      }
    } catch (e) {
      awaitingRef.current = false;
      const message = errText(e);
      setError(message);
      notify("error", message);
    }
  };

  const stop = async () => {
    const current = runRef.current;
    if (!current) return;
    try {
      await api.stopSessionChat(current);
    } catch (e) {
      notify("error", errText(e));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <>
      {inline ? null : <div className="chat-scrim" onClick={onClose} />}
      <aside
        className={inline ? "chat-drawer chat-inline" : "chat-drawer"}
        role="dialog"
        aria-modal="true"
      >
        <header className="chat-head">
          <AgentIcon id={session.agentId} name={session.agent} size={30} />
          <div className="chat-head-main">
            <strong title={session.title}>{prettyTitle(session.title)}</strong>
            <span className="chat-head-sub">
              {session.agent}
              {session.project ? ` · ${session.project}` : ""}
              {baseTokens + usage.input + usage.output > 0 &&
                ` · 累计 ${formatTokens(baseTokens + usage.input + usage.output)} tok`}
              {(usage.input > 0 || usage.output > 0) &&
                `（本次 ${formatTokens(usage.input)} in / ${formatTokens(usage.output)} out）`}
              {rate > 0 && ` · ${rate} tok/s`}
            </span>
          </div>
          <button
            className={`chip${readOnly ? " accent" : " muted"}`}
            onClick={() => setReadOnly((value) => !value)}
            title={readOnly ? "当前只读：不改文件、不跑命令" : "当前可改文件；命令仍需批准，-p 模式下会被拒绝"}
          >
            <Lock size={11} /> {readOnly ? "只读" : "可改文件"}
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="关闭对话">
            <X size={15} />
          </button>
        </header>

        <div
          className="chat-body"
          ref={bodyRef}
          style={{ fontSize: `${12.5 * fontScale}px` }}
          title="Ctrl + 滚轮可缩放正文"
        >
          {loading ? (
            <div className="chat-empty">
              <Loader2 size={16} className="spin" /> 正在读取会话记录…
            </div>
          ) : history.length === 0 && !streamText ? (
            <div className="chat-empty">
              {session.agentId === "codex"
                ? "Codex 的历史记录暂不可读，但可以直接发消息续聊。"
                : "这个会话还没有可显示的消息，发一句试试。"}
            </div>
          ) : (
            history.map((message, index) => (
              <ChatHistoryRow
                key={`${message.role}-${index}`}
                message={message}
                agent={session.agent}
                cwd={session.cwd}
                notify={notify}
              />
            ))
          )}

          {(streamText || busy) && (
            <div className="chat-msg is-agent is-streaming">
              <div className="chat-msg-role">{session.agent}</div>
              {tools.length > 0 && (
                <div className="chat-tools">
                  {tools.map((tool, index) =>
                    tool.result ? (
                      <details className="chat-tool" key={`${tool.label}-${index}`}>
                        <summary>{tool.label}</summary>
                        <pre>{tool.result}</pre>
                      </details>
                    ) : (
                      <span className="chip muted" key={`${tool.label}-${index}`}>
                        {tool.label}
                      </span>
                    ),
                  )}
                </div>
              )}
              <div className="chat-msg-text">
                {streamText ? <Markdown text={streamText} /> : <span className="chat-typing">正在思考…</span>}
              </div>
              {streamText ? (
                <div className="chat-artifacts">
                  {extractArtifacts(streamText, session.cwd).map((path) => (
                    <button
                      key={path}
                      className="chat-artifact"
                      title="单击打开所在文件夹"
                      onClick={() =>
                        void api
                          .openPath(fileParent(path))
                          .catch((e) => notify("error", errText(e)))
                      }
                    >
                      <FolderOpen size={11} />
                      {fileBaseName(path)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {error && <div className="chat-error">{error}</div>}
        </div>

        <footer className="chat-composer">
          {attachments.length > 0 ? (
            <div className="chat-attachments">
              {attachments.map((path) => (
                <span
                  className="chat-attachment"
                  key={path}
                  title={`${path}（Ctrl+C 复制路径）`}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
                      event.preventDefault();
                      void navigator.clipboard.writeText(path).catch(() => {});
                    }
                  }}
                >
                  {fileBaseName(path)}
                  <button
                    onClick={() =>
                      setAttachments((prev) => prev.filter((item) => item !== path))
                    }
                    title="移除"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className="chat-composer-row">
            <button
              className="btn ghost icon-only"
              onClick={() => void pickAttachments()}
              disabled={!supported}
              title="添加附件（PDF / Markdown / HTML / 图片 / 视频等）"
            >
              <Paperclip size={14} />
            </button>
            <textarea
            ref={inputRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={intake.onPaste}
            placeholder={
              supported
                ? "发消息给这个会话，Enter 发送；可直接粘贴截图/文件或文件路径"
                : `${session.agent} 暂不支持在 Log Trace 里续聊`
            }
            disabled={!supported}
            rows={2}
          />
          {busy ? (
            <button className="btn danger" onClick={stop} title="中断这次回复">
              <Square size={12} /> 停止
            </button>
          ) : (
            <button
              className="btn primary"
              onClick={() => void send()}
              disabled={!supported || (!input.trim() && attachments.length === 0)}
              title="发送"
            >
              <ArrowUp size={13} /> 发送
            </button>
          )}
          </div>
        </footer>
      </aside>
    </>
  );
}
