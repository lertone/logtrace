# Log Trace

![Log Trace banner](docs/assets/banner.svg)

**本地优先的 Agent 记账与项目工作台**：把 Claude Code、Codex、OpenCode、Copilot、Trae、WorkBuddy、豆包等 Agent 的任务、Token、耗时和上下文统一记录在本机，并提供桌面工作台、灵动岛记事板与 Android 手机端。

[![Release](https://img.shields.io/github/v/release/lertone/logtrace?style=flat-square&label=release)](https://github.com/lertone/logtrace/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/lertone/logtrace/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/lertone/logtrace/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/lertone/logtrace?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6?style=flat-square)](#已知限制)
[![Android](https://img.shields.io/badge/android-arm64-3DDC84?style=flat-square)](#下载)
[![Downloads](https://img.shields.io/github/downloads/lertone/logtrace/total?style=flat-square)](https://github.com/lertone/logtrace/releases)
[![Last commit](https://img.shields.io/github/last-commit/lertone/logtrace/main?style=flat-square)](https://github.com/lertone/logtrace/commits/main)

## 下载

到 [Releases](https://github.com/lertone/logtrace/releases) 下载对应安装包：

| 平台 | 文件 |
|---|---|
| Windows 10/11 x64 | `LogTrace-<版本>-x64-setup.exe` |
| Android arm64 | `LogTrace-<版本>-arm64.apk` |

> Windows 安装包未做代码签名，SmartScreen 可能提示「未知发布者」；APK 使用测试签名，安装时需允许「未知来源」。每个 Release 附带 `SHA256SUMS.txt`。

## 界面预览

| 桌面工作台 | Android 概览 |
|---|---|
| ![Desktop](docs/assets/desktop.png) | ![Android](docs/assets/mobile.png) |

## 功能

- **Agent 自动识别**：扫描注册表、开始菜单、安装目录与运行进程，不依赖固定名单
- **项目账本**：按项目记录变更、版本、待办与 Token，支持 Git 映射
- **用量统计**：网关调用 + Claude/Codex/Copilot/WorkBuddy 等原生会话日志，区分「网关 / 原生」，按 cwd 最长路径归属
- **执行与复盘**：待办交给项目指定 Agent 启动，支持 CLI / GUI；CLI 进程可被真正终止
- **人设 / 记忆 / 技能**：按各 Agent 真实注入面写入（`AGENTS.md`、`SOUL.md`、rules 等），改写前自动快照、可回滚
- **手机端**：扫码配对、概览、项目、待办启停、通知、速记与主屏小组件
- **灵动岛**：桌面顶部纯色胶囊，全局速记记事板，可勾选完成

## 架构

```mermaid
flowchart LR
  subgraph Desktop["桌面端 · Tauri 2"]
    UI["React 工作台 / 灵动岛"]
    Core["Rust 核心"]
    Ledger[("账本 ledger.jsonl")]
    GW["本地网关 :8787"]
    CP["companion :8792"]
  end

  Agents["Claude Code / Codex / OpenCode / Copilot"]
  Phone["Android App / 主屏小组件"]

  UI -->|invoke 命令| Core
  Core --> Ledger
  Agents -->|Base URL| GW
  GW -->|计量| Ledger
  GW -->|转发| Upstream["Provider 上游"]
  Phone <-->|签名 + AES-GCM| CP
  CP --> Core
```

- **桌面**：`agent-workbench/`（Tauri 2 + Rust + React/Vite）
- **手机**：`mobile-app/`（Expo Router + React Native）
- **账本**：`~/.agent-ledger/ledger.jsonl`，Append-only JSONL
- **网关**：只转发与计量，不记录对话正文

## 仓库结构

```
.
├─ agent-workbench/          # 桌面端（Tauri 2 + Rust + React/Vite）
│  ├─ src/                   # 页面、灵动岛、样式
│  └─ src-tauri/             # Rust 后端、网关、会话扫描、companion
├─ mobile-app/               # Android 手机端（Expo Router + React Native）
├─ scripts/                  # 版本同步、Android 构建
├─ docs/                     # 设计、协议、历史文档与截图
├─ ledger/                   # 账本示例与工具
└─ benchmarks/               # 契约开销基准
```

## 快速开始

### 普通用户

1. 打开 [Releases](https://github.com/lertone/logtrace/releases) 下载 `LogTrace-<版本>-x64-setup.exe`
2. 安装并启动，在「项目与注入」中登记项目目录
3. 手机安装 APK 后扫描桌面「设置 → 手机配对」的二维码

运行时数据：

| 文件 | 内容 |
|---|---|
| `~/.agent-ledger/ledger.jsonl` | 项目账本（追加写） |
| `~/.agent-ledger/todos.json` | 待办状态 |
| `~/.agent-ledger/config.json` | 应用配置 |
| `~/.agent-ledger/llm-calls.jsonl` | 网关逐请求计量 |
| `~/.agent-ledger/backups/` | 人设/技能/账本自动快照 |
| `~/.agent-ledger/locks/` | 项目执行锁 |
| `~/.agent-ledger/permissions.json` | 权限策略 |

### 开发者

依赖：Node.js 20+、Rust stable（MSVC）、Visual Studio Build Tools（C++）、WebView2。

```bash
# 桌面端
cd agent-workbench
npm install
npm run tauri dev
npm run tauri build   # NSIS 安装包

# 手机端
cd mobile-app
npm install
npm run apk           # 输出 dist/LogTrace-<版本>-arm64.apk
```

版本号一次同步：

```bash
node scripts/sync-version.mjs 0.7.7
```

## 权限引擎

所有能力在后端强制执行，UI 只是开关。默认全部开启；关闭后对应入口会返回明确错误，而不是静默绕过。

| 能力 | 覆盖范围 | 默认 |
|---|---|---|
| `read` | 项目文件检索 | 开 |
| `manage` | 登记/移除项目、注入契约、删除账本、还原上下文 | 开 |
| `execute` | 启动待办、系统终端、手机远程执行 | 开 |
| `git` | 提交、推送（仍需工作台受控推送） | 开 |

策略文件：`~/.agent-ledger/permissions.json`。修改后立即生效。

## 进程生命周期与并发

- CLI 待办通过 PowerShell 包装器 `Start-Process` 启动，记录真实 PID 到 `~/.agent-ledger/scripts/todo-<id>.pid`
- 停止命令用 `taskkill /PID <pid> /T /F` 回收整棵进程树，并标记待办失败
- 每个项目写入 `~/.agent-ledger/locks/<project-id>.lock`，同一项目同时只允许一个待办运行；崩溃遗留锁在 12 小时后视为过期
- Agent 自然退出时删除 PID 与项目锁；强制终止同样清理

> 暂停/恢复进程尚未实现（需要 Windows 挂起 API 与 TUI 兼容性验证），当前提供的是可验证的启动与终止闭环。

## 上下文版本

改写 `AGENTS.md`、`SOUL.md`、rules 等人设文件前，旧内容会复制到 `~/.agent-ledger/backups/`，并写入 `.meta.json` 记录原始路径。

- `list_history`：列出可还原快照
- `restore_history(name)`：还原前先备份当前文件，因此还原本身也可撤销

## 安全模型

- **本地优先**：账本、附件、配置默认只写本机，不做云端同步。
- **网关不落盘内容**：只转发并计量，不记录正文、不写请求体临时文件。
- **凭据**：GitHub Token 与模型 API Key 存 Windows 凭据管理器，不写明文配置。
- **注入脱敏**：写入前把 `sk-`、`ghp_`、`github_pat_` 等替换为 `[REDACTED]`。
- **手机配对**：每台设备独立 32 字节密钥；HKDF-SHA256 派生；请求签名 `HMAC-SHA256(method\npath\nts\nnonce\nsha256(body))`；响应 AES-256-GCM；校验时间戳窗口与 nonce 防重放，并限制请求体大小与失败次数。

协议级测试位于 `src-tauri/src/companion.rs`，包含跨语言固定向量、篡改 body/path/nonce 拒绝、请求/响应密钥域隔离。详见 [SECURITY.md](SECURITY.md)。

## 开发与测试

```bash
cd agent-workbench
npm run build                        # 前端类型检查 + 构建
npm test                             # Vitest 单元测试（格式化/组件）
npm run e2e                          # Playwright 浏览器模式冒烟
cd src-tauri && cargo test --lib     # 52 项 Rust 测试

cd mobile-app && npx tsc --noEmit    # 手机端类型检查
```

Linux 构建需要系统依赖（Ubuntu）：

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libdbus-1-dev patchelf
cd agent-workbench/src-tauri && cargo check --lib
```

平台差异统一收在 [`src/platform.rs`](agent-workbench/src-tauri/src/platform.rs)：隐藏控制台窗口、结束进程树、打开终端、移入回收站、开机自启、POSIX 任务脚本、剪贴板。业务代码不再直接调用 `taskkill` / `powershell` / `creation_flags`。

**守卫生效**：单次提交超过 400 行或 100 个文件会被 `.git/hooks/pre-commit` 阻断；依赖锁文件（`package-lock.json`、`Cargo.lock` 等）不计入该阈值，但仍会参与密钥扫描。

GitHub Actions：

- `ci.yml`：main / PR 上跑桌面构建、前端单元测试、Playwright 冒烟、Rust 测试与手机端类型检查
- `release.yml`：推送 `v*` 标签自动构建 Windows 安装包与 Android APK，上传到 Release

## 已知限制

- 桌面端已在 **Windows x64** 完成构建与真机验收；Linux 已通过平台抽象层与 CI 编译检查；macOS 代码路径已实现，但本仓库的 CI 暂时无法申请 macOS 运行器，需要本地 Mac 验证
- 安装包与 APK 尚未做发布者代码签名（macOS 需要 Apple 公证，Linux 建议提供 AppImage + deb）
- 手机端目前仅提供 arm64 APK
- Trae 等纯云端会话没有本地 Token 日志，只能统计账本时长，不会伪造 Token
- 只能计量支持自定义 Base URL 的客户端
- 依赖图只做「谁阻塞谁」的调度，不做跨 Agent 的自动冲突合并
- 自动更新目前只检查公开仓库 Release 并打开下载页，安装包尚未做签名校验与静默升级

## 路线图

| 优先级 | 方向 | 状态 |
|---|---|---|
| P0 | Agent 进程生命周期（启动/终止/回收进程树） | ✅ 启动 + 进程树终止 |
| P0 | 统一权限引擎（Read/Manage/Execute/Git） | ✅ 后端强制执行 |
| P0 | 安全文档与协议测试 | ✅ 固定向量 + 篡改/重放测试 |
| P1 | 项目执行锁与并发保护 | ✅ 单项目单运行 |
| P1 | 上下文版本管理（快照/回滚） | ✅ 人设/技能快照与还原 |
| P1 | 多 Agent 调度（依赖图、冲突检测、失败恢复） | ✅ 依赖校验 + 阻塞/就绪 + 失败重试 |
| P1 | 手机实时同步（SSE/重连/确认） | ✅ 事件长轮询 + 指数退避重连 |
| P2 | 正式发布工程（签名、自动更新、备份恢复） | 🚧 Release 与更新检查已自动化，签名待补 |
| P2 | 本地崩溃日志、诊断包与 Issue 反馈 | ✅ 崩溃/前端错误落盘、诊断包导出、Issue 模板 |
| P2 | 跨平台抽象层（Windows / macOS / Linux） | ✅ 平台层 + Linux CI 编译检查，macOS 本地验证与签名待补 |

## 反馈与诊断

- **Bug**：用 [Bug 模板](https://github.com/lertone/logtrace/issues/new?template=bug_report.yml) 提交，附上版本、系统与复现步骤。
- **功能建议**：用 [Feature 模板](https://github.com/lertone/logtrace/issues/new?template=feature_request.yml)。
- **应用内导出**：设置 → 关于 → 「导出诊断包」生成 Markdown 摘要（版本、系统、配置开关、数据规模、最近崩溃/前端错误），不含 Token、密钥或账本正文。
- **崩溃与前端错误**：写入本机 `~/.agent-ledger/logs/crash.log` 与 `frontend-errors.log`，不会自动上传。
- **安全漏洞**：按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提交。

## 贡献

欢迎 Issue 与 PR。提交前请确保 `cargo test --lib`、`npm test`、`npm run e2e` 与 `npx tsc --noEmit` 通过；不要提交 `~/.agent-ledger` 下的真实数据或任何密钥。

## 许可证

[MIT](LICENSE)
