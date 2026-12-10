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
- **灵动岛**：贴顶银白细条，有未完成速记时变色；展开为速记面板，勾选后立即删除对应速记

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
│  ├─ src/                   # React 工作台、灵动岛、样式
│  ├─ src-tauri/src/         # Rust 后端（模块见下表）
│  ├─ src-tauri/tests/       # 后端集成测试
│  └─ e2e/                   # Playwright 浏览器冒烟
├─ mobile-app/               # Android 手机端（Expo Router + React Native）
├─ scripts/                  # 版本同步、Android 打包
├─ docs/                     # 设计、协议、历史文档与截图
└─ benchmarks/               # 契约开销基准
```

### 后端模块地图

| 模块 | 职责 |
|---|---|
| `lib.rs` | Tauri 启动、托盘、全局快捷键、插件注册、命令注册表 |
| `commands/` | 前端 `invoke` 命令层：项目、待办、注入、设置、手机配对、组件窗口 |
| `sessions.rs` | Claude/Codex 等原生会话扫描与 Token 归属 |
| `usage.rs` | 网关与原生用量的聚合、按 cwd 最长路径归属 |
| `gateway.rs` / `gateway_hijack.rs` | 本地计量网关与各客户端 Base URL 接管 |
| `companion.rs` | 手机端 HTTP 服务：签名认证、AES-GCM、长轮询事件、配对与吊销 |
| `relay.rs` | 反向 SSH 中继，让手机在异地也能连回桌面 |
| `ledger.rs` | 账本读写、配置、备份与 Git 同步 |
| `projects.rs` | 项目登记、路径归一、Git 仓库映射 |
| `todos.rs` | 待办、依赖图、执行锁、启动/终止进程树 |
| `injector.rs` | 按 Agent 真实注入面写入人设/记忆/技能，写前快照 |
| `personas.rs` / `task_personas.rs` / `skills.rs` | 人设、任务人设与技能库 |
| `detection.rs` | 扫描注册表/开始菜单/进程识别已安装 Agent |
| `assistant.rs` | 侧边栏助手状态与建议动作 |
| `attachments.rs` | 速记附件与本地资源协议 |
| `security.rs` / `permissions.rs` | 密钥脱敏、提交守卫与能力授权 |
| `platform.rs` | 平台差异封装（当前交付以 Windows 为准） |
| `ops.rs` | 崩溃日志、诊断包、更新检查与自动安装 |
| `history.rs` | 上下文快照与回滚 |
| `github.rs` / `git_guard.rs` | GitHub 同步与提交守卫安装 |
| `watcher.rs` / `workspace_watcher.rs` | 会话与工作区变更监听 |

### 前端结构

| 路径 | 职责 |
|---|---|
| `src/App.tsx` | 路由、侧边栏、全局状态 |
| `src/Widget.tsx` | 灵动岛：贴顶细条 + 速记面板 |
| `src/pages/` | 概览、项目、待办、用量、人设、技能、设置等页面 |
| `src/components/` | 对话框、契约弹窗、编辑器等通用组件 |
| `src/lib/api.ts` | 所有 `invoke` 命令的类型化封装 |
| `src/styles.css` | 设计令牌与全局样式（含唯一一套灵动岛样式） |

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

> 当前只交付 **Windows x64**。Linux/macOS 的代码路径仍保留在 `platform.rs`，但不再构建、不提供安装包，也不承诺可用性。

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
cd src-tauri && cargo test --lib     # Rust 单元测试

cd mobile-app && npx tsc --noEmit    # 手机端类型检查
```

平台差异统一收在 [`src/platform.rs`](agent-workbench/src-tauri/src/platform.rs)：隐藏控制台窗口、结束进程树、打开终端、移入回收站、开机自启、剪贴板。业务代码不再直接调用 `taskkill` / `powershell` / `creation_flags`。

### 自动更新

- 设置 → 关于 →「检查应用更新」读取公开 Release；发现新版本后可直接「下载并安装」。
- 安装包下载到临时目录，先与 Release 附带的 `latest.json` 做 SHA-256 比对，校验通过才执行静默安装。
- 安装由临时批处理接手：等待主进程退出 → `安装包 /S` → 重新启动 `%LOCALAPPDATA%\Log Trace\Log Trace.exe`。
- Release 同时上传 `latest.json` 与 `SHA256SUMS.txt`，便于手动核对。

