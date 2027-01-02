# Log Trace

![Log Trace banner](docs/assets/banner.svg)

**本地优先的 Agent 账本与治理层（记账 · 契约 · 派单 · 守卫）**：在 Claude Code、Codex、OpenCode、GitHub Copilot 等 CLI 与 Trae、Qoder、CodeBuddy、豆包、WorkBuddy 等桌面 Agent 之上，把项目进度、待办契约、Token/耗时/成本、人设记忆与技能统一记账在本机；不替代 IDE / 终端，不做云端同步。并提供桌面工作台、贴顶灵动岛记事板与 Android 手机端。

[![Release](https://img.shields.io/github/v/release/lertone/logtrace?style=flat-square&label=release)](https://github.com/lertone/logtrace/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/lertone/logtrace/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/lertone/logtrace/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/lertone/logtrace?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6?style=flat-square)](#已知限制)
[![Android](https://img.shields.io/badge/android-arm64-3DDC84?style=flat-square)](#下载)
[![Downloads](https://img.shields.io/github/downloads/lertone/logtrace/total?style=flat-square)](https://github.com/lertone/logtrace/releases)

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
- **项目账本**：按项目记录变更、版本、待办与 Token，支持 Git 映射与提交历史导入
- **用量统计**：统一账本汇总本地 CLI 日志实测（Claude / Codex / Copilot / OpenCode / WorkBuddy 等，以及 Qwen Code `token-usage`、Kimi Code `wire.jsonl`、CodeBuddy Code `rawUsage`、Qoder CLI、Trae CLI rollout 的逐次调用）、**对话页里 CLI 上报的实测用量**（豆包 / MiniMax / iFlow / Gemini / Cursor 等其余对话 CLI）、网关实测与文本粗估；项目消耗与 Agent 会话消耗都计入总量，按 Agent / 模型 / 项目 / 会话 / 日期摊开，模型行带小折线、可展开全屏折线统计图（7 / 30 / 60 天）
- **执行与派单**：待办交给项目指定 Agent 启动，支持 CLI 与 GUI；CLI 进程可被真正终止；GUI/IDE 派单先用 UI Automation，读不到输入框或失败时自动走视觉定位（截图 → 模型定位输入框/发送按钮 → 点击粘贴 → 视觉复核 → Enter/发送），并回报真实阶段
- **Agent 工作台**：把 CLI 会话收在一处，支持续聊、流式输出、Markdown、工具步骤折叠、Token 与费用、附件发送；文件与路径单击直接打开，产物可一键下载到手机；Agent 检测页点击会话直接跳转工作台
- **跨端对话**：手机和电脑共用同一条会话，任一端发起，另一端都能拉到同一份完整事件流并看到「思考中」和实时正文；结束后都回读 Agent 自己的会话文件，关闭面板不会中断回复；手机端模型 / 思考强度 / 权限模式等参数乐观更新 + 本地缓存，切换立即生效，输入草稿与附件按会话保留
- **常驻会话进程**：支持 Claude Code、Codex、OpenCode、GitHub Copilot、Gemini CLI、Qwen Code、Cursor CLI、Kimi Code CLI、iFlow CLI、豆包、MiniMax Code、Qoder CLI、CodeBuddy Code、Trae CLI、Cline、Kilo Code、Auggie、Goose、OpenHands 等 CLI，同一会话复用同一个进程；空闲 15 分钟自动回收；装在用户目录但不在 PATH 的 CLI（如 Trae CLI）也能识别与启动
- **人设 / 记忆 / 技能**：按各 Agent 真实注入面写入（`AGENTS.md`、`QWEN.md`、`IFLOW.md`、`SOUL.md`、rules 等），覆盖全部可对话 CLI（含 Qwen Code / Kimi Code / Trae CLI / CodeBuddy Code / Qoder CLI / iFlow 等），改写前自动快照、可回滚；技能目录支持模板/示例附件，Agent 按索引里的路径读取
- **退出与后台任务**：托盘「退出 Log Trace」在没有运行中的 Agent 时立即完全退出并停止手机伴侣与中继；有 Agent 正在回复时会在后台等它们跑完再退出，期间重新打开窗口会恢复服务并取消挂起退出
- **离线备忘录**：手机没网时照样记速记和待办，联网后按队列补齐；主屏小组件可拉高显示全部速记
- **手机端**：扫码配对、概览、项目、待办启停、通知、速记、会话续聊与主屏小组件；对话页参数行「全屏」开关一键隐藏 / 恢复底部导航栏，正文全文直出不再折叠，标签页与左右滑屏实时同步，右侧「项目与对话」抽屉每行直接改名 / 删除，已打开标签与消息本地缓存不再先闪落地页，用量页按模型带折线图与全屏折线统计
- **手机端流畅度**：状态细粒度订阅 + 快照分区版本复用（未变化的分区不重算、不重绘），项目 / 待办 / 账本 / 用量 / 抽屉长列表虚拟化，导航树稳定化；快照与用量账本走版本号条件请求（没变化只传几十字节版本号或 204），局域网可用时优先直连电脑、失败自动冷却切中继
- **灵动岛**：贴顶银白细条，有未完成速记时变色；下拉展开为速记面板，勾选后完成
- **全局搜索**：电脑端顶栏与手机端搜索页检索项目、待办、账本与所有 Agent 对话正文

## 定位与边界（不是另一个 Agent IDE）

Log Trace 不替代 IDE / 终端，也不做 Orca 这类「Agent IDE」式全家桶；它是在**已有工具之上**的本地记账与治理层：

- **做**：本地只追加账本、待办与契约回写、跨工具 Token/耗时/成本核算、跨 GUI IDE/桌面 Agent 的自动派单、人设/记忆/技能注入与回滚、密钥扫描 / Git 守卫 / diff 预算 / 受控 push；
- **不做**（交给 IDE、终端，或 Orca 这类重型工作台）：编辑器、终端、内置浏览器、worktree 编排、云 VM、插件市场、Slack / Linear / GitHub 机器人连接器；
- **适用**：同时使用多家 Agent/IDE、需要看清每个项目花了多少 Token/时间、需要待办能被自动派回原工具并留痕的个人开发者与学生。

> 与 [Orca](https://github.com/stablyai/orca) 等开源 Agent 工作台的差异调研见 [docs/research/orca-research-2026-12-21.md](docs/research/orca-research-2026-12-21.md)。

## 契约版本

当前记账契约为 **v6**。Log Trace 只在项目登记（且用户在登记界面显式勾选）、手动注入或启动时写入契约段落，内容以 `<!-- agent-ledger:contract v6 -->` 标记；Agent 完成后只需在项目根目录写 `.logtrace/todo-<id>.json`，由 Log Trace 合并为 `todo_update`。

## 架构

```mermaid
flowchart LR
  subgraph Desktop["桌面端 · Tauri 2"]
    UI["React 工作台 / 灵动岛"]
    Core["Rust 核心"]
    Ledger[("账本 ledger.jsonl")]
    GW["本地网关 :8787"]
    CP["companion :8789+"]
  end

  Agents["Claude Code / Codex / OpenCode / Copilot"]
  IDEs["Trae / Qoder / CodeBuddy / 豆包"]
  Phone["Android App / 主屏小组件"]

  UI -->|invoke 命令| Core
  Core --> Ledger
  Agents -->|Base URL| GW
  GW -->|计量| Ledger
  GW -->|转发| Upstream["Provider 上游"]
  Core -->|UI Automation 派单| IDEs
  Phone <-->|签名 + AES-GCM| CP
  CP --> Core
```

- **桌面**：`agent-workbench/`（Tauri 2 + Rust + React 19/Vite）
- **手机**：`mobile-app/`（Expo Router + React Native，当前只发布 arm64）
- **账本**：`~/.agent-ledger/ledger.jsonl`，append-only JSONL，只记待办/速记/事件，不存对话正文
- **网关**：`127.0.0.1:8787`，只转发与计量
- **手机通道**：companion 默认 `8789`，被占用时自动顺延（`config.json` 里的实际端口为准）

## 仓库结构

```
.
├─ agent-workbench/          # 桌面端（Tauri 2 + Rust + React/Vite）
│  ├─ src/                   # React 工作台、灵动岛、样式
│  ├─ src-tauri/src/         # Rust 后端（模块见下表）
│  ├─ src-tauri/src/sessions/# 各家 CLI 会话扫描与历史解析
│  └─ e2e/                   # Playwright 浏览器冒烟
├─ mobile-app/               # Android 手机端（Expo Router + React Native）
├─ website/                  # 产品落地页（单文件 HTML）
├─ scripts/                  # 版本同步、Android 打包
├─ docs/                     # 设计、审计、参赛文档与截图
├─ benchmarks/               # 契约开销 A/B 基准
└─ ledger/                   # 本机账本同步样例
```

### 后端模块地图

| 模块 | 职责 |
|---|---|
| `lib.rs` | Tauri 启动、托盘、全局快捷键、插件注册、命令注册表 |
| `commands/` | 前端 `invoke` 命令层：项目、待办、注入、设置、手机配对、组件窗口 |
| `sessions/` | Claude/Codex/Copilot/OpenCode 会话扫描、Token 归属与历史解析（长文件从尾部读） |
| `usage.rs` | 网关与原生用量聚合、按 cwd 最长路径归属 |
| `gateway.rs` / `gateway_hijack.rs` | 本地计量网关与各客户端 Base URL 接管 |
| `companion.rs` | 手机端 HTTP 服务：签名认证、AES-GCM、长轮询事件、配对与吊销 |
| `relay.rs` | 反向 SSH 中继，让手机在异地也能连回桌面 |
| `ledger.rs` | 账本读写、配置、备份与 Git 同步（带 mtime 缓存） |
| `projects.rs` | 项目登记、路径归一、Git 映射、容器目录探测缓存 |
| `todos.rs` | 待办、依赖图、派单阶段、执行锁、启动/终止进程树 |
| `ide_dispatch.rs` / `.ps1` / `vision_dispatch.ps1` | 派单：UIA 定位 + 视觉定位兜底、阶段回报 |
| `injector.rs` | 按 Agent 真实注入面写入人设/记忆/技能，写前快照 |
| `personas.rs` / `task_personas.rs` / `skills.rs` | 人设、任务人设与技能库 |
| `detection.rs` | 扫描注册表/开始菜单/进程识别已安装 Agent |
| `assistant.rs` | 侧边栏助手状态与建议动作 |
| `attachments.rs` | 速记附件与本地资源协议 |
| `security.rs` / `permissions.rs` | 密钥扫描、Git 守卫、能力授权 |
| `platform.rs` | 平台差异封装（当前交付以 Windows 为准） |
| `ops.rs` | 崩溃日志、诊断包、更新检查与自动安装 |
| `history.rs` | 上下文快照与回滚 |
| `github.rs` / `git_guard.rs` | GitHub 同步与提交守卫安装 |
| `watcher.rs` / `workspace_watcher.rs` | 会话与工作区变更监听 |

### 前端结构

| 路径 | 职责 |
|---|---|
| `src/App.tsx` | 路由、侧边栏、全局状态与快照刷新 |
| `src/Widget.tsx` | 灵动岛：贴顶细条 + 速记面板 |
| `src/pages/` | 概览、项目、待办、进度、用量、Agent 工作台、人设、技能、审批、设置 |
| `src/components/` | 会话对话、Markdown、上传、弹窗、全局搜索等 |
| `src/lib/api.ts` | 所有 `invoke` 命令的类型化封装 |
| `src/styles.css` | 设计令牌与全局样式 |

## 快速开始

### 普通用户

1. 打开 [Releases](https://github.com/lertone/logtrace/releases) 下载 `LogTrace-<版本>-x64-setup.exe`
2. 安装并启动，在「项目与注入」中登记项目目录
3. 手机安装 APK 后扫描桌面「设置 → 手机配对」的二维码

运行时数据：

| 文件 | 内容 |
|---|---|
| `~/.agent-ledger/ledger.jsonl` | 项目账本（追加写） |
| `~/.agent-ledger/todos.json` | 待办状态、派单阶段 |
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
npm run tauri dev                     # 开发（Vite :1420 + Rust）
npm run tauri build                   # NSIS 安装包
npm run build                         # 类型检查 + 生产构建

# 手机端
cd mobile-app
npm install
npm run apk                           # 输出 dist/LogTrace-<版本>-arm64.apk
```

版本号一次同步（桌面、APK、安装包共用同一个号）：

```bash
node scripts/sync-version.mjs 0.12.1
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

## Git 守卫

每个 Git 项目可安装 `pre-commit` + `pre-push` 两个钩子：

- 单次提交超过阈值（默认 400 行 / 100 个文件）会被阻断；依赖锁文件不计入行数，但仍参与密钥扫描
- 暂存区出现 `.env`、`*.pem`、`id_rsa` 等敏感文件，或 diff 命中私钥 / Token 规则时直接阻断
- `git push` 只允许从 Log Trace 的「受控推送」执行，终端与其他 Agent 会被拒绝

守卫是**可选**的：在项目页或设置页卸载后，项目会记住「守卫已关闭」，重启 Log Trace 不会自动重装；想恢复时点「安装 / 修复」即可。

## IDE 派单

桌面 Agent（Trae CN、Trae、Qoder CN、Qoder、CodeBuddy CN、豆包、WorkBuddy、WorkBuddy AI、Cursor、Windsurf、Antigravity、Cindy、Zed、Kiro 等，进程名映射见 `ide_dispatch.rs`）启动后，Log Trace 把待办直接送进它们的聊天输入框：

1. **顺序**：Qoder CN / CodeBuddy CN 先走 Windows UI Automation（实测可写入）；其余 GUI Agent 默认视觉优先，视觉不可用或没定位到时再退回 UIA。
2. **视觉定位**（`vision_dispatch.ps1`）：截目标窗口（PrintWindow 失败/黑图时在窗口前台改用屏幕抓取）→ 视觉模型（设置 → API 助理，需支持图片的模型）定位聊天输入框与发送按钮 → 点击输入框粘贴 → 视觉复核已写入 → 点击发送，找不到可信发送按钮时改为按 Enter → 视觉复核输入框已清空。
3. **UIA 兜底**（`ide_dispatch.ps1`）：定位 Edit 控件 → 粘贴 → 回车 → 读输入框是否清空。

每次派单都会记录真实阶段：

| 阶段 | 含义 |
|---|---|
| 已确认接收 | UIA 回车后输入框被清空，消息已提交 |
| 已按回车，未确认 | 已回车，但读不到输入框状态 |
| 已写入，未发送 | 文字已进入输入框，但没能发送（多为失焦） |
| 已确认接收（视觉） | 视觉定位写入并发送，视觉复核输入框已清空 |
| 已发送，未确认（视觉） | 视觉定位完成发送，但未能确认输入框已清空 |
| 未暴露可写入的输入框，已复制到剪贴板 | UIA 读不到输入框，且视觉也未成功 |
| 不支持自动输入，已复制到剪贴板 | 该 Agent 无本地窗口映射或暂不支持 |
| 未找到窗口 | 程序未运行或窗口尚未出现 |
| 派单失败，已回退 | 脚本或视觉定位失败（消息里带具体原因），已复制任务 |

只有「已确认接收」与「已确认接收（视觉）」会显示为派单成功。其余情况一律退回「打开项目 + 复制任务」，任务同时留在剪贴板，阶段也会显示在待办卡片上。多开 IDE 时，优先匹配窗口标题里带项目名的那一个。

视觉定位依赖「设置 → API 助理」已启用并配置支持图片的模型；一次派单包含多次视觉调用（通常 3 次左右），耗时会比 UIA 长十几到二十秒。UIA 与视觉的天然局限仍然存在：IDE 更新可能改变控件结构、输入框可能失焦、弹窗与输入法可能干扰；任何一步失败都不会盲贴到代码编辑器里。

## 上下文版本

改写 `AGENTS.md`、`SOUL.md`、rules 等人设文件前，旧内容会复制到 `~/.agent-ledger/backups/`，并写入 `.meta.json` 记录原始路径。

- `list_history`：列出可还原快照
- `restore_history(name)`：还原前先备份当前文件，因此还原本身也可撤销

## 安全模型

- **本地优先**：账本、附件、配置默认只写本机，不做云端同步。
- **网关不落盘内容**：只转发并计量，不记录正文、不写请求体临时文件。
- **凭据**：GitHub Token 与模型 API Key 存 Windows 凭据管理器，不写明文配置。
- **注入脱敏**：写入前把 `sk-`、`ghp-`、`github_pat_` 等替换为 `[REDACTED]`。
- **手机配对**：每台设备独立 32 字节密钥；HKDF-SHA256 派生；请求签名 `HMAC-SHA256(method\npath\nts\nnonce\nsha256(body))`；响应 AES-256-GCM；校验时间戳窗口与 nonce 防重放，并限制请求体大小与失败次数。

协议级测试位于 `src-tauri/src/companion.rs`，包含跨语言固定向量、篡改 body/path/nonce 拒绝、请求/响应密钥域隔离。详见 [SECURITY.md](SECURITY.md)。

## 开发与测试

```bash
cd agent-workbench
npm run build                        # 前端类型检查 + 构建
npm test                             # Vitest 单元测试
npm run e2e                          # Playwright 浏览器冒烟（需 1420 空闲）
cd src-tauri && cargo test --lib     # Rust 单元测试
cd src-tauri && cargo check          # Rust 编译检查

cd mobile-app && npx tsc --noEmit    # 手机端类型检查
```

平台差异统一收在 [`platform.rs`](agent-workbench/src-tauri/src/platform.rs)：隐藏控制台窗口、结束进程树、打开终端、移入回收站、开机自启、剪贴板。业务代码不再直接调用 `taskkill` / `powershell` / `creation_flags`。

### 自动更新

- 设置 → 关于 →「检查应用更新」优先读取官网服务器上的 `app/latest.json`（与公共中继同源，国内免梯子），服务器不可达时回退到 GitHub Release；发现新版本后可直接「下载并安装」。
- 安装包下载到临时目录，先与 `latest.json` 里的 SHA-256 比对，校验通过才执行静默安装。
- 安装由临时批处理接手：等待主进程退出 → `安装包 /S` → 重新启动 `%LOCALAPPDATA%\Log Trace\Log Trace.exe`。
- Release 同时上传 `latest.json` 与 `SHA256SUMS.txt`，便于手动核对。

### 远程访问：公共中继（零配置）与自建 SSH 中继

手机不必和电脑在同一 Wi-Fi。默认走 **公共中继**：桌面端主动连出一条 WebSocket，手机从配对二维码里自动拿到中继地址，不在同一局域网也能直接连回电脑，不需要填服务器、也不需要在路由器上开端口。

中继服务源码在 [`relay-worker/`](relay-worker/)：Cloudflare Worker + Durable Object，只转发请求。请求体由手机加密、响应由桌面加密（HKDF + AES-256-GCM），并带 HMAC 签名，中继只能看到密文、路径和方法，既解不开也改不了。想完全自控可以自己部署一份，把 `LOGTRACE_RELAY_BASE` 指向你的 Worker。

**自建 SSH 中继（可选）**

桌面端也内置反向 SSH 中继：电脑主动连到你控制的服务器，把本机 companion 端口映射到服务器的回环端口。

官方构建还提供一个 **「官方中继」一键开关**：不需要填写任何服务器信息。地址、端口、CA 与注册令牌只在构建时注入，公开仓库不保存；每个安装会生成独立 SSH 密钥，服务器只允许该密钥监听分配给它的回环端口。自建中继始终可用。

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

GitHub Actions：

- `ci.yml`：main / PR 上跑桌面构建、前端单元测试、Playwright 冒烟、Rust 测试与手机端类型检查
- `release.yml`：推送 `v*` 标签自动构建 Windows 安装包与 Android APK，上传到 Release

## 已知限制

- 当前仅支持 **Windows 10/11 x64**；Linux/macOS 已暂停构建与发布，源码中的相关分支未经验证
- 安装包与 APK 尚未做发布者代码签名，Windows SmartScreen 可能提示「未知发布者」
- 手机端目前仅提供 arm64 APK；同一时间只允许一台手机在线，新设备首次认证会让旧设备下线，需要重新扫码
- GUI 派单中仅 Qoder CN、CodeBuddy CN 走实测的 UIA 路径；其余桌面 Agent 依赖视觉定位，需要「设置 → API 助理」已启用并配置支持图片的模型，且一次派单会多次调用视觉模型（较慢）；视觉也不可用时仍回退剪贴板
- IDE 派单只写入目标程序当前打开的输入框，不会自动切换工作区或历史会话
- 纯云端会话没有本地 Token 日志，只能统计账本时长，不会伪造 Token
- 只能计量支持自定义 Base URL 的客户端
- **Token 口径**：总量统一为「输入 + 输出 + 缓存读 + 缓存写」（与 Codex `total_tokens` 一致），明细里仍拆分四项；同一笔调用如果网关和本地日志都记了，账本会按「同 Agent、10 秒窗口、同输入/输出」去重
- **金额**：用量页的「估算成本」按内置模型价格表（USD / 1M token）估算，未匹配价格的模型不计入，仅供横向对比，不代表账单金额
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
| P1 | IDE 派单阶段与回退 | ✅ UIA + 视觉定位（含 Enter 兜底）+ 阶段回报 + 剪贴板回退 |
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
