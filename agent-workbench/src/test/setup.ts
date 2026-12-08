import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// The desktop UI talks to Rust through Tauri. Component tests only exercise
// rendering logic, so every bridge is replaced with an inert stub.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => null),
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    onDragDropEvent: async () => () => {},
    onCloseRequested: async () => () => {},
    setAlwaysOnTop: async () => {},
    startDragging: async () => {},
    scaleFactor: async () => 1,
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(async () => {}),
}));