### 远程访问：自建 SSH 中继与共享服务器

手机不必和电脑在同一 Wi-Fi。桌面端内置反向 SSH 中继：电脑主动连到你控制的服务器，把本机 companion 端口映射到服务器的回环端口，电脑和路由器都不需要开放入站端口。

官方构建还提供一个 **「官方中继」一键开关**：不需要填写任何服务器信息。地址、端口、CA 与注册令牌只在构建时注入，公开仓库不保存；每个安装会生成独立 SSH 密钥，服务器只允许该密钥监听分配给它的回环端口。自建中继始终可用，配置方式见下。

**方式一：自建 SSH 中继（推荐）**

1. 准备一台有公网 IP 的 Linux 服务器，启用 sshd，并创建受限用户（例如 `lt-relay`）。
2. 为该用户生成专用密钥，把私钥路径填到「设置 → 手机配对 → 公网中转」；不要复用个人主密钥。
3. 填写服务器地址、SSH 用户名与唯一的远程端口（每个用户不同），保存并连接。
4. 用 nginx / Caddy 把 `https://relay.example.com` 反代到 `127.0.0.1:<远程端口>`，并配置 TLS。
5. 把公开地址填入「中继公网地址」；二维码会同时包含局域网、Mesh（Tailscale / WireGuard）与中继地址，手机按顺序自动尝试。

**方式二：开发者共享服务器**

同一台服务器可以服务多个用户：每个桌面分配唯一远程端口，用子域名或独立端口对外提供 HTTPS。若使用路径前缀（如 `/d/you`），反向代理必须把前缀重写掉，让 companion 看到的仍是 `/companion/...`，否则请求签名会不匹配。

- **隐私**：请求由设备密钥签名，响应 AES-256-GCM 加密，只有手机和桌面能解密；中继只能看到设备 id、时间和包大小。
- **安全**：每台手机独立 32 字节密钥，30 天滑动过期，单设备在线，桌面可随时吊销；服务器不保存任何账本数据，也不要让中继进程接触 `~/.agent-ledger`。
- **负载**：每个桌面只维持一条 SSH 长连接；手机长轮询最多占用 8 个等待名额，普通请求并发上限 48，单次等待 10 秒后自动重挂，断线按 2s→30s 退避。
- **服务器建议**：sshd 允许端口转发、仅密钥登录、按用户限制端口；前置 nginx/Caddy 终止 TLS，可选 fail2ban。

**守卫生效**：单次提交超过 400 行或 100 个文件会被 `.git/hooks/pre-commit` 阻断；依赖锁文件（`package-lock.json`、`Cargo.lock` 等）不计入该阈值，但仍会参与密钥扫描。

GitHub Actions：

- `ci.yml`：main / PR 上跑桌面构建、前端单元测试、Playwright 冒烟、Rust 测试与手机端类型检查
- `release.yml`：推送 `v*` 标签自动构建 Windows 安装包与 Android APK，上传到 Release

## 已知限制

- 当前仅支持 **Windows 10/11 x64**；Linux/macOS 已暂停构建与发布，源码中的相关分支未经验证
- 安装包与 APK 尚未做发布者代码签名，Windows SmartScreen 可能提示「未知发布者」
- 手机端目前仅提供 arm64 APK；同一时间只允许一台手机在线，新设备首次认证会让旧设备下线，需要重新扫码
- Trae 等纯云端会话没有本地 Token 日志，只能统计账本时长，不会伪造 Token
- 只能计量支持自定义 Base URL 的客户端
- 依赖图只做「谁阻塞谁」的调度，不做跨 Agent 的自动冲突合并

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
| P2 | 正式发布工程（签名、自动更新、备份恢复） | ✅ 静默更新 + SHA-256 校验，代码签名待补 |
| P2 | 本地崩溃日志、诊断包与 Issue 反馈 | ✅ 崩溃/前端错误落盘、诊断包导出、Issue 模板 |
| P2 | 跨平台抽象层（Windows / macOS / Linux） | ⏸ 当前只交付 Windows，其余平台暂停 |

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
