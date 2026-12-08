import { defineConfig } from "@playwright/test";

// 冒烟测试跑在浏览器模式：Vite 用 `VITE_E2E=1` 把 Tauri 桥接换成替身，
// 因此不需要桌面运行时，也能验证界面能启动、导航与空态渲染。
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:1420",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev:e2e",
    url: "http://localhost:1420",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});

