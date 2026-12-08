import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { fileURLToPath } from "node:url";
const host = process.env.TAURI_DEV_HOST;
// VITE_E2E=1 时把 Tauri 桥接替换为浏览器替身，供 Playwright 冒烟测试使用。
const e2e = process.env.VITE_E2E === "1";
const stub = (name: string) =>
  // @ts-expect-error import.meta.url is valid here
  fileURLToPath(new URL(`./src/test/e2e/${name}.ts`, import.meta.url));

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],
  resolve: e2e
    ? {
        alias: {
          "@tauri-apps/api/core": stub("core"),
          "@tauri-apps/api/event": stub("event"),
          "@tauri-apps/api/window": stub("window"),
          "@tauri-apps/plugin-dialog": stub("dialog"),
          "@tauri-apps/plugin-opener": stub("opener"),
        },
      }
    : undefined,

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
