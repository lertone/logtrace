import { useEffect, useRef, useState } from "react";
import { Send, Square, X } from "lucide-react";
import { api, errText } from "../lib/api";
import type { PtyStatus } from "../lib/types";

export function PtyTerminal({
  todoId,
  title,
  onClose,
  notify,
}: {
  todoId: string;
  title: string;
  onClose: () => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [status, setStatus] = useState<PtyStatus>({ running: false, output: "" });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const outputRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await api.ptyOutput(todoId);
        if (alive) setStatus(next);
      } catch {
        // No PTY for this todo.
      }
    };
    load();
    const timer = window.setInterval(load, 900);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [todoId]);

  useEffect(() => {
    outputRef.current?.scrollTo({ top: outputRef.current.scrollHeight });
  }, [status.output]);

  const send = async () => {
    const text = input.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.ptyWrite(todoId, text);
      setInput("");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await api.ptyStop(todoId);
      notify("ok", "已向 PTY 发送停止信号");
    } catch (e) {
      notify("error", errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pty-overlay" onClick={onClose}>
      <div className="pty-panel" onClick={(e) => e.stopPropagation()}>
        <div className="pty-head">
          <strong>终端 · {title}</strong>
          <span className="muted small">待办执行 Agent 的 CLI；AI 助手通过同一 PTY 读写</span>
          <span className={`chip ${status.running ? "ok" : "muted"}`}>
            {status.running ? "运行中" : "已退出"}
          </span>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </div>
        <pre className="pty-output" ref={outputRef}>
          {status.output ||
            "尚无输出。Log Trace 启动的 CLI 会在 PTY 中实时输出；若启动即退出且没有输出，通常是命令包装器执行失败，可重试。"}
        </pre>
        <div className="pty-input">
          <input
            className="input"
            value={input}
            placeholder="输入内容发送到 Agent（会追加回车）"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") send();
            }}
            disabled={!status.running || busy}
          />
          <button className="btn primary sm" onClick={send} disabled={!status.running || busy}>
            <Send size={12} /> 发送
          </button>
          <button className="btn danger sm" onClick={stop} disabled={!status.running || busy}>
            <Square size={12} /> 停止
          </button>
        </div>
      </div>
    </div>
  );
}
