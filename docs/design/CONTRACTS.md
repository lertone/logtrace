# 契约与版本

## 记账契约（agent-ledger contract）

当前版本：**v6**。

- 标记：`<!-- agent-ledger:contract v6 -->`
- 内容：写入 AGENTS.md / CLAUDE.md 等指令文件的契约段落
- 注入：只在用户于登记界面显式勾选、手动注入或启动时写入

> 0.14.0 及以前 README 写的是 v5，实际注入是 v6（B10）。0.14.1 已统一为 v6。

## 快照版本

`/companion/v1/snapshot` 返回分区快照，`x-lt-snap-ver` 用于条件请求（命中返回 204）。
`/companion/v1/usage` 用 `x-lt-usage-ver`。

## 接口契约

- 桌面端 Tauri 命令与手机端 companion HTTP 接口都在 `lib.rs` / `companion.rs` 里注册
- 新增接口时同步更新：
  - `agent-workbench/src-tauri/src/lib.rs` 的 `generate_handler`
  - `mobile-app/src/lib/api.ts`
  - 本目录下对应的模块设计文档

## 版本号

- 应用版本：`node scripts/sync-version.mjs X.Y.Z` 同步到 `package.json` / `Cargo.toml` / `tauri.conf.json` / `mobile-app/app.json` / `mobile-app/package.json`
- 发布：桌面 NSIS + MSI（注入 `LOGTRACE_RELAY_BASE` / CA），APK（注入 `LOGTRACE_RELAY_HOST` / `PIN` / `CA_B64`）

## 安全文档

`SECURITY.md` 的版本号随发布更新，当前维护 0.14.x。
