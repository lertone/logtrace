import { emit } from "@tauri-apps/api/event";

export type Theme = "dark" | "light";

const KEY = "logtrace.theme";
export const THEME_EVENT = "logtrace:theme-changed";
export const TAURI_THEME_EVENT = "logtrace-theme-changed";

export function readTheme(): Theme {
  try {
    return window.localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function saveTheme(theme: Theme) {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // 存储不可用时，本次会话仍然切换主题。
  }
  applyTheme(theme);
  window.dispatchEvent(new CustomEvent(THEME_EVENT));
  // 桌面组件是独立窗口，用 Tauri 事件同步主题。
  void emit(TAURI_THEME_EVENT, theme).catch(() => {});
}

/** 滚动条只在滚动时出现；类名由全局滚动监听添加。 */
export function installScrollbarAutoHide() {
  const timers = new WeakMap<Element, number>();
  const onScroll = (event: Event) => {
    const raw = event.target;
    const target =
      raw instanceof Element
        ? raw
        : document.documentElement;
    const existing = timers.get(target);
    if (existing) window.clearTimeout(existing);
    target.classList.add("is-scrolling");
    timers.set(
      target,
      window.setTimeout(() => {
        target.classList.remove("is-scrolling");
        timers.delete(target);
      }, 650),
    );
  };
  document.addEventListener("scroll", onScroll, true);
  return () => document.removeEventListener("scroll", onScroll, true);
}