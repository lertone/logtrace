import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Widget } from "./Widget";
import { DialogProvider } from "./components/Dialog";
import "./styles.css";

const isWidget = window.location.hash.includes("widget");
if (isWidget) {
  document.body.classList.add("widget-body");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DialogProvider>{isWidget ? <Widget /> : <App />}</DialogProvider>
  </React.StrictMode>,
);
