<p align="center">
  <img src="docs/assets/banner.png" alt="Log Trace" width="100%">
</p>

<p align="center">
  <a href="https://github.com/lertone/logtrace/releases/latest"><img src="https://img.shields.io/github/v/release/lertone/logtrace?display_name=tag&sort=semver" alt="Release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Android-20242b" alt="Platform">
  <img src="https://img.shields.io/badge/desktop-Tauri%202%20%2B%20Rust-20242b" alt="Desktop">
  <img src="https://img.shields.io/badge/mobile-Expo%20%2B%20React%20Native-20242b" alt="Mobile">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/lertone/logtrace" alt="License"></a>
</p>

<p align="center">
  <strong>本地优先的 Agent 记账与项目工作台</strong><br>
  让 Claude Code、Codex、OpenCode、Trae、Cursor 等 Agent 的工作留下可追溯的记录。
</p>

---

## 这是什么

Log Trace 是一个**本地优先的 Agent 工作记录中间件 + 项目工作台**。它不替代任何 Agent，而是给项目注入一条轻量契约，让 Agent 把「做了什么、版本走到哪、下一步是什么」写进本地账本；工作台读取账本、会话和用量，呈现项目进度、待办、Token、耗时与受控提交。

- **桌面端**：Windows 原生应用，Tauri 2 + Rust + React，使用系统 WebView2，不内置 Chromium。
- **手机端**：Android App，Expo + React Native，与桌面共用同一套暗色 / 浅色设计语言。
- **数据**：默认全部留在本机 `~/.agent-ledger`，不上传云端。
- **远程**：可选公网中转，手机通过 HTTPS + 配对 token 访问自己的电脑；不需要账号体系。

## 它解决什么问题

| 问题 | Log Trace 的做法 |
|---|---|
| Agent 各干各的，项目历史散落在不同会话里 | 统一追加到本地账本 `ledger.jsonl`，换 Agent 也能接上 |
| 人设、记忆、技能每个项目都要重贴一遍 | 能力档案 + 全局 instructions + 原生 skills 目录，拖拽分配即常驻 |
| Token 用量和项目对不上 | 本地网关按项目、provider、模型记账；未经过网关的用本地会话兜底 |
| 不知道一个项目实际花了多少时间 | 读取本地 Agent 会话时间戳，自动扣除超过 10 分钟的空闲间隔 |
| Agent 直接 commit / push，难以控制 | 提交建议、diff budget、密钥扫描、pre-commit / pre-push 双守卫 |
| 离开电脑就看不到进度 | Android App 同步概览、项目、待办、速记、审批、人设与技能 |

## 核心能力

### 本地账本与轻量契约

- 账本只追加，记录任务汇总、待办状态、提交建议与安全事件。
- 项目根目录只保留稳定契约；人设、记忆和技能放在 `~/.agent-ledger/agents/`，随配置自动刷新。
- 待办完成时只写 `.logtrace/todo-<id>.json`，由 Log Trace 异步合并，避免多个 Agent 抢写账本。

### 多 Agent 支持

内置能力档案覆盖：

- Claude Code
- Codex
- OpenCode / ZCode
- Cursor
- Trae / Trae CN
- Qoder
- 通义灵码
- WorkBuddy / WorkBuddy AI / CodeBuddy
- Copilot
- 豆包、Cindy、DeepSeek Harness 等本地会话

检测项包括配置目录、PATH 命令、项目指令文件和原生 skills 目录。未识别的 Agent 不会被猜测写入；可以通过 `~/.agent-ledger/agent-profiles.json` 添加或覆盖任意 Agent 档案。

### 人设、记忆与技能

- 人设直接内联到 Agent 的原生全局 instructions，而不是只放一个「请读文件」的指针。
- 项目规则支持 `.md`（Trae / Qoder / 灵码）与 `.mdc`（Cursor）。
- 技能写入各平台自己的原生 skills 目录，例如 Trae CN 的 `~/.trae-cn/skills`，由平台生成 `<available_skills>`。
- 拖拽分配人设池后立即重写全局上下文；运行中的旧会话需要重开才会换人设。

### 本地用量网关

- 默认监听 `127.0.0.1:8787`，只做本机转发与用量记录。
- 支持 OpenAI Chat Completions、Anthropic Messages、OpenAI Responses API（`/v1/responses`）。
- 注入地址会保留原 provider 路径：`http://127.0.0.1:8787/u/<route><original-path>`，每个 provider 仍然走自己的上游。
- OpenCode 内置的 `opencode/*` provider 也会写入 `provider.opencode.options.baseURL` 覆盖，不再直连漏记。
- 只能接管**支持自定义 Base URL** 的客户端；写死在客户端里的 provider 无法统计，界面会明确说明。

### 项目耗时

- 读取本地 Agent 会话文件的真实消息时间戳。
- 相邻消息间隔超过 **10 分钟**视为空闲并扣除，只累计活跃簇。
- 没有时间戳的会话文件回退到文件时长；数据库型会话不会被重复累加。
- 账本里的「平均待办周期」是另一项指标：已完成待办的创建到完成时间。

### Android 手机端

