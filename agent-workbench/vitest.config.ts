import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Unit tests run against jsdom. Tauri bridges are stubbed in src/test/setup.ts,
// so no native runtime is required.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
});
