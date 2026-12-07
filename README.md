# Log Trace

本地优先的 **Agent 记账与项目工作台**：把 Claude Code、Codex、OpenCode、Copilot、Trae、WorkBuddy、豆包等 Agent 的任务、Token、耗时和上下文统一记录在本机，并提供桌面工作台、灵动岛记事板与 Android 手机端。

- 账本只写本地 `~/.agent-ledger/`，不上传对话内容
- 网关只负责转发与计量，不落盘请求体
- 手机配对使用独立设备密钥 + HMAC-SHA256 签名 + AES-256-GCM 加密

## 下载

到 [Releases](https://github.com/lertone/logtrace/releases) 下载对应安装包：

| 平台 | 文件 |
|---|---|
| Windows 10/11 x64 | `LogTrace-<版本>-x64-setup.exe` |
| Android arm64 | `LogTrace-<版本>-arm64.apk` |

> Windows 安装包未做代码签名，SmartScreen 可能提示「未知发布者」；APK 使用测试签名，安装时需允许「未知来源」。

## 功能

- **Agent 自动识别**：扫描注册表、开始菜单、安装目录与运行进程，不依赖固定名单
- **项目账本**：按项目记录变更、版本、待办与 Token，支持 Git 映射
- **用量统计**：网关调用 + Claude/Codex/Copilot/WorkBuddy 等原生会话日志，区分「网关 / 原生」，按 cwd 最长路径归属
- **执行与复盘**：待办交给项目指定 Agent 启动，回写完成状态；支持 CLI 与 GUI Agent
- **人设 / 记忆 / 技能**：按各 Agent 真实注入面写入（`AGENTS.md`、`SOUL.md`、rules 等）
- **手机端**：扫码配对、概览、项目、待办启停、通知、速记与主屏小组件
- **灵动岛**：桌面顶部纯色胶囊，全局速记记事板，可勾选完成

## 仓库结构

```
.
├─ agent-workbench/          # 桌面端（Tauri 2 + Rust + React/Vite）
│  ├─ src/                   # 前端页面、灵动岛、样式
│  └─ src-tauri/             # Rust 后端、网关、会话扫描、手机 companion
├─ mobile-app/               # Android 手机端（Expo Router + React Native）
├─ scripts/                  # 版本同步、Android 构建脚本
├─ docs/                     # 设计、协议与历史文档
├─ ledger/                   # 账本示例与工具
└─ benchmarks/               # 契约开销基准
```

## 普通用户

1. 打开 [Releases](https://github.com/lertone/logtrace/releases) 下载 `LogTrace-<版本>-x64-setup.exe`
2. 安装并启动，主窗口「项目与注入」中登记项目目录
3. 手机端安装 APK 后扫描桌面「设置 → 手机配对」的二维码

运行时数据默认位于：

- 账本：`~/.agent-ledger/ledger.jsonl`
- 附件：`~/.agent-ledger/attachments/`
- 配置：`~/.agent-ledger/config.json`
- 网关计量：`~/.agent-ledger/llm-calls.jsonl`

## 开发者构建

依赖：

- Node.js 20+
- Rust stable（MSVC toolchain）
- Visual Studio Build Tools（C++ 桌面开发）
- Windows 10/11 + WebView2 Runtime

### 桌面端

```bash
cd agent-workbench
npm install
npm run tauri dev      # 开发
npm run tauri build    # 生成 NSIS 安装包
```

安装包输出：`agent-workbench/src-tauri/target/release/bundle/nsis/`。

> 若把 `CARGO_TARGET_DIR` 指到其他目录，产物也会跟随该目录。

### Android

```bash
cd mobile-app
npm install
npm run apk
```

APK 输出：`mobile-app/dist/LogTrace-<版本>-arm64.apk`。构建脚本会把工程复制到无空格短路径（默认 `C:\lt-mobile`，可用 `LT_MOBILE_STAGE` 覆盖）再执行 Gradle。

### 版本号

```bash
node scripts/sync-version.mjs 0.7.7
```

一次同步桌面 `package.json`、`tauri.conf.json`、`Cargo.toml` 与手机 `package.json`、`app.json`（含 Android `versionCode`）。

## 数据与安全

- 网关与中转服务器只转发请求，不记录对话内容，不写请求体临时文件
- 手机配对：每台设备独立 32 字节密钥，HKDF 派生，HMAC-SHA256 签名，AES-256-GCM 加密，时间戳 + nonce 防重放
- GitHub Token、模型 API Key 存 Windows 凭据管理器，不写明文配置
- 人设 / 技能 / 契约写入前自动把 `sk-`、`ghp_`、`github_pat_` 等密钥替换为 `[REDACTED]`

安全问题请勿公开提交 Issue，见 [SECURITY.md](SECURITY.md)。

## 已知限制

- 仅支持 **Windows x64** 桌面端；macOS / Linux 暂未适配
- 安装包与应用尚未代码签名
- 手机端目前仅提供 arm64 APK
- Trae 等纯云端会话没有本地 Token 日志，只能统计账本时长，不会伪造 Token
- 只能计量支持自定义 Base URL 的客户端

## 路线图

| 优先级 | 方向 | 目标 |
|---|---|---|
| P0 | Agent 进程生命周期 | 启动、暂停、终止、回收进程树 |
| P0 | 统一权限引擎 | Read / Manage / Execute / Git 后端强制执行 |
| P0 | 安全文档与协议测试 | 文档与真实加密协议一致，补协议级测试 |
| P1 | 多 Agent 调度 | 任务依赖、文件锁、冲突检测、失败恢复 |
| P1 | 上下文版本管理 | Memory、Skill、人设可追踪、可回滚 |
| P1 | 手机实时同步 | 实时状态、断线重连、操作结果确认 |
| P2 | 正式发布工程 | 代码签名、自动更新、备份恢复 |

## 许可证

[MIT](LICENSE)
