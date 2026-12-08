// 启动浏览器模式的 Vite 开发服务器：把 Tauri 桥接替换成测试替身，
// 供 Playwright 冒烟使用。用 Node 设置环境变量，避免 Windows/POSIX 语法差异。
process.env.VITE_E2E = "1";
const { createServer } = await import("vite");
const server = await createServer();
await server.listen();
server.printUrls();
