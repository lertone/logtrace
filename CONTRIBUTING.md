# 贡献指南

感谢你愿意改进 Log Trace。这个项目同时包含 Windows 桌面端（Tauri + Rust + React）和 Android 手机端（Expo + React Native），提交前请确认改动范围。

## 开发环境

- Windows 10/11
- Node.js 20+
- Rust stable
- Android 开发：JDK 17 + Android SDK；只在改手机端时需要

## 本地运行

### 桌面端

```bash
npm install
npm run tauri dev
```

只跑前端界面：

```bash
npm run dev
```

### 手机端

```bash
cd mobile-app
npm install
npx expo start
```

## 提交前检查

- 桌面端：`npx tsc --noEmit`、`cargo test`（在 `src-tauri/` 下）、`npm run build`。
- 手机端：`cd mobile-app && npx tsc --noEmit`。
- 不要提交 `node_modules/`、`dist/`、`src-tauri/target/`、`mobile-app/android/` 等生成物。
- 不要提交任何 token、API Key、私钥、真实服务器地址或本机绝对路径。
- 手机端的 `mobile-app/certs/logtrace-ca.crt` 与 `withLogTracePinning.js` 是模板；提交前确认没有把个人服务器信息带进来。

## 代码风格

- Rust：`cargo fmt`，保持现有的错误信息风格（中文、可操作）。
- TypeScript / React：沿用现有组件和 `styles-*.css`，不要引入新的 UI 框架。
- 提交信息使用 conventional commits：`feat: ...`、`fix: ...`、`docs: ...`、`refactor: ...`。

## Pull Request

请在 PR 描述中写清：

1. 改了什么、为什么改。
2. 影响的平台（桌面 / 手机 / 中转服务器）。
3. 验证方式（命令、真机型号、截图）。
4. 是否涉及数据结构、账本格式或兼容性变化。

## 安全问题

不要公开提交包含密钥、私有路径或可被利用细节的 Issue；请按 [SECURITY.md](SECURITY.md) 私下报告。