- 扫码 / 手输配对，token 保存在系统安全存储。
- 概览：本地 Token、项目处理时间、平均待办周期、速记。
- 项目：列表、详情、最近 30 天活跃趋势折线。
- 待办：启动、停止、完成、重开；审批：批准 / 拒绝。
- 人设、记忆、技能、账本浏览。
- 支持同一 Wi-Fi 直连，也支持可选的公网中转。

### 可选公网中转

- 桌面端主动发起 SSH 反向隧道，不开放入站端口。
- 共享服务器按 `/d/<name>/` 路径把请求转发到各自桌面的回环端口。
- 每个桌面仍有独立 pairing token；服务器只做转发，不需要账号。
- 服务器默认关闭 access log、关闭请求体落盘；但 TLS 在服务器终止，使用他人服务器时运营者理论上可见明文，敏感场景建议自建。

### 受控提交与安全

- pre-commit：diff budget + 密钥 / Token 扫描。
- pre-push：只允许通过工作台的受控推送入口执行。
- Claude Code 额外支持 PreToolUse 守卫（Bash、Edit/Write）。
- 默认阈值：300 行 / 30 文件；可在设置中调整。
- 不读取、不上传任何密钥；账本和配置都留在本机。

## 截图

| 桌面端概览 | Android 概览 |
|---|---|
| <img src="docs/assets/desktop-overview.png" alt="Desktop overview" width="100%"> | <img src="docs/assets/mobile-overview.png" alt="Android overview" width="100%"> |

> 桌面截图为界面设计预览；手机截图来自 0.7.1 真机。

## 架构

```mermaid
flowchart LR
  subgraph PC[Windows 桌面端]
    A[Agents<br/>Claude Code · Codex · OpenCode · Trae · Cursor] -->|契约 / 会话| L[(~/.agent-ledger<br/>ledger · todos · usage)]
    A -->|LLM 请求| G[Local Gateway<br/>127.0.0.1:8787]
    G --> P[Provider 上游]
    W[Log Trace Workbench<br/>Tauri + React] <--> L
    W --> G
  end
  M[Android App<br/>Expo + React Native] -->|HTTPS + pairing token| R[可选中转<br/>openresty + SSH reverse tunnel]
  R -->|回环端口| W
```

## 快速开始

### Windows 桌面端

1. 到 [Releases](https://github.com/lertone/logtrace/releases/latest) 下载 `Log Trace_0.7.1_x64-setup.exe`。
2. 安装并启动；首次启动会创建 `~/.agent-ledger`。
3. 在「项目」里添加项目目录，注入记账契约。
4. 在「Agent」里把 Agent 拖进人设池，选择项目执行 Agent。
5. 在「待办」里创建任务，或直接让 Agent 按契约回写。

> 安装包目前未做代码签名，Windows SmartScreen 可能提示「未知发布者」；请确认下载来源后继续。

### Android 手机端

1. 到 Releases 下载 `LogTrace-0.7.1-arm64.apk` 并安装。
2. 手机与电脑在同一 Wi-Fi：桌面「设置 → 手机与配对」允许局域网，复制配对链接。
3. 外网：在桌面开启「公网中转」，填入你的服务器、SSH 私钥和公网地址。
4. 手机打开 App，扫码或粘贴配对 token。
5. 配对成功后即可查看概览、项目、待办、审批、人设和技能。

> APK 使用测试签名，Android 可能提示「未知来源」；请只安装自己构建或信任的包。

## 数据与隐私

- 默认数据目录：`~/.agent-ledger`
  - `ledger.jsonl`：账本
  - `todos.json` / `projects.json`：待办与项目
  - `llm-calls.jsonl`：网关用量
  - `agents/`、`personas/`、`skills/`：人设、记忆与技能
  - `injected/`：契约注入记录与备份
- 手机 token 保存在 Android SecureStore。
- 默认不上传任何数据；GitHub 同步是可选功能，只同步账本，不同步项目源码。
- 本地网关是明文 HTTP，Log Trace.exe 能看到经过它的对话内容；这是本地计量的前提。
- 公网中转只负责转发；如使用他人的服务器，请确认你接受该信任边界。

## 开发

### 环境

- Windows 10/11
- Node.js 20+
- Rust stable + Cargo
- Tauri CLI（`npm run tauri` 会使用项目内依赖）
- Android：JDK 17、Android SDK、Expo CLI

### 桌面端

```bash
npm install
npm run tauri dev
npm run tauri build
```

构建产物在 `src-tauri/target/release/bundle/`。

### 手机端

```bash
cd mobile-app
npm install
npx expo start
npx expo run:android
```

发布 Android 包：

```bash
npx expo prebuild --platform android
cd android
./gradlew assembleRelease
```

手机端的自签 CA 与证书固定是一个模板：替换 `mobile-app/certs/logtrace-ca.crt`，并在 `mobile-app/plugins/withLogTracePinning.js` 中改成你自己的中转域名。

### 目录结构

```text
.
├─ src/                 # 桌面端 React 界面
├─ src-tauri/           # Tauri / Rust 后端
├─ mobile-app/          # Android App（Expo + React Native）
├─ docs/                # 设计、交接与审计文档
├─ CHANGELOG.md
└─ README.md
```

## 版本

当前版本：**0.7.1**。完整变更见 [CHANGELOG.md](CHANGELOG.md)。

## 贡献

欢迎提交 Issue 和 PR。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## License

[MIT](LICENSE) © 2026 lertone
