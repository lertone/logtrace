import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Widget } from "./Widget";
import { DialogProvider } from "./components/Dialog";
import { AssistantProvider } from "./lib/assistant-store";
import { applyTheme, installScrollbarAutoHide, readTheme } from "./lib/theme";
import { api } from "./lib/api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";
import "./styles-theme.css";

// 未捕获异常与未处理的 Promise 拒绝都落到本机日志，方便用户反馈时定位。
window.addEventListener("error", (event) => {
  void api.logFrontendError(event.message, event.error?.stack);
});
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  void api.logFrontendError(
    reason instanceof Error ? reason.message : String(reason),
    reason instanceof Error ? reason.stack : undefined,
  );
});

const isWidget = window.location.hash.includes("widget");
// 主窗口与桌面组件共用同一主题；首屏渲染前应用，避免闪一下深色背景。
applyTheme(readTheme());
installScrollbarAutoHide();
if (isWidget) {
  document.body.classList.add("widget-body");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DialogProvider>
      <ErrorBoundary>
        {isWidget ? (
          <Widget />
        ) : (
          <AssistantProvider>
            <App />
          </AssistantProvider>
        )}
      </ErrorBoundary>
    </DialogProvider>
  </React.StrictMode>,
);
