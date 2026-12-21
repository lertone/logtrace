# GitHub「orca」调研：Log Trace 是否在重复造轮子

- 调研对象：`orca`（GitHub 开源项目）
- 调研目的：判断 Log Trace 与 orca 的能力重叠程度，给出直接可执行的取舍建议
- 访问日期：**2026-12-21**（Asia/Shanghai；GitHub API 返回时间为 UTC，下文保留原值）
- 调研方式：只读；通过 GitHub REST API、仓库 README、docs 文档、目录列表获取事实；**未 clone、未运行候选项目的任何脚本/二进制/安装包**
- 数据口径：star / fork / issue / push 时间为访问瞬间快照，会随时间变化

---

## 0. 结论摘要（先给结论）

**「orca」基本可以收敛为 [`stablyai/orca`](https://github.com/stablyai/orca)**（200,768 stars，MIT，TypeScript/Electron，定位为「AI Agent 工作台 / Agent IDE」：多 Agent 会话、bots、并行 worktree、桌面端 + 移动端 + 远端运行）。另外两个与 Log Trace 部分相关的同关键词项目是 [`Continuum-AI-Corp/OrcaRouter-Lite`](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite)（本地 LLM 网关 + 按 Agent 花费/预算）与 [`Continuum-AI-Corp/OrcaReplay`](https://github.com/Continuum-AI-Corp/OrcaReplay)（Agent 运行录制/回放/分叉调试），详见第 2、3 节。

**是否重复造轮子：部分重复，不是完全重复。**

- **属于「重复造轮子」的部分（与 `stablyai/orca` 直接重叠）**：多 Agent 统一工作台 / 会话续聊 / 会话历史扫描与恢复、多 Agent 用量统计与额度展示、手机端远程查看与续聊、Bot 人设/记忆（Markdown）与技能库、Agent 活动流 / 状态看板、并行 worktree 编排、远程主机/云端运行、插件与 CLI 生态。`stablyai/orca` 在这些方向规模、完成度和社区都远超 Log Trace。
- **不属于重复、仍可自研的差异化部分**：
  1. **本地只追加账本**（`~/.agent-ledger/ledger.jsonl`，不存对话正文，项目/待办/事件/Token 归属可审计），见 [Log Trace README](https://github.com/lertone/logtrace/blob/main/README.md)；
  2. **面向任意第三方 Agent 的「待办契约」**（`.logtrace/todo-<id>.json` 回写 → Log Trace 合并 `todo_update`，AGENTS.md 契约段注入、AI 管理者拆解/派单/监督），见 [AGENTS.md § Agent Ledger 记账契约](https://github.com/lertone/logtrace/blob/main/AGENTS.md)；
  3. **跨 GUI IDE/桌面 Agent 的自动派单**（Trae CN、Qoder CN、CodeBuddy、豆包、WorkBuddy 等，UIA + 视觉定位 + 阶段/回执），见 [AGENTS.md § 3](https://github.com/lertone/logtrace/blob/main/AGENTS.md)（2026-12-21 更新）；
  4. **跨 Agent 的人设/记忆/技能注入 + 写前快照回滚 + 安全守卫**（密钥扫描、权限引擎、diff 预算、受控 push、Git 守卫、快照回滚），见 [README 安全模型](https://github.com/lertone/logtrace/blob/main/README.md#安全模型)；
  5. **轻量、本地优先、不替代 IDE/终端、不要求注册账号**（Tauri 2 + Rust + React，见 [Log Trace README](https://github.com/lertone/logtrace/blob/main/README.md)），对比 Orca 的 Electron `45.6.1` 体量与云端连接器（[package.json](https://github.com/stablyai/orca/blob/main/package.json)）。

**建议方向**：**不直接采用 Orca 替代 Log Trace，继续自研但收缩边界**——把 Log Trace 明确定位为「已有 IDE/CLI 之上的本地 Agent 记账与治理层（accounting & governance companion）」，不在 Orca 已做到极致的通用 IDE/终端/worktree 编排/插件市场上硬碰；短期借 `stablyai/orca`、`OrcaRouter-Lite`、`OrcaReplay` 的具体设计补短（额度/预算视图、会话检索、可导出 trace 等）。若你的真实目标只是「个人有一个能管多 Agent 的工作台」，那直接用 Orca 更省事；若目标是「参赛作品 + 解决 Orca 没覆盖的记账/契约/跨 GUI IDE 派单」，则值得继续，但宣传口径必须改，不能再说自己是「又一个多 Agent 工作台」。

---

## 1. 候选清单（消歧）

### 1.1 数据来源

GitHub Search API：`https://api.github.com/search/repositories?q=orca&sort=stars&order=desc&per_page=30`（访问日期 2026-12-21）。下表取 star 数前列，并补充单独查证的两个「orca 其他含义」仓库。

### 1.2 star 数靠前的 orca 候选

| 排名 | 仓库 | Stars | 最近 push (UTC) | 语言 | 许可证 | 与 Log Trace 相关性（一句话） |
|---|---|---|---|---|---|---|
| 1 | [`stablyai/orca`](https://github.com/stablyai/orca) | 200,768 | 2026-12-21T10:12:13Z | TypeScript | MIT | **高度相关**：Agent 工作台/IDE，bots、多 Agent 会话、worktree、桌面+移动+远端、用量、插件 |
| 2 | [`OrcaSlicer/OrcaSlicer`](https://github.com/OrcaSlicer/OrcaSlicer) | 16,989 | 2026-12-21T10:09:06Z | C++ | AGPL-3.0 | 排除：3D 打印机 G-code 切片器 |
| 3 | [`FULU-Foundation/OrcaSlicer-bambulab`](https://github.com/FULU-Foundation/OrcaSlicer-bambulab) | 7,236 | 2026-08-01T09:36:29Z | C++ | AGPL-3.0 | 排除：OrcaSlicer 的 Bambu 分支/资源 |
| 4 | [`hundredrabbits/Orca`](https://github.com/hundredrabbits/Orca) | 5,159 | 2025-11-16T18:19:05Z | JavaScript | MIT | 排除：esoteric livecoding 编程语言 |
| 5 | [`Continuum-AI-Corp/OrcaRouter-Lite`](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite) | 4,283 | 2026-12-08T20:02:30Z | Python | MIT | **部分相关**：本地/自托管 LLM 路由网关，按 coding agent 统计花费与预算 |
| 6 | [`IliasHad/orcah-studio`](https://github.com/IliasHad/orcah-studio) | 1,889 | 2026-11-18T12:20:06Z | TypeScript | AGPL-3.0 | 排除：本地视频知识库（多模态视频索引） |
| 7 | [`DimiMikadze/orca`](https://github.com/DimiMikadze/orca) | 1,334 | 2026-12-17T01:28:51Z | TypeScript | MIT | 排除：LinkedIn 资料分析 AI Agent |
| 8 | [`Continuum-AI-Corp/OrcaReplay`](https://github.com/Continuum-AI-Corp/OrcaReplay) | 1,244 | 2026-10-01T09:18:56Z | TypeScript | Apache-2.0 | **部分相关**：Agent 运行录制/离线回放/换模型分叉调试 |
| 9 | [`Continuum-AI-Corp/OrcaPromptVault`](https://github.com/Continuum-AI-Corp/OrcaPromptVault) | 1,091 | 2026-10-01T09:19:34Z | — | AGPL-3.0 | 排除：系统提示词归档 |
| 10 | [`Continuum-AI-Corp/Orca-AI-Incident-Archive`](https://github.com/Continuum-AI-Corp/Orca-AI-Incident-Archive) | 1,034 | 2026-12-18T08:35:16Z | HTML | NOASSERTION | 排除：AI Agent 事故数据库 |
| 11 | [`orca-wm/Orca`](https://github.com/orca-wm/Orca) | 807 | 2026-08-21T10:20:44Z | Python | — | 排除：学术项目（"The World is in Your Mind"），未见与 Agent 工程工作台相关 |
| 12 | [`Ptkatz/OrcaC2`](https://github.com/Ptkatz/OrcaC2) | 677 | 2022-12-30T05:14:03Z | Go | GPL-3.0 | 排除：C&C 远控框架（非同一领域） |
| 13 | [`orca-app/orca`](https://github.com/orca-app/orca) | 663 | 2026-11-17T23:00:32Z | C | NOASSERTION | 排除：Wasm 跨平台沙箱图形应用运行环境 |
| 14 | [`orcahand/orca_core`](https://github.com/orcahand/orca_core) | 639 | 2026-12-10T13:48:37Z | Python | MIT | 排除：ORCA 机械手控制器 |
| 15 | [`plotly/orca`](https://github.com/plotly/orca) | 309 | 2026-08-27T21:09:41Z | JavaScript | MIT | 排除：Plotly 图表导出静态图片 CLI |

### 1.3 单独查证的「orca 其他含义」

| 仓库/来源 | 数据（访问 2026-12-21） | 判断 |
|---|---|---|
| [`GNOME/orca`](https://github.com/GNOME/orca) | 151 stars；Python；LGPL-2.1；push 2026-12-21T09:25:34Z；描述 "Read-only mirror of https://gitlab.gnome.org/GNOME/orca" | 排除：Linux 屏幕阅读器，与 Log Trace 无关 |
| [`microsoft/Orca`](https://github.com/microsoft/Orca) | 13 stars；Groovy；Apache-2.0；push 2023-06-13T17:53:38Z；描述 "orchestration engine" | 排除：不是 Microsoft Orca 小模型论文的官方仓库；**该论文模型官方代码仓库未获取**（GitHub 搜索未命中） |
| [`guidepup/guidepup`](https://github.com/guidepup/guidepup) | 615 stars；TypeScript；MIT；push 2026-12-21T09:42:39Z | 排除：屏幕阅读器自动化测试库（与 orca 关键词相关但非 orca 项目） |

### 1.4 筛选结果

按 Log Trace 的核心能力（会话与日志追踪、Agent 待办账本、Token 统计、桌面端集成、移动端/远程、人设技能、安全守卫）筛选，真正相关的为：

1. **`stablyai/orca`**（主候选，对应「多 Agent 工作台 / 会话 / 桌面+移动 / 用量 / 编排 / 人设技能」）
2. **`Continuum-AI-Corp/OrcaRouter-Lite`**（部分相关，对应「本地网关 + 按 Agent 花费统计/预算」）
3. **`Continuum-AI-Corp/OrcaReplay`**（部分相关，对应「会话/运行追踪、复盘、可追溯事件流」）

其余候选仅保留上表一行排除理由。

---

## 2. 相关候选详述

### 2.1 `stablyai/orca`（主候选）

**基本盘（GitHub API，访问 2026-12-21）**

- 仓库：[https://github.com/stablyai/orca](https://github.com/stablyai/orca)；官网：<https://orca.dev>
- 描述："Orca lets you run a fleet of bots with your own subscription (e.g. Claude Code, Grok, Agy, Codex). Available on desktop, mobile and remote runtime."
- Stars **200,768**；Forks **13,013**；Subscribers 223；Open issues **15,281**；创建于 2026-03-17T03:28:57Z；最近 push 2026-12-21T10:12:13Z
- 语言 TypeScript；许可证 **MIT**；默认分支 main；topics：`ade`、`agent-ide`、`ai-agents`、`claude-code`、`codex`、`opencode`、`orchestration`、`swarm`、`worktrees`、`mobile-app`、`runtime`、`terminal` 等
- 最新 Release：`v1.4.316`，发布于 2026-12-20T09:54:07Z（[release 页面](https://github.com/stablyai/orca/releases/tag/v1.4.316)）；`package.json` 中的 `version` 为 `1.4.214`（[package.json](https://github.com/stablyai/orca/blob/main/package.json)，两处版本号不一致，按原样记录）
- 仓库体积在 API 中显示 `size=5,596,816`（约 5.6 GB 量级），**未 clone**

**定位与能力（来自 [README](https://github.com/stablyai/orca/blob/main/README.md)）**

- 自我定位："**Bots inside your agent IDE**"；"Open source. Bring your own everything: your Claude Code or Codex, your local or remote machines, your tools. Ask from Slack or your phone."
- 支持**任何 CLI Agent**（README 列出 Claude Code、Codex、Grok、Cursor、GitHub Copilot、Muse、DeepSeek Harness、ZCode、OpenCode、MiMo Code、Amp、Antigravity、Pi、Hermes、Devin、Goose 等）；「if it runs in a terminal, it runs in Orca」。
- 主要功能块（README Features）：
  - **Orca Bots**：从 Slack / Linear / GitHub 或日程接任务，用你自己的 Claude Code/Codex 执行并交回 PR；
  - **Chat or Terminal**：同一会话可在 Chat UI 与原生 CLI 间切换且不丢上下文；
  - **Orchestrate Agents**：一个 agent 拆任务、拉起 worker agents（各自独立 workspace）并汇总结果；
  - **Run Anywhere**：本机、SSH 主机、Remote Orca Server、按 workspace 的 Cloud VM（[ways-to-run.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/ways-to-run.mdx)）；
  - **Mobile App**：iOS / Android 伴侣 App（README 给出 App Store、Google Play、Android APK 0.0.81 链接；文档标注 Beta，见 [mobile.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/mobile.mdx)）；
  - **Review AI Output**：diff 行内批注并把反馈发回 agent；
  - **Git Integration**：从 diff 生成 commit message / PR，把失败检查或 review 评论发回 agent；
  - **Parallel Worktrees**：每个任务独立 `git worktree` 隔离（[worktrees.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx)）；
  - **Design Mode / 内置浏览器**、**GitHub & Linear 任务**、**Orca CLI**（worktree/worker/browser/desktop app/automations）、**Plugins**、**Split Anything**；
  - 其他：Bot schedules & triggers、Bot Memory（`SOUL.md` / `MEMORY.md` 明文 Markdown）、拖文件给 Agent、Rich previews、Mobile emulator、Dictation、**Usage & Accounts**（查看用了多少额度、何时重置、切账号）、Automations、**Computer Use**（无 CLI/API 时让 agent 看并操作桌面应用）。

**Agent 会话模型（[agents-sessions.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/agents-sessions.mdx)）**

- 一个 agent session = 一个终端里运行的一个 CLI agent（属于某个 worktree）；状态包含 working / waiting on you / done / blocked / idle，状态来自终端 OSC 标题与 agent hooks。
- 有实验性的 Agent Dashboard（kanban）与 **Agents feed / Activity inbox**（[activity.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/activity.mdx)：跨 worktree 的完成、阻塞提问、未读、worktree 创建事件流）。

**会话历史（[session-history.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/session-history.mdx)）**

- 扫描各 Agent CLI 留在磁盘上的会话转录文件，在右侧栏 **Agent Session History** 浏览/搜索并一键 Resume（用 agent 自己的 resume 命令，同 `cwd`、同 session ID）。
- 支持搜索已建索引的其它电脑 / Remote Orca Server 的会话（"Searchable data stays on each computer"）；CLI `orca search` 查询同一索引。

**用量与花费（[usage-tracking.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/usage-tracking.mdx)）**

- 跟踪 Claude Code、Codex、Muse Code、Gemini、Antigravity、OpenCode、Kimi Code、MiniMax、Grok、Cursor、DeepSeek、GitHub Copilot CLI、ZCode、GLM Coding Plans 等的**实时 rate limit、重置倒计时、credit 余额**，显示在状态栏；80% 额度时告警。
- 对支持的 API-key 登录显示 **今日估算花费（estimated spend）**（Settings → Stats & Usage）；部分 provider 从本地会话日志读 token（如 Muse Code 为本地 token accounting、不含价格估算）；计费/额度数据视 provider 不同来自网络或用本地状态。
- 源码模块可见 `src/main/usage/rollups`、`src/main/usage/worktree-attribution`（按 worktree 归属 token 使用）、`src/main/usage/reporting/token-usage` 等（[src/main/usage](https://github.com/stablyai/orca/tree/main/src/main/usage)），说明它**已有相当细的本地 token 归属与汇总**。

**Bots / 人设记忆 / 技能 / 自动化**

- Bot 是一个在某一台电脑上某文件夹里的实体：name、purpose、memory、automations（[bots/index.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/index.mdx)）；可换 agent（会话、memory、skills、tools、items 保留）。
- Bot 的 **soul / memory / abilities 是该文件夹里的明文文件**（`SOUL.md`、`MEMORY.md` 等），聊天历史保存在本机 Orca 存储；Slack/GitHub/Linear/webhook 经 **Orca Cloud** 中转（电脑主动外连，不需要开端口；请求最多暂存 1 天），部分上下文文本可能在 Orca Cloud 短期停留（[bots/security.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)）；另据 bots/index，"Chat, schedules and Google work without [sign-in]"，但接 Slack/GitHub/Linear 需要登录 Orca。
- 仓库内 `skills/` 自带多套技能（`orchestration`、`orca-cli`、`orca-computer-use`、`orca-emulator`、`orca-linear`、`orca-jira`、`orca-per-workspace-env`、`orca-plugin-authoring` 等，见 [skills/](https://github.com/stablyai/orca/tree/main/skills)）。

**架构与扩展点（来自仓库目录 / package.json）**

- 技术栈：Electron `45.6.1` + React `~19.3.1` + `electron-vite ^6.0.0` + Zustand `^5.1.0`（[package.json](https://github.com/stablyai/orca/blob/main/package.json)）；仓库包含 `src/main`（目录列表 177 个条目：子目录 + 文件）、`src/renderer`、`src/preload`、`src/cli`、`src/shared`、`cloud/`、`mobile/`、`native/`、`skills/`、`docs/`（[仓库根目录](https://github.com/stablyai/orca/tree/main)）。
- 主进程按能力拆了很细的模块：`acp`、`agent-hooks`、`automations`、`bots`、`browser`、`computer`、`cli`、`daemon`、`memory`、`mcp-servers`、`native-chat`、`orcad`、`persistence`、`plugins`、`provider-relay`、`rate-limits`、`sqlite`、`ssh`、`stats`、`usage`、`workspaces`、`remote-*`、`runtime`、`telemetry`、`tray`、`templates` 等（[src/main](https://github.com/stablyai/orca/tree/main/src/main)）；其中 `src/main/sqlite`、`src/main/persistence` 负责持久化，`src/main/usage`、`src/main/stats` 负责用量/会话统计。
- 扩展点：
  - **插件**：`orca-plugin.json` 清单 + 目录（themes/editors/languages/panels 等），支持 data / sandboxed-ui / worker 等执行形态（[plugin-authoring.md](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)、[docs/reference](https://github.com/stablyai/orca/tree/main/docs/reference)）；
  - **CLI** `orca`：worktree 创建、worker 启动、驱动浏览器/桌面应用、schedules/automations（[src/cli](https://github.com/stablyai/orca/tree/main/src/cli)）；
  - **MCP servers**、**agent hooks / memory**（[docs/agents](https://github.com/stablyai/orca/tree/main/docs/site/content/docs/agents)）；
  - **项目级配置**：`orca.yaml`（如 `scripts.setup`）与仓库内 `AGENTS.md`（[orca.yaml](https://github.com/stablyai/orca/blob/main/orca.yaml)）。

**活跃度与风险/局限**

- 极活跃：最近 push 与最新 release 均在 2026-12-20/21（访问日当天）；9 个月从 0 到 20 万 star、13k fork，属于头部开源项目。
- **体量与复杂度**：Electron 桌面 + Cloud + Mobile + CLI + Native 多端；仓库 API `size` 约 5,596,816 KB（约 5.6 GB 量级）、`pnpm-lock.yaml` 约 551 KB（[pnpm-lock.yaml](https://github.com/stablyai/orca/blob/main/pnpm-lock.yaml)）；open issues 15,281 条。适合当产品用，不适合小团队去 fork 维护/合并。
- **不是纯本地方案**：本地聊天/日程可不登录，但 Slack/GitHub/Linear/webhooks 连接器经 Orca Cloud；如要求「数据只写本机、不依赖云」，Orca 只能算部分满足（[bots/security.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)）。
- **以终端/worktree 为中心**：核心模型是一个 CLI agent 在一个 worktree 的一个终端里（[agents-sessions.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/agents-sessions.mdx)、[worktrees.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx)）；虽然 AGENTS.md 提醒「不要假设每个 workspace 都是 git worktree」，但其主线是 worktree；它没有 Log Trace 那种「把待办写进外部国产 GUI IDE 对话框并追踪回执」的待办契约（文档中未见等价描述；其 Computer Use 是给受管 Agent 操作桌面应用用的，见 README）。
- **未获取**：未逐文件审计其全部 177 个主进程条目（目录 + 文件）；未验证 Orca Cloud 实际数据留存行为；未运行应用。

### 2.2 `Continuum-AI-Corp/OrcaRouter-Lite`（部分相关：本地网关 + 花费/预算）

**基本盘（GitHub API，访问 2026-12-21）**

- 仓库：[https://github.com/Continuum-AI-Corp/OrcaRouter-Lite](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite)；主页 <https://www.orcarouter.ai>
- 描述："Self-hosted LLM router with a managed safety net. OpenAI-compatible. BYOK. Single-workspace. Streaming. For more advanced routing choose hosted OrcaRouter"
- Stars **4,283**；Forks 493；Open issues 58；创建 2026-05-03；最近 push 2026-12-08T20:02:30Z；Python；**MIT**；topics 含 `ai-gateway`、`llm-router`、`litellm`、`one-api` 等。

**能力（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)）**

- 自我定位："**Put a budget on every coding agent.** See and cap what Claude Code, Codex, Gemini CLI, OpenCode and your own apps spend, across every model provider, without your prompts leaving your machine. A menu-bar app for one developer, and a self-hosted router for a whole team. MIT licensed."
- 桌面菜单栏 App 在 `127.0.0.1` 跑 router、一键改写 coding agent 配置（带备份/还原）、展示**今日花费（按 agent 拆分）**、**每日预算**（80%/100% 通知，可勾选到额暂停 agent）、provider 故障/限流时 failover（可回退 hosted OrcaRouter）、隐私默认（prompt 直连所选 provider；本地 SQLite 默认）。
- 路由/协议：`/v1/chat/completions`、Anthropic Messages `/v1/messages`、OpenAI Responses `/v1/responses`、Gemini `:generateContent`、`/v1/models`（100+ 模型，来源 litellm.model_cost）、`/v1/routing` 策略、prompt cache、provider key 加密（`CREDENTIAL_ENCRYPTION_KEY` 可轮换）等。
- 明确不做的（"What's deliberately not"）：multi-tenancy、RBAC、SSO、billing/wallet、admin console、**audit logs**、K8s 多副本、Slack/webhooks 等（留给 hosted OrcaRouter）。
- 架构：FastAPI + SQLite；`app/auto_routing.py`、`router_cache.py`、`prompt_cache.py`、`routes/{chat,models,providers,routing,analytics,keys,hosted}.py`。

**与 Log Trace 的关系**：只覆盖「本地网关 + 用量/花费统计 + 预算」；**没有**项目账本、待办/契约、会话工作台、人设/技能、手机端、IDE 派单。可作为 Log Trace 本地网关与成本视图的**设计参考**（尤其"按 agent 花费 + 预算告警"），不构成整体替代。

### 2.3 `Continuum-AI-Corp/OrcaReplay`（部分相关：Agent 运行录制/回放/分叉）

**基本盘（GitHub API，访问 2026-12-21）**

- 仓库：[https://github.com/Continuum-AI-Corp/OrcaReplay](https://github.com/Continuum-AI-Corp/OrcaReplay)；主页 <http://www.orcarouter.ai>
- 描述："OrcaReplay — Time travel for AI agents. Record, replay, fork, and debug any agent run with any model. Built by the OrcaRouter.ai team."
- Stars **1,244**；Forks 174；Open issues 3；创建 2026-08-29；最近 push 2026-10-01T09:18:56Z；TypeScript；**Apache-2.0**；self-status 为 **Early / v0**（[README Status](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)）。

**能力（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)）**

- 命令 `orca record / replay / fork`（npm 包名 `orcareplay`）：录制任意 coding agent 的模型往返 → 离线逐字节回放（不调模型、不花钱）→ 从某一步 fork 到另一模型对比；对象包括 Claude Code、Codex 等 Claude Code / Codex / OpenAI-compatible / Responses API 等。
- 存储模型：**`.orca/runs/<run>/` 放在被录制项目内**，含 `manifest.json`（谁、何时、adapter、git commit、计数、完整性摘要）、`events.jsonl`（append-only，每行一事件）、`blobs/`（>4KB 内容寻址）、`fs/`（每轮工作区快照，shadow git index）；`.orca/.gitignore` 为 `*` 防误提交。
- 隐私/脱敏：trace 本地 `0600`，recorder 自身不联网；写路径脱敏（环境变量 deny-by-default、auth header 不写、已知 key 形状与高熵串替换为占位）；提供 `orca scrub`、`orca export`、`orca push/pull`（push 无默认目标，必须显式命名 gateway）。

**与 Log Trace 的关系**：只覆盖「会话/运行级事件追踪与复盘（可回放、可脱敏导出）」；没有工作台 UI、待办账本/契约、人设技能、移动端、IDE 派单。其「项目内 append-only `events.jsonl` + 脱敏 + 导出」与 Log Trace 的 `ledger.jsonl` 思路相近，可作为 Log Trace 做「可导出复盘 trace」的参考。

---

## 3. 能力对照表

图例：**已有** = 有明确的一等能力/文档；**部分** = 有相邻功能但范围/形态不同，或文档未见完整等价能力；**缺失** = 文档/目录未见相关能力；**自研** = Log Trace 现状。

> Log Trace 一列依据：[README.md](https://github.com/lertone/logtrace/blob/main/README.md)（功能/架构/安全模型/已知限制）、[AGENTS.md](https://github.com/lertone/logtrace/blob/main/AGENTS.md)（2026-12-21 版，含视觉派单更新）。Orca 一列依据：上文第 2 节链接（README + docs + 目录）。
> 说明：Orca 功能面极广（20 万 star、`src/main` 目录 177 个条目），「部分/缺失」仅表示**截至 2026-12-21 在公开 README/docs/目录中未看到等价描述**，不排除深藏源码或云版本里的能力。

| 能力 | Log Trace（现状） | `stablyai/orca` | `OrcaRouter-Lite` | `OrcaReplay` |
|---|---|---|---|---|
| 本地多 Agent 会话扫描 / 续聊 / 历史浏览 | **已有**（Claude/Codex/OpenCode/Copilot 扫描、续聊、尾部读取，见 README） | **已有**：Agent Session History 扫本地转录、跨机索引、resume；Chat/Terminal 切换（[session-history](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/session-history.mdx)） | 缺失 | 部分：只做录制/回放，不做会话列表/续聊（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 统一多 Agent 工作台 UI | **已有**（桌面 Tauri + 手机端） | **已有**：Bots、worktree 卡片、split panes、活动流/看板（[README](https://github.com/stablyai/orca/blob/main/README.md)、[activity](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/activity.mdx)） | 缺失 | 缺失（仅 CLI） |
| 第三方 GUI IDE / 桌面 Agent 自动派单（非 CLI 的国产 IDE：Trae CN、Qoder CN、CodeBuddy、豆包等） | **已有**：UIA 优先/视觉兜底，全 GUI Agent 覆盖，记录派单阶段（[AGENTS.md §3](https://github.com/lertone/logtrace/blob/main/AGENTS.md)、[ide_dispatch.rs](https://github.com/lertone/logtrace/blob/main/agent-workbench/src-tauri/src/ide_dispatch.rs)） | **部分/未见**：主路线是在自家终端跑 CLI Agent；有 Computer Use 让受管 Agent 操作桌面应用，但未见「把待办写进外部 IDE 输入框并追踪回执」的契约（[README](https://github.com/stablyai/orca/blob/main/README.md)） | 缺失 | 部分：录制时通过代理/环境变量重定向 agent 请求，不是 GUI 输入框派单（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 项目登记与只追加本地账本（不存对话正文） | **已有**：`ledger.jsonl` append-only；项目/变更/待办/事件；不存对话正文（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分/未见等价**：有 SQLite 持久化与 stats/usage 汇总；但未见「用户可读、项目级 append-only 事件账本 + 非 git 项目登记」这对等价概念（[src/main/sqlite](https://github.com/stablyai/orca/tree/main/src/main/sqlite)、[src/main/persistence](https://github.com/stablyai/orca/tree/main/src/main/persistence)） | 部分：SQLite 存花费/路由分析，非项目账本（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | **部分**：项目内 `.orca/runs/` append-only `events.jsonl` + blobs + fs 快照（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 待办系统（状态、依赖图、契约回写、AI 拆解/监督） | **已有**：todo 状态/依赖批次/执行锁/派单阶段；Agent 写 `.logtrace/todo-<id>.json` 自动合并 `todo_update`；AI 管理者拆解/派单/监督（[README](https://github.com/lertone/logtrace/blob/main/README.md)、[AGENTS.md](https://github.com/lertone/logtrace/blob/main/AGENTS.md)） | **部分/未见等价**：有 Bots 任务、worktree、GitHub/Linear/Jira 任务、schedules/automations（[bots](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/index.mdx)、[README](https://github.com/stablyai/orca/blob/main/README.md)）；未见本地待办依赖图 + 文件回写契约 | 缺失 | 缺失 |
| Token / 用量统计 | **已有**：本地网关 + 原生会话日志双源（总 Token = 网关 + 原生日志），按项目/会话/模型汇总，区分"网关/原生"（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分**：状态栏/用量面板展示各 provider 的 rate limit、重置、credit、API-key 登录的今日估算花费；有本地 token 汇总/按 worktree 归属模块（[usage-tracking](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/usage-tracking.mdx)、[src/main/usage](https://github.com/stablyai/orca/tree/main/src/main/usage)）；文档口径偏"额度/花费"而非"项目只追加成本账本+每任务成本" | **已有（偏花费/预算）**：按 agent 今日花费、每日预算 80%/100% 告警、可按额暂停、分析/节省统计（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | 部分：README 将其定位为"超越只看花了多少钱/token 的 observability"（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 耗时 / 成本 / 趋势 / 进度曲线 | **已有**：每日用量/累计图、项目对比、任务成本、项目处理时间、进度曲线（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分**：有 stats collector、usage rollups 与用量/额度；未见 Log Trace 式「项目进度曲线 + 每待办耗时/成本」等价文档 | 部分：花费/延迟/节省分析接口（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | 缺失（不做成本账本） |
| 人设 / 记忆 / 技能跨 Agent 注入 + 写前快照回滚 | **已有**：按各 Agent 真实注入面写入（AGENTS.md/SOUL.md/rules），写前备份到 `~/.agent-ledger/backups/`，可 `restore_history`；技能库带模板附件（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分**：Bot 有 `SOUL.md`/`MEMORY.md` 明文文件与 skills、AGENTS.md、`skills/` 内置技能、hooks/memory（[bots/security](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)、[skills](https://github.com/stablyai/orca/tree/main/skills)）；但这是 Orca 自己 bots/agents 的体系，不是给外部 Trae/Qoder/豆包 注入并回滚的跨工具池 | 缺失 | 缺失 |
| 安全守卫（密钥扫描、权限引擎、diff 预算、受控 push、Git 守卫、快照回滚） | **已有**（[README 安全模型/权限引擎/Git 守卫](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分**：Bot "Who can ask/What it can reach"、secrets/env、macOS Keychain、sandboxed plugins、secure storage 等（[bots/security](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)、[README](https://github.com/stablyai/orca/blob/main/README.md)）；未见与 Log Trace 同等的 Agent 写前 diff 预算/受控 push/Git 守卫契约 | 部分：prompt 不离开本机、provider key 加密可轮换、单租户、无 audit logs（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | 部分：trace 本地 `0600`、写路径脱敏、`orca scrub`（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 移动端（远程查看/续聊/通知/离线） | **已有**：Android App 扫码配对、概览/项目/待办/续聊/速记、离线队列、小组件、通知（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **已有**：iOS/Android 伴侣 App（Beta）：Agents 状态、chat、terminal scrollback/input、files、source control、diff review；配对桌面/Remote Orca Server（[mobile.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/mobile.mdx)） | 缺失 | 缺失 |
| 本地 / 远程 / 云端运行 | **部分**：本机桌面 + 手机（局域网/自建中继/公共中继）；仅 Windows 交付（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **已有**：本机、SSH 主机、Remote Orca Server、per-workspace Cloud VM（[ways-to-run.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/ways-to-run.mdx)） | **部分**：可作自托管服务（uvx/pip/Docker）；可选 hosted 兜底（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | 部分：`push/pull` 到显式指定网关/CI（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 多 Agent 并行编排 / worktree 隔离 | **部分/不做**：待办依赖图「谁阻塞谁」，不做跨 Agent 自动冲突合并；不做 worktree 编排（[README 已知限制](https://github.com/lertone/logtrace/blob/main/README.md)、[AGENTS.md](https://github.com/lertone/logtrace/blob/main/AGENTS.md)） | **已有**：worktree-native（每任务独立 worktree/branch/agent）、coordinator 拆任务 + worker agents、并行隔离、按任务审查/合并（[worktrees.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx)、[README](https://github.com/stablyai/orca/blob/main/README.md)） | 缺失 | 部分：可把同任务从某步 fork 到不同模型对比（调试，不是并行开发编排） |
| Bot 定时/触发自动化、外部连接器（Slack/Linear/GitHub/Jira 等） | **部分**：AI 管理者可拆解/派单/监督；未见完整日程/Webhook/Slack/Linear 连接器（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **已有**：Bot schedules & triggers（cron、PR、check、webhook）、Slack/Linear/GitHub 等连接器、automations、24 个 bot 模板（[bots/index](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/index.mdx)、[README](https://github.com/stablyai/orca/blob/main/README.md)） | 部分：只有路由/预算/failover，无 bot 任务连接器 | 部分：录制/回放/fork 的 CLI 自动化 |
| 插件市场 / CLI / MCP / skills 扩展性 | **部分**：技能库 + 规则注入 + 内置 AI 助理工具；无开放插件市场/外部 CLI（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **已有**：Orca CLI、插件（`orca-plugin.json`，orca.dev/plugins）、MCP servers、skills、hooks、`orca.yaml`（[plugin-authoring](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)、[src/cli](https://github.com/stablyai/orca/tree/main/src/cli)） | 部分：HTTP 兼容多协议 + CLI，不是插件生态（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | **已有（CLI）**：`orca record/replay/fork/export/scrub/push/pull`（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |
| 额度/账号/团队管理与计费 | **缺失**：不跟踪 provider 额度/账号切换；无团队/账号体系（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **已有**：Usage & Accounts（多 provider 额度、重置时间、余额、切账号）；Orca Cloud / 团队 bots（[README](https://github.com/stablyai/orca/blob/main/README.md)、[usage-tracking](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/usage-tracking.mdx)） | **部分**：单工作区花费/预算；多租户/RBAC/账单留给 hosted（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | 缺失 |
| 完全本地优先 / 无需注册 / 轻量 | **已有**：数据默认只写本机、不云同步；无注册账号；Tauri+Rust 轻量桌面端；手机中继可选（[README](https://github.com/lertone/logtrace/blob/main/README.md)） | **部分**：本地聊天/日程可不登录；但 Slack/GitHub/Linear/webhooks 经 Orca Cloud；Electron 大而全（[bots/security](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)、[README](https://github.com/stablyai/orca/blob/main/README.md)） | **部分**：prompt 默认不离开本机、自托管；可选 hosted 路由兜底（[README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md)） | **已有（本地录制）**：trace 本地 `0600`、recorder 不联网；push 需显式目标（[README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)） |

---

## 4. 结论与建议

### 4.1 结论

1. **orca 指代**：GitHub 上 star 数最高、与「多 Agent 工作台」语义一致的是 [`stablyai/orca`](https://github.com/stablyai/orca)（200,768 stars、MIT、2026-12-21 仍在更新）。`OrcaRouter-Lite`（网关/花费）与 `OrcaReplay`（录制/回放）是不同团队（Continuum-AI-Corp）的相邻工具；其它 `orca` 均为同名异义（3D 切片、编程语言、屏幕阅读器、视频知识库等）。
2. **是否重复造轮子：部分重复**。
   - 若 Log Trace 的定位是「多 Agent 统一工作台 / 会话中心 / 手机远程 / 用量统计」，**这部分确实在重复造轮子**，且 `stablyai/orca` 在功能深度、多端、插件生态、社区规模上是数量级领先（200,768 stars vs 个人项目；Orca 已到 v1.4.316、每天发版）。
   - 但 Log Trace 的**本地只追加账本、待办契约与回写闭环、跨 GUI IDE（国产桌面 Agent）自动派单、跨 Agent 人设/技能注入与回滚、安全守卫（diff 预算/受控 push/快照）、轻量本地优先无云依赖**，在 Orca 的 README/docs/主进程模块中**没有等价能力**（Orca 是平台级 Agent IDE，不是给别的工具记账/定契约的中间层）。因此**不是完全重复**。
3. **可执行建议：保留自研，但改定位、借设计、避正面竞争**。
   - 对外（比赛/作品帖/官网）把一句话定位从「多 Agent 项目管理的工作台」改成更不可替代的**「已有的 IDE/CLI 之上的本地 Agent 账本与治理层」**：覆盖 Orca 不管的跨工具记账、契约与审计、国产 GUI IDE 派单、本地隐私；答辩/材料里主动写清与 Orca 的差异，不要宣称「首创多 Agent 工作台」。
   - 工程上**停止扩张** Orca 已做到极致的方向（自研终端/编辑器、worktree 编排、插件市场、云连接器、bot 模板库），把精力投在差异化的账本/契约/派单/守卫。
   - 若个人只是想要一个「管多 Agent 的现成工作台」，直接用 Orca 即可；**不要把 Orca 当作 Log Trace 的替换底座**（迁移成本高且会丢失你自己的差异化与作品主线）。

### 4.2 可借鉴项与大致改造成本

| 建议（借鉴对象） | 依据（链接） | 落到 Log Trace 的具体动作 | 大致成本 |
|---|---|---|---|
| A. 重写定位与竞品对照页（不写代码） | 本调研第 2 节；`stablyai/orca` README | README/官网/作品帖统一口径：把 Log Trace 定义为「本地账本 + 契约 + 跨 IDE 派单 + 守卫」，加一张「vs Orca」对照表；把「多 Agent 工作台」降为能力之一而非唯一卖点 | **低**（约 0.5–1 天） |
| B. 用量→额度/预算视图（借鉴 `stablyai/orca` usage-tracking 与 OrcaRouter-Lite 每日预算） | [usage-tracking.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/usage-tracking.mdx)、[OrcaRouter-Lite README](https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md) | 在现有「网关 Token + 原生日志」基础上增加：每日/每周预算阈值 80%/100% 提醒、按 Agent 拆分今日花费、额度/重置手工配置项（不必自研 provider 额度抓取与 failover 路由） | **中**（约 2–4 天） |
| C. 会话检索升级（借鉴 Orca Agent Session History） | [session-history.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/session-history.mdx) | 为已扫描会话建本地只读 SQLite FTS 索引，支持按会话名/项目/模型/正文检索与一键续聊；索引仅存本机；可先只做本机，不做跨机搜索 | **中**（约 3–5 天） |
| D. 可导出「复盘 trace」（借鉴 OrcaReplay 的项目内 append-only 事件 + 脱敏/scrub） | [OrcaReplay README](https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md)、Log Trace [README](https://github.com/lertone/logtrace/blob/main/README.md) | 把现有 `ledger.jsonl` 的待办/派单阶段/人设快照/变更导出为单项目 `trace.jsonl`/HTML；导出前调用已有密钥扫描做 scrub；保持不写对话正文 | **中**（约 2–3 天） |
| E. 活动流/收件箱 UI（借鉴 Orca Agents feed / Activity inbox） | [activity.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/activity.mdx) | 现有待办/派单/账本事件按状态（进行中/等我处理/已完成/失败）聚合为未读收件箱，桌面与手机共用已读状态 | **低–中**（约 1–3 天） |
| F. 人设/技能包结构对齐（借鉴 Orca bot memory/SOUL.md 与 skills 目录） | [bots/security.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx)、[skills/](https://github.com/stablyai/orca/tree/main/skills) | Log Trace 已有文件化人设/技能与快照；补一份「人设/技能包」模板与项目内可版本化目录示例（如 `.logtrace/persona/`），降低跨工具迁移成本 | **低**（约 1–2 天） |
| G. worktree 并行编排 / 自研终端 / 插件市场 / 云连接器 | Orca [worktrees.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx)、[plugin-authoring](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md) | **不建议做**；遇到重度并行需求，文档里直接推荐配合 Orca 或 `git worktree`，不重复投入 | **高**（2 周以上，不建议） |

### 4.3 风险与提醒（评审视角）

- **定位风险**：Orca 已有 200,768 stars 且势头极强；如果后续材料仍主打「多 Agent 工作台 / 手机远程」，很容易被评委/用户归为「Orca 的简化重复品」。务必把差异点前置并给出可演示证据（本地账本审计、跨 Trae/Qoder 派单阶段、人设注入+回滚、网关+原生日志双源 Token）。
- **文档一致性风险**：本仓库 [README.md](https://github.com/lertone/logtrace/blob/main/README.md#已知限制) 仍写着「Trae CN、豆包等不向 UI Automation 暴露聊天输入框的 Agent 只能回退『打开项目 + 复制任务』」，而 [AGENTS.md](https://github.com/lertone/logtrace/blob/main/AGENTS.md) 与 2026-12-21 代码已改为「视觉优先 + 全 GUI Agent 兜底」。这是对外文档漏洞，建议本次调研之外单独修（本次按边界未改动任何代码/配置）。
- **范围控制风险**：Orca 的广度（bots、cloud、mobile、plugins、remote VM、computer use）会诱发「功能焦虑」。Log Trace 作为个人/参赛项目，继续追广度只会拖垮主线；建议以「账本/契约/派单/守卫」四条主线验收后续需求，其它一律先做竞品调研再决定。

---

## 5. 未获取项与局限

- Star/fork/issue 数为 2026-12-21 访问瞬间的 GitHub API 快照；时间戳保留 API 原始 UTC 值。
- 未 clone 任何仓库；未运行候选项目任何脚本/二进制/安装包；Orca 的 `src/main` 177 个条目只读了目录名与部分关键文档/模块名，未逐文件代码审计。
- `stablyai/orca` 的 `package.json` 版本（1.4.214）与最新 release tag（v1.4.316）不一致，按实际读取记录，未推断原因。
- Microsoft Orca 小模型论文的官方代码仓库**未获取**（GitHub 搜索到的 `microsoft/Orca` 是 13★ 的 Groovy 编排引擎，不是该模型）；如需核实请以论文/官方博客为准，本调研不编造。
- Orca Cloud 的真实数据留存时长/隐私实现未实测，仅引用其 [bots/security.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx) 与 [bots/index.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/index.mdx) 文字。
- Log Trace 能力引用自本仓库 [README.md](https://github.com/lertone/logtrace/blob/main/README.md) 与 [AGENTS.md](https://github.com/lertone/logtrace/blob/main/AGENTS.md)；其中 README 与 AGENTS.md 在 IDE 派单现状上存在前述不一致，已在 4.3 标注。

---

## 6. 来源清单（访问日期均为 2026-12-21）

**GitHub API / 元数据**
- 搜索：`https://api.github.com/search/repositories?q=orca&sort=stars&order=desc&per_page=30`
- `https://api.github.com/repos/stablyai/orca`（stars/forks/issues/license/created/pushed/topics/size）
- `https://api.github.com/repos/stablyai/orca/releases/latest`（v1.4.316，2026-12-20）
- `https://api.github.com/repos/Continuum-AI-Corp/OrcaRouter-Lite`
- `https://api.github.com/repos/Continuum-AI-Corp/OrcaReplay`
- `https://api.github.com/repos/GNOME/orca`
- `https://api.github.com/repos/microsoft/Orca`
- `https://api.github.com/repos/OrcaSlicer/OrcaSlicer`

**`stablyai/orca` 仓库页面与文档**
- https://github.com/stablyai/orca
- https://github.com/stablyai/orca/blob/main/README.md
- https://github.com/stablyai/orca/blob/main/package.json
- https://github.com/stablyai/orca/blob/main/AGENTS.md
- https://github.com/stablyai/orca/blob/main/orca.yaml
- https://github.com/stablyai/orca/tree/main/src/main
- https://github.com/stablyai/orca/tree/main/src/main/usage
- https://github.com/stablyai/orca/tree/main/src/main/sqlite
- https://github.com/stablyai/orca/tree/main/src/main/persistence
- https://github.com/stablyai/orca/tree/main/src/cli
- https://github.com/stablyai/orca/tree/main/skills
- https://github.com/stablyai/orca/tree/main/native
- https://github.com/stablyai/orca/tree/main/mobile
- https://github.com/stablyai/orca/tree/main/cloud
- https://github.com/stablyai/orca/tree/main/docs/reference
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/usage-tracking.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/session-history.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/agents-sessions.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/activity.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/index.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/bots/security.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/ways-to-run.mdx
- https://github.com/stablyai/orca/blob/main/docs/site/content/docs/mobile.mdx
- https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md
- https://github.com/stablyai/orca/releases/tag/v1.4.316
- https://orca.dev （README 内官网地址）

**其他候选**
- https://github.com/Continuum-AI-Corp/OrcaRouter-Lite
- https://github.com/Continuum-AI-Corp/OrcaRouter-Lite/blob/main/README.md
- https://github.com/Continuum-AI-Corp/OrcaReplay
- https://github.com/Continuum-AI-Corp/OrcaReplay/blob/main/README.md
- https://github.com/OrcaSlicer/OrcaSlicer
- https://github.com/FULU-Foundation/OrcaSlicer-bambulab
- https://github.com/hundredrabbits/Orca
- https://github.com/IliasHad/orcah-studio
- https://github.com/DimiMikadze/orca
- https://github.com/GNOME/orca
- https://github.com/microsoft/Orca

**Log Trace 本仓库**
- https://github.com/lertone/logtrace
- https://github.com/lertone/logtrace/blob/main/README.md （功能、架构、安全模型、已知限制）
- https://github.com/lertone/logtrace/blob/main/AGENTS.md （2026-12-21 版；IDE 派单与视觉兜底现状）
- https://github.com/lertone/logtrace/blob/main/agent-workbench/src-tauri/src/ide_dispatch.rs （派单策略）
