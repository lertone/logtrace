import { Component, type ErrorInfo, type ReactNode } from "react";
import { api } from "../lib/api";

/**
 * 渲染异常兜底：把错误写进本机日志，并给出可操作的恢复入口，
 * 而不是让整个窗口变成空白。
 */
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    api
      .logFrontendError(
        error.message,
        `${error.stack ?? ""}\n${info.componentStack ?? ""}`,
      )
      .catch(() => {});
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" style={{ margin: 48 }}>
        <h3>界面出现异常</h3>
        <p>错误已写入本机日志。可以重新加载，或在设置 → 关于里导出诊断包反馈。</p>
        <pre
          className="muted small"
          style={{ whiteSpace: "pre-wrap", maxWidth: 720, textAlign: "left" }}
        >
          {this.state.error.message}
        </pre>
        <button className="btn primary" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </div>
    );
  }
}
