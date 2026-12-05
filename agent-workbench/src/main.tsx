import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Widget } from "./Widget";
import { DialogProvider } from "./components/Dialog";
import { AssistantProvider } from "./lib/assistant-store";
import { applyTheme, installScrollbarAutoHide, readTheme } from "./lib/theme";
import "./styles.css";
import "./styles-theme.css";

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
      {isWidget ? (
        <Widget />
      ) : (
        <AssistantProvider>
          <App />
        </AssistantProvider>
      )}
    </DialogProvider>
  </React.StrictMode>,
);
