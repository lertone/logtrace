import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Widget } from "./Widget";
import { DialogProvider } from "./components/Dialog";
import { AssistantProvider } from "./lib/assistant-store";
import {
  applyAppearance,
  installScrollbarAutoHide,
  readAppearance,
  TAURI_THEME_EVENT,
  type Appearance,
} from "./lib/theme";
import { listen } from "@tauri-apps/api/event";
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
// 主窗口与桌面组件共用同一套外观；首屏渲染前应用，避免闪一下默认配色。
// 组件窗口跟随配色与字体，但不跟随字号缩放，否则高度测量会反复抖动。
applyAppearance(readAppearance(), { zoom: !isWidget });
installScrollbarAutoHide();
if (isWidget) {
  document.body.classList.add("widget-body");
  void listen<Appearance>(TAURI_THEME_EVENT, (event) => {
    applyAppearance(event.payload, { zoom: false });
  }).catch(() => {});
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
