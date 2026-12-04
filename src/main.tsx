import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Widget } from "./Widget";
import { DialogProvider } from "./components/Dialog";
import { AssistantProvider } from "./lib/assistant-store";
import "./styles.css";

const isWidget = window.location.hash.includes("widget");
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
